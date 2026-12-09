# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Commands

```bash
npm run dev           # Run both Express server (port 3001) + Vite client (port 5173) concurrently
npm run dev:server    # Backend only
npm run dev:client    # Frontend only
npm run build         # Production Vite build
npm run seed          # Load sample trade data into the database
npm test               # All four unit suites below (no DB)
npm run test:dragon    # Dragon cost-basis engine unit tests (no DB)
npm run test:wheel     # Wheel basis engine + strike calculator unit tests (no DB)
npm run test:lifecycle # Drives the real wheel router against an in-memory pg shim (no DB)
npm run test:gate      # Pre-Entry Gate verdict engine unit tests (no DB)
npm run test:spread    # Spread engine: credit/debit, 3 P&L modes, expiry, partial closes, rolls (no DB)
npm run test:valuation # Valuations model engine vs the SOFI spreadsheet numbers (no DB)
npm run test:stats     # Win/loss + win-rate definitions, and the anti-drift grep over server/routes (no DB)
```

The Vite dev server proxies `/api/*` and `/uploads/*` to `http://localhost:3001`.

## Architecture Overview

**Full-stack app:** React (Vite, port 5173) + Express (port 3001) + Supabase PostgreSQL.

### Auth Flow
1. Users sign up/in via Supabase Auth (browser-side `src/lib/supabase.js`)
2. Supabase stores the JWT session in `localStorage` — this is how sessions persist across page loads
3. Every API call in `src/api/client.js` fetches the current token via `supabase.auth.getSession()` and sends it as `Authorization: Bearer <token>`
4. The Express middleware `server/middleware/auth.js` validates the token using the Supabase **service role key** and attaches `req.userId` to every request
5. All DB queries filter by `req.userId` — there is no cross-user data access

### Wheel tracker (`/wheel`)
- Wheel option legs live in the **same `trades` table** as every other trade, tagged `strategy_tag = 'wheel'`. There is no separate leg table — the tag is the only boundary, so futures/ICT trades never appear in the Wheel tab.
- `wheel_cycles` holds one row per run on a ticker (first CSP while flat → flat again). `share_lots` records assignments.
- `server/lib/wheelEngine.js` is the pure basis engine: `B = avg_assigned_strike − net_premium / shares`. `src/lib/strikeCalc.js` is the pure strike-comparison math and **consumes** `B` — it never recomputes basis.
- Cycle fields (`shares`, `avg_assigned_strike`, `net_premium`) are **cached derived values**, recomputed by `recomputeCycle()` on every mutation from lots + legs + the `shares_exited` / `premium_attributed` accumulators.
- `premium` is the TOTAL dollars for a leg (credit positive); `close_cost` is the buy-to-close debit. A leg's realised premium is `premium − close_cost − fees`.
- Wheel legs are rejected by the generic `PUT`/`DELETE /api/trades/:id` handlers (409) — editing them there would recompute `pnl` with `calcPnl` and leave the basis wrong.
- **The two endings are not symmetric, and `isCycleFlat` is where that lives.** A put expiring (or being bought back) while flat ENDS the run and books it — "log the win and move on". A call expiring while shares are held does NOT: the basis just drops, and the trade isn't over until the shares go. `wheel-lifecycle-tests.mjs` drives both paths through the real router.
- **The wheel RUN is the trade, and it books once — when the cycle goes flat.** No leg ever carries `pnl`; a closed cycle gets ONE summary row in `trades` (told apart by `leg_status IS NULL`) holding every leg's premium net of commissions **plus** the share gain/loss, dated `closed_at`. `syncCycleSummary` writes, refreshes and deletes that row; `recomputeCycle` drives it on every event. That single figure is what the dashboard, the equity curve and the win rate see.
- **A separate ticker is a separate play; multiple legs on one ticker are one trade.** That is Sam's rule and it is what `wheel_cycles` is keyed on, so the CYCLE is the unit of counting as well as of P&L. Counting queries use `COUNTS_AS_TRADE` (which excludes every leg, open or closed) and add the still-running plays back with `activeCycleCount()` — both in `server/lib/tradeStats.js`. Counting open *rows* instead is wrong in both directions: it would count a run once per live contract, and count zero for a run holding assigned shares between covered calls, which has no open row at all.
- `BOOKED` (drops closed rows with no P&L) is still the right predicate for P&L **sums**; `COUNTS_AS_TRADE` is the one for **counts**.
- `already_logged` (`trades.premium_already_logged`, `wheel_migration_03.sql`) marks a put reconstructed from before the Wheel tab existed whose premium already sits on its own Trade Log row. `cycleJournalPnl` subtracts those legs so the credit is not booked twice; the basis engine still sees the premium.
- **Manual buys ("Add shares", `wheel_migration_04.sql`)** are `share_lots` rows with `source = 'buy'`, `trade_id` NULL and their own `fees`. `avg_assigned_strike` is therefore the gross average COST `Σ(qty × price + fees) / shares`; premium stays on the cycle, so `B` is unchanged in form. Buys are edited/deleted via `/wheel/lots/:id`, refused once `shares_exited > 0` (the average is a running blend from then on) or if open calls would be left uncovered. `cc_capacity` / `uncovered_shares` come from `callCapacity()`.
- Premium/cost fields in the wheel **entry** forms are labelled `$ / contract` and take the broker's quote (0.30 → $30 per contract). `StrikeCalculator` deliberately keeps `$ / share` — the same number, but every figure it computes (weekly-equivalent floor, value at expiry, the chart) is per-share.

