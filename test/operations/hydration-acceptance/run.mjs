// Reproducible disposable API + browser acceptance runner for deterministic
// project hydration. Requires Docker plus an image built from the current tree.
// UI checks additionally require Playwright core + Chromium executables.
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {fixtureClients} from '../../e2e/device-helper.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const image = process.env.HYDRATION_ACCEPTANCE_IMAGE || process.argv[2] || '';
if (!image) {
  console.error('HYDRATION_ACCEPTANCE_IMAGE (or first argument) is required: e.g. rizzforge:hydration-acceptance');
  process.exit(2);
}
const docker = (...args) => execFileSync('docker', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
const name = `rf-hydration-acceptance-${randomUUID()}`;
const probe = createServer();
await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
const {port} = probe.address();
await new Promise(resolve => probe.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const tempDir = mkdtempSync(join(tmpdir(), 'rf-hydration-acceptance-'));
const sessionPath = join(tempDir, 'session.json');
const apiOutput = join(tempDir, 'api-results.json');
const uiOutput = join(tempDir, 'ui-results.json');
let started = false;
let failed = false;
try {
  docker('run', '-d', '--name', name, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '-e', `RIZZFORGE_ORIGIN=${origin}`, '-p', `127.0.0.1:${port}:7410`, image);
  started = true;
  for (let i = 0; i < 160; i += 1) {
    if ((await fetch(`${origin}/readyz`).catch(() => null))?.ok) break;
    await delay(250);
  }
  const clients = fixtureClients(origin);
  const setup = await clients.anonymous.send('setup', '/internal/setup', {
    setupSecret: docker('exec', name, 'cat', '/data/setup-token'),
    displayName: 'Hydration acceptance owner', projectName: 'Hydration acceptance project',
  });
  if (setup.status !== 201 || !setup.body?.actor?.projectId || !setup.body?.csrf) throw new Error(`setup failed: HTTP ${setup.status}`);
  const cookieHeader = setup.headers.getSetCookie()[0].split(';')[0];
  const session = {
    cookie: cookieHeader, token: cookieHeader.replace(/^rizzforge_session=/, ''), csrf: setup.body.csrf,
    actor: {projectId: setup.body.actor.projectId, workspaceId: setup.body.actor.workspaceId || setup.body.workspaceId, actorId: setup.body.actor.actorId || setup.body.actor.id},
  };
  if (!session.actor.workspaceId) throw new Error('setup response did not include workspace id');
  writeFileSync(sessionPath, JSON.stringify(session), {mode: 0o600});
  const seedText = readFileSync(join(here, 'seed.mjs'), 'utf8');
  execFileSync('docker', ['exec', '-i', '-w', '/app', '-e', `SEED_WORKSPACE_ID=${session.actor.workspaceId}`, '-e', `SEED_PROJECT_ID=${session.actor.projectId}`, name, 'node', '--input-type=module'], {input: seedText, stdio: ['pipe', 'inherit', 'inherit']});
  const commonEnv = {
    ...process.env, HYDRATION_ACCEPTANCE_ORIGIN: origin, HYDRATION_ACCEPTANCE_CONTAINER: name,
    HYDRATION_ACCEPTANCE_SESSION: sessionPath, HYDRATION_ACCEPTANCE_API_OUTPUT: apiOutput, HYDRATION_ACCEPTANCE_UI_OUTPUT: uiOutput,
  };
  let apiStatus = 0;
  try {
    execFileSync(process.execPath, [join(here, 'api.mjs')], {env: commonEnv, stdio: 'inherit'});
  } catch (error) { apiStatus = error.status || 1; failed = true; }
  const apiResult = (() => { try { return JSON.parse(readFileSync(apiOutput, 'utf8')); } catch { return null; } })();
  few: {
    if (!apiResult?.ok || apiStatus !== 0) { console.error('API acceptance failed'); failed = true; }
  }
  let uiResult = null;
  const apiOnly = process.env.HYDRATION_ACCEPTANCE_API_ONLY === '1';
  const playwrightPath = process.env.HYDRATION_ACCEPTANCE_PLAYWRIGHT || process.env.PLAYWRIGHT_CORE || '';
  const chromiumPath = process.env.HYDRATION_ACCEPTANCE_CHROMIUM || process.env.CHROMIUM_BIN || '';
  if (!apiOnly && playwrightPath && chromiumPath) {
    let uiStatus = 0;
    try {
      execFileSync(process.execPath, [join(here, 'browser.mjs')], {env: {...commonEnv, HYDRATION_ACCEPTANCE_PLAYWRIGHT: playwrightPath, HYDRATION_ACCEPTANCE_CHROMIUM: chromiumPath}, stdio: 'inherit'});
    } catch (error) { uiStatus = error.status || 1; failed = true; }
    try { uiResult = JSON.parse(readFileSync(uiOutput, 'utf8')); } catch { uiResult = null; }
    if (!uiResult?.ok || uiStatus !== 0) { console.error('Browser acceptance failed'); failed = true; }
  } else if (!apiOnly) {
    console.error('Browser acceptance skipped: set HYDRATION_ACCEPTANCE_PLAYWRIGHT and HYDRATION_ACCEPTANCE_CHROMIUM');
    failed = true;
  }
  const summary = {
    ok: !failed, image, origin, apiSteps: apiResult?.steps?.length || 0, apiOk: apiResult?.ok === true,
    uiSteps: uiResult?.steps?.length || 0, uiOk: uiResult?.ok === true, apiResult, uiResult,
  };
  const outPath = process.env.HYDRATION_ACCEPTANCE_OUTPUT || join(tempDir, 'hydration-acceptance-results.json');
  writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ok: summary.ok, apiSteps: summary.apiSteps, apiOk: summary.apiOk, uiSteps: summary.uiSteps, uiOk: summary.uiOk, output: outPath}));
  process.exitCode = failed ? 1 : 0;
} finally {
  if (started) {
    try { docker('logs', name); } catch { /* container may already be gone */ }
    try { docker('rm', '-fv', name); } catch { /* best effort cleanup */ }
  }
  try { rmSync(tempDir, {recursive: true, force: true}); } catch { /* best effort cleanup */ }
}
