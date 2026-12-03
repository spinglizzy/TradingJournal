import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Trash2 } from 'lucide-react'
import ConfirmDialog from '../components/ui/ConfirmDialog.jsx'
import { valuationsApi } from '../api/valuations.js'
import { model, MIN_YEARS, MAX_YEARS } from '../../server/lib/valuationEngine.js'
import LoadingSpinner from '../components/ui/LoadingSpinner.jsx'
import { ErrorBox } from '../components/dragon/ui.jsx'
import { Card, NumInput, SaveStatus } from '../components/valuations/parts.jsx'
import { ago, isStale, STATUSES } from '../components/valuations/format.js'
import ScenarioTable from '../components/valuations/ScenarioTable.jsx'
import SensitivityGrid from '../components/valuations/SensitivityGrid.jsx'
import { OutputsPanel, ProjectionTable } from '../components/valuations/Outputs.jsx'

const SAVE_DELAY = 800
const selectCls = 'bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1.5 text-sm text-white focus:outline-none focus:border-indigo-500'

/** Debounced autosave: edits merge into one pending patch; saves run one at a time, in order. */
function useAutosave(id, onSaved) {
  const pending = useRef({})
  const timer = useRef(null)
  const chain = useRef(Promise.resolve())
  const [save, setSave] = useState({ state: null, error: null })

  const flush = useCallback(() => {
    clearTimeout(timer.current)
    const patch = pending.current
    if (!Object.keys(patch).length) return chain.current
    pending.current = {}
    setSave({ state: 'saving', error: null })
    chain.current = chain.current
      .then(() => valuationsApi.update(id, patch))
      .then((row) => {
        onSaved(row)
        if (!Object.keys(pending.current).length) setSave({ state: 'saved', error: null })
      }, (err) => {
        pending.current = { ...patch, ...pending.current }   // keep it; the next edit or Retry resends
        setSave({ state: 'error', error: err?.message || 'Save failed' })
      })
    return chain.current
  }, [id, onSaved])

  const queue = useCallback((patch) => {
    Object.assign(pending.current, patch)
    setSave({ state: 'pending', error: null })
    clearTimeout(timer.current)
    timer.current = setTimeout(flush, SAVE_DELAY)
  }, [flush])

  useEffect(() => {
    const warn = (e) => { if (Object.keys(pending.current).length) { flush(); e.preventDefault() } }
    window.addEventListener('beforeunload', warn)
    return () => { window.removeEventListener('beforeunload', warn); flush() }   // leaving the page saves
  }, [flush])

  // Drop unsaved edits (used before deleting the stock, so nothing is sent to a row that's gone).
  const cancel = useCallback(() => { clearTimeout(timer.current); pending.current = {} }, [])

  return { save, queue, flush, cancel }
}

