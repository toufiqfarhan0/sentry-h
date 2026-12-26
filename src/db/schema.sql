-- VoltLock reduced schema (Neon Postgres pooled compatible)
-- Deliberately NO EXCLUDE constraint or kW trigger so `baseline` and
-- `v1-serial-control` expose real read-modify-write races, while
-- `v2-atomic-tx` serializes checks and inserts via pg_advisory_xact_lock.

CREATE TABLE IF NOT EXISTS depots (
  depot_id BIGINT PRIMARY KEY,
  name TEXT NOT NULL,
  cap_kw INTEGER NOT NULL CHECK (cap_kw > 0)
);

CREATE TABLE IF NOT EXISTS bays (
  bay_id INTEGER PRIMARY KEY,
  depot_id BIGINT NOT NULL REFERENCES depots(depot_id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  max_kw INTEGER NOT NULL CHECK (max_kw > 0)
);

CREATE TABLE IF NOT EXISTS reservations (
  id BIGSERIAL PRIMARY KEY,
  depot_id BIGINT NOT NULL REFERENCES depots(depot_id) ON DELETE CASCADE,
  bay_id INTEGER NOT NULL REFERENCES bays(bay_id),
  vehicle_id TEXT NOT NULL,
  start_min INTEGER NOT NULL CHECK (start_min >= 0 AND start_min % 5 = 0),
  end_min INTEGER NOT NULL CHECK (end_min <= 1440 AND end_min > start_min AND end_min % 5 = 0),
  kw INTEGER NOT NULL CHECK (kw > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reservations_depot_window
  ON reservations (depot_id, start_min, end_min);

CREATE TABLE IF NOT EXISTS experiment_runs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  mode TEXT NOT NULL,
  scenario_id TEXT NOT NULL,
  conversation_ids TEXT[] NOT NULL DEFAULT '{}',
  trace_ids TEXT[] NOT NULL DEFAULT '{}',
  peak_kw_after INTEGER NOT NULL,
  limit_kw INTEGER NOT NULL,
  invariant_ok BOOLEAN NOT NULL,
  violations TEXT[] NOT NULL DEFAULT '{}',
  llm_calls INTEGER NOT NULL,
  tool_calls INTEGER NOT NULL,
  rejected_count INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  replies TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_experiment_runs_created_at
  ON experiment_runs (created_at DESC);

INSERT INTO depots (depot_id, name, cap_kw)
VALUES (1, 'Northside DC Fast Depot', 150)
ON CONFLICT (depot_id) DO NOTHING;

INSERT INTO bays (bay_id, depot_id, label, max_kw) VALUES
  (1, 1, 'Bay 1 (100 kW)', 100),
  (2, 1, 'Bay 2 (100 kW)', 100),
  (3, 1, 'Bay 3 (50 kW)', 50),
  (4, 1, 'Bay 4 (50 kW)', 50)
ON CONFLICT (bay_id) DO NOTHING;
