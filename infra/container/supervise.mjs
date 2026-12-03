import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

function start(command, args) {
  const child = spawn(command, args, { stdio: 'inherit' });
  let exited = false;
  const done = new Promise((resolve) => {
    const finish = () => { exited = true; resolve(); };
    child.once('exit', finish);
    child.once('error', finish);
  });
  return { child, done, get exited() { return exited; } };
}

async function stop(process, signal, graceMs) {
  if (!process || process.exited) return;
  process.child.kill(signal);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    process.child.kill('SIGKILL');
  }, graceMs).unref();
  try { await process.done; } finally { clearTimeout(timer); }
  return timedOut;
}

async function dbReady() {
  // Query as the runtime role, not merely a socket/accepts-connections probe.
  const child = spawn('psql', ['-XAtqc', 'SELECT 1', process.env.DATABASE_URL], { stdio: 'ignore' });
  const timer = setTimeout(() => child.kill('SIGKILL'), 1500).unref();
  return new Promise((resolve) => {
    const finish = (ok) => { clearTimeout(timer); resolve(ok); };
    child.once('error', () => finish(false));
    child.once('exit', (code) => finish(code === 0));
  });
}

const shutdown = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => shutdown.abort());
}
const stopping = new Promise((resolve) => shutdown.signal.addEventListener('abort', resolve, { once: true }));
const postgres = start('postgres', [
  '-D', process.env.PGDATA,
  '-c', 'listen_addresses=',
  '-c', 'unix_socket_directories=/run/rizzforge-pg',
  '-c', 'unix_socket_permissions=0700',
  '-c', 'hba_file=/opt/rizzforge/pg_hba.conf',
  '-c', 'ident_file=/opt/rizzforge/pg_ident.conf',
  '-c', 'log_min_error_statement=panic',
]);
let api;

try {
  const deadline = performance.now() + 60_000;
  while (!shutdown.signal.aborted) {
    if (postgres.exited || performance.now() > deadline) throw new Error('PostgreSQL did not become ready');
    if (await dbReady()) break;
    await Promise.race([sleep(200), stopping]);
  }
  if (!shutdown.signal.aborted) {
    const [command, ...args] = process.argv.slice(2);
    api = start(command, args);
    await Promise.race([postgres.done, api.done, stopping]);
    if (!shutdown.signal.aborted) throw new Error(postgres.exited ? 'PostgreSQL exited' : 'API exited');
  }
} catch (error) {
  // Fixed diagnostics only: never print the spawn arguments, URLs or request values.
  console.error(`rizzforge: ${['PostgreSQL exited', 'PostgreSQL did not become ready', 'API exited'].includes(error.message) ? error.message : 'runtime failure'}`);
  process.exitCode = 1;
} finally {
  // Allow the app to finish using the DB before PostgreSQL's fast (clean) shutdown.
  const apiTimedOut = await stop(api, 'SIGTERM', 15_000);
  const dbTimedOut = await stop(postgres, 'SIGINT', 30_000);
  if (apiTimedOut || dbTimedOut) {
    console.error('rizzforge: shutdown deadline exceeded');
    process.exitCode = 1;
  }
}
