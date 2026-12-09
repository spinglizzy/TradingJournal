/**
 * Vertical spread maths — pure, shared by the trade form (live preview) and
 * server/routes/trades.js (which re-derives everything on save, so a stale or
 * tampered client can never store a figure these rules don't produce). Same
 * split as gateVerdict.js. spread-tests.mjs holds the worked cases.
 *
 * Prices are per share (the broker quote: 1.20 = $120 per contract).
 * `strike` is the SHORT strike, `long_strike` the long one.
 * Every loss is sized as a full loss, so risk = max loss and R = P&L ÷ max loss.
 */

export const INDEX_UNDERLYINGS = ['SPX', 'NDX', 'XSP', 'SPY', 'QQQ']
export const CASH_SETTLED = ['SPX', 'NDX', 'XSP']
export const EXIT_REASONS = {
  level_touch: 'Level touch', time_stop: 'Time stop', target: 'Target',
  expired_worthless: 'Expired worthless', expired_itm: 'Expired ITM', rolled: 'Rolled',
}
export const INDEX_CUTOFF = '10:30'
export const EXPIRY_CLOSE = '16:00'

const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v))

export const structureLabel = (side, type) => `${type === 'call' ? 'Call' : 'Put'} ${side === 'debit' ? 'debit' : 'credit'}`

/** Net per-spread price from two leg fills. Credit: short − long; debit: long − short (entry and exit alike). */
export function netFromLegs(side, short, long) {
  const s = num(short), l = num(long)
  if (s == null || l == null) return null
  return side === 'debit' ? l - s : s - l
}

/** What the spread is worth at expiry for a settlement price, capped at the width. */
export function expiryValue(type, short, long, settlement) {
  const hi = Math.max(short, long), lo = Math.min(short, long), S = num(settlement)
  if (S == null) return null
  const v = type === 'put' ? hi - S : S - lo
  return Math.min(Math.max(v, 0), hi - lo)
}

/** P&L in $ of closing n spreads at `exit`, before fees. */
export const closePnl = (side, entry, exit, n) => (side === 'debit' ? exit - entry : entry - exit) * n * 100

/** Width, max profit/loss, breakeven and return on risk for an entry. */
export function geometry({ side, type, short, long, entry, contracts }) {
  const width = Math.abs(short - long)
  const mult  = contracts * 100
  if (side === 'debit') {
    return {
      width, max_loss: entry * mult, max_profit: (width - entry) * mult,
      breakeven: type === 'call' ? long + entry : long - entry,
      return_on_risk: (width - entry) / entry,
    }
  }
  return {
    width, max_profit: entry * mult, max_loss: (width - entry) * mult,
    breakeven: type === 'put' ? short - entry : short + entry,
    return_on_risk: entry / (width - entry),
  }
}

const mins = (date, time) => {
  if (!date || !/^\d{1,2}:\d{2}$/.test(time ?? '')) return null
  const [y, m, d] = date.split('-').map(Number)
  const [h, mi] = time.split(':').map(Number)
  // shortcut: both times are NY wall clock, so a hold spanning a DST change is off by an hour; fine for spreads held days, not weeks
  return Date.UTC(y, m - 1, d) / 60000 + h * 60 + mi
}

/**
 * Everything derived about one spread trade. Input is the trade row shape:
 *   spread_side, option_type, strike, long_strike, contracts, fees, ticker, date, entry_time,
 *   pnl_mode ('net'|'legs'|'direct'), entry_price | entry_legs {short,long}, direct_pnl,
 *   spread_exits [{contracts, price | short,long, kind?, date, time}], settlement_price, expiry
 * An exit `kind` of 'expired_worthless' or 'expired_itm' is priced here, never from the client.
 * Returns { errors, warnings, flags, ...figures }; errors mean "do not save".
 */
