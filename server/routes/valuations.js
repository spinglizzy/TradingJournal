/* global process -- server-only file; the repo eslint config is browser-scoped */
import { Router } from 'express'
import pool from '../db.js'
import { defaultInputs, cleanInputs, cleanDd, model, ENGINE_VERSION } from '../lib/valuationEngine.js'
import { bad, isDate } from '../lib/dragonValidate.js'
import { lookupTicker } from '../lib/sec.js'

/**
 * Valuations — per-stock DD model. Stores raw inputs only; every output is
 * derived by valuationEngine.js (client live, server for snapshots).
 */
const router = Router()

/** Feature flag: comma-separated Supabase user ids. Unset = nobody sees the tab. */
const allowed = (userId) => (process.env.VALUATIONS_USERS || '').split(',').map((s) => s.trim()).includes(userId)

router.get('/enabled', (req, res) => res.json({ enabled: allowed(req.userId) }))
router.use((req, _res, next) => next(allowed(req.userId) ? undefined : Object.assign(new Error('Not found'), { status: 404 })))

router.param('id', (_req, _res, next, id) =>
  next(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? undefined : bad('Not a valid id')))

const STATUSES = ['researching', 'watching', 'owned', 'passed']
const COLS = `id, ticker, cik, name, status, conviction, sort_order, next_earnings_date::text, inputs, dd,
  price_updated_at, has_new_filing, sec_fetched_at, created_at, updated_at`

const one = async (userId, id) => {
  const { rows } = await pool.query(`SELECT ${COLS} FROM valuations WHERE id = $1 AND user_id = $2`, [id, userId])
  if (!rows[0]) throw Object.assign(new Error('Valuation not found'), { status: 404 })
  return rows[0]
}

router.get('/', async (req, res) => {
  const { rows } = await pool.query(`SELECT ${COLS} FROM valuations WHERE user_id = $1 ORDER BY sort_order, created_at`, [req.userId])
  res.json(rows)
})

router.post('/', async (req, res) => {
  const ticker = String(req.body?.ticker ?? '').trim().toUpperCase()
  if (!/^[A-Z0-9.-]{1,10}$/.test(ticker)) throw bad('Enter a ticker like SOFI or BRK.B.')
  // Name + CIK from SEC. A miss or an SEC outage still adds the stock — the name can be typed.
  let sec = 'unknown', hit = null
  try { hit = await lookupTicker(ticker); if (hit) sec = 'found' } catch (err) { sec = 'error'; console.warn('SEC lookup failed:', err.message) }
  try {
    const { rows } = await pool.query(
      `INSERT INTO valuations (user_id, ticker, cik, name, inputs, sort_order)
       VALUES ($1, $2, $3, $4, $5, COALESCE((SELECT MAX(sort_order) + 1 FROM valuations WHERE user_id = $1), 0))
       RETURNING ${COLS}`,
      [req.userId, ticker, hit?.cik ?? null, hit?.name ?? null, defaultInputs()])
    res.json({ ...rows[0], sec })
  } catch (err) {
    if (err.code === '23505') throw Object.assign(new Error(`${ticker} is already in your Valuations.`), { status: 409 })
    throw err
  }
})

/** Drag-and-drop order: ids in their new order. Only the caller's rows move; updated_at is left alone. */
router.put('/order', async (req, res) => {
  const ids = req.body?.ids
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  if (!Array.isArray(ids) || ids.length > 1000 || !ids.every((x) => typeof x === 'string' && UUID.test(x)) || new Set(ids).size !== ids.length) {
    throw bad('ids must be a list of distinct valuation ids.')
  }
  await pool.query(
    `UPDATE valuations v SET sort_order = o.ord
       FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, ord)
      WHERE v.id = o.id AND v.user_id = $2`, [ids, req.userId])
  res.json({ ok: true })
})

router.get('/:id', async (req, res) => res.json(await one(req.userId, req.params.id)))

