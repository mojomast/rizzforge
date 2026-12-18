// Canonical raw-evidence helpers. External text is always retained as data and
// never interpreted as instructions or executed.

import { createHash } from 'node:crypto';

export function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`).join(',')}}`;
}

export function sha256(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : canonicalize(value)).digest('hex');
}

export function gitBlobSha(content) {
  const text = typeof content === 'string' ? content : JSON.stringify(content);
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export function iso(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function htmlUrlForComment(comment) {
  return typeof comment.html_url === 'string' && /^https:\/\/github\.com\//.test(comment.html_url) ? comment.html_url : null;
}

export function numberFromIssueUrl(url) {
  const match = /\/issues\/(\d+)(?:$|[?#])/.exec(String(url || ''));
  return match ? Number(match[1]) : null;
}

export function normalizePull(raw) {
  return {
    number: raw.number,
    title: raw.title || '',
    state: raw.state || 'open',
    draft: raw.draft === true,
    merged: raw.merged === true || Boolean(raw.merged_at),
    mergedAt: iso(raw.merged_at),
    closedAt: iso(raw.closed_at),
    baseRef: raw.base?.ref || null,
    baseSha: raw.base?.sha || null,
    headRef: raw.head?.ref || null,
    headSha: raw.head?.sha || null,
    authorLogin: raw.user?.login || null,
    authorId: raw.user?.id != null ? String(raw.user.id) : null,
    mergedBy: raw.merged_by?.login || null,
    mergeCommitSha: raw.merge_commit_sha || null,
    createdAt: iso(raw.created_at),
    updatedAt: iso(raw.updated_at),
    body: typeof raw.body === 'string' ? raw.body : '',
    htmlUrl: raw.html_url || null,
  };
}

export function normalizeIssueComment(raw, pullNumbers = new Set()) {
  const issueNumber = numberFromIssueUrl(raw.issue_url);
  return {
    commentKey: `issue_comment:${raw.id}`,
    kind: 'issue_comment',
    number: issueNumber,
    issueNumber,
    pullNumber: pullNumbers.has(issueNumber) ? issueNumber : null,
    authorLogin: raw.user?.login || null,
    authorId: raw.user?.id != null ? String(raw.user.id) : null,
    body: typeof raw.body === 'string' ? raw.body : '',
    createdAt: iso(raw.created_at),
    updatedAt: iso(raw.updated_at),
    htmlUrl: raw.html_url || null,
    reviewState: null,
    commitId: null,
    path: null,
    inReplyToId: null,
  };
}

export function normalizeReview(raw, pullNumber) {
  return {
    commentKey: `review:${raw.id}`,
    kind: 'review',
    number: pullNumber,
    issueNumber: pullNumber,
    pullNumber,
    authorLogin: raw.user?.login || null,
    authorId: raw.user?.id != null ? String(raw.user.id) : null,
    body: typeof raw.body === 'string' ? raw.body : '',
    createdAt: iso(raw.submitted_at || raw.created_at),
    updatedAt: iso(raw.submitted_at || raw.updated_at),
    htmlUrl: raw.html_url || null,
    reviewState: raw.state || null,
    commitId: raw.commit_id || null,
    path: null,
    inReplyToId: null,
  };
}

export function normalizeReviewComment(raw, pullNumber = null) {
  const resolvedPull = pullNumber ?? numberFromIssueUrl(raw.pull_request_url);
  return {
    commentKey: `review_comment:${raw.id}`,
    kind: 'review_comment',
    number: resolvedPull,
    issueNumber: resolvedPull,
    pullNumber: resolvedPull,
    authorLogin: raw.user?.login || null,
    authorId: raw.user?.id != null ? String(raw.user.id) : null,
    body: typeof raw.body === 'string' ? raw.body : '',
    createdAt: iso(raw.created_at),
    updatedAt: iso(raw.updated_at),
    htmlUrl: raw.html_url || null,
    reviewState: null,
    commitId: raw.commit_id || null,
    path: raw.path || null,
    inReplyToId: raw.in_reply_to_id != null ? String(raw.in_reply_to_id) : null,
  };
}

export function normalizeCommit(raw) {
  const files = Array.isArray(raw.files)
    ? raw.files.slice(0, 400).map((file) => ({
      path: file.filename || file.path || '',
      status: file.status || null,
      additions: Number.isFinite(file.additions) ? file.additions : null,
      deletions: Number.isFinite(file.deletions) ? file.deletions : null,
      previousPath: file.previous_filename || null,
    })).filter((file) => file.path)
    : [];
  // GitHub's stats.total counts changed lines, not files. A commit file list is
  // complete when it was not truncated and its per-file line totals agree with
  // the aggregate stats (or stats were not supplied).
  const additions = files.reduce((sum, file) => sum + (file.additions || 0), 0);
  const deletions = files.reduce((sum, file) => sum + (file.deletions || 0), 0);
  const statsAgree = !raw.stats || (additions === (raw.stats.additions ?? additions) && deletions === (raw.stats.deletions ?? deletions));
  return {
    sha: raw.sha,
    treeSha: raw.commit?.tree?.sha || null,
    parents: Array.isArray(raw.parents) ? raw.parents.map((parent) => parent.sha).filter(Boolean) : [],
    message: raw.commit?.message || '',
    authorName: raw.commit?.author?.name || null,
    authorLogin: raw.author?.login || null,
    authoredAt: iso(raw.commit?.author?.date),
    committedAt: iso(raw.commit?.committer?.date),
    htmlUrl: raw.html_url || null,
    files,
    filesComplete: Array.isArray(raw.files) && raw.files.length < 400 && statsAgree,
  };
}

export function normalizeBranch(raw) {
  return { name: raw.name, headSha: raw.commit?.sha || raw.sha, protected: raw.protected === true };
}

export function normalizeRelease(raw) {
  return {
    tagName: raw.tag_name || '',
    name: raw.name || raw.tag_name || '',
    publishedAt: iso(raw.published_at),
    draft: raw.draft === true,
    prerelease: raw.prerelease === true,
    htmlUrl: raw.html_url || null,
    targetCommitish: raw.target_commitish || null,
    assets: Array.isArray(raw.assets) ? raw.assets.map((asset) => ({
      name: asset.name, size: asset.size, digest: asset.digest || null, downloadUrl: asset.browser_download_url || null,
    })) : [],
  };
}

export function normalizeTag(raw) {
  return { name: raw.name, commitSha: raw.commit?.sha || null };
}

export function normalizeCheckRun(raw) {
  return {
    kind: 'check_run',
    checkKey: String(raw.id ?? `${raw.name}:${raw.started_at || ''}`),
    name: raw.name || 'check',
    status: raw.status || null,
    conclusion: raw.conclusion || null,
    appSlug: raw.app?.slug || null,
    detailsUrl: raw.details_url || null,
    startedAt: iso(raw.started_at),
    completedAt: iso(raw.completed_at),
  };
}

export function normalizeStatus(raw) {
  return {
    kind: 'status',
    checkKey: String(raw.id ?? `${raw.context}:${raw.created_at || ''}`),
    name: raw.context || 'status',
    status: raw.state || null,
    conclusion: raw.state === 'success' ? 'success' : raw.state === 'failure' ? 'failure' : (raw.state || null),
    appSlug: raw.creator?.login || null,
    detailsUrl: raw.target_url || null,
    startedAt: iso(raw.created_at),
    completedAt: iso(raw.updated_at),
  };
}

export function emptyEvidence() {
  return {
    repository: null,
    branches: [],
    commits: [],
    pulls: [],
    issues: [],
    comments: [],
    documents: [],
    releases: [],
    tags: [],
    checks: [],
    sources: [],
  };
}

export function stripCodeFences(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-zA-Z0-9_-]*\n?/g, '\n'));
}

export function truncate(text, max = 500) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
