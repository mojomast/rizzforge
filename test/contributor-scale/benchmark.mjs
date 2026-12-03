import {execFile} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {promisify, isDeepStrictEqual} from 'node:util';
import {chromium} from 'playwright-core';
import {check} from '../e2e/device-helper.mjs';
import {buildFixture} from './fixture.mjs';

const docker = promisify(execFile);
const {RIZZFORGE_ORIGIN: origin, RIZZFORGE_TEST_CONTAINER: name, RIZZFORGE_IMAGE_ID: image, CHROMIUM_BIN} = process.env;
const nodes = Number(process.env.RIZZFORGE_SCALE_NODES), edges = {30: 50, 150: 250}[nodes];
const flowNode = '.react-flow__node', flowEdge = '.react-flow__edge', viewport = '.react-flow__viewport';
const edgeIds = edges => edges.map(({type, from, to}) => `${type}:${from}:${to}`).sort();
const coldPairs = 5, repeats = 20, updateRepeats = 20;
const timeout = 15000;
let nextReadinessProbe = 0;
const faults = {csp: 0, cspConsole: 0, pageErrors: 0, externalRequests: 0};
const round = n => Number(n.toFixed(1));
const summarize = (metric, samples, expected) => {
  check(samples.length === expected && samples.every(Number.isFinite), `${metric}: exact number of finite timings`);
  const sorted = [...samples].sort((a,b) => a-b);
  const q = p => round(sorted[Math.ceil(sorted.length * p) - 1]);
  return {n: sorted.length, p50: q(.50), p95: q(.95), max: q(1), samples: samples.map(round)};
};

async function dedicatedContainer() {
  check(edges && new RegExp(`^rizzforge-scale-${nodes}-[a-f0-9-]{36}$`).test(name), 'use the disposable scale runner');
  const {stdout} = await docker('docker', ['inspect', '--type', 'container', '--format', '{{.Id}}\n{{.Image}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}', name]);
  const [id, actualImage, mounts, ports] = stdout.trim().split('\n');
  const mount = JSON.parse(mounts).find(m => m.Destination === '/data');
  const binding = JSON.parse(ports)?.['7410/tcp'];
  check(/^[a-f0-9]{64}$/.test(id) && actualImage === image && /^sha256:[a-f0-9]{64}$/.test(image) &&
    mount?.Type === 'volume' && mount.Name === name && binding?.length === 1 &&
    binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === new URL(origin).port, 'dedicated loopback-only production container');
  return id;
}

async function open(browser, reply) {
  const cookie = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(reply.headers.getSetCookie()[0])?.[1];
  check(Boolean(cookie), 'human session cookie');
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
  try {
    await context.addCookies([{name: 'rizzforge_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Strict'}]);
    await context.addInitScript(() => {
      // Observe the live document only. No routes, assets, styles or app events mocked.
      window.scaleCsp = 0;
      window.addEventListener('securitypolicyviolation', () => window.scaleCsp++);
      window.scaleNext = undefined;
      document.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (event.isTrusted && button && button.textContent === 'Show all artifacts') window.scaleShowAllAt = event.timeStamp;
      }, true);
    });
    const page = await context.newPage();
    const responses = [];
    page.on('response', response => {
      const {origin: responseOrigin, pathname} = new URL(response.url());
      if (responseOrigin !== origin) return;
      const endpoint = ['/', '/app.js', '/internal/session', '/api/v1/projects'].includes(pathname) ? pathname
        : pathname.startsWith('/studio-ui/') ? 'asset' : pathname.endsWith('/canvas') ? 'canvas'
          : pathname.endsWith('/view') ? 'view' : null;
      if (endpoint) responses.push([endpoint, response.status()]);
    });
    page.scaleResponses = responses;
    page.setDefaultTimeout(timeout);
    page.on('pageerror', () => faults.pageErrors++);
    page.on('console', msg => {
      if (/Content Security Policy|violates.*directive|blocked by CSP/i.test(msg.text())) faults.cspConsole++;
    });
    page.on('request', request => {
      if (new URL(request.url()).origin !== origin) faults.externalRequests++;
    });
    return {page, close: async () => {
      try {faults.csp += await page.evaluate(() => window.scaleCsp ?? 0);} finally {await context.close();}
    }};
  } catch (error) {
    await context.close();
    throw error;
  }
}

