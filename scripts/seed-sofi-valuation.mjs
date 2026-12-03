/**
 * One-off: seed Sam's SOFI model into Valuations for one user.
 *   node scripts/seed-sofi-valuation.mjs <user_id>
 * Does nothing if that user already has SOFI. 2025A revenue is SoFi's ADJUSTED
 * figure (manual); the first SEC fetch will show the GAAP number beside it.
 */
import 'dotenv/config'
import pg from 'pg'
import { cleanInputs } from '../server/lib/valuationEngine.js'

const userId = process.argv[2]
if (!/^[0-9a-f-]{36}$/i.test(userId ?? '')) { console.error('usage: node scripts/seed-sofi-valuation.mjs <user_id>'); process.exit(1) }

const inputs = cleanInputs({
  price: 15.60, discount: 0.12, years: 5, scenario: 'base',
  actual: { fy: 2025, revenue: { v: 3600, src: 'manual' }, net_income: { v: 481, src: 'manual' }, shares: { v: 1233, src: 'manual' } },
  guide: { fy: 2026, revenue: 5040, net_income: 840, shares: 1377 },
  scenarios: {
    bear: { rev1: 6000, m1: 0.18, g: 0.15, mT: 0.20, dil: 0.04, pe: 14 },
    base: { rev1: 6400, m1: 0.20, g: 0.22, mT: 0.25, dil: 0.03, pe: 20 },
    bull: { rev1: 6700, m1: 0.21, g: 0.28, mT: 0.28, dil: 0.02, pe: 25 },
  },
})

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
const { rows } = await pool.query(
  `INSERT INTO valuations (user_id, ticker, cik, name, status, inputs, price_updated_at, sort_order)
   VALUES ($1, 'SOFI', 1818874, 'SoFi Technologies', 'owned', $2, NOW(), 0)
   ON CONFLICT (user_id, ticker) DO NOTHING RETURNING id`, [userId, inputs])
console.log(rows[0] ? `seeded SOFI → ${rows[0].id}` : 'SOFI already exists for this user — left alone')
await pool.end()