### Dragon (`/dragon`) — long-term dividend portfolio
- `dragon_holdings` + `dragon_transactions` (`dragon_migration.sql`). The ledger is the only truth: **no running totals are stored**. `server/lib/dragonEngine.js` `replay()` derives shares, average adjusted basis, realised P/L, dividends, net CC premium, open calls and the basis timeline; client and server both import it (same split as `gateVerdict.js`).
- Basis = BUY + DRIP − DIVIDEND − net CC premium − cost removed by SELLs, ÷ shares. A SELL removes shares at the current average basis. Basis may go ≤ 0 (paid off).
- `amount` is the cash figure, positive except CC_ROLL (signed net). The server derives it from shares × price / quote × 100 × contracts. `ref_id` names the call a CC_CLOSE / CC_ROLL / CC_EXPIRE / called-away SELL ends.
- Every write replays the holding's whole ledger with the change applied before committing, so edits and deletes can't leave an oversell, uncovered calls or a dangling close. `dragon-tests.mjs` holds the spec's worked example.
- **Fees (`dragon_migration_02.sql`):** `amount` is GROSS and `fees` sits beside it; the engine applies fees against you (added to BUY / CC_CLOSE, taken off SELL / CC_OPEN / CC_ROLL). Never fold a fee into `amount`. `tax_withheld` on a DIVIDEND is reporting-only — the basis uses the net `amount`.
- **Schwab import** (`server/lib/schwabImport.js`, `POST /api/dragon/import`): Schwab's Amount is NET of Fees & Comm, so gross is worked back from it (buy gross = |Amount| − fees) and the fee lands once. Dividend + NRA Tax Adj lines on one date+symbol become ONE dividend. Option closes link to their open call by strike+expiry+contracts or go to review — never guessed. `import_hash` (unique per user) makes re-importing full history a no-op. It is v2 — built from the PARSED numbers (qty to 6 dp, amount to 2 dp), posting date, action and normalised symbol, so a re-saved/reformatted export still matches. The old raw-text hash is `hashV1`; the import treats either as a duplicate, and `scripts/dragon-rehash.mjs` moved rows to v2 keeping the old value in `import_hash_v1` (`--revert` undoes it; Sam's 32 rows were moved 2026-11-07). An "as of" row is dated by its effective date (tax year), the posting date stays in the hash; dividend+tax grouping uses the posting date. M/D/YYYY dates are read; any other unreadable date refuses the whole file. Symbols are upper-cased, `BRK/B` → `BRK.B`. Preview and commit run the same `runImport` inside a transaction; preview rolls back. `CASH_IN`/`CASH_OUT` rows have no holding and never touch basis.
- `schwab-import-tests.mjs` reads Sam's real export from `test-fixtures/` (gitignored — personal account data) and skips that section if it's missing.
- **Schwab basis is FIFO tax lots** (`replay().lots`): BUY/DRIP add a lot, SELL consumes oldest first (partial lots pro rata), ROC lowers every lot by shares, never below $0 — the excess is a capital gain (`rocGain`, its own tax-report line). The adjusted basis stays average-cost (and may go negative) — never switch it.
- **ROC** (cash received) lowers both bases and is not dividend income. **RECLASS** (`ref_id` → an earlier DIVIDEND) moves no cash: adjusted basis unchanged, lots come down, and income moves dividend → ROC in the *original dividend's* tax year. Capped at that dividend's net amount. Only lots held on the dividend date come down, by amount ÷ shares-then per share; the part for shares sold since is `rocGain`.
- **Same-day order is fixed by type** (`sortLedger`): BUY/DRIP, DIVIDEND, ROC, RECLASS, call closes, rolls, opens, SELL (a close of a call opened that day goes after it), then amount, shares, id — so deleting and re-adding a row never changes totals. Owner's decision 2026-11-07.
- **A dividend with 0 shares** (ex-date before a full exit) is accepted: income in the tax report, no basis change. A called-away SELL must be exactly contracts × 100 shares.
- The import **adopts** a hand-entered row (no `import_hash`, same holding/date/type/shares) instead of inserting a duplicate — that's what makes Monthly DCA + monthly CSV import safe together. One hand-entered order Schwab filled in parts: the first fill takes over the hand row, the rest are added. A dividend imported before its NRA tax line posted is updated when a later export shows the tax. The preview lists every row the import will overwrite (was → now), and rows the user deleted before (`dragon_deleted_imports`, `dragon_migration_05.sql`) come back marked "deleted before".
- Auto prices: `server/lib/quotes.js` + `POST /dragon/prices/refresh`. `FINNHUB_API_KEY` is read only server-side. Anything priced in the last 15 min (auto or manual) is skipped, and so is anything TRIED in the last 15 min (`price_checked_at`, `dragon_migration_06.sql`) so a failing ticker costs one call per window; fully sold holdings aren't fetched. A failure writes only `price_error` (never the old price back); 429 / 401 stop the run, a 403 (premium-only symbol on the free tier) fails just that ticker. 4 s per request, 8 s per refresh — the rest wait for the next one. Every write is guarded by `price_updated_at IS NOT DISTINCT FROM` the value read (`::text`, microsecond-exact), so a price typed mid-refresh wins. One refresh per user per instance at a time.
- **Dates follow New York** (`usToday()` in `dragonEngine.js`, re-exported as `todayStr`): form defaults, days-to-expiry, "this year". Ledger dates are Schwab's US trade dates — never use UTC or the browser's local date for them.
- AUD: `server/lib/fx.js`; RBA F11.1 cached in `dragon_fx_rates` (shared, RBA-only, server-written). A typed rate goes in `dragon_fx_overrides` (per user, `dragon_migration_04.sql`) and GET `/fx` lays it over the RBA rows — one user's rate never changes another's tax report. Weekend/holiday → prior business day; after the last RBA day or a >7-day gap → missing (manual entry, flagged).
- Backup: `server/lib/dragonBackup.js`. Restore refuses a non-empty ledger (409) unless `wipe: true`; ids are remapped and the result replayed before commit. Every restored row goes through `normalize()` (`server/lib/dragonValidate.js`, shared with the transaction routes) first.
- Security (`dragon_migration_04.sql`): `anon`/`authenticated` have NO grants on `dragon_*` — the browser only uses the Express API. `holding_id` and `ref_id` are composite FKs with `user_id`, so a row can never link into another user's ledger.
- Tests: `quotes-tests`, `fx-tests`, `positions-tests` (real-file part needs a `*Positions*.csv` in `test-fixtures/`), `backup-tests` — all in `npm run test:dragon`.

