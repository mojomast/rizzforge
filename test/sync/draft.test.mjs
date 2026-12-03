import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import pg from 'pg';
import {authorizeDraft, buildFixtureProposal, handleDraft} from '../../apps/api/draft-sync.mjs';
import {initStore, scope, transaction} from '../../apps/api/store.mjs';
import {createFixtureAdapter} from '../../apps/planner/adapters.mjs';
import {Y, alice, bob, ctx, decode, draftCall, encode, note, state} from './fixtures.mjs';

const read = 'studioDraftRead';
const write = 'studioDraftWrite';
const input = (update, actor, params) => ({...ctx(write, actor, params), body: {update: encode(update)}});
const newText = value => {
  const doc = new Y.Doc();
  doc.getText('text').insert(0, value);
  return Y.encodeStateAsUpdate(doc);
};
const ignore = () => {};

test('scope and editor gate precede wire parsing and artifact access', async () => {
  const s = state();
  const unauthorized = [
    [ctx(read, alice, {projectId: 'other'}), 404, 'not_found'],
    [ctx(read, {...alice, scopes: []}), 403, 'scope_required'],
    [ctx(write, {...alice, role: 'observer'}), 403, 'editor_required'],
    [ctx(write, {...alice, actorType: 'agent'}), 403, 'editor_required'],
    [ctx(write, alice, {artifactId: 'constructor'}), 404, 'not_found'],
  ];
  for (const [c, status, code] of unauthorized) {
    await assert.rejects(handleDraft({...c, state: s, body: {}, emit: assert.fail}), {status, code});
  }
  assert.throws(() => authorizeDraft(ctx(write, {...alice, role: 'observer'})), {status: 403, code: 'editor_required'});
  assert.equal(await handleDraft({op: 'studioView'}), undefined);
  assert.deepEqual(s, state());
});

test('strict bounded V1 plain-text parser rejects invalid wire data and foreign structures', async () => {
  const s = state();
  const call = async c => handleDraft({...c, state: s, emit: assert.fail});
  const rich = new Y.Doc();
  rich.getText('text').insert(0, 'formatted', {bold: true});
  const wrongRoot = new Y.Doc();
  wrongRoot.getText('approved').insert(0, 'true');
  const nested = new Y.Doc();
  nested.getMap('text').set('nested', new Y.Text('non-text root'));
  for (const candidate of [Buffer.alloc(32 * 1024 + 1), Buffer.from([1, 2]), Buffer.from([0, 0, 0]),
    Y.encodeStateAsUpdate(rich), Y.encodeStateAsUpdate(wrongRoot), Y.encodeStateAsUpdate(nested)]) {
    await assert.rejects(call(input(candidate)), {status: 422, code: 'invalid_draft'});
  }
  for (const vector of ['%', encode(Buffer.alloc(8193)), encode(Buffer.from([0, 0]))]) {
    await assert.rejects(call(ctx(read, alice, {stateVector: vector})), {status: 422, code: 'invalid_draft'});
  }
  await assert.rejects(call({...ctx(write), body: {update: 'AAA='}}), {status: 422, code: 'invalid_draft'});
  assert.deepEqual(s, state());
});

test('bounds retained updates and materialized text without partial mutation', async () => {
  const s = state();
  const call = c => handleDraft({...c, state: s, emit: ignore});
  await call(input(newText('a'.repeat(30000))));
  await call(input(newText('b'.repeat(30000))));
  const saved = structuredClone(s);
  await assert.rejects(call(input(newText('c'.repeat(6000)))), {status: 422, code: 'invalid_draft'});
  assert.deepEqual(s, saved);
  s.draftDocuments[note.id] = Array(512).fill('AAA');
  await assert.rejects(call(input(newText('at quota'))), {status: 422, code: 'draft_full'});
});

test('a state-vector diff carries a plain-text deletion even if the vector did not advance', async () => {
  const s = state();
  const editor = new Y.Doc();
  const viewer = new Y.Doc();
  const text = editor.getText('text');
  const call = c => handleDraft({...c, state: s, emit: ignore});
  text.insert(0, 'Edit this draft');
  await call(input(Y.encodeStateAsUpdate(editor)));
  const readonly = {...bob, role: 'observer'};
  const initial = await call(ctx(read, readonly));
  Y.applyUpdate(viewer, decode(initial.update));
  text.delete(0, 5);
  await call(input(Y.encodeStateAsUpdate(editor, decode(initial.vector))));
  const diff = await call(ctx(read, readonly, {stateVector: initial.vector}));
  assert.equal(diff.vector, initial.vector);
  assert.equal(diff.sequence, 2);
  Y.applyUpdate(viewer, decode(diff.update));
  assert.equal(viewer.getText('text').toString(), 'this draft');
});

test('F3 fixture result is mapped to an open Studio proposal against the selected artifact and brief', async () => {
  const s = state();
  const c = {...ctx('studioPropose'), state: s, body: {artifactId: note.id, expectedRevision: s.revision}};
  const {candidate} = await createFixtureAdapter({sourceId: note.id}).run({signal: AbortSignal.timeout(1000)});
  const result = await buildFixtureProposal(c);
  assert.equal(result.revision, 1);
  assert.equal(result.state, 'open');
  assert.deepEqual(result.changes, [{type: 'derive_requirement', title: `Clarify: ${note.title}`,
    sourceId: note.id, text: candidate.changes[0].value.statement, provider: 'deterministic-fixture', requestedBy: alice.actorId}]);
  assert.deepEqual(result.sourceIds, [note.id]);
  assert.deepEqual(result.baseRevisions, [{id: note.id, revision: 5}, {id: 'brief', revision: 9}]);
  await assert.rejects(buildFixtureProposal({...c, body: {...c.body, expectedRevision: 8}}), {status: 409, code: 'stale_revision'});
  await assert.rejects(buildFixtureProposal({...c, body: {...c.body, artifactId: 'missing'}}), {status: 404, code: 'not_found'});
  assert.deepEqual(s, state());
});

