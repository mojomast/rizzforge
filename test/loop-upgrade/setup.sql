\echo Setting up synthetic allowance parents
SHOW server_version;
BEGIN;
CREATE SCHEMA rf_loop_upgrade;
SET search_path = rf_loop_upgrade;
SET rf.workspace = 'workspace';
-- Minimal referenced relations; the allowance table itself comes from Git.
CREATE TABLE identity_workspaces (id text PRIMARY KEY);
CREATE TABLE rf_project (w text, p text, PRIMARY KEY (w,p));
INSERT INTO identity_workspaces VALUES ('workspace');
INSERT INTO rf_project VALUES ('workspace','project');
