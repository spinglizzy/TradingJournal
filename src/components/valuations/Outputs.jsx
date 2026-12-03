import { SCENARIOS } from '../../../server/lib/valuationEngine.js'
import { usd, mil, pct1, sPct, tone, SCEN_LABEL, SCEN_TEXT } from './format.js'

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

/** Year-by-year table for the selected scenario, starting from the guide year. */
export function ProjectionTable({ out, inputs }) {
  const g = inputs.guide
  const fy = Number(g.fy) || null
  const gEps = g.net_income !== '' && g.shares > 0 ? g.net_income / g.shares : null
  const price = Number(inputs.price)
  const cols = [
    { year: fy ?? 0, guide: true, revenue: g.revenue, margin: g.revenue > 0 && g.net_income !== '' ? g.net_income / g.revenue : null,
      netIncome: g.net_income, shares: g.shares, eps: gEps, epsGrowth: null, pe: gEps > 0 && price > 0 ? price / gEps : null },
    ...out.rows,
  ]
  const label = (c) => (fy ? `FY${String(c.year).slice(-2)}${c.guide ? ' guide' : 'E'}` : c.guide ? 'Guide' : `Y${c.year}`)
  const lines = [
    ['Revenue ($M)', (c) => mil(c.revenue)],
    ['Net margin', (c) => pct1(c.margin)],
    ['Net income ($M)', (c) => mil(c.netIncome)],
    ['Diluted shares (M)', (c) => mil(c.shares)],
    ['EPS', (c) => usd(c.eps)],
    ['EPS growth', (c) => <span className={tone(c.epsGrowth)}>{sPct(c.epsGrowth)}</span>],
    ['P/E at today\'s price', (c) => (c.pe == null ? '—' : `${c.pe.toFixed(1)}x`)],
  ]
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-[11px] text-gray-500">
            <th className="text-left font-medium pb-2 pr-3" />
            {cols.map((c, i) => <th key={i} className={`text-right font-medium pb-2 px-2 whitespace-nowrap ${c.guide ? 'text-gray-600' : ''}`}>{label(c)}</th>)}
          </tr>
        </thead>
        <tbody>
          {lines.map(([name, f]) => (
            <tr key={name} className="border-t border-gray-800/60">
              <td className="py-1.5 pr-3 text-gray-400 whitespace-nowrap">{name}</td>
              {cols.map((c, i) => <td key={i} className={`py-1.5 px-2 text-right font-mono ${c.guide ? 'text-gray-500' : 'text-gray-200'}`}>{f(c)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
