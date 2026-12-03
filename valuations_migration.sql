-- =============================================================================
-- Pulse Journal — Valuations tab. Additive and idempotent.
-- Apply through DATABASE_URL as one pool.query(wholeFile), NOT the SQL editor.
-- Money in inputs JSONB is $ millions, shares in millions. sec_financials keeps
-- SEC's raw units (USD, shares, USD/share).
-- =============================================================================

CREATE TABLE IF NOT EXISTS valuations (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  ticker             TEXT NOT NULL CHECK (ticker ~ '^[A-Z0-9.\-]{1,10}$'),
  cik                INTEGER,                         -- null until the SEC lookup succeeds
  name               TEXT,
  status             TEXT NOT NULL DEFAULT 'researching'
                     CHECK (status IN ('researching','watching','owned','passed')),
  conviction         SMALLINT CHECK (conviction BETWEEN 1 AND 5),
  sort_order         INTEGER NOT NULL DEFAULT 0,
  next_earnings_date DATE,
  inputs             JSONB NOT NULL DEFAULT '{}',     -- raw model inputs only, never outputs
  dd                 JSONB NOT NULL DEFAULT '{}',     -- {thesis, drivers, risks, kill, catalysts, notes} as HTML
  price_updated_at   TIMESTAMPTZ,                     -- set when inputs.price changes, so stale prices show
  has_new_filing     BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen_accn     TEXT,                            -- newest 10-K/10-Q accession the user has acknowledged
  sec_fetched_at     TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, ticker),
  UNIQUE (id, user_id)                                -- target for the snapshots' composite FK
);
CREATE INDEX IF NOT EXISTS valuations_user_order ON valuations (user_id, sort_order);
CREATE INDEX IF NOT EXISTS valuations_cik ON valuations (cik) WHERE cik IS NOT NULL;

CREATE TABLE IF NOT EXISTS valuation_snapshots (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL,
  valuation_id   UUID NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  type           TEXT NOT NULL CHECK (type IN ('earnings','price','thesis','other')),
  note           TEXT CHECK (length(note) <= 500),
  engine_version TEXT NOT NULL,                       -- valuationEngine version that produced outputs
  inputs         JSONB NOT NULL,
  outputs        JSONB NOT NULL,                      -- always the server's re-run, never the client's
  dd             JSONB NOT NULL,
  -- a snapshot can only ever belong to a valuation owned by the same user
  FOREIGN KEY (valuation_id, user_id) REFERENCES valuations (id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS valuation_snapshots_val ON valuation_snapshots (valuation_id, created_at);

-- Snapshots are frozen history: no UPDATE, from any role. (Deleting the parent
-- valuation still cascades.)
CREATE OR REPLACE FUNCTION valuation_snapshots_frozen() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'valuation snapshots are read-only';
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS valuation_snapshots_no_update ON valuation_snapshots;
CREATE TRIGGER valuation_snapshots_no_update BEFORE UPDATE ON valuation_snapshots
  FOR EACH ROW EXECUTE FUNCTION valuation_snapshots_frozen();

-- ── Shared SEC cache (server-written only) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS sec_financials (
  id           BIGSERIAL PRIMARY KEY,
  cik          INTEGER NOT NULL,
  metric       TEXT NOT NULL CHECK (metric IN ('revenue','net_income','eps_diluted','shares_diluted')),
  fy           INTEGER NOT NULL,                      -- company fiscal year, not calendar
  fp           TEXT NOT NULL CHECK (fp IN ('FY','Q1','Q2','Q3','Q4')),
  period_start DATE,
  period_end   DATE NOT NULL,
  form         TEXT NOT NULL,                         -- 10-K, 10-Q, 10-K/A …
  value        NUMERIC NOT NULL,
  tag          TEXT NOT NULL,                         -- XBRL tag that supplied it
  filed        DATE NOT NULL,
  accn         TEXT NOT NULL,
  derived      BOOLEAN NOT NULL DEFAULT FALSE,        -- Q4 = FY − (Q1+Q2+Q3); revenue / net income only
  superseded   BOOLEAN NOT NULL DEFAULT FALSE,        -- a later filing restated this period
  UNIQUE NULLS NOT DISTINCT (cik, metric, period_start, period_end, accn)
);
CREATE INDEX IF NOT EXISTS sec_financials_cik ON sec_financials (cik, metric, period_end);

-- Daily cron progress, one row per CIK, so a timed-out run resumes where it stopped.
CREATE TABLE IF NOT EXISTS sec_cik_checks (
  cik             INTEGER PRIMARY KEY,
  last_checked_at TIMESTAMPTZ,
  latest_accn     TEXT,                               -- newest 10-K/10-Q accession seen
  latest_filed    DATE,
  latest_form     TEXT,
  error           TEXT
);

-- ── RLS + grants ─────────────────────────────────────────────────────────────
-- The browser only talks to the Express API (service connection). RLS is the
-- second layer if a grant is ever added back.
ALTER TABLE valuations          ENABLE ROW LEVEL SECURITY;
ALTER TABLE valuation_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE sec_financials      ENABLE ROW LEVEL SECURITY;
ALTER TABLE sec_cik_checks      ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  CREATE POLICY "valuations_own" ON valuations FOR ALL
    USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY "valuation_snapshots_read" ON valuation_snapshots FOR SELECT
    USING (user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY "valuation_snapshots_insert" ON valuation_snapshots FOR INSERT
    WITH CHECK (user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY "valuation_snapshots_delete" ON valuation_snapshots FOR DELETE
    USING (user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE POLICY "sec_financials_read" ON sec_financials FOR SELECT TO authenticated USING (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- sec_cik_checks: no policy at all = no access except the server.

REVOKE ALL ON valuations, valuation_snapshots, sec_financials, sec_cik_checks FROM anon, authenticated;
REVOKE ALL ON SEQUENCE sec_financials_id_seq FROM anon, authenticated;
