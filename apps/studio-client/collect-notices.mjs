import {createHash} from 'node:crypto';
import {lstat, readFile, readdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const excalidraw = 'node_modules/@excalidraw/excalidraw';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const posix = file => file.split(path.sep).join('/');
const noticeName = /^(?:licen[cs]e|notice|copying|copyright|third[-_ ]party[-_ ]notices)(?:$|[ _.\-])/i;
const noticeText = /(?:\.(?:txt|md|markdown|rst)|(?:^|\/)(?:license|licence|copying|notice|copyright)(?:[-_][a-z0-9_-]+)?)$/i;
const noticeDir = /^(?:(?:licen[cs]es|notices)|third[-_ ]party[-_ ](?:notices|licen[cs]es))$/i;

async function filesUnder(dir) {
  const files = [];
  for (const e of await readdir(dir, {withFileTypes: true})) {
    if (e.isDirectory()) files.push(...(await filesUnder(path.join(dir, e.name))).map(p => `${e.name}/${p}`));
    else if (e.isFile()) files.push(e.name);
    else throw new Error(`Unsupported non-regular notice/asset path: ${path.join(dir, e.name)}`);
  }
  return files.sort();
}

async function installedNotices(dir) {
  const files = [];
  for (const e of await readdir(dir, {withFileTypes: true})) {
    if (e.isFile() && noticeName.test(e.name) && (noticeText.test(e.name) || !e.name.includes('.'))) files.push(e.name);
    if (e.isDirectory() && noticeDir.test(e.name)) {
      files.push(...(await filesUnder(path.join(dir, e.name))).map(p => `${e.name}/${p}`));
    }
  }
  return files.sort();
}

// npm ci supplies locked tarballs. This verifies the installed package identity
// against its own lock path (including nested installs), not tarball SRI anew.
function packageFor(input) {
  // Select the deepest installed package, including its full scope/name.
  const parts = input.split('/');
  const i = parts.lastIndexOf('node_modules');
  if (i < 0) return;
  const key = parts.slice(0, i + (parts[i + 1]?.startsWith('@') ? 3 : 2)).join('/');
  const name = key.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^@/][^/]*)$/)?.[1];
  if (!name || !input.startsWith(`${key}/`)) throw new Error(`Invalid npm input: ${input}`);
  return {key, name};
}

/**
 * Call after esbuild (metafile:true, legalComments:'eof') and all asset copies,
 * before enumerating dist for embedding. `root` is esbuild's working directory.
 * Existing review gaps do not prevent a private build; bad pins do.
 */
