// Invoked without app data, secrets or a network, before starting a stopped broker.
import { lstat, unlink } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { SOCKET } from './broker-security.mjs';

async function clear() {
  const before = await lstat(SOCKET).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!before) return;
  if (!before.isSocket() || before.uid !== process.getuid() || ![0o660, 0o666].includes(before.mode & 0o7777)) throw new Error();
  const outcome = await new Promise(resolve => {
    const peer = createConnection({ path: SOCKET });
    peer.once('connect', () => { resolve('active'); peer.destroy(); });
    peer.once('error', error => resolve(error.code));
    peer.setTimeout(400, () => { resolve('timeout'); peer.destroy(); });
  });
  if (outcome === 'ENOENT') return;
  if (outcome !== 'ECONNREFUSED') throw new Error();
  const after = await lstat(SOCKET);
  if (before.dev !== after.dev || before.ino !== after.ino) throw new Error();
  await unlink(SOCKET);
}

try { await clear(); }
catch {
  console.error('Broker socket cleanup refused; inspect the launcher-owned socket volume.');
  process.exitCode = 1;
}
