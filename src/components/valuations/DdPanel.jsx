import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { DatePicker } from '../ui/DatePicker.jsx'
import TipTapEditor from '../journal/TipTapEditor.jsx'
import { DD_SECTIONS } from '../../../server/lib/valuationEngine.js'
import { usToday } from '../../../server/lib/dragonEngine.js'
import { daysUntil } from '../../lib/watchlist.js'
import { Card } from './parts.jsx'

const HINT = {
  thesis: 'Why this stock, why now — the one-paragraph case.',
  drivers: 'What has to go right: the few numbers that move the model.',
  risks: 'What could go wrong, and how you would see it coming.',
  kill: 'What would make you sell or pass. Be specific enough to act on.',
  notes: 'Anything else — calls, filings, links.',
}
const fieldCls = 'bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1.5 text-sm text-white placeholder-gray-600 focus:outline-none focus:border-indigo-500'

/** Dated catalysts: upcoming within 30 days in amber, past ones dimmed. */
function Catalysts({ list, onChange }) {
  const [today] = useState(() => usToday())
  const set = (i, patch) => onChange(list.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  return (
    <div className="space-y-2">
      {list.length === 0 && <p className="text-xs text-gray-600">No catalysts yet — earnings dates, product launches, rulings, lock-up expiries…</p>}
      {list.map((c, i) => {
        const d = daysUntil(c.date || null, today)
        const tone = d == null ? '' : d < 0 ? 'opacity-50' : d <= 30 ? 'ring-1 ring-amber-500/40' : ''
        return (
          <div key={i} className={`flex gap-2 items-center rounded-lg ${tone}`}>
            <DatePicker compact clearable ariaLabel={`Catalyst ${i + 1} date`} value={c.date} onChange={(v) => set(i, { date: v })} placeholder="Date" className="w-44 shrink-0" />
            <input aria-label={`Catalyst ${i + 1}`} value={c.text} maxLength={300} placeholder="What happens" onChange={(e) => set(i, { text: e.target.value })} className={`${fieldCls} flex-1 min-w-0`} />
            {d != null && d >= 0 && d <= 30 && <span className="text-[11px] text-amber-400 whitespace-nowrap">{d === 0 ? 'today' : `in ${d}d`}</span>}
            <button aria-label={`Remove catalyst ${i + 1}`} onClick={() => onChange(list.filter((_, j) => j !== i))} className="p-1.5 text-gray-600 hover:text-red-400"><X className="w-4 h-4" /></button>
          </div>
        )
      })}
      <button onClick={() => onChange([...list, { date: '', text: '' }])} className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-white mt-1">
        <Plus className="w-3.5 h-3.5" /> Add catalyst
      </button>
    </div>
  )
}

export default function DdPanel({ dd, onChange }) {
  const sections = DD_SECTIONS.slice(0, 4)   // thesis, drivers, risks, kill — catalysts go next, notes last
  const notes = DD_SECTIONS[4]
  const section = ([k, label]) => (
    <Card key={k} title={label}>
      <TipTapEditor content={dd[k] ?? ''} onChange={(html) => onChange({ ...dd, [k]: html })} placeholder={HINT[k]} minHeight={k === 'thesis' ? 180 : 120} />
    </Card>
  )
  return (
    <div className="space-y-6">
      {sections.map(section)}
      <Card title="Catalysts">
        <Catalysts list={dd.catalysts ?? []} onChange={(catalysts) => onChange({ ...dd, catalysts })} />
      </Card>
      {section(notes)}
    </div>
  )
}
