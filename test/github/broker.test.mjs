import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedReview, fixture, HEAD, CHANGED, MERGED } from './fixture.mjs';

test('worker CAS admits one concurrent dispatch and records one exact-head attributed outcome', async () => {
  const f = fixture();
  const broker = f.newBroker();
  assert.equal(await broker.dispatch({ ...f.key, workspaceId: 'other' }), null);
  assert.equal(await broker.dispatch({ ...f.key, revision: 2 }), null);
  const results = await Promise.all([broker.dispatch(f.key), f.newBroker().dispatch(f.key)]);
  const merged = results.find(Boolean);
  assert.equal(merged.state, 'merged');
  assert.equal(merged.mergeSha, MERGED);
  assert.equal(merged.source, 'direct_response');
  assert.deepEqual(merged.writer, { actorId: '32', appId: '12', installationId: '22' });
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(f.s.updates, ['dispatching', 'merged']);
  assert.deepEqual(f.s.effects, [{ headSha: HEAD, method: 'squash' }]);
  assert.deepEqual(f.mergeCalls().map(x => x.body), [{ sha: HEAD, merge_method: 'squash' }]);
  assert.deepEqual(f.mintCalls().find(x => x.body.permissions.contents === 'write').body, { repository_ids: [110],
    permissions: { metadata: 'read', contents: 'write', pull_requests: 'read' } });
  assert.equal(f.mintCalls().filter(x => x.body.permissions.administration === 'read').length, 2);
  const calls = f.s.calls;
  const [initial, fresh] = calls.map((x, i) => x.path.endsWith('/protection') ? i : -1).filter(i => i >= 0);
  assert.ok(initial < calls.findIndex(x => x.body?.permissions?.contents === 'write'));
  assert.ok(calls.findIndex(x => x.body?.permissions?.contents === 'write') < fresh);
  assert.ok(fresh < calls.findIndex(x => x.verb === 'PUT'));
  const [initialReview, freshReview] = calls.map((x, i) => x.verb === 'GET' && x.path.endsWith('/reviews') ? i : -1)
    .filter(i => i >= 0);
  assert.equal(calls.filter(x => x.path.endsWith('/reviews')).length, 2);
  assert.ok(initial < initialReview && initialReview < fresh && fresh < freshReview);
  assert.ok(freshReview < calls.findIndex(x => x.verb === 'PUT'));
  assert.equal(await broker.dispatch(f.key), null);
  assert.equal(await broker.reconcile(f.key), null);
});

