// Historical replay harness for the sanitized RizzDAW fixture. Replays evidence
// as observed at a point in time, preserving chronology, duplicate delivery,
// out-of-order arrival, missing events and reconciliation restarts.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { validateConfig } from '../../apps/api/operations/config.mjs';
import { extractModel } from '../../apps/api/operations/extract.mjs';
import { reconcile } from '../../apps/api/operations/drift.mjs';

export const FIXTURE_PATH = new URL('./fixtures/rizzdaw-history/corpus.json', import.meta.url);
export const CONFIG_PATH = new URL('../../infra/operations/rizzdaw.config.json', import.meta.url);
export const CANDIDATE_DELTA_PATH = new URL('./fixtures/rizzdaw-091-candidate/delta.json', import.meta.url);
export const REQUIRED_SOURCES = ['repo', 'branches', 'pulls', 'issues', 'issue_comments', 'review_comments', 'reviews', 'releases', 'tags', 'documents', 'commits', 'checks'];

export function loadCorpus() {
  return JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
}
export function loadConfig() {
  return validateConfig(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')));
}
export function loadExtendedCorpus() {
  const base = loadCorpus();
  const delta = JSON.parse(readFileSync(CANDIDATE_DELTA_PATH, 'utf8'));
  const mergeBy = (left, right, keyFn) => {
    const map = new Map();
    for (const item of left || []) map.set(keyFn(item), item);
    for (const item of right || []) {
      const key = keyFn(item);
      map.set(key, left && map.has(key) && typeof item === 'object' && typeof map.get(key) === 'object' ? { ...map.get(key), ...item } : item);
    }
    return [...map.values()];
  };
  return {
    ...base,
    meta: { ...base.meta, extendedWith: delta.meta },
    comments: mergeBy(base.comments, delta.comments, (comment) => comment.commentKey),
    documents: mergeBy(base.documents, delta.documents, (doc) => `${doc.path}|${doc.ref}|${doc.refSha}`),
    commits: mergeBy(base.commits, delta.commits, (commit) => commit.sha),
    branches: mergeBy(base.branches, delta.branches, (branch) => branch.name),
    pulls: mergeBy(base.pulls, delta.pulls, (pull) => String(pull.number)),
  };
}

const ms = (value) => { const parsed = Date.parse(value || 0); return Number.isFinite(parsed) ? parsed : 0; };

export function freshSources(timeMs, overrides = {}) {
  return REQUIRED_SOURCES.map((name) => ({
    sourceKey: name, sourceType: name, status: 'ok', lastSuccessAt: new Date(timeMs).toISOString(),
    lastAttemptAt: new Date(timeMs).toISOString(), itemsSeen: 1, errorCode: null, details: {},
    ...(overrides[name] || {}),
  }));
}

function documentAvailableAt(doc) {
  if (doc.path.endsWith('091-readiness.json')) {
    try {
      const parsed = JSON.parse(doc.content);
      const generated = parsed?.release?.generated_utc;
      if (generated) return ms(generated);
    } catch { /* fall through */ }
  }
  return ms(doc.refHeadCommittedAt || doc.sourceTimestamp || doc.observedAt);
}

function branchHeadAt(branch, timeMs, commitMap) {
  let sha = branch.headSha;
  const seen = new Set();
  let commit = commitMap.get(sha);
  while (commit && ms(commit.committedAt) > timeMs && !seen.has(sha)) {
    seen.add(sha);
    const parent = commit.parents?.[0];
    if (!parent) return sha;
    if (!commitMap.has(parent)) return sha;
    sha = parent;
    commit = commitMap.get(sha);
  }
  return sha;
}

export function evidenceAt(corpus, timeIso, { sources = null, omitComments = [], omitDocuments = [], onlyComments = null, extraComments = [], extraDocuments = [], extraPulls = [], pullBodyPolicy = 'as-of' } = {}) {
  const T = typeof timeIso === 'number' ? timeIso : Date.parse(timeIso);
  const omit = new Set(omitComments);
  const only = onlyComments ? new Set(onlyComments) : null;
  const fullCommitMap = new Map((corpus.commits || []).map((commit) => [commit.sha, commit]));
  const commitsAll = (corpus.commits || []).filter((commit) => ms(commit.committedAt) <= T);
  const branches = (corpus.branches || []).map((branch) => ({ ...branch, headSha: branchHeadAt(branch, T, fullCommitMap) }));
  const pulls = [];
  for (const raw of corpus.pulls || []) {
    if (ms(raw.createdAt) > T) continue;
    const commits = (raw.commits || []).filter((commit) => ms(commit.date) <= T);
    const latestCommit = commits.slice().sort((a, b) => ms(b.date) - ms(a.date))[0];
    const finalUpdated = ms(raw.updatedAt || raw.createdAt);
    const body = pullBodyPolicy === 'as-of' && finalUpdated > T ? '' : (raw.body || '');
    pulls.push({
      ...raw,
      body,
      headSha: latestCommit?.sha || raw.headSha,
      commits,
      updatedAt: new Date(Math.min(finalUpdated || T, T)).toISOString(),
      createdAt: new Date(ms(raw.createdAt)).toISOString(),
    });
  }
  for (const extra of extraPulls) if (ms(extra.createdAt) <= T) pulls.push(extra);
  const comments = [];
  for (const comment of corpus.comments || []) {
    if (ms(comment.createdAt) > T) continue;
    if (omit.has(String(comment.commentKey).split(':').at(-1))) continue;
    if (only && !only.has(String(comment.commentKey).split(':').at(-1))) continue;
    comments.push({ ...comment });
  }
  for (const extra of [...extraComments]) if (ms(extra.createdAt) <= T) comments.push({ ...extra });
  const documents = [];
  for (const doc of corpus.documents || []) {
    if (omitDocuments.includes(doc.path)) continue;
    if (documentAvailableAt(doc) <= T) documents.push({ ...doc });
  }
  for (const doc of extraDocuments) if (documentAvailableAt(doc) <= T) documents.push({ ...doc });
  const releases = (corpus.releases || []).filter((release) => !release.publishedAt || ms(release.publishedAt) <= T);
  const tags = (corpus.tags || []).filter((tag) => ms(tag.observedAt) <= T);
  const checks = (corpus.checks || []).filter((check) => ms(check.completedAt || check.observedAt) <= T);
  return {
    repository: { ...corpus.repository },
    branches, commits: commitsAll, pulls, comments, documents, releases, tags, checks,
    sources: sources || freshSources(T),
  };
}

export function replayStep(config, corpus, timeIso, { previousFindings = [], corrections = [], sources = null, evidenceOptions = {}, ...evidenceOptionOverrides } = {}) {
  const T = typeof timeIso === 'number' ? timeIso : Date.parse(timeIso);
  const evidence = evidenceAt(corpus, T, { sources, ...evidenceOptionOverrides, ...evidenceOptions });
  const model = extractModel(config, evidence, { corrections, now: T });
  const result = reconcile(config, model, { now: T, sources: evidence.sources, previousFindings, corrections });
  return { time: new Date(T).toISOString(), model, evidence, result, findings: result.findings };
}

export function correlateFindings(findings, category) {
  return (findings || []).filter((finding) => finding.category === category);
}

export function findingBySubject(findings, subjectPart) {
  return (findings || []).find((finding) => String(finding.subjectKey || '').includes(subjectPart)) || null;
}

export function activeSummaries(result) {
  return result.activeFindings.map((finding) => ({ id: finding.id, category: finding.category, subjectKey: finding.subjectKey, title: finding.title })).sort((a, b) => a.category.localeCompare(b.category) || a.id.localeCompare(b.id));
}

export function cloneCorpus(corpus) {
  return JSON.parse(JSON.stringify(corpus));
}

export function addReadinessVersion(corpus, { generatedAt, mutate }) {
  const next = cloneCorpus(corpus);
  const base = next.documents.filter((doc) => doc.path.endsWith('091-readiness.json'))
    .sort((a, b) => String(b.refHeadCommittedAt || '').localeCompare(String(a.refHeadCommittedAt || '')))[0];
  const json = JSON.parse(base.content);
  mutate(json);
  json.release.generated_utc = generatedAt;
  const content = JSON.stringify(json, null, 2);
  const refSha = createHash('sha1').update(`closure-${generatedAt}`).digest('hex');
  const revisionTime = new Date(Math.max(Date.parse(generatedAt), Date.parse(base.refHeadCommittedAt || 0)) + 60_000).toISOString();
  next.documents.push({
    ...base,
    ref: 'fixture/closure-update',
    refSha,
    blobSha: createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0${content}`).digest('hex'),
    content,
    htmlUrl: base.htmlUrl,
    observedAt: generatedAt,
    // The closure revision supersedes earlier document versions in authoritative selection
    // while its content becomes available at the closure step's generated time.
    refHeadCommittedAt: revisionTime,
  });
  return next;
}

export function syntheticComment({ id, pullNumber = 2, authorLogin = 'mojomast', body, createdAt, updatedAt = createdAt }) {
  return {
    commentKey: `issue_comment:${id}`, kind: 'issue_comment', number: pullNumber, issueNumber: pullNumber, pullNumber,
    authorLogin, authorId: null, body, createdAt, updatedAt,
    htmlUrl: `https://github.com/mojomast/rizzdaw/pull/${pullNumber}#issuecomment-${id}`,
    reviewState: null, commitId: null, path: null, inReplyToId: null,
  };
}
