import { lstatSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname } from 'node:path';
import { createGoWorker, WORKER_SOCKET_PATH } from './worker-server.mjs';

// The API and worker share this UID and a private runtime directory. The stack
// gives this process no IP network, secrets, broker ledger, or database mount.
process.umask(0o177);

function stat() {
  try { return lstatSync(WORKER_SOCKET_PATH); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function clearStaleSocket() {
  const before = stat();
  if (!before) return;
  if (!before.isSocket() || before.uid !== process.getuid() || (before.mode & 0o777) !== 0o600) throw new Error();
  const status = await new Promise(resolve => {
    const probe = createConnection({ path: WORKER_SOCKET_PATH });
    probe.once('connect', () => { resolve('active'); probe.destroy(); });
    probe.once('error', error => resolve(error.code));
    probe.setTimeout(1000, () => { resolve('timeout'); probe.destroy(); });
  });
  if (status !== 'ECONNREFUSED' && status !== 'ENOENT') throw new Error();
  const after = stat();
  if (!after) return;
  if (before.dev !== after.dev || before.ino !== after.ino) throw new Error();
  unlinkSync(WORKER_SOCKET_PATH);
}

try {
  const dir = lstatSync(dirname(WORKER_SOCKET_PATH));
  if (process.argv.length !== 2 || !dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o022) !== 0) throw new Error();
  await clearStaleSocket();
  const { server, shutdown } = createGoWorker();
  server.on('error', () => {
    console.error('rizzforge Go worker: Unix socket failed');
    process.exit(1);
  });
  server.listen(WORKER_SOCKET_PATH, 16);
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
} catch {
  console.error('rizzforge Go worker: Unix socket startup failed');
  process.exit(1);
}
