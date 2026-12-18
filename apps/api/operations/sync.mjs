// Read-only observation synchronization. This module has no write operations
// against GitHub: it only calls the strictly GET-only GitHub read client.

import {
  normalizeBranch, normalizeCheckRun, normalizeCommit, normalizeIssueComment,
  normalizePull, normalizeRelease, normalizeReview, normalizeReviewComment, normalizeStatus, normalizeTag,
  gitBlobSha, iso, sha256,
} from './evidence.mjs';
import { GitHubReadError } from './github-read.mjs';
import { extractBlobDocumentReferences, extractCommitDocumentReferences } from './document-discovery.mjs';
import { trackedBranch } from './config.mjs';
import {
  finishSyncRun, getSyncStates, markDeletedComments, replaceChecks, setSyncState, startSyncRun,
  updatePullCommits, updatePullFiles, updateRepositoryStatus, upsertBranches, upsertComment, upsertCommit,
  upsertDocument, upsertPull, upsertRecord, upsertRelease, upsertTag, loadSyncPages, saveSyncPage,
  deleteSyncPagesAfter, updateRepoTelemetry,
} from './store.mjs';

function errorCode(error) {
  if (error instanceof GitHubReadError) return error.code;
  if (error && typeof error.code === 'string') return error.code;
  return 'sync_error';
}

function extractShasFromText(text) {
  const found = new Set();
  const re = /\b[0-9a-f]{40}\b/gi;
  let match;
  while ((match = re.exec(String(text || '')))) found.add(match[0].toLowerCase());
  return [...found];
}

function repoBase(repo) {
  return `/repos/${repo.owner}/${repo.name}`;
}

function statsDelta(before, after) {
  return {
    requests: after.requests - before.requests,
    conditional: after.conditional - before.conditional,
    notModified: after.notModified - before.notModified,
    retries: after.retries - before.retries,
    rateLimitWaits: after.rateLimitWaits - before.rateLimitWaits,
    errors: after.errors - before.errors,
  };
}

// Paginated collection fetch with durable per-page ETag/Last-Modified caches.
// Every page that previously advertised a next page is conditionally revalidated
// (304 reuses cached items), while the last page is always fetched so appended
// pages/changes can never be hidden by an unchanged earlier page.
async function getCollection(context, sourceKey, path, { query = {}, headers, perPage = 100, maxPages = 40 } = {}) {
  const { client, w, p, repoId, github, mode } = context;
  const cached = await loadSyncPages(client, w, p, repoId, sourceKey);
  const cacheByIndex = new Map(cached.map((page) => [page.index, page]));
  let pagePath = path;
  let pageQuery = { ...query, per_page: Math.min(100, Math.max(1, perPage)) };
  let pageIndex = 0;
  let changedAny = false;
  let lastEtag = null;
  let lastModified = null;
  const items = [];
  const seen = new Set();
  while (pagePath) {
    if (pageIndex >= maxPages) throw new GitHubReadError('pagination_incomplete', { pages: pageIndex, items });
    const cachedPage = cacheByIndex.get(pageIndex) || null;
    const useConditional = mode !== 'full' && cachedPage && (cachedPage.etag || cachedPage.lastModified);
    const conditional = useConditional && (cachedPage.etag || cachedPage.lastModified)
      ? { etag: cachedPage.etag, lastModified: cachedPage.lastModified } : undefined;
    const response = await github.getJson(pagePath, { query: pageQuery, headers, conditional });
    let pageItems;
    let etag;
    let lastMod;
    let linkNext;
    if (response.notModified && cachedPage) {
      pageItems = cachedPage.items;
      etag = cachedPage.etag;
      lastMod = cachedPage.lastModified;
      linkNext = response.headers.link?.next || cachedPage.linkNext || null;
    } else {
      if (!Array.isArray(response.data)) throw new GitHubReadError('provider_invalid_response', { status: response.status });
      pageItems = response.data;
      etag = response.headers.etag;
      lastMod = response.headers.lastModified;
      linkNext = response.headers.link?.next || null;
      const hash = sha256(pageItems);
      const priorHash = cachedPage ? sha256(cachedPage.items) : null;
      const same = mode !== 'full' && cachedPage && priorHash === hash && cachedPage.path === pagePath &&
        (cachedPage.linkNext || null) === (linkNext || null);
      if (!same) {
        changedAny = true;
        await saveSyncPage(client, w, p, repoId, sourceKey, { index: pageIndex, path: pagePath, query: pageQuery, etag, lastModified: lastMod, linkNext, items: pageItems });
      }
    }
    if (pageIndex === 0) { lastEtag = etag || null; lastModified = lastMod || null; }
    items.push(...pageItems);
    if (!linkNext) break;
    const parsed = new URL(linkNext);
    if (parsed.origin !== 'https://api.github.com') throw new GitHubReadError('provider_redirect');
    const key = `${parsed.pathname}?${parsed.search}`;
    if (seen.has(key)) throw new GitHubReadError('provider_pagination_loop');
    seen.add(key);
    pagePath = parsed.pathname;
    pageQuery = {};
    for (const [k, v] of parsed.searchParams.entries()) {
      if (!['per_page', 'page', 'state', 'sort', 'direction', 'since', 'sha', 'ref', 'filter', 'status', 'until'].includes(k)) {
        throw new GitHubReadError('invalid_query_parameter');
      }
      pageQuery[k] = v;
    }
    pageIndex += 1;
  }
  await deleteSyncPagesAfter(client, w, p, repoId, sourceKey, pageIndex);
  return { items, pages: pageIndex + 1, complete: true, notModified: !changedAny, changed: changedAny, etag: lastEtag, lastModified };
}

