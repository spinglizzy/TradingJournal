import { Router } from 'express'
import pool from '../db.js'
import {
  COUNTS_AS_TRADE, COUNT_WINS, COUNT_LOSSES, COUNT_BREAKEVENS, IS_WIN, IS_LOSS, IS_BREAKEVEN,
  GROSS_PROFIT, GROSS_LOSS, winRate, profitFactor, expectancy,
  activeCycleCount, wheelStrategySelected, SCOPE, cyclesInScope,
} from '../lib/tradeStats.js'

const router = Router()

// Build date+account+strategy+user filter. startIdx lets you offset $N when prepending extra params.
// userId is always required for data isolation; account_id, date range and strategy_ids are optional.
// strategy_ids: comma-separated strategy ids, may include 'null' for unassigned trades;
// an empty selection (no valid tokens) matches nothing.
function dateFilter(from, to, account_id, strategy_ids, userId, scope, col='date', startIdx=1) {
  const params = []
  const parts  = []
  let i = startIdx
  const prefix = col.includes('.') ? col.split('.')[0] + '.' : ''

  // Always filter by user
  parts.push(`${prefix}user_id = $${i++}`); params.push(userId)

  // A wheel play books ONE result, on the summary row its cycle gets when the
  // run goes flat — see syncCycleSummary in server/routes/wheel.js. The legs are
  // stages of that one trade and never count as trades themselves; the runs that
  // are still going are added back from wheel_cycles by activeCycleCount().
  parts.push(COUNTS_AS_TRADE(prefix))
  parts.push(SCOPE(scope, prefix))

  if (account_id) { parts.push(`${prefix}account_id = $${i++}`); params.push(account_id) }
  if (from) { parts.push(`${col} >= $${i++}`); params.push(from) }
  if (to)   { parts.push(`${col} <= $${i++}`); params.push(to)   }
  if (strategy_ids !== undefined && strategy_ids !== '') {
    const tokens      = String(strategy_ids).split(',').filter(Boolean)
    const includeNull = tokens.includes('null')
    const ids         = tokens.filter(t => t !== 'null').map(Number).filter(Number.isFinite)
    const conds = []
    if (ids.length)  { conds.push(`${prefix}strategy_id = ANY($${i++}::int[])`); params.push(ids) }
    if (includeNull) conds.push(`${prefix}strategy_id IS NULL`)
    parts.push(conds.length ? `(${conds.join(' OR ')})` : '1=0')
  }
  return { clause: parts.length ? `AND ${parts.join(' AND ')}` : '', params }
}

