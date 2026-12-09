import { Router } from 'express'
import pool, { calcPnl } from '../db.js'
import { parseCSV } from '../lib/csv.js'

const router = Router()

// ── Preview CSV ───────────────────────────────────────────────────────────────
router.post('/preview', (req, res) => {
  const { csv } = req.body
  if (!csv) return res.status(400).json({ error: 'No CSV data provided' })
  const rows = parseCSV(csv)
  if (rows.length < 2) return res.status(400).json({ error: 'CSV has no data rows' })
  const headers = rows[0]
  const preview = rows.slice(1,11).map(row => {
    const obj = {}
    headers.forEach((h, i) => { obj[h] = row[i] ?? '' })
    return obj
  })
  res.json({ headers, preview, total_rows: rows.length - 1 })
})

// ── Import trades ─────────────────────────────────────────────────────────────
router.post('/run', async (req, res) => {
  const { csv, mappings, defaults={}, account_id } = req.body
  if (!csv || !mappings) return res.status(400).json({ error: 'csv and mappings are required' })

  const rows = parseCSV(csv)
  if (rows.length < 2) return res.status(400).json({ error: 'CSV has no data rows' })

  const headers  = rows[0]
  const dataRows = rows.slice(1)
  const FIELDS   = ['date','ticker','direction','entry_price','exit_price','stop_loss','position_size','fees','notes','setup','timeframe']

  let imported=0, skipped=0
  const duplicates=[], errors=[]

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    for (let i=0; i<dataRows.length; i++) {
      const row = dataRows[i]
      const rowObj = {}
      headers.forEach((h, idx) => { rowObj[h] = row[idx] ?? '' })

      const trade = { ...defaults }
      for (const field of FIELDS) {
        const col = mappings[field]
        if (col && rowObj[col] !== undefined && rowObj[col] !== '') trade[field] = rowObj[col]
      }

      if (!trade.date || !trade.ticker || !trade.entry_price || !trade.position_size) {
        errors.push({ row:i+2, reason:'Missing required fields (date, ticker, entry_price, position_size)' })
        skipped++; continue
      }

      if (trade.direction) {
        const d = String(trade.direction).toLowerCase()
        if (d==='buy'||d==='long'||d==='b'||d==='bot')   trade.direction = 'long'
        else if (d==='sell'||d==='short'||d==='s'||d==='sld') trade.direction = 'short'
        else                                       trade.direction = 'long'
      } else { trade.direction = 'long' }

      trade.ticker = String(trade.ticker).toUpperCase().trim()
      const toNum = v => { const n=parseFloat(String(v).replace(/[,$]/g,'')); return isNaN(n)?null:n }
      trade.entry_price   = toNum(trade.entry_price)
      trade.exit_price    = toNum(trade.exit_price)
      trade.stop_loss     = toNum(trade.stop_loss)
      trade.position_size = toNum(trade.position_size)
      trade.fees          = toNum(trade.fees) ?? 0

      if (!trade.entry_price || !trade.position_size) {
        errors.push({ row:i+2, reason:'Invalid numeric values for entry_price or position_size' })
        skipped++; continue
      }

      // Duplicate check (scoped to this user)
      const dupSql = account_id
        ? `SELECT id FROM trades WHERE ticker=$1 AND date=$2 AND entry_price=$3 AND account_id=$4 AND user_id=$5 LIMIT 1`
        : `SELECT id FROM trades WHERE ticker=$1 AND date=$2 AND entry_price=$3 AND user_id=$4 LIMIT 1`
      const dupParams = account_id
        ? [trade.ticker, trade.date, trade.entry_price, account_id, req.userId]
        : [trade.ticker, trade.date, trade.entry_price, req.userId]
      const dupR = await client.query(dupSql, dupParams)
      if (dupR.rows[0]) {
        duplicates.push({ row:i+2, ticker:trade.ticker, date:trade.date, existing_id:dupR.rows[0].id })
        skipped++; continue
      }

      const { pnl, pnl_percent, r_multiple } = calcPnl(
        trade.direction, trade.entry_price, trade.exit_price,
        trade.position_size, trade.fees, trade.stop_loss
      )
      const status = trade.exit_price != null ? 'closed' : 'open'

      await client.query(`
        INSERT INTO trades (date,ticker,direction,entry_price,exit_price,stop_loss,
          position_size,fees,notes,setup,timeframe,account_id,status,pnl,pnl_percent,r_multiple,user_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      `, [
        trade.date, trade.ticker, trade.direction, trade.entry_price,
        trade.exit_price??null, trade.stop_loss??null, trade.position_size, trade.fees,
        trade.notes??null, trade.setup??null, trade.timeframe??null,
        account_id??null, status, pnl, pnl_percent, r_multiple, req.userId,
      ])
      imported++
    }

    await client.query('COMMIT')
    res.json({ imported, skipped, duplicates, errors })
  } catch (err) {
    await client.query('ROLLBACK')
    res.status(500).json({ error: err.message })
  } finally {
    client.release()
  }
})

