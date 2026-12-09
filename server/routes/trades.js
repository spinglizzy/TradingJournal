import { Router } from 'express'
import pool, { calcPnl } from '../db.js'
import { SCOPE } from '../lib/tradeStats.js'
import { computeSpread } from '../lib/spreadEngine.js'

const router = Router()

const TAG_AGG = `
  STRING_AGG(tg.name,  ',' ORDER BY tg.id) as tag_names,
  STRING_AGG(tg.color, ',' ORDER BY tg.id) as tag_colors,
  STRING_AGG(tg.id::text, ',' ORDER BY tg.id) as tag_ids`

// ── List trades ──────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const {
      start_date, end_date, ticker, direction, strategy_id, strategy_ids,
      status, tag, confluence, pd_array, bias, smt_divergence, search, account_id,
      sort_by = 'date', sort_dir = 'desc',
      page = 1, limit = 50,
    } = req.query

    const p = []
    const w = ['1=1']

    // Always filter by the authenticated user
    w.push(`t.user_id = $${p.push(req.userId)}`)
    w.push(SCOPE(req.query.scope, 't.'))

    if (account_id)  w.push(`t.account_id = $${p.push(account_id)}`)
    if (start_date)  w.push(`t.date >= $${p.push(start_date)}`)
    if (end_date)    w.push(`t.date <= $${p.push(end_date)}`)
    if (ticker)      w.push(`t.ticker ILIKE $${p.push('%' + ticker + '%')}`)
    if (direction)   w.push(`t.direction = $${p.push(direction)}`)
    if (strategy_id) w.push(`t.strategy_id = $${p.push(strategy_id)}`)
    // Multi-strategy filter: comma-separated ids, may include 'null' for unassigned trades;
    // an empty selection (no valid tokens) matches nothing.
    if (strategy_ids !== undefined && strategy_ids !== '') {
      const tokens      = String(strategy_ids).split(',').filter(Boolean)
      const includeNull = tokens.includes('null')
      const ids         = tokens.filter(t => t !== 'null').map(Number).filter(Number.isFinite)
      const conds = []
      if (ids.length)  conds.push(`t.strategy_id = ANY($${p.push(ids)}::int[])`)
      if (includeNull) conds.push(`t.strategy_id IS NULL`)
      w.push(conds.length ? `(${conds.join(' OR ')})` : '1=0')
    }
    if (status)      w.push(`t.status = $${p.push(status)}`)
    if (search) {
      const s = `%${search}%`
      w.push(`(t.ticker ILIKE $${p.push(s)} OR t.notes ILIKE $${p.push(s)})`)
    }
    if (tag) {
      w.push(`t.id IN (SELECT trade_id FROM trade_tags tt JOIN tags tg ON tt.tag_id = tg.id WHERE tg.name = $${p.push(tag)})`)
    }
    if (confluence) {
      w.push(`$${p.push(confluence)} = ANY(t.confluences)`)
    }
    if (pd_array) {
      w.push(`$${p.push(pd_array)} = ANY(t.pd_arrays)`)
    }
    if (bias) {
      w.push(`t.bias = $${p.push(bias)}`)
    }
    if (smt_divergence !== undefined && smt_divergence !== '') {
      w.push(`t.smt_divergence = $${p.push(smt_divergence === 'true')}`)
    }

    const allowedSort = ['date', 'ticker', 'direction', 'pnl', 'pnl_percent', 'r_multiple', 'position_size']
    const col = allowedSort.includes(sort_by) ? `t.${sort_by}` : 't.date'
    const dir = sort_dir === 'asc' ? 'ASC' : 'DESC'
    const offset = (Number(page) - 1) * Number(limit)

    const countResult = await pool.query(
      `SELECT COUNT(*) as count FROM trades t WHERE ${w.join(' AND ')}`,
      [...p]
    )
    const total = parseInt(countResult.rows[0].count)

    const limitN  = p.push(Number(limit))
    const offsetN = p.push(offset)

    const tradesResult = await pool.query(`
      SELECT t.*, s.name as strategy_name,
             ${TAG_AGG}
      FROM trades t
      LEFT JOIN strategies s ON t.strategy_id=s.id AND s.user_id=t.user_id
      LEFT JOIN trade_tags tt ON t.id = tt.trade_id
      LEFT JOIN tags tg ON tt.tag_id=tg.id AND tg.user_id=t.user_id
      WHERE ${w.join(' AND ')}
      GROUP BY t.id, s.name
      ORDER BY ${col} ${dir}, t.id ${dir}
      LIMIT $${limitN} OFFSET $${offsetN}
    `, p)

    const gates = await gateInfoFor(tradesResult.rows.map(r => r.id), req.userId)
    const data  = tradesResult.rows.map(r => ({ ...formatTrade(r), ...(gates.get(r.id) ?? NO_GATE) }))

    res.json({ data, total, page: Number(page), limit: Number(limit) })
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Get all distinct confluence values for this user (autocomplete) ──────────
router.get('/confluences', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT DISTINCT unnest(confluences) AS c FROM trades WHERE user_id = $1 AND confluences IS NOT NULL ORDER BY c`,
      [req.userId]
    )
    res.json(result.rows.map(r => r.c))
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Get all distinct PD array values for this user (autocomplete) ─────────────
router.get('/pd-arrays', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT DISTINCT unnest(pd_arrays) AS c FROM trades WHERE user_id = $1 AND pd_arrays IS NOT NULL ORDER BY c`,
      [req.userId]
    )
    res.json(result.rows.map(r => r.c))
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Get single trade ─────────────────────────────────────────────────────────
router.get('/:id', async (req, res) => {
  try {
    const trade = await getTradeById(req.params.id, req.userId)
    if (!trade) return res.status(404).json({ error: 'Trade not found' })
    res.json(trade)
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Create trade ─────────────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  try {
    const { tags = [], ...body } = req.body
    const fields = await withSpread(body, req.userId)
    if (fields.error) return res.status(400).json({ error: fields.error })

    let pnl, pnl_percent, r_multiple, status
    if (fields.instrument_type === 'spread') {
      ;({ pnl, pnl_percent, r_multiple, status } = fields)
    } else if (fields.entry_mode === 'direct_pnl' && fields.direct_pnl != null) {
      pnl = fields.direct_pnl - (fields.fees ?? 0); pnl_percent = null; r_multiple = fields.r_multiple ?? null; status = 'closed'
    } else {
      ;({ pnl, pnl_percent, r_multiple } = calcPnl(
        fields.direction, fields.entry_price, fields.exit_price,
        fields.position_size, fields.fees ?? 0, fields.stop_loss
      ))
      status = fields.exit_price != null ? 'closed' : 'open'
    }

    const f = {
      exit_price: null, stop_loss: null, strategy_id: null, timeframe: null,
      notes: null, screenshot_path: null, account_id: null, confidence: null,
      emotions: null, mistakes: null, setup: null, emotion_intensity: null,
      rules_followed: null, rules_broken: null, entry_mode: 'entry_exit', direct_pnl: null,
      confluences: [], pd_arrays: [], bias: null, smt_divergence: null,
      ...fields, status, pnl, pnl_percent, r_multiple,
    }

    const result = await pool.query(`
      INSERT INTO trades (date, ticker, direction, entry_price, exit_price, stop_loss,
        position_size, fees, strategy_id, timeframe, notes, screenshot_path, account_id,
        status, pnl, pnl_percent, r_multiple,
        confidence, emotions, mistakes, setup, emotion_intensity, rules_followed, rules_broken,
        entry_mode, direct_pnl, confluences, pd_arrays, bias, smt_divergence, user_id,
        ${EXTRA_COLS.join(', ')})
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,
        ${EXTRA_COLS.map((_, i) => '$' + (32 + i)).join(',')})
      RETURNING id
    `, [
      f.date, f.ticker, f.direction, f.entry_price, f.exit_price, f.stop_loss,
      f.position_size, f.fees, f.strategy_id, f.timeframe, f.notes, f.screenshot_path, f.account_id,
      f.status, f.pnl, f.pnl_percent, f.r_multiple,
      f.confidence, f.emotions, f.mistakes, f.setup, f.emotion_intensity, f.rules_followed, f.rules_broken,
      f.entry_mode, f.direct_pnl, f.confluences, f.pd_arrays, f.bias || null, f.smt_divergence,
      req.userId, ...extraValues(f),
    ])

    const tradeId = result.rows[0].id
    await syncTags(tradeId, tags, req.userId)
    res.status(201).json(await getTradeById(tradeId, req.userId))
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Update trade ─────────────────────────────────────────────────────────────
router.put('/:id', async (req, res) => {
  try {
    const existingResult = await pool.query(
      'SELECT * FROM trades WHERE id = $1 AND user_id = $2',
      [req.params.id, req.userId]
    )
    if (!existingResult.rows[0]) return res.status(404).json({ error: 'Trade not found' })

    // Wheel legs carry option fields and cycle links that this generic update
    // path knows nothing about — writing through it would recompute pnl with
    // calcPnl and leave the cycle's basis line silently wrong.
    if (existingResult.rows[0].strategy_tag === 'wheel') {
      return res.status(409).json({
        error: 'This is a wheel option leg — edit it from the Wheel tab so the cycle basis stays correct.',
      })
    }

    const { tags = [], ...fields } = req.body
    if (fields.rolled_from_id != null && Number(fields.rolled_from_id) === Number(req.params.id)) {
      return res.status(400).json({ error: 'A trade cannot be rolled from itself' })
    }
    const merged = await withSpread({ ...existingResult.rows[0], ...fields }, req.userId)
    if (merged.error) return res.status(400).json({ error: merged.error })

    let pnl, pnl_percent, r_multiple, status
    if (merged.instrument_type === 'spread') {
      ;({ pnl, pnl_percent, r_multiple, status } = merged)
    } else if (merged.entry_mode === 'direct_pnl' && merged.direct_pnl != null) {
      pnl = merged.direct_pnl - (merged.fees ?? 0); pnl_percent = null; r_multiple = fields.r_multiple !== undefined ? (fields.r_multiple ?? null) : (merged.r_multiple ?? null); status = 'closed'
    } else {
      ;({ pnl, pnl_percent, r_multiple } = calcPnl(
        merged.direction, merged.entry_price, merged.exit_price,
        merged.position_size, merged.fees ?? 0, merged.stop_loss
      ))
      status = merged.exit_price != null ? 'closed' : 'open'
    }

    const NOW = `NOW()`
    await pool.query(`
      UPDATE trades SET
        date=$1, ticker=$2, direction=$3, entry_price=$4, exit_price=$5, stop_loss=$6,
        position_size=$7, fees=$8, strategy_id=$9, timeframe=$10, notes=$11,
        screenshot_path=$12, account_id=$13, status=$14, pnl=$15, pnl_percent=$16,
        r_multiple=$17, confidence=$18, emotions=$19, mistakes=$20, setup=$21,
        emotion_intensity=$22, rules_followed=$23, rules_broken=$24,
        entry_mode=$25, direct_pnl=$26, confluences=$27, pd_arrays=$28, bias=$29, smt_divergence=$30,
        ${EXTRA_COLS.map((c, i) => `${c}=$${33 + i}`).join(', ')},
        updated_at=${NOW}
      WHERE id=$31 AND user_id=$32
    `, [
      merged.date, merged.ticker, merged.direction, merged.entry_price, merged.exit_price, merged.stop_loss,
      merged.position_size, merged.fees, merged.strategy_id, merged.timeframe, merged.notes,
      merged.screenshot_path, merged.account_id, status, pnl, pnl_percent,
      r_multiple, merged.confidence, merged.emotions, merged.mistakes, merged.setup,
      merged.emotion_intensity, merged.rules_followed, merged.rules_broken,
      merged.entry_mode, merged.direct_pnl, merged.confluences ?? [], merged.pd_arrays ?? [],
      merged.bias || null, merged.smt_divergence ?? null,
      req.params.id, req.userId, ...extraValues(merged),
    ])

    await syncTags(req.params.id, tags, req.userId)
    res.json(await getTradeById(req.params.id, req.userId))
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Get journal entries linked to a trade ────────────────────────────────────
router.get('/:id/journal', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT je.id, je.date, je.title, je.mood
      FROM journal_trade_links jtl
      JOIN journal_entries je ON jtl.journal_id = je.id
      JOIN trades t ON jtl.trade_id = t.id
      WHERE jtl.trade_id = $1 AND t.user_id = $2
      ORDER BY je.date DESC
    `, [req.params.id, req.userId])
    res.json(result.rows)
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Get prev/next trade IDs ───────────────────────────────────────────────────
router.get('/:id/neighbors', async (req, res) => {
  try {
    const tResult = await pool.query(
      'SELECT date, id FROM trades WHERE id = $1 AND user_id = $2',
      [req.params.id, req.userId]
    )
    const trade = tResult.rows[0]
    if (!trade) return res.status(404).json({ error: 'Trade not found' })

    const [prevR, nextR] = await Promise.all([
      pool.query(`SELECT id FROM trades WHERE user_id = $3 AND (date < $1 OR (date = $1 AND id < $2)) ORDER BY date DESC, id DESC LIMIT 1`, [trade.date, trade.id, req.userId]),
      pool.query(`SELECT id FROM trades WHERE user_id = $3 AND (date > $1 OR (date = $1 AND id > $2)) ORDER BY date ASC,  id ASC  LIMIT 1`, [trade.date, trade.id, req.userId]),
    ])
    res.json({ prev: prevR.rows[0]?.id ?? null, next: nextR.rows[0]?.id ?? null })
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Executions CRUD ───────────────────────────────────────────────────────────
router.get('/:id/executions', async (req, res) => {
  try {
    // Verify the trade belongs to this user before returning executions
    const tradeCheck = await pool.query(
      'SELECT id FROM trades WHERE id = $1 AND user_id = $2',
      [req.params.id, req.userId]
    )
    if (!tradeCheck.rows[0]) return res.status(404).json({ error: 'Trade not found' })

    const result = await pool.query('SELECT * FROM executions WHERE trade_id = $1 ORDER BY executed_at ASC, id ASC', [req.params.id])
    res.json(result.rows)
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

router.post('/:id/executions', async (req, res) => {
  try {
    // Verify the trade belongs to this user before inserting executions
    const tradeCheck = await pool.query(
      'SELECT id FROM trades WHERE id = $1 AND user_id = $2',
      [req.params.id, req.userId]
    )
    if (!tradeCheck.rows[0]) return res.status(404).json({ error: 'Trade not found' })

    const { type, price, quantity, fees = 0, executed_at, notes } = req.body
    const result = await pool.query(`
      INSERT INTO executions (trade_id, type, price, quantity, fees, executed_at, notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id
    `, [req.params.id, type, price, quantity, fees, executed_at, notes])
    const row = await pool.query('SELECT * FROM executions WHERE id = $1', [result.rows[0].id])
    res.status(201).json(row.rows[0])
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

router.delete('/:id/executions/:execId', async (req, res) => {
  try {
    // Verify the trade belongs to this user before deleting executions
    const tradeCheck = await pool.query(
      'SELECT id FROM trades WHERE id = $1 AND user_id = $2',
      [req.params.id, req.userId]
    )
    if (!tradeCheck.rows[0]) return res.status(404).json({ error: 'Trade not found' })

    await pool.query('DELETE FROM executions WHERE id = $1 AND trade_id = $2', [req.params.execId, req.params.id])
    res.json({ success: true })
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Roll chain: every spread linked by rolled_from_id, root first ──────────────
router.get('/:id/chain', async (req, res) => {
  try {
    const r = await pool.query(`
      WITH RECURSIVE up AS (
        SELECT id, rolled_from_id FROM trades WHERE id = $1 AND user_id = $2
        UNION
        SELECT t.id, t.rolled_from_id FROM trades t JOIN up ON t.id = up.rolled_from_id WHERE t.user_id = $2
      ), down AS (
        SELECT id FROM up WHERE rolled_from_id IS NULL
        UNION
        SELECT t.id FROM trades t JOIN down d ON t.rolled_from_id = d.id WHERE t.user_id = $2
      )
      SELECT t.id, t.date, t.ticker, t.option_type, t.spread_side, t.strike, t.long_strike, t.expiry,
             t.contracts, t.status, t.pnl, t.exit_reason, t.is_paper
      FROM trades t JOIN down d ON d.id = t.id
      WHERE t.user_id = $2
      ORDER BY t.date, t.id
    `, [req.params.id, req.userId])
    res.json(r.rows)
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Delete trade ─────────────────────────────────────────────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT id, strategy_tag FROM trades WHERE id = $1 AND user_id = $2',
      [req.params.id, req.userId]
    )
    if (!r.rows[0]) return res.status(404).json({ error: 'Trade not found' })
    if (r.rows[0].strategy_tag === 'wheel') {
      return res.status(409).json({
        error: 'This is a wheel option leg — delete it from the Wheel tab so its cycle is recomputed.',
      })
    }
    await pool.query('DELETE FROM trades WHERE id = $1 AND user_id = $2', [req.params.id, req.userId])
    res.json({ success: true })
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Helpers ───────────────────────────────────────────────────────────────────

// Paper flag + spread columns, written by both INSERT and UPDATE.
const EXTRA_COLS = [
  'is_paper', 'instrument_type', 'option_type', 'strike', 'long_strike', 'expiry', 'contracts',
  'spread_side', 'cash_settled', 'entry_time', 'exit_time', 'level_price', 'level_note',
  'exit_reason', 'pnl_mode', 'entry_legs', 'spread_exits', 'settlement_price',
  'max_profit', 'max_loss', 'rolled_from_id', 'exit_date',
]
const JSON_COLS = new Set(['entry_legs', 'spread_exits'])
function extraValues(f) {
  return EXTRA_COLS.map((c) => {
    if (c === 'is_paper') return f.is_paper === true
    if (c === 'instrument_type') return f.instrument_type || 'stock'
    const v = f[c] === '' || f[c] === undefined ? null : f[c]
    return JSON_COLS.has(c) && v != null ? JSON.stringify(v) : v
  })
}

/**
 * For a spread, re-derive every figure with the shared engine — the client's
 * numbers are never stored as sent. Non-spread trades pass through with their
 * spread columns cleared so a stale form can't leave them half-filled.
 */
async function withSpread(f, userId) {
  if (f.rolled_from_id != null && f.rolled_from_id !== '') {
    const own = await pool.query('SELECT id FROM trades WHERE id = $1 AND user_id = $2', [f.rolled_from_id, userId])
    if (!own.rows[0]) return { error: 'Rolled-from trade not found' }
  }
  if (f.instrument_type !== 'spread') {
    if (f.strategy_tag === 'wheel') return f
    return { ...f, long_strike: null, spread_side: null, cash_settled: null, level_price: null, level_note: null,
      exit_reason: null, pnl_mode: null, entry_legs: null, spread_exits: null, settlement_price: null,
      max_profit: null, max_loss: null }
  }
  const r = computeSpread(f)
  if (r.errors.length) return { error: r.errors.join('. ') }
  const direct = (f.pnl_mode || 'net') === 'direct'
  return {
    ...f,
    ticker: String(f.ticker ?? '').toUpperCase(),
    direction: f.spread_side === 'credit' ? 'short' : 'long',
    entry_price: r.entry_price, exit_price: r.exit_price, position_size: Number(f.contracts),
    contracts: Number(f.contracts), stop_loss: null,
    pnl: r.pnl, pnl_percent: r.pnl_percent ?? null, r_multiple: r.r_multiple ?? null, status: r.status,
    exit_date: r.exit_date, exit_time: r.exit_time, max_profit: r.max_profit, max_loss: r.max_loss,
    spread_exits: r.exits, pnl_mode: f.pnl_mode || 'net',
    entry_mode: direct ? 'direct_pnl' : 'entry_exit', direct_pnl: direct ? Number(f.direct_pnl) : null,
  }
}
async function syncTags(tradeId, tagIds, userId) {
  await pool.query('DELETE FROM trade_tags WHERE trade_id = $1', [tradeId])
  for (const tagId of tagIds) {
    await pool.query('INSERT INTO trade_tags (trade_id, tag_id) SELECT $1, id FROM tags WHERE id = $2 AND user_id = $3 ON CONFLICT DO NOTHING', [tradeId, tagId, userId])
  }
}

async function getTradeById(id, userId) {
  const result = await pool.query(`
    SELECT t.*, s.name as strategy_name,
           ${TAG_AGG}
    FROM trades t
    LEFT JOIN strategies s ON t.strategy_id=s.id AND s.user_id=t.user_id
    LEFT JOIN trade_tags tt ON t.id = tt.trade_id
    LEFT JOIN tags tg ON tt.tag_id=tg.id AND tg.user_id=t.user_id
    WHERE t.id = $1 AND t.user_id = $2
    GROUP BY t.id, s.name
  `, [id, userId])
  const trade = formatTrade(result.rows[0])
  if (!trade) return null
  const gates = await gateInfoFor([trade.id], userId)
  return { ...trade, ...(gates.get(trade.id) ?? NO_GATE) }
}

// ── Pre-Entry Gate link ───────────────────────────────────────────────────────
// A trade is a rulebreak when it is linked to a gate check whose verdict was
// NO_TRADE. That is derived here rather than stored on `trades`, so the flag can
// never drift from the link that produced it.
//
// Run as a separate query, not a join, for two reasons: the trade queries above
// stay byte-for-byte unchanged, and a database that has not had
// gate_migration.sql applied yet degrades to "no gate info" instead of breaking
// the trade log outright.
const NO_GATE = { gate_check_id: null, gate_verdict: null, gate_grade: null, gate_checked_at: null, is_rulebreak: false }

async function gateInfoFor(tradeIds, userId) {
  const map = new Map()
  if (!tradeIds.length) return map
  try {
    const r = await pool.query(`
      SELECT linked_trade_id, id, verdict, grade, created_at
      FROM gate_checks
      WHERE user_id = $1 AND linked_trade_id = ANY($2::int[])
    `, [userId, tradeIds])
    for (const g of r.rows) {
      map.set(g.linked_trade_id, {
        gate_check_id:   g.id,
        gate_verdict:    g.verdict,
        gate_grade:      g.grade,
        gate_checked_at: g.created_at,
        is_rulebreak:    g.verdict === 'NO_TRADE',
      })
    }
  } catch (err) {
    // undefined_table — gate_migration.sql has not been applied on this database.
    if (err.code !== '42P01') throw err
  }
  return map
}

function formatTrade(t) {
  if (!t) return null
  const tags = t.tag_ids
    ? t.tag_ids.split(',').map((id, i) => ({
        id: Number(id),
        name: t.tag_names?.split(',')[i],
        color: t.tag_colors?.split(',')[i],
      }))
    : []
  const { tag_ids, tag_names, tag_colors, ...rest } = t
  return { ...rest, tags }
}

export default router
