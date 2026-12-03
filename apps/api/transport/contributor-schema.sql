-- Install after identity schema using the migration role. Never delete bindings;
-- they are durable tombstones even if their device is revoked.
CREATE TABLE IF NOT EXISTS identity_contributor_bindings (
  node_key text PRIMARY KEY CHECK (node_key ~ '^nodekey:[0-9a-f]{64}$' AND node_key <> 'nodekey:' || repeat('0',64)),
  workspace_id text NOT NULL,
  device_id text UNIQUE NOT NULL,
  application_key text NOT NULL,
  approval_attempt_id text UNIQUE NOT NULL REFERENCES identity_attempts(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (workspace_id,device_id) REFERENCES identity_devices(workspace_id,id)
);
REVOKE ALL ON identity_contributor_bindings FROM PUBLIC;
