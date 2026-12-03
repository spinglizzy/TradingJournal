/* global process -- server-only file; the repo eslint config is browser-scoped */
import { Router } from 'express'
import pool from '../db.js'
import { defaultInputs, cleanInputs } from '../lib/valuationEngine.js'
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

export default router
