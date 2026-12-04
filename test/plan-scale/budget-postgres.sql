-- Run on a disposable PostgreSQL database via budget-postgres.sh.
SET search_path TO rf_scale_budget, public;
INSERT INTO rf_pi_go_allowance
  (w,grant_id,p,turn_id,provider_id,model_id,profile_id,profile_revision,config_revision,source_ids,
   created_at,phase,busy_until,charged_input,charged_output,billing_source,used_allowance_usd)
VALUES
  ('workspace','legacy','project','00000000-0000-4000-8000-000000000001','opencode-go','kimi-k3','profile',2,3,'[]',
    '2026-01-01Z','reserved',NULL,2048,:old_output,NULL,NULL),
  ('workspace','legacy','project','00000000-0000-4000-8000-000000000002','opencode-go','kimi-k3','profile',2,3,'[]',
    '2026-01-01Z','uncertain','2026-01-02Z',2048,:old_output,NULL,NULL),
  ('workspace','legacy','project','00000000-0000-4000-8000-000000000003','opencode-go','kimi-k3','profile',2,3,'[]',
    '2026-01-01Z','settled',NULL,42,:old_output-3,'go-plus',0.01234567);
CREATE TEMP TABLE old_receipts AS SELECT to_jsonb(a) AS receipt, :old_output AS cap FROM rf_pi_go_allowance a;

BEGIN;
\ir ../../apps/api/pi/go-allowance.sql
COMMIT;
BEGIN;
\ir ../../apps/api/pi/go-allowance.sql
COMMIT;

DO $$
BEGIN
  IF (SELECT count(*) FROM rf_pi_go_allowance) <> 3 OR EXISTS (
    SELECT receipt, cap FROM old_receipts
    EXCEPT SELECT to_jsonb(a)-'reserved_output_limit', reserved_output_limit FROM rf_pi_go_allowance a
  ) THEN RAISE EXCEPTION 'historical reservation or receipt changed'; END IF;
END;
$$;

INSERT INTO rf_pi_go_allowance
  (w,grant_id,p,turn_id,provider_id,model_id,profile_id,profile_revision,config_revision,source_ids)
VALUES ('workspace','fresh','project','00000000-0000-4000-8000-000000000004','opencode-go','kimi-k3','profile',2,3,'[]');
INSERT INTO rf_pi_go_allowance
  (w,grant_id,p,turn_id,provider_id,model_id,profile_id,profile_revision,config_revision,source_ids,charged_output,reserved_output_limit)
VALUES ('workspace','fresh','project','00000000-0000-4000-8000-000000000005','opencode-go','kimi-k3','profile',2,3,'[]',8192,8192);
UPDATE rf_pi_go_allowance SET phase='uncertain',busy_until=clock_timestamp()+interval '30 seconds'
  WHERE grant_id='fresh';
DO $$
BEGIN
  BEGIN
    UPDATE rf_pi_go_allowance SET phase='settled',busy_until=NULL,charged_input=42,charged_output=513
      WHERE grant_id='fresh' AND reserved_output_limit=512;
    RAISE EXCEPTION 'ordinary over-budget settlement was accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE rf_pi_go_allowance SET phase='settled',busy_until=NULL,charged_input=42,charged_output=8193
      WHERE grant_id='fresh' AND reserved_output_limit=8192;
    RAISE EXCEPTION 'graph over-budget settlement was accepted';
  EXCEPTION WHEN check_violation THEN NULL; END;
END;
$$;
UPDATE rf_pi_go_allowance SET phase='settled',busy_until=NULL,charged_input=42,charged_output=2713,
  billing_source='go',used_allowance_usd=0.042 WHERE grant_id='fresh' AND reserved_output_limit=8192;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rf_pi_go_allowance WHERE grant_id='fresh' AND phase='settled' AND charged_output=2713)
    OR NOT EXISTS (SELECT 1 FROM rf_pi_go_allowance WHERE grant_id='fresh' AND phase='uncertain' AND charged_output=512)
    THEN RAISE EXCEPTION 'the graph and ordinary ceilings were not enforced independently'; END IF;
END;
$$;
DROP SCHEMA rf_scale_budget CASCADE;
