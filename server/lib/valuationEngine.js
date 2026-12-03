/**
 * Valuations — pure model engine. No I/O. Imported by BOTH the client (live
 * recalculation) and server/routes/valuations.js (snapshot outputs are the
 * server's re-run, never the client's). Same split as gateVerdict.js.
 *
 * Units: revenue / net income in $ millions, shares in millions, so EPS is $.
 * Bump ENGINE_VERSION whenever a formula changes; snapshots store it.
 */
export const ENGINE_VERSION = '1'

export const SCENARIOS = ['bear', 'base', 'bull']
export const MIN_YEARS = 3
export const MAX_YEARS = 10

export const clampYears = (y) =>
  Math.min(MAX_YEARS, Math.max(MIN_YEARS, Math.round(Number(y)) || 5))

const num = (v) => (v === '' || v == null ? NaN : Number(v))
const fin = (v) => (Number.isFinite(v) ? v : null)
const div = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? a / b : null)

export function defaultInputs() {
  const blank = { rev1: '', m1: '', g: '', mT: '', dil: '', pe: '' }
  return {
    price: '', discount: 0.12, years: 5, scenario: 'base',
    actual: { fy: '', revenue: { v: '', src: 'manual' }, net_income: { v: '', src: 'manual' }, shares: { v: '', src: 'manual' } },
    guide: { fy: '', revenue: '', net_income: '', shares: '' },
    scenarios: { bear: { ...blank }, base: { ...blank }, bull: { ...blank } },
    grid: { margins: [0.15, 0.20, 0.25, 0.30], pes: [12, 15, 20, 25, 30] },
  }
}

const SCEN_KEYS = ['rev1', 'm1', 'g', 'mT', 'dil', 'pe']
// A number, or '' for a blank field. Anything else off the wire becomes blank.
const n = (v) => {
  if (v === '' || v == null) return ''
  const x = typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?(\d+\.?\d*|\.\d+)\s*$/.test(v) ? Number(v) : NaN
  return Number.isFinite(x) && Math.abs(x) <= 1e12 ? x : ''
}
const list = (a, fallback) => (Array.isArray(a) && a.length >= 1 && a.length <= 10 ? a.map(n) : fallback)

/** Whitelist the inputs shape so only what the engine reads is ever stored. */
export function cleanInputs(raw) {
  const d = defaultInputs()
  const i = raw && typeof raw === 'object' ? raw : {}
  const hist = (h = {}) => ({ v: n(h?.v), src: h?.src === 'sec' ? 'sec' : 'manual' })
  return {
    price: n(i.price), discount: n(i.discount), years: n(i.years),
    scenario: SCENARIOS.includes(i.scenario) ? i.scenario : 'base',
    actual: { fy: n(i.actual?.fy), revenue: hist(i.actual?.revenue), net_income: hist(i.actual?.net_income), shares: hist(i.actual?.shares) },
    guide: { fy: n(i.guide?.fy), revenue: n(i.guide?.revenue), net_income: n(i.guide?.net_income), shares: n(i.guide?.shares) },
    scenarios: Object.fromEntries(SCENARIOS.map((k) => [k, Object.fromEntries(SCEN_KEYS.map((f) => [f, n(i.scenarios?.[k]?.[f])]))])),
    grid: { margins: list(i.grid?.margins, d.grid.margins), pes: list(i.grid?.pes, d.grid.pes) },
  }
}

