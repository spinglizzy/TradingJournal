import { useEffect, useState } from 'react'
import { Clock, AlertTriangle, Plus } from 'lucide-react'
import { tradesApi } from '../../api/trades.js'
import { PaperBadge } from '../ui/ScopeToggle.jsx'
import { computeSpread, structureLabel, EXIT_REASONS, chainTotal } from '../../../server/lib/spreadEngine.js'

const money = (v) => (v == null ? '—' : `${v < 0 ? '−' : v > 0 ? '+' : ''}$${Math.abs(v).toFixed(2)}`)
const fmtHold = (m) => (m == null ? '—' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${(m / 1440).toFixed(1)}d`)

/** Spread figures, closes and the roll chain on the trade detail page. */
export default function SpreadPanel({ trade }) {
  const [chain, setChain] = useState([])
  useEffect(() => { tradesApi.chain(trade.id).then(setChain).catch(() => setChain([])) }, [trade.id])

  const r = computeSpread(trade)
  const credit = trade.spread_side === 'credit'
  const exits = Array.isArray(trade.spread_exits) ? trade.spread_exits : []
  const here = chain.findIndex((x) => x.id === trade.id)
  const rolledOnward = here >= 0 && here < chain.length - 1

  const cells = [
    ['Structure', `${structureLabel(trade.spread_side, trade.option_type)} ${trade.strike}/${trade.long_strike}`],
    ['Expiry', trade.expiry ?? '—'], ['Contracts', trade.contracts],
    [credit ? 'Credit received' : 'Debit paid', trade.entry_price?.toFixed(2)],
    ['Width', r.width ?? '—'], ['Max profit', r.max_profit != null ? `$${r.max_profit.toFixed(2)}` : '—'],
    ['Max loss', r.max_loss != null ? `$${r.max_loss.toFixed(2)}` : '—'], ['Breakeven', r.breakeven?.toFixed(2) ?? '—'],
    ['Return on risk', r.return_on_risk != null ? `${(r.return_on_risk * 100).toFixed(1)}%` : '—'],
    ['% of max loss', trade.pnl_percent != null ? `${trade.pnl_percent.toFixed(1)}%` : '—'],
    ['R', trade.r_multiple != null ? `${trade.r_multiple.toFixed(2)}R` : '—'],
    ['Entry → exit (NY)', `${trade.entry_time ?? '?'} → ${trade.exit_time ?? (trade.status === 'open' ? 'open' : '?')}`],
    ['Hold', fmtHold(r.hold_minutes)], ['Cash-settled', trade.cash_settled ? 'Yes' : 'No'],
    ['Exit reason', EXIT_REASONS[trade.exit_reason] ?? '—'],
    ['Level', trade.level_price != null || trade.level_note ? `${trade.level_price ?? ''} ${trade.level_note ?? ''}`.trim() : '—'],
    ['Entry mode', { net: 'Net price', legs: 'Leg prices', direct: 'Direct result' }[trade.pnl_mode] ?? '—'],
  ]

  return (
    <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden card-glow">
      <div className="px-5 py-3.5 border-b border-gray-800"><h2 className="text-sm font-semibold text-gray-300">Spread</h2></div>
      <div className="p-5 space-y-5">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-3 text-sm">
          {cells.map(([l, v]) => (
            <div key={l}><div className="text-xs text-gray-500">{l}</div><div className="font-mono text-gray-200">{v}</div></div>
          ))}
        </div>
        {(r.flags ?? []).map((f) => <div key={f} className="flex items-center gap-1.5 text-xs text-amber-300"><Clock className="w-3.5 h-3.5" />{f}</div>)}
        {(r.warnings ?? []).map((w) => <div key={w} className="flex items-center gap-1.5 text-xs text-amber-300"><AlertTriangle className="w-3.5 h-3.5" />{w}</div>)}

        {exits.length > 0 && trade.pnl_mode !== 'direct' && (
          <div>
            <div className="text-xs text-gray-500 mb-1.5">Closes{exits.length > 1 ? ` · blended ${trade.exit_price?.toFixed(2) ?? '—'}` : ''}</div>
            <div className="space-y-1 text-sm">
              {(r.exits ?? exits).map((x, i) => (
                <div key={i} className="flex flex-wrap gap-x-4 text-gray-300 font-mono">
                  <span>{x.contracts} ×</span>
                  <span>{x.kind ? EXIT_REASONS[x.kind] : x.price?.toFixed(2)}</span>
                  <span className="text-gray-500">{x.date ?? ''} {x.time ?? ''}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {chain.length > 1 && (
          <div>
            <div className="text-xs text-gray-500 mb-1.5">Roll chain · combined {money(chainTotal(chain))}</div>
            <div className="space-y-1 text-sm">
              {chain.map((c) => (
                <a key={c.id} href={`/trades/${c.id}`} className={`flex flex-wrap items-center gap-x-3 font-mono ${c.id === trade.id ? 'text-white' : 'text-gray-400 hover:text-white'}`}>
                  <span>{c.date}</span>
                  <span>{c.strike}/{c.long_strike} × {c.contracts}</span>
                  <span>{c.expiry}</span>
                  <span className={c.pnl == null ? 'text-gray-500' : c.pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}>{c.pnl == null ? 'open' : money(c.pnl)}</span>
                  {c.is_paper && <PaperBadge />}
                </a>
              ))}
            </div>
          </div>
        )}

        {trade.exit_reason === 'rolled' && !rolledOnward && (
          <a href={`/trades/new?roll_from=${trade.id}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium">
            <Plus className="w-3.5 h-3.5" /> Log the spread it rolled into
          </a>
        )}
      </div>
    </div>
  )
}