test('C0 PostgreSQL commits ACK, receipt and outbox atomically; two clients converge after reconnect and restart',
  {skip: !process.env.SYNC_TEST_DATABASE_URL && 'run test/sync/run.sh for an isolated PostgreSQL cluster'}, async () => {
    const pool = new pg.Pool({connectionString: process.env.SYNC_TEST_DATABASE_URL});
    try {
      await initStore(pool);
      await transaction(pool, async client => {
        const key = await scope({...ctx(read), client});
        await client.query('INSERT INTO rf_project(w,p,value) VALUES($1,$2,$3)', [...key, state()]);
        const other = {...alice, workspaceId: 'other_workspace'};
        const otherKey = await scope({...ctx(read, other), client});
        await client.query('INSERT INTO rf_project(w,p,value) VALUES($1,$2,$3)', [...otherKey, state()]);
      });
      const a = new Y.Doc(), b = new Y.Doc();
      const aText = a.getText('text'), bText = b.getText('text');
      const aUpdate = value => (aText.insert(aText.length, value), Y.encodeStateAsUpdate(a));
      const initial = aUpdate('Source; ');
      const firstWrite = input(initial);
      const key = 'source-idempotency-key';
      const initialAck = {sequence: 1, duplicate: false};
      await assert.rejects(draftCall(pool, firstWrite, {key, abort: true}), /test rollback/);
      assert.equal((await draftCall(pool, ctx(read))).sequence, 0);
      assert.deepEqual(await draftCall(pool, firstWrite, {key}), initialAck);
      assert.deepEqual(await draftCall(pool, firstWrite, {key}), initialAck); // C0 receipt, not domain duplicate
      const baseline = await draftCall(pool, ctx(read, bob));
      Y.applyUpdate(b, decode(baseline.update));
      const aOffline = (aText.insert(aText.length, 'evidence; '), Y.encodeStateAsUpdate(a, decode(baseline.vector)));
      bText.insert(bText.length, 'objection; ');
      const bFirst = Y.encodeStateAsUpdate(b, decode(baseline.vector));
      const bFirstVector = Y.encodeStateVector(b);
      bText.insert(bText.length, 'follow-up; ');
      const bSecond = Y.encodeStateAsUpdate(b, bFirstVector);
      const acknowledgements = await Promise.all([draftCall(pool, input(aOffline)), draftCall(pool, input(bSecond, bob))]);
      assert.deepEqual(acknowledgements.map(r => r.sequence).sort(), [2, 3]);
      const late = await draftCall(pool, input(bFirst, bob)); // predecessor arrives last
      assert.deepEqual(late, {sequence: 4, duplicate: false});
      assert.deepEqual(await draftCall(pool, input(bSecond, bob)), {sequence: acknowledgements[1].sequence, duplicate: true});
      assert.equal((await draftCall(pool, ctx(read, {...alice, workspaceId: 'other_workspace'}))).sequence, 0);
      await assert.rejects(draftCall(pool, input(bSecond, bob, {projectId: 'other'})), {status: 404, code: 'not_found'});

      // A separate process, with no shared worker/cache/connection, reads the committed diff.
      const {stdout} = await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./read-draft.mjs', import.meta.url)), encode(Y.encodeStateVector(a))]);
      const afterRestart = JSON.parse(stdout);
      assert.equal(afterRestart.sequence, 4);
      assert.ok(decode(afterRestart.update).length < decode((await draftCall(pool, ctx(read))).update).length);
      Y.applyUpdate(a, decode(afterRestart.update));
      const bDiff = await draftCall(pool, ctx(read, bob, {stateVector: encode(Y.encodeStateVector(b))}));
      Y.applyUpdate(b, decode(bDiff.update));
      assert.equal(aText.toString(), bText.toString());
      assert.equal(encode(Y.encodeStateVector(a)), bDiff.vector);
      assert.equal(encode(Y.encodeStateVector(b)), bDiff.vector);
      for (const fragment of ['Source;', 'evidence;', 'objection;', 'follow-up;']) assert.ok(aText.toString().includes(fragment));

      await transaction(pool, async client => {
        const k = await scope({...ctx(read), client});
        const {rows: [{value: {draftDocuments, ...semantic}, seq}]} = await client.query('SELECT value,seq FROM rf_project WHERE w=$1 AND p=$2', k);
        assert.deepEqual(semantic, state());
        assert.equal(draftDocuments[note.id].length, 4);
        assert.equal(seq, '4');
        const {rows} = await client.query('SELECT value FROM rf_event WHERE w=$1 AND p=$2 ORDER BY seq', k);
        assert.deepEqual(rows.map(({value: v}) => [v.type, v.subjectId, v.subjectRevision]), Array(4).fill(['artifact.updated', note.id, note.revision]));
      });
    } finally { await pool.end(); }
  });