/** Year-by-year projection for one scenario. `over` replaces scenario fields (grid cells). */
export function project(inputs, key, over = {}) {
  const s = { ...inputs.scenarios?.[key], ...over }
  const n = clampYears(inputs.years)
  const price = num(inputs.price)
  const r = num(inputs.discount)
  const g = num(s.g), m1 = num(s.m1), mT = num(s.mT), dil = num(s.dil), pe = num(s.pe)
  const shares0 = num(inputs.guide?.shares)
  const fy0 = Number(inputs.guide?.fy) || null
  let prevEps = div(num(inputs.guide?.net_income), shares0)

  const rows = []
  let rev = num(s.rev1)
  for (let k = 1; k <= n; k++) {
    if (k > 1) rev = rev * (1 + g)
    const margin = m1 + (mT - m1) * (k - 1) / (n - 1)   // straight line, year 1 → year n
    const ni = rev * margin
    const shares = shares0 * (1 + dil) ** k
    const eps = div(ni, shares)
    rows.push({
      year: fy0 ? fy0 + k : k,
      revenue: fin(rev), margin: fin(margin), netIncome: fin(ni), shares: fin(shares), eps,
      epsGrowth: eps != null && prevEps > 0 ? eps / prevEps - 1 : null,
      pe: eps > 0 ? div(price, eps) : null,
    })
    prevEps = eps
  }

  const terminalEps = rows[n - 1].eps
  const terminalPrice = terminalEps != null ? fin(terminalEps * pe) : null
  const fairValue = terminalPrice != null ? fin(terminalPrice / (1 + r) ** n) : null
  return {
    rows, terminalEps, terminalPrice, fairValue,
    upside: price > 0 && fairValue != null ? fairValue / price - 1 : null,
    // only meaningful when both ends are positive
    impliedReturn: price > 0 && terminalPrice > 0 ? (terminalPrice / price) ** (1 / n) - 1 : null,
  }
}

/** Closed-form fair value today — same answer as project(...).fairValue, no table. */
export function fairValue(inputs, key, over = {}) {
  const s = { ...inputs.scenarios?.[key], ...over }
  const n = clampYears(inputs.years)
  const eps = div(num(s.rev1) * (1 + num(s.g)) ** (n - 1) * num(s.mT), num(inputs.guide?.shares) * (1 + num(s.dil)) ** n)
  return eps == null ? null : fin(eps * num(s.pe) / (1 + num(inputs.discount)) ** n)
}

/** Everything the page shows and a snapshot freezes. */
export function model(inputs) {
  const key = SCENARIOS.includes(inputs.scenario) ? inputs.scenario : 'base'
  const price = num(inputs.price)
  const scenarios = Object.fromEntries(SCENARIOS.map((k) => {
    const fv = fairValue(inputs, k)
    return [k, { fairValue: fv, upside: price > 0 && fv != null ? fv / price - 1 : null }]
  }))
  const margins = inputs.grid?.margins ?? defaultInputs().grid.margins
  const pes = inputs.grid?.pes ?? defaultInputs().grid.pes
  return {
    engine_version: ENGINE_VERSION,
    years: clampYears(inputs.years),
    scenario: key,
    ...project(inputs, key),
    scenarios,
    grid: {
      margins, pes,
      cells: margins.map((mT) => pes.map((pe) => fairValue(inputs, key, { mT, pe }))),
    },
  }
}

// ── Due diligence ────────────────────────────────────────────────────────────
/** Rich-text sections (TipTap HTML), in display order. Catalysts are a dated list, not text. */
export const DD_SECTIONS = [
  ['thesis', 'Thesis'], ['drivers', 'Key drivers'], ['risks', 'Risks'],
  ['kill', 'Kill criteria'], ['notes', 'Notes'],
]
export const MAX_DD_CHARS = 200_000
const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))

/** Whitelist the DD shape: known sections as strings, catalysts as [{ date, text }]. */
export function cleanDd(raw) {
  const d = raw && typeof raw === 'object' ? raw : {}
  const out = Object.fromEntries(DD_SECTIONS.map(([k]) => [k, typeof d[k] === 'string' ? d[k].slice(0, MAX_DD_CHARS) : '']))
  out.catalysts = (Array.isArray(d.catalysts) ? d.catalysts : []).slice(0, 100).map((c) => ({
    date: isYmd(c?.date) ? c.date : '',
    text: typeof c?.text === 'string' ? c.text.slice(0, 300) : '',
  }))
  return out
}

/** "<p></p>" and friends count as empty. */
export const ddText = (html) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
