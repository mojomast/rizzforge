import { createHash } from 'node:crypto';
import { GitHubError } from './adapter.mjs';
import { verifyReviewSet } from './rules.mjs';
import { baseRef, checkName, decimal, digest, method, positiveInt, sha, tokenId, utc } from './values.mjs';

const deny = code => { throw new GitHubError(code); };
const tupleKeys = ['repositoryId', 'pullNumber', 'targetRef', 'headSha', 'verifiedBaseSha',
  'evidenceDigest', 'policyVersion', 'method', 'expiresAt'];
const sameTarget = (a, b) => tupleKeys.every(key => a?.[key] === b[key]);
const targetCopy = target => Object.freeze(Object.fromEntries(tupleKeys.map(key => [key, target[key]])));
const validateTuple = t => decimal(t?.repositoryId) && positiveInt(t?.pullNumber) && baseRef(t?.targetRef) &&
  sha(t?.headSha) && sha(t?.verifiedBaseSha) && digest(t?.evidenceDigest) && positiveInt(t?.policyVersion) &&
  method(t?.method) && Number.isFinite(utc(t?.expiresAt));

// Internal, versioned byte format. The integrator verifies the artifact digest independently.
export function mergeEvidenceDigest(target, review, checks) {
  const ordered = checks.map(({ name, appId, runId }) => [name, appId, runId])
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const bytes = JSON.stringify(['rizzforge/merge-evidence/v1', target.repositoryId, target.pullNumber,
    target.targetRef, target.headSha, target.verifiedBaseSha, review.id, review.revision, review.submitterId,
    review.reviewerId, review.artifactDigest, ordered]);
  return createHash('sha256').update(bytes, 'utf8').digest('hex');
}

function matchPull(t, pull) {
  if (pull?.repositoryId !== t.repositoryId || pull.pullNumber !== t.pullNumber || pull.targetRef !== t.targetRef) deny('pull_scope_changed');
  if (pull.headSha !== t.headSha) deny('head_changed');
  if (pull.baseSha !== t.verifiedBaseSha) deny('stale_base');
  if (pull.open !== true || pull.merged !== false || pull.draft !== false || pull.mergeable !== true ||
      !decimal(pull.authorId)) deny('pull_not_eligible');
}

const compareNames = (a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
const actorKeys = ['appId', 'installationId', 'actorId'];
const identityKeys = [...actorKeys, 'revision', 'attribution', 'repositoryId', 'purpose'];
const isActor = value => actorKeys.every(key => decimal(value?.[key]));
const sameActor = (a, b) => actorKeys.every(key => a[key] === b[key]);
const isolated = (writer, attestation) => !actorKeys.some(key => writer[key] === attestation.observer[key]) &&
  !attestation.checks.some(check => writer.appId === check.appId);

function checkSet(entries, reason) {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length >= 100) deny(reason);
  const names = new Set(), ids = new Set(), normalized = [];
  for (const entry of entries) {
    const { name, appId, runId } = entry ?? {};
    if (!checkName(name) || !decimal(appId) || !decimal(runId) || names.has(name) || ids.has(runId)) deny(reason);
    names.add(name);
    ids.add(runId);
    normalized.push({ name, appId, runId });
  }
  return normalized.sort(compareNames);
}

function sameChecks(a, b) {
  return a.length === b.length && a.every((check, i) =>
    ['name', 'appId', 'runId'].every(key => check[key] === b[i][key]));
}

function sameReviews(a, b) {
  return a.length === b.length && a.every((review, i) =>
    Object.keys(review).every(key => review[key] === b[i][key]));
}

function attest(t, observation) {
  matchPull(t, observation?.pull);
  const { pull, policy, observer } = observation;
  if (policy?.profile !== 'classic_strict_v1' || policy.repositoryId !== t.repositoryId ||
      policy.pullNumber !== t.pullNumber || policy.targetRef !== t.targetRef ||
      policy.headSha !== t.headSha || policy.baseSha !== t.verifiedBaseSha ||
      !positiveInt(policy.requiredApprovingReviewCount) || policy.requiredApprovingReviewCount > 6 ||
      !isActor(observer) || !tokenId(observer.revision) || observer.repositoryId !== t.repositoryId ||
      observer.purpose !== 'poll' || !['shared', 'dedicated'].includes(observer.attribution)) deny('provider_policy_incompatible');
  const checks = checkSet(policy.requiredChecks, 'provider_policy_incompatible');
  if (checks.some(check => check.appId === observer.appId)) deny('provider_policy_incompatible');
  const reviews = verifyReviewSet(policy.reviews, t.headSha, pull.authorId);
  if (!reviews) deny('provider_review_not_verified');
  // Snapshot provider-derived values before exposing the observation to local authorization.
  return { checks, reviews, reviewCount: policy.requiredApprovingReviewCount, authorId: pull.authorId,
    observer: Object.fromEntries(identityKeys.map(key => [key, observer[key]])) };
}

