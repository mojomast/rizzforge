BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path TO pg_catalog;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL TIME ZONE 'UTC';
SELECT set_config('rf.workspace', :'workspace', true), set_config('rf.project', :'project', true) \g /dev/null

WITH scope AS (
  SELECT 1 FROM public.identity_installation i
  JOIN public.identity_projects p ON p.workspace_id = :'workspace' AND p.id = :'project'
  WHERE i.singleton AND i.fingerprint = :'instance' AND current_user = 'rizzforge'
), turns AS (
  SELECT jsonb_build_object(
    'turnId', a.turn_id, 'grantId', a.grant_id, 'providerId', a.provider_id, 'modelId', a.model_id,
    'profileId', a.profile_id, 'profileRevision', a.profile_revision, 'configRevision', a.config_revision,
    'phase', a.phase, 'inputTokens', a.charged_input, 'outputTokens', a.charged_output,
    'billingSource', a.billing_source, 'usedAllowanceUsd', a.used_allowance_usd::text,
    'createdAt', to_char(a.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'busyUntil', to_char(a.busy_until, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'eligibleForManualEvidence', a.phase = 'uncertain' AND a.busy_until <= transaction_timestamp()
      AND NOT EXISTS (SELECT 1 FROM public.rf_pi_chat_turn t WHERE (t.w,t.p,t.id) = (a.w,a.p,a.turn_id))
  ) AS value
  FROM scope CROSS JOIN public.rf_pi_go_allowance a
  WHERE a.w = :'workspace' AND a.p = :'project'
)
SELECT jsonb_build_object(
  'scopeMatched', EXISTS (SELECT 1 FROM scope),
  'snapshotAt', to_char(transaction_timestamp(), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'turns', COALESCE((SELECT jsonb_agg(value ORDER BY value->>'turnId') FROM turns), '[]'::jsonb)
);
COMMIT;
