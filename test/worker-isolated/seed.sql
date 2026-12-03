-- Only synthetic recovery inputs; no provider policy, approval or token seeded.
INSERT INTO rf_project(w,p,seq) VALUES
  ('w','p',1000), ('w','other',1), ('other','p',1), ('w','batch',0), ('w','rollback',0);
INSERT INTO rf_offline.assignment VALUES
  ('rf_offline_worker','w','p'), ('rf_offline_worker','w','batch'), ('rf_offline_worker','w','rollback');

INSERT INTO rf_event(w,p,seq,value) VALUES
  ('w','p',1,'{}'), ('w','p',2,'{}'), ('w','other',1,'{}'), ('w','rollback',1,'{}');

INSERT INTO rf_merge_intent(w,p,id,revision,state,repo,pr,target,worker,approver,stamp,claimed_at,send_at,writer,authority_digest,window_id,card_id)
SELECT w,p,id,revision,state,'fixture-repo',pr,'{}','fixture-worker','fixture-owner','stamp-'||id,
  clock_timestamp()-age,CASE WHEN marked THEN TIMESTAMPTZ '2026-01-01 00:00:00Z' END,
  CASE WHEN marked THEN '{"actorId":"1"}'::jsonb END,CASE WHEN marked THEN repeat('a',64) END,'window','card'
FROM (VALUES
  ('w','p','fencing',1,'authorized',1,NULL::interval,false),
  ('w','p','marked',2,'dispatching',2,INTERVAL '3 minutes',true),
  ('w','p','stale',2,'dispatching',3,INTERVAL '5 minutes',false),
  ('w','p','stale-marked',2,'dispatching',4,INTERVAL '4 minutes',true),
  ('w','p','fresh',2,'dispatching',5,INTERVAL '0 seconds',false),
  ('w','p','already-reconciling',3,'reconciling',6,INTERVAL '3 minutes',true),
  ('w','p','race',1,'authorized',7,NULL,false),
  ('w','other','fencing',2,'dispatching',8,INTERVAL '9 minutes',false),
  ('other','p','fencing',2,'dispatching',9,INTERVAL '9 minutes',false),
  ('w','rollback','fencing',1,'authorized',10,NULL,false)
) AS f(w,p,id,revision,state,pr,age,marked);

INSERT INTO rf_merge_intent(w,p,id,revision,state,repo,pr,target,worker,approver,stamp,claimed_at)
SELECT 'w','batch','batch-'||n,2,'dispatching','fixture-batch',n,'{}','fixture-worker','fixture-owner',
  'stamp-batch-'||n, clock_timestamp()-interval '5 minutes'+n*interval '1 second' FROM generate_series(1,33) n;
