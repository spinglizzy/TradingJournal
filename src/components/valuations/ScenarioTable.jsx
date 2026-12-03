import { useState } from 'react'
import { SCENARIOS } from '../../../server/lib/valuationEngine.js'
import { NumInput } from './parts.jsx'
import { SCEN_LABEL, SCEN_TEXT } from './format.js'

/** Where bear / base / bull sit between the row's min and max, so the spread reads at a glance. */
function SpreadBar({ values }) {
  const nums = SCENARIOS.map((k) => (values[k] === '' || values[k] == null ? null : Number(values[k])))
  const have = nums.filter((v) => v != null)
  if (have.length < 2) return <span className="text-[11px] text-gray-600">—</span>
  const lo = Math.min(...have), hi = Math.max(...have)
  if (hi - lo < 1e-12) return <span className="text-[11px] text-gray-600">same</span>
  const base = nums[1]
  const dot = { bear: 'bg-red-400', base: 'bg-gray-200', bull: 'bg-emerald-400' }
  return (
    <div className="flex items-center gap-2" title={`range ${lo} – ${hi}`}>
      <div className="relative h-1.5 w-20 rounded-full bg-gray-800">
        {SCENARIOS.map((k, i) => nums[i] != null && (
          <span key={k} className={`absolute top-1/2 w-2.5 h-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-gray-900 ${dot[k]}`}
            style={{ left: `${((nums[i] - lo) / (hi - lo)) * 100}%` }} />
        ))}
      </div>
      {base ? <span className="text-[11px] font-mono text-gray-500">±{(((hi - lo) / 2 / Math.abs(base)) * 100).toFixed(0)}%</span> : null}
    </div>
  )
}

export default function ScenarioTable({ inputs, years, onScenario, onSelect }) {
  const fy = Number(inputs.guide.fy) || null
  const y = (k) => (fy ? `FY${String(fy + k).slice(-2)}` : `Y${k}`)
  const rows = [
    { f: 'rev1', label: `${y(1)} revenue`, unit: '$M' },
    { f: 'm1',   label: `${y(1)} net margin`, unit: '%', pct: true },
    { f: 'g',    label: `Revenue growth ${y(2)}–${y(years)}`, unit: '%/yr', pct: true },
    { f: 'mT',   label: `${y(years)} net margin`, unit: '%', pct: true },
    { f: 'dil',  label: 'Share dilution', unit: '%/yr', pct: true },
    { f: 'pe',   label: 'Exit P/E', unit: 'x' },
  ]
  const sel = inputs.scenario
  // Phones show one scenario column at a time; this only picks which one to view, not the model's scenario.
  const [view, setView] = useState(sel)
  const only = (k) => (k === view ? '' : 'hidden sm:table-cell')
  return (
    <div className="-mx-1">
      <div className="sm:hidden flex p-1 mb-3 bg-gray-800 rounded-lg" role="tablist" aria-label="Scenario column">
        {SCENARIOS.map((k) => (
          <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}
            className={`flex-1 py-1.5 rounded-md text-xs font-semibold transition-colors ${view === k ? `bg-gray-900 ${SCEN_TEXT[k]}` : 'text-gray-500'}`}>
            {SCEN_LABEL[k]}{sel === k ? ' •' : ''}
          </button>
        ))}
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-[11px] text-gray-500">
            <th className="text-left font-medium px-1 pb-2">Input</th>
            {SCENARIOS.map((k) => (
              <th key={k} className={`px-1 pb-2 w-24 sm:w-28 ${only(k)}`}>
                <button onClick={() => onSelect(k)} title="Use this scenario in the model"
                  className={`w-full py-1 rounded-md font-semibold transition-colors ${sel === k ? `bg-indigo-500/15 ${SCEN_TEXT[k]}` : 'text-gray-500 hover:text-gray-300'}`}>
                  {SCEN_LABEL[k]}
                </button>
              </th>
            ))}
            <th className="text-left font-medium px-2 pb-2 w-28 sm:w-32">Spread</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.f} className="border-t border-gray-800/60">
              <td className="px-1 py-1.5 text-gray-300">{r.label} <span className="text-[11px] text-gray-600">{r.unit}</span></td>
              {SCENARIOS.map((k) => (
                <td key={k} className={`px-1 py-1.5 ${sel === k ? 'bg-indigo-500/5' : ''} ${only(k)}`}>
                  <NumInput aria-label={`${SCEN_LABEL[k]} ${r.label}`} pct={r.pct}
                    value={inputs.scenarios[k][r.f]} onChange={(v) => onScenario(k, r.f, v)} />
                </td>
              ))}
              <td className="px-2 py-1.5">
                <SpreadBar values={Object.fromEntries(SCENARIOS.map((k) => [k, inputs.scenarios[k][r.f]]))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-[11px] text-gray-600 mt-2 px-1">
        Spread: <span className="text-red-400">●</span> bear <span className="text-gray-200">●</span> base <span className="text-emerald-400">●</span> bull — left is the lowest value, right the highest.
      </p>
    </div>
  )
}
