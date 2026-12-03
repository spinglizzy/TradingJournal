/**
 * Valuations watchlist — pure helpers (no React, no I/O) so watchlist-tests can run them.
 * Dates follow New York like the rest of the app (usToday).
 */
export const EARNINGS_SOON_DAYS = 14
export const STALE_DAYS = 90

const dayNum = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 86_400_000

/** Whole days from `today` (YYYY-MM-DD) to `date` (YYYY-MM-DD); negative = past. */
export const daysUntil = (date, today) => (date ? Math.round(dayNum(date) - dayNum(today)) : null)

/** The three highlights. `now` is a ms timestamp, `today` the NY date. */
export function flags(row, today, now) {
  const d = daysUntil(row.next_earnings_date, today)
  const since = row.updated_at ? Math.floor((now - new Date(row.updated_at).getTime()) / 86_400_000) : null
  return {
    earningsIn: d != null && d >= 0 && d <= EARNINGS_SOON_DAYS ? d : null,
    staleDays: since != null && since >= STALE_DAYS ? since : null,
    newFiling: !!row.has_new_filing,
  }
}

const nullsLast = (a, b, cmp) => (a == null ? (b == null ? 0 : 1) : b == null ? -1 : cmp(a, b))

/**
 * sort: 'manual' | 'upside' | 'conviction' | 'earnings'. `upside` reads row.out.scenarios.base.upside.
 * Earnings: soonest upcoming first; past dates and blanks go last. Ties keep manual order.
 */
export function sortRows(rows, sort, today) {
  const by = {
    upside: (r) => r.out?.scenarios?.base?.upside ?? null,
    conviction: (r) => r.conviction ?? null,
    earnings: (r) => { const d = daysUntil(r.next_earnings_date, today); return d != null && d >= 0 ? d : null },
  }[sort]
  if (!by) return [...rows].sort((a, b) => a.sort_order - b.sort_order)
  const dir = sort === 'earnings' ? 1 : -1
  return [...rows].sort((a, b) => nullsLast(by(a), by(b), (x, y) => (x - y) * dir) || a.sort_order - b.sort_order)
}

/**
 * Drag inside a filtered view: move `fromId` to `toId`'s place among the visible
 * rows, and keep every hidden row exactly where it was. Returns the full id order.
 */
export function reorderSubset(allIds, visibleIds, fromId, toId) {
  const vis = [...visibleIds]
  const from = vis.indexOf(fromId), to = vis.indexOf(toId)
  if (from < 0 || to < 0 || from === to) return [...allIds]
  vis.splice(to, 0, vis.splice(from, 1)[0])
  const shown = new Set(visibleIds)
  let k = 0
  return allIds.map((id) => (shown.has(id) ? vis[k++] : id))
}
