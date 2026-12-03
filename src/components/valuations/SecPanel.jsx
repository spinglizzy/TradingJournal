import { Download, RefreshCw, ExternalLink, AlertTriangle } from 'lucide-react'
import { filingUrl } from '../../../server/lib/secFacts.js'
import { btnPrimary, btnGhost } from '../dragon/format.js'
import { Card, ScrollX } from './parts.jsx'
import { ago, sPct, stickyCol, usd } from './format.js'

const M = (v) => (v == null ? '—' : (v / 1e6).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 }))
const ROWS = [
  ['revenue', 'Revenue', '$M', M],
  ['net_income', 'Net income', '$M', M],
  ['eps_diluted', 'Diluted EPS', '$', (v) => usd(v)],
  ['shares_diluted', 'Diluted shares', 'M', M],
]
const NAME = { revenue: 'Revenue', net_income: 'Net income' }
const periodLabel = (p) => (p.fp === 'FY' ? `FY${String(p.fy).slice(-2)}` : `${p.fp} FY${String(p.fy).slice(-2)}`)
const fmtDate = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '')

function Cell({ c, fmt }) {
  if (!c) return <span className="text-gray-600">—</span>
  const r = c.restatedFrom
  return (
    <span title={c.derived ? 'Derived: full year − (Q1 + Q2 + Q3). The 10-K doesn’t report Q4 on its own.'
      : r ? `Restated. First reported as ${fmt(r.value)} in the ${r.form} filed ${fmtDate(r.filed)}.` : undefined}
      className={c.derived ? 'italic text-sky-300' : ''}>
      {fmt(c.value)}
      {c.derived && <span className="ml-1 text-[9px] not-italic text-sky-400/80 align-top">derived</span>}
      {r && <span className="ml-1 text-[9px] text-amber-400 align-top">restated</span>}
    </span>
  )
}

function SecTable({ periods, cik }) {
  if (!periods.length) return <p className="text-xs text-gray-600">Nothing reported.</p>
  return (
    <ScrollX startAtEnd>
      <table className="w-full text-sm" style={{ minWidth: 140 + periods.length * 92 }}>
        <thead>
          <tr className="text-[11px] text-gray-500">
            <th className={`${stickyCol} text-left font-medium pb-2 pr-3`} />
            {periods.map((p) => (
              <th key={p.key} className="text-right font-medium pb-2 px-2 whitespace-nowrap">
                <div className="text-gray-300">{periodLabel(p)}</div>
                {p.filing && (
                  <a href={filingUrl(cik, p.filing.accn)} target="_blank" rel="noopener noreferrer"
                    title={`${p.filing.form} filed ${fmtDate(p.filing.filed)} — open on EDGAR`}
                    className="inline-flex items-center gap-0.5 text-[10px] text-gray-600 hover:text-indigo-300">
                    {p.filing.form} <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map(([k, label, unit, fmt]) => (
            <tr key={k} className="border-t border-gray-800/60">
              <td className={`${stickyCol} py-1.5 pr-3 text-gray-300 whitespace-nowrap`}>{label} <span className="text-[11px] text-gray-600">{unit}</span></td>
              {periods.map((p) => <td key={p.key} className="py-1.5 px-2 text-right font-mono whitespace-nowrap"><Cell c={p.cells[k]} fmt={fmt} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollX>
  )
}

function flagText(f) {
  const at = periodLabel(f)
  if (f.kind === 'eps') {
    return `${at}: net income ÷ diluted shares = ${usd(f.implied)}, but reported diluted EPS is ${usd(f.eps)} (${Math.abs(f.gap * 100).toFixed(1)}% apart). Usually preferred dividends or a second share class — check the filing before using EPS.`
  }
  return `${at}: ${NAME[f.metric]} ${sPct(f.change)} vs a year earlier (${M(f.prior)}M). Check for an acquisition, a one-off or a restatement.`
}

export default function SecPanel({ row, sec, busy, latestFiling, onFetch, onCheck }) {
  const h = sec?.history
  const fetched = !!row.sec_fetched_at && h?.years?.length + h?.quarters?.length > 0
  const latest = latestFiling ?? h?.latest
  const tags = fetched ? [...h.years, ...h.quarters].at(-1)?.cells ?? {} : {}

  if (!sec) return <Card title="SEC filings"><p className="text-sm text-gray-500">Loading…</p></Card>
  if (!row.cik) {
    return <Card title="SEC filings"><p className="text-sm text-gray-400">SEC doesn’t list {row.ticker}, so there are no filings to pull. Enter the actuals by hand on the Model tab.</p></Card>
  }
  return (
    <div className="space-y-6">
      <Card title="SEC filings">
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={!!busy} onClick={onFetch} className={`${fetched ? btnGhost : btnPrimary} flex items-center gap-1.5 whitespace-nowrap`}>
            <Download className="w-4 h-4" /> {busy === 'fetch' ? 'Fetching…' : fetched ? 'Refresh from SEC' : 'Fetch financials'}
          </button>
          <button disabled={!!busy} onClick={onCheck} className={`${btnGhost} flex items-center gap-1.5 whitespace-nowrap`}>
            <RefreshCw className={`w-4 h-4 ${busy === 'check' ? 'animate-spin' : ''}`} /> {busy === 'check' ? 'Checking…' : 'Check for new filings'}
          </button>
          <div className="text-xs text-gray-500">
            {row.sec_fetched_at ? `Pulled ${ago(row.sec_fetched_at)}` : 'Not pulled yet'}
            {latest && <> · Latest filing{' '}
              <a href={filingUrl(row.cik, latest.accn)} target="_blank" rel="noopener noreferrer" className="text-indigo-300 hover:text-indigo-200 inline-flex items-center gap-0.5">
                {latest.form} filed {fmtDate(latest.filed)} <ExternalLink className="w-3 h-3" />
              </a></>}
          </div>
        </div>
        {row.has_new_filing && (
          <p className="mt-3 text-xs text-amber-300 bg-amber-500/10 rounded-lg px-3 py-2">
            There’s a newer 10-K/10-Q on EDGAR than the one you last pulled. Refresh from SEC to bring it in — your manual numbers won’t be touched.
          </p>
        )}
        <p className="mt-3 text-[11px] text-gray-500 leading-relaxed">
          These are GAAP figures as filed (10-K / 10-Q XBRL). Company guidance and “adjusted” numbers usually exclude stock comp and one-offs, so they won’t match.
          Refreshing fills the Model’s actuals only where they’re empty or already from SEC — a number you typed is never overwritten.
          {fetched && tags.revenue && <> Revenue tag: <span className="font-mono text-gray-400">{tags.revenue.tag}</span>.</>}
        </p>
      </Card>

      {fetched && <>
        <Card title="Annual — last 5 fiscal years"><SecTable periods={h.years} cik={row.cik} /></Card>
        <Card title="Quarterly — last 8 quarters"><SecTable periods={h.quarters} cik={row.cik} /></Card>
        {h.flags.length > 0 && (
          <Card title={`Check these (${h.flags.length})`}>
            <ul className="space-y-2">
              {h.flags.map((f, i) => (
                <li key={i} className="flex gap-2 text-xs text-gray-300"><AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />{flagText(f)}</li>
              ))}
            </ul>
          </Card>
        )}
      </>}
    </div>
  )
}
