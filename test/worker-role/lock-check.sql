BEGIN;
SET LOCAL rf.workspace='ws'; SET LOCAL rf.project='project';
SET LOCAL lock_timeout='150ms';
DO $$
DECLARE q text;
BEGIN
  FOREACH q IN ARRAY ARRAY[
    $q$UPDATE rf_merge_approval SET revoked_at=clock_timestamp() WHERE w='ws' AND p='project' AND stamp='stamp-5'$q$,
    $q$UPDATE rf_merge_policy SET enabled=false WHERE w='ws' AND p='project'$q$,
    $q$UPDATE rf_project SET value='{}' WHERE w='ws' AND p='project'$q$,
    $q$UPDATE identity_actors SET role='agent' WHERE id='project-reviewer'$q$,
    $q$UPDATE identity_devices SET revoked_at=clock_timestamp() WHERE id='project-reviewer-device'$q$
  ] LOOP
    BEGIN
      EXECUTE q;
      RAISE EXCEPTION 'Expected worker transaction to block %',q;
    EXCEPTION WHEN lock_not_available THEN NULL;
    END;
  END LOOP;
END;
$$;
ROLLBACK;
\echo Provisioner: approval, policy, project, actor, and device updates blocked while worker gate transaction was open.
