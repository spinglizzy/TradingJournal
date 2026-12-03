/* global process, Buffer -- server-only file; the repo eslint config is browser-scoped */
import { timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import pool from '../db.js'
import { defaultInputs, cleanInputs, cleanDd, model, ENGINE_VERSION } from '../lib/valuationEngine.js'
import { bad, isDate } from '../lib/dragonValidate.js'
import { lookupTicker, secFetch } from '../lib/sec.js'
import { parseFacts, secHistory, secActuals, latestPeriodic } from '../lib/secFacts.js'

/**
 * Valuations — per-stock DD model. Stores raw inputs only; every output is
 * derived by valuationEngine.js (client live, server for snapshots).
 */
const router = Router()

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

// ── SEC financials. sec_financials is a shared cache per CIK; each user's valuation keeps
// its own last_seen_accn / has_new_filing. The server never writes model inputs from SEC:
// the client applies fillActuals() and saves through its autosave, so the two can't race.
const pad = (cik) => String(cik).padStart(10, '0')

async function secView(cik) {
  const { rows } = await pool.query(
    `SELECT metric, fy, fp, period_start::text, period_end::text, form, value, tag, filed::text, accn, derived, superseded
       FROM sec_financials WHERE cik = $1`, [cik])
  const history = secHistory(rows)
  return { cik, history, actuals: secActuals(history) }
}

/** Newest 10-K/10-Q for a CIK, recorded in sec_cik_checks. */
async function checkCik(cik) {
  const latest = latestPeriodic(await secFetch(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`))
  await pool.query(
    `INSERT INTO sec_cik_checks (cik, last_checked_at, latest_accn, latest_filed, latest_form, error)
     VALUES ($1, NOW(), $2, $3, $4, NULL)
     ON CONFLICT (cik) DO UPDATE SET last_checked_at = NOW(), latest_accn = EXCLUDED.latest_accn,
       latest_filed = EXCLUDED.latest_filed, latest_form = EXCLUDED.latest_form, error = NULL`,
    [cik, latest?.accn ?? null, latest?.filed ?? null, latest?.form ?? null])
  return latest
}

/** Flag every valuation of this CIK whose user has fetched before and hasn't seen this filing. */
const flagNew = (cik, accn) => pool.query(
  `UPDATE valuations SET has_new_filing = TRUE
    WHERE cik = $1 AND last_seen_accn IS NOT NULL AND last_seen_accn IS DISTINCT FROM $2 AND NOT has_new_filing`, [cik, accn])

const needCik = (v) => {
  if (!v.cik) throw bad(`SEC has no company number (CIK) for ${v.ticker}, so there are no filings to fetch.`)
  return v.cik
}

router.get('/:id/sec', async (req, res) => {
  const v = await one(req.userId, req.params.id)
  res.json(v.cik ? await secView(v.cik) : { cik: null, history: null, actuals: null })
})

router.post('/:id/sec/fetch', async (req, res) => {
  const v = await one(req.userId, req.params.id)
  const cik = needCik(v)
  const facts = await secFetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${pad(cik)}.json`, { timeoutMs: 20_000 })
    .catch((err) => { if (err.secStatus === 404) return null; throw err })
  const rows = parseFacts(facts)
  if (!rows.length) {
    throw Object.assign(new Error(`SEC has no US-GAAP 10-K/10-Q figures for ${v.ticker}. Foreign companies filing 20-F (IFRS) aren't covered — enter the numbers by hand.`), { status: 422 })
  }
  const latest = await checkCik(cik)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM sec_financials WHERE cik = $1', [cik])
    await client.query(
      `INSERT INTO sec_financials (cik, metric, fy, fp, period_start, period_end, form, value, tag, filed, accn, derived, superseded)
       SELECT $1, x.metric, x.fy, x.fp, x.period_start, x.period_end, x.form, x.value, x.tag, x.filed, x.accn, x.derived, x.superseded
         FROM jsonb_to_recordset($2::jsonb) AS x(metric text, fy int, fp text, period_start date, period_end date, form text,
              value numeric, tag text, filed date, accn text, derived boolean, superseded boolean)`,
      [cik, JSON.stringify(rows)])
    await client.query('COMMIT')
  } catch (err) { await client.query('ROLLBACK'); throw err } finally { client.release() }
  const seen = latest?.accn ?? secHistory(rows).latest?.accn ?? null
  const { rows: [row] } = await pool.query(
    `UPDATE valuations SET sec_fetched_at = NOW(), last_seen_accn = $3, has_new_filing = FALSE
      WHERE id = $1 AND user_id = $2 RETURNING ${COLS}`, [v.id, req.userId, seen])
  await flagNew(cik, seen)   // other users holding this CIK learn about it too
  res.json({ row, latestFiling: latest, ...(await secView(cik)) })
})

router.post('/:id/sec/check', async (req, res) => {
  const v = await one(req.userId, req.params.id)
  const latest = await checkCik(needCik(v))
  if (latest) await flagNew(v.cik, latest.accn)
  const { rows: [row] } = await pool.query(`SELECT ${COLS} FROM valuations WHERE id = $1 AND user_id = $2`, [v.id, req.userId])
  res.json({ row, latestFiling: latest })
})

export default router

/**
 * Daily Vercel cron (vercel.json, 22:00 UTC): one submissions check per distinct CIK, oldest
 * check first, inside a time budget. Whatever doesn't fit goes first on the next run.
 * Vercel sends "Authorization: Bearer $CRON_SECRET". Mounted before requireAuth.
 */
const CRON_BUDGET_MS = 8000
export async function secCron(req, res) {
  const secret = process.env.CRON_SECRET
  if (!secret) return res.status(503).json({ error: 'CRON_SECRET is not set.' })
  const got = Buffer.from(String(req.headers.authorization ?? ''))
  const want = Buffer.from(`Bearer ${secret}`)
  if (got.length !== want.length || !timingSafeEqual(got, want)) return res.status(401).json({ error: 'Unauthorized' })

  const started = Date.now()
  const { rows } = await pool.query(
    `SELECT DISTINCT v.cik, c.last_checked_at FROM valuations v LEFT JOIN sec_cik_checks c ON c.cik = v.cik
      WHERE v.cik IS NOT NULL ORDER BY c.last_checked_at NULLS FIRST, v.cik`)
  let checked = 0, flagged = 0, failed = 0
  for (const { cik } of rows) {
    if (Date.now() - started > CRON_BUDGET_MS) break
    try {
      const latest = await checkCik(cik)
      if (latest) flagged += (await flagNew(cik, latest.accn)).rowCount
    } catch (err) {
      failed++
      await pool.query(
        `INSERT INTO sec_cik_checks (cik, last_checked_at, error) VALUES ($1, NOW(), $2)
         ON CONFLICT (cik) DO UPDATE SET last_checked_at = NOW(), error = EXCLUDED.error`, [cik, String(err.message).slice(0, 300)])
      if (err.secStatus === 429 || err.status === 503) break   // SEC throttling us, or no User-Agent: stop, resume tomorrow
    }
    checked++
  }
  res.json({ ciks: rows.length, checked, flagged, failed, remaining: rows.length - checked })
}
