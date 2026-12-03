import {check, enrollDevice, expectReply, fixtureClients} from '../e2e/device-helper.mjs';

export async function buildFixture({origin, docker, container, nodes, edges}) {
  const clients = fixtureClients(origin);
  const token = await docker('docker', ['exec', container, 'cat', '/data/setup-token']);
  const setup = await clients.anonymous.send('setup synthetic project', '/internal/setup', {
    setupSecret: clients.remember(token.stdout.trim()), displayName: 'Scale owner', projectName: 'Synthetic Project map scale',
  });
  const {actor} = expectReply(setup, 201, 'setup');
  const owner = clients.human(setup);
  const base = `/internal/projects/${actor.projectId}`, api = `/api/v1/projects/${actor.projectId}`;
  const protocol = await clients.anonymous.expect('enrollment protocol', 200, '/enroll/v1/protocol');
  // Retain only the human pairing response in memory for the second browser.
  let paired;
  const capturing = {...clients, anonymous: {...clients.anonymous, async send(...args) {
    const reply = await clients.anonymous.send(...args);
    if (args[1] === '/internal/pair') paired = reply;
    return reply;
  }}};
  const contributor = await enrollDevice(capturing, owner, protocol.instanceFingerprint, {
    role: 'contributor', purpose: 'human_device', displayName: 'Scale contributor',
  });
  await owner.expect('seed sample', 201, `${base}/sample`, {});
  const {specification} = await owner.expect('baseline', 200, `${base}/view`);
  const approved = await owner.expect('approve baseline', 201, `${api}/specifications/brief/approve`, {
    expectedRevision: specification.revision, snapshotDigest: specification.digest,
  });
  const plan = await owner.expect('compile baseline', 201, `${base}/plan`, {});
  const batch = await owner.expect('release wave one', 201, `${api}/plans/plan_${plan.planDigest}/batches/wave_1/release`, {
    expectedRevision: 1, planDigest: plan.planDigest, wave: 1,
  });
  const cardId = batch.cardIds[0];
  const card = await owner.expect('read card', 200, `${api}/cards/${cardId}`);
  const blockerTitle = 'S5 synthetic blocking decision';
  const decision = await owner.expect('open blocker', 201, `${api}/decisions`, {
    kind: 'clarification', title: blockerTitle, context: 'Synthetic S5 prerequisite.',
    affected: [{type: 'card', id: cardId, revision: card.revision}], blockingCardIds: [cardId],
    evidenceIds: ['field_note'], ownerRole: 'owner',
    options: [{id: 'proceed', label: 'Proceed', consequence: 'Continue synthetic work.'}],
  });
  const initial = await owner.expect('initial canvas', 200, `${base}/canvas`);
  let revision = initial.graphRevision;
  const text = 'Synthetic scope-local work package for S5 scale.';
  const work = {priority: 1, verification: 'Examine the synthetic record.', handoff: 'Keep the fixture disposable.',
    ownedPaths: [], resources: [], capabilities: [], effortMinutes: null, gate: null};
  const graphPath = `${base}/graph`, packageIds = [];
  // Each work package adds one node and one automatic brief -> package edge.
  for (let i = initial.nodes.length; i < nodes; i++) {
    const created = await owner.expect('create scale artifact', 201, graphPath, {
      expectedRevision: revision, action: 'createArtifact', type: 'work_package',
      title: `S5 synthetic package ${String(i).padStart(3, '0')}`, text, work,
    });
    revision = created.revision;
    packageIds.push(created.artifact.id);
  }
  // Fixed link topology; all edges point from later to earlier packages (DAG).
  let missing = edges - initial.edges.length - packageIds.length;
  for (let gap = 1; missing && gap < packageIds.length; gap++) {
    for (let i = gap; missing && i < packageIds.length; i++) {
      ({revision} = await owner.expect('add scale dependency', 201, graphPath, {
        expectedRevision: revision, action: 'addEdge', type: 'depends_on', from: packageIds[i], to: packageIds[i-gap],
      }));
      missing--;
    }
  }
  const projection = await contributor.client.expect('contributor canvas', 200, `${base}/canvas`);
  check(projection.nodes.length === nodes && projection.edges.length === edges && projection.elements.length === 0,
    'shipped scoped canvas must contain exact fixture sizes and no sketch elements');
  check(projection.nodes.find(n => n.id === cardId)?.status === 'blocked' &&
    projection.edges.some(e => e.from === decision.id && e.to === cardId && e.type === 'blocks'), 'real blocking card and decision visible');
  check(actor.actorId !== contributor.me.actorId, 'independent human actors');
  check(projection.workspaceId === actor.workspaceId && projection.projectId === actor.projectId, 'same authorized project');
  return {clients, ownerReply: setup, contributorReply: paired, contributor: contributor.client,
    base, graphPath, projection, affected: {artifactId: packageIds.at(-1), text, work},
    cardId, blockerId: decision.id, blockerTitle};
}
