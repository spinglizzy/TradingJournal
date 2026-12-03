/**
 * Valuations — model engine tests. Pure functions, no DB.
 *   node valuation-tests.mjs   (or: npm run test:valuation)
 *
 * The SOFI seed is Sam's spreadsheet; its expected outputs are the spec.
 */
import assert from 'node:assert/strict'
import { model, project, fairValue, clampYears, defaultInputs, cleanInputs, ENGINE_VERSION } from './server/lib/valuationEngine.js'

const SOFI = {
  ...defaultInputs(),
  price: 15.60, discount: 0.12, years: 5, scenario: 'base',
  actual: { fy: 2025, revenue: { v: 3600, src: 'manual' }, net_income: { v: 481, src: 'manual' }, shares: { v: 1233, src: 'manual' } },
  guide: { fy: 2026, revenue: 5040, net_income: 840, shares: 1377 },
  scenarios: {
    bear: { rev1: 6000, m1: 0.18, g: 0.15, mT: 0.20, dil: 0.04, pe: 14 },
    base: { rev1: 6400, m1: 0.20, g: 0.22, mT: 0.25, dil: 0.03, pe: 20 },
    bull: { rev1: 6700, m1: 0.21, g: 0.28, mT: 0.28, dil: 0.02, pe: 25 },
  },
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, want ${b} ±${tol}`)
let n = 0
const t = (name, fn) => { fn(); n++; console.log('  ✓', name) }

console.log('valuationEngine')
const m = model(SOFI)

t('base 2027 EPS ≈ $0.90 and 2031 EPS ≈ $2.22', () => {
  assert.equal(m.rows[0].year, 2027)
  assert.equal(m.rows.at(-1).year, 2031)
  near(m.rows[0].eps, 0.90, 0.005, '2027 EPS')
  near(m.terminalEps, 2.22, 0.005, '2031 EPS')
})

t('fair value today ≈ $9.95 / $25.20 / $46.99', () => {
  near(m.scenarios.bear.fairValue, 9.95, 0.005, 'bear')
  near(m.scenarios.base.fairValue, 25.20, 0.005, 'base')
  near(m.scenarios.bull.fairValue, 46.99, 0.005, 'bull')
})

t('closed form equals the year-by-year table for every scenario and year count', () => {
  for (const years of [3, 5, 7, 10]) for (const k of ['bear', 'base', 'bull']) {
    const i = { ...SOFI, years }
    near(fairValue(i, k), project(i, k).fairValue, 1e-9, `${k} ${years}y`)
  }
})

t('margin glides in a straight line from next-year to terminal', () => {
  assert.deepEqual(m.rows.map((r) => +r.margin.toFixed(4)), [0.20, 0.2125, 0.225, 0.2375, 0.25])
  const m7 = model({ ...SOFI, years: 7 })
  assert.equal(m7.rows.length, 7)
  near(m7.rows[0].margin, 0.20, 1e-12, 'first'); near(m7.rows[6].margin, 0.25, 1e-12, 'last')
})

t('years clamp to 3–10 and drive the table, scenarios and grid alike', () => {
  assert.equal(clampYears(1), 3); assert.equal(clampYears(25), 10); assert.equal(clampYears('x'), 5)
  const m12 = model({ ...SOFI, years: 12 })
  assert.equal(m12.years, 10); assert.equal(m12.rows.length, 10)
  near(m12.scenarios.base.fairValue, m12.fairValue, 1e-9, 'selected = closed form')
  near(m12.grid.cells[2][2], fairValue({ ...SOFI, years: 10 }, 'base', { mT: 0.25, pe: 20 }), 1e-9, 'grid')
})

t('upside, terminal price and implied return', () => {
  near(m.terminalPrice, 2.2204 * 20, 0.01, 'terminal price')
  near(m.upside, 25.20 / 15.60 - 1, 0.001, 'upside')
  near(m.impliedReturn, (m.terminalPrice / 15.60) ** (1 / 5) - 1, 1e-12, 'implied')
})

t('grid uses the selected scenario with only margin and P/E swapped', () => {
  assert.equal(m.grid.cells.length, 4); assert.equal(m.grid.cells[0].length, 5)
  near(m.grid.cells[2][2], m.fairValue, 1e-9, '25% × 20x is the base case itself')
  const bull = model({ ...SOFI, scenario: 'bull' })
  near(bull.grid.cells[0][0], fairValue(SOFI, 'bull', { mT: 0.15, pe: 12 }), 1e-9, 'bull grid')
})

t('EPS growth and P/E per year', () => {
  near(m.rows[0].epsGrowth, m.rows[0].eps / (840 / 1377) - 1, 1e-12, 'vs guide EPS')
  near(m.rows[1].epsGrowth, m.rows[1].eps / m.rows[0].eps - 1, 1e-12, 'year 2')
  near(m.rows[0].pe, 15.60 / m.rows[0].eps, 1e-12, 'P/E')
})

t('blank or bad inputs give nulls, never NaN or a throw', () => {
  const blank = model(defaultInputs())
  assert.equal(blank.fairValue, null); assert.equal(blank.upside, null); assert.equal(blank.impliedReturn, null)
  assert.ok(blank.grid.cells.flat().every((c) => c === null))
  const noPrice = model({ ...SOFI, price: '' })
  near(noPrice.fairValue, 25.20, 0.005, 'fair value needs no price'); assert.equal(noPrice.upside, null)
  const loss = model({ ...SOFI, scenarios: { ...SOFI.scenarios, base: { ...SOFI.scenarios.base, mT: -0.05 } } })
  assert.equal(loss.impliedReturn, null); assert.equal(loss.rows.at(-1).pe, null)
  assert.equal(model({ ...SOFI, scenario: 'nonsense' }).scenario, 'base')
  assert.equal(m.engine_version, ENGINE_VERSION)
})

t('string inputs (straight from form fields) give the same answer', () => {
  const s = JSON.parse(JSON.stringify(SOFI, (k, v) => (typeof v === 'number' ? String(v) : v)))
  near(model(s).fairValue, m.fairValue, 1e-9, 'strings')
})

t('cleanInputs keeps only the engine shape and plain numbers', () => {
  near(model(cleanInputs(SOFI)).fairValue, m.fairValue, 1e-12, 'round trip')
  const c = cleanInputs({ price: '0x10', discount: [5], years: true, scenario: 'evil', extra: 'x',
    actual: { revenue: { v: '12', src: 'hacked' } }, scenarios: { base: { pe: '1e400', rev1: ' 7 ' }, worst: {} },
    grid: { margins: 'nope', pes: Array(50).fill(1) } })
  assert.equal(c.price, ''); assert.equal(c.discount, ''); assert.equal(c.years, ''); assert.equal(c.scenario, 'base')
  assert.equal(c.extra, undefined); assert.equal(c.scenarios.worst, undefined)
  assert.deepEqual(c.actual.revenue, { v: 12, src: 'manual' })
  assert.equal(c.scenarios.base.pe, ''); assert.equal(c.scenarios.base.rev1, 7)
  assert.deepEqual(c.grid, defaultInputs().grid)
  assert.deepEqual(cleanInputs(null), cleanInputs({}))
})

console.log(`\n${n} passed`)
