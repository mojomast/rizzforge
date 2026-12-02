-- Apply once as the migration role; provision wallets explicitly. Never grant BYPASSRLS.
CREATE TABLE rf_pi_budget (
  w text PRIMARY KEY,
  policy_key text NOT NULL,
  allocation integer NOT NULL CHECK (allocation >= 0),
  remaining integer NOT NULL CHECK (remaining BETWEEN 0 AND allocation),
  admitted integer NOT NULL DEFAULT 0 CHECK (admitted BETWEEN 0 AND 10000)
);

CREATE TABLE rf_pi_invocation (
  w text NOT NULL REFERENCES rf_pi_budget(w),
  p text NOT NULL,
  id text NOT NULL,
  actor text NOT NULL,
  room text NOT NULL,
  trace text NOT NULL,
  locale text NOT NULL,
  ordinal integer NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'running', 'proposed', 'cancelled', 'failed')),
  deadline timestamptz NOT NULL,
  prompt text,
  bases jsonb NOT NULL,
  fence uuid,
  charged integer NOT NULL DEFAULT 0 CHECK (charged BETWEEN 0 AND 8192),
  code text,
  result jsonb,
  PRIMARY KEY (w, p, id),
  UNIQUE (w, ordinal),
  CHECK ((status = 'queued') = (prompt IS NOT NULL)),
  CHECK ((status = 'running') = (fence IS NOT NULL)),
  CHECK ((status = 'proposed') = (result IS NOT NULL)),
  CHECK ((status IN ('cancelled', 'failed')) = (code IS NOT NULL))
);
CREATE UNIQUE INDEX rf_pi_running_session ON rf_pi_invocation(w,p,actor,room) WHERE status='running';
CREATE INDEX rf_pi_pending ON rf_pi_invocation(w,p,ordinal) WHERE status IN ('running','queued');

ALTER TABLE rf_pi_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE rf_pi_budget FORCE ROW LEVEL SECURITY;
CREATE POLICY rf_pi_workspace ON rf_pi_budget USING (w=current_setting('rf.workspace',true));
ALTER TABLE rf_pi_invocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE rf_pi_invocation FORCE ROW LEVEL SECURITY;
CREATE POLICY rf_pi_project ON rf_pi_invocation USING (
  w=current_setting('rf.workspace',true) AND p=current_setting('rf.project',true)
);
