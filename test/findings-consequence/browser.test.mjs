import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { serveWebAsset } from '../ui/static-assets.mjs';

const { CONSEQUENCE_PLAYWRIGHT, CONSEQUENCE_CHROMIUM } = process.env;
const project = { id: 'garden', name: 'Synthetic garden' };
const history = '11111111-1111-4111-8111-111111111111';
const artifact = { id: 'note', type: 'note', title: 'Synthetic field note', revision: 1, content: { text: 'Compare finishes' } };

function decision(id, type, recommendationId) {
  return {
    id, revision: 1, state: 'open', request: {
      kind: 'product', title: `Choose finish for ${id}`, context: 'Synthetic choice', ownerRole: 'owner',
      affected: [{ id: type === 'artifact' ? artifact.id : 'card-one', type, revision: 1 }],
      blockingCardIds: type === 'artifact' ? [] : ['card-one'], evidenceIds: [artifact.id], recommendationId,
      // Labels and IDs intentionally repeat: consequences must match by ID within the current decision.
      options: ['first', 'second'].map(optionId => ({ id: optionId, label: 'Trial finish', consequence: `${id} ${optionId} consequence` })),
    },
  };
}

async function fixture(t, grouped) {
  const decisions = [decision('path', 'card', 'first'), decision('note', 'artifact', null)];
  decisions[0].request.affected.push({ id: 'attempt-one', type: 'attempt', revision: 1 });
  const writes = [], subscribers = new Set();
  let sequence = 0;
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    const role = req.headers['x-test-role'] === 'contributor' ? 'contributor' : 'owner';
    const actor = { workspaceId: 'workshop', projectId: project.id, actorId: role, deviceId: 'browser', role, actorType: 'human' };
    const send = (data, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    try {
      if (path === '/internal/session') return send({ actor, csrf: 'synthetic-browser-fixture' });
      if (path === '/api/v1/projects') return send({ items: [project] });
      if (path.endsWith('/view')) return send({ project, authority: actor, revision: 1, watermark: String(sequence),
        artifacts: [artifact], cards: [], edges: [], decisions });
      if (path.endsWith('/mission')) return send({ cards: [] });
      if (path.endsWith('/decision-inbox') && grouped) return send({ groups: [{ id: 'group', kind: 'product', items: decisions.map(d => ({
        decision: d, answer: d.answer, blockingCardIds: d.request.blockingCardIds,
        canSnooze: role === 'owner' && d.state === 'open',
        canAnswerArtifact: role === 'owner' && d.id === 'note' && d.state === 'open',
      })) }] });
      if (path.endsWith('/event-snapshot')) {
        res.setHeader('Rizzforge-Event-History', history);
        return send({ projectId: project.id, workspaceId: actor.workspaceId, sequence: String(sequence), cards: [], decisions });
      }
      if (path.endsWith('/events')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Rizzforge-Event-History': history });
        res.write(': synthetic subscription\n\n');
        subscribers.add(res);
        req.once('close', () => subscribers.delete(res));
        return;
      }
      if (req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const payload = JSON.parse(Buffer.concat(chunks));
        writes.push({ path, payload });
        if (role !== 'owner') return send({ code: 'forbidden' }, 403);
        const d = decisions.find(decision => path.endsWith(`/${decision.id}/answer`));
        if (!d || d.revision !== payload.expectedRevision) return send({ code: 'stale_revision' }, 409);
        d.state = 'answered';
        d.answer = { choiceId: payload.choiceId, actorId: role, answeredAt: '2026-01-01T00:00:00Z' };
        return send(d);
      }
      if (await serveWebAsset(path, res)) return;
      send({}, 404);
    } catch {
      if (!res.headersSent) send({}, 500);
      else res.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { chromium } = await import(pathToFileURL(CONSEQUENCE_PLAYWRIGHT));
  const browser = await chromium.launch({ executablePath: CONSEQUENCE_CHROMIUM, headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const errors = [];
  const visit = async (role = 'owner') => {
    const page = await browser.newPage({ extraHTTPHeaders: { 'x-test-role': role } });
    page.setDefaultTimeout(3500);
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', msg => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) errors.push(`console: ${msg.text()}`); });
    page.on('requestfailed', request => {
      if (['script', 'stylesheet', 'document'].includes(request.resourceType()) && !request.url().endsWith('/favicon.ico')) errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText || ''}`);
    });
    page.on('response', response => {
      const path = new URL(response.url()).pathname;
      if (response.status() >= 400 && /\/(?:\.?[A-Za-z0-9_-]+\.(?:js|css|html))?$/.test(path) && path !== '/' && !path.endsWith('/favicon.ico')) errors.push(`http ${response.status()}: ${response.url()}`);
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/${role === 'owner' ? '' : '#mission/inbox'}`);
    await page.getByRole('heading', { name: 'Mission Control', exact: true }).waitFor();
    await page.locator('#connection-status').getByText(/Live · seq/).waitFor();
    return page;
  };
  const emitChange = () => {
    const id = String(++sequence);
    const payload = { sequence: id, type: 'project.changed', workspaceId: 'workshop', projectId: project.id };
    for (const res of subscribers) res.write(`id: ${id}\nevent: ${payload.type}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  return { visit, decisions, emitChange, writes, errors };
}

const enabled = { skip: !(CONSEQUENCE_PLAYWRIGHT && CONSEQUENCE_CHROMIUM) && 'set CONSEQUENCE_PLAYWRIGHT and CONSEQUENCE_CHROMIUM', timeout: 30_000 };
const card = (page, id) => page.locator(`article[data-decision-id="${id}"]`);
const option = (decision, id) => decision.locator(`input[type=radio][value="${id}"]`);
const row = (box, name) => box.locator('.summary-row').filter({ has: box.page().getByText(name, { exact: true }) }).locator('dd');
const record = decision => decision.getByRole('button', { name: 'Record decision', exact: true });

for (const grouped of [true, false]) {
  test(`fresh Mission Control: exact decision answer (${grouped ? 'grouped inbox' : 'project projection fallback'})`, enabled, async t => {
    const f = await fixture(t, grouped);
    const page = await f.visit();
    const path = card(page, 'path'), note = card(page, 'note');
    const preview = path.locator('.check-answers-box');
    await preview.getByText('path first consequence', { exact: true }).waitFor();
    assert.equal(await option(path, 'first').isChecked(), true);

    // User click on the second row's label, not its radio target.
    await path.locator('label.option-choice').filter({ hasText: 'path second consequence' }).click();
    assert.equal(await row(preview, 'Consequence').textContent(), 'path second consequence');
    assert.deepEqual(await path.locator('.option-choice.selected input').evaluateAll(radios => radios.map(radio => [radio.value, radio.checked])), [['second', true]]);
    assert.equal(await row(note.locator('.check-answers-box'), 'Consequence').textContent(), 'Select an option to preview its consequence');
    await option(path, 'second').press('ArrowLeft');
    assert.equal(await row(preview, 'Consequence').textContent(), 'path first consequence');
    await option(path, 'first').press('ArrowRight');
    assert.equal(await row(preview, 'Consequence').textContent(), 'path second consequence');
    await option(path, 'first').evaluate(radio => { radio.checked = true; radio.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.equal(await row(preview, 'Consequence').textContent(), 'path first consequence');
    await option(path, 'second').click();
    assert.equal(await row(preview, 'Consequence').textContent(), 'path second consequence');
    assert.deepEqual(f.writes, []);

    await path.getByLabel('Response scope').selectOption('card');
    await path.getByLabel('Additional direction (optional)').fill('  Mark the turn.  ');
    await record(path).click();
    const modal = page.getByRole('dialog');
    await modal.waitFor();
    assert.deepEqual(f.writes, []);
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
    assert.deepEqual(f.writes, []);
    await record(path).press('Enter');
    assert.equal(await row(modal, 'Decision').textContent(), 'Choose finish for path');
    assert.equal(await row(modal, 'Selected option').textContent(), 'Trial finish');
    assert.equal(await row(modal, 'Consequence').textContent(), 'path second consequence');
    assert.equal(await row(modal, 'Applies to').textContent(), 'Blocked card(s) only · decision rev 1');
    assert.equal(await row(modal, 'Additional direction').textContent(), 'Mark the turn.');
    await modal.getByRole('button', { name: 'Confirm answer', exact: true }).press('Enter');
    await page.getByText('Decision recorded.').waitFor();
    assert.deepEqual(f.writes, [{ path: '/api/v1/projects/garden/decisions/path/answer',
      payload: { choiceId: 'second', expectedRevision: 1, scope: 'card', direction: 'Mark the turn.' } }]);

    const notePreview = note.locator('.check-answers-box');
    assert.equal(await record(note).isDisabled(), true);
    await option(note, 'second').press('Space');
    assert.equal(await row(notePreview, 'Consequence').textContent(), 'note second consequence');
    assert.equal(await note.getByRole('radio', { name: 'Trial finish', exact: true }).count(), 2);
    assert.equal(await option(note, 'second').evaluate(radio => document.getElementById(radio.getAttribute('aria-describedby')).textContent), 'note second consequence');
    assert.equal(await notePreview.getByRole('status').getAttribute('aria-atomic'), 'true');
    await page.reload();
    await page.locator('#connection-status').getByText(/Live · seq/).waitFor();
    await notePreview.getByText('Select an option to preview its consequence', { exact: true }).waitFor();
    assert.equal(await note.locator('input:checked').count(), 0);
    assert.equal(f.writes.length, 1);

    // Programmatic checked state with a change event, independent of click activation.
    await option(note, 'first').evaluate(radio => { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); });
    assert.equal(await row(notePreview, 'Consequence').textContent(), 'note first consequence');
    await record(note).click();
    assert.equal(await row(modal, 'Applies to').textContent(), 'This artifact revision (no policy or merge authority) · decision rev 1');
    assert.equal(await row(modal, 'Consequence').textContent(), 'note first consequence');
    await modal.getByRole('button', { name: 'Confirm answer', exact: true }).click();
    await page.getByText('No decisions waiting on you').waitFor();
    assert.deepEqual(f.writes[1], { path: '/internal/projects/garden/decision-inbox/note/answer',
      payload: { choiceId: 'first', expectedRevision: 1, scope: 'artifact' } });
    await page.getByText('Answered decisions (2)', { exact: true }).click();
    const historyCards = page.locator('.decision-card.answered');
    assert.equal(await row(historyCards.filter({ hasText: 'Choose finish for path' }), 'Consequence').textContent(), 'path second consequence');
    assert.equal(await row(historyCards.filter({ hasText: 'Choose finish for note' }), 'Consequence').textContent(), 'note first consequence');
    assert.equal(f.writes.length, 2);
    assert.deepEqual(f.errors, []);
  });
}

test('live change invalidates an open confirmation and clears a removed option; permissions stay read-only for contributors', enabled, async t => {
  const f = await fixture(t, true);
  const page = await f.visit(), contributor = await f.visit('contributor');
  const path = card(page, 'path'), blocked = card(contributor, 'path');
  assert.equal(await blocked.getByRole('radio', { disabled: true }).count(), 2);
  assert.equal(await record(blocked).count(), 0);
  await option(path, 'second').click();
  await record(path).click();
  const modal = page.getByRole('dialog');
  await modal.getByText('path second consequence', { exact: true }).waitFor();

  const d = f.decisions[0];
  d.revision++;
  d.request.options.pop();
  d.request.options[0].consequence = 'path revised consequence';
  f.emitChange();
  await modal.waitFor({ state: 'hidden' });
  await path.getByText('Fresh review required before submitting').waitFor();
  assert.deepEqual(f.writes, []);
  assert.equal(await path.locator('input[type=radio]:checked').count(), 0);
  const preview = path.locator('.check-answers-box');
  assert.equal(await row(preview, 'Consequence').textContent(), 'Select an option to preview its consequence');
  await path.getByLabel(/I reviewed the updated decision revision/).check();
  assert.equal(await record(path).isDisabled(), true);
  await option(path, 'first').click();
  assert.equal(await row(preview, 'Consequence').textContent(), 'path revised consequence');
  assert.equal(await record(path).isDisabled(), false);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.errors, []);
});
