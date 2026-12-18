-- Read-only observed operations (shadow state). Every row is scoped to a
-- rizzforge workspace and project and is protected by the same RLS settings as
-- project domain tables. Observed rows are never authoritative work records.

CREATE TABLE IF NOT EXISTS ops_config (
  w text NOT NULL,
  p text NOT NULL,
  config jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p)
);

CREATE TABLE IF NOT EXISTS ops_repositories (
  w text NOT NULL,
  p text NOT NULL,
  id text NOT NULL,
  provider text NOT NULL CHECK (provider = 'github'),
  owner_name text NOT NULL,
  repo_name text NOT NULL,
  alias text NOT NULL,
  remote_id bigint,
  default_branch text NOT NULL,
  html_url text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_synced_at timestamptz,
  last_full_sync_at timestamptz,
  sync_status text NOT NULL DEFAULT 'idle' CHECK (sync_status IN ('idle','ok','partial','error')),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, id)
);

CREATE TABLE IF NOT EXISTS ops_sync_state (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  source_key text NOT NULL,
  source_type text NOT NULL,
  cursor text,
  etag text,
  last_modified text,
  last_attempt_at timestamptz,
  last_success_at timestamptz,
  last_conditional_at timestamptz,
  last_changed_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ok','not_modified','error','partial')),
  error_code text,
  items_seen integer NOT NULL DEFAULT 0,
  rate_limit_remaining integer,
  rate_limit_reset_at timestamptz,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (w, p, repo_id, source_key),
  FOREIGN KEY (w, p, repo_id) REFERENCES ops_repositories(w, p, id) ON DELETE CASCADE
);
ALTER TABLE ops_sync_state ADD COLUMN IF NOT EXISTS last_conditional_at timestamptz;
ALTER TABLE ops_sync_state ADD COLUMN IF NOT EXISTS last_changed_at timestamptz;

CREATE TABLE IF NOT EXISTS ops_sync_runs (
  w text NOT NULL,
  p text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repo_id text NOT NULL,
  trigger text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('incremental','full')),
  status text NOT NULL CHECK (status IN ('running','ok','partial','error')),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS ops_sync_requests (
  w text NOT NULL,
  p text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  repo_id text,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  requested_by text NOT NULL,
  processed_at timestamptz,
  claim_token text,
  source_keys text[] NOT NULL DEFAULT '{}'::text[],
  reason text,
  targets jsonb NOT NULL DEFAULT '[]'::jsonb,
  budget jsonb NOT NULL DEFAULT '{}'::jsonb,
  mode text,
  PRIMARY KEY (w, p, id)
);
ALTER TABLE ops_sync_requests ADD COLUMN IF NOT EXISTS source_keys text[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE ops_sync_requests ADD COLUMN IF NOT EXISTS reason text;
ALTER TABLE ops_sync_requests ADD COLUMN IF NOT EXISTS targets jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE ops_sync_requests ADD COLUMN IF NOT EXISTS budget jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE ops_sync_requests ADD COLUMN IF NOT EXISTS mode text;

CREATE TABLE IF NOT EXISTS ops_records (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  source_type text NOT NULL,
  source_id text NOT NULL,
  source_key text NOT NULL,
  source_url text,
  revision text,
  source_timestamp timestamptz,
  first_observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  extraction_method text NOT NULL DEFAULT 'github_rest_read',
  confidence text NOT NULL DEFAULT 'confirmed' CHECK (confidence IN ('confirmed','strongly_inferred','tentative','unknown','conflicting')),
  content_hash text NOT NULL,
  deleted_at timestamptz,
  body jsonb NOT NULL DEFAULT '{}'::jsonb,
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (w, p, repo_id, source_type, source_id)
);

CREATE TABLE IF NOT EXISTS ops_documents (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  path text NOT NULL,
  ref text NOT NULL,
  ref_sha text NOT NULL,
  blob_sha text NOT NULL,
  revision text NOT NULL,
  content text NOT NULL,
  source_url text,
  source_timestamp timestamptz,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  extraction_method text NOT NULL DEFAULT 'github_rest_contents',
  provenance jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (w, p, repo_id, path, ref, ref_sha)
);

CREATE TABLE IF NOT EXISTS ops_branches (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  name text NOT NULL,
  head_sha text NOT NULL,
  protected boolean NOT NULL DEFAULT false,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, repo_id, name)
);

CREATE TABLE IF NOT EXISTS ops_commits (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  sha text NOT NULL,
  tree_sha text,
  parents text[] NOT NULL DEFAULT ARRAY[]::text[],
  message text NOT NULL DEFAULT '',
  author_name text,
  author_login text,
  authored_at timestamptz,
  committed_at timestamptz,
  html_url text,
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  files_complete boolean NOT NULL DEFAULT false,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, repo_id, sha)
);

