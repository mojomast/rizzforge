// Comprehensive end-to-end browser, accessibility, and screenshot proof against the shipped Docker app.
// Never prints setup tokens, invite proofs, receipts, or bearer tokens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const {
  REDESIGN_PLAYWRIGHT,
  REDESIGN_CHROMIUM,
  REDESIGN_AXE_JS,
  REDESIGN_IMAGE = 'rizzforge-redesign:local',
  REDESIGN_CAPTURE_SCREENSHOTS = '0',
} = process.env;

const configured = Boolean(REDESIGN_PLAYWRIGHT && REDESIGN_CHROMIUM && REDESIGN_AXE_JS);

async function waitReady(origin) {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${origin}/readyz`).catch(() => null);
    if (res?.ok) return;
    await delay(400);
  }
  throw new Error(`Container did not become ready at ${origin}`);
}

async function startContainer(t, label) {
  const name = `${label}-${randomUUID()}`;
  const vol = `${name}-vol`;
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(err => err ? reject(err) : resolve()));
  execFileSync('docker', ['volume', 'create', vol], { stdio: 'ignore' });
  t.after(() => {
    try { execFileSync('docker', ['rm', '-f', '-v', name], { stdio: 'ignore' }); } catch {}
    try { execFileSync('docker', ['volume', 'rm', vol], { stdio: 'ignore' }); } catch {}
  });
  execFileSync('docker', [
    'run', '-d', '--name', name, '--stop-timeout', '60',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '-e', `RIZZFORGE_ORIGIN=http://127.0.0.1:${port}`,
    '--mount', `type=volume,src=${vol},dst=/data`,
    '-p', `127.0.0.1:${port}:7410`,
    REDESIGN_IMAGE,
  ], { stdio: 'ignore' });
  return {
    origin: `http://127.0.0.1:${port}`,
    secret: () => execFileSync('docker', ['exec', name, 'cat', '/data/setup-token'], { encoding: 'utf8' }).trim(),
    restart: () => execFileSync('docker', ['restart', name], { stdio: 'ignore' }),
  };
}

async function apiReq(origin, path, { body, bearer, cookie, csrf } = {}) {
  const headers = { Accept: 'application/json', Origin: origin };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = randomUUID();
  }
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  const res = await fetch(`${origin}${path}`, {
    method: body !== undefined ? 'POST' : 'GET',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'error',
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

async function runAxe(context, page, axeSource, label) {
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send('Runtime.evaluate', { expression: axeSource });
    const evalRes = await cdp.send('Runtime.evaluate', {
      expression: `axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }).then(r => {
        const lum = rgb => {
          const m = rgb.match(/\\d+/g).map(Number).slice(0, 3).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2];
        };
        const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
        return {
          violations: r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.map(n => n.target) })),
          incomplete: r.incomplete.map(v => ({
            id: v.id, impact: v.impact, help: v.help,
            nodes: v.nodes.map(n => {
              const el = document.querySelector(n.target[0]);
              const st = el ? getComputedStyle(el) : null;
              return {
                target: n.target, tag: el?.tagName, messageKey: n.any?.[0]?.data?.messageKey,
                computedContrast: st ? Number(ratio(st.color, st.backgroundColor).toFixed(2)) : null,
                summary: n.failureSummary || n.any?.map(a => a.message).join('; '),
              };
            }),
          })),
        };
      })`,
      returnByValue: true,
      awaitPromise: true,
    });
    const res = evalRes.result.value;
    assert.deepEqual(res.violations, [], `${label}: axe violations: ${JSON.stringify(res.violations)}`);
    const unexpectedIncomplete = res.incomplete.filter(item => {
      if (item.id !== 'color-contrast') return true;
      // Chromium 145+ UA shadow-DOM triggers elmPartiallyObscured on native <textarea> even on flat solid backgrounds.
      // Verify computed contrast directly (>= 7:1) and reject any other incomplete node.
      return !item.nodes.every(n => n.tag === 'TEXTAREA' && n.messageKey === 'elmPartiallyObscured' && n.computedContrast >= 7.0);
    });
    assert.deepEqual(unexpectedIncomplete, [], `${label}: unexpected axe incomplete checks: ${JSON.stringify(unexpectedIncomplete)}`);
    return res;
  } finally {
    await cdp.detach();
  }
}

async function checkAXAndFocus(context, page, label) {
  const cdp = await context.newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const unnamedButtons = nodes.filter(n => n.role?.value === 'button' && !n.name?.value && !n.ignored);
    assert.equal(unnamedButtons.length, 0, `${label}: found unnamed buttons in AX tree`);
    assert.ok(nodes.some(n => n.role?.value === 'main'), `${label}: missing main landmark`);
    assert.ok(nodes.some(n => n.role?.value === 'status'), `${label}: missing status live region`);
  } finally {
    await cdp.detach();
  }
}

async function checkVisibleFocusAndNoObscure(page, label) {
  await page.keyboard.press('Tab');
  const focusInfo = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const topbar = document.querySelector('.topbar')?.getBoundingClientRect();
    const obscuredByTopbar = Boolean(topbar && getComputedStyle(document.querySelector('.topbar')).position === 'sticky'
      && rect.top < topbar.bottom && rect.bottom > topbar.top && !el.closest('.topbar') && !el.closest('.rail'));
    return { tag: el.tagName, outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth), obscuredByTopbar };
  });
  assert.ok(focusInfo, `${label}: Tab did not focus an element`);
  assert.ok(focusInfo.outlineStyle !== 'none' && focusInfo.outlineWidth >= 2, `${label}: focus outline too weak: ${JSON.stringify(focusInfo)}`);
  assert.equal(focusInfo.obscuredByTopbar, false, `${label}: focused element obscured by sticky topbar`);
}

test('Flow A: new project from scratch (create artifacts & edges in Studio, approve, compile, release)', {
  skip: !configured && 'Set REDESIGN_PLAYWRIGHT, REDESIGN_CHROMIUM, REDESIGN_AXE_JS',
  timeout: 120_000,
}, async t => {
  const { chromium } = await import(pathToFileURL(REDESIGN_PLAYWRIGHT).href);
  const axeSource = await readFile(REDESIGN_AXE_JS, 'utf8');
  const box = await startContainer(t, 'rf-e2e-scratch');
  await waitReady(box.origin);

  const browser = await chromium.launch({ executablePath: REDESIGN_CHROMIUM, headless: true });
  t.after(() => browser.close());
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));

  await page.goto(`${box.origin}/setup`);
  await page.getByRole('heading', { name: 'Create your workspace' }).waitFor();
  await runAxe(ctx, page, axeSource, 'setup');

  // Skip link keyboard check
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Skip to main content');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'main');

  await page.locator('[name=setupSecret]').fill(box.secret());
  await page.locator('[name=displayName]').fill('Alex Rivera');
  await page.locator('[name=projectName]').fill('Trail beacons');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await page.getByRole('heading', { name: 'Start from scratch' }).waitFor();
  await runAxe(ctx, page, axeSource, 'studio-empty');

  // Create Requirement, Acceptance, and Work Package directly in Studio
  await page.getByRole('button', { name: 'Create first artifact' }).click();
  await page.locator('dialog input').first().fill('Solar trail beacon visibility');
  await page.locator('dialog textarea').first().fill('Beacons remain visible from 30 meters at dusk without glare.');
  await page.locator('dialog').getByRole('button', { name: 'Create artifact' }).click();
  await page.getByText('Artifact created.').waitFor();

  await page.getByRole('button', { name: 'New artifact' }).click();
  await page.locator('dialog select').first().selectOption('acceptance');
  await page.locator('dialog input').first().fill('Field dusk visibility check');
  await page.locator('dialog textarea').first().fill('Walkers identify every trail beacon from 30m after sunset.');
  await page.locator('dialog').getByRole('button', { name: 'Create artifact' }).click();
  await page.getByText('Field dusk visibility check').first().waitFor();

  await page.getByRole('button', { name: 'New artifact' }).click();
  await page.locator('dialog select').first().selectOption('work_package');
  await page.locator('dialog input').first().fill('Build beacon lens');
  await page.locator('dialog textarea').nth(0).fill('Manufacture diffused polycarbonate lens housing.');
  await page.locator('dialog textarea').nth(1).fill('Run photometric glare test in dark room.');
  await page.locator('dialog textarea').nth(2).fill('Attach glare measurements and CAD rev.');
  await page.locator('dialog textarea').nth(3).fill('hardware/lens/');
  await page.locator('dialog').getByRole('button', { name: 'Create artifact' }).click();
  await page.getByText('Build beacon lens').first().waitFor();

  // Add verifies & implements typed relationships in Studio
  await page.getByRole('button', { name: 'Add relationship' }).first().click();
  await page.locator('dialog select').nth(0).selectOption('verifies');
  await page.locator('dialog select').nth(1).selectOption({ index: 1 });
  await page.locator('dialog select').nth(2).selectOption({ index: 1 });
  await page.locator('dialog').getByRole('button', { name: 'Add relationship' }).click();
  await page.getByText('Relationship added.').waitFor();

  await page.getByRole('button', { name: 'Add relationship' }).first().click();
  await page.locator('dialog select').nth(0).selectOption('implements');
  await page.locator('dialog select').nth(1).selectOption({ index: 1 });
  await page.locator('dialog select').nth(2).selectOption({ index: 1 });
  await page.locator('dialog').getByRole('button', { name: 'Add relationship' }).click();
  await page.getByText('Recorded relationships (2)').waitFor();

  await runAxe(ctx, page, axeSource, 'studio-from-scratch');

  // Approve specification & verify unambiguous approved banner + snapshot history
  await page.getByRole('link', { name: 'Specification' }).click();
  await page.getByRole('button', { name: 'Approve specification' }).click();
  await page.getByRole('button', { name: 'Approve revision' }).click();
  await page.getByText('Specification approved.').waitFor();
  await page.getByText('Approved baseline · Revision').waitFor();
  await runAxe(ctx, page, axeSource, 'specification-approved');

  // Compile plan & release Wave 1
  await page.getByRole('link', { name: 'Plan & board', exact: true }).click();
  await page.getByRole('button', { name: 'Preview plan' }).click();
  await page.getByRole('button', { name: 'Release wave 1' }).click();
  await page.getByRole('button', { name: 'Release wave', exact: true }).click();
  await page.getByText('Wave 1 released.').waitFor();
  await runAxe(ctx, page, axeSource, 'plan-from-scratch');

  assert.deepEqual(pageErrors, []);
});

