import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitHubReadClient, GitHubReadError, GITHUB_READONLY } from '../../apps/api/operations/github-read.mjs';

const head = (value) => new Headers(value);

test('read client is GET-only and refuses write or arbitrary paths', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ id: 1, full_name: 'mojomast/rizzdaw' }), { status: 200, headers: head({ 'content-type': 'application/json', etag: '"repo-1"', 'x-ratelimit-remaining': '4999' }) });
  };
  const github = await createGitHubReadClient({ fetch: fetchImpl, token: 'test-read-token', clock: () => 1000 });
  assert.equal(GITHUB_READONLY.readOnly, true);
  assert.deepEqual([...github.methods], ['GET']);
  assert.equal('request' in github, false);
  assert.equal('post' in github, false);
  assert.equal('write' in github, false);
  const result = await github.getJson('/repos/mojomast/rizzdaw');
  assert.equal(result.data.full_name, 'mojomast/rizzdaw');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.authorization, 'Bearer test-read-token');
  assert.equal(calls[0].options.body, undefined);
  await assert.rejects(() => github.getJson('/repos/mojomast/rizzdaw/pulls/1/merge'), { code: 'invalid_read_path' });
  await assert.rejects(() => github.getJson('/repos/mojomast/rizzdaw/pulls?state=open'), { code: 'invalid_read_path' });
  await assert.rejects(() => github.getJson('/repos/mojomast/rizzdaw/pulls', { query: { method: 'POST' } }), { code: 'invalid_query_parameter' });
  await assert.rejects(() => github.getJson('/repos/mojomast/rizzdaw/pulls', { query: { per_page: '1\r\nX: y' } }), { code: 'invalid_query_value' });
  assert.equal(calls.length, 1, 'rejected calls never touch the network');
});

test('pagination follows Link headers and refuses truncation or loops', async () => {
  const pages = [
    { status: 200, headers: head({ link: '<https://api.github.com/repos/mojomast/rizzdaw/branches?per_page=2&page=2>; rel="next"', etag: '"p1"' }), body: [{ name: 'a' }, { name: 'b' }] },
    { status: 200, headers: head({ link: '<https://api.github.com/repos/mojomast/rizzdaw/branches?per_page=2&page=1>; rel="next"' }), body: [{ name: 'c' }] },
  ];
  let index = 0;
  const fetchImpl = async () => { const page = pages[Math.min(index, pages.length - 1)]; index += 1; return new Response(JSON.stringify(page.body), { status: page.status, headers: page.headers }); };
  const github = await createGitHubReadClient({ fetch: fetchImpl });
  await assert.rejects(() => github.getPaginated('/repos/mojomast/rizzdaw/branches', { perPage: 2 }), { code: 'provider_pagination_loop' });
  index = 0;
  pages[1].headers = head({ link: '<https://api.github.com/repos/mojomast/rizzdaw/branches?per_page=2&page=3>; rel="next"' });
  await assert.rejects(() => github.getPaginated('/repos/mojomast/rizzdaw/branches', { perPage: 2, maxPages: 2 }), { code: 'pagination_incomplete' });
  index = 0;
  pages[1].headers = head({});
  const result = await github.getPaginated('/repos/mojomast/rizzdaw/branches', { perPage: 2 });
  assert.deepEqual(result.items.map((item) => item.name), ['a', 'b', 'c']);
  assert.equal(result.complete, true);
  assert.equal(result.etag, '"p1"');
});

test('paginated reads never let an unchanged first page conceal changes on later pages', async () => {
  const seenHeaders = [];
  let requests = 0;
  const fetchImpl = async (url, options) => {
    requests += 1;
    seenHeaders.push(options.headers['if-none-match'] || null);
    const parsed = new URL(url);
    if (options.headers['if-none-match'] === '"collection-v1"') {
      // A naive implementation would treat this 304 on page 1 as unchanged and never see page 2.
      return new Response(null, { status: 304, headers: head({ etag: '"collection-v1"' }) });
    }
    if ((parsed.searchParams.get('page') || '1') === '1') {
      return new Response(JSON.stringify([{ name: 'a' }, { name: 'b' }]), {
        status: 200,
        headers: head({ etag: '"collection-v1"', link: '<https://api.github.com/repos/mojomast/rizzdaw/branches?per_page=2&page=2>; rel="next"' }),
      });
    }
    return new Response(JSON.stringify([{ name: 'c' }, { name: 'd-new-on-page-two' }]), {
      status: 200, headers: head({ etag: '"page-2-changed"' }),
    });
  };
  const github = await createGitHubReadClient({ fetch: fetchImpl });
  const result = await github.getPaginated('/repos/mojomast/rizzdaw/branches', { perPage: 2, conditional: { etag: '"collection-v1"' } });
  assert.equal(result.notModified, false);
  assert.deepEqual(result.items.map((item) => item.name), ['a', 'b', 'c', 'd-new-on-page-two']);
  assert.equal(requests, 2);
  assert.deepEqual(seenHeaders, [null, null], 'collection conditional is ignored so page 1 cannot conceal later pages');
});

