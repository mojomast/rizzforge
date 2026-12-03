// Root-only, isolated launcher helper. Volumes are local and protected; the
// launcher takes a host lock across staging, validation and publication.
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { GENERATIONS, GRANT_PATH, id, KEY_PATH, SELECTOR, generationPaths, lockSelector, readPrivate, readSelector } from './broker-security.mjs';

const selectorDir = dirname(SELECTOR);
const brokerUid = 999;

async function statIs(path, mode, uid, gid) {
  const s = await lstat(path);
  if (!s.isDirectory() || (s.mode & 0o7777) !== mode || s.uid !== uid || s.gid !== gid) throw new Error();
}

async function syncDir(path) {
  const fd = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await fd.sync(); } finally { await fd.close(); }
}

async function writeOwned(path, bytes, mode, uid = 0, gid = 0) {
  const fd = await open(path, 'wx', 0o600);
  try {
    await fd.writeFile(bytes);
    await fd.chmod(mode);
    if (uid !== 0 || gid !== 0) await fd.chown(uid, gid);
    await fd.sync();
  } finally { await fd.close(); }
}

async function select(next) {
  // Mark before the switch; if interrupted in between, abandon this ID and
  // choose a new one. The prior selector remains valid and never rolls back.
  await writeOwned(join(selectorDir, `.issued-${next}`), '', 0o400);
  await syncDir(selectorDir);
  const temp = await mkdtemp(join(selectorDir, '.stage-'));
  try {
    const candidate = join(temp, 'current');
    await writeOwned(candidate, `${next}\n`, 0o444);
    await rename(candidate, SELECTOR);
    await syncDir(selectorDir);
  } finally { await rm(temp, { recursive: true, force: true }); }
}

async function checkedGeneration(grantId) {
  await statIs(join(GENERATIONS, grantId), 0o710, 0, brokerUid);
  const [key, grant] = generationPaths(grantId);
  return Promise.all([readPrivate(key, 1024, brokerUid, brokerUid), readPrivate(grant, 8192, brokerUid, brokerUid)]);
}

try {
  process.umask(0o077);
  if (process.getuid() !== 0 || process.getgid() !== 0) throw new Error();
  const [action, candidate, previous, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error();
  await statIs(selectorDir, 0o755, 0, 0);
  if (action === 'current' && candidate === undefined) {
    console.log(readSelector());
  } else if (action === 'init' && id(candidate) && previous === undefined) {
    try { await lstat(SELECTOR); throw new Error(); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    await select(candidate);
  } else if (action === 'stage' && id(candidate) && previous === undefined) {
    await statIs(GENERATIONS, 0o710, 0, brokerUid);
    const staged = await Promise.all([readPrivate(KEY_PATH, 1024, brokerUid, brokerUid), readPrivate(GRANT_PATH, 8192, brokerUid, brokerUid)]);
    const target = join(GENERATIONS, candidate);
    let present = false;
    try { await lstat(target); present = true; } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (present) {
      const existing = await checkedGeneration(candidate);
      if (existing.some((value, i) => value !== staged[i])) throw new Error();
    } else {
      // Stage as a private directory; make it visible in a single rename only
      // after both files and their containing directory have been synced.
      const temp = await mkdtemp(join(GENERATIONS, '.stage-'));
      const fd = await open(temp, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        await writeOwned(join(temp, 'key'), staged[0], 0o400, brokerUid, brokerUid);
        await writeOwned(join(temp, 'grant'), staged[1], 0o400, brokerUid, brokerUid);
        await fd.chmod(0o710);
        await fd.chown(0, brokerUid);
        await fd.sync();
        await rename(temp, target);
        await syncDir(GENERATIONS);
      } finally {
        await fd.close();
        await rm(temp, { recursive: true, force: true });
      }
    }
  } else if (action === 'publish' && id(candidate) && id(previous) && candidate !== previous) {
    await checkedGeneration(candidate);
    const unlock = lockSelector(true);
    if (!unlock) {
      console.error('Go authorization is in use. Selector unchanged. Wait for existing work to finish, then rerun only the renewal.');
      process.exitCode = 75;
    } else {
      try {
        if (readSelector() !== previous) throw new Error();
        await select(candidate);
      } finally { unlock(); }
    }
  } else if (action === 'check' && id(candidate) && previous === undefined) {
    if (readSelector() !== candidate) throw new Error();
    await checkedGeneration(candidate);
  } else {
    throw new Error();
  }
} catch {
  console.error('Protected Go generation operation refused. Inspect selector state offline; do not retry an uncertain Ask.');
  process.exitCode = 1;
}