// Two RAF callbacks: first can observe a DOM change before paint; the second
// puts the timestamp beyond a render opportunity. This is not display capture.
async function visibleGraph(page, size, expectedEdges) {
  let handle;
  const probe = ++nextReadinessProbe;
  try {handle = await page.waitForFunction(({probe, size, viewport, flowNode, flowEdge, expectedEdges}) => {
    function ready() {
      const view = document.querySelector(viewport);
      const control = document.querySelector('.react-flow__controls-zoomin');
      if (!view?.style.transform || !control?.getBoundingClientRect().width ||
        document.querySelectorAll(flowNode).length !== size ||
        !document.querySelector(`${flowNode} .rf-map-card`)?.getBoundingClientRect().width) return false;
      const rendered = [...document.querySelectorAll(flowEdge)];
      if (rendered.length !== expectedEdges.length) return false;
      const ids = rendered.map(edge => edge.dataset.id).sort();
      return ids.every((id, i) => id === expectedEdges[i]) && rendered.every(edge => {
        const d = edge.querySelector('path.react-flow__edge-path')?.getAttribute('d');
        return d?.startsWith('M') && !/NaN|Infinity/.test(d);
      });
    }
    if (window.scaleReadyProbe !== probe) {
      window.scaleReadyProbe = probe;
      window.scaleReadyFrames = 0;
    }
    window.scaleReadyFrames = ready() ? window.scaleReadyFrames + 1 : 0;
    return window.scaleReadyFrames >= 3 && {now: performance.now(), click: window.scaleShowAllAt, svgEdges: expectedEdges.length};
  }, {probe, size, viewport, flowNode, flowEdge, expectedEdges}, {polling: 'raf'});} catch (error) {
    if (error?.name === 'TimeoutError') {
      const shape = await page.evaluate(({flowNode, flowEdge, viewport}) => ({
        map: Boolean(document.querySelector('.rf-map')),
        island: Boolean(document.querySelector('[data-island="map"]')),
        islandLoading: document.querySelector('[data-island="map"]')?.textContent.includes('Opening workspace…'),
        islandFailed: document.querySelector('[data-island="map"]')?.textContent.includes('This workspace panel could not open'),
        gate: ['Session required', 'No projects available', 'Could not open the workspace'].find(title =>
          [...document.querySelectorAll('h1,h2')].some(heading => heading.textContent === title)),
        viewport: Boolean(document.querySelector(viewport)),
        nodes: document.querySelectorAll(flowNode).length,
        edges: document.querySelectorAll(flowEdge).length,
        blocked: [...document.querySelectorAll(`${flowNode} .rf-map-card`)].filter(el => el.textContent.endsWith('blocked')).length,
      }), {flowNode, flowEdge, viewport});
      console.error('Map readiness timeout (expected nodes: %d; edges: %d): %j', size, expectedEdges.length,
        {...shape, responses: page.scaleResponses.slice(-25), faults});
    }
    throw error;
  }
  try {return await handle.jsonValue();} finally {await handle.dispose();}
}

const all = page => page.getByRole('button', {name: 'Show all artifacts'});
const outline = page => page.getByRole('region', {name: 'Artifact outline'});
const lens = page => page.getByRole('button', {name: 'Show why this is blocked'});
const snapshot = page => page.locator(flowNode).evaluateAll(items => items.map(item => [item.dataset.id, item.style.transform]).sort());

