import { exact, fail, isId, isRevision } from '../domain.mjs';

export const MODEL = Object.freeze({ api: 'faux', provider: 'faux', id: 'rizzforge-isolated-synthetic-v1', baseUrl: 'http://localhost:0' });
export const TURNS = 2;
export const INPUT_LIMIT = 112 * 1024; // includes JSON escape expansion of a durable projection
export const OUTPUT_LIMIT = 320 * 1024;
export const workerErrors = new Set(['invalid_link', 'invalid_output', 'blocked_tool', 'budget_exceeded', 'provider_error']);
export const inRange = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;

export function invocation(selection, request, maxOutputTokens) {
  if (!Array.isArray(selection) || !inRange(selection.length, 1, 16) || ![...selection].every((row) =>
    exact(row, ['id', 'revision', 'type', 'title', 'text']) && isId(row.id) && isRevision(row.revision) && isId(row.type) &&
    typeof row.title === 'string' && row.title.length <= 120 && typeof row.text === 'string' && row.text.length <= 700) ||
    new Set(selection.map(({ id }) => id)).size !== selection.length ||
    !exact(request, ['prompt', 'locale']) || typeof request.prompt !== 'string' || !request.prompt.trim() ||
    request.prompt.includes('\0') || Buffer.byteLength(request.prompt) > 2048 ||
    typeof request.locale !== 'string' || !/^[a-zA-Z0-9-]{1,24}$/.test(request.locale) ||
    !inRange(maxOutputTokens, 1, 4096)) fail('invalid_invocation');
  return { type: 'invoke', selection: selection.map(({ id, revision, type, title, text }) => ({ id, revision, type, title, text })),
    request: { prompt: request.prompt, locale: request.locale }, maxOutputTokens };
}

export function encode(value, limit) {
  const data = Buffer.from(`${JSON.stringify(value)}\n`);
  if (data.length > limit + 1) fail('provider_error');
  return data;
}

// One JSON frame per line, bounded even if a peer never sends the newline.
export async function* frames(stream, limit) {
  let parts = [];
  let size = 0;
  for await (const chunk of stream) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      const bytes = chunk.subarray(start, end === -1 ? chunk.length : end);
      size += bytes.length;
      if (size > limit) fail('provider_error');
      parts.push(bytes);
      if (end === -1) break;
      let value;
      try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size))); }
      catch { fail('provider_error'); }
      parts = [];
      size = 0;
      start = end + 1;
      yield value;
    }
  }
  if (size) fail('provider_error');
}