async function withSource(context, sourceKey, sourceType, fn) {
  const { client, w, p, repoId, states, now } = context;
  const prior = states.get(sourceKey) || null;
  if (Array.isArray(context.targetedSourceKeys) && context.targetedSourceKeys.length && !context.targetedSourceKeys.includes(sourceKey) && !context.targetedSourceKeys.includes(sourceType)) {
    return {ok: true, skipped: true, result: {skipped: true, changed: false, notModified: true, items: [], itemsSeen: prior?.items_seen ?? 0}};
  }
  const statsBefore = context.github.stats();
  try {
    const result = await fn(prior);
    const telemetry = statsDelta(statsBefore, context.github.stats());
    const changed = result?.changed !== undefined ? result.changed : !result?.notModified;
    if (changed) context.rawChanged = true;
    const at = new Date(now).toISOString();
    const partial = Boolean(result?.partialReason);
    const status = partial ? 'partial' : (result?.notModified ? 'not_modified' : (result?.status || 'ok'));
    const updated = await setSyncState(client, w, p, repoId, {
      sourceKey, sourceType, status,
      cursor: result?.cursor,
      etag: result?.etag,
      lastModified: result?.lastModified,
      lastAttemptAt: at,
      lastSuccessAt: result?.notModified || partial ? (prior?.last_success_at ? iso(prior.last_success_at) : null) : at,
      lastConditionalAt: result?.notModified || status === 'ok' ? at : (prior?.last_conditional_at ? iso(prior.last_conditional_at) : null),
      lastChangedAt: changed && !partial ? at : (prior?.last_changed_at ? iso(prior.last_changed_at) : null),
      errorCode: result?.partialReason || null,
      itemsSeen: result?.itemsSeen ?? prior?.items_seen ?? 0,
      rateLimitRemaining: context.github.rateLimit().remaining,
      rateLimitResetAt: context.github.rateLimit().resetAt ? new Date(context.github.rateLimit().resetAt).toISOString() : null,
      details: result?.details,
    });
    context.summary[sourceKey] = {
      status: updated.status, itemsSeen: updated.items_seen, errorCode: updated.error_code || null,
      changed, requests: telemetry.requests, conditional: telemetry.conditional, notModified: telemetry.notModified,
    };
    if (result?.partialReason) context.errors.push({ sourceKey, error: result.partialReason });
    return { ok: true, result };
  } catch (error) {
    const code = errorCode(error);
    context.rawChanged = true;
    const telemetry = statsDelta(statsBefore, context.github.stats());
    const updated = await setSyncState(client, w, p, repoId, {
      sourceKey, sourceType, status: 'error', errorCode: code, lastAttemptAt: new Date(now).toISOString(),
      lastSuccessAt: prior?.last_success_at || null, etag: prior?.etag ?? null, cursor: prior?.cursor ?? null,
      itemsSeen: prior?.items_seen ?? 0,
      rateLimitRemaining: context.github.rateLimit().remaining,
      details: { ...(prior?.details || {}), lastErrorAt: new Date(now).toISOString() },
    });
    context.summary[sourceKey] = { status: updated.status, errorCode: code, itemsSeen: updated.items_seen, requests: telemetry.requests, conditional: telemetry.conditional, notModified: telemetry.notModified };
    context.errors.push({ sourceKey, error: code });
    return { ok: false, error, code };
  }
}

