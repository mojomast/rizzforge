// Strictly read-only GitHub observation client.
//
// The synchronization worker receives only this module. It exposes GET/HEAD-like
// observation reads, never a generic request method, write verb, GraphQL mutation
// or merge-broker credential path. Paths are allowlisted to repository observation
// endpoints and redirects are refused so a credential cannot be forwarded elsewhere.

import { open, stat } from 'node:fs/promises';

export const GITHUB_READONLY = Object.freeze({ readOnly: true, methods: Object.freeze(['GET']) });
export const GITHUB_OBSERVATION_API_VERSION = '2026-03-10';

const REPO_ROOT = '^/repos/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+';
const REPO_ID_ROOT = '^/repositories/[0-9]+';
const ALLOWED_PATHS = [
  // GitHub pagination Link headers may use the canonical numeric repository path.
  new RegExp(`${REPO_ID_ROOT}/(?:branches|pulls|pulls/comments|issues|issues/comments|commits|releases|tags)$`),
  new RegExp(`${REPO_ID_ROOT}/pulls/[0-9]{1,10}/(?:files|commits|reviews|comments)$`),
  new RegExp(`${REPO_ID_ROOT}/commits/[0-9a-f]{7,40}(?:/(?:check-runs|status))?$`),
  new RegExp(`${REPO_ROOT}$`),
  new RegExp(`${REPO_ROOT}/branches$`),
  new RegExp(`${REPO_ROOT}/pulls$`),
  new RegExp(`${REPO_ROOT}/pulls/comments$`),
  new RegExp(`${REPO_ROOT}/pulls/[0-9]{1,10}$`),
  new RegExp(`${REPO_ROOT}/pulls/[0-9]{1,10}/(?:files|commits|reviews|comments)$`),
  new RegExp(`${REPO_ROOT}/issues$`),
  new RegExp(`${REPO_ROOT}/issues/comments$`),
  new RegExp(`${REPO_ROOT}/issues/[0-9]{1,10}(?:/comments)?$`),
  new RegExp(`${REPO_ROOT}/commits$`),
  new RegExp(`${REPO_ROOT}/commits/[0-9a-f]{7,40}$`),
  new RegExp(`${REPO_ROOT}/commits/[0-9a-f]{7,40}/(?:check-runs|status|statuses)$`),
  new RegExp(`${REPO_ROOT}/contents(?:/[A-Za-z0-9_.%-]+(?:/[A-Za-z0-9_.%-]+)*)?$`),
  new RegExp(`${REPO_ROOT}/releases$`),
  new RegExp(`${REPO_ROOT}/tags$`),
];
const ALLOWED_QUERY = new Set(['per_page', 'page', 'state', 'sort', 'direction', 'since', 'sha', 'ref', 'filter', 'status', 'until']);
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_MAX_RATE_WAIT_MS = 60_000;
const DEFAULT_MAX_PAGES = 20;

export class GitHubReadError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'GitHubReadError';
    this.code = code;
    Object.assign(this, details);
  }
}

function validatePath(path) {
  if (typeof path !== 'string' || path.length > 1500 || !path.startsWith('/') || path.startsWith('//') ||
      path.includes('?') || path.includes('#') || path.includes('\\') || /(^|\/)\.\.(\/|$)/.test(path) ||
      !ALLOWED_PATHS.some((pattern) => pattern.test(path))) {
    throw new GitHubReadError('invalid_read_path');
  }
  return path;
}

function buildQuery(query) {
  if (query === undefined || query === null) return '';
  if (typeof query !== 'object' || Array.isArray(query)) throw new GitHubReadError('invalid_query');
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (!ALLOWED_QUERY.has(key)) throw new GitHubReadError('invalid_query_parameter');
    if (value === undefined || value === null) continue;
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw new GitHubReadError('invalid_query_value');
    const text = String(value);
    if (text.length > 500 || /[\r\n]/.test(text)) throw new GitHubReadError('invalid_query_value');
    params.set(key, text);
  }
  const rendered = params.toString();
  return rendered ? `?${rendered}` : '';
}

function parseLink(header) {
  if (typeof header !== 'string' || !header) return {};
  const links = {};
  for (const part of header.split(',')) {
    const match = /^\s*<([^>]+)>\s*;\s*rel="([^"]+)"/.exec(part);
    if (match) links[match[2]] = match[1];
  }
  return links;
}

