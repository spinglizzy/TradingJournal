/**
 * Valuations watchlist helpers. Pure, no DB.
 *   node watchlist-tests.mjs   (part of npm run test:valuation)
 */
import assert from 'node:assert/strict'
import { daysUntil, flags, sortRows, reorderSubset } from './src/lib/watchlist.js'

let n = 0
const t = (name, fn) => { fn(); n++; console.log('  ✓', name) }
console.log('watchlist')

const TODAY = '2026-12-03'
const NOW = Date.parse('2026-12-03T12:00:00Z')

t('daysUntil counts calendar days, negative in the past', () => {
  assert.equal(daysUntil('2026-12-17', TODAY), 14)
  assert.equal(daysUntil('2026-12-03', TODAY), 0)
  assert.equal(daysUntil('2026-11-30', TODAY), -3)
  assert.equal(daysUntil('2027-03-01', TODAY), 88)   // across a year end
  assert.equal(daysUntil(null, TODAY), null)
})

t('earnings highlight is 0–14 days ahead only', () => {
  const e = (d) => flags({ next_earnings_date: d }, TODAY, NOW).earningsIn
  assert.equal(e('2026-12-03'), 0); assert.equal(e('2026-12-17'), 14)
  assert.equal(e('2026-12-18'), null); assert.equal(e('2026-12-01'), null); assert.equal(e(null), null)
})

t('stale is 90+ days since the last update; new filing passes through', () => {
  const s = (iso) => flags({ updated_at: iso }, TODAY, NOW).staleDays
  assert.equal(s('2026-09-04T12:00:00Z'), 90); assert.equal(s('2026-09-05T12:00:00Z'), null)
  assert.equal(flags({ has_new_filing: true }, TODAY, NOW).newFiling, true)
  assert.equal(flags({}, TODAY, NOW).newFiling, false)
})

const rows = [
  { id: 'a', sort_order: 0, conviction: 3, next_earnings_date: '2027-01-20', out: { scenarios: { base: { upside: 0.2 } } } },
  { id: 'b', sort_order: 1, conviction: null, next_earnings_date: '2026-12-10', out: { scenarios: { base: { upside: null } } } },
  { id: 'c', sort_order: 2, conviction: 5, next_earnings_date: '2026-11-01', out: { scenarios: { base: { upside: 0.9 } } } },
  { id: 'd', sort_order: 3, conviction: 3, next_earnings_date: null, out: { scenarios: { base: { upside: -0.1 } } } },
]
const ids = (r) => r.map((x) => x.id).join('')

t('sorts: manual, upside desc, conviction desc, earnings soonest; blanks last, ties keep manual order', () => {
  assert.equal(ids(sortRows([...rows].reverse(), 'manual', TODAY)), 'abcd')
  assert.equal(ids(sortRows(rows, 'upside', TODAY)), 'cadb')
  assert.equal(ids(sortRows(rows, 'conviction', TODAY)), 'cadb')
  assert.equal(ids(sortRows(rows, 'earnings', TODAY)), 'bacd')   // c's date has passed → with the blanks
})

t('reorder inside a filter moves only visible rows; hidden rows keep their slots', () => {
  const all = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(reorderSubset(all, all, 'a', 'c'), ['b', 'c', 'a', 'd', 'e'])
  assert.deepEqual(reorderSubset(all, ['a', 'c', 'e'], 'e', 'a'), ['e', 'b', 'a', 'd', 'c'])
  assert.deepEqual(reorderSubset(all, ['b', 'd'], 'b', 'b'), all)
  assert.deepEqual(reorderSubset(all, ['b', 'd'], 'x', 'b'), all)
})

console.log(`\n${n} passed`)
