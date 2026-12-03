/**
 * Valuations — SEC EDGAR helpers. Offline (no network).
 *   node sec-tests.mjs   (part of npm run test:valuation)
 */
import assert from 'node:assert/strict'
import { parseTickers, secTicker } from './server/lib/sec.js'
import { parseFacts, secHistory, secActuals, fillActuals, latestPeriodic, filingUrl } from './server/lib/secFacts.js'
import { defaultInputs } from './server/lib/valuationEngine.js'

let n = 0
const t = (name, fn) => { fn(); n++; console.log('  ✓', name) }
console.log('sec')

t('ticker normalisation matches SEC spelling', () => {
  assert.equal(secTicker(' brk.b '), 'BRK-B'); assert.equal(secTicker('SOFI'), 'SOFI')
})

t('company_tickers.json parses to ticker → { cik, name }, skipping junk rows', () => {
  const m = parseTickers({ 0: { cik_str: 1818874, ticker: 'SOFI', title: 'SoFi Technologies, Inc.' },
    1: { cik_str: 1067983, ticker: 'BRK-B', title: 'BERKSHIRE HATHAWAY INC' }, 2: { ticker: 'BAD' }, 3: null })
  assert.deepEqual(m.get('SOFI'), { cik: 1818874, name: 'SoFi Technologies, Inc.' })
  assert.equal(m.get(secTicker('brk.b')).cik, 1067983)
  assert.equal(m.size, 2)
  assert.equal(parseTickers(null).size, 0)
})

// ── companyfacts parsing. Fact shape as SEC serves it: fy/fp/form/filed are the FILING's.
const F = (start, end, val, accn, filed, form, fy, fp) => ({ start, end, val, accn, filed, form, fy, fp })
const K25 = ['0000000001-26-000001', '2026-02-17', '10-K', 2025, 'FY']
const K24 = ['0000000001-25-000001', '2025-02-24', '10-K', 2024, 'FY']
const facts = (g) => ({ facts: { 'us-gaap': Object.fromEntries(Object.entries(g).map(([tag, [unit, list]]) => [tag, { units: { [unit]: list } }])) } })
const Q = (q, val, unit = 'USD') => {
  const [s, e] = { 1: ['2025-01-01', '2025-03-31'], 2: ['2025-04-01', '2025-06-30'], 3: ['2025-07-01', '2025-09-30'] }[q]
  return F(s, e, val, `0000000001-25-00000${q + 1}`, `2025-0${q * 3 + 2}-05`.replace('-011-', '-11-'), '10-Q', 2025, `Q${q}`)
}
const bank = facts({
  RevenueFromContractWithCustomerExcludingAssessedTax: ['USD', [F('2025-01-01', '2025-12-31', 600e6, ...K25)]],   // sub-line
  RevenuesNetOfInterestExpense: ['USD', [
    F('2024-01-01', '2024-12-31', 2600e6, ...K24), F('2024-01-01', '2024-12-31', 2675e6, ...K25),             // restated in the next 10-K
    F('2025-01-01', '2025-12-31', 3600e6, ...K25), Q(1, 800e6), Q(2, 850e6), Q(3, 950e6),
    F('2025-01-01', '2025-09-30', 2600e6, '0000000001-25-000004', '2025-11-05', '10-Q', 2025, 'Q3'),          // 9-month YTD: skipped
  ]],
  NetIncomeLoss: ['USD', [F('2025-01-01', '2025-12-31', 480e6, ...K25), Q(1, 70e6), Q(2, 100e6), Q(3, 140e6)]],
  EarningsPerShareDiluted: ['USD/shares', [F('2025-01-01', '2025-12-31', 0.30, ...K25), Q(1, 0.06, 'USD/shares'), Q(2, 0.08, 'USD/shares'), Q(3, 0.11, 'USD/shares')]],
  WeightedAverageNumberOfDilutedSharesOutstanding: ['shares', [F('2025-01-01', '2025-12-31', 1250e6, ...K25)]],
})

t('revenue tag: the bank total wins over a sub-line that is just as recent', () => {
  const rows = parseFacts(bank)
  assert.deepEqual([...new Set(rows.filter((r) => r.metric === 'revenue').map((r) => r.tag))], ['RevenuesNetOfInterestExpense'])
  assert.ok(!rows.some((r) => r.period_end === '2025-09-30' && r.period_start === '2025-01-01'))   // YTD dropped
})

t('restatement: both filings kept, only the latest is current; history shows "restated from"', () => {
  const rows = parseFacts(bank).filter((r) => r.metric === 'revenue' && r.fp === 'FY' && r.fy === 2024)
  assert.deepEqual(rows.map((r) => [r.value, r.superseded]), [[2600e6, true], [2675e6, false]])
  const y24 = secHistory(parseFacts(bank)).years.find((p) => p.fy === 2024)
  assert.equal(y24.cells.revenue.value, 2675e6)
  assert.equal(y24.cells.revenue.restatedFrom.value, 2600e6)
  assert.equal(y24.filing.accn, K24[0])   // the column links to the year's own 10-K
})

