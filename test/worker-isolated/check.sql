DO $$
DECLARE login text := 'rf_offline_worker'; executor text := 'rf_offline_executor';
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname IN (login,executor)
             AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit))
    OR EXISTS (SELECT FROM pg_roles WHERE rolname=executor AND rolcanlogin)
    OR EXISTS (SELECT FROM pg_auth_members WHERE member IN (login::regrole,executor::regrole) OR roleid=executor::regrole)
    OR has_database_privilege(login,'rizzforge','CREATE,TEMP') OR has_schema_privilege(login,'public','CREATE')
  THEN RAISE EXCEPTION 'unexpected login/owner authority'; END IF;
  IF EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('public','rf_offline') AND c.relkind='r'
      AND (has_any_column_privilege(login,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(login,c.oid,'DELETE,TRUNCATE,TRIGGER')))
    OR has_function_privilege(login,'rf_offline.assigned(text,text)','EXECUTE')
    OR has_any_column_privilege(executor,'rf_merge_approval','SELECT,INSERT,UPDATE')
    OR has_any_column_privilege(executor,'rf_merge_policy','SELECT,INSERT,UPDATE')
    OR has_any_column_privilege(executor,'identity_devices','SELECT,INSERT,UPDATE')
    OR has_any_column_privilege(executor,'identity_actors','SELECT,INSERT,UPDATE')
    OR has_column_privilege(executor,'rf_project','value','SELECT,UPDATE')
    OR has_column_privilege(executor,'rf_merge_intent','writer','SELECT,UPDATE')
    OR has_column_privilege(executor,'rf_merge_intent','send_at','UPDATE')
    OR has_column_privilege(executor,'rf_merge_intent','authority_digest','SELECT,UPDATE')
    OR has_column_privilege(executor,'rf_merge_intent','receipt_sha','SELECT,UPDATE')
    OR has_column_privilege(executor,'rf_merge_intent','target','SELECT,UPDATE')
    OR has_any_column_privilege(executor,'rf_merge_intent','INSERT')
    OR has_column_privilege(executor,'rf_event','value','SELECT,UPDATE')
    OR has_schema_privilege('rizzforge','rf_offline','USAGE')
    OR has_column_privilege('rizzforge','rf_merge_intent','state','UPDATE')
    OR NOT has_column_privilege('rizzforge','rf_merge_intent','state','SELECT')
    OR (SELECT relowner FROM pg_class WHERE oid='rf_merge_intent'::regclass)<>'rizzforge_admin'::regrole
  THEN RAISE EXCEPTION 'unexpected grant boundary'; END IF;

  IF (SELECT count(*) FROM rf_merge_intent WHERE w='w' AND p='p' AND (
        (id IN ('fencing','race') AND revision=2 AND state='invalidated' AND outcome='{"reason":"worker_fenced"}')
        OR (id='stale' AND revision=3 AND state='invalidated' AND outcome='{"reason":"worker_fenced"}')
        OR (id IN ('marked','stale-marked') AND revision=3 AND state='reconciling' AND outcome='{"reason":"marker_present"}'
          AND send_at=TIMESTAMPTZ '2026-01-01 00:00:00Z' AND writer='{"actorId":"1"}' AND authority_digest=repeat('a',64)
          AND receipt_sha IS NULL AND window_id='window' AND card_id='card')
        OR (id='fresh' AND revision=2 AND state='dispatching' AND outcome IS NULL)
        OR (id='already-reconciling' AND revision=3 AND state='reconciling' AND outcome IS NULL)))<>7
    OR (SELECT count(*) FROM rf_merge_intent WHERE (w,p) IN (('w','other'),('other','p')) AND revision=2 AND state='dispatching')<>2
    OR (SELECT count(*) FROM rf_merge_intent WHERE w='w' AND p='batch' AND state='invalidated' AND revision=3)<>32
    OR NOT EXISTS (SELECT FROM rf_merge_intent WHERE w='w' AND p='batch' AND id='batch-33' AND state='dispatching')
    OR NOT EXISTS (SELECT FROM rf_merge_intent WHERE w='w' AND p='rollback' AND revision=1 AND state='authorized')
  THEN RAISE EXCEPTION 'unexpected transition'; END IF;

  IF (SELECT seq FROM rf_project WHERE (w,p)=('w','p'))<>1005
    OR (SELECT seq FROM rf_project WHERE (w,p)=('w','batch'))<>32
    OR (SELECT seq FROM rf_project WHERE (w,p)=('w','rollback'))<>0
    OR (SELECT count(*) FROM rf_event e JOIN rf_merge_intent i
          ON (e.w,e.p,e.value->>'subjectId',e.value->>'subjectRevision')=(i.w,i.p,i.id,i.revision::text)
          WHERE (e.w,e.p) IN (('w','p'),('w','batch')) AND e.value->>'sequence'=e.seq::text
            AND e.value->>'type'='merge.changed')<>37
    OR EXISTS (SELECT FROM rf_event WHERE (w,p)=('w','p') AND seq<=5)
    OR NOT EXISTS (SELECT FROM rf_event WHERE (w,p)=('w','other') AND seq=1)
  THEN RAISE EXCEPTION 'unexpected event or watermark'; END IF;
END;
$$;
