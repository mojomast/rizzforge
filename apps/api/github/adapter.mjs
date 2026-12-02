import { classicRequirements, producerRoster, verifyRequiredRuns, verifyReviewSet } from './rules.mjs';
import { baseRef, checkName, decimal, method, positiveInt, providerId, sha, tokenId, utc } from './values.mjs';

export const GITHUB_API_VERSION = '2026-03-10';
const scopes = {
  poll: { metadata: 'read', pull_requests: 'read', checks: 'read' },
  merge: { metadata: 'read', contents: 'write', pull_requests: 'read' },
};
const policyScopes = { ...scopes.poll, administration: 'read', contents: 'read' };

export class GitHubError extends Error {
  constructor(code) {
    super(code);
    this.name = 'GitHubError';
    this.code = code;
  }
}
const deny = code => { throw new GitHubError(code); };
const bearer = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,8192}$/.test(value);
const repoPath = value => typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(value) && !value.split('/').some(s => s === '.' || s === '..');

export function createGitHubAdapter({ fetch: send, loadMapping, getAppJwt, clock = Date.now,
  enableFixtureMerge = false, timeoutMs = 5000 }) {
  if (![send, loadMapping, getAppJwt, clock].every(fn => typeof fn === 'function') ||
      !positiveInt(timeoutMs) || timeoutMs > 30_000) deny('invalid_adapter_config');
  const origin = enableFixtureMerge === true ? 'https://github.fixture.invalid' : 'https://api.github.com';

  async function request(path, token, verb = 'GET', body) {
    try {
      return await send(`${origin}${path}`, {
        method: verb, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`,
          'x-github-api-version': GITHUB_API_VERSION, ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body }),
      });
    } catch { deny('provider_unavailable'); }
  }
  async function read(response, expected) {
    if (response.status !== expected) {
      if (response.status === 429 || (response.status === 403 &&
          (response.headers.get('retry-after') || response.headers.get('x-ratelimit-remaining') === '0'))) deny('rate_limited');
      if ([401, 403, 404].includes(response.status)) deny('provider_access_denied');
      deny('provider_unavailable');
    }
    try { return await response.json(); } catch { deny('provider_invalid_response'); }
  }
  function validate(context, target) {
    if (![context?.workspaceId, context?.projectId, context?.principalId].every(tokenId) ||
        !decimal(target?.repositoryId) || !positiveInt(target?.pullNumber)) deny('invalid_provider_target');
  }
  async function mappingFor(context, repositoryId, purpose, policy) {
    let row;
    try { row = await loadMapping({ ...context, repositoryId, purpose }); } catch { deny('mapping_unavailable'); }
    if (row?.active !== true || row.workspaceId !== context.workspaceId || row.projectId !== context.projectId ||
        row.principalId !== context.principalId || row.repositoryId !== repositoryId || row.purpose !== purpose ||
        ![row.appId, row.installationId, row.actorId].every(decimal) || !tokenId(row.revision) ||
        !['shared', 'dedicated'].includes(row.attribution)) deny('mapping_denied');
    const trustedAppIds = policy ? producerRoster(row.trustedCheckAppIds, row.appId) : null;
    if (policy && !trustedAppIds) deny('provider_policy_incompatible');
    return { identity: { appId: row.appId, installationId: row.installationId, actorId: row.actorId,
      revision: row.revision, attribution: row.attribution, repositoryId, purpose }, trustedAppIds };
  }

  async function run(context, target, purpose, operation, policy = false) {
    context = Object.freeze({ workspaceId: context?.workspaceId, projectId: context?.projectId, principalId: context?.principalId });
    target = Object.freeze({ ...target });
    validate(context, target);
    if (policy && !baseRef(target.targetRef)) deny('invalid_provider_target');
    const { identity, trustedAppIds } = await mappingFor(context, target.repositoryId, purpose, policy);
    async function recheck() {
      const current = await mappingFor(context, target.repositoryId, purpose, policy);
      if (Object.keys(identity).some(key => current.identity[key] !== identity[key]) ||
          current.trustedAppIds?.join(',') !== trustedAppIds?.join(',')) deny('mapping_changed');
    }

    let jwt;
    try { jwt = await getAppJwt(Object.freeze({ ...context, ...identity })); } catch { deny('credential_unavailable'); }
    if (!bearer(jwt)) deny('credential_unavailable');
    // Validate the signer and selected installation before sending a mint request.
    const app = await read(await request('/app', jwt), 200);
    const installation = await read(await request(`/app/installations/${identity.installationId}`, jwt), 200);
    if (providerId(app?.id) !== identity.appId || providerId(installation?.app_id) !== identity.appId ||
        providerId(installation?.id) !== identity.installationId || installation.repository_selection !== 'selected' ||
        installation.suspended_at !== null || installation.target_type === 'Enterprise') deny('installation_denied');
    const permissions = policy ? policyScopes : scopes[purpose];
    const mintBody = `{"repository_ids":[${target.repositoryId}],"permissions":${JSON.stringify(permissions)}}`;
    await recheck();
    const minted = await read(await request(`/app/installations/${identity.installationId}/access_tokens`, jwt, 'POST', mintBody), 201);
    const token = minted?.token;
    if (!bearer(token)) deny('provider_invalid_response');
    try {
      const now = clock();
      const expiry = utc(minted.expires_at);
      if (!(expiry > now && expiry <= now + 3_660_000) ||
          !minted.permissions || Object.keys(minted.permissions).length !== Object.keys(permissions).length ||
          Object.entries(permissions).some(([key, level]) => minted.permissions[key] !== level)) deny('token_scope_mismatch');
      await recheck();
      const listed = await read(await request('/installation/repositories?per_page=2', token), 200);
      const repo = listed?.repositories?.[0];
      if (listed?.total_count !== 1 || !Array.isArray(listed.repositories) || listed.repositories.length !== 1 ||
          providerId(repo?.id) !== target.repositoryId || !repoPath(repo.full_name)) deny('token_scope_mismatch');
      if (minted.repositories !== undefined && (!Array.isArray(minted.repositories) || minted.repositories.length !== 1 ||
          providerId(minted.repositories[0]?.id) !== target.repositoryId)) deny('token_scope_mismatch');
      const path = `/repos/${repo.full_name}`;
      const pullPath = `${path}/pulls/${target.pullNumber}`;
      const result = await operation({ identity, token, target, path, pullPath, recheck, expiry,
        fullName: repo.full_name, trustedAppIds });
      return result;
    } finally {
      // Cleanup cannot change the disposition of a sent merge. Provider expiry is the fallback.
      try { await request('/installation/token', token, 'DELETE'); } catch { /* never expose token or provider body */ }
    }
  }

  async function readPull({ token, target, pullPath }) {
    const pr = await read(await request(pullPath, token), 200);
    if (pr?.number !== target.pullNumber || providerId(pr.base?.repo?.id) !== target.repositoryId ||
        !baseRef(pr.base?.ref) || !sha(pr.base?.sha) || !sha(pr.head?.sha) ||
        !['open', 'closed'].includes(pr.state) || typeof pr.merged !== 'boolean') deny('provider_pull_mismatch');
    return { repositoryId: target.repositoryId, pullNumber: target.pullNumber, targetRef: pr.base.ref,
      baseSha: pr.base.sha, headSha: pr.head.sha, open: pr.state === 'open', draft: pr.draft !== false,
      mergeable: pr.mergeable === true, merged: pr.merged,
      mergeSha: pr.merged && sha(pr.merge_commit_sha) ? pr.merge_commit_sha : null,
      mergedBy: pr.merged ? providerId(pr.merged_by?.id) : null,
      authorId: providerId(pr.user?.id) };
  }

  async function readChecks(session, headSha, policy) {
    const response = await request(`${session.path}/commits/${headSha}/check-runs?filter=all&per_page=100`, session.token);
    const result = await read(response, 200);
    if (!Array.isArray(result?.check_runs) || result.total_count !== result.check_runs.length ||
        result.check_runs.length >= 100 || response.headers.has('link')) deny('checks_incomplete');
    return result.check_runs.map(run => {
      if (policy && (!checkName(run?.name) || !providerId(run?.id) || !sha(run?.head_sha))) deny('checks_incomplete');
      return { name: run?.name, appId: providerId(run?.app?.id), runId: providerId(run?.id),
        headSha: run?.head_sha, status: run?.status, conclusion: run?.conclusion,
        ...(policy && { appSlug: typeof run?.app?.slug === 'string' ? run.app.slug : null }) };
    });
  }

  async function readReviews(session, pull) {
    const response = await request(`${session.pullPath}/reviews?per_page=100`, session.token);
    const reviews = await read(response, 200);
    // Unlike check runs, this endpoint returns a bare array without a total.
    // Accept only a short, unlinked page; never follow pagination or truncate evidence.
    if (!Array.isArray(reviews) || reviews.length >= 100 || response.headers.has('link')) deny('reviews_incomplete');
    const evidence = verifyReviewSet(reviews.map(review => ({ reviewId: providerId(review?.id),
      reviewerProviderId: providerId(review?.user?.id), reviewerType: review?.user?.type,
      commitSha: review?.commit_id, state: review?.state, submittedAt: review?.submitted_at,
    })), pull.headSha, pull.authorId);
    if (!evidence) deny('provider_review_not_verified');
    return evidence;
  }

  async function readPolicy(session, pull) {
    const { path, token, target, fullName, trustedAppIds } = session;
    const get = async suffix => read(await request(`${path}${suffix}`, token), 200);
    // Never trust a repo slug supplied as input, and check the path resolved by the
    // token listing against immutable repository ID before and after policy reads.
    const confirmRepo = async () => {
      const repo = await get('');
      if (providerId(repo?.id) !== target.repositoryId || repo.full_name !== fullName) deny('provider_repository_mismatch');
    };
    if (pull.targetRef !== target.targetRef) deny('pull_scope_changed');
    if (!pull.open || pull.merged || pull.draft) deny('pull_not_eligible');
    const encoded = encodeURIComponent(pull.targetRef);
    const branchPath = `/branches/${encoded}`;
    const confirmBranch = async () => {
      const branch = await get(branchPath);
      if (branch?.name !== pull.targetRef || branch.protected !== true || !sha(branch.commit?.sha))
        deny('provider_policy_incompatible');
      if (branch.commit.sha !== pull.baseSha) deny('stale_base');
    };
    const requireEmpty = async suffix => {
      const response = await request(`${path}${suffix}`, token);
      const body = await read(response, 200);
      if (!Array.isArray(body) || body.length || response.headers.has('link')) deny('provider_policy_incompatible');
    };
    await confirmRepo();
    await confirmBranch();
    await requireEmpty('/rulesets?includes_parents=true&per_page=100');
    await requireEmpty(`/rules/branches/${encoded}?per_page=100`);
    const protection = await get(`${branchPath}/protection`);
    if (typeof protection?.name !== 'undefined' && protection.name !== pull.targetRef) deny('provider_policy_incompatible');
    const classic = classicRequirements(protection, trustedAppIds);
    if (!classic) deny('provider_policy_incompatible');
    // The check-runs endpoint silently limits its search to 1,000 suites.
    // Bound our supported sample below that limit, with no partial pages.
    const suitesResponse = await request(`${path}/commits/${pull.headSha}/check-suites?per_page=100`, token);
    const suites = await read(suitesResponse, 200);
    if (!Array.isArray(suites?.check_suites) || suites.total_count !== suites.check_suites.length ||
        suites.check_suites.length >= 100 || suitesResponse.headers.has('link')) deny('checks_incomplete');
    const runs = await readChecks(session, pull.headSha, true);
    const requiredChecks = verifyRequiredRuns(classic.requirements, runs, pull.headSha);
    if (!requiredChecks) deny('check_not_verified');
    const reviews = await readReviews(session, pull);
    await confirmBranch();
    const confirmed = await readPull(session);
    if (confirmed.targetRef !== pull.targetRef) deny('pull_scope_changed');
    if (confirmed.headSha !== pull.headSha) deny('head_changed');
    if (confirmed.baseSha !== pull.baseSha) deny('stale_base');
    if (Object.keys(pull).some(key => confirmed[key] !== pull[key])) deny('observation_changed');
    await confirmRepo();
    return { checks: runs.map(({ appSlug, ...run }) => run), policy: Object.freeze({
      profile: 'classic_strict_v1', repositoryId: pull.repositoryId, pullNumber: pull.pullNumber,
      targetRef: pull.targetRef, headSha: pull.headSha, baseSha: pull.baseSha, requiredChecks,
      requiredApprovingReviewCount: classic.requiredApprovingReviewCount, reviews,
    }) };
  }

  return Object.freeze({
    async poll(context, target, { checks = true, policy = false } = {}) {
      if (typeof policy !== 'boolean' || (policy && checks !== true)) deny('invalid_provider_target');
      return run(context, target, 'poll', async session => {
        const pull = await readPull(session);
        const evidence = policy ? await readPolicy(session, pull) : {
          checks: checks && pull.open && !pull.merged ? await readChecks(session, pull.headSha, false) : [],
        };
        await session.recheck();
        if (policy && !(clock() < session.expiry)) deny('token_expired');
        return { pull, ...evidence, observer: session.identity };
      }, policy);
    },
    async merge(context, target, beforeSend) {
      if (enableFixtureMerge !== true) deny('live_merge_blocked');
      if (!sha(target?.headSha) || !method(target?.method) || typeof beforeSend !== 'function') deny('invalid_merge_target');
      return run(context, target, 'merge', async session => {
        const pull = await readPull(session);
        await session.recheck();
        await beforeSend(pull, Object.freeze({ ...session.identity }));
        if (!(clock() < session.expiry)) deny('token_expired');
        const response = await request(`${session.pullPath}/merge`, session.token, 'PUT',
          JSON.stringify({ sha: session.target.headSha, merge_method: session.target.method }));
        if (response.status === 409) return { kind: 'head_mismatch' };
        // Except for the documented expected-head conflict, do not infer nonexecution from a response.
        const body = await read(response, 200);
        if (body?.merged !== true || !sha(body.sha)) deny('provider_invalid_response');
        return { kind: 'merged', mergeSha: body.sha };
      });
    },
  });
}