test('Flow B: full redesigned journey (enrollment, Pi, waves, parked decision, stale review, pause & handover, retirement, a11y & zoom)', {
  skip: !configured && 'Set REDESIGN_PLAYWRIGHT, REDESIGN_CHROMIUM, REDESIGN_AXE_JS',
  timeout: 180_000,
}, async t => {
  const { chromium } = await import(pathToFileURL(REDESIGN_PLAYWRIGHT).href);
  const axeSource = await readFile(REDESIGN_AXE_JS, 'utf8');
  const box = await startContainer(t, 'rf-e2e-full');
  await waitReady(box.origin);

  const browser = await chromium.launch({ executablePath: REDESIGN_CHROMIUM, headless: true });
  t.after(() => browser.close());
  const ownerCtx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
  const reviewerCtx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
  const ownerPage = await ownerCtx.newPage();
  const reviewerPage = await reviewerCtx.newPage();
  const errors = [];
  for (const p of [ownerPage, reviewerPage]) p.on('pageerror', e => errors.push(e.message));

  const maybeShot = async (page, filename) => {
    if (REDESIGN_CAPTURE_SCREENSHOTS === '1') {
      await delay(250);
      await page.screenshot({ path: `docs/screenshots/${filename}`, fullPage: false });
    }
  };

  // 1. Owner Setup
  await ownerPage.goto(`${box.origin}/setup`);
  await ownerPage.locator('[name=setupSecret]').fill(box.secret());
  await ownerPage.locator('[name=displayName]').fill('Garden director');
  await ownerPage.locator('[name=projectName]').fill('Night garden');
  await ownerPage.getByRole('button', { name: 'Create workspace' }).click();
  await ownerPage.getByRole('heading', { name: 'Start from scratch' }).waitFor();

  // 2. Separate Human Browser Enrollment + Agent Enrollment via People & Devices
  await ownerPage.getByRole('link', { name: 'People & devices' }).click();
  await ownerPage.getByRole('heading', { name: 'Non-secret welcome packet' }).waitFor();
  const instanceFp = await ownerPage.locator('.copy-row code').first().textContent();
  assert.match(instanceFp, /^[a-f0-9]{64}$/);

  // Create human reviewer invitation
  await ownerPage.locator('input[placeholder*="Maya"]').fill('Maya Chen');
  await ownerPage.getByRole('button', { name: 'Create browser invitation' }).click();
  await ownerPage.locator('.delivery-drawer textarea').waitFor();
  const humanMat = /^Invitation ID: ([\w-]+)\nInvitation proof: ([\w-]+)$/.exec(await ownerPage.locator('.delivery-drawer textarea').inputValue());
  assert.ok(humanMat, 'expected human invitation material');
  const [, humanInvId, humanInvProof] = humanMat;
  await ownerPage.getByRole('button', { name: 'Clear now' }).click();
  // Ensure credential is NOT leaked in page DOM
  assert.equal((await ownerPage.locator('body').innerText()).includes(humanInvProof), false);

  // Reviewer enrolls in separate browser context on /connect.html
  await reviewerPage.goto(`${box.origin}/connect.html`);
  await reviewerPage.locator('#instance').fill(instanceFp);
  await reviewerPage.locator('#invite').fill(humanInvId);
  await reviewerPage.locator('#proof').fill(humanInvProof);
  await reviewerPage.getByRole('button', { name: 'Start browser enrollment' }).click();
  await reviewerPage.locator('#confirm').waitFor({ state: 'visible' });
  await runAxe(reviewerCtx, reviewerPage, axeSource, 'connect-confirm');
  const humanDevFp = await reviewerPage.locator('#fingerprint').textContent();

  // Owner approves human reviewer fingerprint in #people
  await ownerPage.getByRole('button', { name: 'Refresh lists' }).click();
  const attemptInput = ownerPage.getByLabel('Independently verified fingerprint').first();
  await attemptInput.fill(humanDevFp);
  await ownerPage.getByRole('button', { name: 'Approve fingerprint' }).first().click();
  await ownerPage.locator('.delivery-drawer textarea').waitFor();
  const humanReceipt = await ownerPage.locator('.delivery-drawer textarea').inputValue();
  await ownerPage.getByRole('button', { name: 'Clear now' }).click();

  await reviewerPage.locator('#receipt').fill(humanReceipt);
  await reviewerPage.getByRole('button', { name: 'Activate and pair' }).click();
  await reviewerPage.getByText('Signed in as reviewer.').waitFor();

  // Create separate agent invitation (implementer)
  await ownerPage.getByRole('button', { name: 'Invite agent (CLI)' }).click();
  await ownerPage.locator('input[placeholder*="implementer"]').fill('Dusk builder agent');
  await ownerPage.getByRole('button', { name: 'Create agent invitation' }).click();
  await ownerPage.locator('.delivery-drawer textarea').waitFor();
  const agentMat = /^Invitation ID: ([\w-]+)\nInvitation proof: ([\w-]+)$/.exec(await ownerPage.locator('.delivery-drawer textarea').inputValue());
  assert.ok(agentMat, 'expected agent invitation material');
  const [, agentInvId, agentInvProof] = agentMat;
  await ownerPage.getByRole('button', { name: 'Clear now' }).click();

  // Real Ed25519 agent enrollment via API
  const agentKeys = generateKeyPairSync('ed25519');
  const agentPub = agentKeys.publicKey.export({ format: 'der', type: 'spki' });
  const agentFp = createHash('sha256').update(agentPub).digest('hex');
  const signAgent = msg => sign(null, Buffer.from(msg), agentKeys.privateKey).toString('base64url');

  const attemptRes = await apiReq(box.origin, '/enroll/v1/attempts', {
    body: { inviteId: agentInvId, inviteProof: agentInvProof, transportPublicKey: 'local-dev', applicationPublicKey: agentPub.toString('base64url') },
  });
  assert.equal(attemptRes.status, 201);

  await ownerPage.getByRole('button', { name: 'Refresh lists' }).click();
  await ownerPage.getByLabel('Independently verified fingerprint').first().fill(agentFp);
  await ownerPage.getByRole('button', { name: 'Approve fingerprint' }).first().click();
  await ownerPage.locator('.delivery-drawer textarea').waitFor();
  const agentReceipt = await ownerPage.locator('.delivery-drawer textarea').inputValue();
  await ownerPage.getByRole('button', { name: 'Clear now' }).click();

  const confirmRes = await apiReq(box.origin, `/enroll/v1/attempts/${attemptRes.data.attemptId}/confirm`, {
    body: { possessionProof: signAgent(attemptRes.data.challenge), authorizationReceipt: agentReceipt },
  });
  assert.ok(confirmRes.ok, `confirm failed with ${confirmRes.status}`);
  const activateRes = await apiReq(box.origin, '/api/v1/activation', {
    body: {
      activationGrant: confirmRes.data.activationGrant,
      possessionProof: signAgent(JSON.stringify(['rizzforge-local-activation-v1', instanceFp, confirmRes.data.deviceId, confirmRes.data.activationGrant])),
    },
  });
  assert.ok(activateRes.ok, `activate failed with ${activateRes.status}`);
  const chalRes = await apiReq(box.origin, '/internal/device-challenges', { body: { deviceId: confirmRes.data.deviceId } });
  const credRes = await apiReq(box.origin, '/internal/agent-credential', {
    body: { deviceId: confirmRes.data.deviceId, possessionProof: signAgent(chalRes.data.challenge) },
  });
  assert.ok(credRes.ok, `agent-credential failed with ${credRes.status}`);
  const agentToken = credRes.data.accessToken;
  const agentMe = await apiReq(box.origin, '/api/v1/me', { bearer: agentToken });
  assert.equal(agentMe.data.actorType, 'agent');

  await ownerPage.getByRole('button', { name: 'Refresh lists' }).click();
  await runAxe(ownerCtx, ownerPage, axeSource, 'people-and-devices');
  await maybeShot(ownerPage, 'onboarding.png');

  // 3. Studio + Night garden Demo + Pi Proposal
  await ownerPage.getByRole('link', { name: 'Studio' }).click();
  await ownerPage.getByRole('button', { name: 'Load Night garden demo' }).first().click();
  // Verify Escape dismisses confirmation modal and restores focus
  await ownerPage.keyboard.press('Escape');
  await ownerPage.locator('dialog').waitFor({ state: 'detached' });

  await ownerPage.getByRole('button', { name: 'Load Night garden demo' }).first().click();
  await ownerPage.getByRole('button', { name: 'Load synthetic demo' }).click();
  await ownerPage.getByText('Synthetic demo', { exact: true }).waitFor();

  // Select field_note via keyboard & request Pi fixture proposal
  await ownerPage.locator('[data-artifact-id="field_note"]').focus();
  await ownerPage.keyboard.press('Enter');
  assert.equal(await ownerPage.evaluate(() => document.activeElement?.id), 'inspector-heading');
  await ownerPage.getByRole('button', { name: 'Request Pi fixture' }).click();
  await ownerPage.getByRole('heading', { name: 'Clarify: A garden after dusk' }).waitFor();

  // Verify ZERO axe violations AND ZERO axe incomplete checks on Studio (resolving prior incomplete check!)
  await runAxe(ownerCtx, ownerPage, axeSource, 'studio-demo-with-pi');
  await checkAXAndFocus(ownerCtx, ownerPage, 'studio');
  await maybeShot(ownerPage, 'studio.png');

  // Apply proposal & approve specification
  await ownerPage.getByRole('button', { name: 'Apply proposal' }).click();
  await ownerPage.locator('dialog').getByRole('button', { name: 'Apply proposal' }).click();
  await ownerPage.getByText('Proposal applied to Studio draft.').waitFor();

  await ownerPage.getByRole('link', { name: 'Specification' }).click();
  await ownerPage.getByRole('button', { name: 'Approve specification' }).click();
  await ownerPage.getByRole('button', { name: 'Approve revision' }).click();
  await ownerPage.getByText('Specification approved.').waitFor();
  await runAxe(ownerCtx, ownerPage, axeSource, 'specification');

  // 4. Plan & Board (parallel Wave 1 + blocked Wave 2 explanation, NO enabled Release wave 2)
  await ownerPage.getByRole('link', { name: 'Plan & board', exact: true }).click();
  await ownerPage.getByRole('button', { name: 'Preview plan' }).click();
  await ownerPage.getByText('Why this wave cannot release yet').waitFor();
  assert.equal(await ownerPage.getByRole('button', { name: 'Release wave 2' }).count(), 0, 'Blocked Wave 2 must not render an enabled release button');
  await runAxe(ownerCtx, ownerPage, axeSource, 'plan-preview');
  await maybeShot(ownerPage, 'plan.png');

  await ownerPage.getByRole('button', { name: 'Release wave 1' }).click();
  await ownerPage.getByRole('button', { name: 'Release wave', exact: true }).click();
  await ownerPage.getByText('Wave 1 released.').waitFor();

  // 5. Parked-card decision + Draft preservation + Fresh review enforcement
  const projRes = await apiReq(box.origin, '/api/v1/projects', { bearer: agentToken });
  const projectId = projRes.data.items[0].id;
  const readyRes = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/ready`, { bearer: agentToken });
  const markerCard = readyRes.data.items.find(c => c.packageId === 'marker');
  const guideCard = readyRes.data.items.find(c => c.packageId === 'guide');
  assert.ok(markerCard && guideCard, 'Wave 1 cards should be ready for agent');

  // Agent claims marker card, checkpoints, creates blocking decision, and parks
  const claim1 = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/claim`, {
    bearer: agentToken, body: { expectedRevision: markerCard.revision },
  });
  assert.ok(claim1.ok, `claim1 failed: ${claim1.status}`);
  const cp1 = await apiReq(box.origin, `/internal/projects/${projectId}/cards/${markerCard.id}/checkpoint`, {
    bearer: agentToken, body: { attemptId: claim1.data.id, fence: claim1.data.fence, expectedRevision: claim1.data.cardRevision, text: 'Prototype housing cut; awaiting finish decision before coating.' },
  });
  assert.ok(cp1.ok, `cp1 failed: ${cp1.status}`);
  const decCreate = await apiReq(box.origin, `/api/v1/projects/${projectId}/decisions`, {
    bearer: agentToken,
    body: {
      kind: 'product',
      title: 'Approve matte ceramic glaze for dusk path markers?',
      context: 'The path marker prototype is ready for coating. Matte glaze preserves dark adaptation while reflective paint extends viewing distance.',
      affected: [{ type: 'card', id: markerCard.id, revision: claim1.data.cardRevision }],
      blockingCardIds: [markerCard.id],
      evidenceIds: ['field_note'],
      ownerRole: 'owner',
      recommendationId: 'matte_glaze',
      options: [
        { id: 'matte_glaze', label: 'Matte ceramic glaze', consequence: 'Eliminates glare on the pollinator path; requires markers every 15m.' },
        { id: 'reflective_band', label: 'Reflective top band', consequence: 'Visible at 30m; requires a night-vision glare test before pilot.' },
      ],
    },
  });
  assert.ok(decCreate.ok, `decCreate failed: ${decCreate.status}`);
  const parkRes = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/park`, {
    bearer: agentToken,
    body: { attemptId: claim1.data.id, fence: claim1.data.fence, expectedRevision: claim1.data.cardRevision + 1, checkpointId: cp1.data.checkpointId, decisionId: decCreate.data.id },
  });
  assert.ok(parkRes.ok, `parkRes failed: ${parkRes.status}`);

  // Owner opens Mission Control: verifies 5-stage decision order + parked card blocker!
  await ownerPage.getByRole('link', { name: /Mission Control/ }).click();
  const parkedDecisionCard = ownerPage.locator(`[data-decision-id="${decCreate.data.id}"]`);
  await parkedDecisionCard.waitFor();
  const stages = await parkedDecisionCard.locator('.stage-eyebrow').allTextContents();
  assert.deepEqual(stages, ['1 · Decision', '2 · Affected work', '3 · Options', '4 · Evidence', '5 · Consequences & response']);
  await runAxe(ownerCtx, ownerPage, axeSource, 'mission-control-inbox');
  await checkAXAndFocus(ownerCtx, ownerPage, 'mission-control');
  await maybeShot(ownerPage, 'mission-control.png');

  // Test draft preservation across live revision bump without manual reload:
  // User drafts direction; meanwhile decision revision bumps via snooze; live SSE sync updates rev, preserves draft & requires fresh review!
  await parkedDecisionCard.locator('textarea').fill('Use matte ceramic glaze and space markers 15m apart.');
  const ownerCookies = await ownerCtx.cookies();
  const ownerCookieHdr = `rizzforge_session=${ownerCookies.find(c => c.name === 'rizzforge_session').value}`;
  const sessRes = await apiReq(box.origin, '/internal/session', { cookie: ownerCookieHdr });
  const snoozeBump = await apiReq(box.origin, `/internal/projects/${projectId}/decision-inbox/${decCreate.data.id}/snooze`, {
    cookie: ownerCookieHdr, csrf: sessRes.data.csrf,
    body: { expectedRevision: decCreate.data.revision, until: new Date(Date.now() + 7200_000).toISOString() },
  });
  assert.ok(snoozeBump.ok, `snoozeBump failed: ${snoozeBump.status}`);

  // Automatic live sync detects revision bump without manual reload, preserves draft, and requires fresh review!
  await parkedDecisionCard.getByText('Fresh review required before submitting').waitFor({ timeout: 8000 });
  assert.equal(await parkedDecisionCard.locator('textarea').inputValue(), 'Use matte ceramic glaze and space markers 15m apart.');
  assert.equal(await parkedDecisionCard.getByRole('button', { name: 'Record decision' }).isDisabled(), true);
  await parkedDecisionCard.getByLabel(/I reviewed the updated decision revision/).check();
  await parkedDecisionCard.getByRole('button', { name: 'Record decision' }).click();
  await ownerPage.getByRole('dialog').getByRole('button', { name: 'Confirm answer' }).click();
  await ownerPage.getByText('Decision recorded.').waitFor();

  // 6. Stale Review Recovery (agent resumes & submits exact head -> reviewer drafts -> head changes -> preserves draft & requires fresh review -> accepts)
  const cardNow = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}`, { bearer: agentToken });
  const resumeClaim = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/claim`, {
    bearer: agentToken, body: { expectedRevision: cardNow.data.revision, resumeAttemptId: claim1.data.id },
  });
  assert.ok(resumeClaim.ok, `resumeClaim failed: ${resumeClaim.status}`);
  const head1 = 'a'.repeat(40);
  const sub1 = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/submit`, {
    bearer: agentToken,
    body: {
      attemptId: resumeClaim.data.id, fence: resumeClaim.data.fence, expectedRevision: resumeClaim.data.cardRevision,
      evidence: {
        headSha: head1, requirements: ['quiet_path'], artifactIds: ['field_note'],
        tests: [{ command: 'npm run test:glare', outcome: 'passed', artifactId: 'field_note' }],
        risks: ['Wet stone reflection at rain'],
      },
    },
  });
  assert.ok(sub1.ok, `sub1 failed: ${sub1.status}`);

  // Owner assigns Maya Chen (distinct enrolled human reviewer) in Mission Control -> Reviews
  await ownerPage.getByRole('link', { name: /Reviews/ }).click();
  const revCardOwner = ownerPage.locator(`[data-review-card-id="${markerCard.id}"]`);
  await revCardOwner.waitFor();
  const mayaValue = await revCardOwner.locator('select option').evaluateAll(opts => opts.find(o => o.textContent.includes('Maya Chen'))?.value);
  assert.ok(mayaValue, 'Maya Chen should appear in eligible reviewers list');
  await revCardOwner.getByLabel('Assign distinct human reviewer').selectOption(mayaValue);
  await revCardOwner.getByRole('button', { name: 'Assign reviewer' }).click();
  await ownerPage.getByText('Reviewer assigned.').waitFor();

  // Reviewer opens Mission Control -> Reviews, writes findings draft
  await reviewerPage.goto(`${box.origin}/#mission/reviews`);
  const revCardMaya = reviewerPage.locator(`[data-review-card-id="${markerCard.id}"]`);
  await revCardMaya.getByText(head1).waitFor();
  await runAxe(reviewerCtx, reviewerPage, axeSource, 'mission-reviews-reviewer');
  await revCardMaya.getByLabel('Verdict').selectOption('accept');
  await revCardMaya.getByLabel('Review findings').fill('Verified glare threshold against field_note criteria.');

  // Simulate stale revision before Maya clicks submit: another review/resubmit moves card to head2!
  const revCookies = await reviewerCtx.cookies();
  const revCookieHdr = `rizzforge_session=${revCookies.find(c => c.name === 'rizzforge_session').value}`;
  const revSess = await apiReq(box.origin, '/internal/session', { cookie: revCookieHdr });
  const projTuple = await apiReq(box.origin, `/internal/projects/${projectId}/cards/${markerCard.id}/review`, { cookie: revCookieHdr });
  const reworkRes = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/reviews`, {
    cookie: revCookieHdr, csrf: revSess.data.csrf,
    body: { headSha: projTuple.data.headSha, evidenceDigest: projTuple.data.evidenceDigest, expectedRevision: projTuple.data.expectedRevision, verdict: 'rework', findings: ['Needs second pass'] },
  });
  assert.ok(reworkRes.ok, `reworkRes failed: ${reworkRes.status}`);
  const reClaim = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/claim`, {
    bearer: agentToken, body: { expectedRevision: projTuple.data.expectedRevision + 1 },
  });
  assert.ok(reClaim.ok, `reClaim failed: ${reClaim.status}`);
  const head2 = 'b'.repeat(40);
  const sub2 = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/submit`, {
    bearer: agentToken,
    body: {
      attemptId: reClaim.data.id, fence: reClaim.data.fence, expectedRevision: reClaim.data.cardRevision,
      evidence: {
        headSha: head2, requirements: ['quiet_path'], artifactIds: ['field_note'],
        tests: [{ command: 'npm run test:glare', outcome: 'passed', artifactId: 'field_note' }],
        risks: [],
      },
    },
  });
  assert.ok(sub2.ok, `sub2 failed: ${sub2.status}`);

  // Maya's open Mission Control tab automatically receives the head change without manual reload, preserves findings, and requires fresh review!
  await revCardMaya.getByText(head2).waitFor({ timeout: 8000 });
  await revCardMaya.getByText('Submission, evidence, or authorization changed — fresh review required').waitFor();
  assert.equal(await revCardMaya.getByLabel('Review findings').inputValue(), 'Verified glare threshold against field_note criteria.');
  assert.equal(await revCardMaya.getByRole('button', { name: 'Record local review' }).isDisabled(), true);
  await revCardMaya.getByLabel(/I reviewed the updated submission head/).check();
  await revCardMaya.getByRole('button', { name: 'Record local review' }).click();
  await reviewerPage.getByText('Local human review recorded.').waitFor();

  // 7. Pause & Handover in Mission Control -> Work windows & handover
  await ownerPage.getByRole('link', { name: 'Work windows & handover' }).click();
  await ownerPage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await ownerPage.getByLabel(/Dusk builder agent/).check();
  await ownerPage.getByRole('button', { name: 'Open local window' }).click();
  await ownerPage.getByText('Local authorization window opened.').waitFor();

  // Agent claims guide card under the active window
  const guideClaim = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${guideCard.id}/claim`, {
    bearer: agentToken, body: { expectedRevision: guideCard.revision },
  });
  assert.ok(guideClaim.ok, `guideClaim failed: ${guideClaim.status}`);

  await ownerPage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await ownerPage.getByText('1 / 2').waitFor();
  await ownerPage.getByRole('button', { name: 'Pause new claims' }).first().click();
  await ownerPage.locator('dialog').getByRole('button', { name: 'Pause new claims' }).click();
  await ownerPage.getByText('Paused — new claims blocked').waitFor();

  await ownerPage.getByRole('button', { name: 'Handover report' }).first().click();
  await ownerPage.getByRole('heading', { name: 'Window handover report' }).waitFor();
  await ownerPage.getByText('New claims are paused. Active claims listed below were already in flight').waitFor();
  await runAxe(ownerCtx, ownerPage, axeSource, 'mission-windows-handover');

  // 8. Superseded Work Retirement (edit spec -> approve new rev -> retire active superseded guide card on Board!)
  await ownerPage.getByRole('link', { name: 'Studio' }).click();
  await ownerPage.getByRole('button', { name: 'New artifact' }).click();
  await ownerPage.locator('dialog select').first().selectOption('note');
  await ownerPage.locator('dialog input').first().fill('Rain contingency note');
  await ownerPage.locator('dialog textarea').first().fill('Add reflective gravel on wet bends.');
  await ownerPage.locator('dialog').getByRole('button', { name: 'Create artifact' }).click();
  await ownerPage.getByText('Artifact created.').waitFor();

  await ownerPage.getByRole('link', { name: 'Specification' }).click();
  await ownerPage.getByRole('button', { name: 'Approve specification' }).click();
  await ownerPage.getByRole('button', { name: 'Approve revision' }).click();
  await ownerPage.getByText('Specification approved.').waitFor();

  await ownerPage.getByRole('link', { name: 'Plan & board', exact: true }).click();
  await ownerPage.getByRole('button', { name: 'Retire superseded reservation' }).waitFor();
  await runAxe(ownerCtx, ownerPage, axeSource, 'board-with-superseded');
  await ownerPage.getByRole('button', { name: 'Retire superseded reservation' }).click();
  await ownerPage.locator('dialog textarea').fill('Superseded by updated specification baseline with rain contingency.');
  await ownerPage.locator('dialog').getByRole('button', { name: 'Retire reservation' }).click();
  await ownerPage.getByText('Superseded reservation retired.').waitFor();

  // 9. Responsive Matrix: Narrow (360px), 200% Zoom (640px CSS width), Focus Visibility, Reduced Motion
  await checkVisibleFocusAndNoObscure(ownerPage, 'desktop-focus');
  for (const [label, size] of [['narrow-360', { width: 360, height: 800 }], ['zoom-200pct-640', { width: 640, height: 360 }]]) {
    await ownerPage.setViewportSize(size);
    for (const hash of ['#mission/inbox', '#studio', '#specification', '#plan', '#people']) {
      await ownerPage.goto(`${box.origin}/${hash}`);
      await delay(150);
      const overflow = await ownerPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `${label} ${hash}: horizontal overflow of ${overflow}px`);
    }
  }

  // Reduced motion check
  await ownerPage.emulateMedia({ reducedMotion: 'reduce' });
  const dur = await ownerPage.evaluate(() => getComputedStyle(document.querySelector('.btn') || document.body).transitionDuration);
  assert.ok(dur === '0s' || dur === '0.00001s' || parseFloat(dur) <= 0.001, `Expected reduced motion duration, got ${dur}`);

  assert.deepEqual(errors, [], `Page runtime errors: ${errors.join('; ')}`);
});

