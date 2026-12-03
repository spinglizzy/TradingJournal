/**
 * Valuations — SEC EDGAR helpers. Offline (no network).
 *   node sec-tests.mjs   (part of npm run test:valuation)
 */
import assert from 'node:assert/strict'
import { parseTickers, secTicker } from './server/lib/sec.js'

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

console.log(`\n${n} passed`)