function parseRateLimit(headers, previous) {
  const remainingText = headers.get('x-ratelimit-remaining');
  const resetText = headers.get('x-ratelimit-reset');
  const limitText = headers.get('x-ratelimit-limit');
  const retryAfterText = headers.get('retry-after');
  const remaining = remainingText !== null && /^\d+$/.test(remainingText) ? Number(remainingText) : previous?.remaining ?? null;
  const limit = limitText !== null && /^\d+$/.test(limitText) ? Number(limitText) : previous?.limit ?? null;
  const resetAt = resetText !== null && /^\d+$/.test(resetText) ? Number(resetText) * 1000 : previous?.resetAt ?? null;
  const retryAfterSeconds = retryAfterText !== null && /^\d+$/.test(retryAfterText) ? Number(retryAfterText) : null;
  return { limit, remaining, resetAt, retryAfterSeconds };
}

async function readTokenFile(path) {
  if (typeof path !== 'string' || !path) throw new GitHubReadError('invalid_token_file');
  let info;
  try { info = await stat(path); } catch { throw new GitHubReadError('token_file_unavailable'); }
  if (!info.isFile()) throw new GitHubReadError('token_file_unavailable');
  if ((info.mode & 0o077) !== 0) throw new GitHubReadError('token_file_permissions');
  if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new GitHubReadError('token_file_owner');
  if (info.size > 4096) throw new GitHubReadError('token_file_unavailable');
  const handle = await open(path, 'r');
  try {
    const token = (await handle.readFile('utf8')).trim();
    if (!token || token.length > 512 || /[\r\n\0]/.test(token)) throw new GitHubReadError('token_file_invalid');
    return token;
  } finally {
    await handle.close();
  }
}