test('Flow C: Mission Control live event resilience (interruption, restart, stale cursor, retention, drafts, head change, merge.changed, revocation)', {
  skip: !configured && 'Set REDESIGN_PLAYWRIGHT, REDESIGN_CHROMIUM, REDESIGN_AXE_JS',
  timeout: 180_000,
}, async t => {
  const { chromium } = await import(pathToFileURL(REDESIGN_PLAYWRIGHT).href);
  const axeSource = await readFile(REDESIGN_AXE_JS, 'utf8');
  const box = await startContainer(t, 'rf-e2e-resilience');
  await waitReady(box.origin);

  const browser = await chromium.launch({ executablePath: REDESIGN_CHROMIUM, headless: true });
  t.after(() => browser.close());

  const ownerCtx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
  const ownerPage = await ownerCtx.newPage();
  const errors = [];
  ownerPage.on('pageerror', e => errors.push(e.message));

  // Track event-snapshot histories and 410 responses from the real shipped API
  const snapshotHistories = [];
  const eventStatuses = [];
  ownerPage.on('response', res => {
    const u = res.url();
    if (u.includes('/event-snapshot')) {
      const h = res.headers()['rizzforge-event-history'];
      if (h) snapshotHistories.push(h);
    }
    if (u.endsWith('/events')) {
      eventStatuses.push({ status: res.status(), history: res.headers()['rizzforge-event-history'] || null });
    }
  });

  // 1. Setup workspace, load Night garden demo, approve, compile, release Wave 1, enroll agent & human reviewer
  await ownerPage.goto(`${box.origin}/setup`);
  await ownerPage.locator('[name=setupSecret]').fill(box.secret());
  await ownerPage.locator('[name=displayName]').fill('Resilience lead');
  await ownerPage.locator('[name=projectName]').fill('Night garden live');
  await ownerPage.getByRole('button', { name: 'Create workspace' }).click();
  await ownerPage.getByRole('heading', { name: 'Start from scratch' }).waitFor();

  await ownerPage.getByRole('button', { name: 'Load Night garden demo' }).first().click();
  await ownerPage.locator('dialog').getByRole('button', { name: 'Load synthetic demo' }).click();
  await ownerPage.getByText('Night garden synthetic demo loaded.').waitFor();

  await ownerPage.getByRole('link', { name: 'Specification' }).click();
  await ownerPage.getByRole('button', { name: 'Approve specification' }).click();
  await ownerPage.getByRole('button', { name: 'Approve revision' }).click();
  await ownerPage.getByText('Specification approved.').waitFor();

  await ownerPage.getByRole('link', { name: 'Plan & board', exact: true }).click();
  await ownerPage.getByRole('button', { name: 'Preview plan' }).click();
  await ownerPage.getByRole('button', { name: 'Release wave 1' }).click();
  await ownerPage.locator('dialog').getByRole('button', { name: 'Release wave' }).click();
  await ownerPage.getByText('Wave 1 released.').waitFor();

  // Enroll human reviewer (Maya) & agent via owner session API helpers
  const ownerCookies = await ownerCtx.cookies();
  const ownerCookieHdr = `rizzforge_session=${ownerCookies.find(c => c.name === 'rizzforge_session').value}`;
  const ownerSess = await apiReq(box.origin, '/internal/session', { cookie: ownerCookieHdr });
  const projRes = await apiReq(box.origin, '/api/v1/projects', { cookie: ownerCookieHdr });
  const projectId = projRes.data.items[0].id;
  const viewRes = await apiReq(box.origin, `/internal/projects/${projectId}/view`, { cookie: ownerCookieHdr });
  const markerCard = viewRes.data.cards.find(c => c.packageId === 'marker');
  const guideCard = viewRes.data.cards.find(c => c.packageId === 'guide');
  assert.ok(markerCard, 'marker card should exist');
  assert.ok(guideCard, 'guide card should exist');

  // Enroll agent via Ed25519
  const packet = await apiReq(box.origin, '/internal/welcome-packet', { cookie: ownerCookieHdr });
  assert.ok(packet.ok);
  const agentInv = await apiReq(box.origin, '/api/v1/invitations', {
    cookie: ownerCookieHdr, csrf: ownerSess.data.csrf,
    body: { displayName: 'Resilience agent', purpose: 'agent_device', role: 'implementer', expiresAt: new Date(Date.now() + 7200_000).toISOString() },
  });
  assert.ok(agentInv.ok);
  const agentKeys = generateKeyPairSync('ed25519');
  const agentPub = agentKeys.publicKey.export({ format: 'der', type: 'spki' });
  const agentFp = createHash('sha256').update(agentPub).digest('hex');
  const signAgent = msg => sign(null, Buffer.from(msg), agentKeys.privateKey).toString('base64url');
  const agentStart = await apiReq(box.origin, '/enroll/v1/attempts', {
    body: { inviteId: agentInv.data.invitation.id, inviteProof: agentInv.data.redeemMaterial, transportPublicKey: 'local-dev', applicationPublicKey: agentPub.toString('base64url') },
  });
  assert.equal(agentStart.status, 201);
  const agentApprove = await apiReq(box.origin, `/internal/enrollment-attempts/${agentStart.data.attemptId}/approve`, {
    cookie: ownerCookieHdr, csrf: ownerSess.data.csrf, body: { deviceFingerprint: agentFp },
  });
  assert.ok(agentApprove.ok);
  const agentConfirm = await apiReq(box.origin, `/enroll/v1/attempts/${agentStart.data.attemptId}/confirm`, {
    body: { possessionProof: signAgent(agentStart.data.challenge), authorizationReceipt: agentApprove.data.authorizationReceipt },
  });
  assert.ok(agentConfirm.ok);
  const agentActivate = await apiReq(box.origin, '/api/v1/activation', {
    body: {
      activationGrant: agentConfirm.data.activationGrant,
      possessionProof: signAgent(JSON.stringify(['rizzforge-local-activation-v1', packet.data.instanceFingerprint, agentConfirm.data.deviceId, agentConfirm.data.activationGrant])),
    },
  });
  assert.ok(agentActivate.ok);
  const chalRes = await apiReq(box.origin, '/internal/device-challenges', { body: { deviceId: agentConfirm.data.deviceId } });
  const agentCred = await apiReq(box.origin, '/internal/agent-credential', {
    body: { deviceId: agentConfirm.data.deviceId, possessionProof: signAgent(chalRes.data.challenge) },
  });
  assert.ok(agentCred.ok);
  const agentToken = agentCred.data.accessToken;

  // Enroll human reviewer Maya via /connect.html
  const reviewerInv = await apiReq(box.origin, '/api/v1/invitations', {
    cookie: ownerCookieHdr, csrf: ownerSess.data.csrf,
    body: { displayName: 'Maya Reviewer', purpose: 'human_device', role: 'reviewer', expiresAt: new Date(Date.now() + 7200_000).toISOString() },
  });
  assert.ok(reviewerInv.ok);
  const reviewerCtx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
  const reviewerPage = await reviewerCtx.newPage();
  reviewerPage.on('pageerror', e => errors.push(`reviewer: ${e.message}`));
  await reviewerPage.goto(`${box.origin}/connect.html`);
  await reviewerPage.locator('#instance').fill(packet.data.instanceFingerprint);
  await reviewerPage.locator('#invite').fill(reviewerInv.data.invitation.id);
  await reviewerPage.locator('#proof').fill(reviewerInv.data.redeemMaterial);
  await reviewerPage.getByRole('button', { name: 'Start browser enrollment' }).click();
  await reviewerPage.locator('#confirm').waitFor({ state: 'visible' });
  // The form can be laid out before enrollment finishes. Wait for the computed fingerprint.
  const fingerprint = reviewerPage.locator('#fingerprint').filter({ hasText: /^[a-f0-9]{64}$/ });
  await fingerprint.waitFor({ timeout: 8000 });
  const mayaFp = (await fingerprint.textContent()).trim();
  const attemptsRes = await apiReq(box.origin, '/internal/enrollment-attempts', { cookie: ownerCookieHdr });
  assert.equal(attemptsRes.status, 200);
  const mayaAttempt = attemptsRes.data.items.find(a => a.inviteId === reviewerInv.data.invitation.id && a.deviceFingerprint === mayaFp);
  assert.ok(mayaAttempt?.attemptId, 'Expected a pending browser attempt matching the invitation and verified fingerprint');
  const mayaApprove = await apiReq(box.origin, `/internal/enrollment-attempts/${mayaAttempt.attemptId}/approve`, {
    cookie: ownerCookieHdr, csrf: ownerSess.data.csrf, body: { deviceFingerprint: mayaFp },
  });
  assert.ok(mayaApprove.ok);
  await reviewerPage.locator('#receipt').fill(mayaApprove.data.authorizationReceipt);
  await reviewerPage.getByRole('button', { name: 'Activate and pair' }).click();
  await reviewerPage.getByText('Signed in as reviewer.').waitFor();

  // Agent claims marker & creates Decision #1
  const reviewerCookie = (await reviewerCtx.cookies(box.origin)).find(c => c.name === 'rizzforge_session');
  assert.ok(reviewerCookie?.httpOnly, 'Expected reviewer browser session cookie');
  const revCookieHdr = `rizzforge_session=${reviewerCookie.value}`;
  const revSess = await apiReq(box.origin, '/internal/session', { cookie: revCookieHdr });
  const agentMe = await apiReq(box.origin, '/api/v1/me', { bearer: agentToken });
  assert.equal(revSess.status, 200);
  assert.equal(ownerSess.status, 200);
  assert.equal(agentMe.status, 200);
  for (const [actor, type, role, scope] of [
    [ownerSess.data.actor, 'human', 'owner', 'decision:answer'],
    [revSess.data.actor, 'human', 'reviewer', 'card:review'],
  ]) {
    assert.equal(actor.actorType, type);
    assert.equal(actor.role, role);
    assert.equal(actor.projectId, projectId);
    assert.equal(actor.workspaceId, ownerSess.data.actor.workspaceId);
    assert.ok(actor.scopes.includes(scope) && actor.scopes.includes('workspace:read'));
  }
  assert.equal(agentMe.data.actorType, 'agent');
  assert.equal(agentMe.data.workspaceId, ownerSess.data.actor.workspaceId);
  assert.ok(agentMe.data.scopes.includes('card:submit') && agentMe.data.scopes.includes('workspace:read'));
  const agentProjects = await apiReq(box.origin, '/api/v1/projects', { bearer: agentToken });
  assert.equal(agentProjects.status, 200);
  assert.deepEqual(agentProjects.data.items.map(p => p.id), [projectId]);
  assert.equal(new Set([ownerSess.data.actor.actorId, revSess.data.actor.actorId, agentMe.data.actorId]).size, 3);
  assert.equal(revSess.data.actor.scopes.includes('decision:answer'), false);
  const claim1 = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/claim`, {
    bearer: agentToken, body: { expectedRevision: markerCard.revision },
  });
  assert.ok(claim1.ok);
  const dec1 = await apiReq(box.origin, `/api/v1/projects/${projectId}/decisions`, {
    bearer: agentToken,
    body: {
      kind: 'product', title: 'Initial dusk marker brightness cap',
      context: 'Select the maximum luminance for path markers.',
      affected: [{ type: 'card', id: markerCard.id, revision: claim1.data.cardRevision }],
      blockingCardIds: [markerCard.id],
      options: [
        { id: 'low', label: '0.5 nit passive ceramic', consequence: 'Zero night-vision impact.' },
        { id: 'mid', label: '1.2 nit reflective tape', consequence: 'Higher range; glare risk.' },
      ],
      evidenceIds: ['field_note'], ownerRole: 'owner', recommendationId: 'low',
    },
  });
  assert.ok(dec1.ok);

  // Open Mission Control and verify live authenticated snapshot + event stream
  await ownerPage.goto(`${box.origin}/#mission/inbox`);
  await ownerPage.locator('#connection-status').getByText(/Live · seq \d+/).waitFor({ timeout: 8000 });
  assert.ok(snapshotHistories.length >= 1, 'Expected initial Rizzforge-Event-History from /event-snapshot');
  const historyBeforeRestart = snapshotHistories.at(-1);

  const dec1Card = ownerPage.locator(`[data-decision-id="${dec1.data.id}"]`);
  await dec1Card.waitFor();
  await dec1Card.locator('textarea').fill('Keep 0.5 nit cap along pollinator beds.');

  // 2. SCENARIO A: Network Interruption + Draft Response During Reconnect + Another Session's Change Visible Without Reload
  await ownerCtx.setOffline(true);
  await ownerPage.locator('#connection-status').getByText('Offline').waitFor({ timeout: 5000 });
  await ownerPage.locator('#global-banners').getByText('Browser offline — live updates stopped').waitFor();
  assert.match(await ownerPage.locator('#error').textContent(), /offline|interrupted/i);

  // Also test stream-level interruption while online (simulating proxy/network cut to /events)
  let blockEvents = true;
  await ownerPage.route('**/api/v1/projects/*/events', route => {
    if (blockEvents) return route.abort('failed');
    return route.continue();
  });
  await ownerCtx.setOffline(false);
  await ownerPage.locator('#connection-status').getByText('Updates interrupted').waitFor({ timeout: 8000 });
  await ownerPage.locator('#global-banners').getByText('Live updates interrupted').waitFor();
  assert.match(await ownerPage.locator('#error').textContent(), /Live updates interrupted/);
  await runAxe(ownerCtx, ownerPage, axeSource, 'mission-updates-interrupted');

  // While owner stream is interrupted, Maya's independently enrolled browser session creates Decision #2.
  const dec2 = await apiReq(box.origin, `/api/v1/projects/${projectId}/decisions`, {
    cookie: revCookieHdr, csrf: revSess.data.csrf,
    body: {
      kind: 'clarification', title: 'Should footpath posts include tactile markers?',
      context: 'Created by another session during network interruption.',
      affected: [{ type: 'artifact', id: 'quiet_path', revision: 1 }],
      blockingCardIds: [],
      options: [{ id: 'yes', label: 'Add tactile bands', consequence: 'Aids low-vision navigation.' }],
      evidenceIds: ['field_note'], ownerRole: 'owner',
    },
  });
  assert.ok(dec2.ok);
  // Draft still preserved during interruption
  assert.equal(await dec1Card.locator('textarea').inputValue(), 'Keep 0.5 nit cap along pollinator beds.');

  // Restore network -> bounded-backoff reconnect recovers automatically & Decision #2 appears WITHOUT manual reload!
  blockEvents = false;
  await ownerPage.unroute('**/api/v1/projects/*/events');
  await ownerPage.locator('#connection-status').getByText(/Live · seq \d+/).waitFor({ timeout: 12_000 });
  await ownerPage.getByRole('heading', { name: 'Should footpath posts include tactile markers?' }).waitFor({ timeout: 10_000 });
  assert.equal(await dec1Card.locator('textarea').inputValue(), 'Keep 0.5 nit cap along pollinator beds.');

  // 3. SCENARIO B: Real API Restart (docker restart) -> Changed Rizzforge-Event-History -> Real 410 resync_required -> Full Snapshot Resync
  const statusesBeforeRestart = eventStatuses.length;
  const restart410 = ownerPage.waitForResponse(res => res.url().endsWith('/events') && res.status() === 410, { timeout: 20000 });
  box.restart();
  await ownerPage.locator('#connection-status').getByText('Updates interrupted').waitFor({ timeout: 10_000 });
  await waitReady(box.origin);

  // Immediately after restart, another session bumps Decision #1 (snooze rev 1 -> 2) AND creates Decision #3
  const ownerSessAfter = await apiReq(box.origin, '/internal/session', { cookie: ownerCookieHdr });
  assert.equal(ownerSessAfter.status, 200);
  assert.deepEqual(ownerSessAfter.data.actor, ownerSess.data.actor);
  const snoozePath = `/internal/projects/${projectId}/decision-inbox/${dec1.data.id}/snooze`;
  const snoozeBody = { expectedRevision: dec1.data.revision, until: new Date(Date.now() + 7200_000).toISOString() };
  const reviewerSnooze = await apiReq(box.origin, snoozePath, {
    cookie: revCookieHdr, csrf: revSess.data.csrf, body: snoozeBody,
  });
  assert.equal(reviewerSnooze.status, 403, 'A reviewer must not inherit the owner decision:answer scope');
  const bumpAfterRestart = await apiReq(box.origin, snoozePath, {
    cookie: ownerCookieHdr, csrf: ownerSessAfter.data.csrf,
    body: snoozeBody,
  });
  assert.ok(bumpAfterRestart.ok);
  const dec3 = await apiReq(box.origin, `/api/v1/projects/${projectId}/decisions`, {
    bearer: agentToken,
    body: {
      kind: 'clarification', title: 'Verify post-restart lantern placement',
      context: 'Created after real API restart to prove 410 resync_required recovers state without reload.',
      affected: [{ type: 'artifact', id: 'quiet_path', revision: 1 }],
      blockingCardIds: [],
      options: [{ id: 'north', label: 'Place at north bend', consequence: 'Guides exit turn.' }],
      evidenceIds: ['field_note'], ownerRole: 'owner',
    },
  });
  assert.ok(dec3.ok);

  // Browser automatically receives 410 resync_required from restarted API, replaces stale snapshot, and displays Decision #3 WITHOUT reload!
  await ownerPage.getByRole('heading', { name: 'Verify post-restart lantern placement' }).waitFor({ timeout: 15_000 });
  await ownerPage.locator('#connection-status').getByText(/Live · seq \d+/).waitFor({ timeout: 10_000 });
  const saw410Restart = eventStatuses.slice(statusesBeforeRestart).some(s => s.status === 410);
  assert.ok(saw410Restart, `Expected real 410 resync_required after API restart; saw: ${JSON.stringify(eventStatuses.slice(statusesBeforeRestart))}`);
  assert.equal((await (await restart410).json()).code, 'resync_required');
  const historyAfterRestart = snapshotHistories.at(-1);
  assert.notEqual(historyAfterRestart, historyBeforeRestart, 'Expected fresh Rizzforge-Event-History incarnation after API restart');

  // Decision #1's unsent draft survived restart + 410 resync, AND fresh review is enforced because rev changed 1 -> 2!
  assert.equal(await dec1Card.locator('textarea').inputValue(), 'Keep 0.5 nit cap along pollinator beds.');
  await dec1Card.getByText('Fresh review required before submitting').waitFor();
  assert.equal(await dec1Card.getByRole('button', { name: 'Record decision' }).isDisabled(), true);

  // Confirm via keyboard and submit Decision #1 so marker card is unblocked
  const freshBox = dec1Card.getByLabel(/I reviewed the updated decision revision/);
  await freshBox.focus();
  await ownerPage.keyboard.press('Space');
  assert.equal(await dec1Card.getByRole('button', { name: 'Record decision' }).isDisabled(), false);
  await dec1Card.getByRole('button', { name: 'Record decision' }).click();
  await ownerPage.getByRole('dialog').getByRole('button', { name: 'Confirm answer' }).click();
  await ownerPage.getByText('Decision recorded.').waitFor();

  // 4. SCENARIO C: Real Stale Cursor (Last-Event-ID past seq -> real 410 resync_required from shipped Docker API)
  const statusesBeforeStale = eventStatuses.length;
  let injectedStaleOnce = false;
  await ownerPage.route('**/api/v1/projects/*/events', async route => {
    if (!injectedStaleOnce) {
      injectedStaleOnce = true;
      const hdrs = { ...route.request().headers(), 'last-event-id': '999999' };
      return route.continue({ headers: hdrs });
    }
    return route.continue();
  });
  // Trigger a clean reconnect so the next /events request carries Last-Event-ID: 999999 to the real Docker server
  await ownerCtx.setOffline(true);
  await ownerPage.locator('#connection-status').getByText('Offline').waitFor({ timeout: 5000 });
  const dec4 = await apiReq(box.origin, `/api/v1/projects/${projectId}/decisions`, {
    bearer: agentToken,
    body: {
      kind: 'clarification', title: 'Stale cursor recovery verification',
      context: 'Must appear after real 410 resync_required on stale Last-Event-ID.',
      affected: [{ type: 'artifact', id: 'quiet_path', revision: 1 }],
      blockingCardIds: [],
      options: [{ id: 'ok', label: 'Confirm recovery', consequence: 'Validates snapshot replacement.' }],
      evidenceIds: ['field_note'], ownerRole: 'owner',
    },
  });
  assert.ok(dec4.ok);
  const stale410 = ownerPage.waitForResponse(res => res.url().endsWith('/events') && res.status() === 410, { timeout: 15000 });
  await ownerCtx.setOffline(false);
  await ownerPage.getByRole('heading', { name: 'Stale cursor recovery verification' }).waitFor({ timeout: 15_000 });
  await ownerPage.locator('#connection-status').getByText(/Live · seq \d+/).waitFor({ timeout: 10_000 });
  await ownerPage.unroute('**/api/v1/projects/*/events');
  const saw410Stale = eventStatuses.slice(statusesBeforeStale).some(s => s.status === 410);
  assert.ok(saw410Stale, `Expected real 410 resync_required on stale Last-Event-ID; saw: ${JSON.stringify(eventStatuses.slice(statusesBeforeStale))}`);
  assert.ok(injectedStaleOnce);
  assert.equal((await (await stale410).json()).code, 'resync_required');

  // Retention is a different failure: let the actual browser cursor age out within the same history.
  const liveChip = ownerPage.locator('#connection-status');
  const retainedCursor = (await liveChip.textContent()).match(/Live · seq (\d+)/)?.[1];
  assert.ok(retainedCursor);
  const dec4Card = ownerPage.locator(`[data-decision-id="${dec4.data.id}"]`);
  const retentionDraft = 'Confirm recovery only after reading the latest decision revision.';
  await dec4Card.locator('textarea').fill(retentionDraft);
  await ownerCtx.setOffline(true);
  await liveChip.getByText('Offline').waitFor({ timeout: 5000 });
  for (let i = 0; i < 1001; i++) {
    const comment = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/comments`, {
      cookie: revCookieHdr, csrf: revSess.data.csrf, body: { body: `Retention fixture comment ${i}` },
    });
    assert.ok(comment.ok, `Retention event ${i}: HTTP ${comment.status}`);
  }
  const retention410 = ownerPage.waitForResponse(res => res.url().endsWith('/events') && res.status() === 410, { timeout: 15000 });
  await ownerCtx.setOffline(false);
  const expired = await retention410;
  assert.equal(await expired.request().headerValue('Last-Event-ID'), retainedCursor);
  assert.equal(await expired.request().headerValue('Rizzforge-Event-History'), historyAfterRestart);
  assert.equal((await expired.json()).code, 'resync_required');
  await liveChip.getByText(/Live · seq \d+/).waitFor({ timeout: 10000 });
  assert.equal(snapshotHistories.at(-1), historyAfterRestart);
  assert.equal(await dec4Card.locator('textarea').inputValue(), retentionDraft);

  // 5. SCENARIO D: Review Whose Submitted Head Changes Automatically Without Manual Reload
  const head1 = '1'.repeat(40);
  const markNow = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}`, { bearer: agentToken });
  assert.equal(markNow.status, 200);
  const sub1 = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/submit`, {
    bearer: agentToken,
    body: {
      attemptId: claim1.data.id, fence: claim1.data.fence, expectedRevision: markNow.data.revision,
      evidence: {
        headSha: head1, requirements: ['quiet_path'], artifactIds: ['field_note'],
        tests: [{ command: 'npm run test:dusk', outcome: 'passed', artifactId: 'field_note' }],
        risks: [],
      },
    },
  });
  assert.ok(sub1.ok, `sub1 failed: ${sub1.status} ${sub1.data?.code ?? ''}`);
  const revAssign = await apiReq(box.origin, `/internal/projects/${projectId}/cards/${markerCard.id}/assign-review`, {
    cookie: ownerCookieHdr, csrf: ownerSessAfter.data.csrf,
    body: { reviewerId: revSess.data.actor.actorId },
  });
  assert.ok(revAssign.ok);

  await reviewerPage.goto(`${box.origin}/#mission/reviews`);
  await reviewerPage.locator('#connection-status').getByText(/Live · seq \d+/).waitFor({ timeout: 8000 });
  const revCard = reviewerPage.locator(`[data-review-card-id="${markerCard.id}"]`);
  await revCard.getByText(head1).waitFor();
  await revCard.getByLabel('Verdict').selectOption('accept');
  await revCard.getByLabel('Review findings').fill('Draft findings written on head1 before update.');

  // Maya records rework through the API; the distinct agent submits head2 while her Reviews page remains open.
  const tuple1 = await apiReq(box.origin, `/internal/projects/${projectId}/cards/${markerCard.id}/review`, { cookie: revCookieHdr });
  const reworkRes = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/reviews`, {
    cookie: revCookieHdr, csrf: revSess.data.csrf,
    body: { headSha: tuple1.data.headSha, evidenceDigest: tuple1.data.evidenceDigest, expectedRevision: tuple1.data.expectedRevision, verdict: 'rework', findings: ['Update head'] },
  });
  assert.ok(reworkRes.ok);
  const claim2 = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/claim`, {
    bearer: agentToken, body: { expectedRevision: tuple1.data.expectedRevision + 1 },
  });
  assert.ok(claim2.ok);
  const head2 = '2'.repeat(40);
  const sub2 = await apiReq(box.origin, `/api/v1/projects/${projectId}/cards/${markerCard.id}/submit`, {
    bearer: agentToken,
    body: {
      attemptId: claim2.data.id, fence: claim2.data.fence, expectedRevision: claim2.data.cardRevision,
      evidence: {
        headSha: head2, requirements: ['quiet_path'], artifactIds: ['field_note'],
        tests: [{ command: 'npm run test:dusk', outcome: 'passed', artifactId: 'field_note' }],
        risks: [],
      },
    },
  });
  assert.ok(sub2.ok);

  // Without manual reload: head2 appears, draft findings survive, fresh review is enforced!
  await revCard.getByText(head2).waitFor({ timeout: 10_000 });
  assert.equal(await revCard.getByLabel('Review findings').inputValue(), 'Draft findings written on head1 before update.');
  await revCard.getByText('Submission, evidence, or authorization changed — fresh review required').waitFor();
  assert.equal(await revCard.getByRole('button', { name: 'Record local review' }).isDisabled(), true);
  await revCard.getByLabel(/I reviewed the updated submission head/).check();
  await revCard.getByRole('button', { name: 'Record local review' }).click();
  await reviewerPage.getByText('Local human review recorded.').waitFor();
  // Verify 3-stage verification ladder stays distinct after local acceptance
  const ladderText = await revCard.locator('.verification-ladder').textContent();
  assert.match(ladderText, /1 · Local evidence.*Accepted locally/);
  assert.match(ladderText, /2 · GitHub merge auth/);
  assert.match(ladderText, /3 · Provider merge.*Not observed/);

  // 6. SCENARIO E: Authoritative Merge Intent Lookup (real 404 + requestId) & merge.changed Provider Event -> GET /merge-intents/{id}
  const mergesTab = ownerPage.getByRole('link', { name: /Merge & provider status/ });
  await mergesTab.focus();
  await ownerPage.keyboard.press('Enter');
  await ownerPage.getByRole('heading', { name: /Authoritative merge intents/ }).waitFor();

  // Real 404 not_found + requestId against shipped Docker API
  await ownerPage.getByLabel('Merge intent ID').fill('missing_intent_check');
  await ownerPage.getByRole('button', { name: 'Check authoritative status' }).click();
  await ownerPage.getByText('Not found (404)').waitFor();
  await ownerPage.getByText(/code: not_found · request:/).waitFor();

  // Synthetic provider state: both the SSE frame and the lookup response are intercepted.
  // This verifies that the UI issues a GET and renders its result, not that a provider or broker ran.
  let fetchedAuthoritativeIntent = false;
  const intentId = 'intent_reconcile_01';
  await ownerPage.route(`**/api/v1/projects/${projectId}/merge-intents/${intentId}`, route => {
    fetchedAuthoritativeIntent = route.request().method() === 'GET';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: intentId,
        revision: 3,
        state: 'reconciling',
        target: {
          repositoryId: '42001',
          pullNumber: 19,
          targetRef: 'refs/heads/main',
          headSha: head2,
          verifiedBaseSha: '3'.repeat(40),
          evidenceDigest: '4'.repeat(64),
          policyVersion: 1,
          method: 'squash',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
      }),
    });
  });
  let sentMergeEvent = false;
  await ownerPage.route(`**/api/v1/projects/${projectId}/events`, route => {
    if (!sentMergeEvent) {
      sentMergeEvent = true;
      const sequence = String(BigInt(route.request().headers()['last-event-id']) + 1n);
      const evtPayload = {
        schemaVersion: 1, eventId: randomUUID(), workspaceId: ownerSess.data.actor.workspaceId, projectId,
        sequence, type: 'merge.changed', occurredAt: new Date().toISOString(),
        actorId: null, subjectId: intentId, subjectRevision: 3, correlationId: intentId,
      };
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
          'Rizzforge-Event-History': historyAfterRestart,
        },
        body: `id: ${sequence}\nevent: merge.changed\ndata: ${JSON.stringify(evtPayload)}\n\n`,
      });
    }
    return route.continue();
  });
  // Trigger reconnect to receive the merge.changed frame
  await ownerCtx.setOffline(true);
  await ownerPage.locator('#connection-status').getByText('Offline').waitFor({ timeout: 5000 });
  await ownerCtx.setOffline(false);

  await ownerPage.locator(`[data-merge-intent-id="${intentId}"]`).waitFor({ timeout: 10_000 });
  assert.equal(fetchedAuthoritativeIntent, true, 'merge.changed must trigger authoritative GET /merge-intents/{id}');
  await ownerPage.getByText('Reconciling — PR reservation held (non-terminal)').waitFor();
  await runAxe(ownerCtx, ownerPage, axeSource, 'mission-merges-authoritative');
  await checkVisibleFocusAndNoObscure(ownerPage, 'mission-merges-focus');

  // Narrow & 200% zoom reflow check on #mission/merges with authoritative merge intent card
  for (const [label, size] of [['narrow-360', { width: 360, height: 800 }], ['zoom-200pct-640', { width: 640, height: 360 }]]) {
    await ownerPage.setViewportSize(size);
    await delay(120);
    const overflow = await ownerPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 1, `${label} #mission/merges: horizontal overflow of ${overflow}px`);
  }

  await ownerPage.unroute(`**/api/v1/projects/${projectId}/events`);
  await ownerPage.unroute(`**/api/v1/projects/${projectId}/merge-intents/${intentId}`);

  // Revoke the distinct reviewer's actual browser device while her assigned review is still open.
  const guidePath = `/api/v1/projects/${projectId}/cards/${guideCard.id}`;
  const guideClaim = await apiReq(box.origin, `${guidePath}/claim`, {
    bearer: agentToken, body: { expectedRevision: guideCard.revision },
  });
  assert.ok(guideClaim.ok, `guide claim: HTTP ${guideClaim.status}`);
  const head3 = '3'.repeat(40);
  const guideSubmit = await apiReq(box.origin, `${guidePath}/submit`, {
    bearer: agentToken, body: {
      attemptId: guideClaim.data.id, fence: guideClaim.data.fence, expectedRevision: guideClaim.data.cardRevision,
      evidence: {
        headSha: head3, requirements: ['quiet_path'], artifactIds: ['field_note'],
        tests: [{ command: 'npm run test:dusk', outcome: 'passed', artifactId: 'field_note' }], risks: [],
      },
    },
  });
  assert.ok(guideSubmit.ok, `guide submit: HTTP ${guideSubmit.status} ${guideSubmit.data?.code ?? ''}`);
  const guideAssign = await apiReq(box.origin, `/internal/projects/${projectId}/cards/${guideCard.id}/assign-review`, {
    cookie: ownerCookieHdr, csrf: ownerSessAfter.data.csrf, body: { reviewerId: revSess.data.actor.actorId },
  });
  assert.ok(guideAssign.ok, `guide reviewer assignment: HTTP ${guideAssign.status}`);
  const guideReview = reviewerPage.locator(`[data-review-card-id="${guideCard.id}"]`);
  await guideReview.getByText(head3).waitFor({ timeout: 10000 });
  const reviewDraft = 'Unsent findings from before the reviewer device was revoked.';
  const guideRecord = guideReview.getByRole('button', { name: 'Record local review' });
  await guideReview.getByLabel('Verdict').selectOption('accept');
  await guideReview.getByLabel('Review findings').fill(reviewDraft);
  assert.equal(await guideRecord.isEnabled(), true);
  const reviewerDenied = reviewerPage.waitForResponse(res => res.url().endsWith('/events') && res.status() === 401, { timeout: 10000 });
  const revoke = await apiReq(box.origin, `/internal/devices/${revSess.data.actor.deviceId}/revoke`, {
    cookie: ownerCookieHdr, csrf: ownerSessAfter.data.csrf, body: {},
  });
  assert.equal(revoke.status, 200);
  assert.equal((await (await reviewerDenied).json()).code, 'invalid_or_revoked_credential');
  assert.equal((await apiReq(box.origin, '/internal/session', { cookie: revCookieHdr })).status, 401);
  assert.equal((await apiReq(box.origin, '/internal/session', { cookie: ownerCookieHdr })).status, 200);
  await reviewerPage.getByRole('heading', {name:'Session required'}).waitFor();
  // A transport interruption preserves drafts (asserted above). A verified
  // loss of authority erases private content and all previous write controls.
  assert.equal(await guideReview.count(), 0);
  assert.equal(await reviewerPage.locator('textarea, [data-review-card-id], dialog').count(), 0);
  assert.equal(await reviewerPage.getByText(reviewDraft,{exact:true}).count(), 0);
  assert.equal(await guideRecord.count(), 0);
  assert.deepEqual(errors, [], `Flow C runtime errors: ${errors.join('; ')}`);
});