export default function ValuationDetail() {
  const { id } = useParams()
  const [row, setRow] = useState(null)
  const [inputs, setInputs] = useState(null)
  const [error, setError] = useState(null)

  useEffect(() => {
    valuationsApi.get(id).then((r) => { setRow(r); setInputs(r.inputs) }, (err) => setError(err?.message || 'Failed to load'))
  }, [id])

  const onSaved = useCallback((r) => setRow((prev) => ({ ...prev, price_updated_at: r.price_updated_at, updated_at: r.updated_at })), [])
  const { save, queue, flush, cancel } = useAutosave(id, onSaved)
  const navigate = useNavigate()
  const [confirmDelete, setConfirmDelete] = useState(false)
  async function remove() {
    cancel()
    try { await valuationsApi.remove(id); navigate('/valuations') }
    catch (err) { setConfirmDelete(false); setError(err?.message || 'Delete failed') }
  }

  const out = useMemo(() => (inputs ? model(inputs) : null), [inputs])

  const edit = (fn) => setInputs((prev) => {
    const next = structuredClone(prev)
    fn(next)
    queue({ inputs: next })
    return next
  })
  const meta = (patch) => { setRow((r) => ({ ...r, ...patch })); queue(patch) }

  if (error) return <ErrorBox>{error}</ErrorBox>
  if (!row || !inputs) return <LoadingSpinner className="h-64" />

  const fyLabel = (v) => (v ? `FY${String(v).slice(-2)}` : '')
  const hist = [['revenue', 'Revenue', '$M'], ['net_income', 'Net income', '$M'], ['shares', 'Diluted shares', 'M']]

  return (
    <div>
      {/* Header */}
      <Link to="/valuations" className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-white mb-3">
        <ArrowLeft className="w-3.5 h-3.5" /> Valuations
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-white">{row.ticker}</h1>
          <input value={row.name ?? ''} placeholder="Company name" onChange={(e) => meta({ name: e.target.value })}
            className="mt-1 bg-transparent text-sm text-gray-400 placeholder-gray-600 focus:outline-none focus:text-white w-72 max-w-full" />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <select aria-label="Status" value={row.status} onChange={(e) => meta({ status: e.target.value })} className={selectCls}>
            {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <div className="flex items-center gap-1" role="group" aria-label="Conviction">
            <span className="text-[11px] text-gray-500 mr-1">Conviction</span>
            {[1, 2, 3, 4, 5].map((c) => (
              <button key={c} onClick={() => meta({ conviction: row.conviction === c ? null : c })}
                className={`w-7 h-7 rounded-md text-xs font-mono transition-colors ${row.conviction >= c ? 'bg-indigo-600 text-white' : 'bg-gray-800 text-gray-500 hover:text-white'}`}>{c}</button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-[11px] text-gray-500">
            Next earnings
            <input type="date" value={row.next_earnings_date ?? ''} onChange={(e) => meta({ next_earnings_date: e.target.value || null })} className={selectCls} />
          </label>
          <div className="w-28 text-right"><SaveStatus {...save} onRetry={flush} /></div>
          <button onClick={() => setConfirmDelete(true)} aria-label={`Delete ${row.ticker}`} title="Delete this stock"
            className="p-2 rounded-lg text-gray-600 hover:text-red-400 hover:bg-gray-800 transition-colors"><Trash2 className="w-4 h-4" /></button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px] items-start">
        {/* Outputs: pinned top-right on desktop, first on mobile */}
        <aside className="lg:order-2 lg:sticky lg:top-24">
          <OutputsPanel out={out} inputs={inputs} onSelect={(k) => edit((i) => { i.scenario = k })} />
        </aside>

        <div className="lg:order-1 space-y-6 min-w-0">
          <Card title="Market">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="block">
                <span className="block text-xs text-gray-400 font-medium mb-1.5">Current price</span>
                <NumInput prefix="$" dp={2} value={inputs.price} onChange={(v) => edit((i) => { i.price = v })} />
                <span className={`block text-[11px] mt-1 ${isStale(row.price_updated_at) ? 'text-amber-400' : 'text-gray-600'}`}>
                  {row.price_updated_at ? `Price updated ${ago(row.price_updated_at)}` : 'No price yet'}
                </span>
              </label>
              <label className="block">
                <span className="block text-xs text-gray-400 font-medium mb-1.5">Discount rate</span>
                <NumInput pct suffix="%" value={inputs.discount} onChange={(v) => edit((i) => { i.discount = v })} />
              </label>
              <label className="block">
                <span className="block text-xs text-gray-400 font-medium mb-1.5">Years to target ({MIN_YEARS}–{MAX_YEARS})</span>
                <NumInput suffix="yrs" value={inputs.years} onChange={(v) => edit((i) => { i.years = v })} />
                {inputs.years !== '' && Number(inputs.years) !== out.years && (
                  <span className="block text-[11px] mt-1 text-amber-400">Using {out.years}</span>
                )}
              </label>
            </div>
          </Card>

          <Card title="History">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[440px] text-sm">
                <thead>
                  <tr className="text-[11px] text-gray-500">
                    <th className="text-left font-medium pb-2" />
                    <th className="pb-2 px-1 w-40">
                      <div className="flex items-center gap-1.5 justify-end">Actual FY
                        <NumInput aria-label="Actual fiscal year" className="w-20" value={inputs.actual.fy} onChange={(v) => edit((i) => { i.actual.fy = v })} />
                      </div>
                    </th>
                    <th className="pb-2 px-1 w-40">
                      <div className="flex items-center gap-1.5 justify-end">Guide FY
                        <NumInput aria-label="Guidance fiscal year" className="w-20" value={inputs.guide.fy} onChange={(v) => edit((i) => { i.guide.fy = v })} />
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {hist.map(([f, label, unit]) => (
                    <tr key={f} className="border-t border-gray-800/60">
                      <td className="py-1.5 text-gray-300 whitespace-nowrap">{label} <span className="text-[11px] text-gray-600">{unit}</span></td>
                      <td className="py-1.5 px-1">
                        <div className="flex items-center gap-1.5">
                          <span className={`text-[10px] px-1.5 py-0.5 rounded ${inputs.actual[f].src === 'sec' ? 'bg-sky-500/15 text-sky-400' : 'bg-gray-800 text-gray-500'}`}>
                            {inputs.actual[f].src === 'sec' ? 'SEC' : 'manual'}
                          </span>
                          {/* Editing any number makes it manual — a fetch never overwrites a manual figure. */}
                          <NumInput aria-label={`Actual ${label}`} value={inputs.actual[f].v} onChange={(v) => edit((i) => { i.actual[f] = { v, src: 'manual' } })} />
                        </div>
                      </td>
                      <td className="py-1.5 px-1">
                        <NumInput aria-label={`Guide ${label}`} value={inputs.guide[f]} onChange={(v) => edit((i) => { i.guide[f] = v })} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-gray-600 mt-2">
              Projections start from the {fyLabel(inputs.guide.fy) || 'guide-year'} diluted share count. Actuals will fill from SEC filings once that's built.
            </p>
          </Card>

          <Card title="Scenarios">
            <ScenarioTable inputs={inputs} years={out.years}
              onSelect={(k) => edit((i) => { i.scenario = k })}
              onScenario={(k, f, v) => edit((i) => { i.scenarios[k][f] = v })} />
          </Card>

          <Card title={`Projection — ${out.scenario} case`}>
            <ProjectionTable out={out} inputs={inputs} />
          </Card>

          <Card title="Sensitivity — fair value today">
            <SensitivityGrid out={out} inputs={inputs} onGrid={(key, arr) => edit((i) => { i.grid[key] = arr })} />
          </Card>
        </div>
      </div>
      <ConfirmDialog isOpen={confirmDelete} onCancel={() => setConfirmDelete(false)} onConfirm={remove}
        title={`Delete ${row.ticker}?`} message="This deletes the model, notes and every snapshot for this stock. It can't be undone — set the status to Passed instead to keep the history." />
    </div>
  )
}
