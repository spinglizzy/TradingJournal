import { useAccount } from '../../contexts/AccountContext.jsx'

const OPTIONS = [['live', 'Live'], ['paper', 'Paper'], ['all', 'All']]

/** Live / Paper / All. Global (AccountContext), so every page shows the same view. */
export default function ScopeToggle() {
  const { scope, setScope } = useAccount()
  return (
    <div role="group" aria-label="Live or paper trades" className="flex items-center bg-gray-800 border border-gray-700 rounded-xl p-0.5">
      {OPTIONS.map(([v, label]) => (
        <button
          key={v} type="button" aria-pressed={scope === v} onClick={() => setScope(v)}
          className={`px-3 py-1 rounded-lg text-sm transition-all ${
            scope === v
              ? v === 'paper' ? 'bg-amber-500/20 text-amber-300' : 'bg-indigo-600/20 text-indigo-300'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >{label}</button>
      ))}
    </div>
  )
}

/** The PAPER badge shown wherever a paper trade appears. */
export function PaperBadge({ className = '' }) {
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wide bg-amber-500/15 text-amber-300 border border-amber-500/30 ${className}`}>
      PAPER
    </span>
  )
}
