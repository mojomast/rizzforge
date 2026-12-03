-- Private worker inputs. No grants to the HTTP role. Neither a browser's
-- evidence JSON nor a project fixture may provision provider attestations.
CREATE TABLE IF NOT EXISTS rf_merge_policy (
  w text NOT NULL, p text NOT NULL, repo text NOT NULL, ref text NOT NULL,
  version integer NOT NULL CHECK (version>0), worker text NOT NULL,
  writer jsonb NOT NULL, checks jsonb NOT NULL, rules jsonb NOT NULL,
  expires_at timestamptz NOT NULL, enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY(w,p,repo,ref)
);
CREATE TABLE IF NOT EXISTS rf_merge_approval (
  w text NOT NULL, p text NOT NULL, stamp text NOT NULL, target jsonb NOT NULL,
  card text NOT NULL, approver text NOT NULL, device text NOT NULL,
  reviewer_device text NOT NULL, reviewer_provider text NOT NULL,
  revoked_at timestamptz, PRIMARY KEY(w,p,stamp)
);
-- A one-use approval cannot be registered again after a terminal outcome.
ALTER TABLE rf_merge_approval ADD COLUMN IF NOT EXISTS device_signature text;
CREATE UNIQUE INDEX IF NOT EXISTS rf_merge_stamp_once ON rf_merge_intent(w,p,stamp);

-- Nullable on upgrade: never infer historical attribution from current state.
ALTER TABLE rf_merge_intent ADD COLUMN IF NOT EXISTS window_id text,
  ADD COLUMN IF NOT EXISTS card_id text, ADD COLUMN IF NOT EXISTS receipt_sha text;
CREATE INDEX IF NOT EXISTS rf_merge_window ON rf_merge_intent(w,p,window_id) WHERE window_id IS NOT NULL;
