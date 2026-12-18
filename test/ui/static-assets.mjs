// Reusable allowlisted static asset serving for loopback browser fixtures.
// Mirrors the production staticPage allowlist in apps/api/http.mjs so fixture
// tests exercise the real frontend module graph and fail on missing modules.
import { readFile } from 'node:fs/promises';

export const WEB_ROOT = new URL('../../apps/web/', import.meta.url);

export const WEB_ASSETS = Object.freeze({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/setup': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/operations.js': ['operations.js', 'text/javascript; charset=utf-8'],
  '/operations-graph.js': ['operations-graph.js', 'text/javascript; charset=utf-8'],
  '/operations-views.js': ['operations-views.js', 'text/javascript; charset=utf-8'],
  '/operations.css': ['operations.css', 'text/css; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/connect.html': ['connect.html', 'text/html; charset=utf-8'],
  '/connect.js': ['connect.js', 'text/javascript; charset=utf-8'],
  '/graph.html': ['graph.html', 'text/html; charset=utf-8'],
  '/graph.js': ['graph.js', 'text/javascript; charset=utf-8'],
  '/draft': ['draft.html', 'text/html; charset=utf-8'],
  '/draft.html': ['draft.html', 'text/html; charset=utf-8'],
  '/draft.js': ['draft.js', 'text/javascript; charset=utf-8'],
  '/review.html': ['review.html', 'text/html; charset=utf-8'],
  '/review.js': ['review.js', 'text/javascript; charset=utf-8'],
});

export async function serveWebAsset(pathname, res, { headers = {} } = {}) {
  if (!Object.hasOwn(WEB_ASSETS, pathname)) return false;
  const [file, contentType] = WEB_ASSETS[pathname];
  const body = await readFile(new URL(file, WEB_ROOT));
  res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': String(body.length), ...headers });
  res.end(body);
  return true;
}
