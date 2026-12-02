-- Run as the authorized operator, with the owner-approved workspace, device,
-- transport key and *independently verified* T01 application fingerprint.
-- Require exactly one returned row; there is no upsert or implicit rebinding.
INSERT INTO identity_tailcat_bindings (workspace_id, device_id, node_key, application_key)
SELECT d.workspace_id, d.id, :'node_key', d.application_key
FROM identity_devices d
JOIN identity_actors a ON a.workspace_id=d.workspace_id AND a.id=d.actor_id
WHERE d.workspace_id=:'workspace_id' AND d.id=:'device_id'
  AND d.application_fingerprint=:'application_fingerprint' AND d.application_key IS NOT NULL
  AND d.activated_at IS NOT NULL AND d.revoked_at IS NULL
  AND a.actor_type='agent' AND a.revoked_at IS NULL
RETURNING workspace_id,device_id,approved_at;
