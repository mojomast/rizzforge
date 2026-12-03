import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import test from 'node:test';

const {PI_BROWSER_ORIGIN: origin, PI_BROWSER_CONTAINER: container,
  PI_BROWSER_PLAYWRIGHT: playwright, PI_BROWSER_CHROMIUM: executablePath} = process.env;

test('PI-SET-01..05 owner browser acceptance (integration pending)', {timeout: 90000}, async t => {
  assert.ok(origin && container && playwright && executablePath, 'Set all four PI_BROWSER_* variables; see docs/proofs/pi-browser.md');
  const url = new URL(origin);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash,
    'Use an explicit loopback HTTP origin for an isolated fresh deployment');
  let info, token;
  try {
    info = JSON.parse(execFileSync('docker', ['inspect', '--type', 'container', container], {encoding:'utf8', stdio:['ignore','pipe','ignore']}))[0];
    const binding = info.NetworkSettings.Ports['7410/tcp'];
    assert.ok(binding?.length === 1 && binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === url.port);
    token = execFileSync('docker', ['exec', info.Id, 'cat', '/data/setup-token'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim();
  } catch { throw new Error('Cannot verify the container binding or read its setup token'); }
  assert.ok(token, 'Fresh setup token must exist');
  const require = createRequire(import.meta.url);
  const {chromium} = require(playwright);
  const browser = await chromium.launch({executablePath, headless:true, args:['--no-sandbox', '--disable-dev-shm-usage']});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:1280,height:900}});
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(`${origin}/setup`);
  await page.locator('[name=setupSecret]').fill(token);
  await page.locator('[name=displayName]').fill('Synthetic owner');
  await page.locator('[name=projectName]').fill('Synthetic Pi browser project');
  await page.getByRole('button', {name:'Create workspace'}).click();
  await page.getByRole('button', {name:'New artifact', exact:true}).waitFor();
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0, 'Setup must not use browser storage');
  // Deliberately fail rather than pass an incomplete acceptance gate. The integrated
  // settings/Studio controls and their accessible names are not present at base.
  assert.fail('BLOCKED: integrated Pi settings and Studio flow must be implemented and exercised before PI-SET-01..05 can pass');
});
