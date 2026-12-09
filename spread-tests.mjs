/**
 * Spread engine tests — pure, no DB.   node spread-tests.mjs  (npm run test:spread)
 * Covers: credit/debit formulas, all three P&L modes agreeing, both expiry
 * outcomes, partial closes, roll chains, and the sanity warnings.
 */
import { computeSpread, expiryPreview, expiryValue, netFromLegs, chainTotal } from './server/lib/spreadEngine.js'
import { spreadFromTrade, spreadPayload } from './src/lib/spreadForm.js'

let passed = 0, failed = 0
const near = (a, b) => a != null && Math.abs(a - b) < 1e-9
const eq = (label, actual, want) => {
  const ok = Object.is(actual, want) || (typeof want === 'number' && near(actual, want))
  ok ? passed++ : failed++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `  (expected ${want}, got ${actual})`}`)
}
const group = (n) => console.log('\n' + n)

// SPX 5900/5890 put credit, 2 contracts, 1.50 credit, $2.60 fees
const PCS = { ticker: 'SPX', date: '2026-12-09', entry_time: '09:45', spread_side: 'credit', option_type: 'put',
  strike: 5900, long_strike: 5890, contracts: 2, fees: 2.6, entry_price: 1.5, expiry: '2026-12-09' }
// QQQ 500/505 call debit, 3 contracts, 2.00 debit
const CDS = { ticker: 'QQQ', date: '2026-12-09', entry_time: '09:40', spread_side: 'debit', option_type: 'call',
  strike: 505, long_strike: 500, contracts: 3, fees: 0, entry_price: 2, expiry: '2026-12-12' }

group('credit geometry')
let r = computeSpread(PCS)
eq('width 10', r.width, 10)
eq('max profit = 1.50 × 2 × 100', r.max_profit, 300)
eq('max loss = (10 − 1.50) × 2 × 100', r.max_loss, 1700)
eq('breakeven = short − credit', r.breakeven, 5898.5)
eq('return on risk = 300/1700', r.return_on_risk, 300 / 1700)
eq('call credit breakeven = short + credit', computeSpread({ ...PCS, option_type: 'call', strike: 5900, long_strike: 5910 }).breakeven, 5901.5)

group('debit geometry')
r = computeSpread(CDS)
eq('max loss = 2 × 3 × 100', r.max_loss, 600)
eq('max profit = (5 − 2) × 3 × 100', r.max_profit, 900)
eq('call debit breakeven = long + debit', r.breakeven, 502)
eq('put debit breakeven = long − debit', computeSpread({ ...CDS, option_type: 'put', strike: 495, long_strike: 500 }).breakeven, 498)

group('strike order is checked')
eq('put credit with short below long is refused', computeSpread({ ...PCS, strike: 5890, long_strike: 5900 }).errors.length, 1)
eq('credit above the width is refused', computeSpread({ ...PCS, entry_price: 10 }).errors.length, 1)

group('three P&L modes give the same result — credit')
const netC = computeSpread({ ...PCS, pnl_mode: 'net', spread_exits: [{ contracts: 2, price: 0.4, date: '2026-12-09', time: '10:05' }] })
const legC = computeSpread({ ...PCS, entry_price: null, pnl_mode: 'legs', entry_legs: { short: 3.2, long: 1.7 },
  spread_exits: [{ contracts: 2, short: 0.9, long: 0.5, date: '2026-12-09', time: '10:05' }] })
const dirC = computeSpread({ ...PCS, pnl_mode: 'direct', direct_pnl: 220, spread_exits: [{ contracts: 2, date: '2026-12-09', time: '10:05' }] })
eq('net: (1.50 − 0.40) × 200 − 2.60', netC.pnl, 217.4)
eq('legs match net', legC.pnl, netC.pnl)
eq('direct (220 gross) matches net', dirC.pnl, netC.pnl)
eq('R = pnl / max loss', netC.r_multiple, 217.4 / 1700)
eq('direct R uses the same max loss', dirC.r_multiple, netC.r_multiple)
eq('% of max loss', netC.pnl_percent, 217.4 / 17)
eq('same-day hold is 0 days', netC.hold_days, 0)
eq('same-day index spread is not flagged', netC.flags.length, 0)

group('three P&L modes give the same result — debit')
const netD = computeSpread({ ...CDS, spread_exits: [{ contracts: 3, price: 3.1, date: '2026-12-10', time: '11:00' }] })
const legD = computeSpread({ ...CDS, entry_price: null, pnl_mode: 'legs', entry_legs: { short: 1.5, long: 3.5 },
  spread_exits: [{ contracts: 3, short: 2.0, long: 5.1, date: '2026-12-10', time: '11:00' }] })
const dirD = computeSpread({ ...CDS, pnl_mode: 'direct', direct_pnl: 330, spread_exits: [{ contracts: 3, date: '2026-12-10', time: '11:00' }] })
eq('net: (3.10 − 2.00) × 300', netD.pnl, 330)
eq('legs match net', legD.pnl, 330)
eq('direct matches net', dirD.pnl, 330)
eq('net from legs, debit = long − short', netFromLegs('debit', 1.5, 3.5), 2)
eq('index held overnight is flagged', netD.flags[0], 'Held overnight')
eq('held 1 day', netD.hold_days, 1)
eq('a single stock held overnight is not flagged', computeSpread({ ...CDS, ticker: 'HOOD', spread_exits: [{ contracts: 3, price: 3.1, date: '2026-12-10' }] }).flags.length, 0)

group('expiry — credit')
let w = computeSpread({ ...PCS, spread_exits: [{ contracts: 2, kind: 'expired_worthless', date: '2026-12-09', time: '16:00' }] })
eq('worthless keeps the full credit (max profit − fees)', w.pnl, 300 - 2.6)
let itm = computeSpread({ ...PCS, settlement_price: 5880, spread_exits: [{ contracts: 2, kind: 'expired_itm', date: '2026-12-09', time: '16:00' }] })
eq('settled beyond the long strike = max loss', itm.pnl, -1700 - 2.6)
itm = computeSpread({ ...PCS, settlement_price: 5896, spread_exits: [{ contracts: 2, kind: 'expired_itm' }] })
eq('settled between strikes: value 4, pnl (1.5 − 4) × 200', itm.pnl, -500 - 2.6)
eq('expiry value capped at width', expiryValue('put', 5900, 5890, 5000), 10)

group('expiry — debit')
w = computeSpread({ ...CDS, spread_exits: [{ contracts: 3, kind: 'expired_worthless' }] })
eq('worthless loses the full debit (max loss)', w.pnl, -600)
itm = computeSpread({ ...CDS, settlement_price: 510, spread_exits: [{ contracts: 3, kind: 'expired_itm' }] })
eq('settled beyond the short strike = max profit', itm.pnl, 900)
eq('expiry preview prices the remaining contracts', expiryPreview(CDS, 'expired_worthless').pnl, -600)
eq('a client-sent price is ignored on an expiry row', computeSpread({ ...CDS, spread_exits: [{ contracts: 3, kind: 'expired_worthless', price: 4 }] }).pnl, -600)

group('partial closes')
const part = computeSpread({ ...PCS, contracts: 3, spread_exits: [{ contracts: 1, price: 0.5 }] })
eq('still open after closing 1 of 3', part.status, 'open')
eq('no booked P&L yet', part.pnl, null)
eq('realised so far (1.5 − 0.5) × 100', part.realised_so_far, 100)
const full = computeSpread({ ...PCS, contracts: 3, spread_exits: [{ contracts: 1, price: 0.5 }, { contracts: 2, price: 1.25 }] })
eq('blended: 100 + 50 − 2.60', full.pnl, 147.4)
eq('blended exit price', full.exit_price, (0.5 + 2.5) / 3)
eq('closing more than opened is refused', computeSpread({ ...PCS, spread_exits: [{ contracts: 3, price: 0.1 }] }).errors.length, 1)

group('warnings')
eq('direct P&L above max profit warns', computeSpread({ ...PCS, pnl_mode: 'direct', direct_pnl: 900 }).warnings.length, 1)
eq('direct P&L below max loss warns', computeSpread({ ...PCS, pnl_mode: 'direct', direct_pnl: -2500 }).warnings.length, 1)
eq('a manual exit of 0 is reported', computeSpread({ ...PCS, spread_exits: [{ contracts: 2, price: 0 }] }).zero_exit, true)

group('roll chains')
eq('chain total sums booked legs', chainTotal([{ pnl: -120 }, { pnl: 80.5 }, { pnl: null }, { pnl: '45' }]), 5.5)

group('form round trip: saved row → form → payload gives the same P&L')
for (const [name, row] of [
  ['net credit', { ...PCS, pnl_mode: 'net', spread_exits: [{ contracts: 2, price: 0.4, date: '2026-12-09', time: '10:05' }] }],
  ['legs debit', { ...CDS, entry_price: null, pnl_mode: 'legs', entry_legs: { short: 1.5, long: 3.5 }, spread_exits: [{ contracts: 3, short: 2, long: 5.1 }] }],
  ['direct credit', { ...PCS, pnl_mode: 'direct', direct_pnl: 220, spread_exits: [{ contracts: 2, date: '2026-12-09', time: '10:05' }] }],
  ['expired ITM', { ...PCS, settlement_price: 5880, spread_exits: [{ contracts: 2, kind: 'expired_itm' }] }],
]) {
  const back = computeSpread(spreadPayload(spreadFromTrade(row), { ticker: row.ticker, date: row.date }))
  eq(name, back.pnl, computeSpread(row).pnl)
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
