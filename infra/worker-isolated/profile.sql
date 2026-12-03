-- Install once as the trusted operator, after production startup migrations.
-- No changes to grants for rizzforge or rizzforge_admin.
BEGIN;
CREATE ROLE rf_offline_worker LOGIN NOINHERIT CONNECTION LIMIT 4 PASSWORD NULL;
CREATE ROLE rf_offline_executor NOLOGIN NOINHERIT;
GRANT CONNECT ON DATABASE rizzforge TO rf_offline_worker;

CREATE SCHEMA rf_offline;
REVOKE ALL ON SCHEMA rf_offline FROM PUBLIC;
GRANT USAGE ON SCHEMA rf_offline TO rf_offline_worker, rf_offline_executor;

CREATE TABLE rf_offline.assignment (
  login name NOT NULL CHECK (login = 'rf_offline_worker'),
  w text NOT NULL, p text NOT NULL,
  PRIMARY KEY (login,w,p),
  FOREIGN KEY (w,p) REFERENCES public.rf_project ON DELETE CASCADE
);
GRANT SELECT (login,w,p) ON rf_offline.assignment TO rf_offline_executor;

-- Compound with the existing permissive workspace/project RLS policies.
-- session_user is authenticated by peer and does not change in a definer.
CREATE FUNCTION rf_offline.assigned(ws text, proj text) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM rf_offline.assignment a WHERE (a.login,a.w,a.p)=(session_user,ws,proj));
$$;
CREATE POLICY offline_assignment ON public.rf_merge_intent AS RESTRICTIVE TO rf_offline_executor
  USING (rf_offline.assigned(w,p)) WITH CHECK (rf_offline.assigned(w,p));
CREATE POLICY offline_assignment ON public.rf_project AS RESTRICTIVE TO rf_offline_executor
  USING (rf_offline.assigned(w,p)) WITH CHECK (rf_offline.assigned(w,p));
CREATE POLICY offline_assignment ON public.rf_event AS RESTRICTIVE TO rf_offline_executor
  USING (rf_offline.assigned(w,p)) WITH CHECK (rf_offline.assigned(w,p));

-- The login gets no table privileges. The sealed function owner gets only
-- these columns and DELETE for scoped event retention (no columnwise DELETE).
GRANT SELECT (w,p,id,state,revision,claimed_at,send_at), UPDATE (state,revision,outcome)
  ON public.rf_merge_intent TO rf_offline_executor;
GRANT SELECT (w,p,seq), UPDATE (seq) ON public.rf_project TO rf_offline_executor;
GRANT SELECT (w,p,seq), INSERT (w,p,seq,value), DELETE ON public.rf_event TO rf_offline_executor;

CREATE FUNCTION rf_offline.recovery_candidates(ws text, proj text)
RETURNS TABLE (id text, revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET row_security = on SET rf.workspace = '' SET rf.project = ''
AS $$
BEGIN
  IF NOT rf_offline.assigned(ws,proj) THEN RETURN; END IF;
  PERFORM set_config('rf.workspace',ws,true), set_config('rf.project',proj,true);
  RETURN QUERY SELECT i.id,i.revision FROM public.rf_merge_intent i
    WHERE (i.w,i.p)=(ws,proj) AND i.state='dispatching'
    AND i.claimed_at < clock_timestamp()-interval '2 minutes'
    ORDER BY i.claimed_at,i.id LIMIT 32;
END;
$$;

CREATE FUNCTION rf_offline.fence(ws text, proj text, intent_id text, expected integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
SET row_security = on SET rf.workspace = '' SET rf.project = ''
AS $$
DECLARE
  next_state text;
  next_rev integer;
  next_seq bigint;
BEGIN
  IF NOT rf_offline.assigned(ws,proj) THEN RETURN NULL; END IF;
  PERFORM set_config('rf.workspace',ws,true), set_config('rf.project',proj,true);

  -- One guarded UPDATE acquires the row lock and rechecks state/revision
  -- on concurrent changes. A durable marker makes the outcome uncertain;
  -- keep the unique live reservation, do not touch the marker or writer.
  UPDATE public.rf_merge_intent i SET revision=i.revision+1,
    state=CASE WHEN i.send_at IS NULL THEN 'invalidated' ELSE 'reconciling' END,
    outcome=jsonb_build_object('reason',CASE WHEN i.send_at IS NULL THEN 'worker_fenced' ELSE 'marker_present' END)
    WHERE (i.w,i.p,i.id,i.revision)=(ws,proj,intent_id,expected)
      AND i.state IN ('authorized','dispatching')
    RETURNING i.state,i.revision INTO next_state,next_rev;
  IF NOT FOUND THEN RETURN NULL; END IF;

  UPDATE public.rf_project x SET seq=x.seq+1 WHERE (x.w,x.p)=(ws,proj) RETURNING x.seq INTO STRICT next_seq;
  INSERT INTO public.rf_event(w,p,seq,value) VALUES (ws,proj,next_seq,jsonb_build_object(
    'schemaVersion',1,'eventId',gen_random_uuid(),'workspaceId',ws,'projectId',proj,'sequence',next_seq::text,
    'type','merge.changed','occurredAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'actorId',NULL,'subjectId',intent_id,'subjectRevision',next_rev,'correlationId',intent_id));
  DELETE FROM public.rf_event e WHERE (e.w,e.p)=(ws,proj) AND e.seq<=next_seq-1000;
  RETURN next_state;
END;
$$;

ALTER FUNCTION rf_offline.fence(text,text,text,integer) OWNER TO rf_offline_executor;
ALTER FUNCTION rf_offline.recovery_candidates(text,text) OWNER TO rf_offline_executor;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rf_offline FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rf_offline.assigned(text,text) TO rf_offline_executor;
GRANT EXECUTE ON FUNCTION rf_offline.fence(text,text,text,integer), rf_offline.recovery_candidates(text,text)
  TO rf_offline_worker;
COMMIT;