for (const [name, setup, reason] of [
  ['stale head', s => {
    s.pr.head.sha = s.runs[0].head_sha = s.reviews[0].commit_id = CHANGED;
  }, 'head_changed'],
  ['stale base', s => { s.pr.base.sha = CHANGED; }, 'stale_base'],
  ['retargeted PR', s => { s.pr.base.ref = 'other'; }, 'pull_scope_changed'],
  ['draft', s => { s.pr.draft = true; }, 'pull_not_eligible'],
  ['self-review', s => { s.gate.review.reviewerId = s.gate.review.submitterId; }, 'review_not_eligible'],
  ['reviewer is GitHub author', s => { s.gate.review.reviewerProviderId = '410'; }, 'review_not_eligible'],
  ['distinct local reviewer approves using GitHub author account', s => {
    s.gate.review.reviewerProviderId = '410';
    s.reviews[0].user.id = 410;
  }, 'provider_review_not_verified'],
  ['no provider ID in local grant', s => { delete s.gate.review.reviewerProviderId; }, 'review_not_eligible'],
  ['reviewer is dedicated writer actor', s => {
    s.gate.review.reviewerProviderId = '32';
    s.reviews[0].user.id = 32;
  }, 'review_not_eligible'],
  ['reviewer is observer actor', s => {
    s.gate.review.reviewerProviderId = '31';
    s.reviews[0].user.id = 31;
  }, 'review_not_eligible'],
  ['no GitHub review', s => { s.reviews = []; }, 'provider_review_not_verified'],
  ['same login but different immutable reviewer account', s => { s.reviews[0].user.id++; }, 'provider_review_not_verified'],
  ['non-user approval', s => { s.reviews[0].user.type = 'Bot'; }, 'provider_review_not_verified'],
  ['stale approval', s => { s.reviews[0].commit_id = CHANGED; }, 'provider_review_not_verified'],
  ['dismissed review', s => { s.reviews[0].state = 'DISMISSED'; }, 'provider_review_not_verified'],
  ['mixed approvals and changes requested', s => { s.reviews.push(approvedReview({ id: 512,
    user: { id: 412, type: 'User' }, state: 'CHANGES_REQUESTED' })); }, 'provider_review_not_verified'],
  ['pending review', s => { s.reviews[0].state = 'PENDING'; }, 'provider_review_not_verified'],
  ['duplicate review ID', s => { s.reviews.push(approvedReview({ user: { id: 412, type: 'User' } })); }, 'provider_review_not_verified'],
  ['two approvals by same reviewer', s => { s.reviews.push(approvedReview({ id: 512 })); }, 'provider_review_not_verified'],
  ['local grant cannot satisfy higher minimum, even with another approval', s => {
    s.protection.required_pull_request_reviews.required_approving_review_count = 2;
    s.reviews.push(approvedReview({ id: 512, user: { id: 412, type: 'User' } }));
  }, 'provider_review_not_verified'],
  ['review list is partial', s => { s.reviewHeaders = { link: '<https://github.fixture.invalid/page2>; rel="next"' }; }, 'reviews_incomplete'],
  ['self-authorization', s => { s.gate.review.submitterId = 'human'; }, 'approval_not_live'],
  ['non-human authorization', s => { s.gate.approverKind = 'agent'; }, 'approval_not_live'],
  ['conditional authorization', s => { s.gate.mode = 'conditional'; }, 'approval_not_live'],
  ['missing required evidence', s => { s.gate.requiredChecks = []; }, 'checks_missing'],
  ['same display check name, untrusted producer', s => { s.runs[0].app.id = 901; }, 'check_not_verified'],
  ['check for a different revision', s => { s.runs[0].head_sha = CHANGED; }, 'check_not_verified'],
  ['new run after approval', s => { s.runs[0].id++; }, 'check_not_verified'],
  ['ambiguous rerun', s => { s.runs.push({ ...s.runs[0], id: 889, status: 'queued' }); }, 'check_not_verified'],
  ['changed evidence', s => { s.gate.review.artifactDigest = 'e'.repeat(64); }, 'evidence_changed'],
  ['revoked approval', s => { s.gate.approvalActive = false; }, 'approval_not_live'],
  ['expired approval', s => { s.now = Date.parse(s.record.target.expiresAt); }, 'approval_expired'],
  ['policy version change', s => { s.gate.policyVersion++; }, 'approval_not_live'],
  ['paused policy', s => { s.gate.pause = true; }, 'approval_not_live'],
  ['non-strict rules', s => { s.protection.required_status_checks.strict = false; }, 'provider_policy_incompatible'],
  ['bypass actor', s => { s.protection.enforce_admins.enabled = false; }, 'provider_policy_incompatible'],
  ['required reviews unknown', s => { delete s.protection.required_pull_request_reviews; }, 'provider_policy_incompatible'],
  ['queue', s => { s.rules.push({ type: 'merge_queue' }); }, 'provider_policy_incompatible'],
  ['immutable-base policy', s => { s.gate.immutableBaseRequired = true; }, 'provider_policy_incompatible'],
  ['wrong writer actor', s => { s.maps.merge.actorId = '33'; }, 'writer_not_isolated'],
  ['shared writer', s => { s.maps.merge.attribution = 'shared'; }, 'writer_not_isolated'],
]) {
  test(`${name}: no merge call`, async () => {
    const f = fixture();
    setup(f.s);
    const result = await f.newBroker().dispatch(f.key);
    assert.equal(result.state, 'invalidated');
    assert.equal(result.reason, reason);
    assert.equal(f.s.record.sent, undefined);
    assert.equal(f.mergeCalls().length, 0);
    assert.equal(f.s.effects.length, 0);
    if (!['wrong writer actor', 'shared writer'].includes(name)) assert.ok(f.mintCalls().every(x => x.body.permissions.contents !== 'write'));
  });
}