export async function collectNotices({metafile, outdir, root = here}) {
  root = path.resolve(root);
  const dist = path.resolve(root, outdir);
  const lockBytes = await readFile(path.join(root, 'package-lock.json'));
  const {packages: lock} = JSON.parse(lockBytes);
  const pinDir = path.join(root, 'notices');
  const pins = JSON.parse(await readFile(path.join(pinDir, 'pins.json')));
  const packageInputs = new Map();
  const emitted = new Set();
  const distFiles = await filesUnder(dist);
  const knownFiles = new Set(distFiles);
  const gaps = [];
  const sections = [];
  const texts = new Map();
  const note = (status, subject, reason) => gaps.push(`${status}: ${subject}: ${reason}`);
  const requireLocal = file => {
    const rel = posix(path.relative(root, path.resolve(root, file)));
    if (rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) throw new Error(`Input outside studio root: ${file}`);
    return rel;
  };

  for (const [output, info] of Object.entries(metafile.outputs)) {
    const relativeOutput = posix(path.relative(dist, path.resolve(root, output)));
    if (!knownFiles.has(relativeOutput)) throw new Error(`Metafile output not found under dist: ${output}`);
    emitted.add(relativeOutput);
    for (const [file, {bytesInOutput}] of Object.entries(info.inputs)) {
      if (bytesInOutput <= 0) continue;
      const input = requireLocal(file);
      const pkg = packageFor(input);
      if (!pkg) continue;
      if (!packageInputs.has(pkg.key)) packageInputs.set(pkg.key, {name: pkg.name, inputs: new Map()});
      const mapping = packageInputs.get(pkg.key).inputs;
      if (!mapping.has(input)) mapping.set(input, new Set());
      mapping.get(input).add(relativeOutput);
    }
  }

  const addText = (origin, bytes) => {
    // Keep full upstream file bytes (including line endings) in the TXT payload.
    if (!bytes.toString('utf8').trim() || !Buffer.from(bytes.toString('utf8')).equals(bytes)) {
      throw new Error(`Empty or non-UTF-8 notice: ${origin}`);
    }
    const digest = sha256(bytes);
    if (!texts.has(digest)) texts.set(digest, {origins: new Set(), bytes});
    texts.get(digest).origins.add(origin);
    return `${origin} [sha256 ${digest}]`;
  };
  const reviewed = async id => {
    const pin = pins.texts[id];
    if (!pin) throw new Error(`No notice pin for ${id}`);
    const bytes = await readFile(path.join(pinDir, id));
    if (sha256(bytes) !== pin.sha256) throw new Error(`Changed pinned notice: ${id}`);
    return addText(pin.origin, bytes);
  };
  for (const key of [...packageInputs.keys()].sort()) {
    const {name, inputs} = packageInputs.get(key);
    const pin = lock[key];
    const dir = path.join(root, key);
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json')));
    if (pkg.name !== name || !pin?.version || pkg.version !== pin.version ||
        !pin.resolved || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pin.integrity ?? '')) {
      throw new Error(`Installed package does not match studio lock: ${key}`);
    }
    const labels = [];
    for (const name of await installedNotices(dir)) {
      labels.push(addText(`${key}/${name} (installed tarball)`, await readFile(path.join(dir, name))));
    }
    const fallback = pins.packages[`${name}@${pin.version}`];
    if (fallback) {
      if (pin.integrity !== fallback.integrity) throw new Error(`Changed package artifact for notice pin: ${key}`);
      for (const id of fallback.texts) labels.push(await reviewed(id));
      for (const {file, sha256: digest} of fallback.installed ?? []) {
        const bytes = await readFile(path.join(dir, file));
        if (sha256(bytes) !== digest) throw new Error(`Changed pinned installed notice: ${key}/${file}`);
        labels.push(addText(`${key}/${file} (installed tarball)`, bytes));
      }
      if (fallback.review) note('review-required', key, fallback.review);
    }
    if (!labels.length) note('missing', key, 'No installed notice file or reviewed pinned text. Manifest license fields are not evidence.');
    sections.push([`PACKAGE ${pkg.name}@${pkg.version} (${key})`, `  Locked artifact: ${pin.resolved}`,
      `  Locked integrity: ${pin.integrity}`, ...labels.map(label => `  Notice: ${label}`),
      ...[...inputs.keys()].sort().map(file => `  Input: ${file} -> ${[...inputs.get(file)].sort().join(', ')}`)].join('\n'));
  }

  // npm does not preserve notices for these runtime-only assets. Require the
  // precise inventory reviewed against the release source and adapted icons.
  const assetGroups = pins.assets.groups;
  const assets = new Set();
  if (assetGroups.length) {
    if (!packageInputs.has(excalidraw) || lock[excalidraw].integrity !== pins.assets.integrity) {
      throw new Error('Excalidraw asset review does not match the bundled package lock');
    }
    const chunk = await readFile(path.join(root, excalidraw, pins.assets.iconSource));
    if (sha256(chunk) !== pins.assets.iconSourceSha256) throw new Error('Changed Excalidraw icon source chunk');
  }
  for (const group of assetGroups) {
    const listed = distFiles.filter(file => group.file ? file === group.file : file.startsWith(`${group.dir}/`));
    const inventory = [];
    for (const file of listed) {
      const digest = sha256(await readFile(path.join(dist, file)));
      if (file.startsWith('fonts/')) {
        const src = path.join(root, excalidraw, 'dist/prod', file);
        if (!(await lstat(src)).isFile() || sha256(await readFile(src)) !== digest) throw new Error(`Copied font differs from npm artifact: ${file}`);
      }
      assets.add(file);
      inventory.push(`${digest}  ${file}`);
    }
    if (!listed.length || sha256(inventory.join('\n')) !== group.inventorySha256) {
      throw new Error(`Changed or missing reviewed Excalidraw assets: ${group.file ?? group.dir}`);
    }
    const labels = [];
    for (const id of group.texts) labels.push(await reviewed(id));
    if (group.review) note('review-required', group.file ?? group.dir, group.review);
    if (!labels.length) note('missing', group.file ?? group.dir, 'No reviewed pinned notice text.');
    sections.push([`ASSET ${group.file ?? group.dir}`, `  Origin: ${group.origin}`,
      ...labels.map(label => `  Notice: ${label}`), ...inventory.map(line => `  SHA-256 ${line}`)].join('\n'));
  }
  for (const file of distFiles) {
    if (!assets.has(file) && !emitted.has(file) && !['notices.txt', 'files.json'].includes(file)) {
      note('review-required', file, 'Output has no esbuild or reviewed copied-asset origin.');
    }
  }
  for (const {subject, reason} of pins.scopeGaps) note('review-required', subject, reason);
  gaps.sort();
  const header = ['rizzforge studio browser bundle — third-party notice evidence',
    `Studio package-lock.json SHA-256: ${sha256(lockBytes)}`,
    'Scope: esbuild outputs with positive input bytes, and reviewed copied/generated assets. This is not a legal determination or whole-image inventory.',
    'Registry URLs and integrity values are lock entries, not independently reverified tarball hashes.',
    `Publication review: ${gaps.length ? `BLOCKED (${gaps.length} open records in this scope)` : 'required (no collection gaps detected)'}`,
    ...gaps].join('\n');
  const payloads = [];
  for (const digest of [...texts.keys()].sort()) {
    const {origins, bytes} = texts.get(digest);
    payloads.push(Buffer.from(`\n===== BEGIN NOTICE sha256 ${digest} =====\n${[...origins].sort().join('\n')}\n\n`),
      bytes, Buffer.from(`\n===== END NOTICE sha256 ${digest} =====\n`));
  }
  await writeFile(path.join(dist, 'notices.txt'), Buffer.concat([Buffer.from([header, ...sections].join('\n\n') + '\n'), ...payloads]));
  return {packages: packageInputs.size, assets: assets.size, gaps};
}
