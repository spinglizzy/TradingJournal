// Spread form state <-> trade row / API payload. Pure; the maths is server/lib/spreadEngine.js.
import { CASH_SETTLED } from '../../server/lib/spreadEngine.js'

export const emptySpread = () => ({
  spread_side: 'credit', option_type: 'put', cash_settled: null, expiry: '', strike: '', long_strike: '',
  contracts: '', entry_time: '', pnl_mode: 'net', entry_price: '', entry_legs: { short: '', long: '' },
  direct_pnl: '', spread_exits: [], settlement_price: '', exit_reason: '', level_price: '', level_note: '',
  setup: '', fees: '', rolled_from_id: null,
})

/** Form state from a saved trade row. */
export function spreadFromTrade(t) {
  const exits = Array.isArray(t.spread_exits) ? t.spread_exits : []
  return {
    ...emptySpread(),
    spread_side: t.spread_side, option_type: t.option_type, cash_settled: t.cash_settled,
    expiry: t.expiry ?? '', strike: t.strike ?? '', long_strike: t.long_strike ?? '', contracts: t.contracts ?? '',
    entry_time: t.entry_time ?? '', pnl_mode: t.pnl_mode || 'net', entry_price: t.entry_price ?? '',
    entry_legs: t.entry_legs ?? { short: '', long: '' }, direct_pnl: t.direct_pnl ?? '',
    // Direct mode stores exit date/time only; keep its one row so they survive an edit.
    spread_exits: exits.map((x) => ({ ...x, price: x.kind ? '' : (x.price ?? '') })),
    settlement_price: t.settlement_price ?? '', exit_reason: t.exit_reason ?? '',
    level_price: t.level_price ?? '', level_note: t.level_note ?? '', setup: t.setup ?? '',
    fees: t.fees ?? '', rolled_from_id: t.rolled_from_id ?? null,
  }
}

const n = (v) => (v === '' || v == null ? null : Number(v))

/** The engine's input / the API payload, from form state + the shared form fields. */
export function spreadPayload(s, { ticker, date }) {
  const direct = s.pnl_mode === 'direct'
  return {
    instrument_type: 'spread', ticker, date,
    spread_side: s.spread_side, option_type: s.option_type,
    cash_settled: s.cash_settled ?? CASH_SETTLED.includes(String(ticker ?? '').toUpperCase()),
    expiry: s.expiry || null, strike: n(s.strike), long_strike: n(s.long_strike), contracts: n(s.contracts),
    entry_time: s.entry_time || null, pnl_mode: s.pnl_mode,
    entry_price: s.pnl_mode === 'legs' ? null : n(s.entry_price),
    entry_legs: s.pnl_mode === 'legs' ? { short: n(s.entry_legs.short), long: n(s.entry_legs.long) } : null,
    direct_pnl: direct ? n(s.direct_pnl) : null,
    spread_exits: s.spread_exits.map((x) => ({
      contracts: direct ? n(s.contracts) : n(x.contracts), date: x.date || null, time: x.time || null,
      ...(x.kind ? { kind: x.kind } : s.pnl_mode === 'legs' ? { short: n(x.short), long: n(x.long) } : { price: n(x.price) }),
    })),
    settlement_price: n(s.settlement_price), exit_reason: s.exit_reason || null,
    level_price: n(s.level_price), level_note: s.level_note || null, setup: s.setup || null,
    fees: n(s.fees) ?? 0, rolled_from_id: s.rolled_from_id,
  }
}