test('conditional requests, bounded retries and rate limits are respected', async () => {
  let calls = 0;
  const waits = [];
  const fetchImpl = async (url, options) => {
    calls += 1;
    if (calls === 1) return new Response(null, { status: 304, headers: head({ etag: '"unchanged"' }) });
    if (calls === 2) return new Response('{}', { status: 503, headers: head({}) });
    if (calls === 3) return new Response('{}', { status: 503, headers: head({}) });
    if (calls === 4) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: head({ etag: '"next"', 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': '100000' }) });
    return new Response('{}', { status: 500, headers: head({}) });
  };
  const github = await createGitHubReadClient({ fetch: fetchImpl, sleep: async (ms) => { waits.push(ms); }, random: () => 0, clock: () => 1000 });
  const unchanged = await github.getJson('/repos/mojomast/rizzdaw', { conditional: { etag: '"unchanged"', lastModified: 'Tue, 01 Dec 2026 00:00:00 GMT' } });
  assert.equal(unchanged.notModified, true);
  const retried = await github.getJson('/repos/mojomast/rizzdaw');
  assert.equal(retried.data.ok, true);
  assert.equal(waits.length, 2);
  assert.ok(waits.every((value) => value >= 250 && value <= 4000));

  let limitedCalls = 0;
  const rateWaits = [];
  const limitedFetch = async () => {
    limitedCalls += 1;
    if (limitedCalls === 1) return new Response('{}', { status: 403, headers: head({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1030', 'retry-after': '10' }) });
    return new Response(JSON.stringify({ fine: true }), { status: 200, headers: head({ 'x-ratelimit-remaining': '4999' }) });
  };
  const limited = await createGitHubReadClient({ fetch: limitedFetch, clock: () => 1_000_000, sleep: async (ms) => { rateWaits.push(ms); } });
  const afterLimit = await limited.getJson('/repos/mojomast/rizzdaw');
  assert.equal(afterLimit.data.fine, true);
  assert.ok(rateWaits[0] >= 30_000);

  const alwaysLimitedFetch = async () => new Response('{}', { status: 403, headers: head({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1000000000' }) });
  const exhausted = await createGitHubReadClient({ fetch: alwaysLimitedFetch, clock: () => 10_000, sleep: async () => {}, maxRateWaitMs: 1000 });
  await assert.rejects(() => exhausted.getJson('/repos/mojomast/rizzdaw'), (error) => error instanceof GitHubReadError && error.code === 'rate_limited' && error.rateLimit.remaining === 0);
});

test('token files require restrictive permissions and are never echoed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rizzforge-ops-token-'));
  try {
    const file = join(dir, 'token');
    await writeFile(file, 'read-only-token\n', { mode: 0o600 });
    await chmod(file, 0o600);
    const github = await createGitHubReadClient({ tokenFile: file, env: {} });
    assert.equal(github.hasToken, true);
    await chmod(file, 0o644);
    await assert.rejects(() => createGitHubReadClient({ tokenFile: file, env: {} }), { code: 'token_file_permissions' });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('redirects and access denial fail closed', async () => {
  const redirect = await createGitHubReadClient({ fetch: async () => new Response('', { status: 302, headers: head({ location: 'https://evil.example/' }) }) });
  await assert.rejects(() => redirect.getJson('/repos/mojomast/rizzdaw'), { code: 'provider_redirect' });
  const denied = await createGitHubReadClient({ fetch: async () => new Response('{}', { status: 401, headers: head({}) }) });
  await assert.rejects(() => denied.getJson('/repos/mojomast/rizzdaw'), { code: 'provider_access_denied' });
  const missing = await createGitHubReadClient({ fetch: async () => new Response('{}', { status: 404, headers: head({}) }) });
  const result = await missing.getJson('/repos/mojomast/rizzdaw/contents/docs/SPEC.md', { allowNotFound: true });
  assert.equal(result.notFound, true);
});
