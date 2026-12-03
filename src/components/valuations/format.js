// Formatting + constants for the Valuations tab (kept out of the .jsx files for fast refresh).
export const SCEN_LABEL = { bear: 'Bear', base: 'Base', bull: 'Bull' }
export const SCEN_TEXT  = { bear: 'text-red-400', base: 'text-gray-200', bull: 'text-emerald-400' }

const ok = (v) => v != null && v !== '' && Number.isFinite(Number(v))
export const usd  = (v, dp = 2) => (ok(v) ? `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}` : '—')
export const mil  = (v) => (ok(v) ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—')
export const pct1 = (v) => (ok(v) ? `${(v * 100).toFixed(1)}%` : '—')
export const sPct = (v) => (ok(v) ? `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%` : '—')
export const tone = (v) => (!ok(v) ? 'text-gray-500' : v > 0 ? 'text-emerald-400' : v < 0 ? 'text-red-400' : 'text-gray-300')

export function ago(ts) {
  if (!ts) return null
  const days = Math.floor((Date.now() - new Date(ts).getTime()) / 86_400_000)
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
}
/** Older than a week — the price is probably stale. */
export const isStale = (ts) => !!ts && Date.now() - new Date(ts).getTime() > 7 * 86_400_000

/** First column of a sideways-scrolling table: stays put. Background hides what slides under it. */
export const stickyCol = 'sticky left-0 z-10 vt-solid'

export const STATUSES = [['researching', 'Researching'], ['watching', 'Watching'], ['owned', 'Owned'], ['passed', 'Passed']]
export const STATUS_STYLE = {
  researching: 'bg-indigo-500/15 text-indigo-300',
  watching: 'bg-amber-500/15 text-amber-300',
  owned: 'bg-emerald-500/15 text-emerald-300',
  passed: 'bg-gray-800 text-gray-500',
}