async function resolveToken({ token, tokenFile, env = process.env }) {
  if (typeof token === 'string' && token.trim()) return token.trim();
  if (typeof tokenFile === 'string' && tokenFile) return readTokenFile(tokenFile);
  if (typeof env.GITHUB_READ_TOKEN_FILE === 'string' && env.GITHUB_READ_TOKEN_FILE) return readTokenFile(env.GITHUB_READ_TOKEN_FILE);
  if (typeof env.GITHUB_READ_TOKEN === 'string' && env.GITHUB_READ_TOKEN.trim()) return env.GITHUB_READ_TOKEN.trim();
  return null;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function createGitHubReadClient({
  fetch: fetchImpl = globalThis.fetch,
  token,
  tokenFile,
  env = process.env,
  baseUrl = 'https://api.github.com',
  apiVersion = GITHUB_OBSERVATION_API_VERSION,
  userAgent = 'rizzforge-operations-readonly/1.0',
  clock = Date.now,
  sleep = defaultSleep,
  random = Math.random,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  maxRateWaitMs = DEFAULT_MAX_RATE_WAIT_MS,
  maxPages = DEFAULT_MAX_PAGES,
  onRateLimit = null,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new GitHubReadError('invalid_fetch');
  const origin = new URL(baseUrl);
  if (origin.protocol !== 'https:' || origin.hostname !== 'api.github.com') {
    // Loopback fixture servers are allowed only through an explicit test base URL.
    if (!['127.0.0.1', 'localhost'].includes(origin.hostname) || origin.protocol !== 'http:') throw new GitHubReadError('invalid_base_url');
  }
  const authToken = await resolveToken({ token, tokenFile, env });
  let rateLimit = { limit: null, remaining: null, resetAt: null, retryAfterSeconds: null };
  let requests = 0;
  const telemetry = { requests: 0, notModified: 0, conditional: 0, retries: 0, rateLimitWaits: 0, errors: 0, secondaryRateLimits: 0 };

  function headersFor({ accept = 'application/vnd.github+json', conditional } = {}) {
    const headers = {
      accept,
      'user-agent': userAgent,
      'x-github-api-version': apiVersion,
      'cache-control': 'no-store',
    };
    if (authToken) headers.authorization = `Bearer ${authToken}`;
    if (conditional?.etag) headers['if-none-match'] = conditional.etag;
    if (conditional?.lastModified) headers['if-modified-since'] = conditional.lastModified;
    return headers;
  }

  function observeRateLimit(next, observedAt) {
    rateLimit = next;
    if (typeof onRateLimit === 'function') {
      try { onRateLimit({ ...next, observedAt }); } catch { /* telemetry must not break reads */ }
    }
  }

  async function waitForRateLimit(attempt, responseRate, observedAt) {
    const now = clock();
    const resetWait = responseRate.resetAt ? Math.max(0, responseRate.resetAt - now) : 0;
    const retryWait = responseRate.retryAfterSeconds !== null ? responseRate.retryAfterSeconds * 1000 : 0;
    const waitMs = Math.max(resetWait, retryWait);
    if (attempt >= 2 || waitMs > maxRateWaitMs) {
      throw new GitHubReadError('rate_limited', { status: 429, rateLimit: { ...responseRate }, retryAt: responseRate.resetAt || now + waitMs });
    }
    telemetry.rateLimitWaits += 1;
    if (waitMs > 0) await sleep(waitMs);
    return true;
  }

  // Only GET is ever issued. There is intentionally no method/verb parameter.
  async function get(path, { query, headers: extraHeaders, accept, conditional, allowNotFound = false, throwOnError = true, retry = true } = {}) {
    validatePath(path);
    const url = new URL(`${origin.origin}${path}${buildQuery(query)}`);
    const maxAttempts = retry ? Math.max(1, maxRetries + 1) : 1;
    let attempt = 0;
    let lastError;
    while (attempt < maxAttempts) {
      attempt += 1;
      const now = clock();
      if (rateLimit.remaining === 0 && rateLimit.resetAt && rateLimit.resetAt > now) {
        const waitMs = rateLimit.resetAt - now;
        if (waitMs > maxRateWaitMs) throw new GitHubReadError('rate_limited', { status: 429, rateLimit: { ...rateLimit }, retryAt: rateLimit.resetAt });
        await sleep(waitMs);
      }
      requests += 1;
      telemetry.requests += 1;
      if (attempt > 1) telemetry.retries += 1;
      const sendConditional = conditional?.etag || conditional?.lastModified;
      if (sendConditional) telemetry.conditional += 1;
      let response;
      try {
        response = await fetchImpl(url.toString(), {
          method: 'GET',
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { ...headersFor({ accept, conditional }), ...(extraHeaders || {}) },
        });
      } catch (error) {
        lastError = new GitHubReadError('provider_unavailable', { cause: error?.name || 'fetch_error' });
        telemetry.errors += 1;
        if (attempt < maxAttempts) { await sleep(Math.min(4000, 250 * (2 ** (attempt - 1)) + Math.floor(random() * 100))); continue; }
        throw lastError;
      }
      const responseRate = parseRateLimit(response.headers, rateLimit);
      observeRateLimit(responseRate, clock());
      const rateHeaders = {
        etag: response.headers.get('etag'),
        lastModified: response.headers.get('last-modified'),
        link: parseLink(response.headers.get('link')),
        rateLimit: responseRate,
      };
      if (response.status === 304) {
        telemetry.notModified += 1;
        return { ok: true, notModified: true, status: 304, headers: rateHeaders, data: null, text: null, url: url.toString(), path };
      }
      if (response.status === 200 || response.status === 201) {
        return {
          ok: true,
          notModified: false,
          status: response.status,
          headers: rateHeaders,
          response,
          url: url.toString(),
          path,
          rateLimit: responseRate,
        };
      }
      if (response.status === 404) {
        if (allowNotFound) return { ok: false, notFound: true, status: 404, headers: rateHeaders, data: null, text: null, url: url.toString(), path };
        if (!throwOnError) return { ok: false, status: 404, notFound: true, headers: rateHeaders, url: url.toString(), path };
        throw new GitHubReadError('not_found', { status: 404, rateLimit: responseRate });
      }
      if (response.status === 429 || (response.status === 403 && (responseRate.remaining === 0 || responseRate.retryAfterSeconds !== null || responseRate.remaining === null))) {
        telemetry.secondaryRateLimits += 1;
        const limited = { ...responseRate, retryAfterSeconds: responseRate.retryAfterSeconds ?? (response.status === 429 ? 1 : null) };
        observeRateLimit(limited, clock());
        try { await waitForRateLimit(attempt, limited, clock()); }
        catch (error) { lastError = error; throw error; }
        continue;
      }
      if (response.status === 401 || response.status === 403) {
        throw new GitHubReadError('provider_access_denied', { status: response.status, rateLimit: responseRate });
      }
      if (response.status >= 500) {
        lastError = new GitHubReadError('provider_unavailable', { status: response.status, rateLimit: responseRate });
        if (attempt < maxAttempts) { await sleep(Math.min(4000, 250 * (2 ** (attempt - 1)) + Math.floor(random() * 100))); continue; }
        throw lastError;
      }
      // Redirects and unexpected statuses are refused rather than followed.
      throw new GitHubReadError(response.status >= 300 && response.status < 400 ? 'provider_redirect' : 'provider_unexpected_status', { status: response.status });
    }
    throw lastError || new GitHubReadError('provider_unavailable');
  }

  async function getJson(path, options = {}) {
    const result = await get(path, options);
    if (result.notModified || result.notFound || (!result.ok && options.throwOnError === false)) return { ...result, data: null };
    let data;
    try { data = await result.response.json(); }
    catch { throw new GitHubReadError('provider_invalid_response', { status: result.status }); }
    return { ...result, data };
  }

  async function getText(path, options = {}) {
    const result = await get(path, options);
    if (result.notModified || result.notFound || (!result.ok && options.throwOnError === false)) return { ...result, text: null };
    let text;
    try { text = await result.response.text(); }
    catch { throw new GitHubReadError('provider_invalid_response', { status: result.status }); }
    return { ...result, text };
  }

  // Paginated collections are always enumerated page by page. Conditional
  // request headers are intentionally NOT applied to a collection: a 304 or
  // ETag match on page 1 says nothing about later pages (a comment, branch or
  // PR can be added to page 2+ while page 1 stays byte-identical). Callers may
  // pass conditional for interface compatibility, but it cannot short-circuit
  // pagination or hide later-page changes.
  async function getPaginated(path, { query = {}, headers, conditional: _ignoredConditional, maxPages: limit = maxPages, perPage = 100 } = {}) {
    validatePath(path);
    const items = [];
    let nextUrl = null;
    let pages = 0;
    let firstEtag = null;
    let firstLastModified = null;
    let lastRateLimit = rateLimit;
    let pagePath = path;
    let pageQuery = { ...query, per_page: Math.min(100, Math.max(1, perPage)) };
    const seen = new Set();
    while (pagePath) {
      if (pages >= limit) throw new GitHubReadError('pagination_incomplete', { pages, items });
      const response = await getJson(pagePath, { query: pageQuery, headers });
      pages += 1;
      if (!Array.isArray(response.data)) throw new GitHubReadError('provider_invalid_response', { status: response.status });
      if (pages === 1) {
        firstEtag = response.headers.etag;
        firstLastModified = response.headers.lastModified;
      }
      items.push(...response.data);
      lastRateLimit = response.rateLimit;
      const next = response.headers.link?.next;
      if (!next) break;
      const parsed = new URL(next);
      if (parsed.origin !== origin.origin) throw new GitHubReadError('provider_redirect');
      const key = `${parsed.pathname}${parsed.search}`;
      if (seen.has(key)) throw new GitHubReadError('provider_pagination_loop');
      seen.add(key);
      pagePath = parsed.pathname;
      validatePath(pagePath);
      const nextQuery = {};
      for (const [k, v] of parsed.searchParams.entries()) {
        if (!ALLOWED_QUERY.has(k)) throw new GitHubReadError('invalid_query_parameter');
        nextQuery[k] = v;
      }
      pageQuery = nextQuery;
      nextUrl = parsed.toString();
    }
    return {
      ok: true,
      notModified: false,
      items,
      pages,
      complete: true,
      etag: firstEtag,
      lastModified: firstLastModified,
      nextUrl,
      rateLimit: lastRateLimit,
    };
  }

  return Object.freeze({
    readOnly: true,
    methods: Object.freeze(['GET']),
    hasToken: Boolean(authToken),
    getJson,
    getText,
    getPaginated,
    rateLimit: () => ({ ...rateLimit }),
    requestCount: () => requests,
    stats: () => ({ ...telemetry, rateLimit: { ...rateLimit }, absoluteRequests: requests }),
  });
}
