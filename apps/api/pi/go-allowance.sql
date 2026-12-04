-- One workspace slot; the broker ledger owns grant-wide quotas. No prompt,
-- credential or session material survives deletion of the active chat turn.
CREATE TABLE IF NOT EXISTS rf_pi_go_allowance (
  w text NOT NULL REFERENCES identity_workspaces(id),
  grant_id text NOT NULL CHECK (grant_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$'),
  p text NOT NULL,
  turn_id uuid NOT NULL,
  provider_id text NOT NULL CHECK (provider_id='opencode-go'),
  model_id text NOT NULL CONSTRAINT rf_pi_go_allowance_model_id_check CHECK (model_id IN ('deepseek-v4.1-flash','kimi-k3')),
  profile_id text NOT NULL,
  profile_revision bigint NOT NULL CHECK (profile_revision > 0),
  config_revision bigint NOT NULL CHECK (config_revision > 0),
  source_ids jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  phase text NOT NULL DEFAULT 'reserved' CHECK (phase IN ('reserved','uncertain','settled')),
  busy_until timestamptz,
  charged_input integer NOT NULL DEFAULT 2048 CHECK (charged_input BETWEEN 1 AND 2048),
  charged_output integer NOT NULL DEFAULT 512,
  reserved_output_limit integer NOT NULL DEFAULT 512,
  PRIMARY KEY (w,turn_id),
  FOREIGN KEY (w,p) REFERENCES rf_project(w,p),
  CHECK ((phase='uncertain')=(busy_until IS NOT NULL)),
  CONSTRAINT rf_pi_go_output_budget CHECK (reserved_output_limit IN (512,8192,64000) AND
    charged_output BETWEEN 1 AND reserved_output_limit AND
    (phase='settled' OR (charged_input=2048 AND charged_output=reserved_output_limit)))
);
-- CREATE TABLE IF NOT EXISTS leaves the deployed one-shot grant key intact.
-- Swap it and the redundant turn UNIQUE constraint in the startup transaction;
-- no receipts are rewritten and an already-upgraded primary key is untouched.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'rf_pi_go_allowance'::regclass AND contype = 'p'
      AND pg_get_constraintdef(oid) = 'PRIMARY KEY (w, grant_id)'
  ) THEN
    ALTER TABLE rf_pi_go_allowance
      DROP CONSTRAINT rf_pi_go_allowance_pkey,
      DROP CONSTRAINT rf_pi_go_allowance_w_turn_id_key,
      ADD PRIMARY KEY (w,turn_id);
  END IF;
END;
$$;

-- Keep legacy receipts, including PR15 experimental installs, at the ceiling
-- their schema actually used. ADD COLUMN with a constant fast default records
-- this for existing rows without updating them under tenant RLS. The current
-- default applies only to new rows; explicit graph admission inserts 8192.
DO $$
DECLARE
  previous_limit text;
  output_column smallint;
  old_constraint name;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='rf_pi_go_allowance'::regclass
    AND attname='reserved_output_limit' AND NOT attisdropped) THEN
    SELECT a.attnum, pg_get_expr(d.adbin,d.adrelid) INTO output_column, previous_limit
      FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid='rf_pi_go_allowance'::regclass AND a.attname='charged_output' AND NOT a.attisdropped;
    IF previous_limit IS NULL OR previous_limit NOT IN ('512','64000') THEN
      RAISE EXCEPTION 'Unsupported historical Go output budget';
    END IF;
    EXECUTE format('ALTER TABLE rf_pi_go_allowance ADD COLUMN reserved_output_limit integer NOT NULL DEFAULT %s',previous_limit);
    FOR old_constraint IN SELECT conname FROM pg_constraint
      WHERE conrelid='rf_pi_go_allowance'::regclass AND contype='c' AND output_column=ANY(conkey)
    LOOP
      EXECUTE format('ALTER TABLE rf_pi_go_allowance DROP CONSTRAINT %I',old_constraint);
    END LOOP;
    ALTER TABLE rf_pi_go_allowance
      ALTER COLUMN charged_output SET DEFAULT 512,
      ALTER COLUMN reserved_output_limit SET DEFAULT 512,
      ADD CONSTRAINT rf_pi_go_output_budget CHECK (reserved_output_limit IN (512,8192,64000) AND
        charged_output BETWEEN 1 AND reserved_output_limit AND
        (phase='settled' OR (charged_input=2048 AND charged_output=reserved_output_limit)));
  END IF;
END;
$$;
CREATE INDEX IF NOT EXISTS rf_pi_go_allowance_grant ON rf_pi_go_allowance(w,grant_id);
ALTER TABLE rf_pi_go_allowance ENABLE ROW LEVEL SECURITY;
ALTER TABLE rf_pi_go_allowance ADD COLUMN IF NOT EXISTS billing_source text CHECK (billing_source IN ('go','go-plus')),
  ADD COLUMN IF NOT EXISTS used_allowance_usd numeric CHECK (used_allowance_usd > 0 AND used_allowance_usd <= 1);
-- Upgrade the original named single-model CHECK without replacing receipts.
ALTER TABLE rf_pi_go_allowance DROP CONSTRAINT IF EXISTS rf_pi_go_allowance_model_id_check,
  ADD CONSTRAINT rf_pi_go_allowance_model_id_check CHECK (model_id IN ('deepseek-v4.1-flash','kimi-k3'));
ALTER TABLE rf_pi_go_allowance FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rf_pi_go_scope ON rf_pi_go_allowance;
CREATE POLICY rf_pi_go_scope ON rf_pi_go_allowance USING (w=current_setting('rf.workspace',true));
REVOKE ALL ON rf_pi_go_allowance FROM PUBLIC;
