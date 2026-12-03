import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {collectNotices} from '../../apps/studio-client/collect-notices.mjs';

const integrity = `sha512-${Buffer.alloc(64).toString('base64')}`;
const deep = 'node_modules/outer/node_modules/@scope/child';
const excalidraw = 'node_modules/@excalidraw/excalidraw';
const hash = b => createHash('sha256').update(b).digest('hex');
const text = Buffer.from('Copyright fixture\r\n\r\nNotice line 1\r\nNotice line 2\r\n');

async function fixture(t, assets = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'rizzforge-notice-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  async function write(file, bytes) {
    const p = path.join(root, file);
    await mkdir(path.dirname(p), {recursive: true});
    await writeFile(p, typeof bytes === 'string' || Buffer.isBuffer(bytes) ? bytes : JSON.stringify(bytes));
  }
  const lock = {};
  const inputs = {};
  async function pkg(key, name, version, bytesInOutput) {
    lock[key] = {version, integrity, resolved: `https://example.invalid/${version}.tgz`};
    await write(`${key}/package.json`, {name, version, license: 'metadata-is-not-evidence'});
    inputs[`${key}/index.js`] = {bytesInOutput};
  }
  await write('dist/index.js', 'fixture');
  await pkg(deep, '@scope/child', '1.0.0', 10);
  await pkg('node_modules/@scope/child', '@scope/child', '2.0.0', 8);
  await pkg('node_modules/tree-shaken', 'tree-shaken', '1.0.0', 0);
  await write(`${deep}/LICENSE-MIT`, text);
  await write(`${deep}/THIRD_PARTY_NOTICES/third-LICENSE`, 'Complete third-party fixture notice');
  await write(`${deep}/license-builder.mjs`, 'not a notice');
  const pins = {texts: {}, packages: {}, assets: {groups: []}, scopeGaps: []};
  if (assets) {
    await pkg(excalidraw, '@excalidraw/excalidraw', '1.0.0', 10);
    const font = 'fonts/Fixture/font.woff2';
    const icon = 'excalidraw-icons/test.svg';
    const fontBytes = 'synthetic font bytes';
    const iconBytes = '<svg/>';
    await write(`${excalidraw}/dist/prod/${font}`, fontBytes);
    await write(`${excalidraw}/dist/prod/icon-chunk.js`, 'synthetic icon chunk');
    await write(`dist/${font}`, fontBytes);
    await write(`dist/${icon}`, iconBytes);
    await write('notices/fixture-notice.txt', text);
    pins.texts['fixture-notice.txt'] = {origin: 'synthetic pinned text', sha256: hash(text)};
    pins.packages['@excalidraw/excalidraw@1.0.0'] = {integrity, texts: ['fixture-notice.txt']};
    pins.assets = {
      integrity, iconSource: 'dist/prod/icon-chunk.js', iconSourceSha256: hash('synthetic icon chunk'),
      groups: [
        {dir: 'fonts/Fixture', inventorySha256: hash(`${hash(fontBytes)}  ${font}`), origin: 'synthetic font', texts: ['fixture-notice.txt']},
        {file: icon, inventorySha256: hash(`${hash(iconBytes)}  ${icon}`), origin: 'synthetic icon', texts: ['fixture-notice.txt']},
      ],
    };
  }
  await write('notices/pins.json', pins);
  await write('package-lock.json', {packages: lock});
  return {write, root, run: (metafile = {outputs: {'dist/index.js': {inputs}}, inputs: {'node_modules/build-only/index.js': {}}}) =>
    collectNotices({root, outdir: 'dist', metafile}), read: () => readFile(path.join(root, 'dist/notices.txt'))};
}

test('scopes evidence to contributing nested installs, retains full text and flags gaps', async t => {
  const {run, read, write} = await fixture(t);
  await write('dist/asset.orphan', 'not accounted for by metafile');
  const result = await run();
  assert.equal(result.packages, 2);
  assert.equal(result.gaps.length, 2);
  const payload = await read();
  assert.ok(payload.includes(text));
  assert.match(payload.toString(), /@scope\/child@1\.0\.0.*outer\/node_modules\/\@scope\/child/);
  assert.match(payload.toString(), /@scope\/child@2\.0\.0/);
  assert.match(payload.toString(), /Complete third-party fixture notice/);
  assert.match(payload.toString(), /missing: node_modules\/@scope\/child:/);
  assert.match(payload.toString(), /review-required: asset\.orphan:/);
  assert.match(payload.toString(), /Locked integrity: sha512-/);
  assert.doesNotMatch(payload.toString(), /tree-shaken|build-only|metadata-is-not-evidence|not a notice/);
  await run();
  assert.deepEqual(await read(), payload);
});

test('does not misattribute an unlocked installed package', async t => {
  const {write, run} = await fixture(t);
  await write(`${deep}/package.json`, {name: '@scope/child', version: '99.0.0'});
  await assert.rejects(run(), /Installed package does not match studio lock/);
});

test('verifies copied and generated asset bytes and text pins', async t => {
  const {write, run, read} = await fixture(t, true);
  assert.equal((await run()).assets, 2);
  const first = (await read()).toString();
  assert.match(first, /ASSET fonts\/Fixture/);
  assert.match(first, /ASSET excalidraw-icons\/test\.svg/);
  await write('dist/fonts/Fixture/font.woff2', 'changed');
  await assert.rejects(run(), /Copied font differs/);
  await write('dist/fonts/Fixture/font.woff2', 'synthetic font bytes');
  await write('dist/excalidraw-icons/test.svg', '<svg>changed</svg>');
  await assert.rejects(run(), /Changed or missing reviewed Excalidraw assets/);
  await write('dist/excalidraw-icons/test.svg', '<svg/>');
  await write('notices/fixture-notice.txt', 'changed notice text');
  await assert.rejects(run(), /Changed pinned notice/);
});