async function load(page, branchNodes, branchEdges, fullEdges) {
  const response = await page.goto(`${origin}/#map`, {waitUntil: 'commit'});
  check(response?.status() === 200 && response.headers()['content-security-policy'] ===
    "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'", 'production document has exact strict CSP');
  const branch = await visibleGraph(page, branchNodes, branchEdges);
  await all(page).click(); // A trusted action verifies that the first view responds.
  const full = await visibleGraph(page, nodes, fullEdges);
  check(Number.isFinite(full.click) && full.now >= full.click, 'trusted show-all delivery');
  return {branch: branch.now, branchSvgEdges: branch.svgEdges, full: full.now, fullSvgEdges: full.svgEdges, expand: full.now - full.click};
}

async function armTransformProbe(page, mode) {
  await page.evaluate(({mode, viewport}) => {
    const eventName = mode === 'pan' ? 'mousemove' : 'click';
    window.scaleNext = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {window.removeEventListener(eventName, capture, true); reject(new Error('no viewport transform from real input'));}, 6000);
      function capture(event) {
        if (!event.isTrusted || (mode === 'pan' ? !(event.buttons & 1) : !event.target.closest('.react-flow__controls-button'))) return;
        window.removeEventListener(eventName, capture, true);
        const el = document.querySelector(viewport);
        const before = new DOMMatrix(getComputedStyle(el).transform);
        function frame() {
          const after = new DOMMatrix(getComputedStyle(el).transform);
          if (mode === 'pan' ? before.e !== after.e || before.f !== after.f : before.a !== after.a) {
            clearTimeout(timer);
            requestAnimationFrame(() => resolve(performance.now() - event.timeStamp));
          } else if (performance.now() - event.timeStamp < 6000) requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      }
      window.addEventListener(eventName, capture, true);
    });
    window.scaleNext.catch(() => {});
  }, {mode, viewport});
}

