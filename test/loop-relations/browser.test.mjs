import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { graph } from '../../apps/api/graph.mjs';
import { actor, fixture, pi, verifies } from './fixture.mjs';

const { CONTRIBUTOR_PLAYWRIGHT: playwright, CONTRIBUTOR_CHROMIUM: executablePath } = process.env;
const root = new URL('../../apps/web/', import.meta.url);

test('Studio shows exact Go link changes in the card and confirm; a concurrent edge edit requires fresh review',
  { skip: !playwright || !executablePath, timeout: 30_000 }, async t => {
    const { state, proposal, body, apply } = fixture();
    const project = { id: actor.projectId, name: 'Synthetic garden' };
    const events = new Set();
    const { promise: streaming, resolve: streamReady } = Promise.withResolvers();
    const writes = [];
    const history = '11111111-1111-4111-8111-111111111111';
    const server = createServer(async (req, res) => {
      const path = new URL(req.url, 'http://127.0.0.1').pathname;
      const send = (value, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      try {
        if (path === '/internal/session') return send({ csrf: 'synthetic', actor });
        if (path === '/api/v1/projects') return send({ items: [project] });
        if (path.endsWith('/events')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Rizzforge-Event-History': history }).write(': synthetic\n\n');
          events.add(res);
          streamReady();
          req.once('close', () => events.delete(res));
          return;
        }
        if (path.endsWith('/event-snapshot')) {
          res.setHeader('Rizzforge-Event-History', history);
          return send({ workspaceId: actor.workspaceId, projectId: actor.projectId, sequence: '0', cards: [], decisions: [] });
        }
        if (path.endsWith('/view')) return send({ project, pi, revision: state.revision, watermark: '0', artifacts: Object.values(state.artifacts),
          edges: state.edges, proposals: [proposal], specification: { id: 'brief', revision: state.revision, state: 'draft' },
          cards: [], decisions: [], plans: [], capabilities: { workspace: 'live', pi: 'go' }, authority: { ...actor, canApplyProposal: true } });
        if (path.endsWith('/mission') || path.endsWith('/decision-inbox')) return send({});
        if (path.endsWith('/pi/invocations')) return send({ items: [] });
        if (path.endsWith('/conversation')) return send({ messages: [], turn: null, interview: null });
        if (path.endsWith(`/proposals/${proposal.id}/apply`) && req.method === 'POST') {
          let raw = '';
          for await (const chunk of req) raw += chunk;
          const payload = JSON.parse(raw);
          writes.push(payload);
          return send(await apply(payload), 201);
        }
        const asset = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] }[path];
        if (asset) return res.writeHead(200, { 'Content-Type': asset[1] }).end(await readFile(new URL(asset[0], root)));
        send({}, 404);
      } catch (err) {
        if (!res.headersSent) send({ code: err.code }, err.status ?? 500);
        else res.end();
      }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { for (const res of events) res.end(); server.closeAllConnections(); server.close(); });
    const origin = `http://127.0.0.1:${server.address().port}`;
    const { chromium } = await import(pathToFileURL(playwright));
    const browser = await chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    page.setDefaultTimeout(6_000);
    await page.goto(`${origin}/#studio`);
    await streaming;
    const card = page.locator(`[data-pi-proposal-id="${proposal.id}"]`);
    const dialog = page.getByRole('dialog');
    const row = (scope, name) => scope.locator('.summary-row').filter({ has: page.getByText(name, { exact: true }) }).locator('dd');
    async function assertReview(scope, retained, added, result) {
      for (const [name, value] of [['Retained verifies links', retained], ['New verifies links', added],
        ['Resulting verifies links', result], ['Removed verifies links', 'None']]) {
        assert.equal(await row(scope, name).textContent(), value);
      }
    }
    const kept = 'Walk the route (already), Read the field guide (human)';
    const added = 'Find every marker (new_check)';
    await assertReview(card, kept, added, `${kept}, ${added}`);
    assert.doesNotMatch(await card.textContent(), /not_an_edge/);
    await card.getByRole('button', { name: 'Apply proposal' }).click();
    await assertReview(dialog, kept, added, `${kept}, ${added}`);
    assert.deepEqual(writes, []);

    // Simulate another editor adding the selected check without changing any
    // selected artifact revision. No event delivery: the server must catch it.
    graph({ op: 'studioGraph', state, actor, params: { projectId: actor.projectId }, emit() {},
      body: { ...verifies('new_check'), action: 'addEdge', expectedRevision: 5 } });
    await dialog.getByRole('button', { name: 'Apply proposal' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText(/working graph changed after review.*Reload the proposal queue/).waitFor();
    assert.deepEqual(writes, [{ ...body, expectedGraphRevision: 5 }]);
    assert.equal(proposal.state, 'open');

    await page.getByRole('button', { name: 'Reload proposal queue' }).click();
    await card.getByText('Relationship effect at working revision 6').waitFor();
    await assertReview(card, `${kept}, ${added}`, 'None', `${kept}, ${added}`);
    await card.getByRole('button', { name: 'Apply proposal' }).click();
    await assertReview(dialog, `${kept}, ${added}`, 'None', `${kept}, ${added}`);
    await dialog.getByRole('button', { name: 'Apply proposal' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await card.getByText('accepted', { exact: true }).waitFor();
    assert.deepEqual(writes, [{ ...body, expectedGraphRevision: 5 }, { ...body, expectedGraphRevision: 6 }]);
    assert.deepEqual(state.edges, [verifies('already'), verifies('human'), verifies('new_check', 'other'), verifies('new_check')]);
  });
