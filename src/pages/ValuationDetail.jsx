import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Trash2, Camera } from 'lucide-react'
import { DatePicker } from '../components/ui/DatePicker.jsx'
import Modal from '../components/ui/Modal.jsx'
import History from '../components/valuations/History.jsx'
import DdPanel from '../components/valuations/DdPanel.jsx'
import SecPanel from '../components/valuations/SecPanel.jsx'
import { fillActuals, ACTUAL_FIELDS } from '../../server/lib/secFacts.js'
import { SNAP_TYPES } from '../lib/snapshots.js'
import { btnPrimary, btnGhost } from '../components/dragon/format.js'
import ConfirmDialog from '../components/ui/ConfirmDialog.jsx'
import { valuationsApi } from '../api/valuations.js'
import { model, cleanDd, MIN_YEARS, MAX_YEARS } from '../../server/lib/valuationEngine.js'
import LoadingSpinner from '../components/ui/LoadingSpinner.jsx'
import { ErrorBox } from '../components/dragon/ui.jsx'
import { Card, NumInput, SaveStatus } from '../components/valuations/parts.jsx'
import { ago, isStale, sPct, STATUSES, usd } from '../components/valuations/format.js'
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
    const clean = () => !Object.keys(pending.current).length
    if (!Object.keys(patch).length) return chain.current.then(clean)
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
    return chain.current.then(clean)   // true = everything is saved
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
  const [dd, setDd] = useState(null)
  const [snaps, setSnaps] = useState([])
  const [tab, setTab] = useState('model')
  const [snapForm, setSnapForm] = useState(null)   // { type, note } while the save-snapshot dialog is open
  const [snapBusy, setSnapBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [error, setError] = useState(null)
  const [sec, setSec] = useState(null)              // { cik, history, actuals } from the shared SEC cache
  const [secBusy, setSecBusy] = useState(null)      // 'fetch' | 'check'
  const [latestFiling, setLatestFiling] = useState(null)

  useEffect(() => {
    // A response that lands after this effect is gone (StrictMode's second run, a fast id change)
    // must not overwrite edits already made on screen.
    let live = true
    valuationsApi.get(id).then((r) => { if (live) { setRow(r); setInputs(r.inputs); setDd(cleanDd(r.dd)) } }, (err) => live && setError(err?.message || 'Failed to load'))
    valuationsApi.sec(id).then((s) => live && setSec(s), () => live && setSec({ history: null, actuals: null }))   // a failed read still lets the user fetch
    valuationsApi.snapshots(id).then((s) => live && setSnaps(s), (err) => live && setError(err?.message || 'Failed to load snapshots'))
    return () => { live = false }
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
  const editDd = (next) => { setDd(next); queue({ dd: next }) }

  // Save what's on screen first, so the snapshot (built server-side from the saved row) matches it.
  async function saveSnapshot(e) {
    e.preventDefault()
    setSnapBusy(true)
    try {
      if (!(await flush())) throw new Error('Your latest edits could not be saved, so the snapshot was not taken. Retry the save first.')
      const s = await valuationsApi.saveSnapshot(id, snapForm)
      setSnaps((list) => [...list, s]); setSnapForm(null)
      setNotice(`Snapshot saved — base fair value ${usd(s.outputs.scenarios.base.fairValue)}.`)
    } catch (err) { setSnapForm(null); setError(err?.message || 'Snapshot failed') }
    finally { setSnapBusy(false) }
  }
  // SEC: the server refreshes its cache; the fill itself goes through autosave like any edit,
  // so it can't race a keystroke. Manual numbers are never replaced (fillActuals).
  async function fetchSec() {
    setSecBusy('fetch')
    try {
      await flush()
      const r = await valuationsApi.secFetch(id)
      setRow((prev) => ({ ...prev, ...r.row, inputs: prev.inputs }))
      setSec({ cik: r.cik, history: r.history, actuals: r.actuals })
      setLatestFiling(r.latestFiling)
      let filled = []
      setInputs((prev) => {
        const res = fillActuals(prev, r.actuals)
        filled = res.filled
        if (res.filled.length) queue({ inputs: res.inputs })
        return res.inputs
      })
      const names = { revenue: 'revenue', net_income: 'net income', shares: 'diluted shares' }
      setNotice(r.actuals
        ? (filled.length ? `Pulled SEC filings. Filled FY${r.actuals.fy} ${filled.map((k) => names[k]).join(', ')} on the Model tab.`
          : `Pulled SEC filings. Your typed actuals were kept — the SEC figures sit beside them on the Model tab.`)
        : 'Pulled SEC filings, but there is no full fiscal year reported yet.')
    } catch (err) { setNotice(err?.message || 'SEC fetch failed') }
    finally { setSecBusy(null) }
  }
  async function checkSec() {
    setSecBusy('check')
    try {
      const r = await valuationsApi.secCheck(id)
      setRow((prev) => ({ ...prev, ...r.row, inputs: prev.inputs }))
      setLatestFiling(r.latestFiling)
      const f = r.latestFiling
      setNotice(!f ? 'SEC lists no 10-K or 10-Q for this company.'
        : !r.row.sec_fetched_at ? `Latest filing is a ${f.form} filed ${f.filed}. Fetch financials to pull it in.`
        : r.row.has_new_filing ? `New ${f.form} filed ${f.filed}. Refresh from SEC to pull it in.`
        : `No new filing. Latest is the ${f.form} filed ${f.filed}, already pulled.`)
    } catch (err) { setNotice(err?.message || 'SEC check failed') }
    finally { setSecBusy(null) }
  }

  async function deleteSnapshot(s) {
    try { await valuationsApi.deleteSnapshot(id, s.id); setSnaps((list) => list.filter((x) => x.id !== s.id)) }
    catch (err) { setError(err?.message || 'Delete failed') }
  }

  if (error) return <ErrorBox>{error}</ErrorBox>
  if (!row || !inputs || !dd) return <LoadingSpinner className="h-64" />

  const fyLabel = (v) => (v ? `FY${String(v).slice(-2)}` : '')
  const hist = [['revenue', 'Revenue', '$M'], ['net_income', 'Net income', '$M'], ['shares', 'Diluted shares', 'M']]
  const sa = sec?.actuals
  const sameFy = sa && (inputs.actual.fy === '' || Number(inputs.actual.fy) === sa.fy)
  const takeSec = (f) => edit((i) => { i.actual[f] = { v: sa[f], src: 'sec' }; if (i.actual.fy === '') i.actual.fy = sa.fy })
  const takeAllSec = () => edit((i) => { i.actual.fy = sa.fy; for (const f of ACTUAL_FIELDS) if (sa[f] != null) i.actual[f] = { v: sa[f], src: 'sec' } })
  const num = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 })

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
          <div className="flex items-center gap-2 text-[11px] text-gray-500">
            Next earnings
            <DatePicker compact clearable ariaLabel="Next earnings date" value={row.next_earnings_date ?? ''} onChange={(v) => meta({ next_earnings_date: v || null })} placeholder="Not set" className="w-44" />
          </div>
          <div className="w-28 text-right"><SaveStatus {...save} onRetry={flush} /></div>
          <button onClick={() => setSnapForm({ type: 'earnings', note: '' })} className={`${btnPrimary} flex items-center gap-1.5 whitespace-nowrap`}>
            <Camera className="w-4 h-4" /> Save snapshot
          </button>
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
          {notice && <div className="px-4 py-2.5 bg-gray-900 border border-gray-800 rounded-lg text-sm text-gray-300 flex justify-between gap-3">{notice}<button aria-label="Dismiss" onClick={() => setNotice(null)} className="text-gray-600 hover:text-white">×</button></div>}
          <div className="flex gap-1 p-1 bg-gray-900 border border-gray-800 rounded-xl w-fit max-w-full overflow-x-auto" role="tablist">
            {[['model', 'Model'], ['dd', 'Due diligence'], ['sec', 'Financials'], ['history', `History (${snaps.length})`]].map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className={`px-4 py-1.5 rounded-lg text-sm transition-colors whitespace-nowrap ${tab === k ? 'bg-white/[0.08] text-white font-medium' : 'text-gray-500 hover:text-white'}`}>
                {l}{k === 'sec' && row.has_new_filing && <span className="ml-1.5 inline-block w-1.5 h-1.5 rounded-full bg-amber-400 align-middle" aria-label="new filing" />}
              </button>
            ))}
          </div>
          {tab === 'dd' && <DdPanel dd={dd} onChange={editDd} />}
          {tab === 'sec' && <SecPanel row={row} sec={sec} busy={secBusy} latestFiling={latestFiling} onFetch={fetchSec} onCheck={checkSec} />}
          {tab === 'history' && <History snaps={snaps} onDelete={deleteSnapshot} />}
          {tab === 'model' && <>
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
                        {sameFy && sa[f] != null && !(inputs.actual[f].v !== '' && Math.abs(Number(inputs.actual[f].v) - sa[f]) < 1e-9) && (
                          <div className="flex items-center justify-end gap-1.5 mt-1 text-[11px] text-gray-500 whitespace-nowrap">
                            SEC {num(sa[f])}
                            {inputs.actual[f].v !== '' && sa[f] !== 0 && <span className="text-amber-400">{sPct((Number(inputs.actual[f].v) - sa[f]) / Math.abs(sa[f]))}</span>}
                            <button onClick={() => takeSec(f)} className="text-sky-400 hover:text-sky-300">Use SEC</button>
                          </div>
                        )}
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
              Projections start from the {fyLabel(inputs.guide.fy) || 'guide-year'} diluted share count. Actuals fill from the Financials tab (GAAP, as filed); typing a number makes it manual and a refresh won't touch it.
            </p>
            {sa && !sameFy && (
              <p className="text-[11px] text-gray-500 mt-1.5">
                SEC’s latest full year is FY{sa.fy}; your actuals are FY{inputs.actual.fy}.{' '}
                <button onClick={takeAllSec} className="text-sky-400 hover:text-sky-300">Use SEC FY{sa.fy} for all three</button>
              </p>
            )}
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
          </>}
        </div>
      </div>
      <Modal isOpen={!!snapForm} onClose={() => setSnapForm(null)} title={`Save snapshot — ${row.ticker}`} size="sm">
        {snapForm && (
          <form onSubmit={saveSnapshot} className="space-y-4">
            <p className="text-xs text-gray-500">Freezes the model, every output and your DD notes exactly as they are now. Later edits never change it.</p>
            <label className="block">
              <span className="block text-xs text-gray-400 font-medium mb-1.5">Type</span>
              <select value={snapForm.type} onChange={(e) => setSnapForm({ ...snapForm, type: e.target.value })} className={`${selectCls} w-full`}>
                {SNAP_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="block text-xs text-gray-400 font-medium mb-1.5">Note</span>
              <input autoFocus maxLength={500} value={snapForm.note} onChange={(e) => setSnapForm({ ...snapForm, note: e.target.value })}
                placeholder="e.g. Q4 26 beat, raised 2027 guide" className={`${selectCls} w-full`} />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSnapForm(null)} className={btnGhost}>Cancel</button>
              <button disabled={snapBusy} className={btnPrimary}>{snapBusy ? 'Saving…' : 'Save snapshot'}</button>
            </div>
          </form>
        )}
      </Modal>
      <ConfirmDialog isOpen={confirmDelete} onCancel={() => setConfirmDelete(false)} onConfirm={remove}
        title={`Delete ${row.ticker}?`} message="This deletes the model, notes and every snapshot for this stock. It can't be undone — set the status to Passed instead to keep the history." />
    </div>
  )
}
