import { SCENARIOS } from '../../../server/lib/valuationEngine.js'
import { usd, mil, pct1, sPct, tone, SCEN_LABEL, SCEN_TEXT, stickyCol } from './format.js'
import { ScrollX } from './parts.jsx'

function Row({ label, children, cls = 'text-gray-200' }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 text-sm">
      <span className="text-gray-500">{label}</span><span className={`font-mono ${cls}`}>{children}</span>
    </div>
  )
}

/** The pinned result: three fair values side by side + the selected scenario's detail. */
export function OutputsPanel({ out, inputs, onSelect }) {
  const fy = Number(inputs.guide.fy) || null
  const lastFy = fy ? `FY${String(fy + out.years).slice(-2)}` : `Y${out.years}`
  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl p-4 space-y-4">
      <div className="grid grid-cols-3 gap-2">
        {SCENARIOS.map((k) => {
          const s = out.scenarios[k]
          const on = out.scenario === k
          return (
            <button key={k} onClick={() => onSelect(k)}
              className={`rounded-lg px-2 py-3 text-center border transition-colors ${on ? 'border-indigo-500 bg-indigo-500/10' : 'border-gray-800 hover:border-gray-700'}`}>
              <div className={`text-[11px] font-semibold ${SCEN_TEXT[k]}`}>{SCEN_LABEL[k]}</div>
              <div className="font-mono font-bold text-lg text-white mt-0.5">{usd(s.fairValue)}</div>
              <div className={`text-[11px] font-mono ${tone(s.upside)}`}>{sPct(s.upside)}</div>
            </button>
          )
        })}
      </div>
      <div className="border-t border-gray-800 pt-2">
        <div className="text-[11px] text-gray-500 mb-1">{SCEN_LABEL[out.scenario]} case · {out.years} years</div>
        <Row label="Fair value today" cls="text-white font-bold">{usd(out.fairValue)}</Row>
        <Row label="Upside vs price" cls={tone(out.upside)}>{sPct(out.upside)}</Row>
        <Row label={`Implied return to ${lastFy}`} cls={tone(out.impliedReturn)}>{out.impliedReturn == null ? '—' : `${sPct(out.impliedReturn)}/yr`}</Row>
        <Row label={`${lastFy} EPS`}>{usd(out.terminalEps)}</Row>
        <Row label={`${lastFy} price at exit P/E`}>{usd(out.terminalPrice)}</Row>
      </div>
    </div>
  )
}

/** A known (non-projected) year: actual or guide. Margin, EPS and P/E come from its own numbers. */
function knownCol(year, kind, rev, ni, shares, price, prevEps) {
  const num = (v) => (v === '' || v == null ? null : Number(v))
  rev = num(rev); ni = num(ni); shares = num(shares)
  const eps = ni != null && shares > 0 ? ni / shares : null
  return { year, kind, revenue: rev, netIncome: ni, shares, eps,
    margin: rev > 0 && ni != null ? ni / rev : null,
    epsGrowth: eps != null && prevEps > 0 ? eps / prevEps - 1 : null,
    pe: eps > 0 && price > 0 ? price / eps : null }
}

/** Actual → guide → projections for the selected scenario, in one line. */
export function ProjectionTable({ out, inputs }) {
  const a = inputs.actual, g = inputs.guide
  const price = Number(inputs.price)
  const actual = knownCol(Number(a.fy) || null, 'A', a.revenue.v, a.net_income.v, a.shares.v, price, null)
  const guide = knownCol(Number(g.fy) || null, 'guide', g.revenue, g.net_income, g.shares, price, actual.eps)
  const cols = [actual, guide, ...out.rows.map((r) => ({ ...r, kind: 'E' }))]
  const label = (c) => (c.year ? `FY${String(c.year).slice(-2)}${c.kind === 'guide' ? ' guide' : c.kind}` : c.kind === 'A' ? 'Actual' : c.kind === 'guide' ? 'Guide' : '')
  const lines = [
    ['Revenue ($M)', (c) => mil(c.revenue)],
    ['Net margin', (c) => pct1(c.margin)],
    ['Net income ($M)', (c) => mil(c.netIncome)],
    ['Diluted shares (M)', (c) => mil(c.shares)],
    ['EPS', (c) => usd(c.eps)],
    ['EPS growth', (c) => <span className={tone(c.epsGrowth)}>{sPct(c.epsGrowth)}</span>],
    ["P/E at today's price", (c) => (c.pe == null ? '—' : `${c.pe.toFixed(1)}x`)],
  ]
  const known = (c) => c.kind !== 'E'
  return (
    <ScrollX>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-[11px] text-gray-500">
            <th className={`text-left font-medium pb-2 pr-3 ${stickyCol}`} />
            {cols.map((c, i) => <th key={i} className={`text-right font-medium pb-2 px-2 whitespace-nowrap ${known(c) ? 'text-gray-600' : ''}`}>{label(c)}</th>)}
          </tr>
        </thead>
        <tbody>
          {lines.map(([name, f]) => (
            <tr key={name} className="border-t border-gray-800/60">
              <td className={`py-1.5 pr-3 text-gray-400 whitespace-nowrap ${stickyCol}`}>{name}</td>
              {cols.map((c, i) => <td key={i} className={`py-1.5 px-2 text-right font-mono ${known(c) ? 'text-gray-500' : 'text-gray-200'} ${i === 1 ? 'border-r border-gray-800' : ''}`}>{f(c)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollX>
  )
}
