import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import test from 'node:test';

// Credentials and DOM/response bodies never enter failure output or artifacts.
test('fresh owner can reach planner settings', {timeout: 90000}, async t => {
  let stage = 'validate disposable installation';
  try {
    const {GO_BROWSER_ORIGIN: origin, GO_BROWSER_CONTAINER: container,
      CONTRIBUTOR_PLAYWRIGHT: playwright, CONTRIBUTOR_CHROMIUM: executablePath} = process.env;
    assert.ok(origin && container && playwright && executablePath);
    const u = new URL(origin);
    assert.ok(u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port && u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password);
    const info = JSON.parse(execFileSync('docker', ['inspect', '--type', 'container', container], {encoding:'utf8', stdio:['ignore','pipe','ignore']}))[0];
    const binding = info.NetworkSettings.Ports['7410/tcp'];
    assert.ok(binding?.length === 1 && binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === u.port);
    assert.equal(info.Config.Labels['org.rizzforge.pi.installation'], container);
    let token = execFileSync('docker', ['exec', info.Id, 'cat', '/data/setup-token'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim();
    assert.ok(token);
    const {chromium} = await import(pathToFileURL(playwright));
    const browser = await chromium.launch({executablePath, headless:true, args:['--no-sandbox','--disable-dev-shm-usage']});
    t.after(() => browser.close());
    const context = await browser.newContext({viewport:{width:1440,height:1000}});
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    stage = 'fresh owner setup';
    await page.goto(`${origin}/setup`);
    await page.locator('[name=setupSecret]').fill(token); token = undefined;
    await page.locator('[name=displayName]').fill('Synthetic owner');
    await page.locator('[name=projectName]').fill('Synthetic preview project');
    const setup = page.waitForResponse(r => r.url().endsWith('/internal/setup') && r.request().method() === 'POST');
    await page.getByRole('button', {name:'Create workspace'}).click();
    assert.ok((await setup).ok());
    stage = 'open planner settings';
    await page.getByRole('link', {name:'Workspace settings', exact:true}).click();
    await page.getByRole('heading', {name:'Pi planner', exact:true}).waitFor();
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  } catch { throw new Error(`Synthetic Go browser verification failed at: ${stage}`); }
});
