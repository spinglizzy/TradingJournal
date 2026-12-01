-- ─────────────────────────────────────────────────────────────────────────────
-- Wheel migration 04 — manual share buys ("Add shares") as their own lots
--
-- A buy is a `share_lots` row with source = 'buy' and trade_id NULL, so each one
-- stays auditable and can be edited or deleted. `fees` is the buy order's
-- commission; it goes into the gross basis Σ(qty × price + fees) / shares.
-- Assignment lots keep fees = 0 (their commission lives on the put leg).
--
-- Apply with a single pool.query() over the whole file via DATABASE_URL, not the
-- Supabase SQL editor.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE share_lots ADD COLUMN IF NOT EXISTS fees   DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE share_lots ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'assignment';

DO $$ BEGIN
  ALTER TABLE share_lots ADD CONSTRAINT share_lots_source_chk CHECK (source IN ('assignment','buy'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE POLICY "share_lots_update" ON share_lots FOR UPDATE USING (user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
