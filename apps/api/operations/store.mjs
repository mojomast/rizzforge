// PostgreSQL persistence for observed operations. All queries run inside a
// workspace/project-scoped transaction (RLS via rf.workspace / rf.project).

import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { validateConfig, repositoryList, trackedBranch } from './config.mjs';
import { sha256, canonicalize, iso } from './evidence.mjs';

export class OperationsError extends Error {
  constructor(code, status = 400) {
    super(code);
    this.name = 'OperationsError';
    this.status = status;
    this.code = code;
  }
}

export async function initOperationsSchema(pool, migrations = pool) {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  const client = await migrations.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(1938483827, 9)');
    await client.query(schema);
    if (migrations !== pool) {
      const { rows } = await pool.query('SELECT current_user AS role');
      const role = rows[0]?.role;
      if (!role) throw new Error('runtime role unavailable');
      const { rows: quotedRows } = await client.query('SELECT quote_ident($1) AS grantee', [role]);
      const grantee = quotedRows[0].grantee;
      await client.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON
        ops_config, ops_repositories, ops_sync_state, ops_sync_runs, ops_sync_requests,
        ops_records, ops_documents, ops_branches, ops_commits, ops_pull_requests, ops_comments,
        ops_releases, ops_tags, ops_checks, ops_entities, ops_events, ops_findings,
        ops_finding_events, ops_identity_corrections, ops_snapshots, ops_sync_pages, ops_view_state, ops_change_log, ops_agent_role_bindings,
        ops_hydration_projections, ops_hydration_state, ops_hydration_snapshots, ops_hydration_adoptions TO ${grantee}`);
      await client.query(`GRANT USAGE, SELECT ON SEQUENCE
        ops_sync_runs_id_seq, ops_sync_requests_id_seq, ops_finding_events_id_seq, ops_change_log_seq_seq TO ${grantee}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function resolveProject(pool, { projectId, projectName } = {}) {
  const { rows } = await pool.query('SELECT id, workspace_id, name FROM identity_projects ORDER BY id');
  if (projectId) {
    const found = rows.find((row) => row.id === projectId);
    if (!found) throw new OperationsError('project_not_found', 404);
    return { projectId: found.id, workspaceId: found.workspace_id, projectName: found.name };
  }
  if (rows.length === 1) return { projectId: rows[0].id, workspaceId: rows[0].workspace_id, projectName: rows[0].name };
  if (projectName) {
    const found = rows.find((row) => row.name === projectName);
    if (found) return { projectId: found.id, workspaceId: found.workspace_id, projectName: found.name };
  }
  throw new OperationsError(rows.length ? 'project_id_required' : 'no_project_configured', 409);
}

export async function withOpsScope(pool, { workspaceId, projectId }, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'");
    await client.query("SELECT set_config('rf.workspace',$1,true), set_config('rf.project',$2,true)", [workspaceId, projectId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ---------- configuration & repositories ----------

export async function saveProjectConfig(client, { workspaceId, projectId }, rawConfig) {
  const config = validateConfig(rawConfig);
  await client.query(`INSERT INTO ops_config (w,p,config) VALUES ($1,$2,$3)
    ON CONFLICT (w,p) DO UPDATE SET config=EXCLUDED.config, updated_at=clock_timestamp()`,
  [workspaceId, projectId, JSON.stringify(config)]);
  for (const repo of repositoryList(config)) {
    await client.query(`INSERT INTO ops_repositories (w,p,id,provider,owner_name,repo_name,alias,default_branch,html_url)
      VALUES ($1,$2,$3,'github',$4,$5,$6,$7,$8)
      ON CONFLICT (w,p,id) DO UPDATE SET owner_name=EXCLUDED.owner_name, repo_name=EXCLUDED.repo_name,
        alias=EXCLUDED.alias, default_branch=EXCLUDED.default_branch, html_url=EXCLUDED.html_url, updated_at=clock_timestamp()`,
    [workspaceId, projectId, repo.id, repo.owner, repo.name, repo.alias, repo.defaultBranch, repo.htmlUrl]);
  }
  return config;
}

export async function loadConfig(client, w, p) {
  const { rows } = await client.query('SELECT config FROM ops_config WHERE w=$1 AND p=$2', [w, p]);
  return rows[0]?.config || null;
}

export async function listRepositories(client, w, p) {
  const { rows } = await client.query('SELECT * FROM ops_repositories WHERE w=$1 AND p=$2 ORDER BY id', [w, p]);
  return rows.map(repositoryRow);
}

function repositoryRow(row) {
  return {
    id: row.id, provider: row.provider, owner: row.owner_name, name: row.repo_name, alias: row.alias,
    fullName: row.id, defaultBranch: row.default_branch, htmlUrl: row.html_url,
    remoteId: row.remote_id ? String(row.remote_id) : null, metadata: row.metadata || {},
    lastSyncedAt: iso(row.last_synced_at), lastFullSyncAt: iso(row.last_full_sync_at),
    syncStatus: row.sync_status, lastError: row.last_error,
  };
}

export async function updateRepositoryStatus(client, w, p, repoId, patch = {}) {
  const fields = [];
  const values = [w, p, repoId];
  const add = (column, value) => { if (value !== undefined) { values.push(value); fields.push(`${column}=$${values.length}`); } };
  add('sync_status', patch.syncStatus);
  add('last_error', patch.lastError);
  add('last_synced_at', patch.lastSyncedAt);
  add('last_full_sync_at', patch.lastFullSyncAt);
  if (patch.metadata) { values.push(JSON.stringify(patch.metadata)); fields.push(`metadata=COALESCE(metadata,'{}'::jsonb)||$${values.length}::jsonb`); }
  if (patch.remoteId) add('remote_id', patch.remoteId);
  if (!fields.length) return;
  await client.query(`UPDATE ops_repositories SET ${fields.join(', ')}, updated_at=clock_timestamp() WHERE w=$1 AND p=$2 AND id=$3`, values);
}

// ---------- sync state ----------

export async function getSyncStates(client, w, p, repoId) {
  const { rows } = await client.query('SELECT * FROM ops_sync_state WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId]);
  return new Map(rows.map((row) => [row.source_key, row]));
}

export async function setSyncState(client, w, p, repoId, state) {
  const { sourceKey, sourceType } = state;
  const { rows } = await client.query('SELECT * FROM ops_sync_state WHERE w=$1 AND p=$2 AND repo_id=$3 AND source_key=$4', [w, p, repoId, sourceKey]);
  const prior = rows[0] || null;
  const lastAttemptAt = state.lastAttemptAt ?? new Date().toISOString();
  const lastSuccessAt = state.lastSuccessAt !== undefined ? state.lastSuccessAt : (state.status === 'ok' ? lastAttemptAt : prior?.last_success_at || null);
  const lastConditionalAt = state.lastConditionalAt !== undefined ? state.lastConditionalAt : (state.status === 'not_modified' ? lastAttemptAt : prior?.last_conditional_at || null);
  const lastChangedAt = state.lastChangedAt !== undefined ? state.lastChangedAt : (state.status === 'ok' ? lastAttemptAt : prior?.last_changed_at || null);
  const value = {
    cursor: state.cursor !== undefined ? state.cursor : prior?.cursor ?? null,
    etag: state.etag !== undefined ? state.etag : prior?.etag ?? null,
    last_modified: state.lastModified !== undefined ? state.lastModified : prior?.last_modified ?? null,
    last_attempt_at: lastAttemptAt,
    last_success_at: lastSuccessAt,
    last_conditional_at: lastConditionalAt,
    last_changed_at: lastChangedAt,
    status: state.status || 'pending',
    error_code: state.errorCode !== undefined ? state.errorCode : null,
    items_seen: state.itemsSeen !== undefined ? Number(state.itemsSeen) : prior?.items_seen ?? 0,
    rate_limit_remaining: state.rateLimitRemaining !== undefined ? state.rateLimitRemaining : prior?.rate_limit_remaining ?? null,
    rate_limit_reset_at: state.rateLimitResetAt !== undefined ? state.rateLimitResetAt : prior?.rate_limit_reset_at ?? null,
    details: JSON.stringify(state.details !== undefined ? state.details : prior?.details ?? {}),
  };
  await client.query(`INSERT INTO ops_sync_state (w,p,repo_id,source_key,source_type,cursor,etag,last_modified,last_attempt_at,last_success_at,last_conditional_at,last_changed_at,status,error_code,items_seen,rate_limit_remaining,rate_limit_reset_at,details)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
    ON CONFLICT (w,p,repo_id,source_key) DO UPDATE SET source_type=EXCLUDED.source_type, cursor=EXCLUDED.cursor,
      etag=EXCLUDED.etag, last_modified=EXCLUDED.last_modified, last_attempt_at=EXCLUDED.last_attempt_at,
      last_success_at=EXCLUDED.last_success_at, last_conditional_at=EXCLUDED.last_conditional_at,
      last_changed_at=EXCLUDED.last_changed_at, status=EXCLUDED.status, error_code=EXCLUDED.error_code,
      items_seen=EXCLUDED.items_seen, rate_limit_remaining=EXCLUDED.rate_limit_remaining,
      rate_limit_reset_at=EXCLUDED.rate_limit_reset_at, details=EXCLUDED.details`,
  [w, p, repoId, sourceKey, sourceType, value.cursor, value.etag, value.last_modified, value.last_attempt_at,
    value.last_success_at, value.last_conditional_at, value.last_changed_at, value.status, value.error_code, value.items_seen, value.rate_limit_remaining,
    value.rate_limit_reset_at, value.details]);
  return value;
}

export async function startSyncRun(client, w, p, { repoId, trigger, mode }) {
  const { rows } = await client.query(`INSERT INTO ops_sync_runs (w,p,repo_id,trigger,mode,status)
    VALUES ($1,$2,$3,$4,$5,'running') RETURNING id`, [w, p, repoId, trigger, mode]);
  return String(rows[0].id);
}

export async function finishSyncRun(client, w, p, id, { status, summary }) {
  await client.query(`UPDATE ops_sync_runs SET status=$4, finished_at=clock_timestamp(), summary=$5
    WHERE w=$1 AND p=$2 AND id=$3`, [w, p, id, status, JSON.stringify(summary || {})]);
}

export async function listSyncRequests(client, w, p, limit = 10) {
  const { rows } = await client.query(`SELECT * FROM ops_sync_requests WHERE w=$1 AND p=$2 AND processed_at IS NULL
    ORDER BY requested_at LIMIT $3`, [w, p, limit]);
  return rows;
}

export async function markSyncRequestProcessed(client, w, p, id) {
  await client.query('UPDATE ops_sync_requests SET processed_at=clock_timestamp() WHERE w=$1 AND p=$2 AND id=$3', [w, p, id]);
}

// ---------- raw evidence upserts ----------

export async function upsertRecord(client, w, p, record) {
  const contentHash = record.contentHash || sha256(record.body ?? {});
  const observedAt = record.observedAt || new Date().toISOString();
  await client.query(`INSERT INTO ops_records (w,p,repo_id,source_type,source_id,source_key,source_url,revision,source_timestamp,first_observed_at,observed_at,extraction_method,confidence,content_hash,body,provenance)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
    ON CONFLICT (w,p,repo_id,source_type,source_id) DO UPDATE SET
      source_key=EXCLUDED.source_key, source_url=EXCLUDED.source_url, revision=EXCLUDED.revision,
      source_timestamp=COALESCE(EXCLUDED.source_timestamp, ops_records.source_timestamp),
      observed_at=EXCLUDED.observed_at, extraction_method=EXCLUDED.extraction_method,
      confidence=EXCLUDED.confidence, content_hash=EXCLUDED.content_hash, deleted_at=NULL,
      body=EXCLUDED.body, provenance=EXCLUDED.provenance`,
  [w, p, record.repoId, record.sourceType, record.sourceId, record.sourceKey, record.sourceUrl || null,
    record.revision || null, record.sourceTimestamp || null, observedAt, observedAt,
    record.extractionMethod || 'github_rest_read', record.confidence || 'confirmed', contentHash,
    JSON.stringify(record.body ?? {}), JSON.stringify(record.provenance ?? {})]);
}

export async function upsertBranches(client, w, p, repoId, branches) {
  for (const branch of branches) {
    await client.query(`INSERT INTO ops_branches (w,p,repo_id,name,head_sha,protected,observed_at)
      VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())
      ON CONFLICT (w,p,repo_id,name) DO UPDATE SET head_sha=EXCLUDED.head_sha, protected=EXCLUDED.protected, observed_at=clock_timestamp()`,
    [w, p, repoId, branch.name, branch.headSha, branch.protected === true]);
  }
  if (branches.length) {
    await client.query(`DELETE FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3 AND NOT (name = ANY($4::text[]))`,
      [w, p, repoId, branches.map((branch) => branch.name)]);
  }
}

export async function upsertCommit(client, w, p, repoId, commit) {
  await client.query(`INSERT INTO ops_commits (w,p,repo_id,sha,tree_sha,parents,message,author_name,author_login,authored_at,committed_at,html_url,files,files_complete,observed_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,clock_timestamp())
    ON CONFLICT (w,p,repo_id,sha) DO UPDATE SET
      tree_sha=COALESCE(EXCLUDED.tree_sha, ops_commits.tree_sha),
      parents=CASE WHEN cardinality(EXCLUDED.parents)>0 THEN EXCLUDED.parents ELSE ops_commits.parents END,
      message=CASE WHEN EXCLUDED.message<>'' THEN EXCLUDED.message ELSE ops_commits.message END,
      author_name=COALESCE(EXCLUDED.author_name, ops_commits.author_name),
      author_login=COALESCE(EXCLUDED.author_login, ops_commits.author_login),
      authored_at=COALESCE(EXCLUDED.authored_at, ops_commits.authored_at),
      committed_at=COALESCE(EXCLUDED.committed_at, ops_commits.committed_at),
      html_url=COALESCE(EXCLUDED.html_url, ops_commits.html_url),
      files=CASE WHEN jsonb_array_length(EXCLUDED.files)>0 THEN EXCLUDED.files ELSE ops_commits.files END,
      files_complete=ops_commits.files_complete OR EXCLUDED.files_complete,
      observed_at=clock_timestamp()`,
  [w, p, repoId, commit.sha, commit.treeSha || null, commit.parents || [], commit.message || '',
    commit.authorName || null, commit.authorLogin || null, commit.authoredAt || null, commit.committedAt || null,
    commit.htmlUrl || null, JSON.stringify(commit.files || []), commit.filesComplete === true]);
  await upsertRecord(client, w, p, {
    repoId, sourceType: 'commit', sourceId: commit.sha, sourceKey: `commit:${commit.sha}`,
    sourceUrl: commit.htmlUrl || null, revision: commit.sha, sourceTimestamp: commit.committedAt || null,
    body: { sha: commit.sha, treeSha: commit.treeSha, parents: commit.parents || [], message: commit.message || '', files: commit.files || [] },
    provenance: { repository: repoId, source: 'github_rest_commits' },
  });
}

export async function upsertPull(client, w, p, repoId, pull) {
  await client.query(`INSERT INTO ops_pull_requests (w,p,repo_id,number,title,state,draft,merged,merged_at,closed_at,base_ref,base_sha,head_ref,head_sha,author_login,merged_by,merge_commit_sha,created_at,updated_at,body,html_url,files,files_sha,commits,raw,observed_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,clock_timestamp())
    ON CONFLICT (w,p,repo_id,number) DO UPDATE SET
      title=EXCLUDED.title, state=EXCLUDED.state, draft=EXCLUDED.draft, merged=EXCLUDED.merged,
      merged_at=EXCLUDED.merged_at, closed_at=EXCLUDED.closed_at, base_ref=EXCLUDED.base_ref, base_sha=EXCLUDED.base_sha,
      head_ref=EXCLUDED.head_ref, head_sha=EXCLUDED.head_sha, author_login=EXCLUDED.author_login, merged_by=EXCLUDED.merged_by,
      merge_commit_sha=EXCLUDED.merge_commit_sha, created_at=EXCLUDED.created_at, updated_at=EXCLUDED.updated_at,
      body=EXCLUDED.body, html_url=EXCLUDED.html_url,
      files=CASE WHEN jsonb_array_length(EXCLUDED.files)>0 THEN EXCLUDED.files ELSE ops_pull_requests.files END,
      files_sha=COALESCE(EXCLUDED.files_sha, ops_pull_requests.files_sha),
      commits=CASE WHEN jsonb_array_length(EXCLUDED.commits)>0 THEN EXCLUDED.commits ELSE ops_pull_requests.commits END,
      raw=EXCLUDED.raw, observed_at=clock_timestamp()`,
  [w, p, repoId, pull.number, pull.title, pull.state, pull.draft === true, pull.merged === true,
    pull.mergedAt || null, pull.closedAt || null, pull.baseRef || null, pull.baseSha || null, pull.headRef || null,
    pull.headSha || null, pull.authorLogin || null, pull.mergedBy || null, pull.mergeCommitSha || null,
    pull.createdAt || null, pull.updatedAt || null, pull.body || '', pull.htmlUrl || null,
    JSON.stringify(pull.files || []), pull.filesSha || null, JSON.stringify(pull.commits || []), JSON.stringify(pull.raw || {})]);
  await upsertRecord(client, w, p, {
    repoId, sourceType: 'pull_request', sourceId: `pull:${pull.number}`, sourceKey: `pull:${pull.number}`,
    sourceUrl: pull.htmlUrl || null, revision: pull.headSha || null, sourceTimestamp: pull.createdAt || null,
    body: { number: pull.number, title: pull.title, state: pull.state, headRef: pull.headRef, headSha: pull.headSha, baseRef: pull.baseRef, authorLogin: pull.authorLogin, body: pull.body, files: pull.files || [] },
    provenance: { repository: repoId, source: 'github_rest_pulls' },
  });
}

export async function updatePullFiles(client, w, p, repoId, number, headSha, files) {
  await client.query(`UPDATE ops_pull_requests SET files=$5, files_sha=$6, observed_at=clock_timestamp()
    WHERE w=$1 AND p=$2 AND repo_id=$3 AND number=$4`, [w, p, repoId, number, JSON.stringify(files), headSha]);
}
export async function updatePullCommits(client, w, p, repoId, number, commits) {
  await client.query(`UPDATE ops_pull_requests SET commits=$5, observed_at=clock_timestamp()
    WHERE w=$1 AND p=$2 AND repo_id=$3 AND number=$4`, [w, p, repoId, number, JSON.stringify(commits)]);
}

export async function upsertComment(client, w, p, repoId, comment) {
  await client.query(`INSERT INTO ops_comments (w,p,repo_id,comment_key,kind,number,issue_number,pull_number,author_login,author_id,body,created_at,updated_at,html_url,review_state,commit_id,path,in_reply_to_id,deleted_at,observed_at,raw)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,NULL,clock_timestamp(),$19)
    ON CONFLICT (w,p,repo_id,comment_key) DO UPDATE SET
      kind=EXCLUDED.kind, number=EXCLUDED.number, issue_number=EXCLUDED.issue_number, pull_number=EXCLUDED.pull_number,
      author_login=EXCLUDED.author_login, author_id=EXCLUDED.author_id, body=EXCLUDED.body,
      created_at=COALESCE(EXCLUDED.created_at, ops_comments.created_at), updated_at=COALESCE(EXCLUDED.updated_at, ops_comments.updated_at),
      html_url=EXCLUDED.html_url, review_state=EXCLUDED.review_state, commit_id=EXCLUDED.commit_id,
      path=EXCLUDED.path, in_reply_to_id=EXCLUDED.in_reply_to_id, deleted_at=NULL, observed_at=clock_timestamp(), raw=EXCLUDED.raw`,
  [w, p, repoId, comment.commentKey, comment.kind, comment.number || null, comment.issueNumber || null, comment.pullNumber || null,
    comment.authorLogin || null, comment.authorId || null, comment.body || '', comment.createdAt || null, comment.updatedAt || null,
    comment.htmlUrl || null, comment.reviewState || null, comment.commitId || null, comment.path || null, comment.inReplyToId || null,
    JSON.stringify(comment.raw || {})]);
  await upsertRecord(client, w, p, {
    repoId, sourceType: comment.kind, sourceId: comment.commentKey, sourceKey: comment.commentKey,
    sourceUrl: comment.htmlUrl || null, sourceTimestamp: comment.createdAt || null,
    body: { commentKey: comment.commentKey, kind: comment.kind, pullNumber: comment.pullNumber, authorLogin: comment.authorLogin, body: comment.body, createdAt: comment.createdAt, updatedAt: comment.updatedAt, reviewState: comment.reviewState },
    provenance: { repository: repoId, source: comment.kind === 'issue_comment' ? 'github_rest_issue_comments' : comment.kind === 'review' ? 'github_rest_reviews' : 'github_rest_review_comments' },
  });
}

export async function markDeletedComments(client, w, p, repoId, kind, seenKeys, { pullNumber = null } = {}) {
  if (!seenKeys.length && !pullNumber) return;
  const values = [w, p, repoId, kind, seenKeys];
  let sql = `UPDATE ops_comments SET deleted_at=clock_timestamp() WHERE w=$1 AND p=$2 AND repo_id=$3 AND kind=$4 AND deleted_at IS NULL AND NOT (comment_key = ANY($5::text[]))`;
  if (pullNumber !== null) { values.push(pullNumber); sql += ` AND pull_number=$6`; }
  await client.query(sql, values);
}

export async function upsertDocument(client, w, p, repoId, doc) {
  await client.query(`INSERT INTO ops_documents (w,p,repo_id,path,ref,ref_sha,blob_sha,revision,content,source_url,source_timestamp,observed_at,extraction_method,provenance)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp(),$12,$13)
    ON CONFLICT (w,p,repo_id,path,ref,ref_sha) DO UPDATE SET blob_sha=EXCLUDED.blob_sha, revision=EXCLUDED.revision,
      content=EXCLUDED.content, source_url=EXCLUDED.source_url, source_timestamp=EXCLUDED.source_timestamp,
      observed_at=clock_timestamp(), extraction_method=EXCLUDED.extraction_method, provenance=EXCLUDED.provenance`,
  [w, p, repoId, doc.path, doc.ref, doc.refSha, doc.blobSha, doc.revision || doc.refSha, doc.content,
    doc.htmlUrl || null, doc.sourceTimestamp || null, doc.extractionMethod || 'github_rest_contents', JSON.stringify(doc.provenance || {})]);
  await upsertRecord(client, w, p, {
    repoId, sourceType: 'document', sourceId: `${doc.path}@${doc.ref}@${doc.refSha}`, sourceKey: `doc:${doc.path}@${doc.ref}`,
    sourceUrl: doc.htmlUrl || null, revision: doc.refSha, sourceTimestamp: doc.sourceTimestamp || null,
    body: { path: doc.path, ref: doc.ref, refSha: doc.refSha, blobSha: doc.blobSha, contentHash: sha256(doc.content) },
    provenance: { repository: repoId, source: 'github_rest_contents', ...(doc.provenance || {}) },
  });
}

export async function upsertRelease(client, w, p, repoId, release) {
  await client.query(`INSERT INTO ops_releases (w,p,repo_id,tag_name,name,published_at,draft,prerelease,html_url,target_commitish,assets,observed_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp())
    ON CONFLICT (w,p,repo_id,tag_name) DO UPDATE SET name=EXCLUDED.name, published_at=EXCLUDED.published_at,
      draft=EXCLUDED.draft, prerelease=EXCLUDED.prerelease, html_url=EXCLUDED.html_url,
      target_commitish=EXCLUDED.target_commitish, assets=EXCLUDED.assets, observed_at=clock_timestamp()`,
  [w, p, repoId, release.tagName, release.name || release.tagName, release.publishedAt || null, release.draft === true,
    release.prerelease === true, release.htmlUrl || null, release.targetCommitish || null, JSON.stringify(release.assets || [])]);
  await upsertRecord(client, w, p, {
    repoId, sourceType: 'release', sourceId: release.tagName, sourceKey: `release:${release.tagName}`,
    sourceUrl: release.htmlUrl || null, revision: null, sourceTimestamp: release.publishedAt || null,
    body: release, provenance: { repository: repoId, source: 'github_rest_releases' },
  });
}

export async function upsertTag(client, w, p, repoId, tag) {
  await client.query(`INSERT INTO ops_tags (w,p,repo_id,name,commit_sha,observed_at) VALUES ($1,$2,$3,$4,$5,clock_timestamp())
    ON CONFLICT (w,p,repo_id,name) DO UPDATE SET commit_sha=EXCLUDED.commit_sha, observed_at=clock_timestamp()`,
  [w, p, repoId, tag.name, tag.commitSha]);
}

export async function replaceChecks(client, w, p, repoId, refSha, checks) {
  await client.query('DELETE FROM ops_checks WHERE w=$1 AND p=$2 AND repo_id=$3 AND ref_sha=$4', [w, p, repoId, refSha]);
  for (const check of checks) {
    await client.query(`INSERT INTO ops_checks (w,p,repo_id,ref_sha,kind,check_key,name,status,conclusion,app_slug,details_url,started_at,completed_at,observed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,clock_timestamp())
      ON CONFLICT (w,p,repo_id,ref_sha,kind,check_key) DO UPDATE SET name=EXCLUDED.name, status=EXCLUDED.status,
        conclusion=EXCLUDED.conclusion, app_slug=EXCLUDED.app_slug, details_url=EXCLUDED.details_url,
        started_at=EXCLUDED.started_at, completed_at=EXCLUDED.completed_at, observed_at=clock_timestamp()`,
    [w, p, repoId, refSha, check.kind, check.checkKey, check.name, check.status || null, check.conclusion || null,
      check.appSlug || null, check.detailsUrl || null, check.startedAt || null, check.completedAt || null]);
  }
}

// ---------- evidence loader ----------

export async function loadEvidence(client, w, p, repoId, config) {
  const repoRow = (await client.query('SELECT * FROM ops_repositories WHERE w=$1 AND p=$2 AND id=$3', [w, p, repoId])).rows[0];
  if (!repoRow) return null;
  const repository = repositoryRow(repoRow);
  const branches = (await client.query('SELECT name, head_sha, protected FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY name', [w, p, repoId])).rows
    .map((row) => ({ name: row.name, headSha: row.head_sha, protected: row.protected }));
  const commits = (await client.query('SELECT * FROM ops_commits WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY committed_at NULLS LAST, sha', [w, p, repoId])).rows
    .map((row) => ({
      sha: row.sha, treeSha: row.tree_sha, parents: row.parents || [], message: row.message || '',
      authorName: row.author_name, authorLogin: row.author_login, authoredAt: iso(row.authored_at), committedAt: iso(row.committed_at),
      htmlUrl: row.html_url, files: row.files || [], filesComplete: row.files_complete === true,
    }));
  const pulls = (await client.query('SELECT * FROM ops_pull_requests WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY number', [w, p, repoId])).rows
    .map((row) => ({
      number: row.number, title: row.title, state: row.state, draft: row.draft, merged: row.merged,
      mergedAt: iso(row.merged_at), closedAt: iso(row.closed_at), baseRef: row.base_ref, baseSha: row.base_sha,
      headRef: row.head_ref, headSha: row.head_sha, authorLogin: row.author_login, authorId: row.raw?.user?.id != null ? String(row.raw.user.id) : null,
      mergedBy: row.merged_by, mergeCommitSha: row.merge_commit_sha, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
      body: row.body || '', htmlUrl: row.html_url, files: row.files || [], commits: row.commits || [], raw: row.raw || {},
    }));
  const comments = (await client.query('SELECT * FROM ops_comments WHERE w=$1 AND p=$2 AND repo_id=$3 AND deleted_at IS NULL ORDER BY created_at NULLS LAST, comment_key', [w, p, repoId])).rows
    .map((row) => ({
      commentKey: row.comment_key, kind: row.kind, number: row.number, issueNumber: row.issue_number, pullNumber: row.pull_number,
      authorLogin: row.author_login, authorId: row.author_id, body: row.body || '', createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
      htmlUrl: row.html_url, reviewState: row.review_state, commitId: row.commit_id, path: row.path, inReplyToId: row.in_reply_to_id,
    }));
  const documents = (await client.query('SELECT * FROM ops_documents WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY path, ref, observed_at DESC', [w, p, repoId])).rows
    .map((row) => ({
      path: row.path, ref: row.ref, refSha: row.ref_sha, blobSha: row.blob_sha, revision: row.revision, content: row.content,
      htmlUrl: row.source_url, sourceTimestamp: iso(row.source_timestamp), observedAt: iso(row.observed_at),
      refHeadCommittedAt: row.provenance?.refHeadCommittedAt || null,
      extractionMethod: row.extraction_method, provenance: row.provenance || {},
    }));
  const releases = (await client.query('SELECT * FROM ops_releases WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY published_at NULLS LAST', [w, p, repoId])).rows
    .map((row) => ({
      tagName: row.tag_name, name: row.name, publishedAt: iso(row.published_at), draft: row.draft, prerelease: row.prerelease,
      htmlUrl: row.html_url, targetCommitish: row.target_commitish, assets: row.assets || [],
    }));
  const tags = (await client.query('SELECT * FROM ops_tags WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY name', [w, p, repoId])).rows
    .map((row) => ({ name: row.name, commitSha: row.commit_sha, observedAt: iso(row.observed_at) }));
  const checks = (await client.query('SELECT * FROM ops_checks WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId])).rows
    .map((row) => ({
      refSha: row.ref_sha, kind: row.kind, checkKey: row.check_key, name: row.name, status: row.status,
      conclusion: row.conclusion, appSlug: row.app_slug, detailsUrl: row.details_url, startedAt: iso(row.started_at),
      completedAt: iso(row.completed_at),
    }));
  const sourceRows = (await client.query('SELECT * FROM ops_sync_state WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY source_key', [w, p, repoId])).rows;
  const sources = sourceRows.map((row) => ({
    sourceKey: row.source_key, sourceType: row.source_type, status: row.status, cursor: row.cursor,
    etag: row.etag, lastModified: row.last_modified, lastAttemptAt: iso(row.last_attempt_at),
    lastSuccessAt: iso(row.last_success_at), lastConditionalAt: iso(row.last_conditional_at), lastChangedAt: iso(row.last_changed_at),
    errorCode: row.error_code, itemsSeen: row.items_seen,
    rateLimitRemaining: row.rate_limit_remaining, rateLimitResetAt: iso(row.rate_limit_reset_at), details: row.details || {},
  }));
  return { repository, branches, commits, pulls, issues: [], comments, documents, releases, tags, checks, sources };
}

export async function loadRawRecord(client, w, p, repoId, sourceType, sourceId) {
  const { rows } = await client.query(`SELECT * FROM ops_records WHERE w=$1 AND p=$2 AND repo_id=$3 AND source_type=$4 AND source_id=$5`,
    [w, p, repoId, sourceType, sourceId]);
  if (rows[0]) {
    const row = rows[0];
    return {
      sourceType: row.source_type, sourceId: row.source_id, sourceKey: row.source_key, sourceUrl: row.source_url,
      revision: row.revision, sourceTimestamp: iso(row.source_timestamp), firstObservedAt: iso(row.first_observed_at),
      observedAt: iso(row.observed_at), extractionMethod: row.extraction_method, confidence: row.confidence,
      contentHash: row.content_hash, deletedAt: iso(row.deleted_at), body: row.body, provenance: row.provenance,
    };
  }
  if (sourceType === 'verification') {
    const entity = (await client.query(`SELECT entity_id, data, source_urls, confidence, updated_at FROM ops_entities
      WHERE w=$1 AND p=$2 AND entity_type='verification' AND entity_id=$3`, [w, p, sourceId])).rows[0];
    if (!entity) return null;
    const data = entity.data || {};
    return {
      sourceType, sourceId, sourceKey: entity.entity_id,
      sourceUrl: data.source?.url || entity.source_urls?.[0] || null,
      revision: data.primaryRevision || data.sourceRevision || null,
      observedAt: iso(data.observedAt || data.occurredAt || entity.updated_at),
      confidence: data.confidence || entity.confidence || null,
      body: data,
      provenance: { source: 'ops_entities', entityType: 'verification', entityId: entity.entity_id },
    };
  }
  if (sourceType === 'branch') {
    const name = sourceId.startsWith('branch:') ? sourceId.slice('branch:'.length) : sourceId;
    const row = (await client.query(`SELECT name, head_sha, protected, updated_at FROM ops_branches
      WHERE w=$1 AND p=$2 AND repo_id=$3 AND name=$4`, [w, p, repoId, name])).rows[0];
    if (!row) return null;
    const repo = (await client.query('SELECT html_url FROM ops_repositories WHERE w=$1 AND p=$2 AND id=$3', [w, p, repoId])).rows[0];
    return {
      sourceType, sourceId, sourceKey: sourceId,
      sourceUrl: repo?.html_url ? `${repo.html_url}/tree/${encodeURIComponent(name)}` : null,
      revision: row.head_sha, observedAt: iso(row.updated_at),
      body: { name: row.name, headSha: row.head_sha, protected: row.protected },
      provenance: { source: 'ops_branches', branch: name },
    };
  }
  return null;
}

export async function getSnapshot(client, w, p, repoId) {
  const { rows } = await client.query('SELECT * FROM ops_snapshots WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId]);
  if (!rows[0]) return null;
  return {
    repoId: rows[0].repo_id, revision: rows[0].revision, lastReconciledAt: iso(rows[0].last_reconciled_at),
    summary: rows[0].summary || {}, updatedAt: iso(rows[0].updated_at),
  };
}

export async function loadSyncPages(client, w, p, repoId, sourceKey) {
  const { rows } = await client.query('SELECT * FROM ops_sync_pages WHERE w=$1 AND p=$2 AND repo_id=$3 AND source_key=$4 ORDER BY page_index', [w, p, repoId, sourceKey]);
  return rows.map((row) => ({
    index: row.page_index, path: row.page_path, query: row.page_query || {}, etag: row.etag,
    lastModified: row.last_modified, linkNext: row.link_next, items: row.items || [], itemCount: row.item_count,
  }));
}

export async function saveSyncPage(client, w, p, repoId, sourceKey, page) {
  await client.query(`INSERT INTO ops_sync_pages (w,p,repo_id,source_key,page_index,page_path,page_query,etag,last_modified,link_next,items,item_count,updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,clock_timestamp())
    ON CONFLICT (w,p,repo_id,source_key,page_index) DO UPDATE SET page_path=EXCLUDED.page_path,
      page_query=EXCLUDED.page_query, etag=EXCLUDED.etag, last_modified=EXCLUDED.last_modified,
      link_next=EXCLUDED.link_next, items=EXCLUDED.items, item_count=EXCLUDED.item_count, updated_at=clock_timestamp()`,
  [w, p, repoId, sourceKey, page.index, page.path, JSON.stringify(page.query || {}), page.etag || null,
    page.lastModified || null, page.linkNext || null, JSON.stringify(page.items || []), (page.items || []).length]);
}

export async function deleteSyncPagesAfter(client, w, p, repoId, sourceKey, lastIndex) {
  await client.query('DELETE FROM ops_sync_pages WHERE w=$1 AND p=$2 AND repo_id=$3 AND source_key=$4 AND page_index > $5',
    [w, p, repoId, sourceKey, lastIndex]);
}

export async function clearSyncPages(client, w, p, repoId, sourceKey) {
  await client.query('DELETE FROM ops_sync_pages WHERE w=$1 AND p=$2 AND repo_id=$3 AND source_key=$4', [w, p, repoId, sourceKey]);
}

export async function getViewState(client, w, p, actorId) {
  const { rows } = await client.query('SELECT * FROM ops_view_state WHERE w=$1 AND p=$2 AND actor_id=$3', [w, p, actorId]);
  if (!rows[0]) return null;
  return { actorId: rows[0].actor_id, lastSeenAt: iso(rows[0].last_seen_at), lastSeenRevision: rows[0].last_seen_revision };
}

export async function setViewState(client, w, p, actorId, patch = {}) {
  const previous = await getViewState(client, w, p, actorId);
  const lastSeenAt = patch.lastSeenAt !== undefined ? patch.lastSeenAt : previous?.lastSeenAt || null;
  const lastSeenRevision = patch.lastSeenRevision !== undefined ? patch.lastSeenRevision : previous?.lastSeenRevision || null;
  await client.query(`INSERT INTO ops_view_state (w,p,actor_id,last_seen_at,last_seen_revision,updated_at)
    VALUES ($1,$2,$3,$4,$5,clock_timestamp())
    ON CONFLICT (w,p,actor_id) DO UPDATE SET last_seen_at=EXCLUDED.last_seen_at, last_seen_revision=EXCLUDED.last_seen_revision, updated_at=clock_timestamp()`,
  [w, p, actorId, lastSeenAt, lastSeenRevision]);
  return { actorId, lastSeenAt, lastSeenRevision };
}

export async function updateRepoTelemetry(client, w, p, repoId, telemetry) {
  await client.query(`UPDATE ops_repositories SET metadata = jsonb_set(COALESCE(metadata,'{}'::jsonb), '{syncTelemetry}', $4::jsonb, true), updated_at=clock_timestamp()
    WHERE w=$1 AND p=$2 AND id=$3`, [w, p, repoId, JSON.stringify(telemetry || {})]);
}

export async function bumpSnapshotRevision(client, w, p, seed = '') {
  await client.query('SELECT 1 FROM ops_snapshots WHERE w=$1 AND p=$2 FOR UPDATE', [w, p]);
  const { rows } = await client.query('SELECT repo_id, revision, summary FROM ops_snapshots WHERE w=$1 AND p=$2 ORDER BY updated_at DESC LIMIT 1', [w, p]);
  if (!rows[0]) return null;
  const next = sha256(`${rows[0].revision}|${seed}|${Date.now()}`);
  await client.query(`UPDATE ops_snapshots SET revision=$4, updated_at=clock_timestamp(),
    summary=jsonb_set(COALESCE(summary,'{}'::jsonb), '{revision}', to_jsonb($4::text), true)
    WHERE w=$1 AND p=$2 AND repo_id=$3`, [w, p, rows[0].repo_id, next]);
  return next;
}

export async function appendChangeLog(client, w, p, entries = [], revision = null) {
  if (!entries.length) return;
  const rev = revision || (await client.query('SELECT revision FROM ops_snapshots WHERE w=$1 AND p=$2 ORDER BY updated_at DESC LIMIT 1', [w, p])).rows[0]?.revision || null;
  for (const entry of entries) {
    await client.query(`INSERT INTO ops_change_log (w,p,kind,subject_type,subject_id,role_keys,at,revision,payload)
      VALUES ($1,$2,$3,$4,$5,$6::text[],$7::timestamptz,$8,$9::jsonb)`,
    [w, p, entry.kind, entry.subjectType || null, entry.subjectId || null, entry.roleKeys || [], entry.at || new Date().toISOString(), rev, JSON.stringify(entry.payload || {})]);
  }
  const { rows } = await client.query('SELECT max(seq)::bigint AS max_seq FROM ops_change_log WHERE w=$1 AND p=$2', [w, p]);
  const maxSeq = BigInt(rows[0]?.max_seq || 0);
  if (maxSeq > 5000n) await client.query('DELETE FROM ops_change_log WHERE w=$1 AND p=$2 AND seq <= $3::bigint', [w, p, String(maxSeq - 5000n)]);
}

export function encodeChangeCursor(seq) {
  return Buffer.from(JSON.stringify({ v: 1, seq: String(seq) }), 'utf8').toString('base64url');
}

export function decodeChangeCursor(cursor) {
  if (cursor === null || cursor === undefined || cursor === '') return { seq: 0n, valid: true };
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (parsed?.v === 1 && /^\d+$/.test(String(parsed.seq))) return { seq: BigInt(parsed.seq), valid: true };
  } catch { /* fall through */ }
  return { seq: 0n, valid: false };
}

export async function readChangeLog(client, w, p, { sinceSeq = 0n, limit = 100, roleKeys = null, revision = null } = {}) {
  const minRes = await client.query('SELECT min(seq)::bigint AS min_seq, max(seq)::bigint AS max_seq, count(*)::int AS count FROM ops_change_log WHERE w=$1 AND p=$2', [w, p]);
  const minSeq = BigInt(minRes.rows[0]?.min_seq || 0);
  const maxSeq = BigInt(minRes.rows[0]?.max_seq || 0);
  const count = minRes.rows[0]?.count || 0;
  if (count === 0) return { entries: [], cursor: encodeChangeCursor(maxSeq), latestSeq: String(maxSeq), earliestSeq: null, resyncRequired: false, total: 0 };
  if (sinceSeq < minSeq - 1n) {
    return { entries: [], cursor: encodeChangeCursor(maxSeq), latestSeq: String(maxSeq), earliestSeq: String(minSeq), resyncRequired: true, reason: 'cursor_expired', total: count };
  }
  if (limit === 0) {
    return { entries: [], cursor: encodeChangeCursor(maxSeq), latestSeq: String(maxSeq), earliestSeq: String(minSeq), resyncRequired: false, total: count, hasMore: maxSeq > sinceSeq, scannedThroughSeq: String(maxSeq) };
  }
  const params = [w, p, String(sinceSeq), Math.min(1000, Math.max(1, limit)) + 1];
  let where = 'w=$1 AND p=$2 AND seq > $3::bigint';
  if (roleKeys?.length) { params.push(roleKeys); where += ` AND (role_keys && $${params.length}::text[] OR cardinality(role_keys) = 0)`; }
  if (revision) { params.push(revision); where += ` AND revision = $${params.length}`; }
  const { rows } = await client.query(`SELECT seq, kind, subject_type, subject_id, role_keys, at, revision, payload FROM ops_change_log
    WHERE ${where} ORDER BY seq ASC LIMIT $4`, params);
  const hasMore = rows.length > limit;
  const selected = rows.slice(0, limit);
  const entries = selected.map((row) => ({
    seq: String(row.seq), cursor: encodeChangeCursor(row.seq), kind: row.kind, subjectType: row.subject_type,
    subjectId: row.subject_id, roleKeys: row.role_keys || [], at: row.at, revision: row.revision, payload: row.payload || {},
  }));
  // Advance over scanned rows that do not match the role filter, but never
  // skip matching entries: if no more matching rows remain after the page,
  // advance to maxSeq; when a full page is returned, stop at its last seq.
  let cursorSeq;
  if (hasMore) cursorSeq = BigInt(selected[selected.length - 1].seq);
  else cursorSeq = maxSeq >= sinceSeq ? maxSeq : sinceSeq;
  return { entries, cursor: encodeChangeCursor(cursorSeq), latestSeq: String(maxSeq), earliestSeq: String(minSeq), resyncRequired: false, total: count, hasMore, scannedThroughSeq: String(hasMore ? selected[selected.length - 1].seq : maxSeq) };
}

function bindingRow(row) {
  return {
    deviceId: row.device_id, actorId: row.actor_id, logicalRoleKey: row.logical_role_key,
    assignedByActorId: row.assigned_by_actor_id, assignedAt: iso(row.assigned_at),
    revokedAt: iso(row.revoked_at), revokedByActorId: row.revoked_by_actor_id || null,
    active: row.revoked_at == null,
  };
}

export async function getAgentRoleBinding(client, w, p, deviceId) {
  if (!deviceId) return null;
  const { rows } = await client.query('SELECT * FROM ops_agent_role_bindings WHERE w=$1 AND p=$2 AND device_id=$3', [w, p, deviceId]);
  return rows[0] ? bindingRow(rows[0]) : null;
}

export async function listAgentRoleBindings(client, w, p) {
  const { rows } = await client.query('SELECT * FROM ops_agent_role_bindings WHERE w=$1 AND p=$2 ORDER BY assigned_at DESC', [w, p]);
  return rows.map(bindingRow);
}

export async function assignAgentRoleBinding(client, w, p, { deviceId, actorId, logicalRoleKey, assignedByActorId }) {
  const { rows } = await client.query(`INSERT INTO ops_agent_role_bindings (w,p,device_id,actor_id,logical_role_key,assigned_by_actor_id,assigned_at,revoked_at,revoked_by_actor_id)
    VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp(),NULL,NULL)
    ON CONFLICT (w,p,device_id) DO UPDATE SET actor_id=EXCLUDED.actor_id, logical_role_key=EXCLUDED.logical_role_key,
      assigned_by_actor_id=EXCLUDED.assigned_by_actor_id, assigned_at=clock_timestamp(), revoked_at=NULL, revoked_by_actor_id=NULL
    RETURNING *`, [w, p, deviceId, actorId, logicalRoleKey, assignedByActorId]);
  return bindingRow(rows[0]);
}

export async function revokeAgentRoleBinding(client, w, p, deviceId, revokedByActorId) {
  const { rows } = await client.query(`UPDATE ops_agent_role_bindings SET revoked_at=clock_timestamp(), revoked_by_actor_id=$4
    WHERE w=$1 AND p=$2 AND device_id=$3 AND revoked_at IS NULL RETURNING *`, [w, p, deviceId, revokedByActorId]);
  return rows[0] ? bindingRow(rows[0]) : null;
}

export async function listAgentDevices(client, w, p) {
  const { rows } = await client.query(`SELECT d.id AS device_id, d.actor_id, d.activated_at, d.revoked_at,
      a.display_name, a.actor_type, a.role, a.revoked_at AS actor_revoked_at
    FROM identity_devices d JOIN identity_actors a ON a.id=d.actor_id AND a.workspace_id=d.workspace_id
    WHERE d.workspace_id=$1 AND a.project_id=$2 AND a.actor_type='agent' ORDER BY d.activated_at DESC NULLS LAST LIMIT 100`, [w, p]);
  return rows.map((row) => ({
    deviceId: row.device_id, actorId: row.actor_id, displayName: row.display_name, identityRole: row.role,
    state: row.actor_revoked_at || row.revoked_at ? 'revoked' : row.activated_at ? 'active' : 'pending',
    activatedAt: iso(row.activated_at),
  }));
}

export async function getAgentDevice(client, w, p, deviceId) {
  const { rows } = await client.query(`SELECT d.id AS device_id, d.actor_id, d.activated_at, d.revoked_at, a.display_name, a.actor_type, a.role, a.revoked_at AS actor_revoked_at
    FROM identity_devices d JOIN identity_actors a ON a.id=d.actor_id AND a.workspace_id=d.workspace_id
    WHERE d.workspace_id=$1 AND a.project_id=$2 AND d.id=$3 AND a.actor_type='agent'`, [w, p, deviceId]);
  const row = rows[0]; if (!row) return null;
  return { deviceId: row.device_id, actorId: row.actor_id, displayName: row.display_name, identityRole: row.role, state: row.actor_revoked_at || row.revoked_at ? 'revoked' : row.activated_at ? 'active' : 'pending', activatedAt: iso(row.activated_at) };
}

export { randomUUID, trackedBranch, sha256, canonicalize };