test('last PR read sees base movement during write-token minting', async () => {
  const f = fixture();
  f.s.hooks.mint = mode => { if (mode === 'merge') f.s.pr.base.sha = CHANGED; };
  assert.equal((await f.newBroker().dispatch(f.key)).reason, 'stale_base');
  assert.deepEqual(f.mergeCalls(), []);
});

test('rechecks CI after write-token mint: a late failed rerun cannot dispatch', async () => {
  const f = fixture();
  f.s.hooks.mint = mode => { if (mode === 'merge') f.s.runs.push({ ...f.s.runs[0], id: 889, conclusion: 'failure' }); };
  assert.equal((await f.newBroker().dispatch(f.key)).reason, 'check_not_verified');
  assert.deepEqual(f.mergeCalls(), []);
});

for (const [phase, wanted] of [['preflight', 1], ['beforeSend', 2]]) {
  test(`passing local rule assertions and plain poll checks cannot replace ${phase} policy`, async () => {
    const f = fixture();
    f.s.gate.rules = { strictChecks: true, noBypass: true, targetPinned: true, requiredIndependentReview: true };
    let polls = 0;
    const provider = { ...f.provider, poll: async (ctx, target, options) => {
      assert.deepEqual(options, { policy: true });
      if (++polls === wanted) return f.provider.poll(ctx, target);
      return f.provider.poll(ctx, target, options);
    } };
    const result = await f.newBroker(provider).dispatch(f.key);
    assert.equal(result.reason, 'provider_policy_incompatible');
    assert.equal(polls, wanted);
    assert.equal(f.s.record.sent, undefined);
    assert.deepEqual(f.mergeCalls(), []);
  });
}

test('approved CI evidence must cover the complete required set from GitHub', async () => {
  const f = fixture();
  const checks = f.s.protection.required_status_checks;
  checks.contexts.push('additional-ci');
  checks.checks.push({ context: 'additional-ci', app_id: 900 });
  f.s.runs.push({ ...f.s.runs[0], name: 'additional-ci', id: 889 });
  assert.equal((await f.newBroker().dispatch(f.key)).reason, 'check_not_verified');
  assert.ok(f.mintCalls().every(x => x.body.permissions.contents !== 'write'));
  assert.deepEqual(f.mergeCalls(), []);
});

for (const [name, change, reason] of [
  ['strict enforcement removed', s => { s.protection.required_status_checks.strict = false; }, 'provider_policy_incompatible'],
  ['rulesets introduced', s => { s.rulesets.push({ id: 11, enforcement: 'active' }); }, 'provider_policy_incompatible'],
  ['review minimum changed', s => { s.protection.required_pull_request_reviews.required_approving_review_count = 2; }, 'observation_changed'],
  ['review replaced with new ID', s => { s.reviews[0].id++; }, 'observation_changed'],
  ['review dismissed in place', s => { s.reviews[0].state = 'DISMISSED'; }, 'provider_review_not_verified'],
  ['review changed to request changes', s => { s.reviews[0].state = 'CHANGES_REQUESTED'; }, 'provider_review_not_verified'],
  ['complete reviews became partial', s => {
    s.reviewHeaders = { link: '<https://github.fixture.invalid/page2>; rel="next"' };
  }, 'reviews_incomplete'],
  ['successful CI run replaced', s => { s.runs[0].id = 889; }, 'observation_changed'],
  ['observer mapping changed', s => { s.maps.poll.revision = 'map-2'; }, 'observation_changed'],
  ['writer App became CI producer', s => {
    s.maps.poll.trustedCheckAppIds.push('12');
    s.runs[0].app.id = s.protection.required_status_checks.checks[0].app_id = 12;
  }, 'writer_not_isolated'],
]) test(`fresh provider policy rejects ${name} before the send marker`, async () => {
  const f = fixture();
  f.s.hooks.mint = mode => { if (mode === 'merge') change(f.s); };
  const result = await f.newBroker().dispatch(f.key);
  assert.equal(result.state, 'invalidated');
  assert.equal(result.reason, reason);
  assert.equal(f.s.record.sent, undefined);
  assert.deepEqual(f.mergeCalls(), []);
});