async function gestures(page, pan, zoom) {
  await page.locator('.react-flow__pane').scrollIntoViewIfNeeded();
  for (let i = 0; i < repeats; i++) {
    // Choose an actual exposed pane point; never send a manufactured event.
    const point = await page.locator('.react-flow__pane').evaluate(pane => {
      const box = pane.getBoundingClientRect();
      for (const dy of [.25, .35, .5, .65, .75]) for (const dx of [.3, .4, .5, .6, .7]) {
        const x = box.left + box.width * dx, y = box.top + box.height * dy;
        if (document.elementFromPoint(x,y) === pane) return {x,y};
      }
    });
    check(point, 'pan starts on visible graph background');
    await page.mouse.move(point.x, point.y);
    await armTransformProbe(page, 'pan');
    await page.mouse.down();
    await page.mouse.move(point.x + (i % 2 ? -24 : 24), point.y + (i % 2 ? -10 : 10));
    pan.push(await page.evaluate(() => window.scaleNext));
    await page.mouse.up();
    await armTransformProbe(page, 'zoom');
    await page.locator(i % 2 ? '.react-flow__controls-zoomout' : '.react-flow__controls-zoomin').click();
    zoom.push(await page.evaluate(() => window.scaleNext));
    // Wait for the built-in 200ms zoom animation so samples don't overlap.
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

async function waitForLive(page) {
  await page.waitForFunction(() => document.querySelector('#connection-status [title^="Event history"]'));
}

async function probeBlocker(page, fixture, fullEdges) {
  // Known blocked card; compare inspector discovery in full view versus
  // immediately isolated prerequisite trail. No inference about human seconds.
  const card = fixture.projection.nodes.find(n => n.id === fixture.cardId);
  const selectCard = outline(page).getByRole('button').filter({hasText: card.title}).filter({hasText: /card.*blocked/i});
  await selectCard.click();
  await all(page).click();
  await visibleGraph(page, nodes, fullEdges);
  const inspector = page.getByRole('region', {name: 'Artifact inspector'});
  await inspector.getByText(fixture.blockerTitle, {exact: false}).first().waitFor({state: 'visible'});
  await lens(page).click();
  const trail = fixture.projection.edges.filter(e => e.to === fixture.cardId && ['blocks', 'materializes'].includes(e.type));
  check(trail.length === 2 && trail.some(e => e.type === 'blocks' && e.from === fixture.blockerId), 'exact server blocker trail');
  await visibleGraph(page, 3, edgeIds(trail));
  check(await page.locator(`${flowNode}[data-id="${fixture.blockerId}"]`).count() === 1, 'on shipped prerequisite view, decision itself is visible');
  return [3, trail.length];
}

async function awaitTitle(page, selector, title, fullEdges) {
  const handle = await page.waitForFunction(({selector, title}) => {
    const el = document.querySelector(selector);
    return el?.textContent === title && el.getBoundingClientRect().width > 0;
  }, {selector, title});
  await handle.dispose();
  const {now} = await visibleGraph(page, nodes, fullEdges);
  return (await page.evaluate(() => performance.timeOrigin)) + now;
}

async function updates(first, second, fixture, fullEdges, authorMs, peerMs, postMs) {
  const before = await Promise.all([first, second].map(snapshot));
  check(isDeepStrictEqual(...before), 'same full graph geometry across two human browsers');
  let revision = fixture.projection.graphRevision;
  const titleSelector = `${flowNode}[data-id="${fixture.affected.artifactId}"] .rf-map-card strong`;
  for (let i = 0; i < updateRepeats; i++) {
    const title = `S5 affected package update ${i+1}`;
    const wait = Promise.all([first, second].map(page => awaitTitle(page, titleSelector, title, fullEdges)));
    // Browser clock starts immediately before a real same-origin mutation by an
    // authorized author. Both browsers observe the subsequent event/GET/render.
    const [result, [local, remote]] = await Promise.all([first.evaluate(async ({path, body, csrf}) => {
      const headers = {'content-type': 'application/json', 'x-csrf-token': csrf, 'idempotency-key': crypto.randomUUID()};
      const started = performance.timeOrigin + performance.now();
      const response = await fetch(path, {method: 'POST', headers, body: JSON.stringify(body)});
      return {started, status: response.status, revision: (await response.json()).revision, ended: performance.timeOrigin + performance.now()};
    }, {path: fixture.graphPath, body: {action: 'updateArtifact', expectedRevision: revision, title, ...fixture.affected},
      csrf: fixture.ownerReply.body.csrf}), wait]);
    check(result.status === 201 && result.revision === revision + 1, 'real affected artifact write');
    revision = result.revision;
    check(local >= result.started && remote >= result.started, 'browser timestamps are comparable');
    authorMs.push(local - result.started);
    peerMs.push(remote - result.started);
    postMs.push(result.ended - result.started);
  }
  const after = await Promise.all([first, second].map(snapshot));
  check(isDeepStrictEqual(before, after), 'no layout or position changes from metadata refresh');
}

async function main() {
  const container = await dedicatedContainer();
  const fixture = await buildFixture({origin, docker, container, nodes, edges});
  const versions = await docker('docker', ['exec', container, 'sh', '-c', 'node -v; postgres --version']);
  const projectionTimes = [];
  let canvasBytes;
  for (let i = 0; i < repeats; i++) {
    const start = performance.now();
    const response = await fixture.contributor.request('read full scale projection', `${fixture.base}/canvas`);
    const body = await response.text();
    const result = JSON.parse(body);
    projectionTimes.push(performance.now() - start);
    check(response.status === 200 && result.nodes.length === nodes && result.edges.length === edges, 'real canvas API size');
    check(result.nodes.find(n => n.id === fixture.cardId)?.status === 'blocked' &&
      result.nodes.find(n => n.id === fixture.blockerId)?.status === 'open', 'real canvas API preserves card and decision statuses');
    canvasBytes = Buffer.byteLength(body);
  }
  const browserLaunch = () => chromium.launch({executablePath: CHROMIUM_BIN, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage']});
  const ownerBrowser = await browserLaunch();
  try {
    const peerBrowser = await browserLaunch();
    try {
      const branch = [], branchSvgEdges = [], full = [], fullSvgEdges = [], expand = [], pan = [], zoom = [], author = [], peer = [], post = [];
      const trimmed = new Set([fixture.cardId]);
      for (const edge of fixture.projection.edges) {
        if (edge.from === fixture.cardId) trimmed.add(edge.to);
        if (edge.to === fixture.cardId) trimmed.add(edge.from);
      }
      const branchEdges = edgeIds(fixture.projection.edges.filter(e => trimmed.has(e.from) && trimmed.has(e.to)));
      const fullEdges = edgeIds(fixture.projection.edges);
      check(trimmed.size === 4 && branchEdges.length === 4 && fullEdges.length === edges, 'exact server lens sizes');
      let blockerView;
      for (let i = 0; i < coldPairs; i++) {
        const first = await open(ownerBrowser, fixture.ownerReply);
        try {
          const second = await open(peerBrowser, fixture.contributorReply);
          try {
            const loaded = await Promise.all([first.page, second.page].map(page => load(page, trimmed.size, branchEdges, fullEdges)));
            for (const item of loaded) {branch.push(item.branch); branchSvgEdges.push(item.branchSvgEdges); full.push(item.full); fullSvgEdges.push(item.fullSvgEdges); expand.push(item.expand);}
            if (i === coldPairs - 1) {
              await Promise.all([first.page, second.page].map(waitForLive));
              blockerView = await probeBlocker(second.page, fixture, fullEdges);
              await Promise.all([first.page, second.page].map(async page => {
                await page.getByRole('button', {name: 'Focus branch', exact: true}).click();
                await visibleGraph(page, trimmed.size, branchEdges);
                await all(page).click();
                await visibleGraph(page, nodes, fullEdges);
              }));
              await gestures(first.page, pan, zoom);
              await gestures(second.page, pan, zoom);
              await updates(first.page, second.page, fixture, fullEdges, author, peer, post);
            }
          } finally {await second.close();}
        } finally {await first.close();}
      }
      const logs = await docker('docker', ['logs', container], {maxBuffer: 16 * 1024 * 1024});
      fixture.clients.assertNoSecrets(logs.stdout + logs.stderr);
      const result = {image, nodes, edges, sketchElements: 0, defaults: [trimmed.size, branchEdges.length], blockerView, branchSvgEdges, fullSvgEdges,
        browser: ownerBrowser.version(), runtime: versions.stdout.trim().split('\n'), coldBranchMs: summarize('cold branch', branch, 2 * coldPairs),
        coldShowAllMs: summarize('cold full map', full, 2 * coldPairs), showAllTransitionMs: summarize('expand', expand, 2 * coldPairs),
        panMs: summarize('pan', pan, 2 * repeats), zoomMs: summarize('zoom', zoom, 2 * repeats),
        affectedAuthorMs: summarize('author refresh', author, updateRepeats), affectedPeerMs: summarize('peer refresh', peer, updateRepeats),
        writeRoundTripMs: summarize('write', post, updateRepeats), canvasReadMs: summarize('canvas GET', projectionTimes, repeats),
        canvasJsonBytes: canvasBytes, faults};
      console.log(JSON.stringify(result));
      check(Object.values(faults).every(n => n === 0), 'no CSP violations, page errors, or external page requests');
    } finally {await peerBrowser.close();}
  } finally {await ownerBrowser.close();}
}

// Fixed diagnostic messages only; do not echo browser traces/HTTP data or Docker stderr.
main().catch(error => {
  const safeAssertion = error?.code === 'ERR_ASSERTION' && typeof error.message === 'string';
  const site = error?.stack?.split('\n').filter(line => /at .*contributor-scale\/.*\.mjs:\d+:\d+/.test(line)).slice(0,3).join('\n');
  console.error(safeAssertion ? error.message : `Scale benchmark failed (${error?.name === 'TimeoutError' ? 'timeout' : 'unexpected error'}).`, site);
  process.exitCode = 1;
});
