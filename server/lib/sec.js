/* global process -- server-only file; the repo eslint config is browser-scoped */
/**
 * SEC EDGAR access. Server only: SEC requires a descriptive User-Agent
 * (SEC_USER_AGENT = "AppName contact-email") and allows at most 10 requests/s.
 */
const TICKERS_URL = 'https://www.sec.gov/files/company_tickers.json'
const MIN_GAP_MS = 120          // ≤ ~8 req/s per instance, under SEC's 10/s
const TICKER_TTL_MS = 24 * 3600_000

let last = 0
export async function secFetch(url, { timeoutMs = 8000 } = {}) {
  const ua = process.env.SEC_USER_AGENT
  if (!ua) throw Object.assign(new Error('SEC_USER_AGENT is not set on the server.'), { status: 503 })
  const wait = last + MIN_GAP_MS - Date.now()
  last = Math.max(Date.now(), last + MIN_GAP_MS)
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  const res = await fetch(url, { headers: { 'User-Agent': ua, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw Object.assign(new Error(`SEC returned ${res.status}`), { status: 502, secStatus: res.status })
  return res.json()
}

/** SEC writes class shares with a dash (BRK-B); people type BRK.B. */
export const secTicker = (t) => String(t).trim().toUpperCase().replace(/\./g, '-')

/** company_tickers.json → Map(ticker → { cik, name }). */
export function parseTickers(json) {
  const map = new Map()
  for (const r of Object.values(json ?? {})) {
    if (r?.ticker && Number.isInteger(r.cik_str)) map.set(String(r.ticker).toUpperCase(), { cik: r.cik_str, name: r.title })
  }
  return map
}

// shortcut: cached per serverless instance (~1 MB file, refetched daily); move to a table if cold starts make Add slow.
let cache = { at: 0, map: null }
export async function lookupTicker(ticker) {
  if (!cache.map || Date.now() - cache.at > TICKER_TTL_MS) cache = { at: Date.now(), map: parseTickers(await secFetch(TICKERS_URL)) }
  return cache.map.get(secTicker(ticker)) ?? null
}
