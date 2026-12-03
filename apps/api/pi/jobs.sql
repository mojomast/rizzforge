CREATE TABLE IF NOT EXISTS rf_pi_test_wallet (
  w text PRIMARY KEY REFERENCES identity_workspaces(id),
  remaining integer NOT NULL DEFAULT 8192 CHECK (remaining BETWEEN 0 AND 8192),
  pending integer NOT NULL DEFAULT 0 CHECK (pending BETWEEN 0 AND 4),
  CHECK (remaining + pending * 1024 <= 8192)
);

CREATE TABLE IF NOT EXISTS rf_pi_test_job (
  w text NOT NULL REFERENCES rf_pi_test_wallet(w),
  p text NOT NULL,
  id text NOT NULL,
  actor text NOT NULL,
  device text NOT NULL,
  owner_generation bigint NOT NULL,
  actor_generation bigint NOT NULL,
  device_generation bigint NOT NULL,
  session_hash text CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  correlation_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline timestamptz NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','proposed','failed','canceled')),
  accounting text NOT NULL DEFAULT 'reserved_test' CHECK (accounting IN ('reserved_test','settled_test','released_test','uncertain_test')),
  reason text,
  proposal_id text,
  fence uuid,
  turns integer NOT NULL DEFAULT 0 CHECK (turns BETWEEN 0 AND 2),
  charged integer NOT NULL DEFAULT 0 CHECK (charged BETWEEN 0 AND 1024),
  config_revision bigint NOT NULL,
  profile_id text NOT NULL,
  profile_revision bigint NOT NULL,
  credential_version bigint NOT NULL,
  provider_id text NOT NULL,
  model_id text NOT NULL,
  selected jsonb NOT NULL,
  prompt text,
  PRIMARY KEY (w,p,id),
  FOREIGN KEY (w,p) REFERENCES rf_project(w,p),
  CHECK ((state IN ('queued','running')) = (session_hash IS NOT NULL)),
  CHECK ((state IN ('queued','running')) = (accounting = 'reserved_test')),
  CHECK ((state = 'queued') = (prompt IS NOT NULL)),
  CHECK ((state = 'running') = (fence IS NOT NULL)),
  CHECK ((state = 'proposed') = (proposal_id IS NOT NULL)),
  CHECK ((state IN ('failed','canceled')) = (reason IS NOT NULL)),
  CHECK (accounting <> 'uncertain_test' OR charged = 1024),
  CHECK (accounting NOT IN ('reserved_test','released_test') OR charged = 0)
);
CREATE INDEX IF NOT EXISTS rf_pi_test_job_recent ON rf_pi_test_job(w,p,created_at DESC,id DESC);

-- The only cross-scope surface is a bounded, address-only list of active work.
-- No payload, label, credential, identity, or authority is available here.
-- The SECURITY DEFINER owner can read this table without scope; the runtime
-- can only change a locator through RLS in the matching project transaction.
CREATE TABLE IF NOT EXISTS rf_pi_test_locator (
  w text NOT NULL,
  p text NOT NULL,
  id text NOT NULL,
  running boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(w,p,id),
  FOREIGN KEY(w,p,id) REFERENCES rf_pi_test_job(w,p,id)
);

ALTER TABLE rf_pi_test_wallet ENABLE ROW LEVEL SECURITY;
ALTER TABLE rf_pi_test_wallet FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rf_pi_test_wallet_scope ON rf_pi_test_wallet;
CREATE POLICY rf_pi_test_wallet_scope ON rf_pi_test_wallet USING (w=current_setting('rf.workspace',true));
ALTER TABLE rf_pi_test_job ENABLE ROW LEVEL SECURITY;
ALTER TABLE rf_pi_test_job FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rf_pi_test_job_scope ON rf_pi_test_job;
CREATE POLICY rf_pi_test_job_scope ON rf_pi_test_job USING (w=current_setting('rf.workspace',true) AND p=current_setting('rf.project',true));
ALTER TABLE rf_pi_test_locator ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rf_pi_test_locator_scope ON rf_pi_test_locator;
CREATE POLICY rf_pi_test_locator_scope ON rf_pi_test_locator USING (w=current_setting('rf.workspace',true) AND p=current_setting('rf.project',true));

CREATE OR REPLACE FUNCTION rf_pi_test_candidates() RETURNS TABLE(w text, p text, id text, running boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT l.w,l.p,l.id,l.running FROM public.rf_pi_test_locator l
  ORDER BY l.running DESC,l.created_at,l.id LIMIT 64
$$;
REVOKE ALL ON FUNCTION rf_pi_test_candidates() FROM PUBLIC;
