-- Spread trades (credit/debit verticals) + the paper flag. Additive and idempotent.
-- Apply through DATABASE_URL as one pool.query(wholeFile), not the SQL editor.
-- RLS on trades is unchanged: these are new columns on an existing table.

-- Paper trades never count in live totals; see SCOPE() in server/lib/tradeStats.js.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS is_paper BOOLEAN NOT NULL DEFAULT false;

-- Spread fields. `strike` (wheel_migration.sql) is the SHORT strike; option_type,
-- expiry, contracts and rolled_from_id are reused as they are.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS long_strike      DOUBLE PRECISION;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS spread_side      TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS cash_settled     BOOLEAN;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS entry_time       TEXT;   -- 'HH:MM' New York
ALTER TABLE trades ADD COLUMN IF NOT EXISTS exit_time        TEXT;   -- 'HH:MM' New York
ALTER TABLE trades ADD COLUMN IF NOT EXISTS level_price      DOUBLE PRECISION;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS level_note       TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS exit_reason      TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS pnl_mode         TEXT;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS entry_legs       JSONB;  -- {short, long} fills at entry
ALTER TABLE trades ADD COLUMN IF NOT EXISTS spread_exits     JSONB;  -- [{contracts, price|short,long, kind, date, time}]
ALTER TABLE trades ADD COLUMN IF NOT EXISTS settlement_price DOUBLE PRECISION;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS max_profit       DOUBLE PRECISION;  -- server-derived
ALTER TABLE trades ADD COLUMN IF NOT EXISTS max_loss         DOUBLE PRECISION;  -- server-derived

ALTER TABLE trades DROP CONSTRAINT IF EXISTS trades_instrument_type_chk;
ALTER TABLE trades ADD CONSTRAINT trades_instrument_type_chk
  CHECK (instrument_type IN ('stock','option','spread'));

DO $$ BEGIN
  ALTER TABLE trades ADD CONSTRAINT trades_spread_side_chk
    CHECK (spread_side IS NULL OR spread_side IN ('credit','debit'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE trades ADD CONSTRAINT trades_exit_reason_chk
    CHECK (exit_reason IS NULL OR exit_reason IN ('level_touch','time_stop','target','expired_worthless','expired_itm','rolled'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE trades ADD CONSTRAINT trades_pnl_mode_chk
    CHECK (pnl_mode IS NULL OR pnl_mode IN ('net','legs','direct'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_trades_user_paper ON trades(user_id, is_paper);
