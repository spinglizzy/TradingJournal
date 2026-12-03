/**
 * SEC companyfacts → rows for sec_financials, and rows → the Financials view.
 * Pure (no fetch, no DB) so it's shared by the server and the client and tested
 * against real filings. Values stay in SEC units (USD, shares, USD/share).
 */

// Tag choice per metric: the tag whose newest period is most recent wins; ties go
// to the earlier tag. Banks (SOFI) also file RevenueFromContractWithCustomer… as a
// small sub-line, so "first tag that exists" would pick the wrong revenue.
export const METRICS = {
  revenue: { unit: 'USD', tags: ['Revenues', 'RevenuesNetOfInterestExpense', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet'] },
  net_income: { unit: 'USD', tags: ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic'] },
  eps_diluted: { unit: 'USD/shares', tags: ['EarningsPerShareDiluted', 'EarningsPerShareBasicAndDiluted'] },
  shares_diluted: { unit: 'shares', tags: ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfShareOutstandingBasicAndDiluted'] },
}
const DERIVE_Q4 = ['revenue', 'net_income']   // EPS / shares don't add up across quarters
const DAY = 86_400_000
const ms = (d) => Date.parse(`${d}T00:00:00Z`)
const iso = (t) => new Date(t).toISOString().slice(0, 10)
const days = (a, b) => (ms(b) - ms(a)) / DAY

/** 52/53-week years can end in early January; shift back two weeks so the label doesn't skip a year. */
const endYear = (end) => new Date(ms(end) - 14 * DAY).getUTCFullYear()

const kindOf = (f) => {
  const d = days(f.start, f.end) + 1
  return d >= 350 && d <= 380 ? 'FY' : d >= 80 && d <= 100 ? 'Q' : null   // 6- and 9-month YTD facts are skipped
}
const okFact = (f) => f && f.start && f.end && Number.isFinite(f.val) && f.accn && f.filed && /^10-[KQ]/.test(f.form ?? '')

export function parseFacts(json) {
  const g = json?.facts?.['us-gaap'] ?? {}
  const raw = []
  for (const [metric, { unit, tags }] of Object.entries(METRICS)) {
    const cand = tags
      .map((tag, pri) => ({ tag, pri, facts: (g[tag]?.units?.[unit] ?? []).filter((f) => okFact(f) && kindOf(f)) }))
      .filter((c) => c.facts.length)
    if (!cand.length) continue
    const lastEnd = (c) => c.facts.reduce((m, f) => (f.end > m ? f.end : m), '')
    cand.sort((a, b) => lastEnd(b).localeCompare(lastEnd(a)) || a.pri - b.pri)
    const seen = new Set()
    for (const f of cand[0].facts) {
      const key = `${f.start}|${f.end}|${f.accn}`
      if (seen.has(key)) continue
      seen.add(key)
      raw.push({ metric, tag: cand[0].tag, kind: kindOf(f), start: f.start, end: f.end, value: f.val, form: f.form, filed: f.filed, accn: f.accn, fyFiled: f.fy, fpFiled: f.fp })
    }
  }

  // Fiscal-year labels. SEC's own fy on a fact is the FILING's year (comparatives carry the
  // later year), so label by period end and take the offset from the newest year's own 10-K.
  const years = [...new Map(raw.filter((r) => r.kind === 'FY').map((r) => [`${r.start}|${r.end}`, r])).values()]
    .sort((a, b) => a.end.localeCompare(b.end))
  const newest = years.at(-1)
  let offset = 0
  if (newest) {
    const own = raw.filter((r) => r.start === newest.start && r.end === newest.end && r.form.startsWith('10-K') && r.fpFiled === 'FY')
      .sort((a, b) => a.filed.localeCompare(b.filed))[0]
    if (own && Number.isInteger(own.fyFiled)) offset = own.fyFiled - endYear(newest.end)
  }
  const fyOf = (end) => endYear(end) + offset
  const fyEndFor = (q) => {
    const hit = years.find((y) => days(y.start, q.start) >= -5 && days(q.end, y.end) >= -5)
    if (hit) return hit.end
    const base = newest ? ms(newest.end) : ms(`${q.end.slice(0, 4)}-12-31`)
    for (let k = -30; k <= 30; k++) {
      const d = new Date(base); d.setUTCFullYear(d.getUTCFullYear() + k)
      if (d.getTime() >= ms(q.end) - 7 * DAY) return iso(d)
    }
    return q.end
  }
  const label = (r) => {
    if (r.kind === 'FY') return { fy: fyOf(r.end), fp: 'FY' }
    const fyEnd = fyEndFor(r)
    const q = Math.min(4, Math.max(1, 4 - Math.round(days(r.end, fyEnd) / 91.3)))
    return { fy: fyOf(fyEnd), fp: `Q${q}` }
  }

  // Restatements: every filing that repeats a period is kept; only the latest-filed is current.
  const groups = new Map()
  for (const r of raw) {
    const k = `${r.metric}|${r.start}|${r.end}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  const rows = []
  for (const list of groups.values()) {
    list.sort((a, b) => a.filed.localeCompare(b.filed) || a.accn.localeCompare(b.accn))
    list.forEach((r, i) => rows.push({
      metric: r.metric, ...label(r), period_start: r.start, period_end: r.end, form: r.form, value: r.value,
      tag: r.tag, filed: r.filed, accn: r.accn, derived: false, superseded: i < list.length - 1,
    }))
  }

  // Q4 = FY − (Q1 + Q2 + Q3) where the 10-K didn't report the quarter itself.
  const cur = rows.filter((r) => !r.superseded)
  const at = (metric, fy, fp) => cur.find((r) => r.metric === metric && r.fy === fy && r.fp === fp)
  for (const y of cur.filter((r) => r.fp === 'FY' && DERIVE_Q4.includes(r.metric))) {
    if (at(y.metric, y.fy, 'Q4')) continue
    const qs = ['Q1', 'Q2', 'Q3'].map((fp) => at(y.metric, y.fy, fp))
    if (qs.some((q) => !q)) continue
    rows.push({
      metric: y.metric, fy: y.fy, fp: 'Q4', period_start: iso(ms(qs[2].period_end) + DAY), period_end: y.period_end,
      form: y.form, value: y.value - qs.reduce((s, q) => s + q.value, 0), tag: y.tag, filed: y.filed, accn: y.accn,
      derived: true, superseded: false,
    })
  }
  return rows
}

const SHOW_YEARS = 5, SHOW_QUARTERS = 8

/** DB rows (current + superseded) → { years, quarters, flags, latest }. */
export function secHistory(dbRows) {
  const rows = dbRows.map((r) => ({ ...r, value: Number(r.value) }))
  const first = new Map()
  for (const r of [...rows].sort((a, b) => String(a.filed).localeCompare(String(b.filed)))) {
    const k = `${r.metric}|${r.period_start}|${r.period_end}`
    if (!first.has(k)) first.set(k, r)
  }
  const periods = new Map()
  for (const r of rows.filter((x) => !x.superseded)) {
    const key = `${r.fy}-${r.fp}`
    const p = periods.get(key) ?? { key, fy: r.fy, fp: r.fp, end: r.period_end, cells: {}, filing: null }
    const o = first.get(`${r.metric}|${r.period_start}|${r.period_end}`)
    const restated = o && o.accn !== r.accn && Math.abs(o.value - r.value) > 1e-9 * Math.max(1, Math.abs(r.value))
    p.cells[r.metric] = { value: r.value, derived: r.derived, tag: r.tag, accn: r.accn, form: r.form, filed: r.filed,
      restatedFrom: restated ? { value: o.value, form: o.form, filed: o.filed, accn: o.accn } : null }
    if (r.period_end > p.end) p.end = r.period_end
    // The column links to the filing that first reported the period (the one it belongs to).
    if (o && (!p.filing || String(o.filed) < String(p.filing.filed))) p.filing = { accn: o.accn, form: o.form, filed: o.filed }
    periods.set(key, p)
  }
  // A derived Q4 belongs to its year's 10-K, not to whichever later filing repeated the FY figure.
  for (const p of periods.values()) {
    if (Object.values(p.cells).every((c) => c.derived)) p.filing = periods.get(`${p.fy}-FY`)?.filing ?? p.filing
  }
  const all = [...periods.values()].sort((a, b) => String(a.end).localeCompare(String(b.end)))
  const fyAll = all.filter((p) => p.fp === 'FY')
  const qAll = all.filter((p) => p.fp !== 'FY')
  const years = fyAll.slice(-SHOW_YEARS)
  const quarters = qAll.slice(-SHOW_QUARTERS)

  const flags = []
  const v = (p, m) => p?.cells[m]?.value
  for (const p of [...years, ...quarters]) {
    const ni = v(p, 'net_income'), sh = v(p, 'shares_diluted'), eps = v(p, 'eps_diluted')
    if (ni != null && sh && eps) {
      const implied = ni / sh, gap = (implied - eps) / Math.abs(eps)
      if (Math.abs(gap) > 0.02) flags.push({ kind: 'eps', period: p.key, fy: p.fy, fp: p.fp, implied, eps, gap })
    }
    const prior = (p.fp === 'FY' ? fyAll : qAll).find((x) => x.fy === p.fy - 1 && x.fp === p.fp)
    for (const m of ['revenue', 'net_income']) {
      const now = v(p, m), was = v(prior, m)
      if (now == null || was == null || was === 0) continue
      const change = (now - was) / Math.abs(was)
      if (Math.abs(change) > 1) flags.push({ kind: 'yoy', period: p.key, fy: p.fy, fp: p.fp, metric: m, change, prior: was })
    }
  }
  const latest = rows.reduce((m, r) => (!m || String(r.filed) > String(m.filed) ? r : m), null)
  return { years, quarters, flags, latest: latest && { accn: latest.accn, form: latest.form, filed: latest.filed } }
}

const round2 = (x) => (x == null ? null : Math.round(x * 100) / 100)

/** Newest fiscal year in model units: $ millions, millions of shares. */
export function secActuals(history) {
  const y = history?.years?.at(-1)
  if (!y) return null
  const m = (k) => (y.cells[k] ? round2(y.cells[k].value / 1e6) : null)
  return { fy: y.fy, revenue: m('revenue'), net_income: m('net_income'), shares: m('shares_diluted') }
}

export const ACTUAL_FIELDS = ['revenue', 'net_income', 'shares']

/**
 * Fill model actuals from SEC. Only empty or SEC-sourced fields change; a manual number is never
 * overwritten. If a manual number is for a different year, nothing is filled (years never mix).
 */
export function fillActuals(inputs, sec) {
  if (!sec) return { inputs, filled: [] }
  const a = inputs.actual
  const free = (k) => a[k].v === '' || a[k].src === 'sec'
  if (ACTUAL_FIELDS.some((k) => !free(k)) && a.fy !== '' && Number(a.fy) !== sec.fy) return { inputs, filled: [] }
  const next = structuredClone(inputs)
  const filled = ACTUAL_FIELDS.filter((k) => free(k) && sec[k] != null)
  for (const k of filled) next.actual[k] = { v: sec[k], src: 'sec' }
  if (filled.length) next.actual.fy = sec.fy
  return { inputs: next, filled }
}

/** Newest 10-K / 10-Q (or amendment) in an EDGAR submissions JSON. */
export function latestPeriodic(subs) {
  const r = subs?.filings?.recent
  if (!r?.form) return null
  const i = r.form.findIndex((f) => /^10-[KQ]/.test(f))
  return i < 0 ? null : { accn: r.accessionNumber[i], filed: r.filingDate[i], form: r.form[i], period: r.reportDate[i] || null }
}

export const filingUrl = (cik, accn) =>
  `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${String(accn).replace(/-/g, '')}/${accn}-index.htm`