// ── Summary ─────────────────────────────────────────────────────────────────
router.get('/summary', async (req, res) => {
  try {
    const { from, to, account_id, strategy_ids } = req.query
    const { clause, params } = dateFilter(from, to, account_id, strategy_ids, req.userId, req.query.scope)

    const rowR = await pool.query(`
      SELECT
        COUNT(*)                                                         AS total_trades,
        COUNT(CASE WHEN status='closed' THEN 1 END)                     AS closed_trades,
        COUNT(CASE WHEN status='open'   THEN 1 END)                     AS open_trades,
        COALESCE(SUM(CASE WHEN status='closed' THEN pnl END), 0)        AS total_pnl,
        COUNT(CASE WHEN ${IS_WIN()}  AND status='closed' THEN 1 END) AS wins,
        COUNT(CASE WHEN ${IS_LOSS()} AND status='closed' THEN 1 END) AS losses,
        COUNT(CASE WHEN ${IS_BREAKEVEN()} AND status='closed' THEN 1 END) AS breakevens,
        AVG(CASE WHEN ${IS_WIN()}  AND status='closed' THEN pnl END) AS avg_win,
        AVG(CASE WHEN ${IS_LOSS()} AND status='closed' THEN pnl END) AS avg_loss,
        MAX(CASE WHEN status='closed' THEN pnl END)                     AS best_pnl,
        MIN(CASE WHEN status='closed' THEN pnl END)                     AS worst_pnl
      FROM trades WHERE 1=1 ${clause}
    `, params)
    const row = rowR.rows[0]

    // One open trade per active wheel run, whatever stage it is at. Counting
    // open rows instead misses a run that holds assigned shares with no call
    // written against them — it has no open row to find.
    const openRuns = await activeCycleCount(pool, {
      userId: req.userId, from, to, accountId: account_id,
      strategyOk: cyclesInScope(req.query.scope) && await wheelStrategySelected(pool, req.userId, strategy_ids),
    })
    row.open_trades  = Number(row.open_trades)  + openRuns
    row.total_trades = Number(row.total_trades) + openRuns

    const grossR = await pool.query(`
      SELECT
        ${GROSS_PROFIT()} AS gross_profit,
        ${GROSS_LOSS()}   AS gross_loss
      FROM trades WHERE status='closed' ${clause}
    `, params)
    const grossRow = grossR.rows[0]

    const win_rate      = winRate(row.wins, row.losses)
    const profit_factor = profitFactor(grossRow.gross_profit, grossRow.gross_loss)
    const avg_win  = Number(row.avg_win  ?? 0)
    const avg_loss = Number(row.avg_loss ?? 0)

    // startIdx=2 because $1 is the pnl value prepended by the callers below
    const { clause: bClause, params: bParams } = dateFilter(from, to, account_id, strategy_ids, req.userId, req.query.scope, 'date', 2)
    const [bestR, worstR] = await Promise.all([
      row.best_pnl  != null ? pool.query(`SELECT id,ticker,pnl,date FROM trades WHERE status='closed' AND pnl=$1 ${bClause} LIMIT 1`, [row.best_pnl,  ...bParams]) : Promise.resolve({ rows: [] }),
      row.worst_pnl != null ? pool.query(`SELECT id,ticker,pnl,date FROM trades WHERE status='closed' AND pnl=$1 ${bClause} LIMIT 1`, [row.worst_pnl, ...bParams]) : Promise.resolve({ rows: [] }),
    ])

    res.json({
      ...row,
      win_rate,
      profit_factor,
      avg_win,
      avg_loss,
      expectancy: expectancy(win_rate, avg_win, avg_loss),
      best_trade:  bestR.rows[0]  ?? null,
      worst_trade: worstR.rows[0] ?? null,
    })
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Equity curve ─────────────────────────────────────────────────────────────
router.get('/equity-curve', async (req, res) => {
  try {
    const { from, to, account_id, strategy_ids } = req.query
    const { clause, params } = dateFilter(from, to, account_id, strategy_ids, req.userId, req.query.scope)

    const r = await pool.query(`
      SELECT date, SUM(pnl) as day_pnl FROM trades
      WHERE status='closed' AND pnl IS NOT NULL ${clause}
      GROUP BY date ORDER BY date ASC
    `, params)

    let cumulative = 0
    res.json(r.rows.map(t => {
      cumulative += Number(t.day_pnl)
      return { date: t.date, pnl: Number(t.day_pnl), cumulative }
    }))
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Calendar heatmap ─────────────────────────────────────────────────────────
router.get('/calendar', async (req, res) => {
  try {
    const { from, to, account_id, strategy_ids } = req.query
    const { clause, params } = dateFilter(from, to, account_id, strategy_ids, req.userId, req.query.scope)

    const r = await pool.query(`
      SELECT SUBSTRING(date, 1, 10) AS date, COALESCE(SUM(pnl),0) AS pnl, COUNT(*) AS trades
      FROM trades WHERE status='closed' AND pnl IS NOT NULL ${clause}
      GROUP BY SUBSTRING(date, 1, 10) ORDER BY date ASC
    `, params)
    res.json(r.rows)
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Monthly P&L ──────────────────────────────────────────────────────────────
router.get('/monthly', async (req, res) => {
  try {
    const { from, to, account_id, strategy_ids } = req.query
    const { clause, params } = dateFilter(from, to, account_id, strategy_ids, req.userId, req.query.scope)

    const r = await pool.query(`
      SELECT
        SUBSTRING(date,1,7)                                   AS month,
        COALESCE(SUM(pnl),0)     AS pnl,
        ${COUNT_WINS()}          AS wins,
        ${COUNT_LOSSES()}        AS losses,
        ${COUNT_BREAKEVENS()}    AS breakevens,
        COUNT(*)                 AS trades
      FROM trades WHERE status='closed' ${clause}
      GROUP BY SUBSTRING(date,1,7) ORDER BY month ASC
    `, params)
    res.json(r.rows)
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Streaks ──────────────────────────────────────────────────────────────────
router.get('/streaks', async (req, res) => {
  try {
    const { from, to, account_id, strategy_ids } = req.query
    const { clause, params } = dateFilter(from, to, account_id, strategy_ids, req.userId, req.query.scope)

    const r = await pool.query(`
      SELECT pnl, COALESCE(fees,0) AS fees FROM trades
      WHERE status='closed' AND pnl IS NOT NULL ${clause}
      ORDER BY date ASC, id ASC
    `, params)

    let currentStreak=0, longestWin=0, longestLoss=0, prevWin=null
    for (const t of r.rows) {
      const gross = Number(t.pnl) + Number(t.fees)
      if (gross === 0) continue // breakeven — doesn't extend or break a streak
      const isWin = gross > 0
      if (prevWin === null || isWin !== prevWin) currentStreak = isWin ? 1 : -1
      else currentStreak = isWin ? currentStreak + 1 : currentStreak - 1
      if (isWin)  longestWin  = Math.max(longestWin,  currentStreak)
      else        longestLoss = Math.max(longestLoss, Math.abs(currentStreak))
      prevWin = isWin
    }
    res.json({ current: currentStreak, longest_win: longestWin, longest_loss: longestLoss })
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Spread stats ─────────────────────────────────────────────────────────────
// Credit and debit are never blended: `side` is required. Scope (live/paper/all)
// comes through dateFilter like every other total.
router.get('/spreads', async (req, res) => {
  try {
    const { from, to, account_id, side } = req.query
    if (!['credit', 'debit'].includes(side)) return res.status(400).json({ error: 'side must be credit or debit' })
    const { clause, params } = dateFilter(from, to, account_id, undefined, req.userId, req.query.scope)
    const sideIdx = params.length + 1
    const AGG = `
      COUNT(*)::int AS trades, ${COUNT_WINS()} AS wins, ${COUNT_LOSSES()} AS losses,
      COALESCE(SUM(pnl), 0) AS pnl, AVG(entry_price) AS avg_price,
      AVG(max_profit / NULLIF(max_loss, 0)) AS avg_ror, AVG(r_multiple) AS avg_r,
      AVG(CASE WHEN ${IS_LOSS()} THEN -pnl / NULLIF(max_loss, 0) END) AS avg_loss_of_max`
    const q = (group) => pool.query(
      `SELECT ${group ? `${group} AS key,` : ''} ${AGG} FROM trades
       WHERE instrument_type = 'spread' AND status = 'closed' ${clause} AND spread_side = $${sideIdx}
       ${group ? `GROUP BY ${group} ORDER BY pnl DESC` : ''}`, [...params, side])
    const [all, byStructure, byUnderlying, byExit] = await Promise.all([
      q(null), q('option_type'), q('ticker'), q(`COALESCE(exit_reason, 'none')`),
    ])
    const shape = (r) => ({
      ...r, pnl: Number(r.pnl), avg_price: r.avg_price == null ? null : Number(r.avg_price),
      avg_ror: r.avg_ror == null ? null : Number(r.avg_ror), avg_r: r.avg_r == null ? null : Number(r.avg_r),
      avg_loss_of_max: r.avg_loss_of_max == null ? null : Number(r.avg_loss_of_max),
      win_rate: winRate(r.wins, r.losses),
    })
    res.json({
      side, scope: req.query.scope === 'paper' || req.query.scope === 'all' ? req.query.scope : 'live',
      summary: shape(all.rows[0]),
      by_structure: byStructure.rows.map(shape), by_underlying: byUnderlying.rows.map(shape), by_exit: byExit.rows.map(shape),
    })
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

export default router