// ── Export trades as CSV ──────────────────────────────────────────────────────
router.get('/csv', async (req, res) => {
  try {
    const { account_id, from, to, status } = req.query
    const p = [req.userId]
    const w = ['t.user_id = $1']
    if (account_id) w.push(`t.account_id = $${p.push(account_id)}`)
    if (from)       w.push(`t.date >= $${p.push(from)}`)
    if (to)         w.push(`t.date <= $${p.push(to)}`)
    if (status)     w.push(`t.status = $${p.push(status)}`)

    const r = await pool.query(`
      SELECT t.*, s.name as strategy_name, a.name as account_name,
             STRING_AGG(tg.name, ',' ORDER BY tg.id) as tag_names
      FROM trades t
      LEFT JOIN strategies s ON t.strategy_id=s.id AND s.user_id=t.user_id
      LEFT JOIN accounts a ON t.account_id=a.id AND a.user_id=t.user_id
      LEFT JOIN trade_tags tt ON t.id=tt.trade_id
      LEFT JOIN tags tg ON tt.tag_id=tg.id AND tg.user_id=t.user_id
      WHERE ${w.join(' AND ')}
      GROUP BY t.id, s.name, a.name
      ORDER BY t.date DESC, t.id DESC
    `, p)

    const HEADERS = [
      'id','date','ticker','direction','entry_price','exit_price','stop_loss',
      'position_size','fees','pnl','pnl_percent','r_multiple','status',
      'strategy_name','account_name','setup','timeframe','confidence',
      'emotions','mistakes','rules_followed','rules_broken',
      'mfe','mae','emotion_intensity','notes','tags',
      'is_paper','instrument_type','option_type','spread_side','strike','long_strike','expiry','contracts',
      'entry_time','exit_date','exit_time','exit_reason','max_profit','max_loss','level_price','level_note','rolled_from_id',
    ]

    function escCsv(val) {
      if (val == null) return ''
      const s = String(val)
      if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g,'""')}"`
      return s
    }

    const csvRows = [
      HEADERS.join(','),
      ...r.rows.map(t => HEADERS.map(h => {
        if (h === 'tags') return escCsv(t.tag_names || '')
        return escCsv(t[h])
      }).join(',')),
    ]

    res.setHeader('Content-Type', 'text/csv')
    res.setHeader('Content-Disposition', 'attachment; filename="trades-export.csv"')
    res.send(csvRows.join('\n'))
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Export full database backup as JSON ───────────────────────────────────────
router.get('/json', async (req, res) => {
  try {
    const uid = req.userId
    const [accounts, trades, tags, strategies, journal, goals, achievements, transactions, journalLinks] = await Promise.all([
      pool.query('SELECT * FROM accounts WHERE user_id=$1', [uid]),
      pool.query(`SELECT t.*, STRING_AGG(tt.tag_id::text, ',' ORDER BY tt.tag_id) as tag_ids FROM trades t LEFT JOIN trade_tags tt ON t.id=tt.trade_id WHERE t.user_id=$1 GROUP BY t.id`, [uid]),
      pool.query('SELECT * FROM tags WHERE user_id=$1', [uid]),
      pool.query('SELECT * FROM strategies WHERE user_id=$1', [uid]),
      pool.query('SELECT * FROM journal_entries WHERE user_id=$1', [uid]),
      pool.query('SELECT * FROM goals WHERE user_id=$1', [uid]),
      pool.query('SELECT * FROM achievements WHERE user_id=$1 AND earned_at IS NOT NULL', [uid]),
      pool.query('SELECT at.* FROM account_transactions at JOIN accounts a ON at.account_id=a.id WHERE a.user_id=$1', [uid]),
      pool.query('SELECT jl.journal_id, jl.trade_id FROM journal_trade_links jl JOIN journal_entries j ON jl.journal_id=j.id WHERE j.user_id=$1', [uid]),
    ])

    const data = {
      exported_at: new Date().toISOString(),
      version: 1,
      accounts:             accounts.rows,
      trades:               trades.rows,
      tags:                 tags.rows,
      strategies:           strategies.rows,
      journal_entries:      journal.rows,
      goals:                goals.rows,
      achievements:         achievements.rows,
      account_transactions: transactions.rows,
      journal_trade_links:  journalLinks.rows,
    }

    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Content-Disposition', 'attachment; filename="tradelog-backup.json"')
    res.send(JSON.stringify(data, null, 2))
  } catch (err) {
    console.error(err); res.status(500).json({ error: err.message })
  }
})

// ── Restore from JSON backup ──────────────────────────────────────────────────
router.post('/restore', async (req, res) => {
  const { data, mode='merge' } = req.body
  if (!data || typeof data !== 'object') return res.status(400).json({ error: 'Invalid backup data' })
  if (data.version !== 1)                return res.status(400).json({ error: 'Unsupported backup version' })

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const stats = { accounts:0, strategies:0, tags:0, trades:0, journal:0, goals:0, achievements:0 }

    if (mode === 'replace') {
      // Backups don't carry wheel_cycles/share_lots, so replacing would orphan the Wheel tab.
      const wheel = await client.query('SELECT 1 FROM wheel_cycles WHERE user_id=$1 LIMIT 1', [req.userId])
      if (wheel.rows[0]) {
        await client.query('ROLLBACK')
        return res.status(409).json({ error: 'Replace would wipe your Wheel tab (backups do not include wheel cycles). Use merge instead.' })
      }
      await client.query('DELETE FROM journal_trade_links WHERE journal_id IN (SELECT id FROM journal_entries WHERE user_id=$1)', [req.userId])
      await client.query('DELETE FROM trade_tags WHERE trade_id IN (SELECT id FROM trades WHERE user_id=$1)', [req.userId])
      await client.query('DELETE FROM executions WHERE trade_id IN (SELECT id FROM trades WHERE user_id=$1)', [req.userId])
      await client.query('DELETE FROM account_transactions WHERE account_id IN (SELECT id FROM accounts WHERE user_id=$1)', [req.userId])
      await client.query('DELETE FROM journal_entries WHERE user_id=$1', [req.userId])
      await client.query('DELETE FROM trades WHERE user_id=$1', [req.userId])
      await client.query('DELETE FROM strategies WHERE user_id=$1', [req.userId])
      await client.query('DELETE FROM tags WHERE user_id=$1', [req.userId])
      await client.query('DELETE FROM accounts WHERE user_id=$1', [req.userId])
      await client.query('DELETE FROM goals WHERE user_id=$1', [req.userId])
      await client.query('DELETE FROM achievements WHERE user_id=$1', [req.userId])
    }

    // Accounts
    const accountIdMap = {}
    for (const a of (data.accounts ?? [])) {
      const { id:oldId, created_at, ...fields } = a
      const ex = await client.query('SELECT id FROM accounts WHERE name=$1 AND user_id=$2', [fields.name, req.userId])
      if (ex.rows[0]) {
        accountIdMap[oldId] = ex.rows[0].id
      } else {
        const r = await client.query(`
          INSERT INTO accounts (name,broker_name,currency,starting_balance,commission_type,commission_value,pnl_method,is_default,user_id,created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id
        `, [fields.name, fields.broker_name||'', fields.currency||'USD', fields.starting_balance||0,
            fields.commission_type||'fixed', fields.commission_value||0, fields.pnl_method||'basic',
            fields.is_default||0, req.userId, created_at])
        accountIdMap[oldId] = r.rows[0].id
        stats.accounts++
      }
    }

    // Strategies
    const stratIdMap = {}
    for (const s of (data.strategies ?? [])) {
      const { id:oldId, created_at, ...fields } = s
      const ex = await client.query('SELECT id FROM strategies WHERE name=$1 AND user_id=$2', [fields.name, req.userId])
      if (ex.rows[0]) {
        stratIdMap[oldId] = ex.rows[0].id
      } else {
        const r = await client.query(`
          INSERT INTO strategies (name,description,rich_description,entry_rules,exit_rules,market_conditions,timeframe,checklist,default_fields,screenshot_path,user_id,created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id
        `, [fields.name, fields.description||'', fields.rich_description||'', fields.entry_rules||'',
            fields.exit_rules||'', fields.market_conditions||'', fields.timeframe||'',
            fields.checklist||'[]', fields.default_fields||'{}', fields.screenshot_path||null, req.userId, created_at])
        stratIdMap[oldId] = r.rows[0].id
        stats.strategies++
      }
    }

    // Tags
    const tagIdMap = {}
    for (const t of (data.tags ?? [])) {
      const { id:oldId, ...fields } = t
      const ex = await client.query('SELECT id FROM tags WHERE name=$1 AND user_id=$2', [fields.name, req.userId])
      if (ex.rows[0]) {
        tagIdMap[oldId] = ex.rows[0].id
      } else {
        const r = await client.query('INSERT INTO tags (name,color,user_id) VALUES ($1,$2,$3) RETURNING id', [fields.name, fields.color||'#6366f1', req.userId])
        tagIdMap[oldId] = r.rows[0].id
        stats.tags++
      }
    }

    // Trades
    const tradeIdMap = {}
    for (const t of (data.trades ?? [])) {
      const { id:oldId, tag_ids, strategy_name, account_name, ...fields } = t
      // Ids not in this backup's maps would point at someone else's rows — drop them.
      fields.account_id  = accountIdMap[fields.account_id] ?? null
      fields.strategy_id = stratIdMap[fields.strategy_id] ?? null
      if (fields.strategy_tag === 'wheel') continue  // wheel legs need their cycle, which backups don't carry

      const dup = await client.query('SELECT id FROM trades WHERE ticker=$1 AND date=$2 AND entry_price=$3 AND user_id=$4', [fields.ticker, fields.date, fields.entry_price, req.userId])
      if (dup.rows[0]) { tradeIdMap[oldId]=dup.rows[0].id; continue }

      const r = await client.query(`
        INSERT INTO trades (date,ticker,direction,entry_price,exit_price,stop_loss,position_size,fees,
          strategy_id,timeframe,notes,screenshot_path,account_id,status,pnl,pnl_percent,r_multiple,
          confidence,emotions,mistakes,setup,emotion_intensity,rules_followed,rules_broken,
          exit_date,mfe,mae,user_id,created_at,updated_at,
          entry_mode,direct_pnl,confluences,pd_arrays,bias,smt_divergence)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,
          $31,$32,$33,$34,$35,$36)
        RETURNING id
      `, [
        fields.date, fields.ticker, fields.direction, fields.entry_price, fields.exit_price??null, fields.stop_loss??null,
        fields.position_size, fields.fees??0, fields.strategy_id, fields.timeframe||null, fields.notes||null,
        fields.screenshot_path||null, fields.account_id, fields.status||'open',
        fields.pnl??null, fields.pnl_percent??null, fields.r_multiple??null,
        fields.confidence??null, fields.emotions||null, fields.mistakes||null, fields.setup||null,
        fields.emotion_intensity??null, fields.rules_followed||null, fields.rules_broken||null,
        fields.exit_date||null, fields.mfe??null, fields.mae??null,
        req.userId, fields.created_at||null, fields.updated_at||null,
        fields.entry_mode||'entry_exit', fields.direct_pnl??null, fields.confluences??[], fields.pd_arrays??[],
        fields.bias||null, fields.smt_divergence??null,
      ])

      tradeIdMap[oldId] = r.rows[0].id
      stats.trades++

      const tIds = tag_ids ? String(tag_ids).split(',').filter(Boolean) : []
      for (const oldTagId of tIds) {
        const newTagId = tagIdMap[Number(oldTagId)]
        if (newTagId) {
          await client.query('INSERT INTO trade_tags (trade_id,tag_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [r.rows[0].id, newTagId])
        }
      }
    }

    // Journal entries
    const journalIdMap = {}
    for (const je of (data.journal_entries ?? [])) {
      const { id:oldId, ...fields } = je
      const dup = await client.query('SELECT id FROM journal_entries WHERE date=$1 AND entry_type=$2 AND title=$3 AND user_id=$4', [fields.date, fields.entry_type, fields.title, req.userId])
      if (dup.rows[0]) { journalIdMap[oldId] = dup.rows[0].id; continue }
      const r = await client.query(`
        INSERT INTO journal_entries (date,entry_type,title,content,mood,tags,user_id,created_at,updated_at,plan_data,screenshot_paths)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id
      `, [fields.date, fields.entry_type||'daily', fields.title||'', fields.content||'', fields.mood||null, fields.tags||'[]', req.userId, fields.created_at||null, fields.updated_at||null,
          fields.plan_data??null, fields.screenshot_paths??null])
      journalIdMap[oldId] = r.rows[0].id
      stats.journal++
    }

    // Journal <-> trade links (older backups have none)
    for (const l of (data.journal_trade_links ?? [])) {
      const jid = journalIdMap[l.journal_id], tid = tradeIdMap[l.trade_id]
      if (jid && tid) await client.query('INSERT INTO journal_trade_links (journal_id,trade_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [jid, tid])
    }

    // Account transactions
    for (const tx of (data.account_transactions ?? [])) {
      const { id, created_at, ...fields } = tx
      const accountId = accountIdMap[fields.account_id]
      if (!accountId) continue
      const dup = await client.query('SELECT 1 FROM account_transactions WHERE account_id=$1 AND type=$2 AND amount=$3 AND date=$4 LIMIT 1', [accountId, fields.type, fields.amount, fields.date])
      if (dup.rows[0]) continue
      await client.query(
        'INSERT INTO account_transactions (account_id,type,amount,date,notes,user_id,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [accountId, fields.type, fields.amount, fields.date, fields.notes||'', req.userId, created_at]
      )
    }

    // Goals
    for (const g of (data.goals ?? [])) {
      const { id, created_at, ...fields } = g
      const dup = await client.query('SELECT 1 FROM goals WHERE name=$1 AND metric=$2 AND timeframe=$3 AND user_id=$4 LIMIT 1', [fields.name, fields.metric, fields.timeframe, req.userId])
      if (dup.rows[0]) continue
      await client.query(`INSERT INTO goals (name,metric,target_value,timeframe,direction,active,user_id,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [fields.name, fields.metric, fields.target_value, fields.timeframe, fields.direction, fields.active, req.userId, created_at])
      stats.goals++
    }

    await client.query('COMMIT')
    res.json({ success:true, stats })
  } catch (err) {
    await client.query('ROLLBACK')
    res.status(500).json({ error: err.message })
  } finally {
    client.release()
  }
})

export default router
