import { useEffect, useRef, useState } from 'react'
import { Check, Loader2, TriangleAlert } from 'lucide-react'

export function Card({ title, right, children, className = '' }) {
  return (
    <section className={`bg-gray-900 border border-gray-800 rounded-xl ${className}`}>
      {title && (
        <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
          <h2 className="text-sm font-semibold text-white">{title}</h2>{right}
        </div>
      )}
      <div className={title ? 'px-5 pb-5' : 'p-5'}>{children}</div>
    </section>
  )
}

/** Shows `value` (a number or '') and reports a number or '' back. pct: show ×100, store ÷100. dp: fixed decimals when not typing. */
const show = (v, pct, dp) => (v === '' || v == null ? ''
  : dp != null ? Number(v).toFixed(dp) : String(pct ? Number((v * 100).toPrecision(10)) : v))
export function NumInput({ value, onChange, pct, dp, prefix, suffix, className = '', ...rest }) {
  const [text, setText] = useState(() => show(value, pct, dp))
  const [seen, setSeen] = useState(value)
  // Follow outside changes (load, reset) without clobbering what's being typed ("20." stays "20.").
  if (seen !== value) {
    setSeen(value)
    const cur = text.trim() === '' ? '' : Number(text) / (pct ? 100 : 1)
    if (cur === '' ? value !== '' && value != null : !(Math.abs(cur - value) < 1e-12)) setText(show(value, pct, dp))
  }
  return (
    <div className={`flex items-center bg-gray-800 border border-gray-700 rounded-lg focus-within:border-indigo-500 transition-colors ${className}`}>
      {prefix && <span className="pl-2.5 text-xs text-gray-500">{prefix}</span>}
      <input
        {...rest}
        inputMode="decimal"
        value={text}
        onBlur={() => { if (dp != null) setText(show(value, pct, dp)) }}
        onChange={(e) => {
          const t = e.target.value
          setText(t)
          if (t.trim() === '') onChange('')
          else if (/^\s*-?(\d+\.?\d*|\.\d+)\s*$/.test(t)) onChange(Number(t) / (pct ? 100 : 1))
        }}
        className="w-full min-w-0 bg-transparent px-2.5 py-1.5 text-sm text-white font-mono text-right focus:outline-none"
      />
      {suffix && <span className="pr-2.5 text-xs text-gray-500">{suffix}</span>}
    </div>
  )
}

/**
 * Sideways-scrolling table wrapper: a fade on the right edge while there's more
 * to see. Give the table's first cells `stickyCol` so labels stay put.
 */
export function ScrollX({ children, className = '', startAtEnd = false }) {
  const ref = useRef(null)
  const [more, setMore] = useState(false)
  useEffect(() => {
    const el = ref.current
    const check = () => setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2)
    if (startAtEnd) el.scrollLeft = el.scrollWidth   // newest period on the right: show it first on a phone
    const ro = new ResizeObserver(check)
    ro.observe(el); el.addEventListener('scroll', check, { passive: true })
    return () => { ro.disconnect(); el.removeEventListener('scroll', check) }
  }, [startAtEnd])
  return (
    <div className={`relative ${className}`}>
      <div ref={ref} className="overflow-x-auto">{children}</div>
      <div aria-hidden className={`pointer-events-none absolute inset-y-0 right-0 w-10 vt-fade transition-opacity ${more ? 'opacity-100' : 'opacity-0'}`} />
    </div>
  )
}

export function SaveStatus({ state, error, onRetry }) {
  if (state === 'error') {
    return (
      <button onClick={onRetry} title={error} className="flex items-center gap-1.5 text-xs text-red-400 hover:text-red-300">
        <TriangleAlert className="w-3.5 h-3.5" /> Not saved — retry
      </button>
    )
  }
  if (state === 'saving' || state === 'pending') {
    return <span className="flex items-center gap-1.5 text-xs text-gray-500"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Saving…</span>
  }
  if (state === 'saved') return <span className="flex items-center gap-1.5 text-xs text-gray-500"><Check className="w-3.5 h-3.5 text-emerald-500" /> Saved</span>
  return null
}