### Valuations (`/valuations`) — per-stock DD model
- `server/lib/valuationEngine.js` is the pure model, imported by the client (live recalc) and the server (snapshot outputs are the server re-run only; any client outputs are ignored). Same split as `gateVerdict.js`. Bump `ENGINE_VERSION` on any formula change; snapshots store it.
- Units: $ millions and millions of shares. Projection runs guide FY+1 … +years; `years` is clamped 3–10 and drives the table, the bear/base/bull closed-form values and the sensitivity grid alike. Margin glides linearly year 1 → year n; shares compound from the guide count. Blank or bad inputs give null, never NaN.
- Autosave: inputs/meta edits merge into one pending patch, sent ~800 ms after the last keystroke, one request at a time, flushed on leaving the page. `cleanInputs()` (in the engine) whitelists the inputs shape on every PUT. `price_updated_at` moves only when `inputs.price` changes.
- Watchlist (`/valuations`): pure helpers in `src/lib/watchlist.js` (`flags`, `sortRows`, `reorderSubset`; `watchlist-tests.mjs`). Highlights: earnings 0–14 days ahead (NY date), `updated_at` 90+ days old, `has_new_filing`. Drag only in "My order"; dragging inside a status filter moves only the visible rows and hidden rows keep their slots. `PUT /valuations/order` writes `sort_order` and deliberately leaves `updated_at` alone (reordering isn't updating the model). The highlight is an absolute bar, not a border colour — liquid-dark forces `.border-gray-800` with `!important`.
- Add stock: `server/lib/sec.js` `lookupTicker` (company_tickers.json, cached per instance for a day; `BRK.B` → SEC's `BRK-B`) fills `cik` + `name`. A ticker SEC doesn't list, or an SEC outage, still adds the stock with a notice. Every SEC request goes through `secFetch` (needs `SEC_USER_AGENT`, ≥120 ms apart per instance).
- Detail page tabs: Model · Due diligence · Financials · History. DD (`dd` JSONB) = TipTap HTML for thesis/drivers/risks/kill/notes + `catalysts: [{date, text}]`, whitelisted by `cleanDd()` (engine file) on every PUT and autosaved like inputs. Snapshot views render stored HTML through a read-only TipTap editor (`RichView`), never innerHTML.
- Snapshots: "Save snapshot" first `flush()`es the autosave (resolves true only when nothing is left unsaved), then `POST /:id/snapshots {type, note}`. The server builds the snapshot from the SAVED row — inputs + dd as stored, outputs = its own `model()` run plus `meta` (ticker, status, conviction…), stamped with `ENGINE_VERSION`. Rows are insert-only (UPDATE trigger); delete is allowed. Compare/view helpers in `src/lib/snapshots.js` (`snapshot-tests.mjs`) compare RAW values (float noise isn't a change) and DD by plain text.
- The detail page ignores load responses that land after its effect is gone (StrictMode's double run): a late GET used to overwrite an edit made right after the page opened.
- **SEC financials** (Financials tab): `server/lib/secFacts.js` is pure and shared (`sec-tests.mjs`). `parseFacts` reads companyfacts: per metric the tag whose newest period is most recent wins, ties by list order (banks file a RevenueFromContract… sub-line beside the real `RevenuesNetOfInterestExpense`, so "first tag present" is wrong). Only ~quarter and ~year durations from 10-K/10-Q; YTD facts dropped. Fiscal labels come from the PERIOD (SEC's `fy` on a fact is the filing's year), with an offset taken from the newest year's own 10-K and a 2-week shift for 52/53-week years. Every filing that repeats a period is stored; the latest-filed is current, older ones `superseded` ("restated" when the value moved). Q4 = FY − Q1..Q3 for revenue + net income only (`derived`); EPS/shares Q4 blank unless reported. Flags: NI ÷ diluted shares vs EPS > 2%, YoY > 100%.
- `sec_financials` is a shared cache per CIK, replaced whole on each fetch. The server NEVER writes model inputs from SEC: the client runs `fillActuals()` (fills only empty or SEC-sourced fields, never mixes years) and saves through its autosave, so a fetch can't race a keystroke. Model tab shows the SEC figure, gap % and "Use SEC" beside a manual actual.
- New filings: `last_seen_accn` per valuation = newest 10-K/10-Q in EDGAR submissions at fetch time. "Check for new filings" and the daily cron (`GET /api/cron/sec-filings`, vercel.json 22:00 UTC, `Authorization: Bearer $CRON_SECRET`, mounted before `requireAuth`) set `has_new_filing` only where the user has fetched before. The cron checks distinct CIKs oldest-`sec_cik_checks.last_checked_at` first inside an 8 s budget; what doesn't fit goes first next run. Stops on SEC 429.
- `scripts/seed-sofi-valuation.mjs <user_id>` seeds the SOFI model (no-op if present); run for Sam 2026-12-03.
- `valuation-tests.mjs` holds Sam's SOFI spreadsheet: 2027 EPS 0.90, 2031 EPS 2.22, FV 9.95 / 25.20 / 46.99.

### Pre-Entry Gate (a widget in the premarket plan)
- A pre-trade check for NQ/ICT discretionary entries. It renders **only** as a section inside `PremarketPlanEditor` — the plan is what's open on screen through the session. There is no overlay and no keyboard shortcut; both existed and were removed as unnecessary. `GateContext` prefetches the factor config on app load so the gate never waits on I/O.
- `server/lib/gateVerdict.js` is the pure verdict engine and is imported by **both** the client and `server/routes/gate.js`. The client needs it for a same-frame verdict; the server re-derives on every write so a stale or tampered client can't persist a verdict the rules don't produce. Do not fork it into a second copy.
- Verdict rules are strictly ordered and the **first** failing one is reported: kill → missing required confluence → more than 2 contested → net score < 2 → A+ → A. `net_score = confluences − contested`. `gate-tests.mjs` asserts the ordering, not just the outcomes — a kill on an otherwise perfect setup must name the kill.
- **Ticking saves nothing.** A row is written only when "Log — took it" / "Log — passed" is pressed. Auto-save existed first and was removed: it filled the day's log with every stray click. `took_trade` records what he did, which is deliberately independent of the verdict.
- The kill and contested lists are **config-driven** in the `gate_factors` table, not hardcoded in components. `src/lib/gateFactors.js` holds a fallback mirror of the seed used only when `/gate/factors` fails — never a second source of truth.
- **Keys are slugs, labels are free text.** `gate_checks` stores keys, so renaming a label (as `gate_migration_02.sql` does for `key_level`) never orphans a historical check. Resolve keys for display with `labelFor()`.
- **The contested tick-list is his to curate, so every contested row is user-owned** (`gate_factors.user_id` set), never a system default — `DELETE /gate/factors/:id` only touches user rows, so a system contested row could never be pruned with the hover-×. `gate_migration_03.sql` seeds the eight defaults per user. The original seed took each user's top 12 `trades.pd_arrays` values and was mostly PD arrays and timeframes rather than reasons to stand down; it was pruned by hand and replaced.
- **Saving a contested factor does not tick it.** The input's Save button writes to `gate_factors` only — curating the list is a separate job from assessing a setup, and the old type-and-Enter behaviour meant adding six factors before the open dragged the score to −6. There is no auto-save on blur. This is the only write in the gate outside the two log buttons, and it touches config, not the day's log.
- **A rulebreak is derived, never stored:** `verdict = 'NO_TRADE'` plus either `took_trade` (self-reported in the gate) or `linked_trade_id` (an actual trade attached). The review view reports both, and they can legitimately differ. `gateInfoFor()` in `server/routes/trades.js` attaches `is_rulebreak` as a separate query rather than a join, so the trade queries stay unchanged and a database without `gate_migration.sql` degrades to "no gate info" instead of breaking the trade log.
- "Same session" for linking a trade to a check = the same **NY calendar day**. `gate_checks.session_date` is set server-side in `America/New_York` to line up with `trades.date`; trades carry no entry time, so the day is as fine-grained as the data allows.
- The gate is **advisory**. It never blocks a save and never demands override text.
- `gate_checks.zone_label` is dead — a Levels & Zones section fed it and was removed. Retained, not dropped.

### Spreads + paper trades
- **Spreads** are rows in `trades` with `instrument_type = 'spread'` (`spread_migration.sql`, applied + verified 2026-12-09). `strike` = SHORT strike, `long_strike` the long one; `option_type`, `expiry`, `contracts`, `rolled_from_id` are reused from the wheel columns. `direction` is derived (credit = short, debit = long), `position_size` = contracts, `entry_price` = net credit/debit per spread, `exit_price` = blended net close.
- `server/lib/spreadEngine.js` is the pure maths, imported by the form (live figures), the Trade Log/detail page (flags) and `routes/trades.js` (`withSpread()` re-derives EVERYTHING on save — client figures are never stored as sent). Same split as `gateVerdict.js`. Risk = max loss (every loss sized as a full loss), so R = P&L ÷ max loss and `pnl_percent` = % of max loss. `spread-tests.mjs` holds the cases.
- Three P&L modes (`pnl_mode`): net (default), legs (`entry_legs` + per-close leg fills → net = short − long for credit, long − short for debit), direct (`direct_pnl` before fees; entry net still needed for max loss). Partial closes are the `spread_exits` JSONB array, not the `executions` table. An exit with `kind` `expired_worthless` / `expired_itm` is priced by the engine (0 / settlement value capped at width), never by the client. A manual 0 close sets `zero_exit` and the form asks for the exit reason before saving.
- A "Rolled" exit sends the form to `/trades/new?roll_from=<id>`, which prefills the next spread with `rolled_from_id`; `GET /trades/:id/chain` walks the chain both ways and the detail page shows its combined P&L.
- **Spreads carry no times** (Sam removed time entry 2026-12-09; `entry_time`/`exit_time` columns stay but are written NULL). Hold = whole days from `date` to the last close's date. An index underlying (SPX/NDX/XSP/SPY/QQQ) held to a later day gets a "Held overnight" flag — never a block; a same-day 10:30 cut can't be seen without times.
- Every date field uses the house `DatePicker` (`src/components/ui/DatePicker.jsx`), never `<input type="date">`. `clearable` adds a × for optional dates (Valuations catalysts / next earnings).
- **Paper trades:** `trades.is_paper` (default false). `SCOPE(scope, prefix)` in `tradeStats.js` is the ONE filter: anything not exactly `'paper'`/`'all'` is LIVE. Both `dateFilter` copies (stats/analytics) take `req.query.scope`; Goals, Accounts (balance), Journal weekly review, Playbook, Psychology and Gate review are always live (`SCOPE()`). Open wheel runs count in every scope except paper (`cyclesInScope`) — wheel trades are live-only. `stats-tests.mjs` fails the build if a query on `trades` in a stats route lacks `SCOPE(` or the route's `${clause}`.
- The Live/Paper/All view is global state in `AccountContext` (`scope`, localStorage `trade_scope`), shown by `ScopeToggle` on Dashboard, Analytics and Trade Log; `DashboardContext.apiParams` carries it. `PaperBadge` marks paper trades everywhere they're listed. CSV export has `is_paper` + the spread columns. Spread stats: `GET /stats/spreads?side=credit|debit` (side required, never blended), Analytics → Spreads tab.

### Database
- Schema lives in `supabase_migration.sql` — run this in the Supabase SQL editor to set up or reset tables
- `wheel_migration.sql` adds the wheel tracker tables and columns — additive and idempotent, run it in the same editor
- `gate_migration.sql` adds `gate_checks` + `gate_factors`; `gate_migration_02.sql` adds `took_trade` and renames a confluence label; `gate_migration_03.sql` Title Cases the kill labels and reseeds the contested defaults; `gate_migration_04.sql` adds the `objective_taken` kill; `gate_migration_05.sql` adds the `rr_below_1` kill. All additive and idempotent. Apply them through `DATABASE_URL` as one `pool.query(wholeFile)`, **not** the Supabase SQL editor, which reports "Success" while executing only the leading comment block
- `valuations_migration.sql` (applied + verified 2026-12-03): `valuations` (raw model `inputs` JSONB only, never outputs), `valuation_snapshots` (insert-only — an UPDATE trigger refuses every change; composite FK `(valuation_id, user_id)`; `outputs` are the server's engine re-run, with `engine_version`), `sec_financials` (shared SEC cache, raw units, `superseded`/`derived` flags) and `sec_cik_checks` (daily-cron progress per CIK). No `anon`/`authenticated` grants, same as Dragon.
- The backend connects via `pg` pool using `DATABASE_URL` from `.env`
- P&L calculation logic is centralised in `server/db.js` → `calcPnl(direction, entryPrice, exitPrice, positionSize, fees, stopLoss)` — returns `{ pnl, pnlPct, rMultiple }`
- **What counts as a trade, and what counts as a win, is centralised in `server/lib/tradeStats.js`.** Every route that splits trades into wins and losses imports `BOOKED`, `IS_WIN`/`IS_LOSS`, `COUNT_WINS`/`COUNT_LOSSES`, `GROSS_PROFIT`/`GROSS_LOSS`, `winRate()`, `profitFactor()`. The rules: a scratch is a **breakeven, not a loss** (`< 0`, never `<= 0`); the verdict is taken on `pnl + fees` (before commissions) while the sums stay net; win rate divides by decisive trades, not `COUNT(*)`. `stats-tests.mjs` unit-tests these *and* greps `server/routes/` for inline re-spellings — it fails the build if a route starts classifying on its own. This is not stylistic: the Dashboard and the Playbook once reported 67.6% and 57.5% for the same 80 trades because they spelled "loss" differently.
- All tables have RLS policies enforcing `user_id = auth.uid()`

### Frontend State
- `AuthContext` — Supabase auth state; `useAuth()` provides `{ user, loading, login, register, logout }`
- `AccountContext` — currently selected trading account (used to filter all data)
- `DashboardContext` — date range filter merged into API query params
- `ThemeContext` — light/dark theme

### API Layer
All frontend→backend calls go through `src/api/client.js` (the `api` object). Each domain has its own module in `src/api/` (e.g. `trades.js`, `stats.js`) that calls `api.get/post/put/delete`. On a 401 the client auto-signs out and redirects to `/login`.

### Routing & Layout
- Public routes: `/`, `/login`, `/signup` — redirect to `/dashboard` if already logged in
- All app routes are children of `ProtectedRoute` → `Layout`
- `Layout.jsx` renders `TopNav`, handles keyboard shortcuts, and shows the `OnboardingModal` on first visit

### Deployment
- Hosted on Vercel; `vercel.json` rewrites `/api/*` to a serverless function at `api/index.js` and everything else to `index.html` for client-side routing
- Commit + push to `master` triggers an automatic Vercel deploy

## Environment Variables

```
VITE_SUPABASE_URL          # Supabase project URL (frontend)
VITE_SUPABASE_ANON_KEY     # Supabase anon/public key (frontend)
SUPABASE_SERVICE_ROLE_KEY  # Supabase service role key (backend only — never expose to client)
DATABASE_URL               # PostgreSQL connection string (Supabase pooler)
PORT                       # Express port, defaults to 3001
SEC_USER_AGENT             # "PulseJournal <contact email>" — SEC EDGAR requires it (server only)
CRON_SECRET                # Vercel cron auth for /api/cron/sec-filings (Vercel env + .env)
FINNHUB_API_KEY            # Dragon auto prices (server only — Vercel env + .env; never sent to the browser)
```

See `.env.example` for the full template.