t('Q4 derived for revenue + net income only, labelled, linked to the 10-K', () => {
  const h = secHistory(parseFacts(bank))
  const q4 = h.quarters.find((p) => p.fp === 'Q4' && p.fy === 2025)
  assert.equal(q4.cells.revenue.value, 1000e6); assert.equal(q4.cells.revenue.derived, true)
  assert.equal(q4.cells.net_income.value, 170e6)
  assert.equal(q4.cells.eps_diluted, undefined); assert.equal(q4.cells.shares_diluted, undefined)
  assert.equal(q4.filing.accn, K25[0])
  assert.deepEqual(h.quarters.map((p) => p.key), ['2025-Q1', '2025-Q2', '2025-Q3', '2025-Q4'])
})

t('fiscal labels come from the period, not the filing that repeated it', () => {
  // FY2023 appears only as a comparative inside the FY2024 10-K (fy = 2024 on the fact).
  const rows = parseFacts(facts({ Revenues: ['USD', [F('2023-01-01', '2023-12-31', 1, ...K24), F('2024-01-01', '2024-12-31', 2, ...K24)]] }))
  assert.deepEqual(rows.map((r) => r.fy).sort(), [2023, 2024])
  // 52/53-week year ending 3 Jan 2026 that the company calls fiscal 2025, and its Q1.
  const r2 = parseFacts(facts({ Revenues: ['USD', [
    F('2024-12-29', '2026-01-03', 5, '0000000002-26-000001', '2026-02-20', '10-K', 2025, 'FY'),
    F('2023-12-31', '2024-12-28', 4, '0000000002-26-000001', '2026-02-20', '10-K', 2025, 'FY'),
    F('2026-01-04', '2026-04-04', 1, '0000000002-26-000002', '2026-05-01', '10-Q', 2026, 'Q1'),
  ]] }))
  assert.deepEqual(r2.map((r) => `${r.fy}-${r.fp}`).sort(), ['2024-FY', '2025-FY', '2026-Q1'])
})

t('flags: NI ÷ shares vs EPS more than 2% apart, and YoY moves over 100%', () => {
  const h = secHistory(parseFacts(bank))
  const eps = h.flags.filter((f) => f.kind === 'eps').map((f) => f.period)
  assert.ok(eps.includes('2025-FY'))            // 480 / 1250 = 0.384 vs 0.30
  assert.ok(!eps.includes('2025-Q1'))           // no quarterly share count → nothing to check
  const g = secHistory(parseFacts(facts({ Revenues: ['USD', [F('2024-01-01', '2024-12-31', 100, ...K24), F('2025-01-01', '2025-12-31', 250, ...K25)]] })))
  assert.deepEqual(g.flags.map((f) => [f.kind, f.period, f.change]), [['yoy', '2025-FY', 1.5]])
})

t('actuals in model units; fill never overwrites a manual number or mixes years', () => {
  const sa = secActuals(secHistory(parseFacts(bank)))
  assert.deepEqual(sa, { fy: 2025, revenue: 3600, net_income: 480, shares: 1250 })
  const empty = fillActuals(defaultInputs(), sa)
  assert.deepEqual(empty.filled, ['revenue', 'net_income', 'shares']); assert.equal(empty.inputs.actual.fy, 2025)
  assert.equal(empty.inputs.actual.shares.src, 'sec')
  const typed = defaultInputs(); typed.actual = { fy: 2025, revenue: { v: 3610, src: 'manual' }, net_income: { v: '', src: 'manual' }, shares: { v: 1, src: 'sec' } }
  const r = fillActuals(typed, sa)
  assert.deepEqual(r.filled, ['net_income', 'shares']); assert.equal(r.inputs.actual.revenue.v, 3610); assert.equal(r.inputs.actual.shares.v, 1250)
  typed.actual.fy = 2024
  assert.deepEqual(fillActuals(typed, sa).filled, [])   // manual FY2024 numbers: don't drop FY2025 beside them
  assert.deepEqual(fillActuals(typed, null).filled, [])
})

t('newest 10-K/10-Q from submissions; filing link', () => {
  const subs = { filings: { recent: { form: ['4', '8-K', '10-Q', '10-K'], accessionNumber: ['a', 'b', '0001818874-26-000070', 'd'], filingDate: ['', '', '2026-11-05', ''], reportDate: ['', '', '2026-09-30', ''] } } }
  assert.deepEqual(latestPeriodic(subs), { accn: '0001818874-26-000070', filed: '2026-11-05', form: '10-Q', period: '2026-09-30' })
  assert.equal(latestPeriodic({}), null)
  assert.equal(filingUrl(1818874, '0001818874-26-000070'), 'https://www.sec.gov/Archives/edgar/data/1818874/000181887426000070/0001818874-26-000070-index.htm')
})

console.log(`\n${n} passed`)
