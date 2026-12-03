import { useMemo, useState } from 'react'
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts'
import { GitCompare, Trash2 } from 'lucide-react'
import Modal from '../ui/Modal.jsx'
import ConfirmDialog from '../ui/ConfirmDialog.jsx'
import { ENGINE_VERSION } from '../../../server/lib/valuationEngine.js'
import { SNAP_LABEL, inputFields, outputFields, ddFields, compareFields, chartRows } from '../../lib/snapshots.js'
import { Card } from './parts.jsx'
import { usd, sPct, tone } from './format.js'
import { ProjectionTable } from './Outputs.jsx'
import RichView from './RichView.jsx'

const when = (ts) => new Date(ts).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const shortDay = (t) => new Date(t).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: '2-digit' })
const TYPE_STYLE = { earnings: 'bg-sky-500/15 text-sky-300', price: 'bg-gray-800 text-gray-400', thesis: 'bg-amber-500/15 text-amber-300', other: 'bg-gray-800 text-gray-400' }
const TypeBadge = ({ type }) => <span className={`text-[10px] px-1.5 py-0.5 rounded whitespace-nowrap ${TYPE_STYLE[type]}`}>{SNAP_LABEL[type]}</span>

/** Base-case fair value vs the price you entered, one point per snapshot. */
function FairValueChart({ snaps }) {
  const data = useMemo(() => chartRows(snaps), [snaps])
  if (data.length === 0) return <p className="text-sm text-gray-500">No snapshots yet. Save one after each earnings report or price check and this chart will show how your fair value tracked the price.</p>
  return (
    <div className="h-56">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="#ffffff10" vertical={false} />
          <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={shortDay} stroke="#6b7280" fontSize={11} padding={{ left: 16, right: 16 }} />
          <YAxis stroke="#6b7280" fontSize={11} width={48} tickFormatter={(v) => `$${v}`} domain={['auto', 'auto']} />
          <Tooltip contentStyle={{ background: '#111', border: '1px solid #333', borderRadius: 8, fontSize: 12 }}
            labelFormatter={(t) => when(t)} formatter={(v, name) => [usd(v), name]} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Line name="Bear" dataKey="bear" stroke="#f87171" strokeOpacity={0.45} strokeDasharray="4 3" dot={false} connectNulls isAnimationActive={false} />
          <Line name="Bull" dataKey="bull" stroke="#34d399" strokeOpacity={0.45} strokeDasharray="4 3" dot={false} connectNulls isAnimationActive={false} />
          <Line name="Base fair value" dataKey="base" stroke="#9aea62" strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />
          <Line name="Price" dataKey="price" stroke="#e5e7eb" strokeWidth={2} dot={{ r: 3 }} connectNulls isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function FieldTable({ rows }) {
  return (
    <table className="w-full text-sm">
      <tbody>
        {rows.map((f, i) => {
          const head = f.group && f.group !== rows[i - 1]?.group ? f.group : null
          return [
            head && <tr key={`${f.key}-g`}><td colSpan={2} className="pt-3 pb-1 text-[11px] text-gray-500 font-medium">{head}</td></tr>,
            <tr key={f.key} className="border-t border-gray-800/60">
              <td className="py-1 pr-3 text-gray-400">{f.label}</td><td className="py-1 text-right font-mono text-gray-200">{f.text}</td>
            </tr>,
          ]
        })}
      </tbody>
    </table>
  )
}

/** One snapshot, read-only, exactly as saved. */
function SnapshotView({ snap, onDelete }) {
  const o = snap.outputs
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <TypeBadge type={snap.type} /><span className="text-gray-400">{when(snap.created_at)}</span>
        {snap.note && <span className="text-gray-200">— {snap.note}</span>}
      </div>
      {snap.engine_version !== ENGINE_VERSION && (
        <p className="text-[11px] text-amber-400">Saved with model version {snap.engine_version} (current is {ENGINE_VERSION}). Figures are shown exactly as they were saved.</p>
      )}
      <div className="grid grid-cols-3 gap-2">
        {['bear', 'base', 'bull'].map((k) => (
          <div key={k} className="rounded-lg border border-gray-800 px-3 py-2 text-center">
            <div className={`text-[11px] ${k === 'bear' ? 'text-red-400' : k === 'bull' ? 'text-emerald-400' : 'text-gray-300'}`}>{k[0].toUpperCase() + k.slice(1)}</div>
            <div className="font-mono font-bold text-white">{usd(o.scenarios[k].fairValue)}</div>
            <div className={`text-[11px] font-mono ${tone(o.scenarios[k].upside)}`}>{sPct(o.scenarios[k].upside)}</div>
          </div>
        ))}
      </div>
      <div className="grid md:grid-cols-2 gap-6">
        <div><h3 className="text-xs font-semibold text-white mb-1">Outputs ({o.scenario} case)</h3><FieldTable rows={outputFields(o)} /></div>
        <div><h3 className="text-xs font-semibold text-white mb-1">Inputs</h3><FieldTable rows={inputFields(snap.inputs)} /></div>
      </div>
      <div><h3 className="text-xs font-semibold text-white mb-2">Projection</h3><ProjectionTable out={o} inputs={snap.inputs} /></div>
      <div className="space-y-4">
        {ddFields(snap.dd).map((d) => (
          <div key={d.key}>
            <h3 className="text-xs font-semibold text-white mb-1">{d.label}</h3>
            {!d.text ? <p className="text-xs text-gray-600">—</p>
              : d.html != null ? <RichView html={d.html} />
                : <ul className="text-sm text-gray-300 space-y-0.5">{snap.dd.catalysts.filter((c) => c.date || c.text).map((c, i) => <li key={i}><span className="font-mono text-gray-500 mr-2">{c.date || 'no date'}</span>{c.text}</li>)}</ul>}
          </div>
        ))}
      </div>
      <div className="pt-2 border-t border-gray-800 flex justify-end">
        <button onClick={onDelete} className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-red-400"><Trash2 className="w-3.5 h-3.5" /> Delete this snapshot</button>
      </div>
    </div>
  )
}

/** Two snapshots side by side (older on the left), changes highlighted. */
function CompareView({ a, b }) {
  const [onlyChanged, setOnlyChanged] = useState(true)
  const sections = [
    ['Outputs', compareFields(outputFields(a.outputs), outputFields(b.outputs))],
    ['Inputs', compareFields(inputFields(a.inputs), inputFields(b.inputs))],
    ['Due diligence', compareFields(ddFields(a.dd), ddFields(b.dd), (x) => x.text)],
  ]
  const total = sections.reduce((s, [, rows]) => s + rows.filter((r) => r.changed).length, 0)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-gray-400">{total} change{total === 1 ? '' : 's'}</p>
        <label className="flex items-center gap-2 text-xs text-gray-400">
          <input type="checkbox" checked={onlyChanged} onChange={(e) => setOnlyChanged(e.target.checked)} /> Only show changes
        </label>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[560px]">
          <thead>
            <tr className="text-[11px] text-gray-500 align-bottom">
              <th className="text-left font-medium pb-2 w-1/3" />
              {[a, b].map((s) => (
                <th key={s.id} className="text-left font-medium pb-2 px-2">
                  <div className="flex items-center gap-1.5 whitespace-nowrap"><TypeBadge type={s.type} /> {when(s.created_at)}</div>
                  {s.note && <div className="text-gray-400 font-normal mt-0.5">{s.note}</div>}
                </th>
              ))}
            </tr>
          </thead>
          {sections.map(([title, rows]) => {
            const shown = onlyChanged ? rows.filter((r) => r.changed) : rows
            return (
              <tbody key={title}>
                <tr><td colSpan={3} className="pt-4 pb-1 text-xs font-semibold text-white">{title}{shown.length === 0 && <span className="ml-2 font-normal text-gray-600">no changes</span>}</td></tr>
                {shown.map((r) => (
                  <tr key={r.key} className={`border-t border-gray-800/60 ${r.changed ? 'bg-amber-500/[0.07]' : ''}`}>
                    <td className="py-1.5 pr-3 text-gray-400 align-top">{r.group && title === 'Inputs' ? <span className="text-gray-600">{r.group} · </span> : null}{r.label}</td>
                    {[r.left, r.right].map((x, i) => (
                      <td key={i} className={`py-1.5 px-2 align-top ${title === 'Due diligence' ? 'text-gray-300 whitespace-pre-line' : 'font-mono'} ${r.changed && i === 1 ? 'text-amber-300' : 'text-gray-300'}`}>
                        {title === 'Due diligence' ? (x?.text ? (x.text.length > 600 ? `${x.text.slice(0, 600)}…` : x.text) : '—') : x?.text ?? '—'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )
          })}
        </table>
      </div>
    </div>
  )
}

export default function History({ snaps, onDelete }) {
  const [open, setOpen] = useState(null)        // snapshot being viewed
  const [picked, setPicked] = useState([])      // ids ticked for compare (max 2)
  const [comparing, setComparing] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const newestFirst = [...snaps].sort((x, y) => new Date(y.created_at) - new Date(x.created_at))
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p.slice(-1), id]))
  const pair = picked.map((id) => snaps.find((s) => s.id === id)).filter(Boolean).sort((x, y) => new Date(x.created_at) - new Date(y.created_at))

  return (
    <div className="space-y-6">
      <Card title="Fair value vs price">
        <FairValueChart snaps={snaps} />
      </Card>

      <Card title={`Snapshots (${snaps.length})`} right={snaps.length > 1 && (
        <button disabled={pair.length !== 2} onClick={() => setComparing(true)}
          className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-gray-800 text-gray-300 hover:text-white disabled:opacity-40">
          <GitCompare className="w-3.5 h-3.5" /> Compare {pair.length}/2
        </button>
      )}>
        {snaps.length === 0 && <p className="text-sm text-gray-500">Use “Save snapshot” at the top of the page to freeze the model and your notes as they are now.</p>}
        {snaps.length > 1 && <p className="text-[11px] text-gray-600 mb-2">Tick two snapshots to compare them.</p>}
        <ol className="space-y-1.5">
          {newestFirst.map((s) => {
            const base = s.outputs.scenarios.base
            return (
              <li key={s.id} className="flex items-center gap-3 rounded-lg border border-gray-800 hover:border-gray-700 px-3 py-2">
                {snaps.length > 1 && <input type="checkbox" aria-label={`Compare snapshot ${when(s.created_at)}`} checked={picked.includes(s.id)} onChange={() => toggle(s.id)} />}
                <button onClick={() => setOpen(s)} className="flex-1 min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-left">
                  <span className="text-xs text-gray-400 w-36 shrink-0">{when(s.created_at)}</span>
                  <TypeBadge type={s.type} />
                  <span className="flex-1 min-w-[8rem] text-sm text-gray-200 truncate">{s.note || <span className="text-gray-600">No note</span>}</span>
                  <span className="text-xs font-mono text-gray-400">price {usd(s.inputs.price === '' ? null : s.inputs.price)}</span>
                  <span className="text-xs font-mono text-white">base {usd(base.fairValue)}</span>
                  <span className={`text-xs font-mono ${tone(base.upside)}`}>{sPct(base.upside)}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </Card>

      <Modal isOpen={!!open} onClose={() => setOpen(null)} title={open ? `Snapshot — ${open.outputs.meta?.ticker ?? ''}` : ''} size="xl">
        {open && <SnapshotView snap={open} onDelete={() => setConfirm(open)} />}
      </Modal>
      <Modal isOpen={comparing && pair.length === 2} onClose={() => setComparing(false)} title="Compare snapshots" size="xl">
        {pair.length === 2 && <CompareView a={pair[0]} b={pair[1]} />}
      </Modal>
      <ConfirmDialog isOpen={!!confirm} onCancel={() => setConfirm(null)}
        onConfirm={async () => { const s = confirm; setConfirm(null); setOpen(null); setPicked((p) => p.filter((x) => x !== s.id)); await onDelete(s) }}
        title="Delete this snapshot?" message="It's removed from the timeline, the chart and comparisons. This can't be undone." />
    </div>
  )
}