export function computeSpread(t) {
  const errors = [], warnings = [], flags = []
  const side = t.spread_side, type = t.option_type, mode = t.pnl_mode || 'net'
  const short = num(t.strike), long = num(t.long_strike), contracts = num(t.contracts)
  const fees = num(t.fees) ?? 0

  if (!['credit', 'debit'].includes(side)) errors.push('Pick credit or debit')
  if (!['put', 'call'].includes(type)) errors.push('Pick put or call')
  if (short == null || long == null || short === long) errors.push('Enter two different strikes')
  if (!(contracts > 0) || !Number.isInteger(contracts)) errors.push('Contracts must be a whole number above 0')
  if (errors.length) return { errors, warnings, flags }

  // The long leg protects the short one: it sits further out of the money.
  const shortIsHigher = short > long
  const wantHigher = (side === 'credit') === (type === 'put')
  if (shortIsHigher !== wantHigher) {
    errors.push(`For a ${structureLabel(side, type).toLowerCase()} spread the short strike must be ${wantHigher ? 'above' : 'below'} the long strike`)
  }

  const entry = mode === 'legs' ? netFromLegs(side, t.entry_legs?.short, t.entry_legs?.long) : num(t.entry_price)
  const width = Math.abs(short - long)
  if (entry == null) errors.push(side === 'credit' ? 'Enter the credit received' : 'Enter the debit paid')
  else if (!(entry > 0 && entry < width)) errors.push(`Net ${side} must be above 0 and below the width (${width})`)
  if (errors.length) return { errors, warnings, flags }

  const g = geometry({ side, type, short, long, entry, contracts })
  const out = { ...g, entry_price: entry, structure: structureLabel(side, type) }

  // Exits, each priced in $ per spread.
  const exits = (t.spread_exits ?? []).map((x) => {
    let price
    if (x.kind === 'expired_worthless') price = 0
    else if (x.kind === 'expired_itm') price = expiryValue(type, short, long, t.settlement_price)
    else if (mode === 'legs') price = netFromLegs(side, x.short, x.long)
    else price = num(x.price)
    return { ...x, contracts: num(x.contracts), price }
  })
  const closed = exits.reduce((s, x) => s + (x.contracts ?? 0), 0)
  if (exits.some((x) => !(x.contracts > 0))) errors.push('Each close needs a contract count')
  if (closed > contracts) errors.push(`Closes total ${closed} contracts but only ${contracts} were opened`)
  if (exits.some((x) => x.kind === 'expired_itm') && num(t.settlement_price) == null) errors.push('Enter the settlement price')
  if (mode !== 'direct' && exits.some((x) => x.price == null)) errors.push('Every close needs a price')
  if (mode !== 'direct' && exits.some((x) => x.price < 0 || x.price > width)) errors.push(`A close price must be between 0 and the width (${width})`)
  if (errors.length) return { errors, warnings, flags }

  const isClosed = mode === 'direct' ? num(t.direct_pnl) != null : closed === contracts
  const last = exits.length ? exits[exits.length - 1] : null
  out.status = isClosed ? 'closed' : 'open'
  out.exits = exits
  out.contracts_closed = closed
  out.exit_date = isClosed ? (last?.date || t.exit_date || t.date) : null
  out.exit_time = isClosed ? (last?.time || null) : null

  if (mode === 'direct') {
    out.exit_price = null
    out.pnl = isClosed ? num(t.direct_pnl) - fees : null
  } else {
    const gross = exits.reduce((s, x) => s + closePnl(side, entry, x.price, x.contracts), 0)
    out.realised_so_far = gross
    out.exit_price = closed ? exits.reduce((s, x) => s + x.price * x.contracts, 0) / closed : null
    out.pnl = isClosed ? gross - fees : null
    if (exits.some((x) => x.price === 0 && !x.kind)) out.zero_exit = true
  }

  if (out.pnl != null) {
    out.pnl_percent = (out.pnl / g.max_loss) * 100
    out.r_multiple  = out.pnl / g.max_loss
    if (out.pnl > g.max_profit + 0.005) warnings.push('P&L is above the max profit — check for a typo or a sign error')
    if (out.pnl < -(g.max_loss + fees) - 0.005) warnings.push('P&L is below the max loss — check for a typo or a sign error')
  }

  const a = mins(t.date, t.entry_time), b = isClosed ? mins(out.exit_date, out.exit_time) : null
  out.hold_minutes = a != null && b != null ? b - a : null
  if (out.hold_minutes != null && out.hold_minutes < 0) warnings.push('Exit time is before the entry time')

  if (INDEX_UNDERLYINGS.includes(String(t.ticker ?? '').toUpperCase()) && isClosed && out.exit_time &&
      (out.exit_date !== t.date || out.exit_time > INDEX_CUTOFF)) {
    flags.push('Held past 10:30 NY')
  }
  return { errors, warnings, flags, ...out }
}

/** Expected outcome of an expiry button for the contracts still open, for the button label. */
export function expiryPreview(t, kind) {
  const remaining = (num(t.contracts) ?? 0) - (t.spread_exits ?? []).reduce((s, x) => s + (num(x.contracts) ?? 0), 0)
  if (remaining <= 0) return null
  const r = computeSpread({
    ...t, pnl_mode: t.pnl_mode === 'direct' ? 'net' : t.pnl_mode,
    spread_exits: [...(t.spread_exits ?? []), { contracts: remaining, kind, date: t.expiry, time: EXPIRY_CLOSE }],
  })
  return r.errors.length ? null : r
}

/** Combined P&L of a roll chain: every booked leg of it. */
export const chainTotal = (rows) => rows.reduce((s, r) => s + (r.pnl == null ? 0 : Number(r.pnl)), 0)