test('same review ID set with shuffled order and renamed provider account still matches', async () => {
  const f = fixture();
  f.s.reviews.push(approvedReview({ id: 512, user: { id: 412, type: 'User' } }));
  f.s.hooks.mint = mode => {
    if (mode === 'merge') {
      f.s.reviews[0].user.login = 'renamed';
      f.s.reviews.reverse();
    }
  };
  assert.equal((await f.newBroker().dispatch(f.key)).state, 'merged');
  assert.equal(f.s.record.sent, true);
});

test('local grant changes to another approved provider identity before the marker', async () => {
  const f = fixture();
  f.s.reviews.push(approvedReview({ id: 512, user: { id: 412, type: 'User' } }));
  f.s.hooks.loadGate = phase => { if (phase === 'dispatch') f.s.gate.review.reviewerProviderId = '412'; };
  const result = await f.newBroker().dispatch(f.key);
  assert.equal(result.reason, 'approval_not_live');
  assert.equal(f.s.record.sent, undefined);
  assert.deepEqual(f.mergeCalls(), []);
});

test('dismissal on the last review read prevents even attempting the send marker', async () => {
  const f = fixture();
  let reads = 0, markerAttempts = 0;
  f.s.hooks.request = ({ path, verb }) => {
    if (verb === 'GET' && path.endsWith('/reviews') && ++reads === 2) f.s.reviews[0].state = 'DISMISSED';
  };
  f.s.hooks.beginSend = () => { markerAttempts++; };
  const result = await f.newBroker().dispatch(f.key);
  assert.equal(result.reason, 'provider_review_not_verified');
  assert.equal(reads, 2);
  assert.equal(markerAttempts, 0);
  assert.deepEqual(f.mergeCalls(), []);
});

test('valid classic protection and checks do not substitute for missing provider reviews', async () => {
  const f = fixture();
  const provider = { ...f.provider, poll: async (...args) => {
    const result = await f.provider.poll(...args);
    const { reviews, ...policy } = result.policy;
    return { ...result, policy };
  } };
  const result = await f.newBroker(provider).dispatch(f.key);
  assert.equal(result.reason, 'provider_review_not_verified');
  assert.ok(f.mintCalls().every(x => x.body.permissions.contents !== 'write'));
  assert.equal(f.s.record.sent, undefined);
  assert.deepEqual(f.mergeCalls(), []);
});

test('even the dedicated authorized writer cannot be a required check producer', async () => {
  const f = fixture();
  f.s.maps.merge.appId = f.s.gate.writer.appId = '900';
  const result = await f.newBroker().dispatch(f.key);
  assert.equal(result.state, 'invalidated');
  assert.equal(result.reason, 'writer_not_isolated');
  assert.equal(f.s.record.sent, undefined);
  assert.ok(f.mintCalls().every(x => x.body.permissions.contents !== 'write'));
  assert.deepEqual(f.mergeCalls(), []);
});

for (const [name, race] of [
  ['revocation', s => { s.gate.approvalActive = false; }],
  ['pause', s => { s.gate.pause = true; }],
  ['policy/evidence fencing', s => { s.stamp = 'gate-2'; }],
  ['expiry', s => { s.now = Date.parse(s.record.target.expiresAt); }],
  ['mapping revocation', s => { s.mergeActive = false; }],
]) {
  test(`${name} at durable send boundary wins over dispatch`, async () => {
    const f = fixture();
    f.s.hooks.beginSend = () => race(f.s);
    assert.equal((await f.newBroker().dispatch(f.key)).reason, 'dispatch_denied');
    assert.equal(f.s.record.sent, undefined);
    assert.deepEqual(f.mergeCalls(), []);
  });
}

test('head race at provider compares the approved SHA and invalidates', async () => {
  const f = fixture();
  f.s.hooks.send = () => { f.s.pr.head.sha = CHANGED; };
  const result = await f.newBroker().dispatch(f.key);
  assert.equal(result.state, 'invalidated');
  assert.equal(result.reason, 'head_changed_at_provider');
  assert.deepEqual(f.s.effects, []);
  assert.equal(f.mergeCalls()[0].body.sha, HEAD);
});

