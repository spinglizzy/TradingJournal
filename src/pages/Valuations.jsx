import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { valuationsApi } from '../api/valuations.js'
import { model } from '../../server/lib/valuationEngine.js'
import { usToday } from '../../server/lib/dragonEngine.js'
import { flags, sortRows, reorderSubset } from '../lib/watchlist.js'
import LoadingSpinner from '../components/ui/LoadingSpinner.jsx'
import { ErrorBox } from '../components/dragon/ui.jsx'
import { inputCls, btnPrimary } from '../components/dragon/format.js'
import { ago, STATUSES } from '../components/valuations/format.js'
import WatchRow, { WatchHeader } from '../components/valuations/WatchRow.jsx'

const SORTS = [['manual', 'My order'], ['upside', 'Upside'], ['conviction', 'Conviction'], ['earnings', 'Next earnings']]
const chip = (on) => `px-3 py-1.5 rounded-full text-xs transition-colors ${on ? 'bg-white/[0.08] text-white font-medium' : 'text-gray-500 hover:text-white'}`

export default function Valuations() {
  const [rows, setRows] = useState(null)
  const [clock, setClock] = useState(null)        // { today, now } — read once per load, not during render
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [ticker, setTicker] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('all')
  const [sort, setSort] = useState('manual')
  const navigate = useNavigate()
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  useEffect(() => {
    valuationsApi.list().then((r) => { setRows(r); setClock({ today: usToday(), now: Date.now() }) }, (e) => setError(e?.message || 'Failed to load'))
  }, [])

  // Outputs are always derived from the stored inputs — never stored.
  const all = useMemo(() => (rows ?? []).map((r) => ({ ...r, out: model(r.inputs) })), [rows])
  const visible = useMemo(() => {
    if (!clock) return []
    return sortRows(status === 'all' ? all : all.filter((r) => r.status === status), sort, clock.today)
  }, [all, status, sort, clock])
  const counts = useMemo(() => Object.fromEntries(STATUSES.map(([k]) => [k, all.filter((r) => r.status === k).length])), [all])
  const draggable = sort === 'manual'

  async function onDragEnd({ active, over }) {
    if (!over || active.id === over.id) return
    const manual = sortRows(all, 'manual').map((r) => r.id)
    const next = reorderSubset(manual, visible.map((r) => r.id), active.id, over.id)
    const before = rows
    const pos = new Map(next.map((id, i) => [id, i + 1]))
    setRows((rs) => rs.map((r) => ({ ...r, sort_order: pos.get(r.id) })))
    try { await valuationsApi.reorder(next) }
    catch (e) { setRows(before); setError(`Couldn't save the new order — ${e?.message || 'try again'}`) }
  }

  async function add(e) {
    e.preventDefault()
    setBusy(true); setError(null); setNotice(null)
    try {
      const r = await valuationsApi.create({ ticker })
      if (r.sec === 'found') return navigate(`/valuations/${r.id}`)
      setRows((rs) => [...rs, r]); setTicker('')
      setNotice(r.sec === 'error'
        ? `${r.ticker} added, but SEC couldn't be reached for its name — type it on the stock's page.`
        : `${r.ticker} added. SEC doesn't list it (not a US filer?), so there's no name or reported history — type the name on its page.`)
    } catch (err) { setError(err?.message || 'Could not add') }
    finally { setBusy(false) }
  }

  if (!rows && !error) return <LoadingSpinner className="h-64" />
  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-white">Valuations</h1>
          <p className="text-sm text-gray-500 mt-1">Your model, thesis and history for each stock.</p>
        </div>
        <form onSubmit={add} className="flex gap-2">
          <input aria-label="Ticker to add" value={ticker} onChange={(e) => setTicker(e.target.value.toUpperCase())} placeholder="Ticker" className={`${inputCls} w-32`} />
          <button disabled={busy || !ticker.trim()} className={`${btnPrimary} flex items-center gap-1.5 whitespace-nowrap`}><Plus className="w-4 h-4" /> {busy ? 'Adding…' : 'Add stock'}</button>
        </form>
      </div>

      <ErrorBox>{error}</ErrorBox>
      {notice && <div className="px-4 py-3 mb-3 bg-gray-900 border border-gray-800 rounded-lg text-sm text-gray-300">{notice}</div>}

      {all.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 my-4">
          <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
            <button className={chip(status === 'all')} onClick={() => setStatus('all')}>All <span className="text-gray-600">{all.length}</span></button>
            {STATUSES.map(([k, l]) => (
              <button key={k} className={chip(status === k)} onClick={() => setStatus(k)}>{l} <span className="text-gray-600">{counts[k]}</span></button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-gray-500">
            Sort
            <select value={sort} onChange={(e) => setSort(e.target.value)}
              className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1.5 text-sm text-white focus:outline-none focus:border-indigo-500">
              {SORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
        </div>
      )}

      {visible.length > 0 && <WatchHeader />}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={visible.map((r) => r.id)} strategy={verticalListSortingStrategy}>
          <div className="space-y-2">
            {visible.map((r) => (
              <WatchRow key={r.id} row={r} draggable={draggable} f={flags(r, clock.today, clock.now)} updatedAgo={ago(r.updated_at)} />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      {!draggable && visible.length > 1 && <p className="text-[11px] text-gray-600 mt-3">Switch Sort to “My order” to drag stocks into your own order.</p>}
      {all.length === 0 && <p className="text-sm text-gray-500 mt-4">No stocks yet — add a ticker to start a model.</p>}
      {all.length > 0 && visible.length === 0 && <p className="text-sm text-gray-500 mt-4">No stocks with this status.</p>}
    </div>
  )
}
