-- Active work only. The public terminal projection is the conversation turn.
CREATE TABLE IF NOT EXISTS rf_pi_chat_turn (
  w text NOT NULL,
  p text NOT NULL,
  id uuid NOT NULL,
  actor text NOT NULL,
  device text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','director','contributor')),
  session_hash text NOT NULL CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  owner_generation bigint,
  actor_generation bigint NOT NULL,
  device_generation bigint NOT NULL,
  correlation_id text NOT NULL,
  deadline timestamptz NOT NULL,
  config_revision bigint NOT NULL,
  model_id text NOT NULL,
  profile jsonb,
  interview_binding jsonb NOT NULL,
  source_ids jsonb NOT NULL,
  prompt text,
  fence uuid,
  permitted boolean NOT NULL DEFAULT false,
  PRIMARY KEY(w,p,id),
  UNIQUE(w,p),
  FOREIGN KEY(w,p) REFERENCES rf_project(w,p),
  CHECK ((role='owner')=(owner_generation IS NOT NULL)),
  CHECK (NOT permitted OR fence IS NOT NULL),
  CHECK ((prompt IS NOT NULL)=(profile IS NOT NULL AND fence IS NULL))
);

-- Demo turns need no model prompt. Keep only the bounded, recognized request
-- until settlement; older queued demo turns safely have no suggestion.
ALTER TABLE rf_pi_chat_turn ADD COLUMN IF NOT EXISTS demo_canvas_request text
  CHECK (demo_canvas_request IS NULL OR (profile IS NULL AND char_length(demo_canvas_request) BETWEEN 1 AND 1200));

ALTER TABLE rf_pi_chat_turn ADD COLUMN IF NOT EXISTS go_grant_id text;
-- Both previous previews auto-named a single-model constraint. Preserve
-- in-flight turns on upgrade. The database enforces the immutable profile
-- binding; the settings, worker and broker validate the exact catalog pair.
DO $$ DECLARE old_check record; BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='rf_pi_chat_turn'::regclass AND conname='rf_pi_chat_go_binding_v2') THEN
    ALTER TABLE rf_pi_chat_turn ADD CONSTRAINT rf_pi_chat_go_binding_v2 CHECK (go_grant_id IS NULL OR
      (profile IS NOT NULL AND (profile->>3='opencode-go' AND profile->>4=model_id) IS TRUE));
    FOR old_check IN SELECT conname FROM pg_constraint
      WHERE conrelid='rf_pi_chat_turn'::regclass AND contype='c'
        AND pg_get_expr(conbin,conrelid) LIKE '%go_grant_id IS NULL%'
        AND (pg_get_expr(conbin,conrelid) LIKE '%model_id = ''kimi-k3''%' OR
             pg_get_expr(conbin,conrelid) LIKE '%model_id = ''deepseek-v4.1-flash''%')
    LOOP EXECUTE format('ALTER TABLE rf_pi_chat_turn DROP CONSTRAINT %I',old_check.conname); END LOOP;
  END IF;
END $$;

-- Store the source CAS references and digest, not a second copy of the excerpts.
ALTER TABLE rf_pi_chat_turn ADD COLUMN IF NOT EXISTS plan_binding jsonb
  CHECK (plan_binding IS NULL OR (go_grant_id IS NOT NULL AND role='owner'));

CREATE TABLE IF NOT EXISTS rf_pi_chat_locator (
  w text NOT NULL,
  p text NOT NULL,
  id uuid NOT NULL,
  running boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(w,p,id),
  FOREIGN KEY(w,p,id) REFERENCES rf_pi_chat_turn(w,p,id) ON DELETE CASCADE
);

ALTER TABLE rf_pi_chat_turn ENABLE ROW LEVEL SECURITY;
ALTER TABLE rf_pi_chat_turn FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rf_pi_chat_scope ON rf_pi_chat_turn;
CREATE POLICY rf_pi_chat_scope ON rf_pi_chat_turn USING (w=current_setting('rf.workspace',true) AND p=current_setting('rf.project',true));
ALTER TABLE rf_pi_chat_locator ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rf_pi_chat_scope ON rf_pi_chat_locator;
CREATE POLICY rf_pi_chat_scope ON rf_pi_chat_locator USING (w=current_setting('rf.workspace',true) AND p=current_setting('rf.project',true));
REVOKE ALL ON rf_pi_chat_turn,rf_pi_chat_locator FROM PUBLIC;

-- Bounded scheduler addresses only; the runtime must scope each lookup.
CREATE OR REPLACE FUNCTION rf_pi_chat_candidates() RETURNS TABLE(w text,p text,id uuid,running boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT l.w,l.p,l.id,l.running FROM public.rf_pi_chat_locator l
  ORDER BY l.running DESC,l.created_at,l.id LIMIT 64
$$;
REVOKE ALL ON FUNCTION rf_pi_chat_candidates() FROM PUBLIC;