for (const [name, setup] of [
  ['strict base race', f => { f.s.hooks.send = () => { f.s.pr.base.sha = CHANGED; }; }],
  ['retarget race', f => { f.s.hooks.send = () => { f.s.pr.base.ref = 'other'; }; }],
  ['provider review gate', f => { f.s.flags.providerReviewDenied = true; }],
  ['timeout before effect', f => { f.s.flags.timeoutBeforeEffect = true; }],
]) {
  test(`${name}: no effect and no retry without a definitive receipt`, async () => {
    const f = fixture();
    setup(f);
    assert.equal((await f.newBroker().dispatch(f.key)).state, 'reconciling');
    assert.equal(await f.newBroker().reconcile(f.key), null);
    assert.equal(await f.newBroker().dispatch({ ...f.key, revision: f.s.record.revision }), null);
    assert.deepEqual(f.s.effects, []);
    assert.equal(f.mergeCalls().length, 1);
  });
}

test('lost response and late settlement survive broker replacement; CAS settles once with a receipt', async () => {
  let receiptReady = false;
  const f = fixture({ flags: { timeoutAfterEffect: true }, correlateReceipt: ({ intent, observation }) =>
    receiptReady && intent.sent === true && intent.id === 'intent-1' && observation.mergeSha === MERGED });
  assert.equal((await f.newBroker().dispatch(f.key)).state, 'reconciling');
  f.s.gate.approvalActive = false;
  f.s.external = false;
  assert.equal(await f.newBroker().reconcile(f.key), null);
  f.s.external = true;
  assert.equal((await f.newBroker().reconcile(f.key)).state, 'reconciling');
  assert.equal(f.s.record.observation.mergeSha, MERGED);
  receiptReady = true;
  const broker = f.newBroker();
  const results = await Promise.all([broker.reconcile(f.key), broker.reconcile(f.key)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(f.s.record.state, 'merged');
  assert.equal(f.s.record.source, 'correlated_receipt');
  assert.equal(f.s.updates.filter(x => x === 'merged').length, 1);
  assert.equal(f.mergeCalls().length, 1);
});

test('same head merged by someone else cannot settle the broker even if a receipt verifier returns true', async () => {
  const f = fixture({ flags: { timeoutBeforeEffect: true }, correlateReceipt: async () => true });
  assert.equal((await f.newBroker().dispatch(f.key)).state, 'reconciling');
  Object.assign(f.s.pr, { state: 'closed', merged: true, merge_commit_sha: MERGED, merged_by: { id: 99 } });
  const result = await f.newBroker().reconcile(f.key);
  assert.equal(result.state, 'reconciling');
  assert.deepEqual(result.observation, { mergeSha: MERGED, mergedBy: '99', matchesDisplayedTarget: true });
  assert.equal(f.mergeCalls().length, 1);
});

test('malformed success and same-bot display without an independent receipt stay ambiguous', async () => {
  const f = fixture({ flags: { malformedSuccess: true } });
  assert.equal((await f.newBroker().dispatch(f.key)).state, 'reconciling');
  const result = await f.newBroker().reconcile(f.key);
  assert.equal(result.state, 'reconciling');
  assert.equal(result.observation.mergedBy, '32');
  assert.equal((await f.newBroker().reconcile(f.key)).revision, result.revision);
  assert.equal(f.mergeCalls().length, 1);
});

test('lost settlement write leaves a durable sent marker and cannot re-dispatch', async () => {
  const f = fixture();
  f.s.hooks.finish = () => { throw new Error('fixture store unavailable'); };
  await assert.rejects(f.newBroker().dispatch(f.key), /fixture store unavailable/);
  assert.equal(f.s.record.state, 'dispatching');
  assert.equal(f.s.record.sent, true);
  assert.equal(await f.newBroker().dispatch({ ...f.key, revision: f.s.record.revision }), null);
  assert.equal(f.mergeCalls().length, 1);
  assert.equal(f.s.effects.length, 1);
});

test('lost send-marker acknowledgement quarantines the intent without a provider write', async () => {
  const f = fixture();
  f.s.hooks.afterBeginSend = () => { throw new Error('fixture lost commit acknowledgement'); };
  const result = await f.newBroker().dispatch(f.key);
  assert.equal(result.state, 'reconciling');
  assert.equal(result.reason, 'send_marker_unknown');
  assert.equal(result.sent, true);
  assert.deepEqual(f.mergeCalls(), []);
});
