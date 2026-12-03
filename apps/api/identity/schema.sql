CREATE TABLE IF NOT EXISTS identity_workspaces (
  id text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE IF NOT EXISTS identity_projects (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES identity_workspaces(id),
  name text NOT NULL,
  UNIQUE (workspace_id, id)
);

CREATE TABLE IF NOT EXISTS identity_actors (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  display_name text NOT NULL,
  actor_type text NOT NULL CHECK (actor_type IN ('human', 'agent')),
  role text NOT NULL,
  revoked_at timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES identity_projects(workspace_id, id)
);

CREATE TABLE IF NOT EXISTS identity_installation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  fingerprint text NOT NULL,
  setup_hash text,
  owner_id text REFERENCES identity_actors(id),
  setup_failures integer NOT NULL DEFAULT 0,
  setup_window_until timestamptz,
  CHECK ((owner_id IS NULL) = (setup_hash IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS identity_devices (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  application_key text,
  application_fingerprint text,
  activated_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, application_fingerprint),
  FOREIGN KEY (workspace_id, actor_id) REFERENCES identity_actors(workspace_id, id)
);

CREATE TABLE IF NOT EXISTS identity_credentials (
  token_hash text PRIMARY KEY,
  workspace_id text NOT NULL,
  device_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('human', 'agent')),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (workspace_id, device_id) REFERENCES identity_devices(workspace_id, id)
);

CREATE TABLE IF NOT EXISTS identity_invites (
  id text PRIMARY KEY,
  workspace_id text NOT NULL,
  project_id text NOT NULL,
  issuer_id text NOT NULL,
  request_key text NOT NULL,
  proof_hash text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('human_device', 'agent_device')),
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (workspace_id, issuer_id, request_key),
  FOREIGN KEY (workspace_id, issuer_id) REFERENCES identity_actors(workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES identity_projects(workspace_id, id)
);

CREATE TABLE IF NOT EXISTS identity_attempts (
  id text PRIMARY KEY,
  invite_id text NOT NULL REFERENCES identity_invites(id),
  request_key text NOT NULL,
  application_key text NOT NULL,
  transport_key text NOT NULL,
  device_fingerprint text NOT NULL,
  challenge text NOT NULL,
  expires_at timestamptz NOT NULL,
  receipt_hash text,
  receipt_expires_at timestamptz,
  UNIQUE (invite_id, request_key)
);

CREATE TABLE IF NOT EXISTS identity_activations (
  grant_hash text PRIMARY KEY,
  workspace_id text NOT NULL,
  device_id text NOT NULL,
  attempt_id text NOT NULL UNIQUE REFERENCES identity_attempts(id),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  FOREIGN KEY (workspace_id, device_id) REFERENCES identity_devices(workspace_id, id)
);

CREATE TABLE IF NOT EXISTS identity_device_challenges (
  device_id text PRIMARY KEY REFERENCES identity_devices(id),
  challenge text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS identity_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  workspace_id text NOT NULL,
  actor_id text NOT NULL,
  action text NOT NULL,
  subject_id text NOT NULL,
  FOREIGN KEY (workspace_id, actor_id) REFERENCES identity_actors(workspace_id, id)
);

-- Internal enrollment authority versions. Existing approvals/activations have
-- no binding and must not be backfilled from whichever owner happens to be live.
ALTER TABLE identity_installation ADD COLUMN IF NOT EXISTS owner_generation bigint NOT NULL DEFAULT 0;
ALTER TABLE identity_actors ADD COLUMN IF NOT EXISTS authority_generation bigint NOT NULL DEFAULT 0;
ALTER TABLE identity_devices ADD COLUMN IF NOT EXISTS authority_generation bigint NOT NULL DEFAULT 0;
ALTER TABLE identity_devices ADD COLUMN IF NOT EXISTS transport_only boolean NOT NULL DEFAULT false;
ALTER TABLE identity_attempts
  ADD COLUMN IF NOT EXISTS approval_owner_id text,
  ADD COLUMN IF NOT EXISTS approval_device_id text,
  ADD COLUMN IF NOT EXISTS approval_owner_generation bigint,
  ADD COLUMN IF NOT EXISTS approval_actor_generation bigint,
  ADD COLUMN IF NOT EXISTS approval_device_generation bigint;

-- Even a change away and back invalidates a binding. Bump in the same write
-- that changes authority, including setup, recovery and device revocation.
CREATE OR REPLACE FUNCTION identity_bump_installation_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.owner_generation := OLD.owner_generation + 1;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER identity_installation_owner_changed
BEFORE UPDATE OF owner_id ON identity_installation
FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id)
EXECUTE FUNCTION identity_bump_installation_owner();

CREATE OR REPLACE FUNCTION identity_bump_authority() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.authority_generation := OLD.authority_generation + 1;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER identity_actor_authority_changed
BEFORE UPDATE OF role, revoked_at, actor_type, workspace_id, project_id ON identity_actors
FOR EACH ROW WHEN ((OLD.role, OLD.revoked_at, OLD.actor_type, OLD.workspace_id, OLD.project_id)
  IS DISTINCT FROM (NEW.role, NEW.revoked_at, NEW.actor_type, NEW.workspace_id, NEW.project_id))
EXECUTE FUNCTION identity_bump_authority();

CREATE OR REPLACE TRIGGER identity_device_authority_changed
BEFORE UPDATE OF activated_at, revoked_at, actor_id, workspace_id ON identity_devices
FOR EACH ROW WHEN ((OLD.activated_at, OLD.revoked_at, OLD.actor_id, OLD.workspace_id)
  IS DISTINCT FROM (NEW.activated_at, NEW.revoked_at, NEW.actor_id, NEW.workspace_id))
EXECUTE FUNCTION identity_bump_authority();