CREATE TABLE IF NOT EXISTS ops_pull_requests (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  number integer NOT NULL,
  title text NOT NULL,
  state text NOT NULL,
  draft boolean NOT NULL DEFAULT false,
  merged boolean NOT NULL DEFAULT false,
  merged_at timestamptz,
  closed_at timestamptz,
  base_ref text,
  base_sha text,
  head_ref text,
  head_sha text,
  author_login text,
  merged_by text,
  merge_commit_sha text,
  created_at timestamptz,
  updated_at timestamptz,
  body text NOT NULL DEFAULT '',
  html_url text,
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  files_sha text,
  commits jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, repo_id, number)
);

CREATE TABLE IF NOT EXISTS ops_comments (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  comment_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('issue_comment','review','review_comment')),
  number integer,
  issue_number integer,
  pull_number integer,
  author_login text,
  author_id text,
  body text NOT NULL DEFAULT '',
  created_at timestamptz,
  updated_at timestamptz,
  html_url text,
  review_state text,
  commit_id text,
  path text,
  in_reply_to_id text,
  deleted_at timestamptz,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (w, p, repo_id, comment_key)
);

CREATE TABLE IF NOT EXISTS ops_releases (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  tag_name text NOT NULL,
  name text,
  published_at timestamptz,
  draft boolean NOT NULL DEFAULT false,
  prerelease boolean NOT NULL DEFAULT false,
  html_url text,
  target_commitish text,
  assets jsonb NOT NULL DEFAULT '[]'::jsonb,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, repo_id, tag_name)
);

CREATE TABLE IF NOT EXISTS ops_tags (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  name text NOT NULL,
  commit_sha text NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, repo_id, name)
);

CREATE TABLE IF NOT EXISTS ops_checks (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  ref_sha text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('check_run','status')),
  check_key text NOT NULL,
  name text NOT NULL,
  status text,
  conclusion text,
  app_slug text,
  details_url text,
  started_at timestamptz,
  completed_at timestamptz,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, repo_id, ref_sha, kind, check_key)
);

CREATE TABLE IF NOT EXISTS ops_entities (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL DEFAULT '',
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  data jsonb NOT NULL,
  confidence text,
  source_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS ops_events (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  event_key text NOT NULL,
  kind text NOT NULL,
  occurred_at timestamptz NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_login text,
  actor_id text,
  role_key text,
  source_type text,
  source_id text,
  source_url text,
  revision text,
  title text,
  summary text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash text NOT NULL,
  PRIMARY KEY (w, p, repo_id, event_key)
);

CREATE TABLE IF NOT EXISTS ops_findings (
  w text NOT NULL,
  p text NOT NULL,
  id text NOT NULL,
  category text NOT NULL CHECK (category ~ '^D(0[1-9]|1[0-4])$'),
  severity text NOT NULL CHECK (severity IN ('critical','high','medium','low','info')),
  product_key text,
  title text NOT NULL,
  summary text NOT NULL,
  responsible_role_key text,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  revisions jsonb NOT NULL DEFAULT '[]'::jsonb,
  first_observed_at timestamptz NOT NULL,
  last_reconciled_at timestamptz NOT NULL,
  confidence text NOT NULL CHECK (confidence IN ('confirmed','strongly_inferred','tentative','unknown','conflicting')),
  confidence_rationale text,
  suggested_resolution text NOT NULL,
  human_intervention boolean NOT NULL DEFAULT false,
  closure_condition text NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','acknowledged','dismissed','resolved')),
  state_reason text,
  state_actor_id text,
  state_at timestamptz,
  resolved_at timestamptz,
  reopened_at timestamptz,
  reopened_count integer NOT NULL DEFAULT 0,
  evidence_hash text NOT NULL,
  subject_key text NOT NULL,
  occurrence_count integer NOT NULL DEFAULT 1,
  raw jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (w, p, id)
);

CREATE TABLE IF NOT EXISTS ops_finding_events (
  w text NOT NULL,
  p text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  finding_id text NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  kind text NOT NULL CHECK (kind IN ('detected','updated','acknowledged','dismissed','resolved','reopened')),
  actor_id text,
  note text,
  evidence_hash text,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  FOREIGN KEY (w, p, finding_id) REFERENCES ops_findings(w, p, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ops_identity_corrections (
  w text NOT NULL,
  p text NOT NULL,
  id text NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('record','login','pull')),
  subject_key text NOT NULL,
  role_key text NOT NULL,
  confidence text NOT NULL DEFAULT 'confirmed' CHECK (confidence IN ('confirmed','strongly_inferred','tentative','unknown','conflicting')),
  reason text NOT NULL,
  actor_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, id)
);

CREATE TABLE IF NOT EXISTS ops_snapshots (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  revision text NOT NULL,
  last_reconciled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, repo_id)
);

CREATE TABLE IF NOT EXISTS ops_sync_pages (
  w text NOT NULL,
  p text NOT NULL,
  repo_id text NOT NULL,
  source_key text NOT NULL,
  page_index integer NOT NULL,
  page_path text NOT NULL,
  page_query jsonb NOT NULL DEFAULT '{}'::jsonb,
  etag text,
  last_modified text,
  link_next text,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  item_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, repo_id, source_key, page_index)
);

CREATE TABLE IF NOT EXISTS ops_view_state (
  w text NOT NULL,
  p text NOT NULL,
  actor_id text NOT NULL,
  last_seen_at timestamptz,
  last_seen_revision text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, actor_id)
);

