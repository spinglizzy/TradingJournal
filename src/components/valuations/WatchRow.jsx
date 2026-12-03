import { Link } from 'react-router-dom'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical, CalendarClock, FileText, Clock } from 'lucide-react'
import { usd, sPct, tone, STATUS_STYLE } from './format.js'

const shortDate = (ymd) => (ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit', timeZone: 'UTC' }) : '—')

export function WatchHeader() {
  return (
    <div className="hidden md:grid grid-cols-[1.75rem_minmax(0,1.7fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,0.8fr)] gap-3 px-4 pb-2 text-[11px] text-gray-500">
      <span /><span>Stock</span><span className="text-right">Price</span><span className="text-right">Base fair value</span>
      <span className="text-center">Bear · Base · Bull</span><span className="text-center">Conviction</span><span>Next earnings</span><span>Updated</span>
    </div>
  )
}

/** One stock. `f` = highlight flags, `ago` = "x days ago" for updated_at. */
export default function WatchRow({ row, f, updatedAgo, draggable }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: row.id, disabled: !draggable })
  const s = row.out.scenarios
  // A bar, not a border colour: the liquid-dark theme forces .border-gray-800 with !important.
  const accent = f.newFiling ? 'bg-sky-400' : f.earningsIn != null ? 'bg-amber-400' : f.staleDays != null ? 'bg-orange-600' : null
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`relative flex items-stretch bg-gray-900 border border-gray-800 rounded-xl hover:border-gray-700 transition-colors ${isDragging ? 'z-20 shadow-2xl opacity-90' : ''}`}>
      {accent && <span aria-hidden className={`absolute left-0 inset-y-3 w-0.5 rounded-full ${accent}`} />}
      {draggable ? (
        <button {...attributes} {...listeners} aria-label={`Drag ${row.ticker} to reorder`}
          className="touch-none cursor-grab active:cursor-grabbing px-2 text-gray-600 hover:text-gray-300 flex items-center">
          <GripVertical className="w-4 h-4" />
        </button>
      ) : <span className="w-2" />}

      <Link to={`/valuations/${row.id}`}
        className="flex-1 min-w-0 grid grid-cols-2 gap-x-3 gap-y-2 py-3 pr-4 md:items-center md:grid-cols-[minmax(0,1.7fr)_minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,0.9fr)_minmax(0,0.9fr)_minmax(0,0.8fr)]">
        {/* Stock */}
        <div className="col-span-2 md:col-span-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-semibold text-white">{row.ticker}</span>
            <span className={`text-[10px] px-1.5 py-0.5 rounded capitalize ${STATUS_STYLE[row.status]}`}>{row.status}</span>
            {f.newFiling && <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400"><FileText className="w-3 h-3" />New filing</span>}
            {f.earningsIn != null && <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400"><CalendarClock className="w-3 h-3" />Earnings {f.earningsIn === 0 ? 'today' : `in ${f.earningsIn}d`}</span>}
            {f.staleDays != null && <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-orange-500/10 text-orange-400"><Clock className="w-3 h-3" />Not updated {f.staleDays}d</span>}
          </div>
          <div className="text-xs text-gray-500 truncate">{row.name || '—'}</div>
        </div>
        {/* Price */}
        <div className="md:text-right font-mono text-sm text-gray-200">
          <span className="md:hidden text-[11px] text-gray-500 font-sans mr-1">Price</span>{usd(row.inputs.price === '' ? null : row.inputs.price)}
        </div>
        {/* Base fair value + upside */}
        <div className="text-right font-mono">
          <div className="text-white font-semibold">{usd(s.base.fairValue)}</div>
          <div className={`text-[11px] ${tone(s.base.upside)}`}>{sPct(s.base.upside)}</div>
        </div>
        {/* Bear / base / bull */}
        <div className="col-span-2 md:col-span-1 flex justify-between md:justify-center gap-3 font-mono text-xs">
          <span className="text-red-400">{usd(s.bear.fairValue)}</span>
          <span className="text-gray-200">{usd(s.base.fairValue)}</span>
          <span className="text-emerald-400">{usd(s.bull.fairValue)}</span>
        </div>
        {/* Conviction */}
        <div className="flex md:justify-center items-center gap-0.5" aria-label={`Conviction ${row.conviction ?? 'not set'}`}>
          {[1, 2, 3, 4, 5].map((c) => <span key={c} className={`w-2 h-2 rounded-full ${row.conviction >= c ? 'bg-indigo-500' : 'bg-gray-800'}`} />)}
        </div>
        {/* Next earnings */}
        <div className={`text-xs ${f.earningsIn != null ? 'text-amber-400' : 'text-gray-400'}`}>
          <span className="md:hidden text-gray-500 mr-1">Earnings</span>{shortDate(row.next_earnings_date)}
        </div>
        {/* Updated */}
        <div className={`text-xs ${f.staleDays != null ? 'text-orange-400' : 'text-gray-500'}`}>
          <span className="md:hidden mr-1">Updated</span>{updatedAgo}
        </div>
      </Link>
    </div>
  )
}
