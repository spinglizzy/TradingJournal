import { Plus, Trash2, AlertTriangle, Clock } from 'lucide-react'
import { Field, inputCls } from './formBits.jsx'
import { computeSpread, expiryPreview, EXIT_REASONS, EXPIRY_CLOSE } from '../../../server/lib/spreadEngine.js'
import { spreadPayload } from '../../lib/spreadForm.js'

const STRUCTURES = [
  ['credit:put', 'Put credit'], ['credit:call', 'Call credit'],
  ['debit:put', 'Put debit'], ['debit:call', 'Call debit'],
]
const MODES = [['net', 'Net price'], ['legs', 'Leg prices'], ['direct', 'Direct result']]
const SETUPS = ['Index daily', 'Swing setup']
const money = (v) => (v == null ? '—' : `${v < 0 ? '−' : v > 0 ? '+' : ''}$${Math.abs(v).toFixed(2)}`)
const plain = (v) => (v == null ? '—' : `$${v.toFixed(2)}`)
const fmtHold = (m) => (m == null ? '—' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${(m / 1440).toFixed(1)}d`)

export default function SpreadFields({ value: s, onChange, ticker, date, zeroConfirm, onZeroConfirm }) {
  const set = (patch) => onChange({ ...s, ...patch })
  const setExit = (i, patch) => set({ spread_exits: s.spread_exits.map((x, j) => (j === i ? { ...x, ...patch } : x)) })
  const credit = s.spread_side === 'credit'
  const direct = s.pnl_mode === 'direct'
  const input = spreadPayload(s, { ticker, date })
  const r = computeSpread(input)
  const cashSettled = input.cash_settled
  const closedSoFar = s.spread_exits.reduce((a, x) => a + (Number(x.contracts) || 0), 0)
  const remaining = (Number(s.contracts) || 0) - closedSoFar
  const worthless = !direct && expiryPreview(input, 'expired_worthless')
  const itm = !direct && s.settlement_price !== '' && expiryPreview(input, 'expired_itm')

  function applyExpiry(kind) {
    set({
      exit_reason: kind,
      spread_exits: [...s.spread_exits, { contracts: remaining, kind, date: s.expiry || date, time: EXPIRY_CLOSE, price: '' }],
    })
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <Field label="Structure">
          <select value={`${s.spread_side}:${s.option_type}`} className={inputCls}
            onChange={(e) => { const [spread_side, option_type] = e.target.value.split(':'); set({ spread_side, option_type }) }}>
            {STRUCTURES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <Field label="Expiry">
          <input type="date" value={s.expiry} onChange={(e) => set({ expiry: e.target.value })} className={inputCls} />
        </Field>
        <Field label="Cash-settled">
          <select value={cashSettled ? 'yes' : 'no'} onChange={(e) => set({ cash_settled: e.target.value === 'yes' })} className={inputCls}>
            <option value="yes">Yes</option><option value="no">No</option>
          </select>
        </Field>
        <Field label="Short strike">
          <input type="number" step="any" inputMode="decimal" value={s.strike} onChange={(e) => set({ strike: e.target.value })} className={inputCls} />
        </Field>
        <Field label="Long strike">
          <input type="number" step="any" inputMode="decimal" value={s.long_strike} onChange={(e) => set({ long_strike: e.target.value })} className={inputCls} />
        </Field>
        <Field label="Contracts">
          <input type="number" step="1" min="1" inputMode="numeric" value={s.contracts} onChange={(e) => set({ contracts: e.target.value })} className={inputCls} />
        </Field>
        <Field label="Entry time (NY)">
          <input type="time" value={s.entry_time} onChange={(e) => set({ entry_time: e.target.value })} className={inputCls} />
        </Field>
        <Field label="Fees" optional>
          <input type="number" step="0.01" inputMode="decimal" value={s.fees} onChange={(e) => set({ fees: e.target.value })} className={inputCls} />
        </Field>
        <Field label="Setup">
          <select value={s.setup} onChange={(e) => set({ setup: e.target.value })} className={inputCls}>
            <option value="">—</option>
            {SETUPS.map((v) => <option key={v} value={v}>{v}</option>)}
            {s.setup && !SETUPS.includes(s.setup) && <option value={s.setup}>{s.setup}</option>}
          </select>
        </Field>
      </div>

      <div className="grid grid-cols-[1fr_2fr] gap-3">
        <Field label="Level traded off" optional>
          <input type="number" step="any" inputMode="decimal" placeholder="Price" value={s.level_price} onChange={(e) => set({ level_price: e.target.value })} className={inputCls} />
        </Field>
        <Field label="Level note" optional>
          <input type="text" placeholder="e.g. PDL, 4hr FVG" value={s.level_note} onChange={(e) => set({ level_note: e.target.value })} className={inputCls} />
        </Field>
      </div>

      {/* P&L entry mode */}
      <div className="flex items-center bg-gray-800 rounded-lg p-0.5 gap-0.5 w-fit">
        {MODES.map(([v, l]) => (
          <button key={v} type="button" onClick={() => set({ pnl_mode: v })}
            className={`px-3 py-1 rounded-md text-xs font-medium transition-all ${s.pnl_mode === v ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-gray-200'}`}>
            {l}
          </button>
        ))}
      </div>

      {/* Entry */}
      {s.pnl_mode === 'legs' ? (
        <div className="grid grid-cols-3 gap-3">
          <Field label="Short leg fill"><input type="number" step="0.01" inputMode="decimal" value={s.entry_legs.short} onChange={(e) => set({ entry_legs: { ...s.entry_legs, short: e.target.value } })} className={inputCls} /></Field>
          <Field label="Long leg fill"><input type="number" step="0.01" inputMode="decimal" value={s.entry_legs.long} onChange={(e) => set({ entry_legs: { ...s.entry_legs, long: e.target.value } })} className={inputCls} /></Field>
          <Field label={credit ? 'Net credit' : 'Net debit'}><div className={`${inputCls} text-gray-400`}>{r.entry_price != null ? r.entry_price.toFixed(2) : '—'}</div></Field>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <Field label={credit ? 'Credit received (per spread)' : 'Debit paid (per spread)'}>
            <input type="number" step="0.01" inputMode="decimal" placeholder="1.20" value={s.entry_price} onChange={(e) => set({ entry_price: e.target.value })} className={inputCls} />
          </Field>
          {direct && (
            <Field label="Realised P&L ($, before fees)">
              <input type="number" step="0.01" inputMode="decimal" placeholder="e.g. 220 or -850" value={s.direct_pnl} onChange={(e) => set({ direct_pnl: e.target.value })} className={inputCls} />
            </Field>
          )}
        </div>
      )}

      {/* Closes */}
      <div className="space-y-2">
        <div className="text-xs text-gray-400 font-medium">{direct ? 'Exit' : `Closes${s.spread_exits.length > 1 ? ' (partial)' : ''}`}</div>
        {s.spread_exits.map((x, i) => (
          <div key={i} className="grid grid-cols-2 sm:grid-cols-[70px_1fr_1fr_1fr_100px_32px] gap-2 items-end">
            {!direct && (
              <Field label="Qty"><input type="number" step="1" min="1" inputMode="numeric" value={x.contracts} onChange={(e) => setExit(i, { contracts: e.target.value })} className={inputCls} /></Field>
            )}
            {x.kind ? (
              <div className="sm:col-span-2 text-xs text-gray-300 py-2">{EXIT_REASONS[x.kind]}{x.kind === 'expired_itm' ? ` @ ${s.settlement_price || '?'}` : ''}</div>
            ) : direct ? null : s.pnl_mode === 'legs' ? (
              <>
                <Field label="Short leg"><input type="number" step="0.01" inputMode="decimal" value={x.short ?? ''} onChange={(e) => setExit(i, { short: e.target.value })} className={inputCls} /></Field>
                <Field label="Long leg"><input type="number" step="0.01" inputMode="decimal" value={x.long ?? ''} onChange={(e) => setExit(i, { long: e.target.value })} className={inputCls} /></Field>
              </>
            ) : (
              <div className="sm:col-span-2">
                <Field label={credit ? 'Debit to close' : 'Credit to close'}>
                  <input type="number" step="0.01" inputMode="decimal" value={x.price ?? ''} onChange={(e) => setExit(i, { price: e.target.value })} className={inputCls} />
                </Field>
              </div>
            )}
            <Field label="Date"><input type="date" value={x.date ?? ''} onChange={(e) => setExit(i, { date: e.target.value })} className={inputCls} /></Field>
            <Field label="Time (NY)"><input type="time" value={x.time ?? ''} onChange={(e) => setExit(i, { time: e.target.value })} className={inputCls} /></Field>
            <button type="button" aria-label="Remove close" onClick={() => set({ spread_exits: s.spread_exits.filter((_, j) => j !== i) })}
              className="h-9 flex items-center justify-center text-gray-500 hover:text-red-400"><Trash2 className="w-4 h-4" /></button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          {(direct ? s.spread_exits.length === 0 : remaining > 0) && (
            <button type="button" onClick={() => set({ spread_exits: [...s.spread_exits, { contracts: direct ? s.contracts : remaining, price: '', date, time: '' }] })}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-gray-800 border border-gray-700 text-xs text-gray-300 hover:bg-gray-700">
              <Plus className="w-3.5 h-3.5" /> {direct ? 'Add exit date/time' : s.spread_exits.length ? `Close remaining ${remaining}` : 'Add close'}
            </button>
          )}
          {!direct && remaining > 0 && worthless && (
            <button type="button" onClick={() => applyExpiry('expired_worthless')}
              className="px-3 py-1.5 rounded-lg bg-gray-800 border border-gray-700 text-xs text-gray-300 hover:bg-gray-700">
              Expired worthless · {money(worthless.pnl)} {credit ? '(max profit)' : '(max loss)'}
            </button>
          )}
        </div>
        {!direct && remaining > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-40">
              <Field label={cashSettled ? 'Settlement price' : 'Underlying at expiry'}>
                <input type="number" step="any" inputMode="decimal" value={s.settlement_price} onChange={(e) => set({ settlement_price: e.target.value })} className={inputCls} />
              </Field>
            </div>
            <button type="button" disabled={!itm} onClick={() => applyExpiry('expired_itm')}
              className="px-3 py-1.5 h-9 rounded-lg bg-gray-800 border border-gray-700 text-xs text-gray-300 hover:bg-gray-700 disabled:opacity-40">
              Expired ITM{itm ? ` · ${money(itm.pnl)}` : ''}
            </button>
          </div>
        )}
      </div>

      <Field label="Exit reason" optional>
        <select value={s.exit_reason} onChange={(e) => set({ exit_reason: e.target.value })} className={inputCls}>
          <option value="">—</option>
          {Object.entries(EXIT_REASONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>

      {r.zero_exit && !zeroConfirm && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-2">
          <div>A close at 0 is treated as expired worthless. Is that what happened?</div>
          <div className="flex gap-2">
            <button type="button" onClick={() => { onZeroConfirm(); set({ exit_reason: 'expired_worthless' }) }} className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30">Yes, expired worthless</button>
            <button type="button" onClick={onZeroConfirm} className="px-2.5 py-1 rounded bg-gray-800 hover:bg-gray-700 text-gray-300">No, keep {s.exit_reason ? EXIT_REASONS[s.exit_reason] : 'no reason'}</button>
          </div>
        </div>
      )}

      {/* Live figures */}
      <div className="rounded-xl border border-gray-800 bg-gray-950/40 p-4">
        {r.errors.length ? (
          <ul className="text-xs text-gray-500 space-y-0.5">{r.errors.map((e) => <li key={e}>{e}</li>)}</ul>
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2 text-xs">
              {[
                ['Width', r.width], ['Max profit', plain(r.max_profit)], ['Max loss', plain(r.max_loss)],
                ['Breakeven', r.breakeven.toFixed(2)], ['Return on risk', `${(r.return_on_risk * 100).toFixed(1)}%`],
                ['P&L', r.pnl != null ? money(r.pnl) : r.realised_so_far ? `${money(r.realised_so_far)} so far` : 'open'],
                ['% of max loss', r.pnl_percent != null ? `${r.pnl_percent.toFixed(1)}%` : '—'],
                ['R', r.r_multiple != null ? `${r.r_multiple.toFixed(2)}R` : '—'], ['Hold', fmtHold(r.hold_minutes)],
              ].map(([l, v]) => (
                <div key={l}><div className="text-gray-500">{l}</div><div className="font-mono text-gray-200">{v}</div></div>
              ))}
            </div>
            {[...r.warnings].map((w) => (
              <div key={w} className="mt-3 flex items-center gap-1.5 text-xs text-amber-300"><AlertTriangle className="w-3.5 h-3.5" />{w}</div>
            ))}
            {r.flags.map((f) => (
              <div key={f} className="mt-2 flex items-center gap-1.5 text-xs text-amber-300"><Clock className="w-3.5 h-3.5" />{f}</div>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
