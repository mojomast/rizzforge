// Disposable, inert process fixtures. No outbound network or provider code.
import { createServer as createHttp } from 'node:http';
import { createServer } from 'node:net';
import { chmodSync } from 'node:fs';

const script = process.argv[1];
const path = script.endsWith('/broker.mjs') ? '/run/rizzforge-go-broker/broker.sock'
  : script.endsWith('/worker.mjs') ? '/run/rizzforge-go/worker.sock'
  : script.endsWith('/server.mjs') ? '/run/rizzforge-pi/worker.sock' : null;
if (path) {
  const server = createServer(socket => socket.destroy()).listen(path, () => chmodSync(path, 0o660));
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
} else {
  createHttp((req, res) => res.end('ready')).listen(7410, '0.0.0.0');
  // Keep the launcher in its real `docker stop` long enough for the race test.
  process.on('SIGTERM', () => setTimeout(() => process.exit(0), 4000));
}