CREATE INDEX IF NOT EXISTS ops_events_timeline_idx ON ops_events (w, p, occurred_at DESC, event_key DESC);
CREATE INDEX IF NOT EXISTS ops_findings_state_idx ON ops_findings (w, p, state, category, severity);
CREATE INDEX IF NOT EXISTS ops_entities_type_idx ON ops_entities (w, p, entity_type);
CREATE INDEX IF NOT EXISTS ops_finding_events_finding_idx ON ops_finding_events (w, p, finding_id, at DESC);

CREATE TABLE IF NOT EXISTS ops_change_log (
  w text NOT NULL,
  p text NOT NULL,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  kind text NOT NULL,
  subject_type text,
  subject_id text,
  role_keys text[] NOT NULL DEFAULT '{}'::text[],
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revision text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (w, p, seq)
);
CREATE INDEX IF NOT EXISTS ops_change_log_role_idx ON ops_change_log (w, p, seq) WHERE cardinality(role_keys) > 0;
CREATE INDEX IF NOT EXISTS ops_change_log_rev_idx ON ops_change_log (w, p, revision);
CREATE TABLE IF NOT EXISTS ops_agent_role_bindings (
  w text NOT NULL,
  p text NOT NULL,
  device_id text NOT NULL,
  actor_id text NOT NULL,
  logical_role_key text NOT NULL,
  assigned_by_actor_id text NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  revoked_by_actor_id text,
  PRIMARY KEY (w, p, device_id)
);
CREATE INDEX IF NOT EXISTS ops_agent_role_bindings_actor_idx ON ops_agent_role_bindings (w, p, actor_id);

-- Materialized, deterministic read-only projections derived from the reconciled
-- Operations shadow state. Observed rows are never managed board cards or
-- authoritative specification artifacts. User presentation edits (positions,
-- annotations, filters, freezes) live alongside, never inside, the generated
-- projection data.
CREATE TABLE IF NOT EXISTS ops_hydration_projections (
  w text NOT NULL,
  p text NOT NULL,
  projection_key text NOT NULL DEFAULT 'project',
  schema_version integer NOT NULL DEFAULT 1,
  source_revision text NOT NULL,
  source_observed_at timestamptz,
  projection_digest text NOT NULL,
  data jsonb NOT NULL,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  generated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  materialized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, projection_key)
);

CREATE TABLE IF NOT EXISTS ops_hydration_state (
  w text NOT NULL,
  p text NOT NULL,
  actor_id text NOT NULL,
  surface text NOT NULL CHECK (surface IN ('map','sketch','board','specification','overview')),
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  revision integer NOT NULL DEFAULT 1,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, actor_id, surface)
);

CREATE TABLE IF NOT EXISTS ops_hydration_snapshots (
  w text NOT NULL,
  p text NOT NULL,
  id text NOT NULL,
  surface text NOT NULL CHECK (surface IN ('map','sketch','board','specification')),
  source_revision text NOT NULL,
  projection_digest text NOT NULL,
  name text NOT NULL,
  data jsonb NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, id)
);
CREATE INDEX IF NOT EXISTS ops_hydration_snapshots_surface_idx ON ops_hydration_snapshots (w, p, surface, created_at DESC);

CREATE TABLE IF NOT EXISTS ops_hydration_adoptions (
  w text NOT NULL,
  p text NOT NULL,
  id text NOT NULL,
  source_revision text NOT NULL,
  projection_digest text NOT NULL,
  proposal_id text,
  proposal_digest text NOT NULL,
  source_item_id text NOT NULL,
  source_item_key text,
  managed_artifact_id text,
  status text NOT NULL CHECK (status IN ('staged','applied','superseded','rejected')),
  observed_text_digest text,
  adopted_text_digest text,
  adopted_text text,
  adopted_by text,
  adopted_at timestamptz,
  managed_ref jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (w, p, id)
);
CREATE INDEX IF NOT EXISTS ops_hydration_adoptions_item_idx ON ops_hydration_adoptions (w, p, source_item_id, status);
CREATE INDEX IF NOT EXISTS ops_hydration_adoptions_artifact_idx ON ops_hydration_adoptions (w, p, managed_artifact_id);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ops_config','ops_repositories','ops_sync_state','ops_sync_runs','ops_sync_requests',
    'ops_records','ops_documents','ops_branches','ops_commits','ops_pull_requests',
    'ops_comments','ops_releases','ops_tags','ops_checks','ops_entities','ops_events',
    'ops_findings','ops_finding_events','ops_identity_corrections',
    'ops_snapshots','ops_sync_pages','ops_view_state','ops_change_log','ops_agent_role_bindings',
    'ops_hydration_projections','ops_hydration_state','ops_hydration_snapshots','ops_hydration_adoptions'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_scope', t);
    EXECUTE format('CREATE POLICY %I ON %I USING (w = current_setting(''rf.workspace'', true) AND p = current_setting(''rf.project'', true))', t || '_scope', t);
  END LOOP;
END;
$$;
