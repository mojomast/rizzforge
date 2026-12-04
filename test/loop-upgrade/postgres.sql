INSERT INTO rf_pi_go_allowance
  (w, grant_id, p, turn_id, provider_id, model_id, profile_id,
   profile_revision, config_revision, source_ids, created_at, phase, busy_until,
   charged_input, charged_output)
VALUES
  ('workspace','legacy-settled','project','00000000-0000-4000-8000-000000000001',
   'opencode-go',:'old_model','profile',2,3,'["source-1"]','2026-01-01 00:00:00Z','settled',NULL,50,20),
  ('workspace','legacy-uncertain','project','00000000-0000-4000-8000-000000000002',
   'opencode-go',:'old_model','profile',4,5,'["source-2"]','2026-01-01 00:00:00Z','uncertain','2026-01-02 00:00:00Z',2048,512),
  ('workspace','legacy-reserved','project','00000000-0000-4000-8000-000000000003',
   'opencode-go',:'old_model','profile',6,7,'[]','2026-01-01 00:00:00Z','reserved',NULL,2048,512);
\if :old_billing
UPDATE rf_pi_go_allowance SET billing_source='go-plus', used_allowance_usd=0.01 WHERE phase='settled';
\endif

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='rf_pi_go_allowance'::regclass
    AND contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (w, grant_id)') THEN
    RAISE EXCEPTION 'fixture does not have the original grant primary key';
  END IF;
END;
$$;
CREATE TEMP TABLE original_rows AS
  SELECT jsonb_build_object('billing_source',NULL,'used_allowance_usd',NULL,'reserved_output_limit',512) || to_jsonb(a) AS receipt
  FROM rf_pi_go_allowance a;
COMMIT;

-- Run the shipped DDL twice, in separate committed startup transactions.
BEGIN;
SELECT pg_advisory_xact_lock(78343280);
\ir ../../apps/api/pi/go-allowance.sql
COMMIT;
CREATE TEMP TABLE upgraded_key AS
  SELECT oid, conindid FROM pg_constraint WHERE conrelid='rf_pi_go_allowance'::regclass
    AND contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (w, turn_id)';

BEGIN;
SELECT pg_advisory_xact_lock(78343280);
\ir ../../apps/api/pi/go-allowance.sql
COMMIT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint c JOIN upgraded_key k USING (oid, conindid)
    WHERE c.conrelid='rf_pi_go_allowance'::regclass AND c.contype='p'
    AND pg_get_constraintdef(c.oid)='PRIMARY KEY (w, turn_id)') THEN
    RAISE EXCEPTION 'new primary key is missing or was rebuilt on rerun';
  END IF;
  IF (SELECT count(*) FROM rf_pi_go_allowance) <> 3 OR EXISTS (
    SELECT receipt FROM original_rows EXCEPT SELECT to_jsonb(a) FROM rf_pi_go_allowance a
  ) THEN
    RAISE EXCEPTION 'retained receipts changed';
  END IF;
END;
$$;

INSERT INTO rf_pi_go_allowance
  (w, grant_id, p, turn_id, provider_id, model_id, profile_id,
   profile_revision, config_revision, source_ids, phase)
VALUES
  ('workspace','new-grant','project','00000000-0000-4000-8000-000000000004',
   'opencode-go','kimi-k3','profile',1,1,'[]','settled'),
  ('workspace','new-grant','project','00000000-0000-4000-8000-000000000005',
   'opencode-go','deepseek-v4.1-flash','profile',1,1,'[]','settled');

DO $$
DECLARE
  violated text;
BEGIN
  IF (SELECT count(*) FROM rf_pi_go_allowance WHERE grant_id='new-grant') <> 2 THEN
    RAISE EXCEPTION 'two distinct turns did not survive for one grant';
  END IF;
  BEGIN
    -- Reusing a retained legacy turn is denied even with a different grant ID.
    INSERT INTO rf_pi_go_allowance
      (w,grant_id,p,turn_id,provider_id,model_id,profile_id,profile_revision,config_revision,source_ids)
    SELECT w,'other-grant',p,turn_id,provider_id,model_id,profile_id,profile_revision,config_revision,source_ids
    FROM rf_pi_go_allowance WHERE grant_id='legacy-settled';
    RAISE EXCEPTION 'duplicate turn was allowed';
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS violated = CONSTRAINT_NAME;
    IF violated <> 'rf_pi_go_allowance_pkey' THEN RAISE; END IF;
  END;
END;
$$;

DROP SCHEMA rf_loop_upgrade CASCADE;
\echo PASS: retained all legacy receipts, reran with the same turn key, accepted two distinct turns, rejected duplicate turn