router.put('/:id', async (req, res) => {
  const b = req.body ?? {}
  const sets = [], vals = [req.params.id, req.userId]
  const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`) }

  if ('inputs' in b) {
    const inputs = cleanInputs(b.inputs)
    if (JSON.stringify(inputs).length > 20_000) throw bad('Inputs are too large.')
    set('inputs', inputs)
    // Stamp the price date only when the price itself changed (SET sees the old row); blank price → no date.
    vals.push(JSON.stringify(inputs.price))
    const p = `$${vals.length}::jsonb`
    sets.push(`price_updated_at = CASE WHEN inputs->'price' IS NOT DISTINCT FROM ${p} THEN price_updated_at
                                       WHEN ${p} = '""'::jsonb THEN NULL ELSE NOW() END`)
  }
  if ('dd' in b) set('dd', cleanDd(b.dd))
  if ('name' in b) set('name', String(b.name ?? '').trim().slice(0, 200) || null)
  if ('status' in b) {
    if (!STATUSES.includes(b.status)) throw bad('Unknown status.')
    set('status', b.status)
  }
  if ('conviction' in b) {
    const c = b.conviction === '' || b.conviction == null ? null : Number(b.conviction)
    if (c !== null && !(Number.isInteger(c) && c >= 1 && c <= 5)) throw bad('Conviction is 1–5.')
    set('conviction', c)
  }
  if ('next_earnings_date' in b) {
    const d = b.next_earnings_date || null
    if (d !== null && !isDate(d)) throw bad('Next earnings must be a date.')
    set('next_earnings_date', d)
  }
  if (!sets.length) throw bad('Nothing to update.')

  const { rows } = await pool.query(
    `UPDATE valuations SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 AND user_id = $2 RETURNING ${COLS}`, vals)
  if (!rows[0]) throw Object.assign(new Error('Valuation not found'), { status: 404 })
  res.json(rows[0])
})

router.delete('/:id', async (req, res) => {
  const { rowCount } = await pool.query(`DELETE FROM valuations WHERE id = $1 AND user_id = $2`, [req.params.id, req.userId])
  if (!rowCount) throw Object.assign(new Error('Valuation not found'), { status: 404 })
  res.json({ ok: true })
})

// ── Snapshots: frozen copies. Inputs + DD come from the SAVED row (the client flushes
// its autosave first); outputs are always this server's engine run — never the client's.
const SNAP_TYPES = ['earnings', 'price', 'thesis', 'other']
const SNAP_COLS = 'id, valuation_id, created_at, type, note, engine_version, inputs, outputs, dd'
router.param('sid', (_req, _res, next, id) =>
  next(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? undefined : bad('Not a valid id')))

// shortcut: returns every snapshot in full (a few KB each); page or slim the list if a stock passes a few hundred.
router.get('/:id/snapshots', async (req, res) => {
  await one(req.userId, req.params.id)
  const { rows } = await pool.query(
    `SELECT ${SNAP_COLS} FROM valuation_snapshots WHERE valuation_id = $1 AND user_id = $2 ORDER BY created_at`, [req.params.id, req.userId])
  res.json(rows)
})

router.post('/:id/snapshots', async (req, res) => {
  const type = req.body?.type
  if (!SNAP_TYPES.includes(type)) throw bad('Pick a snapshot type.')
  const note = String(req.body?.note ?? '').trim().slice(0, 500) || null
  const v = await one(req.userId, req.params.id)
  const inputs = cleanInputs(v.inputs)
  const outputs = { ...model(inputs), meta: {
    ticker: v.ticker, name: v.name, status: v.status, conviction: v.conviction,
    next_earnings_date: v.next_earnings_date, price_updated_at: v.price_updated_at,
  } }
  const { rows } = await pool.query(
    `INSERT INTO valuation_snapshots (user_id, valuation_id, type, note, engine_version, inputs, outputs, dd)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${SNAP_COLS}`,
    [req.userId, v.id, type, note, ENGINE_VERSION, inputs, outputs, cleanDd(v.dd)])
  res.json(rows[0])
})

router.delete('/:id/snapshots/:sid', async (req, res) => {
  const { rowCount } = await pool.query(
    'DELETE FROM valuation_snapshots WHERE id = $1 AND valuation_id = $2 AND user_id = $3', [req.params.sid, req.params.id, req.userId])
  if (!rowCount) throw Object.assign(new Error('Snapshot not found'), { status: 404 })
  res.json({ ok: true })
})

export default router
