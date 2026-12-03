-- Insert synthetic records via the production database and its actual RLS.
BEGIN;
INSERT INTO identity_workspaces(id,name) VALUES ('synthetic-w','Fixture'),('other-w','Sibling');
INSERT INTO identity_projects(id,workspace_id,name) VALUES
  ('synthetic-p','synthetic-w','Fixture'),('other-p','synthetic-w','Sibling'),('foreign-p','other-w','Sibling'),
  ('empty-p','synthetic-w','Empty');
SET LOCAL rf.workspace = 'synthetic-w';
SET LOCAL rf.project = 'synthetic-p';
INSERT INTO rf_project(w,p) VALUES ('synthetic-w','synthetic-p');
INSERT INTO rf_pi_chat_turn(w,p,id,actor,device,role,session_hash,actor_generation,device_generation,
  correlation_id,deadline,config_revision,model_id,profile,source_ids,interview_binding,prompt,go_grant_id)
VALUES ('synthetic-w','synthetic-p','00000000-0000-4000-8000-000000000006','fixture-actor','fixture-device',
 'contributor',repeat('a',64),1,1,'fixture-correlation',now()+interval '1 hour',1,'deepseek-v4.1-flash',
 '["fixture-profile",1,null,"opencode-go","deepseek-v4.1-flash"]','["SOURCE_SENTINEL"]','[null,null]',
 'PROMPT_SENTINEL','g-one');
INSERT INTO rf_pi_go_allowance(w,p,turn_id,grant_id,profile_id,profile_revision,config_revision,provider_id,
  model_id,source_ids,created_at,phase,busy_until,charged_input,charged_output,billing_source,used_allowance_usd)
SELECT 'synthetic-w','synthetic-p',('00000000-0000-4000-8000-00000000000' || i)::uuid,g,
 'fixture-profile',1,1,'opencode-go','deepseek-v4.1-flash','["SOURCE_SENTINEL"]',
 now()-interval '4 minutes',phase,CASE WHEN phase='uncertain' THEN now()+make_interval(secs=>busy) END,
 input,output,billing,allowance
FROM (VALUES (1,'g-one','reserved',0,2048,512,NULL,NULL::numeric),
 (2,'g-one','settled',0,20,30,'go',0.00000000000000000000101),
 (3,'g-two','settled',0,25,35,NULL,NULL),
 (4,'g-one','uncertain',-200,2048,512,NULL,NULL),
 (5,'g-one','uncertain',-200,2048,512,NULL,NULL),
 (6,'g-one','uncertain',-200,2048,512,NULL,NULL),
 (7,'g-two','uncertain',2000,2048,512,NULL,NULL)) AS v(i,g,phase,busy,input,output,billing,allowance);
SET LOCAL rf.project = 'other-p';
INSERT INTO rf_project(w,p) VALUES ('synthetic-w','other-p');
INSERT INTO rf_pi_go_allowance(w,p,turn_id,grant_id,profile_id,profile_revision,config_revision,provider_id,model_id,source_ids)
VALUES ('synthetic-w','other-p','00000000-0000-4000-8000-000000000008','other-project-grant','fixture-profile',1,1,
 'opencode-go','deepseek-v4.1-flash','[]');
SET LOCAL rf.workspace = 'other-w';
SET LOCAL rf.project = 'foreign-p';
INSERT INTO rf_project(w,p) VALUES ('other-w','foreign-p');
INSERT INTO rf_pi_go_allowance(w,p,turn_id,grant_id,profile_id,profile_revision,config_revision,provider_id,model_id,source_ids)
VALUES ('other-w','foreign-p','00000000-0000-4000-8000-000000000009','other-workspace-grant','fixture-profile',1,1,
 'opencode-go','deepseek-v4.1-flash','[]');
COMMIT;