export async function syncRepository({ client, workspaceId: w, projectId: p, repo, repoConfig, config, github, mode = 'incremental', trigger = 'poll', now = Date.now(), targetedSourceKeys = [] }) {
  const repoId = `${repo.owner}/${repo.name}`;
  const states = await getSyncStates(client, w, p, repoId);
  const runId = await startSyncRun(client, w, p, { repoId, trigger, mode });
  const telemetryStart = github.stats();
  const context = {
    client, w, p, repoId, repo, repoConfig, config, github, mode, now, states,
    targetedSourceKeys: Array.isArray(targetedSourceKeys) ? targetedSourceKeys.slice(0, 4) : [],
    summary: {}, errors: [], rawChanged: false,
  };
  try {
    // 1. Repository metadata.
    const repoResult = await withSource(context, 'repo', 'repo', async (prior) => {
      const response = await github.getJson(repoBase(repo), { conditional: { etag: prior?.etag, lastModified: prior?.last_modified }, allowNotFound: false });
      if (response.notModified) return { notModified: true, etag: prior?.etag, lastModified: prior?.last_modified };
      const data = response.data || {};
      await updateRepositoryStatus(client, w, p, repoId, {
        remoteId: data.id ? String(data.id) : undefined,
        metadata: {
          fullName: data.full_name || repoId, description: data.description || null,
          defaultBranch: data.default_branch || repo.defaultBranch, visibility: data.visibility || null,
          pushedAt: data.pushed_at || null, updatedAt: data.updated_at || null,
          openIssuesCount: data.open_issues_count ?? null, sizeKb: data.size ?? null,
        },
      });
      return { etag: response.headers.etag, lastModified: response.headers.lastModified, itemsSeen: 1, cursor: iso(data.pushed_at) };
    });
    if (!repoResult.ok) throw Object.assign(new Error(repoResult.code), { code: repoResult.code });

    // 2. Branches.
    let branches = [];
    const branchesResult = await withSource(context, 'branches', 'branches', async (prior) => {
      const response = await getCollection(context, 'branches', `${repoBase(repo)}/branches`);
      if (response.notModified) {
        branches = (await client.query('SELECT name, head_sha, protected FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId])).rows
          .map((row) => ({ name: row.name, headSha: row.head_sha, protected: row.protected }));
        return { notModified: true, changed: false, etag: response.etag, lastModified: response.lastModified, itemsSeen: branches.length };
      }
      branches = response.items.map(normalizeBranch);
      await upsertBranches(client, w, p, repoId, branches);
      return { changed: true, etag: response.etag, lastModified: response.lastModified, itemsSeen: branches.length, cursor: `pages:${response.pages}` };
    });
    if (!branches.length) {
      branches = (await client.query('SELECT name, head_sha, protected FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId])).rows
        .map((row) => ({ name: row.name, headSha: row.head_sha, protected: row.protected }));
    }
    const branchByName = new Map(branches.map((branch) => [branch.name, branch]));

    // 3. Pull requests (with files and commits).
    let pulls = [];
    const pullsResult = await withSource(context, 'pulls', 'pulls', async (prior) => {
      const response = await getCollection(context, 'pulls', `${repoBase(repo)}/pulls`, { query: { state: 'all', sort: 'updated', direction: 'desc' } });
      if (response.notModified) {
        pulls = (await client.query('SELECT * FROM ops_pull_requests WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY number', [w, p, repoId])).rows
          .map(pullRowToEvidence);
        return { notModified: true, changed: false, etag: response.etag, lastModified: response.lastModified, itemsSeen: pulls.length };
      }
      pulls = response.items.map(normalizePull);
      for (const pull of pulls) {
        const existing = (await client.query('SELECT head_sha, files_sha, files, commits, updated_at FROM ops_pull_requests WHERE w=$1 AND p=$2 AND repo_id=$3 AND number=$4', [w, p, repoId, pull.number])).rows[0] || null;
        let files = existing?.files || [];
        let filesSha = existing?.files_sha || null;
        if (!files.length || filesSha !== pull.headSha) {
          const filesResponse = await github.getPaginated(`${repoBase(repo)}/pulls/${pull.number}/files`);
          files = filesResponse.items.map((file) => ({
            path: file.filename, status: file.status, additions: file.additions, deletions: file.deletions,
            previousPath: file.previous_filename || null,
          })).filter((file) => file.path);
          filesSha = pull.headSha;
        }
        pull.files = files;
        pull.filesSha = filesSha;
        let commits = existing?.commits || [];
        if (!commits.length || existing?.head_sha !== pull.headSha) {
          const commitsResponse = await github.getPaginated(`${repoBase(repo)}/pulls/${pull.number}/commits`);
          commits = commitsResponse.items.map((commit) => ({
            sha: commit.sha, message: commit.commit?.message || '', date: iso(commit.commit?.committer?.date || commit.commit?.author?.date),
            parents: (commit.parents || []).map((parent) => parent.sha),
          }));
        }
        pull.commits = commits;
        await upsertPull(client, w, p, repoId, pull);
      }
      return { changed: true, etag: response.etag, lastModified: response.lastModified, itemsSeen: pulls.length, cursor: pulls[0]?.updatedAt || null };
    });
    if (!pulls.length) {
      pulls = (await client.query('SELECT * FROM ops_pull_requests WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY number', [w, p, repoId])).rows.map(pullRowToEvidence);
    }
    const pullNumbers = new Set(pulls.map((pull) => pull.number));

    // 4. Issues.
    await withSource(context, 'issues', 'issues', async (prior) => {
      const response = await getCollection(context, 'issues', `${repoBase(repo)}/issues`, { query: { state: 'all', sort: 'updated', direction: 'desc' } });
      if (response.notModified) return { notModified: true, changed: false, etag: response.etag, lastModified: response.lastModified, itemsSeen: prior?.items_seen ?? 0 };
      for (const issue of response.items) {
        await upsertRecord(client, w, p, {
          repoId, sourceType: 'issue', sourceId: `issue:${issue.number}`, sourceKey: `issue:${issue.number}`,
          sourceUrl: issue.html_url || null, sourceTimestamp: issue.created_at || null,
          body: { number: issue.number, title: issue.title, state: issue.state, isPullRequest: Boolean(issue.pull_request), authorLogin: issue.user?.login, labels: (issue.labels || []).map((label) => typeof label === 'string' ? label : label.name) },
          provenance: { repository: repoId, source: 'github_rest_issues' },
        });
      }
      return { changed: true, etag: response.etag, lastModified: response.lastModified, itemsSeen: response.items.length, cursor: response.items[0]?.updated_at || null };
    });

    // 5. Issue comments (used for PR discussion and issue comments).
    await withSource(context, 'issue_comments', 'issue_comments', async (prior) => {
      const response = await getCollection(context, 'issue_comments', `${repoBase(repo)}/issues/comments`, { query: { sort: 'updated', direction: 'desc' } });
      if (response.notModified) return { notModified: true, changed: false, etag: response.etag, lastModified: response.lastModified, itemsSeen: prior?.items_seen ?? 0 };
      const seen = [];
      for (const raw of response.items) {
        const comment = normalizeIssueComment(raw, pullNumbers);
        await upsertComment(client, w, p, repoId, { ...comment, raw: { id: raw.id, issue_url: raw.issue_url } });
        seen.push(comment.commentKey);
      }
      if (mode === 'full') await markDeletedComments(client, w, p, repoId, 'issue_comment', seen);
      return { changed: true, etag: response.etag, lastModified: response.lastModified, itemsSeen: seen.length, cursor: response.items[0]?.updated_at || null };
    });

    // 6. Pull request review comments.
    await withSource(context, 'review_comments', 'review_comments', async (prior) => {
      const response = await getCollection(context, 'review_comments', `${repoBase(repo)}/pulls/comments`, { query: { sort: 'updated', direction: 'desc' } });
      if (response.notModified) return { notModified: true, changed: false, etag: response.etag, lastModified: response.lastModified, itemsSeen: prior?.items_seen ?? 0 };
      const seen = [];
      for (const raw of response.items) {
        const comment = normalizeReviewComment(raw);
        await upsertComment(client, w, p, repoId, { ...comment, raw: { id: raw.id, pull_request_url: raw.pull_request_url } });
        seen.push(comment.commentKey);
      }
      if (mode === 'full') await markDeletedComments(client, w, p, repoId, 'review_comment', seen);
      return { changed: true, etag: response.etag, lastModified: response.lastModified, itemsSeen: seen.length, cursor: response.items[0]?.updated_at || null };
    });

    // 7. Reviews per PR (incremental: open PRs, updated PRs, or full).
    await withSource(context, 'reviews', 'reviews', async (prior) => {
      const previous = prior?.details || {};
      const prFetched = previous.prUpdated || {};
      const nextFetched = { ...prFetched };
      let count = 0;
      const failures = [];
      for (const pull of pulls) {
        const needs = mode === 'full' || prFetched[pull.number] !== pull.updatedAt;
        if (!needs) continue;
        try {
          const response = await github.getPaginated(`${repoBase(repo)}/pulls/${pull.number}/reviews`);
          const seen = [];
          for (const raw of response.items) {
            const review = normalizeReview(raw, pull.number);
            await upsertComment(client, w, p, repoId, { ...review, raw: { id: raw.id, state: raw.state, commit_id: raw.commit_id } });
            seen.push(review.commentKey);
            count += 1;
          }
          if (mode === 'full') await markDeletedComments(client, w, p, repoId, 'review', seen, { pullNumber: pull.number });
          nextFetched[pull.number] = pull.updatedAt;
        } catch (error) {
          failures.push({ pullNumber: pull.number, error: errorCode(error) });
        }
      }
      return { changed: count > 0, itemsSeen: count, details: { prUpdated: nextFetched, failures }, status: failures.length ? 'partial' : 'ok', partialReason: failures.length ? 'reviews_partial' : null };
    });

    // 8. Releases & tags.
    await withSource(context, 'releases', 'releases', async (prior) => {
      const response = await getCollection(context, 'releases', `${repoBase(repo)}/releases`);
      if (response.notModified) return { notModified: true, changed: false, etag: response.etag, lastModified: response.lastModified, itemsSeen: prior?.items_seen ?? 0 };
      const releases = response.items.map(normalizeRelease);
      for (const release of releases) await upsertRelease(client, w, p, repoId, release);
      const deleted = (await client.query('SELECT tag_name FROM ops_releases WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId])).rows
        .map((row) => row.tag_name).filter((tag) => !releases.some((release) => release.tagName === tag));
      for (const tag of deleted) await client.query('DELETE FROM ops_releases WHERE w=$1 AND p=$2 AND repo_id=$3 AND tag_name=$4', [w, p, repoId, tag]);
      return { changed: true, etag: response.etag, lastModified: response.lastModified, itemsSeen: releases.length };
    });
    await withSource(context, 'tags', 'tags', async (prior) => {
      const response = await getCollection(context, 'tags', `${repoBase(repo)}/tags`);
      if (response.notModified) return { notModified: true, changed: false, etag: response.etag, lastModified: response.lastModified, itemsSeen: prior?.items_seen ?? 0 };
      const tags = response.items.map(normalizeTag).filter((tag) => tag.commitSha);
      for (const tag of tags) await upsertTag(client, w, p, repoId, tag);
      return { changed: true, etag: response.etag, lastModified: response.lastModified, itemsSeen: tags.length };
    });

    // 9. Branch head & history commit metadata for tracked/product branches.
    const productPatterns = config.products.flatMap((product) => product.branchPatterns || []);
    const trackedBranches = branches.filter((branch) => trackedBranch(repoConfig, branch.name));
    const historyDepth = Math.max(1, Math.min(50, repoConfig.historyCommits || 15));
    const commitCache = new Map();
    const existingCommitsRows = (await client.query('SELECT sha, files_complete, jsonb_array_length(files) AS file_count FROM ops_commits WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId])).rows;
    const existingCommitInfo = new Map(existingCommitsRows.map((row) => [row.sha, row]));
    const needDetail = (sha) => {
      const info = existingCommitInfo.get(sha);
      return !info || (!info.files_complete && (info.file_count || 0) === 0);
    };
    const fetchCommitDetail = async (sha) => {
      if (commitCache.has(sha)) return commitCache.get(sha);
      try {
        const response = await github.getJson(`${repoBase(repo)}/commits/${sha}`);
        const commit = normalizeCommit(response.data);
        await upsertCommit(client, w, p, repoId, commit);
        commitCache.set(sha, commit);
        existingCommitInfo.set(sha, { sha, files_complete: commit.filesComplete, file_count: commit.files?.length || 0 });
        return commit;
      } catch (error) {
        if (error instanceof GitHubReadError && ['not_found', 'provider_unexpected_status'].includes(error.code)) {
          commitCache.set(sha, null); return null;
        }
        throw error;
      }
    };
    await withSource(context, 'commits', 'commits', async (prior) => {
      const previous = prior?.details || {};
      const histories = { ...(previous.histories || {}) };
      const failures = [];
      let count = 0;
      for (const branch of trackedBranches) {
        const isProductBranch = productPatterns.some((pattern) => new RegExp(pattern).test(branch.name));
        const branchHead = branch.headSha;
        if (histories[branch.name] === branchHead && existingCommitInfo.has(branchHead) && (!isProductBranch || existingCommitInfo.get(branchHead)?.files_complete)) continue;
        try {
          if (isProductBranch) {
            const listResponse = await github.getJson(`${repoBase(repo)}/commits`, { query: { sha: branch.name, per_page: historyDepth } });
            const listItems = Array.isArray(listResponse.data) ? listResponse.data : [];
            for (const raw of listItems) {
              const summary = normalizeCommit(raw);
              await upsertCommit(client, w, p, repoId, summary);
              count += 1;
              if (!commitCache.has(summary.sha)) commitCache.set(summary.sha, summary);
            }
            for (const raw of listItems) {
              if (needDetail(raw.sha)) await fetchCommitDetail(raw.sha);
            }
          } else {
            if (needDetail(branchHead)) await fetchCommitDetail(branchHead);
          }
          histories[branch.name] = branchHead;
        } catch (error) {
          failures.push({ branch: branch.name, error: errorCode(error) });
        }
      }
      return {
        changed: count > 0, itemsSeen: count, status: failures.length ? 'partial' : 'ok', partialReason: failures.length ? 'commits_partial' : null,
        details: { histories, failures },
      };
    });

    // 10. Relevant documentation at resolved refs (configured + docs changed by open PRs).
    const branchHeadCommitDates = new Map();
    for (const row of (await client.query(`SELECT b.name, b.head_sha, c.committed_at FROM ops_branches b LEFT JOIN ops_commits c
      ON c.w=b.w AND c.p=b.p AND c.repo_id=b.repo_id AND c.sha=b.head_sha WHERE b.w=$1 AND b.p=$2 AND b.repo_id=$3`, [w, p, repoId])).rows) {
      if (row.committed_at) branchHeadCommitDates.set(row.head_sha, iso(row.committed_at));
    }
    const commentBodies = (await client.query('SELECT comment_key, body, created_at FROM ops_comments WHERE w=$1 AND p=$2 AND repo_id=$3 AND deleted_at IS NULL ORDER BY created_at DESC NULLS LAST LIMIT 900', [w, p, repoId])).rows;
    const docTargets = [];
    for (const docSpec of repoConfig.documents || []) {
      for (const ref of docSpec.refs || [repoConfig.defaultBranch || 'main']) {
        const refSha = branchByName.get(ref)?.headSha || (/^[0-9a-f]{40}$/.test(ref) ? ref : null);
        if (!refSha) continue;
        docTargets.push({ path: docSpec.path, ref, refSha, required: docSpec.required === true, stateKey: `docs:${docSpec.path}@${ref}` });
      }
    }
    if (repoConfig.discoverPrDocuments !== false) {
      const discover = /(?:^AGENTS\.md$|^docs\/.*(?:handoff|next-level|readiness|ownership|verification|forge|SPEC|STATUS)|^docs\/(?:SPEC|STATUS)\.md$)/i;
      for (const pull of pulls.filter((item) => item.state === 'open')) {
        for (const file of pull.files || []) {
          const path = file.path || file.filename;
          if (!path || !/\.(?:md|json)$/i.test(path) || !discover.test(path)) continue;
          if (docTargets.some((target) => target.path === path && target.refSha === pull.headSha)) continue;
          docTargets.push({ path, ref: `pull/${pull.number}`, refSha: pull.headSha, required: false, stateKey: `docs:${path}@pull/${pull.number}@${pull.headSha.slice(0, 12)}` });
        }
      }
    }
    if (repoConfig.discoverReferencedDocuments !== false) {
      const referenced = [];
      for (const row of commentBodies) for (const ref of extractBlobDocumentReferences(row.body, repo, {limit: 8})) referenced.push({...ref, referencedBy: `comment:${row.comment_key}`, referencedAt: iso(row.created_at)});
      for (const pull of pulls) for (const ref of extractBlobDocumentReferences(`${pull.title || ''}\n${pull.body || ''}`, repo, {limit: 6})) referenced.push({...ref, referencedBy: `pull:${pull.number}`, referencedAt: iso(pull.updatedAt || pull.createdAt)});
      // Resolve short commit references to immutable full SHAs; fetch commit
      // metadata only for a bounded set of recently referenced commits so a
      // published handoff is interpreted with its siblings from the same commit.
      const refCommitOrder = [];
      const refCommitSeen = new Set();
      for (const target of referenced.slice(0, 32)) {
        let fullSha = target.refSha;
        if (fullSha.length < 40) {
          const row = (await client.query('SELECT sha FROM ops_commits WHERE w=$1 AND p=$2 AND repo_id=$3 AND sha LIKE $4 ORDER BY committed_at DESC NULLS LAST LIMIT 1', [w, p, repoId, `${fullSha}%`])).rows[0];
          fullSha = row?.sha || null;
        }
        if (fullSha && /^[0-9a-f]{40}$/.test(fullSha)) {
          if (fullSha !== target.refSha) {
            target.refSha = fullSha;
            target.ref = `commit/${fullSha}`;
            target.stateKey = `docs:${target.path}@commit/${fullSha}`;
          }
          if (!refCommitSeen.has(fullSha)) { refCommitSeen.add(fullSha); refCommitOrder.push(fullSha); }
        }
        if (docTargets.some(item => item.path === target.path && item.refSha === target.refSha)) continue;
        docTargets.push(target);
      }
      let refCommitBudget = 8;
      for (const sha of refCommitOrder.slice(0, 8)) {
        const row = (await client.query('SELECT sha, committed_at, files, files_complete FROM ops_commits WHERE w=$1 AND p=$2 AND repo_id=$3 AND sha=$4', [w, p, repoId, sha])).rows[0];
        let files = row?.files || [];
        let complete = row?.files_complete === true;
        if (!complete && refCommitBudget > 0) {
          refCommitBudget -= 1;
          try {
            const response = await github.getJson(`${repoBase(repo)}/commits/${sha}`);
            const commit = normalizeCommit(response.data);
            await upsertCommit(client, w, p, repoId, commit);
            files = commit.files || [];
            complete = commit.filesComplete === true;
            context.rawChanged = true;
          } catch { /* bounded; retry on a later sync */ }
        }
        if (complete && files.length) {
          for (const target of extractCommitDocumentReferences([{sha, committedAt: iso(row?.committed_at), files}], repo, {limit: 8})) {
            if (docTargets.some(item => item.path === target.path && item.refSha === target.refSha)) continue;
            docTargets.push(target);
          }
        }
      }
      // Also discover documentation changed by other recently synchronized
      // complete commits (bounded, newest first) without hardcoded paths.
      const completeCommitDocs = (await client.query('SELECT sha, committed_at, files FROM ops_commits WHERE w=$1 AND p=$2 AND repo_id=$3 AND files_complete=true AND jsonb_array_length(files)>0 ORDER BY committed_at DESC NULLS LAST LIMIT 80', [w, p, repoId])).rows
        .map(row => ({sha: row.sha, committedAt: iso(row.committed_at), files: row.files || []}));
      let commitDocCount = 0;
      for (const target of extractCommitDocumentReferences(completeCommitDocs, repo, {limit: 24})) {
        if (docTargets.some(item => item.path === target.path && item.refSha === target.refSha)) continue;
        docTargets.push(target);
        commitDocCount += 1;
        if (commitDocCount >= 24) break;
      }
    }
    // Reviewable source files (packaging scripts, license policy, independent workspace manifests)
    // at candidate/packaging-reviewed commits and active integration branch heads.
    const reviewPaths = repoConfig.reviewDocumentPaths || [];
    if (reviewPaths.length) {
      const reviewRefs = [];
      const defaultBranchHead = branchByName.get(repoConfig.defaultBranch || 'main')?.headSha;
      if (defaultBranchHead) reviewRefs.push({ tag: repoConfig.defaultBranch || 'main', ref: repoConfig.defaultBranch || 'main', refSha: defaultBranchHead });
      for (const pattern of repoConfig.reviewBranchPatterns || []) {
        for (const branch of branches) {
          if (new RegExp(pattern).test(branch.name) && !reviewRefs.some((item) => item.refSha === branch.headSha && item.ref === branch.name)) {
            reviewRefs.push({ tag: branch.name, ref: branch.name, refSha: branch.headSha });
          }
        }
      }
      const reviewedShas = new Set();
      for (const row of commentBodies) {
        const text = row.body || '';
        for (const regex of [
          /Packaging review for\s+`?([0-9a-f]{7,40})`?/gi,
          /Candidate commit:\*{0,2}\s*`?([0-9a-f]{7,40})`?/gi,
          /early gate finding on\s+`?([0-9a-f]{7,40})`?/gi,
        ]) {
          for (const match of text.matchAll(regex)) reviewedShas.add(match[1].toLowerCase());
        }
      }
      for (const sha of [...reviewedShas].slice(0, 12)) reviewRefs.push({ tag: `commit/${sha}`, ref: sha, refSha: sha });
      for (const path of reviewPaths) {
        for (const targetRef of reviewRefs) {
          if (docTargets.some((target) => target.path === path && target.refSha === targetRef.refSha)) continue;
          docTargets.push({
            path, ref: targetRef.ref, refSha: targetRef.refSha, required: false,
            stateKey: `docs:${path}@${targetRef.tag}`, reviewDocument: true,
          });
        }
      }
    }
    await withSource(context, 'documents', 'documents', async () => {
      const failures = [];
      let imported = 0;
      let unchanged = 0;
      const seenRequired = [];
      for (const target of docTargets) {
        const docState = states.get(target.stateKey);
        const priorState = docState ? { etag: docState.etag, last_modified: docState.last_modified } : null;
        // Git object content at a fixed SHA is immutable. When the resolved
        // ref SHA has not changed, reuse the already-imported document with no
        // GitHub request at all (branch head changes resolve a new SHA).
        const priorDetails = docState?.details || {};
        if (docState && priorDetails.refSha === target.refSha &&
            ['ok', 'not_modified'].includes(docState.status) &&
            (priorDetails.absent === true || docState.etag || priorDetails.blobSha)) {
          unchanged += 1;
          if (target.required) seenRequired.push(target);
          continue;
        }
        try {
          const encodedPath = target.path.split('/').map((segment) => encodeURIComponent(segment)).join('/');
          const response = await github.getText(`${repoBase(repo)}/contents/${encodedPath}`, {
            query: { ref: target.refSha }, accept: 'application/vnd.github.raw',
            conditional: priorState ? { etag: priorState.etag, lastModified: priorState.last_modified } : undefined,
            allowNotFound: true,
          });
          if (response.notFound) {
            if (!target.required) {
              unchanged += 1;
              await setSyncState(client, w, p, repoId, {
                sourceKey: target.stateKey, sourceType: 'document', status: 'ok', errorCode: null,
                lastAttemptAt: new Date(now).toISOString(), lastSuccessAt: new Date(now).toISOString(),
                itemsSeen: 0, details: { path: target.path, ref: target.ref, refSha: target.refSha, absent: true },
              });
              continue;
            }
            throw new GitHubReadError('document_not_found');
          }
          if (response.notModified) {
            unchanged += 1;
            await setSyncState(client, w, p, repoId, { sourceKey: target.stateKey, sourceType: 'document', status: 'not_modified', etag: priorState.etag, lastModified: priorState.last_modified, lastAttemptAt: new Date(now).toISOString(), lastSuccessAt: new Date(now).toISOString(), itemsSeen: 1 });
            if (target.required) seenRequired.push(target);
            continue;
          }
          const content = response.text ?? '';
          const blobSha = gitBlobSha(content);
          const htmlUrl = `${repo.htmlUrl}/blob/${target.refSha}/${target.path}`;
          const refHeadCommittedAt = branchHeadCommitDates.get(target.refSha)
            || (await client.query('SELECT committed_at FROM ops_commits WHERE w=$1 AND p=$2 AND repo_id=$3 AND sha=$4', [w, p, repoId, target.refSha])).rows[0]?.committed_at || null;
          await upsertDocument(client, w, p, repoId, {
            path: target.path, ref: target.ref, refSha: target.refSha, blobSha, revision: target.refSha, content, htmlUrl,
            sourceTimestamp: refHeadCommittedAt ? iso(refHeadCommittedAt) : null,
            provenance: { repository: repoId, source: 'github_rest_contents', ref: target.ref, refSha: target.refSha, blobSha, refHeadCommittedAt: refHeadCommittedAt ? iso(refHeadCommittedAt) : null, required: target.required },
          });
          await setSyncState(client, w, p, repoId, { sourceKey: target.stateKey, sourceType: 'document', status: 'ok', etag: response.headers.etag, lastModified: response.headers.lastModified, lastAttemptAt: new Date(now).toISOString(), lastSuccessAt: new Date(now).toISOString(), itemsSeen: 1, details: { path: target.path, ref: target.ref, refSha: target.refSha, blobSha } });
          imported += 1;
          if (target.required) seenRequired.push(target);
        } catch (error) {
          const code = errorCode(error);
          failures.push({ path: target.path, ref: target.ref, required: target.required, error: code });
          await setSyncState(client, w, p, repoId, { sourceKey: target.stateKey, sourceType: 'document', status: 'error', errorCode: code, lastAttemptAt: new Date(now).toISOString(), lastSuccessAt: docState?.last_success_at || null, details: { path: target.path, ref: target.ref, refSha: target.refSha } });
        }
      }
      const requiredFailures = failures.filter((failure) => failure.required);
      return {
        changed: imported > 0, itemsSeen: imported + unchanged, status: failures.length ? 'partial' : 'ok',
        partialReason: failures.length ? (requiredFailures.length ? 'required_document_failed' : 'document_partial') : null,
        details: { imported, unchanged, failures },
      };
    });

    // 11. Referenced commits (shas mentioned in imported PRs/comments/documents/releases).
    const referenced = new Set();
    const gather = (text) => { for (const sha of extractShasFromText(text)) referenced.add(sha); };
    for (const pull of pulls) { gather(pull.body); for (const commit of pull.commits || []) if (commit.sha) referenced.add(commit.sha); }
    const commentRows = (await client.query('SELECT body FROM ops_comments WHERE w=$1 AND p=$2 AND repo_id=$3 AND deleted_at IS NULL', [w, p, repoId])).rows;
    for (const row of commentRows) gather(row.body);
    const docRows = (await client.query('SELECT content FROM ops_documents WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId])).rows;
    for (const row of docRows) gather(row.content);
    for (const branch of trackedBranches) referenced.add(branch.headSha);
    let referencedFetched = 0;
    let referencedSkipped = 0;
    let referencedPending = 0;
    const refFailures = [];
    const refBefore = github.stats();
    let budget = 20;
    for (const sha of referenced) {
      if (!needDetail(sha)) continue;
      if (budget <= 0) { referencedPending += 1; continue; }
      budget -= 1;
      try {
        const commit = await fetchCommitDetail(sha);
        if (commit) referencedFetched += 1; else referencedSkipped += 1;
      } catch (error) {
        refFailures.push({ sha, error: errorCode(error) });
      }
    }
    const refDelta = statsDelta(refBefore, github.stats());
    if (referencedFetched > 0) context.rawChanged = true;
    const currentRef = await setSyncState(client, w, p, repoId, {
      sourceKey: 'referenced_commits', sourceType: 'referenced_commits',
      status: refFailures.length ? 'error' : 'ok', errorCode: refFailures[0]?.error || null,
      lastAttemptAt: new Date(now).toISOString(), lastSuccessAt: new Date(now).toISOString(),
      itemsSeen: referencedFetched,
      details: { fetched: referencedFetched, skipped: referencedSkipped, pending: referencedPending, failures: refFailures.slice(0, 10) },
    });
    context.summary.referenced_commits = {
      status: currentRef.status, itemsSeen: referencedFetched, errorCode: currentRef.error_code || null,
      changed: referencedFetched > 0, requests: refDelta.requests, conditional: refDelta.conditional,
      notModified: refDelta.notModified, pending: referencedPending,
    };

    // 12. Checks & commit statuses for PR head revisions (avoid duplicate traffic).
    const checkState = states.get('checks');
    const fetchedShas = new Set(checkState?.details?.fetchedShas || []);
    await withSource(context, 'checks', 'checks', async (prior) => {
      const nextFetched = new Set(fetchedShas);
      let count = 0;
      const failures = [];
      for (const pull of pulls) {
        const sha = pull.headSha;
        if (!sha) continue;
        if (mode !== 'full' && nextFetched.has(sha)) continue;
        try {
          const checkResponse = await github.getJson(`${repoBase(repo)}/commits/${sha}/check-runs`, { query: { filter: 'all', per_page: 100 } });
          const checkData = checkResponse.data;
          if (!checkData || !Array.isArray(checkData.check_runs) || checkData.total_count !== checkData.check_runs.length || checkData.check_runs.length >= 100 || checkResponse.headers.link?.next) {
            throw new GitHubReadError('checks_incomplete');
          }
          const statusResponse = await github.getJson(`${repoBase(repo)}/commits/${sha}/status`);
          const checks = [
            ...checkData.check_runs.map(normalizeCheckRun),
            ...((statusResponse.data?.statuses || []).map(normalizeStatus)),
          ];
          await replaceChecks(client, w, p, repoId, sha, checks);
          count += checks.length;
          nextFetched.add(sha);
        } catch (error) {
          if (error instanceof GitHubReadError && error.code === 'not_found') { nextFetched.add(sha); continue; }
          failures.push({ pullNumber: pull.number, sha: sha.slice(0, 12), error: errorCode(error) });
        }
      }
      return { changed: count > 0, itemsSeen: count, status: failures.length ? 'partial' : 'ok', partialReason: failures.length ? 'checks_partial' : null, details: { fetchedShas: [...nextFetched], failures } };
    });

    const failed = context.errors.length > 0;
    const status = failed ? 'partial' : 'ok';
    const telemetryEnd = github.stats();
    const runDelta = statsDelta(telemetryStart, telemetryEnd);
    const rateLimit = github.rateLimit();
    const telemetry = {
      runAt: new Date(now).toISOString(), mode, trigger,
      requests: runDelta.requests, conditional: runDelta.conditional, notModified: runDelta.notModified,
      retries: runDelta.retries, rateLimitedWaits: runDelta.rateLimitWaits,
      rawChanged: context.rawChanged || failed,
      rateLimit: { limit: rateLimit.limit, remaining: rateLimit.remaining, resetAt: rateLimit.resetAt ? new Date(rateLimit.resetAt).toISOString() : null },
      cumulativeRequests: telemetryEnd.absoluteRequests,
    };
    await updateRepositoryStatus(client, w, p, repoId, {
      syncStatus: status, lastError: failed ? context.errors.map((item) => `${item.sourceKey}:${item.error}`).join(', ').slice(0, 500) : null,
      lastSyncedAt: new Date(now).toISOString(), lastFullSyncAt: mode === 'full' ? new Date(now).toISOString() : undefined,
    });
    await updateRepoTelemetry(client, w, p, repoId, telemetry);
    await finishSyncRun(client, w, p, runId, { status, summary: { mode, sources: context.summary, errors: context.errors, telemetry } });
    return { status, repoId, runId, sources: context.summary, errors: context.errors, branches, pulls, rawChanged: telemetry.rawChanged, telemetry };
  } catch (error) {
    const code = errorCode(error);
    await updateRepositoryStatus(client, w, p, repoId, { syncStatus: 'error', lastError: code, lastSyncedAt: new Date(now).toISOString() });
    const statsEnd = github.stats();
    const runDelta = statsDelta(telemetryStart, statsEnd);
    await finishSyncRun(client, w, p, runId, { status: 'error', summary: { mode, sources: context.summary, errors: [...context.errors, { sourceKey: 'sync', error: code }], telemetry: { requests: runDelta.requests, conditional: runDelta.conditional, notModified: runDelta.notModified } } });
    return { status: 'error', repoId, runId, sources: context.summary, errors: [...context.errors, { sourceKey: 'sync', error: code }], error: code, rawChanged: true };
  }
}

function pullRowToEvidence(row) {
  return {
    number: row.number, title: row.title, state: row.state, draft: row.draft, merged: row.merged,
    mergedAt: iso(row.merged_at), closedAt: iso(row.closed_at), baseRef: row.base_ref, baseSha: row.base_sha,
    headRef: row.head_ref, headSha: row.head_sha, authorLogin: row.author_login, authorId: row.raw?.user?.id != null ? String(row.raw.user.id) : null,
    mergedBy: row.merged_by, mergeCommitSha: row.merge_commit_sha, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    body: row.body || '', htmlUrl: row.html_url, files: row.files || [], commits: row.commits || [], raw: row.raw || {},
  };
}
