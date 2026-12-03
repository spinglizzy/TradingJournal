/**
 * Valuations snapshots — pure helpers for the read-only view and the compare
 * view: flatten a snapshot into labelled, formatted fields and find what changed.
 * Values are compared RAW (not as formatted text) so 0.2 vs 0.2000001 isn't "changed".
 */
import { SCENARIOS, DD_SECTIONS, ddText } from '../../server/lib/valuationEngine.js'

export const SNAP_TYPES = [['earnings', 'Earnings update'], ['price', 'Price check'], ['thesis', 'Thesis change'], ['other', 'Other']]
export const SNAP_LABEL = Object.fromEntries(SNAP_TYPES)

const blank = (v) => v === '' || v == null || (typeof v === 'number' && !Number.isFinite(v))
const money = (v, dp = 2) => (blank(v) ? '—' : `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`)
const plain = (v) => (blank(v) ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }))
const pct = (v) => (blank(v) ? '—' : `${Number((v * 100).toPrecision(10))}%`)
const sPct = (v) => (blank(v) ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`)
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const SCEN_FIELDS = [['rev1', 'Next-year revenue ($M)', plain], ['m1', 'Next-year net margin', pct], ['g', 'Revenue growth / yr', pct],
  ['mT', 'Terminal net margin', pct], ['dil', 'Share dilution / yr', pct], ['pe', 'Exit P/E', (v) => (blank(v) ? '—' : `${v}x`)]]

/** Every model input as { key, group, label, raw, text }. */
export function inputFields(i) {
  const f = (key, group, label, raw, fmt) => ({ key, group, label, raw, text: fmt(raw) })
  const hist = (h) => (h && typeof h === 'object' ? h.v : h)
  return [
    f('price', 'Market', 'Price', i.price, money),
    f('discount', 'Market', 'Discount rate', i.discount, pct),
    f('years', 'Market', 'Years to target', i.years, plain),
    f('scenario', 'Market', 'Selected scenario', i.scenario, (v) => cap(String(v ?? ''))),
    f('actual.fy', 'History', 'Actual FY', i.actual?.fy, (v) => (blank(v) ? '—' : String(v))),
    f('actual.revenue', 'History', 'Actual revenue ($M)', hist(i.actual?.revenue), plain),
    f('actual.net_income', 'History', 'Actual net income ($M)', hist(i.actual?.net_income), plain),
    f('actual.shares', 'History', 'Actual diluted shares (M)', hist(i.actual?.shares), plain),
    f('guide.fy', 'History', 'Guide FY', i.guide?.fy, (v) => (blank(v) ? '—' : String(v))),
    f('guide.revenue', 'History', 'Guide revenue ($M)', i.guide?.revenue, plain),
    f('guide.net_income', 'History', 'Guide net income ($M)', i.guide?.net_income, plain),
    f('guide.shares', 'History', 'Guide diluted shares (M)', i.guide?.shares, plain),
    ...SCENARIOS.flatMap((k) => SCEN_FIELDS.map(([fk, label, fmt]) =>
      f(`scenarios.${k}.${fk}`, `${cap(k)} scenario`, label, i.scenarios?.[k]?.[fk], fmt))),
    f('grid.margins', 'Sensitivity grid', 'Margin rows', i.grid?.margins, (a) => (a ?? []).map(pct).join(' · ')),
    f('grid.pes', 'Sensitivity grid', 'P/E columns', i.grid?.pes, (a) => (a ?? []).map((v) => `${v}x`).join(' · ')),
  ]
}

/** The headline outputs as { key, label, raw, text }. */
export function outputFields(o) {
  const f = (key, label, raw, fmt) => ({ key, label, raw, text: fmt(raw) })
  return [
    ...SCENARIOS.map((k) => f(`fv.${k}`, `${cap(k)} fair value`, o.scenarios?.[k]?.fairValue, money)),
    f('upside', `Upside (${o.scenario})`, o.upside, sPct),
    f('implied', `Implied return / yr (${o.scenario})`, o.impliedReturn, sPct),
    f('teps', 'Terminal EPS', o.terminalEps, money),
    f('tprice', 'Terminal price', o.terminalPrice, money),
  ]
}

/** DD as { key, label, text } — catalysts flattened to "date — text" lines. */
export function ddFields(dd = {}) {
  return [
    ...DD_SECTIONS.map(([k, label]) => ({ key: k, label, html: dd[k] ?? '', text: ddText(dd[k]) })),
    { key: 'catalysts', label: 'Catalysts', html: null,
      text: (dd.catalysts ?? []).filter((c) => c.date || c.text).map((c) => `${c.date || 'no date'} — ${c.text}`).join('\n') },
  ]
}

const same = (a, b) => {
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
  if (blank(a) || blank(b)) return blank(a) && blank(b)
  if (typeof a === 'number' || typeof b === 'number') return Math.abs(Number(a) - Number(b)) < 1e-9
  return a === b
}

/** Pair two field lists by key and mark which differ. */
export function compareFields(left, right, val = (x) => x.raw) {
  const r = new Map(right.map((x) => [x.key, x]))
  return left.map((l) => {
    const rr = r.get(l.key)
    return { key: l.key, group: l.group, label: l.label, left: l, right: rr, changed: !same(val(l), rr && val(rr)) }
  })
}

/** Chart rows: one per snapshot, oldest first. */
export const chartRows = (snaps) => [...snaps]
  .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
  .map((s) => ({
    id: s.id, t: new Date(s.created_at).getTime(),
    price: blank(s.inputs?.price) ? null : Number(s.inputs.price),
    base: s.outputs?.scenarios?.base?.fairValue ?? null,
    bear: s.outputs?.scenarios?.bear?.fairValue ?? null,
    bull: s.outputs?.scenarios?.bull?.fairValue ?? null,
  }))
