// Run against the separate loopback fixture, using an existing Chromium binary.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const chromePath = process.env.CHROMIUM_BIN;
const port = Number(process.env.UI_FIXTURE_PORT || 7464);
const origin = `http://127.0.0.1:${port}`;
async function until(fn, label) {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (value) return value;
    await delay(70);
  }
  assert.fail(label);
}

test('owner setup, semantic proposal, approval, waves and Mission Control in Chromium', { skip: !chromePath, timeout: 45000 }, async t => {
  await mkdir('.tmp', { recursive: true });
  const profile = resolve(await mkdtemp('.tmp/ui-profile-'));
  const server = spawn(process.execPath, ['test/ui/fixture.mjs'], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  const chrome = spawn(chromePath, ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let socket;
  t.after(async () => {
    socket?.close();
    for (const proc of [chrome, server]) if (proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc, 'exit'); proc.kill('SIGTERM'); await exited;
    }
    await rm(profile, { recursive: true, force: true });
  });
  await until(async () => (await fetch(origin + '/setup').catch(() => null))?.ok, 'fixture did not start');
  const debugPort = (await until(() => readFile(`${profile}/DevToolsActivePort`, 'utf8').catch(() => ''), 'Chromium did not start')).split('\n')[0];
  const endpoints = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  socket = new WebSocket(endpoints.find(e => e.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let next = 0;
  const pending = new Map(), exceptions = [];
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails.text);
    pending.get(m.id)?.(m);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, m => { pending.delete(id); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  const run = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception.description);
    return result.result.value;
  };
  const text = label => until(() => run(`document.body?.innerText.includes(${JSON.stringify(label)})`), `missing text: ${label}`);
  const click = label => until(() => run(`(() => {const e = [...document.querySelectorAll('button,a,summary')].find(x => x.checkVisibility() && x.textContent.trim() === ${JSON.stringify(label)}); if (!e) return false; e.focus(); e.click(); return true})()`), `missing control: ${label}`);
  const key = async (key, code, number) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: number, ...(type === 'keyDown' && key === 'Enter' ? { text: '\r' } : {}) });
  };
  await send('Page.navigate', { url: origin + '/setup' });
  await text('Create your workspace');
  await key('Tab', 'Tab', 9);
  assert.equal(await run('document.activeElement.textContent'), 'Skip to main content');
  await key('Enter', 'Enter', 13);
  assert.equal(await run('document.activeElement.id'), 'main');
  const setupInput = randomUUID();
  await run(`document.querySelector('[name=setupSecret]').value=${JSON.stringify(setupInput)};document.querySelector('[name=displayName]').value='Garden director';document.querySelector('[name=projectName]').value='Night garden'`);
  await click('Create workspace'); await text('Start from scratch');
  await click('Load Night garden demo'); await text('Load synthetic demo');
  await key('Escape', 'Escape', 27);
  await until(() => run('!document.querySelector("dialog")'), 'Escape did not dismiss demo');
  assert.equal(await run('document.activeElement.textContent'), 'Load Night garden demo');
  await click('Load Night garden demo'); await click('Load synthetic demo'); await text('Synthetic demo');
  await click('Add note');
  await until(() => run('!!document.querySelector("dialog textarea")'), 'note form missing');
  await run(`document.querySelector('dialog input').value='Access notes';document.querySelector('dialog textarea').value='<b>Stay on the path</b>'`);
  await click('Save note'); await text('Note saved.');
  await run(`document.querySelector('.node-card')?.blur();[...document.querySelectorAll('.node-card')].find(x=>x.innerText.includes('Access notes')).focus()`);
  await key('Enter', 'Enter', 13);
  assert.equal(await run('document.activeElement.id'), 'inspector-heading');
  await click('Request Pi fixture'); await text('Clarify: Access notes');
  assert.equal(await run(`[...document.querySelectorAll('.prose')].some(p => p.textContent === '<b>Stay on the path</b>')`), true);
  await click('Apply proposal'); await text('Apply this Pi proposal?');
  await run(`document.querySelector('dialog .btn-primary').click()`); await text('Proposal applied to Studio draft.');
  await click('Specification'); await click('Approve specification'); await click('Approve revision');
  await text('Specification approved.'); await click('Open approved snapshot'); await text('APPROVED BY'); await click('Close');
  await click('Plan & board'); await click('Preview plan'); await text('Depends on:');
  assert.deepEqual(await run(`[...document.querySelectorAll('.wave-card')].map(w=>[w.querySelector('h4').textContent,[...w.querySelectorAll('.package-item a')].map(a=>a.hash)])`), [['Wave 1', ['#studio/guide', '#studio/marker']], ['Wave 2', ['#studio/pilot', '#studio/marker', '#studio/guide']]]);
  assert.equal(await run(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Release wave 2')`), false);
  await click('Release wave 1'); await click('Release wave'); await text('Wave 1 released.');
  await run(`[...document.querySelectorAll('a.nav-link')].find(a => a.textContent.includes('Mission Control')).click()`);
  await text('Which marker finish should the pilot use?'); await text('6f391a008914d55b0cc7787bf20de39f779dcd1e'); await text('Illustrative only.');
  const ax = await send('Accessibility.getFullAXTree');
  assert.ok(ax.nodes.some(n => n.role?.value === 'radio' && n.name?.value.includes('Matte ceramic')));
  await run(`document.querySelector('.decision-card input[type=radio][value=matte]').click()`);
  await click('Record decision'); await click('Confirm answer'); await text('Decision recorded.'); await text('No decisions waiting on you');
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: true });
  await click('Studio'); await text('Semantic canvas');
  assert.ok(await run('document.documentElement.scrollWidth <= 360'));
  assert.deepEqual(exceptions, []);
});
