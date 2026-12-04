import { resolve4 } from 'node:dns/promises';
import { request, Agent } from 'node:https';
import { isIPv4 } from 'node:net';
import { checkServerIdentity, rootCertificates } from 'node:tls';
import { decode, fail } from './broker-security.mjs';
import { SSE_BYTES } from './broker-wire.mjs';

const HOST = 'opencode.ai';
const USAGE = '/inference/go/v1/usage';
const CHAT = '/inference/go/openai/v1/chat/completions';
const UA = 'rizzforge/opencode-go-preview';
const inRange = (ip, prefix, width) => ip >>> (32 - width) === prefix >>> (32 - width);
const numeric = ip => ip.split('.').reduce((a, b) => (a << 8) | Number(b), 0) >>> 0;
const blocked = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
].map(([ip, width]) => [numeric(ip), width]);
export const publicIPv4 = ip => isIPv4(ip) && !blocked.some(([prefix, width]) => inRange(numeric(ip), prefix, width));

export async function readBounded(stream, max, sizeError) {
  let size = 0;
  const chunks = [];
  for await (const part of stream) {
    size += part.length;
    if (size > max) {
      if (sizeError) fail(sizeError);
      throw new RangeError('response size');
    }
    chunks.push(part);
  }
  return decode(Buffer.concat(chunks, size));
}

async function pinAddress(signal) {
  // Query IPv4 DNS directly (not hosts/proxy), vet every returned address, and
  // connect to one literal IP. No implicit lookup, happy-eyeballs or fallback.
  signal.throwIfAborted();
  let onAbort;
  try {
    const addresses = await Promise.race([
      resolve4(HOST),
      new Promise((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
    signal.throwIfAborted();
    if (!addresses.length || !addresses.every(publicIPv4)) fail('go_upstream');
    return addresses[0];
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function send(path, { key, sessionId, signal, body, graph = false }) {
  const chat = path === CHAT;
  const address = await pinAddress(signal);
  const mime = chat ? 'text/event-stream' : 'application/json';
  // Explicit dedicated agent with no proxy configuration, no redirects and no
  // retries. Pin the literal IPv4 while verifying the original TLS identity.
  const agent = new Agent({ keepAlive: false, maxSockets: 1, maxCachedSessions: 0, proxyEnv: {} });
  const headers = {
    host: HOST, authorization: `Bearer ${key}`, 'user-agent': UA, accept: mime,
    'accept-encoding': 'identity', 'x-opencode-session': sessionId, connection: 'close',
    ...(chat ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}),
  };
  try {
    const resp = await new Promise((resolve, reject) => {
      const req = request({ hostname: address, port: 443, path, method: chat ? 'POST' : 'GET',
        servername: HOST, rejectUnauthorized: true, checkServerIdentity, ca: rootCertificates,
        minVersion: 'TLSv1.2', agent, headers, signal, maxHeaderSize: 8192 }, resolve);
      req.once('error', reject);
      req.end(body);
    });
    checkRemoteStatus(resp.statusCode);
    if (resp.statusCode !== 200) fail('go_upstream');
    if (resp.headers['content-type']?.split(';')[0].trim().toLowerCase() !== mime ||
        (resp.headers['content-encoding'] && resp.headers['content-encoding'] !== 'identity')) {
      fail(chat ? 'go_invalid_usage' : 'go_entitlement');
    }
    return await readBounded(resp, chat ? SSE_BYTES : 8192, chat && graph ? 'relay_sse_too_large' : undefined);
  } finally {
    agent.destroy();
  }
}

// Sanitized classes only. Never forward provider messages, request IDs or headers.
export function checkRemoteStatus(status) {
  if (status === 401) fail('go_invalid_key');
  if (status === 403) fail('go_entitlement');
  if (status === 429) fail('go_rate_limited');
}

export const upstream = Object.freeze({
  usage: ({ key, sessionId, signal }) => send(USAGE, { key, sessionId, signal }),
  chat: ({ key, sessionId, signal, body, graph }) => send(CHAT, { key, sessionId, signal, body, graph }),
});
