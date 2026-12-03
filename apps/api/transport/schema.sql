-- Install once as the trusted operator/migration role after identity bootstrap.
-- Grant the ingress runtime SELECT only. Never grant it INSERT/UPDATE/DELETE.
CREATE TABLE IF NOT EXISTS identity_tailcat_bindings (
  workspace_id text NOT NULL,
  device_id text UNIQUE NOT NULL,
  node_key text PRIMARY KEY CHECK (node_key ~ '^nodekey:[0-9a-f]{64}$' AND node_key <> 'nodekey:' || repeat('0',64)),
  application_key text NOT NULL,
  approved_by name NOT NULL DEFAULT current_user,
  approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  FOREIGN KEY (workspace_id, device_id) REFERENCES identity_devices(workspace_id,id)
);
REVOKE ALL ON identity_tailcat_bindings FROM PUBLIC;
