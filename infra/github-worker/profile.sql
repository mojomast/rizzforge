-- Disposable sidecar candidate. Run once as the non-superuser owner of the
-- installed rizzforge tables, after the cluster operator creates rf_worker.
BEGIN;
CREATE SCHEMA rf_worker_sql;
REVOKE ALL ON SCHEMA rf_worker_sql FROM PUBLIC;
CREATE TABLE rf_worker_sql.assignment (
  login name NOT NULL, w text NOT NULL, p text NOT NULL,
  PRIMARY KEY (login, w, p)
);
CREATE TABLE rf_worker_sql.publication (
  w text NOT NULL, p text NOT NULL, id text NOT NULL, revision integer NOT NULL,
  PRIMARY KEY (w,p,id), FOREIGN KEY (w,p,id) REFERENCES public.rf_merge_intent
);

CREATE FUNCTION rf_worker_sql.in_scope(ws text, proj text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT current_setting('rf.workspace',true)=ws AND current_setting('rf.project',true)=proj
    AND EXISTS (SELECT 1 FROM rf_worker_sql.assignment s WHERE s.login=session_user AND (s.w,s.p)=(ws,proj));
$$;

CREATE FUNCTION rf_worker_sql.registration(ws text, proj text, approval text)
RETURNS TABLE (target jsonb, "approverId" text, "workerPrincipalId" text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.target,a.approver,g.worker
  FROM public.rf_merge_approval a JOIN public.rf_merge_policy g
    ON (g.w,g.p,g.repo,g.ref)=(a.w,a.p,a.target->>'repositoryId',a.target->>'targetRef')
  WHERE (a.w,a.p,a.stamp)=(ws,proj,approval) AND rf_worker_sql.in_scope(ws,proj);
$$;

CREATE FUNCTION rf_worker_sql.lock_approval(ws text, proj text, approval text)
RETURNS TABLE (target jsonb, card text, approver text, device text, reviewer_device text, reviewer_provider text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.target,a.card,a.approver,a.device,a.reviewer_device,a.reviewer_provider
  FROM public.rf_merge_approval a WHERE (a.w,a.p,a.stamp)=(ws,proj,approval)
    AND a.revoked_at IS NULL AND rf_worker_sql.in_scope(ws,proj) FOR SHARE;
$$;

CREATE FUNCTION rf_worker_sql.lock_policy(ws text, proj text, repository text, branch text, generation integer, principal text)
RETURNS TABLE (version integer, writer jsonb, checks jsonb, rules jsonb, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT g.version,g.writer,g.checks,g.rules,g.expires_at FROM public.rf_merge_policy g
  WHERE (g.w,g.p,g.repo,g.ref)=(ws,proj,repository,branch) AND g.enabled
    AND (g.version,g.worker)=(generation,principal) AND g.expires_at>clock_timestamp()
    AND rf_worker_sql.in_scope(ws,proj) FOR SHARE;
$$;

CREATE FUNCTION rf_worker_sql.lock_project(ws text, proj text) RETURNS TABLE (value jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  -- Transaction may publish below. Avoid a concurrent SHARE -> UPDATE upgrade.
  SELECT x.value FROM public.rf_project x WHERE (x.w,x.p)=(ws,proj)
    AND rf_worker_sql.in_scope(ws,proj) FOR NO KEY UPDATE;
$$;

CREATE FUNCTION rf_worker_sql.lock_identity(ws text, proj text, actor text, device text, approving boolean)
RETURNS TABLE (present integer)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT 1 FROM public.identity_actors a JOIN public.identity_devices d
    ON (d.workspace_id,d.actor_id)=(a.workspace_id,a.id)
  WHERE (a.workspace_id,a.project_id,a.id,d.id)=(ws,proj,actor,device) AND a.actor_type='human'
    AND (a.role IN ('owner','director') OR (NOT approving AND a.role='reviewer'))
    AND a.revoked_at IS NULL AND d.revoked_at IS NULL AND d.activated_at IS NOT NULL
    AND rf_worker_sql.in_scope(ws,proj) FOR SHARE OF a,d;
$$;

CREATE FUNCTION rf_worker_sql.mark_send(ws text, proj text, intent_id text, rev integer, approved_stamp text, binding jsonb)
RETURNS TABLE (marked boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  -- No raw marker/writer writes. Persist only the provisioned writer, exactly once.
  -- The calling worker still owns the full JS evidence and role checks.
  UPDATE public.rf_merge_intent i SET send_at=clock_timestamp(),writer=g.writer
  FROM public.rf_merge_policy g, public.rf_merge_approval a
  WHERE (i.w,i.p,i.id,i.revision,i.stamp)=(ws,proj,intent_id,rev,approved_stamp)
    AND rf_worker_sql.in_scope(ws,proj) AND i.state='dispatching' AND i.send_at IS NULL AND i.writer IS NULL
    AND (a.w,a.p,a.stamp,a.target,a.approver)=(i.w,i.p,i.stamp,i.target,i.approver) AND a.revoked_at IS NULL
    AND (g.w,g.p,g.repo,g.ref)=(i.w,i.p,i.target->>'repositoryId',i.target->>'targetRef')
    AND g.version=(i.target->>'policyVersion')::integer AND g.enabled AND g.worker=i.worker AND g.writer=binding
    AND clock_timestamp()<LEAST(g.expires_at,(i.target->>'expiresAt')::timestamptz)
  RETURNING true;
$$;

CREATE FUNCTION rf_worker_sql.publish(ws text, proj text, intent_id text, rev integer) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
DECLARE next_seq bigint;
BEGIN
  IF NOT rf_worker_sql.in_scope(ws,proj) THEN RETURN false; END IF;
  PERFORM 1 FROM public.rf_merge_intent i WHERE (i.w,i.p,i.id,i.revision)=(ws,proj,intent_id,rev) FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO rf_worker_sql.publication AS pub VALUES (ws,proj,intent_id,rev)
    ON CONFLICT (w,p,id) DO UPDATE SET revision=excluded.revision WHERE pub.revision<excluded.revision;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.rf_project x SET seq=x.seq+1 WHERE (x.w,x.p)=(ws,proj) RETURNING seq INTO STRICT next_seq;
  INSERT INTO public.rf_event(w,p,seq,value) VALUES (ws,proj,next_seq,jsonb_build_object(
    'schemaVersion',1,'eventId',gen_random_uuid(),'workspaceId',ws,'projectId',proj,'sequence',next_seq::text,
    'type','merge.changed','occurredAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'actorId',NULL,'subjectId',intent_id,'subjectRevision',rev,'correlationId',intent_id));
  DELETE FROM public.rf_event e WHERE (e.w,e.p)=(ws,proj) AND e.seq<=next_seq-1000;
  RETURN true;
END;
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA rf_worker_sql FROM PUBLIC;
GRANT USAGE ON SCHEMA rf_worker_sql TO rf_worker;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA rf_worker_sql TO rf_worker;

-- The GUCs alone are caller-controlled; the restrictive policy also requires
-- an operator-assigned project for the authenticated login, even on raw SQL.
CREATE POLICY worker_assignment ON public.rf_merge_intent AS RESTRICTIVE TO rf_worker
  USING (rf_worker_sql.in_scope(w,p)) WITH CHECK (rf_worker_sql.in_scope(w,p));
GRANT SELECT ON public.rf_merge_intent TO rf_worker;
GRANT INSERT (w,p,id,state,repo,pr,target,worker,approver,stamp),
  UPDATE (state,revision,claimed_at,outcome) ON public.rf_merge_intent TO rf_worker;
COMMIT;
