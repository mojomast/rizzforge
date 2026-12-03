// Container health probe. The API binds $PORT inside the container but compares
// the Host header against RIZZFORGE_ORIGIN, which carries the published host
// port. fetch() cannot override Host, so issue the probe with node:http and set
// the header to the origin authority explicitly.
import { request } from 'node:http';

const port = Number(process.env.PORT);
const authority = new URL(process.env.RIZZFORGE_ORIGIN || `http://127.0.0.1:${port}`).host;

const ok = await new Promise((resolve) => {
  const req = request({ host: '127.0.0.1', port, path: '/readyz', method: 'GET', headers: { host: authority } }, (res) => {
    res.resume();
    resolve(res.statusCode === 200);
  });
  req.setTimeout(2000, () => req.destroy(new Error('timeout')));
  req.on('error', () => resolve(false));
  req.end();
});
if (!ok) process.exitCode = 1;
