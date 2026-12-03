// Deliberately not the broker entry point: no socket, HTTP or transport code.
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { allowanceBound, GRANT_PATH, id, KEY_PATH, LEDGER, loadSecrets, matchGrant } from './broker-security.mjs';

try {
  const grantId = process.argv[2];
  if (!id(grantId)) throw new Error();
  for (const path of [KEY_PATH, GRANT_PATH]) {
    if ((await lstat(path)).gid !== process.getgid()) throw new Error();
  }
  const { key, grant } = await loadSecrets();
  const policy = matchGrant(grant, { ...grant, grantId }, key, Date.now());
  if (allowanceBound(policy) > policy.maxAllowanceUSD) throw new Error();
  const dir = await lstat(LEDGER);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.gid !== process.getgid() || (dir.mode & 0o7777) !== 0o700) throw new Error();
  try {
    await lstat(join(LEDGER, grantId));
    throw new Error();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  console.log('Offline preflight passed: local key/grant metadata and receipt state only. Entitlement and app binding were not tested.');
} catch {
  console.error('Offline preflight refused: check key, grant ID, policy, expiry, or receipt state. No upstream request was sent.');
  process.exitCode = 1;
}