function checkEvidence(t, gate, attestation, writer) {
  const { review, requiredChecks } = gate;
  if (review?.independent !== true || review.verdict !== 'approve' || review.active !== true ||
      ![review.id, review.submitterId, review.reviewerId].every(tokenId) || !positiveInt(review.revision) ||
      review.submitterId === review.reviewerId || review.headSha !== t.headSha || !digest(review.artifactDigest) ||
      !decimal(review.reviewerProviderId) || [attestation.authorId, attestation.observer.actorId, writer.actorId]
        .includes(review.reviewerProviderId)) deny('review_not_eligible');
  // The signed worker grant binds one provider account to its local review.
  // An unbound GitHub approval cannot fill a higher review minimum.
  const matched = attestation.reviews.filter(entry => entry.reviewerProviderId === review.reviewerProviderId);
  if (matched.length < attestation.reviewCount) deny('provider_review_not_verified');
  if (!sameChecks(checkSet(requiredChecks, 'checks_missing'), attestation.checks)) deny('check_not_verified');
  if (mergeEvidenceDigest(t, review, attestation.checks) !== t.evidenceDigest) deny('evidence_changed');
  return matched[0];
}

export function createMergeBroker({ provider, store, loadGate, clock = Date.now, correlateReceipt }) {
  if (typeof loadGate !== 'function' || typeof clock !== 'function' ||
      !['claim', 'beginSend', 'finish', 'getReconciling'].every(key => typeof store?.[key] === 'function') ||
      !['poll', 'merge'].every(key => typeof provider?.[key] === 'function')) deny('invalid_broker_config');

  function validateKey(key, withRevision) {
    if (![key?.workspaceId, key?.projectId, key?.id].every(tokenId) ||
        (withRevision && !positiveInt(key.revision))) deny('invalid_intent_key');
    return Object.freeze({ workspaceId: key.workspaceId, projectId: key.projectId, id: key.id,
      ...(withRevision && { revision: key.revision }) });
  }
  function assertIntent(intent, key, state) {
    if (intent.workspaceId !== key.workspaceId || intent.projectId !== key.projectId || intent.id !== key.id ||
        intent.state !== state || !positiveInt(intent.revision) ||
        (key.revision !== undefined && intent.revision <= key.revision) || !validateTuple(intent.target) ||
        !tokenId(intent.workerPrincipalId) || !tokenId(intent.approverId)) deny('invalid_stored_intent');
  }
  const context = i => Object.freeze({ workspaceId: i.workspaceId, projectId: i.projectId, principalId: i.workerPrincipalId });
  const lease = i => Object.freeze({ id: i.id, workspaceId: i.workspaceId, projectId: i.projectId, revision: i.revision });

  async function gateFor(intent, phase, observation, writer) {
    if (!(clock() < utc(intent.target.expiresAt))) deny('approval_expired');
    const gate = await loadGate({ intent, phase, observation, writer });
    if (!tokenId(gate?.stamp) || gate.approvalActive !== true || gate.approverKind !== 'human' ||
        gate.approverId !== intent.approverId || gate.policyVersion !== intent.target.policyVersion ||
        gate.workerPrincipalId !== intent.workerPrincipalId || !sameTarget(gate.target, intent.target) ||
        gate.pause !== false || gate.authorized !== true || gate.mode !== 'manual_exact_head' ||
        intent.approverId === gate.review?.submitterId) deny('approval_not_live');
    // Local policy requirements and writer assignment are not provider rule evidence.
    if (gate.immutableBaseRequired !== false || !isActor(gate.writer)) deny('provider_policy_incompatible');
    if (writer && !sameActor(gate.writer, writer)) deny('writer_not_isolated');
    if (!(clock() < utc(intent.target.expiresAt))) deny('approval_expired');
    return gate;
  }

  return Object.freeze({
    async dispatch(key) {
      key = validateKey(key, true);
      // Internal worker only. No transport or caller-supplied actor/target at this boundary.
      const claimed = await store.claim(key);
      if (!claimed) return null;
      assertIntent(claimed, key, 'dispatching');
      const intent = Object.freeze({ ...claimed, target: targetCopy(claimed.target) });
      const ctx = context(intent);
      let armed = false;
      let markerUncertain = false;
      let writerIdentity;
      let outcome;
      try {
        const preflight = await gateFor(intent, 'preflight');
        const expectedWriter = Object.fromEntries(actorKeys.map(key => [key, preflight.writer[key]]));
        const observation = await provider.poll(ctx, intent.target, { policy: true });
        const initial = attest(intent.target, observation);
        const initialReview = checkEvidence(intent.target, preflight, initial, expectedWriter);
        if (!isolated(expectedWriter, initial)) deny('writer_not_isolated');
        const result = await provider.merge(ctx, intent.target, async (pull, writer) => {
          if (armed || !isActor(writer) ||
              !tokenId(writer.revision) || writer.repositoryId !== intent.target.repositoryId || writer.purpose !== 'merge' ||
              writer.attribution !== 'dedicated' || !sameActor(expectedWriter, writer) ||
              !isolated(writer, initial)) deny('writer_not_isolated');
          matchPull(intent.target, pull);
          if (pull.authorId !== initial.authorId) deny('pull_author_changed');
          const fresh = await provider.poll(ctx, intent.target, { policy: true });
          const current = attest(intent.target, fresh);
          if (!isolated(writer, current)) deny('writer_not_isolated');
          if (current.authorId !== initial.authorId || identityKeys.some(key => current.observer[key] !== initial.observer[key]) ||
              current.reviewCount !== initial.reviewCount || !sameChecks(current.checks, initial.checks) ||
              !sameReviews(current.reviews, initial.reviews)) deny('observation_changed');
          const gate = await gateFor(intent, 'dispatch', fresh, writer);
          if(gate.authorityDigest!==preflight.authorityDigest)deny('approval_not_live');
          const finalReview = checkEvidence(intent.target, gate, current, writer);
          if (finalReview.reviewId !== initialReview.reviewId) deny('approval_not_live');
          // Atomically reauthorize against DB clock, bind the mapping and persist the one-shot send marker.
          writerIdentity = { actorId: writer.actorId, appId: writer.appId, installationId: writer.installationId };
          markerUncertain = true;
          armed = await store.beginSend({ ...lease(intent), stamp: gate.stamp, writer, authorityDigest:gate.authorityDigest }) === true;
          markerUncertain = false;
          if (!armed) deny('dispatch_denied');
        });
        if (!armed) deny('send_not_armed');
        if (result?.kind === 'merged' && sha(result.mergeSha)) {
          outcome = { state: 'merged', mergeSha: result.mergeSha, source: 'direct_response', writer: writerIdentity };
        } else if (result?.kind === 'head_mismatch') outcome = { state: 'invalidated', reason: 'head_changed_at_provider' };
        else deny('provider_invalid_response');
      } catch (error) {
        const reason = error instanceof GitHubError ? error.code : 'verification_unavailable';
        outcome = armed || markerUncertain ? { state: 'reconciling',
          reason: armed ? 'send_outcome_unknown' : 'send_marker_unknown', writer: writerIdentity } :
          { state: /unavailable|rate_limited/.test(reason) ? 'failed' : 'invalidated', reason };
      }
      return store.finish(lease(intent), outcome);
    },

    async reconcile(key) {
      key = validateKey(key, false);
      const record = await store.getReconciling(key);
      if (!record) return null;
      assertIntent(record, key, 'reconciling');
      const intent = Object.freeze({ ...record, target: targetCopy(record.target) });
      let result;
      try { result = await provider.poll(context(intent), intent.target, { checks: false }); }
      catch { return null; } // Access loss or unreadable provider state never resolves an uncertain send.
      const { pull } = result;
      const target = intent.target;
      if (pull?.repositoryId !== target.repositoryId || pull.pullNumber !== target.pullNumber ||
          !pull.merged || !sha(pull.mergeSha)) return null;
      const observation = { mergeSha: pull.mergeSha, mergedBy: pull.mergedBy,
        matchesDisplayedTarget: pull.headSha === target.headSha && pull.targetRef === target.targetRef };
      // PR display + bot identity is not a causal receipt. Without independently correlated evidence,
      // save only an observation and keep the intent quarantined.
      let correlated = false;
      if (observation.matchesDisplayedTarget && decimal(intent.writer?.actorId) && pull.mergedBy === intent.writer.actorId) {
        try { correlated = await correlateReceipt?.({ intent, observation: Object.freeze({ ...observation }) }) === true; }
        catch { /* ambiguous */ }
      }
      return store.finish(lease(intent), correlated ?
        { state: 'merged', mergeSha: pull.mergeSha, source: 'correlated_receipt', writer: intent.writer } :
        { state: 'reconciling', reason: 'observed_unattributed_merge', observation });
    },
  });
}
