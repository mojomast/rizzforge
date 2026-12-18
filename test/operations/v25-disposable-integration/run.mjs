// Isolated disposable end-to-end integration verification for v2.5 decision
// inspection/history/compact endpoints. Starts a fresh container + embedded
// PostgreSQL, never touches the frozen evaluation deployment/volumes.
import {execFileSync, spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, statSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {fixtureClients, enrollDevice} from '../../e2e/device-helper.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const image = process.env.V25_INTEGRATION_IMAGE || process.argv[2] || '';
if (!image) { console.error('V25_INTEGRATION_IMAGE (or arg) required'); process.exit(2); }
const outputPath = process.env.V25_INTEGRATION_OUTPUT || '/home/mojo/rizz-operations/v2.5-disposable-integration.json';
const docker = (...args) => execFileSync('docker', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
const name = `rf-v25-integration-${randomUUID()}`;
const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r)); const {port} = probe.address(); await new Promise(r => probe.close(r));
const origin = `http://127.0.0.1:${port}`;
const tempDir = mkdtempSync(join(tmpdir(), 'rf-v25-integration-'));
let started = false; let failed = false; const checks = []; const secrets = new Set();
const addSecret = v => { if (typeof v === 'string' && v) secrets.add(v); return v; };
const check = (name, condition, detail = null) => { const ok = Boolean(condition); checks.push({name, ok, ...(detail ? {detail} : {})}); if (!ok) failed = true; console.error(`${ok ? 'ok' : 'FAIL'} ${name}${detail ? ` — ${JSON.stringify(detail).slice(0, 300)}` : ''}`); };
const safeJson = value => JSON.parse(JSON.stringify(value));
try {
  docker('run', '-d', '--name', name, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '-e', `RIZZFORGE_ORIGIN=${origin}`, '-e', 'RIZZFORGE_OPERATIONS_SYNC=0', '-p', `127.0.0.1:${port}:7410`, image);
  started = true;
  for (let i = 0; i < 200; i += 1) { if ((await fetch(`${origin}/readyz`).catch(() => null))?.ok) break; await delay(200); }
  const clients = fixtureClients(origin);
  let boundToken = null, unboundToken = null;
  const originalAgent = clients.agent.bind(clients);
  clients.agent = token => { if (!boundToken) boundToken = addSecret(token); else if (!unboundToken) unboundToken = addSecret(token); return originalAgent(token); };
  const setup = await clients.anonymous.send('setup', '/internal/setup', {setupSecret: docker('exec', name, 'cat', '/data/setup-token'), displayName: 'V25 integration owner', projectName: 'V25 Integration Project'});
  check('disposable setup', setup.status === 201 && setup.body?.actor?.projectId, {status: setup.status});
  const cookieHeader = setup.headers.getSetCookie()[0].split(';')[0];
  const owner = clients.human(setup);
  const projectId = setup.body.actor.projectId, workspaceId = setup.body.actor.workspaceId || setup.body.workspaceId;
  check('setup project/workspace identity', Boolean(projectId && workspaceId));
  const seedText = readFileSync(join(here, 'seed.mjs'), 'utf8');
  const seeded = execFileSync('docker', ['exec', '-i', '-w', '/app', '-e', `SEED_WORKSPACE_ID=${workspaceId}`, '-e', `SEED_PROJECT_ID=${projectId}`, name, 'node', '--input-type=module'], {input: seedText, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit']});
  check('isolated synthetic project seeded (production extraction+persistence)', /"seeded":true/.test(seeded) && /"extractedModelEvents":/.test(seeded), seeded.trim().slice(0, 200));
  const protocol = await (await fetch(`${origin}/enroll/v1/protocol`)).json();
  const bound = await enrollDevice(clients, owner, protocol.instanceFingerprint, {role: 'implementer', purpose: 'agent_device', displayName: 'Relay coordinator agent'});
  const boundReply = await owner.send('bind coordinator', `/internal/projects/${projectId}/operations/agent-bindings`, {deviceId: bound.me.deviceId, logicalRoleKey: 'linux-coordinator'});
  check('owner binds coordinator logical role', [200, 201].includes(boundReply.status), {status: boundReply.status, code: boundReply.body?.code});
  const unbound = await enrollDevice(clients, owner, protocol.instanceFingerprint, {role: 'implementer', purpose: 'agent_device', displayName: 'Unbound integration agent'});
  const ops = `/internal/projects/${projectId}/operations`;
  const get = async (client, path, step) => { const reply = await client.send(step || path, path, undefined); return reply; };
  // Owner + authorization / RLS / validation boundaries.
  const ownerExplain = await get(owner, `${ops}/explain?target=880001`);
  check('owner explain exact canonical id', ownerExplain.status === 200 && ownerExplain.body?.found === true && ownerExplain.body.summary?.id !== undefined, {status: ownerExplain.status, error: ownerExplain.body?.error});
  const ex = ownerExplain.body;
  if (ex?.found) {
    check('explain identity/evidence/eligibility/answers', ex.normalizedIdentities?.artifact?.sha256 === 'a'.repeat(64) && ex.normalizedIdentities?.productKey === 'gateway-core' && ex.originalEvidence.some(e => e.commentId === '880001') && ex.eligibilityDetermination?.queue && ex.answers?.whatEvidenceWouldCloseIt && ex.answers?.whyStillOpen && ex.answers?.whyRecommended, {artifact: ex.normalizedIdentities?.artifact, queue: ex.eligibilityDetermination?.queue});
    check('explain read-only authority boundary', ex.readOnly === true && ex.advisoryOnly === true && /no_write/.test(ex.authority || ''));
  }
  const ambiguous = await get(owner, `${ops}/explain?target=${encodeURIComponent('relay-mesh-2.4.1.tar.gz')}`);
  check('ambiguous filename returns candidates, never silent selection', ambiguous.status === 200 && ambiguous.body?.found === false && ambiguous.body?.error === 'ambiguous_target' && ambiguous.body?.requiresDisambiguation === true && ambiguous.body?.candidates?.length >= 2, {status: ambiguous.status, error: ambiguous.body?.error, candidates: ambiguous.body?.candidates?.length});
  const missingTarget = await get(owner, `${ops}/explain`);
  check('missing target rejected', missingTarget.status === 422, {status: missingTarget.status, code: missingTarget.body?.code});
  const notFound = await get(owner, `${ops}/explain?target=does-not-exist-v25`);
  check('unknown target returns explicit not found', notFound.status === 200 && notFound.body?.found === false && notFound.body?.error === 'target_not_found' && Array.isArray(notFound.body?.availableTargets), {status: notFound.status, error: notFound.body?.error});
  const methodPost = await owner.send('POST explain', `${ops}/explain`, {target: '880001'});
  check('explain is GET-only', methodPost.status === 405, {status: methodPost.status});
  const crossProject = await get(owner, `/internal/projects/00000000-0000-4000-8000-000000000000/operations/explain?target=880001`);
  check('cross-project owner access blocked', [403, 404].includes(crossProject.status), {status: crossProject.status});
  const unboundReply = await get(unbound.client, `${ops}/explain?target=880001`);
  check('unbound agent blocked from operations', unboundReply.status === 403, {status: unboundReply.status, code: unboundReply.body?.code});
  const boundReplyOps = await get(bound.client, `${ops}/explain?target=880001`);
  check('bound coordinator agent can inspect explain', boundReplyOps.status === 200 && boundReplyOps.body?.found === true, {status: boundReplyOps.status, error: boundReplyOps.body?.error});
  const roleForbidden = await get(bound.client, `${ops}/explain?role=verifier&target=880001`);
  check('bound coordinator cannot request another role', roleForbidden.status === 403 && roleForbidden.body?.code === 'role_forbidden', {status: roleForbidden.status, code: roleForbidden.body?.code});
  const agentCross = await get(bound.client, `/internal/projects/00000000-0000-4000-8000-000000000000/operations/explain?target=880001`);
  check('cross-project agent access blocked', [403, 404].includes(agentCross.status), {status: agentCross.status});
  // History occurrence/observation/future leakage/deleted/superseded/corrected.
  const histBase = `${ops}/history/compare?at=2026-12-18T10%3A15%3A00Z&observedBefore=2026-12-18T11%3A00%3A00Z&sourceRevision=rev1&compareAt=2026-12-18T12%3A30%3A00Z&compareObservedBefore=2026-12-18T12%3A30%3A00Z`;
  const hist = await get(owner, `${histBase}&limit=100`);
  check('history compare endpoint complete within limit', hist.status === 200 && hist.body?.completeness?.complete === true && hist.body?.comparison?.reconstructionComplete === true, {status: hist.status, error: hist.body?.error});
  check('history separates occurrence/observation + future leakage', hist.body?.earlier?.excludedForLeakage?.futureObservation >= 1, hist.body?.earlier?.excludedForLeakage);
  check('history canonical applicability retains Windows failure after Linux pass', hist.body?.later?.state?.blockers?.some(b => b.artifactName === 'scope-history.tar.gz' && b.failedScopes?.includes('archive-integrity')) && hist.body?.comparison?.transitionCounts?.resolvedBlockers === 0, {blockers: hist.body?.later?.state?.blockers?.map(b => [b.artifactName, b.failedScopes]), transitions: hist.body?.comparison?.transitionCounts});
  check('history preserves distinct passed/failed applicability dimensions', hist.body?.later?.state?.verifications?.some(v => v.status === 'failed' && v.applicability?.platform?.includes('windows')) && hist.body?.later?.state?.verifications?.some(v => v.status === 'passed' && v.applicability?.platform?.includes('linux')), hist.body?.later?.state?.verifications?.map(v => [v.scope, v.status, v.applicability]));
  const histLifecycle = await get(owner, `${ops}/history/compare?at=2026-12-18T10%3A15%3A00Z&observedBefore=2026-12-18T11%3A00%3A00Z&compareAt=2026-12-18T10%3A15%3A00Z&compareObservedBefore=2026-12-18T11%3A00%3A00Z&sourceRevision=rev1&limit=100`);
  check('deleted/superseded/corrected evidence retained provenance-only', histLifecycle.status === 200 && histLifecycle.body?.later?.provenanceOnlyEvidenceCount >= 3 && histLifecycle.body?.later?.provenanceOnlyEvidence?.some(e => e.lifecycleStatus === 'deleted') && histLifecycle.body?.later?.provenanceOnlyEvidence?.some(e => e.lifecycleStatus === 'superseded') && histLifecycle.body?.later?.provenanceOnlyEvidence?.some(e => e.lifecycleStatus === 'corrected') && !histLifecycle.body?.later?.state?.verifications?.some(v => ['deleted-scope','old-scope','wrong-scope'].includes(v.scope)), {status: histLifecycle.status, provenance: histLifecycle.body?.later?.provenanceOnlyEvidenceCount, scopes: histLifecycle.body?.later?.state?.verifications?.map(v => v.scope)});
  const histLimited = await get(owner, `${histBase}&limit=2`);
  check('history retrieval limit explicit truncation/continuation/unresolved conclusions', histLimited.status === 200 && histLimited.body?.completeness?.complete === false && histLimited.body?.completeness?.truncated === true && histLimited.body?.comparison?.reconstructionComplete === false && histLimited.body?.comparison?.unresolvedConclusions?.length >= 1 && histLimited.body?.pagination?.continuation && histLimited.body?.earlier?.state?.conclusionsUnresolved === true && histLimited.body?.retention?.boundedReadLimitPerTable === 2, {status: histLimited.status, completeness: histLimited.body?.completeness, reconstructionComplete: histLimited.body?.comparison?.reconstructionComplete, pagination: histLimited.body?.pagination});
  const histInvalid = await get(owner, `${ops}/history/compare?at=not-a-date&observedBefore=bad`);
  check('history invalid cutoff rejected', histInvalid.status === 422, {status: histInvalid.status, code: histInvalid.body?.code});
  // Compact vs full semantic equivalence and transfer reduction.
  const fullComplete = await get(owner, `${ops}/completeness?role=linux-coordinator`);
  const compactComplete = await get(owner, `${ops}/completeness?role=linux-coordinator&compact=1`);
  check('completeness compact/full critical omissions and status equivalent', fullComplete.status === 200 && compactComplete.status === 200 && compactComplete.body?.compact === true && fullComplete.body?.overall?.status === compactComplete.body?.overall?.status && JSON.stringify(fullComplete.body?.criticalOmissions) === JSON.stringify(compactComplete.body?.criticalOmissions) && JSON.stringify(fullComplete.body?.sourceGaps) === JSON.stringify(compactComplete.body?.sourceGaps) && JSON.stringify(compactComplete.body).length < JSON.stringify(fullComplete.body).length, {fullBytes: JSON.stringify(fullComplete.body).length, compactBytes: JSON.stringify(compactComplete.body).length});
  const fullBrief = await get(owner, `${ops}/briefing/linux-coordinator`);
  const compactBrief = await get(owner, `${ops}/briefing/linux-coordinator?compact=1`);
  check('briefing compact/full markdown+critical obligations+overflow equivalent', fullBrief.status === 200 && compactBrief.status === 200 && compactBrief.body?.compact === true && fullBrief.body?.markdown === compactBrief.body?.markdown && JSON.stringify(fullBrief.body?.criticalOmissions) === JSON.stringify(compactBrief.body?.criticalOmissions) && JSON.stringify(fullBrief.body?.overflow) === JSON.stringify(compactBrief.body?.overflow), {fullStatus: fullBrief.status, compactStatus: compactBrief.status, compact: compactBrief.body?.compact, markdownEqual: fullBrief.body?.markdown === compactBrief.body?.markdown, compact: compactBrief.body?.compact, critEqual: JSON.stringify(fullBrief.body?.criticalOmissions) === JSON.stringify(compactBrief.body?.criticalOmissions), overflowEqual: JSON.stringify(fullBrief.body?.overflow) === JSON.stringify(compactBrief.body?.overflow), fullCrit: fullBrief.body?.criticalOmissions?.length, compactCrit: compactBrief.body?.criticalOmissions?.length, fullOverflow: fullBrief.body?.overflow, compactOverflow: compactBrief.body?.overflow});
  const fullInv = await get(owner, `${ops}/investigate`);
  const compactInv = await get(owner, `${ops}/investigate?compact=1`);
  check('investigation compact/full targets+budgets+status equivalent', fullInv.status === 200 && compactInv.status === 200 && compactInv.body?.compact === true && (fullInv.body?.plan || fullInv.body)?.status === (compactInv.body?.plan || compactInv.body)?.status && JSON.stringify((fullInv.body?.plan || fullInv.body)?.targets) === JSON.stringify((compactInv.body?.plan || compactInv.body)?.targets) && JSON.stringify((fullInv.body?.plan || fullInv.body)?.budgets) === JSON.stringify((compactInv.body?.plan || compactInv.body)?.budgets), {fullStatus: fullInv.status, compactStatus: compactInv.status, compact: compactInv.body?.compact, fullStatusPlan: (fullInv.body?.plan || fullInv.body)?.status, compactStatusPlan: (compactInv.body?.plan || compactInv.body)?.status});
  // CLI agreement (agent coordinator credential via private token file).
  const cliDir = join(tempDir, 'cli'); mkdirSync(cliDir, {mode: 0o700});
  const tokenFile = join(cliDir, 'token'); writeFileSync(tokenFile, `${boundToken}\n`, {mode: 0o600}); chmodSync(tokenFile, 0o600);
  const cliConfigDir = join(cliDir, 'rizzforge'); mkdirSync(cliConfigDir, {mode: 0o700});
  writeFileSync(join(cliConfigDir, 'config.json'), JSON.stringify({url: origin, tokenFile, projectId, role: 'linux-coordinator'}), {mode: 0o600});
  const cli = (args) => spawnSync(process.execPath, [join(repoRoot, 'agent/rizzforge.mjs'), ...args], {encoding: 'utf8', env: {...process.env, XDG_CONFIG_HOME: cliDir}, timeout: 20000});
  const cliExplain = cli(['explain', '880001', '--json']);
  let cliJson = null; try { cliJson = JSON.parse(cliExplain.stdout); } catch { /* asserted below */ }
  check('CLI explain --json agrees with API', cliExplain.status === 0 && cliJson?.found === true && cliJson.normalizedIdentities?.artifact?.sha256 === ex?.normalizedIdentities?.artifact?.sha256 && cliJson.summary?.title === ex?.summary?.title && cliJson.eligibilityDetermination?.queue === ex?.eligibilityDetermination?.queue && cliJson.answers?.whatEvidenceWouldCloseIt === ex?.answers?.whatEvidenceWouldCloseIt, {status: cliExplain.status, stderr: cliExplain.stderr.slice(0, 200)});
  const cliExplainMd = cli(['explain', '880001']);
  check('CLI explain Markdown contains owner answers/evidence', cliExplainMd.status === 0 && /Decision explanation/.test(cliExplainMd.stdout) && /What evidence would close it/.test(cliExplainMd.stdout) && /880001/.test(cliExplainMd.stdout), {status: cliExplainMd.status});
  const cliComplete = cli(['complete', '--role', 'linux-coordinator']);
  check('CLI complete compact Markdown preserves critical omission', cliComplete.status === 0 && /Completeness/.test(cliComplete.stdout) && (fullComplete.body?.criticalOmissions || []).every(g => !g.title || cliComplete.stdout.includes(String(g.title).slice(0, 20))), {status: cliComplete.status});
  const cliHistory = cli(['history-compare', '--at', '2026-12-18T10:15:00Z', '--observed-before', '2026-12-18T11:00:00Z', '--source-revision', 'rev1', '--compare-at', '2026-12-18T12:30:00Z', '--compare-observed-before', '2026-12-18T12:30:00Z', '--json']);
  let cliHistJson = null; try { cliHistJson = JSON.parse(cliHistory.stdout); } catch { /* asserted below */ }
  check('CLI history-compare agrees with API', cliHistory.status === 0 && cliHistJson?.comparison?.reconstructionComplete === hist.body?.comparison?.reconstructionComplete && cliHistJson?.later?.state?.blockers?.length === hist.body?.later?.state?.blockers?.length, {status: cliHistory.status, stderr: cliHistory.stderr.slice(0, 200)});
  // Optional browser/dashboard renderer agreement with actual API data.
  const playwrightPath = process.env.V25_INTEGRATION_PLAYWRIGHT || '';
  const chromiumPath = process.env.V25_INTEGRATION_CHROMIUM || '';
  let ui = null;
  if (playwrightPath && chromiumPath) {
    const {chromium} = await import(playwrightPath);
    const browser = await chromium.launch({executablePath: chromiumPath, headless: true, args: ['--no-sandbox']});
    const page = await browser.newPage({viewport: {width: 1360, height: 1500}});
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.route(`${origin}/__v25_preview`, route => route.fulfill({contentType: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><title>V25 integration dashboard</title><link rel="stylesheet" href="/operations.css"></head><body><main id="app"></main><script type="module">
      import {renderIntelligenceTab} from '/operations-views.js';
      const tk={el(tag,cls='',...kids){const n=document.createElement(tag);if(cls)n.className=cls;for(const k of kids.flat(Infinity)){if(k===null||k===undefined||k===false)continue;n.append(k instanceof Node?k:document.createTextNode(String(k)));}return n;},btn(label,fn,cls=''){const b=this.el('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;},badge(label,tone='info'){return this.el('span',\`ops-badge \${tone}\`,label);}};
      const ui=${JSON.stringify({notice: 'Decision inspection loaded', explanation: ex, completeness: compactComplete.body, freshness: null, coordinate: null, investigation: null, error: null})};
      document.getElementById('app').append(renderIntelligenceTab(tk,{data:ui,state:{},actions:{intelligenceRefresh(){},intelligenceInvestigate(){},intelligenceExplain(){}}}));
    </script></body></html>`}));
    await page.goto(`${origin}/__v25_preview`, {waitUntil: 'networkidle'});
    const panelText = await page.locator('.ops-explanation').innerText();
    const answerCount = await page.locator('.ops-explain-answer').count();
    const screenshot = process.env.V25_INTEGRATION_SCREENSHOT || '/home/mojo/rizz-operations/v2.5-integration-screenshot.png';
    await page.screenshot({path: screenshot, fullPage: true});
    ui = {errors, answerCount, hasTitle: ex?.found ? panelText.includes(ex.summary.title) : false, hasSha: ex?.found ? panelText.includes(ex.normalizedIdentities.artifact.sha256) : false, hasWhyOpen: panelText.toLowerCase().includes('why open'), screenshot, bytes: statSync(screenshot).size};
    check('dashboard renderer/API agreement (actual API explanation)', errors.length === 0 && answerCount === 5 && ui.hasTitle && ui.hasSha && ui.hasWhyOpen, ui);
    await browser.close();
  } else { ui = {skipped: true}; }
  const summary = {ok: !failed, checkedAt: new Date().toISOString(), image, origin, container: name, projectId, workspaceId, checks, ui, cli: {explainJsonStatus: cliExplain.status, explainMarkdownStatus: cliExplainMd.status, completeStatus: cliComplete.status, historyStatus: cliHistory.status}, transfer: {fullCompletenessDecodedBytes: JSON.stringify(fullComplete.body).length, compactCompletenessDecodedBytes: JSON.stringify(compactComplete.body).length, fullBriefingDecodedBytes: JSON.stringify(fullBrief.body).length, compactBriefingDecodedBytes: JSON.stringify(compactBrief.body).length, fullInvestigationDecodedBytes: JSON.stringify(fullInv.body).length, compactInvestigationDecodedBytes: JSON.stringify(compactInv.body).length}, history: {complete: hist.body?.completeness?.complete, truncatedResult: histLimited.body?.completeness?.truncated, continuation: histLimited.body?.pagination?.continuation || null, provenanceOnly: histLifecycle.body?.later?.provenanceOnlyEvidenceCount}, secretsLeaked: [...secrets].some(s => JSON.stringify(checks).includes(s))};
  writeFileSync(outputPath, JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({ok: summary.ok, checks: checks.length, failed: checks.filter(c => !c.ok).length, output: outputPath, ui: ui?.skipped ? 'skipped' : 'checked'}));
  process.exitCode = failed ? 1 : 0;
} finally {
  if (failed && started) { try { const r = spawnSync('docker', ['logs', '--tail', '160', name], {encoding: 'utf8'}); console.error('--- container logs (tail) ---\n' + (r.stdout || '') + (r.stderr || '')); } catch {} }
  if (started) { try { docker('rm', '-fv', name); } catch {} }
  try { rmSync(tempDir, {recursive: true, force: true}); } catch {}
}
