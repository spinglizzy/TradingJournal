import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { valuationsApi } from '../api/valuations.js'
import { model } from '../../server/lib/valuationEngine.js'
import LoadingSpinner from '../components/ui/LoadingSpinner.jsx'
import { ErrorBox } from '../components/dragon/ui.jsx'
import { inputCls, btnPrimary } from '../components/dragon/format.js'
import { usd, sPct, tone } from '../components/valuations/format.js'

// shortcut: plain list so the detail page is reachable; the real watchlist (cards, drag order, filters, highlights) is step 4.
export default function Valuations() {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [ticker, setTicker] = useState('')
  const [busy, setBusy] = useState(false)
  const navigate = useNavigate()

  useEffect(() => { valuationsApi.list().then(setRows, (e) => setError(e?.message || 'Failed to load')) }, [])

  async function add(e) {
    e.preventDefault()
    setBusy(true); setError(null)
    try { const r = await valuationsApi.create({ ticker }); navigate(`/valuations/${r.id}`) }
    catch (err) { setError(err?.message || 'Could not add') }
    finally { setBusy(false) }
  }

  if (!rows && !error) return <LoadingSpinner className="h-64" />
  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-white">Valuations</h1>
          <p className="text-sm text-gray-500 mt-1">Your model, thesis and history for each stock.</p>
        </div>
        <form onSubmit={add} className="flex gap-2">
          <input value={ticker} onChange={(e) => setTicker(e.target.value.toUpperCase())} placeholder="Ticker" className={`${inputCls} w-32`} />
          <button disabled={busy || !ticker.trim()} className={`${btnPrimary} flex items-center gap-1.5`}><Plus className="w-4 h-4" /> Add stock</button>
        </form>
      </div>
      <ErrorBox>{error}</ErrorBox>
      <div className="space-y-2 mt-4">
        {rows?.map((r) => {
          const out = model(r.inputs)
          return (
            <Link key={r.id} to={`/valuations/${r.id}`}
              className="flex items-center justify-between gap-4 bg-gray-900 border border-gray-800 hover:border-gray-700 rounded-xl px-5 py-4">
              <div>
                <div className="font-semibold text-white">{r.ticker} <span className="text-sm font-normal text-gray-500">{r.name}</span></div>
                <div className="text-[11px] text-gray-500 capitalize">{r.status}</div>
              </div>
              <div className="text-right font-mono">
                <div className="text-white">{usd(out.scenarios.base.fairValue)}</div>
                <div className={`text-[11px] ${tone(out.scenarios.base.upside)}`}>{sPct(out.scenarios.base.upside)}</div>
              </div>
            </Link>
          )
        })}
        {rows?.length === 0 && <p className="text-sm text-gray-500">No stocks yet — add a ticker to start a model.</p>}
      </div>
    </div>
  )
}
