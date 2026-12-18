// Measurement-only Node preload: counts CLI fetch requests and response bytes.
import {appendFileSync} from 'node:fs';
const original = globalThis.fetch;
let requests = 0;
let responseBytes = 0;
const calls = [];
globalThis.fetch = async (input, init) => {
  requests += 1;
  const url = typeof input === 'string' ? input : input?.url || '';
  const response = await original(input, init);
  let bytes = 0;
  try { const copy = response.clone(); bytes = (await copy.arrayBuffer()).byteLength; } catch { /* ignore measurement clone failure */ }
  responseBytes += bytes;
  calls.push({url: url.replace(/token=[^&]+/g, 'token=[redacted]'), status: response.status, bytes});
  return response;
};
process.on('exit', () => {
  const output = process.env.RIZZFORGE_FETCH_PROBE_OUT;
  if (!output) return;
  appendFileSync(output, JSON.stringify({command: process.env.RIZZFORGE_FETCH_PROBE_COMMAND || null, pid: process.pid, requests, responseBytes, calls}) + '\n');
});
