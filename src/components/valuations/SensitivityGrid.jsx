import { NumInput, ScrollX } from './parts.jsx'
import { usd, sPct, stickyCol } from './format.js'

const near = (a, b) => a !== '' && b !== '' && Math.abs(Number(a) - Number(b)) < 1e-9

/** Green above the current price, red below; stronger the further away. */
function cellStyle(fv, price) {
  if (fv == null || !(price > 0)) return {}
  const r = fv / price
  const a = Math.min(0.55, 0.12 + Math.abs(r - 1) * 0.45)
  return { background: r >= 1 ? `rgba(16,185,129,${a})` : `rgba(239,68,68,${a})` }
}

export default function SensitivityGrid({ out, inputs, onGrid }) {
  const { margins, pes, cells } = out.grid
  const s = inputs.scenarios[inputs.scenario]
  const price = Number(inputs.price)
  const baseShown = margins.some((m) => near(m, s.mT)) && pes.some((p) => near(p, s.pe))
  const setAt = (key, i, v) => onGrid(key, (key === 'margins' ? margins : pes).map((x, j) => (j === i ? v : x)))

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-3 text-[11px] text-gray-500">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-gray-800 border border-gray-700 text-gray-200 font-mono">
          Price {usd(price > 0 ? price : null)}
        </span>
        <span className="inline-flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-emerald-500/60" /> above price</span>
        <span className="inline-flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-red-500/60" /> below price</span>
        <span className="inline-flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm ring-2 ring-indigo-400" /> your {inputs.scenario} case</span>
      </div>
      <ScrollX>
        <table className="text-sm border-separate border-spacing-1">
          <thead>
            <tr>
              <th className={`text-[10px] font-normal text-gray-500 text-left leading-tight pr-1 ${stickyCol}`}>Terminal margin ↓<br />Exit P/E →</th>
              {pes.map((p, j) => (
                <th key={j} className="w-20"><NumInput className="min-w-[4.75rem]" aria-label={`Grid P/E ${j + 1}`} value={p} suffix="x" onChange={(v) => setAt('pes', j, v)} /></th>
              ))}
            </tr>
          </thead>
          <tbody>
            {margins.map((m, i) => (
              <tr key={i}>
                <th className={`w-20 ${stickyCol}`}><NumInput className="min-w-[4.75rem]" aria-label={`Grid margin ${i + 1}`} value={m} pct suffix="%" onChange={(v) => setAt('margins', i, v)} /></th>
                {pes.map((p, j) => {
                  const fv = cells[i][j]
                  const isBase = near(m, s.mT) && near(p, s.pe)
                  return (
                    <td key={j} style={cellStyle(fv, price)}
                      title={price > 0 && fv != null ? `${sPct(fv / price - 1)} vs price` : undefined}
                      className={`rounded-md px-2 py-2 text-center font-mono text-white ${isBase ? 'ring-2 ring-indigo-400' : ''} ${fv == null ? 'bg-gray-800/50 text-gray-600' : ''}`}>
                      {usd(fv)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollX>
      {!baseShown && s.mT !== '' && s.pe !== '' && (
        <p className="text-[11px] text-gray-500 mt-2">
          Your {inputs.scenario} case ({(s.mT * 100).toFixed(1)}%, {s.pe}x) isn't on this grid — edit a row or column to include it.
        </p>
      )}
    </div>
  )
}
