import { useEffect, useState } from 'react'
import { statsApi } from '../../api/stats.js'
import LoadingSpinner from '../ui/LoadingSpinner.jsx'
import { MetricCard, Section, fmtPnl, fmtR } from './shared.jsx'
import { EXIT_REASONS } from '../../../server/lib/spreadEngine.js'

const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`)

function Table({ rows, label }) {
  if (!rows.length) return <div className="text-sm text-gray-600 py-2">No closed spreads</div>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-800 text-xs text-gray-500 text-left">
            <th className="py-2 pr-3">{label}</th><th className="py-2 pr-3">Trades</th><th className="py-2 pr-3">Win rate</th>
            <th className="py-2 pr-3">P&amp;L</th><th className="py-2 pr-3">Avg R</th><th className="py-2">Avg loss vs max</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-gray-800/50">
              <td className="py-2 pr-3 text-white">{label === 'Exit reason' ? (EXIT_REASONS[r.key] ?? 'Not set') : label === 'Structure' ? (r.key === 'put' ? 'Put' : 'Call') : r.key}</td>
              <td className="py-2 pr-3 text-gray-300">{r.trades}</td>
              <td className="py-2 pr-3 text-gray-300">{r.win_rate.toFixed(1)}%</td>
              <td className={`py-2 pr-3 font-mono ${r.pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{fmtPnl(r.pnl)}</td>
              <td className="py-2 pr-3 font-mono text-gray-300">{r.avg_r == null ? '—' : fmtR(r.avg_r)}</td>
              <td className="py-2 font-mono text-gray-300">{pct(r.avg_loss_of_max)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Spread stats. Credit and debit are never blended — one side at a time. */
export default function SpreadsTab({ dateRange }) {
  const [side, setSide] = useState('credit')
  // Keyed by request, so a stale side/range never shows under the new one.
  const [res, setRes] = useState({ key: null, data: null, error: null })
  const key = JSON.stringify({ ...dateRange, side })
  const data  = res.key === key ? res.data : null
  const error = res.key === key ? res.error : null

  useEffect(() => {
    let live = true
    statsApi.spreads(JSON.parse(key))
      .then((d) => { if (live) setRes({ key, data: d, error: null }) })
      .catch((e) => { if (live) setRes({ key, data: null, error: e.message }) })
    return () => { live = false }
  }, [key])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center bg-gray-800 rounded-lg p-0.5 gap-0.5">
          {[['credit', 'Credit spreads'], ['debit', 'Debit spreads']].map(([v, l]) => (
            <button key={v} type="button" onClick={() => setSide(v)}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${side === v ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-gray-200'}`}>{l}</button>
          ))}
        </div>
        {data && <span className="text-xs text-gray-500">{data.scope === 'paper' ? 'Paper trades only' : data.scope === 'all' ? 'Live + paper' : 'Live trades only'}</span>}
      </div>
      {error ? <div className="text-sm text-red-400">{error}</div> : !data ? <LoadingSpinner className="h-64" /> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <MetricCard label="Spreads" value={data.summary.trades} />
            <MetricCard label="Win rate" value={`${data.summary.win_rate.toFixed(1)}%`} />
            <MetricCard label="Total P&L" value={fmtPnl(data.summary.pnl)} color={data.summary.pnl >= 0 ? 'green' : 'red'} />
            <MetricCard label={side === 'credit' ? 'Avg credit' : 'Avg debit'} value={data.summary.avg_price == null ? '—' : data.summary.avg_price.toFixed(2)} />
            <MetricCard label="Avg return on risk" value={pct(data.summary.avg_ror)} sub="max profit ÷ max loss" />
            <MetricCard label="Avg loss vs max loss" value={pct(data.summary.avg_loss_of_max)} sub="lower = exits cap losses" />
          </div>
          <Section title="By structure"><Table rows={data.by_structure} label="Structure" /></Section>
          <Section title="By underlying"><Table rows={data.by_underlying} label="Underlying" /></Section>
          <Section title="By exit reason"><Table rows={data.by_exit} label="Exit reason" /></Section>
        </>
      )}
    </div>
  )
}
