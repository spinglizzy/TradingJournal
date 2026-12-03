/**
 * Valuations — snapshot compare/view helpers + DD validation. Pure, no DB.
 *   node snapshot-tests.mjs   (part of npm run test:valuation)
 */
import assert from 'node:assert/strict'
import { model, cleanInputs, cleanDd, ddText, defaultInputs } from './server/lib/valuationEngine.js'
import { inputFields, outputFields, ddFields, compareFields, chartRows } from './src/lib/snapshots.js'

let n = 0
const t = (name, fn) => { fn(); n++; console.log('  ✓', name) }
console.log('snapshots')

const A = cleanInputs({
  ...defaultInputs(), price: 15.6, discount: 0.12, years: 5, scenario: 'base',
  actual: { fy: 2025, revenue: { v: 3600 }, net_income: { v: 481 }, shares: { v: 1233 } },
  guide: { fy: 2026, revenue: 5040, net_income: 840, shares: 1377 },
  scenarios: {
    bear: { rev1: 6000, m1: 0.18, g: 0.15, mT: 0.20, dil: 0.04, pe: 14 },
    base: { rev1: 6400, m1: 0.20, g: 0.22, mT: 0.25, dil: 0.03, pe: 20 },
    bull: { rev1: 6700, m1: 0.21, g: 0.28, mT: 0.28, dil: 0.02, pe: 25 },
  },
})

t('inputFields lists every input once, formatted', () => {
  const f = inputFields(A)
  assert.equal(new Set(f.map((x) => x.key)).size, f.length)
  assert.equal(f.length, 12 + 18 + 2)
  const by = Object.fromEntries(f.map((x) => [x.key, x.text]))
  assert.equal(by.price, '$15.60'); assert.equal(by.discount, '12%'); assert.equal(by['scenarios.base.mT'], '25%')
  assert.equal(by['scenarios.bull.pe'], '25x'); assert.equal(by['actual.revenue'], '3,600'); assert.equal(by['grid.pes'], '12x · 15x · 20x · 25x · 30x')
})

t('compare marks exactly the inputs that changed (raw values, not text)', () => {
  const B = structuredClone(A)
  B.price = 17.2; B.scenarios.base.pe = 22; B.discount = 0.12000000001   // float noise is not a change
  const changed = compareFields(inputFields(A), inputFields(B)).filter((r) => r.changed).map((r) => r.key)
  assert.deepEqual(changed, ['price', 'scenarios.base.pe'])
  const C = structuredClone(A); C.grid.pes = [12, 15, 20, 25, 35]; C.guide.revenue = ''
  assert.deepEqual(compareFields(inputFields(A), inputFields(C)).filter((r) => r.changed).map((r) => r.key), ['guide.revenue', 'grid.pes'])
})

t('outputs compare picks up the fair-value moves', () => {
  const B = structuredClone(A); B.scenarios.base.pe = 25
  const rows = compareFields(outputFields(model(A)), outputFields(model(B)))
  const changed = rows.filter((r) => r.changed).map((r) => r.key)
  assert.ok(changed.includes('fv.base') && !changed.includes('fv.bear') && !changed.includes('fv.bull'))
  assert.equal(rows.find((r) => r.key === 'fv.base').left.text, '$25.20')
})

t('DD: whitelist, length caps, catalysts list; empty editor HTML reads as empty', () => {
  const d = cleanDd({ thesis: '<p>Bank charter</p>', risks: 7, evil: 'x', catalysts: [{ date: '2027-01-27', text: 'Q4 print' }, { date: 'soon', text: 5 }, null] })
  assert.equal(d.thesis, '<p>Bank charter</p>'); assert.equal(d.risks, ''); assert.equal(d.evil, undefined)
  assert.deepEqual(d.catalysts, [{ date: '2027-01-27', text: 'Q4 print' }, { date: '', text: '' }, { date: '', text: '' }])
  assert.equal(cleanDd({ notes: 'x'.repeat(300_000) }).notes.length, 200_000)
  assert.equal(cleanDd({ catalysts: Array(500).fill({ date: '', text: 'a' }) }).catalysts.length, 100)
  assert.equal(ddText('<p></p><p>&nbsp;</p>'), '')
  assert.deepEqual(cleanDd(null), cleanDd({}))
})

t('DD compare: text-level change only (re-saved identical HTML is not a change)', () => {
  const a = cleanDd({ thesis: '<p>Grow deposits</p>', catalysts: [{ date: '2027-01-27', text: 'Q4' }] })
  const b = cleanDd({ thesis: '<p>Grow  deposits</p>', risks: '<p>Credit</p>', catalysts: [{ date: '2027-01-27', text: 'Q4' }] })
  const changed = compareFields(ddFields(a), ddFields(b), (x) => x.text).filter((r) => r.changed).map((r) => r.key)
  assert.deepEqual(changed, ['risks'])
})

t('chart rows: oldest first, price + three fair values', () => {
  const s = (at, price, base) => ({ id: at, created_at: at, inputs: { price }, outputs: { scenarios: { base: { fairValue: base }, bear: {}, bull: {} } } })
  const rows = chartRows([s('2026-12-02T00:00:00Z', 16, 26), s('2026-11-01T00:00:00Z', '', 24)])
  assert.deepEqual(rows.map((r) => [r.price, r.base]), [[null, 24], [16, 26]])
})

console.log(`\n${n} passed`)
