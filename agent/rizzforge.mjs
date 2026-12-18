#!/usr/bin/env node
// Portable read-only RizzForge Operations CLI. It never dispatches agents,
// launches work, writes to GitHub, merges or approves anything.
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { renewDeviceToken } from './device-auth.mjs';

const VERSION = '0.1.0';
const COMMANDS = ['status', 'brief', 'coordinate', 'complete', 'sources', 'investigate', 'changes', 'ready', 'handoffs', 'verify', 'conflicts', 'decisions', 'readiness', 'health', 'evidence', 'explain', 'history-compare', 'watch', 'doctor', 'diagnose', 'help'];

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item.startsWith('--')) {
      const [key, inline] = item.slice(2).split('=');
      if (inline !== undefined) args[key] = inline;
      else if (['json', 'once', 'no-cursor', 'reset-cursor', 'markdown', 'insecure-loopback', 'refresh', 'enqueue'].includes(key)) args[key] = true;
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) { args[key] = argv[++i]; }
      else args[key] = true;
    } else args._.push(item);
  }
  return args;
}

const configDir = () => process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'rizzforge') : join(homedir(), '.config', 'rizzforge');
const configPath = () => join(configDir(), 'config.json');
const cursorPath = () => join(configDir(), 'operations-cursors.json');

async function readJson(path, fallback = null) { try { return JSON.parse(await readFile(path, 'utf8')); } catch { return fallback; } }
async function secretFile(path) {
  if (!path) return null;
  const st = statSync(path);
  if ((st.mode & 0o077) !== 0) throw new Error(`Credential file ${path} must be chmod 600 (no group/world access).`);
  return (await readFile(path, 'utf8')).trim();
}

async function loadConfig(args) {
  const file = await readJson(configPath(), {}) || {};
  const url = String(args.url || process.env.RIZZFORGE_URL || file.url || 'http://127.0.0.1:18080').replace(/\/+$/, '');
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('RIZZFORGE_URL must be http(s)');
  if (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) && !/(^|\.)ts\.net$/i.test(parsed.hostname) && !/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(parsed.hostname) && !args['insecure-loopback']) {
    throw new Error('Refusing plain HTTP to a non-loopback/non-tailnet host. Use HTTPS, a Tailscale address, or an approved private tunnel (do not expose the dashboard publicly).');
  }
  let token = args.token || process.env.RIZZFORGE_TOKEN || file.token || null;
  const tokenFile = args['token-file'] || process.env.RIZZFORGE_TOKEN_FILE || file.tokenFile || null;
  if (!token && tokenFile) token = await secretFile(tokenFile);
  const deviceKeyFile = args['device-key-file'] || process.env.RIZZFORGE_DEVICE_KEY_FILE || file.deviceKeyFile || (tokenFile && existsSync(join(dirname(tokenFile), 'device-key.json')) ? join(dirname(tokenFile), 'device-key.json') : null);
  return {
    url, token, tokenFile, deviceKeyFile, projectId: args.project || process.env.RIZZFORGE_PROJECT_ID || file.projectId || null,
    role: args.role || process.env.RIZZFORGE_ROLE || file.role || null, timeoutMs: Number(args.timeout || process.env.RIZZFORGE_TIMEOUT_MS || 15000),
  };
}

async function http(config, path, { method = 'GET', headers = {}, retries = 2, body = undefined } = {}) {
  const requestHeaders = { Accept: 'application/json', ...headers };
  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
    requestHeaders['Idempotency-Key'] = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
  if (config.token) requestHeaders.Authorization = `Bearer ${config.token}`;
  let lastError;
  let renewed = false;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const res = await fetch(`${config.url}${path}`, { method, headers: requestHeaders, signal: controller.signal, redirect: 'error', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      clearTimeout(timer);
      const text = await res.text();
      if (res.status === 304) return { status: 304, data: null, headers: res.headers };
      if (res.status === 429 || res.status >= 500) {
        if (attempt < retries) { await sleep(500 * (2 ** attempt) + Math.floor(Math.random() * 200)); continue; }
      }
      let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if (!res.ok) {
        const err = new Error(`${res.status} ${data?.code || data?.title || 'request_failed'}${data?.requestId ? ` (request ${data.requestId})` : ''}`);
        err.status = res.status; err.code = data?.code; err.data = data;
        // Agent credentials are short-lived. If a protected device key is
        // present, renew once via the possession-proof challenge and retry.
        if (res.status === 401 && !renewed && config.tokenFile && config.deviceKeyFile && existsSync(config.deviceKeyFile)) {
          try {
            await renewDeviceToken({ deviceKeyPath: config.deviceKeyFile, tokenFile: config.tokenFile });
            config.token = (await readFile(config.tokenFile, 'utf8')).trim();
            requestHeaders.Authorization = `Bearer ${config.token}`;
            renewed = true;
            attempt -= 1;
            continue;
          } catch { /* fall through to surface original 401 */ }
        }
        throw err;
      }
      return { status: res.status, data, headers: res.headers };
    } catch (error) {
      clearTimeout(timer);
      lastError = error;
      if (error.status && !(error.status >= 500 || error.status === 429)) throw error;
      if (attempt < retries) { await sleep(400 * (2 ** attempt)); continue; }
    }
  }
  throw new Error(`Connection failed: ${lastError?.message || 'unknown network error'}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function resolveProject(config) {
  if (config.projectId) return config.projectId;
  const res = await http(config, '/api/v1/projects');
  const items = res.data?.items || [];
  if (items.length === 1) {
    config.projectId = items[0].id;
    return config.projectId;
  }
  if (!items.length) throw new Error('No project is visible to this credential.');
  throw new Error(`Multiple projects visible; pass --project <id> or set RIZZFORGE_PROJECT_ID (${items.map((item) => `${item.id}:${item.name}`).join(', ')}).`);
}
const opsBase = async (config) => `/internal/projects/${encodeURIComponent(await resolveProject(config))}/operations`;

async function loadCursors() { return (await readJson(cursorPath(), {})) || {}; }
async function saveCursor(key, value) {
  await mkdir(configDir(), { recursive: true, mode: 0o700 });
  const cursors = await loadCursors();
  cursors[key] = value;
  await writeFile(cursorPath(), JSON.stringify(cursors, null, 2), { mode: 0o600 });
  try { await chmod(cursorPath(), 0o600); } catch { /* best effort */ }
}
function cursorKey(config, role, projectId) { return `${config.url}|${projectId}|${role || 'all'}`; }

function printHelp() {
  process.stdout.write(`rizzforge ${VERSION} — read-only operations intelligence CLI\n\nUsage:\n  rizzforge <command> [options]\n\nCommands:\n  status                 Connection, credential, project and freshness status\n  doctor                 Diagnostics (never prints credentials)\n  brief [--role R]       Role-specific briefing (Markdown; --json for structured JSON)\n  coordinate [--role R]  Single compact coordination response ordered by decision need (--json for structured)\n  complete [--role R]    Deterministic completeness assessment and critical omissions\n  sources [--role R]     Source-specific freshness, coverage and upstream validation state\n  investigate [anchor]   Deterministic bounded investigation plan (--refresh enqueues bounded GET-only worker refresh)\n  changes [--role R]     Durable-cursor change feed\n  ready [--role R]       Advisory work eligibility (READY/BLOCKED/...)\n  handoffs [--role R]    Incoming/outgoing handoffs and integration decisions\n  verify [--role R]      Verification needed, stale evidence and applicability\n  conflicts [--role R]   Conflicts/contradictions grouped as incidents\n  decisions [--role R]   Pending owner decisions and recorded directives\n  readiness              Release readiness (Desktop and independent Forge)\n  health                 Coordination health and deterministic metrics\n  evidence <id>          Evidence lookup by finding/verification/entity id\n  explain <target>       Deterministic decision inspection (evidence, identity, scope, lifecycle, eligibility, priority, closure)\n  history-compare        Compare reconstructed states with occurrence/observation cutoffs\n  watch [--role R]       Bounded polling for relevant changes (no execution)\n\nOptions:\n  --url URL              Rizzforge base URL/origin (env RIZZFORGE_URL)
  --fingerprint HEX      Expected enrollment instance fingerprint (diagnose)\n  --token-file PATH      Agent credential file (0600; env RIZZFORGE_TOKEN_FILE)
  --device-key-file PATH Protected device key for automatic short-lived token renewal\n  --project ID           Project id (env RIZZFORGE_PROJECT_ID; auto-discovered if single)\n  --role ROLE            Role key (env RIZZFORGE_ROLE/config)\n  --json                 Structured JSON output\n  --markdown             Markdown output (brief default)\n  --since CURSOR         Explicit durable change cursor\n  --no-cursor            Ignore locally stored cursor for brief\n  --reset-cursor         Restart change cursor from current head (explicit resync)\n  --max-tokens N         Briefing token target (critical obligations retained)\n  --max-chars N          Briefing character budget\n  --max-targets N        Bounded investigation target cap (default 4, max 8)\n  --max-seconds N        Bounded investigation target time cap (default 15, max 60)\n  --max-requests N       Bounded investigation request cap (default 8, max 20)\n  --refresh              For investigate: enqueue bounded targeted GET-only worker refresh when justified\n  --interval SEC         Watch poll interval (default 15)\n  --once                 Watch one poll only\n  --timeout-ms N         Request timeout (default 15000)\n\nRead-only boundary: no GitHub writes, merges, dispatch, assignment or approval authority. Agent statements never imply owner approval.\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'help';
  if (command === 'help' || command === '--help' || command === '-h' || !COMMANDS.includes(command)) { printHelp(); return command === 'help' || command === '--help' ? 0 : 2; }
  const config = await loadConfig(args);
  const asJson = args.json === true;
  if (command === 'diagnose') {
    const out = { cliVersion: VERSION, url: config.url, clientSide: 'run from the intended agent environment; server-side reachability is verified independently on the RizzForge host', checks: {}, secretsPrinted: false };
    const parsed = new URL(config.url);
    out.checks.originPolicy = parsed.protocol === 'https:' || ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) || /(^|\.)ts\.net$/i.test(parsed.hostname) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(parsed.hostname) ? 'allowed_private_or_https' : 'unexpected_origin';
    try {
      const health = await http(config, '/healthz', { retries: 1 });
      out.checks.healthz = health.status === 200 && health.data?.ok === true ? 'ok' : 'failed';
    } catch (error) { out.checks.healthz = `failed: ${error.message}`; }
    try {
      const protocol = await http(config, '/enroll/v1/protocol', { retries: 1 });
      const data = protocol.data || {};
      out.checks.enrollmentProtocol = protocol.status === 200 && Array.isArray(data.versions) && data.versions.includes('1') ? 'ok' : 'failed';
      out.instanceFingerprint = data.instanceFingerprint || null;
      const expected = args.fingerprint || process.env.RIZZFORGE_INSTANCE_FINGERPRINT || null;
      out.checks.fingerprint = expected ? (String(expected).toLowerCase() === String(out.instanceFingerprint || '').toLowerCase() ? 'ok' : 'MISMATCH') : 'not_supplied';
    } catch (error) { out.checks.enrollmentProtocol = `failed: ${error.message}`; }
    if (config.tokenFile) {
      try { out.checks.tokenFilePermissions = (statSync(config.tokenFile).mode & 0o077) === 0 ? '0600/private' : 'INSECURE (must be chmod 600)'; }
      catch { out.checks.tokenFilePermissions = 'unreadable_or_missing'; }
    } else out.checks.tokenFilePermissions = config.token ? 'inline_token_not_file' : 'no_credential';
    if (config.token) {
      try {
        const me = await http(config, '/api/v1/me');
        out.identity = { actorType: me.data?.actorType, role: me.data?.role, scopes: me.data?.scopes };
        out.checks.auth = 'ok';
        out.checks.scopes = Array.isArray(me.data?.scopes) && me.data.scopes.length === 1 && me.data.scopes[0] === 'workspace:read' ? 'workspace:read_only' : 'unexpected_scopes';
      } catch (error) { out.checks.auth = `failed: ${error.message}`; }
      try {
        out.projectId = await resolveProject(config);
        out.checks.project = 'ok';
        const base = await opsBase(config);
        const binding = await http(config, `${base}/agent-binding`);
        out.boundLogicalRoleKey = binding.data?.boundLogicalRoleKey || null;
        out.checks.roleBinding = out.identity?.actorType === 'agent' ? (out.boundLogicalRoleKey ? 'ok' : 'role_binding_required') : 'n/a';
        if (out.boundLogicalRoleKey && config.role && config.role !== out.boundLogicalRoleKey) out.checks.configuredRole = 'MISMATCH';
        const snap = await http(config, `${base}/snapshot`);
        out.checks.operations = snap.data?.trust?.visibilityHealthy ? 'fresh' : 'incomplete_or_stale';
        out.revision = snap.data?.revision || null;
        if (out.boundLogicalRoleKey && out.checks.auth === 'ok') {
          const brief = await http(config, `${base}/briefing/${encodeURIComponent(out.boundLogicalRoleKey)}?maxTokens=2500`);
          out.checks.briefing = brief.status === 200 ? 'ok' : 'failed';
          out.checks.briefingEstimate = brief.data?.budget?.estimatedTokens ?? null;
        }
      } catch (error) { out.checks.project = `failed: ${error.message}`; }
    } else {
      out.checks.auth = 'not_configured';
      out.checks.note = 'Pre-enrollment connectivity checks completed. Provide token file/config to check authenticated diagnostics.';
    }
    const failed = Object.values(out.checks).some((value) => typeof value === 'string' && (/failed|MISMATCH|INSECURE|unexpected|required/.test(value)));
    out.ok = !failed;
    if (asJson) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`RizzForge connection diagnostic — ${out.ok ? 'OK' : 'ATTENTION REQUIRED'}`);
      console.log(`url: ${out.url}`);
      for (const [key, value] of Object.entries(out.checks)) console.log(`${key}: ${value}`);
      if (out.instanceFingerprint) console.log(`instanceFingerprint: ${out.instanceFingerprint}`);
      if (out.boundLogicalRoleKey) console.log(`boundLogicalRole: ${out.boundLogicalRoleKey}`);
    }
    return out.ok ? 0 : 1;
  }
  if (command === 'doctor' || command === 'status') {
    const out = { cliVersion: VERSION, url: config.url, tokenPresent: Boolean(config.token), tokenSource: args.token || process.env.RIZZFORGE_TOKEN ? 'inline/env' : (args['token-file'] || process.env.RIZZFORGE_TOKEN_FILE ? 'file' : 'none'), projectId: null, role: config.role || null, checks: {} };
    try { const me = await http(config, '/api/v1/me'); out.identity = { actorId: me.data.actorId, actorType: me.data.actorType, role: me.data.role, scopes: me.data.scopes, protocolVersion: me.data.protocolVersion }; out.checks.auth = 'ok'; }
    catch (error) { out.checks.auth = `failed: ${error.message}`; if (command === 'doctor') { console.log(asJson ? JSON.stringify(out, null, 2) : `Auth check failed: ${error.message}`); return 1; } }
    try { out.projectId = await resolveProject(config); out.checks.project = 'ok'; }
    catch (error) { out.checks.project = `failed: ${error.message}`; }
    if (out.projectId) {
      try {
        const binding = await http(config, `${await opsBase(config)}/agent-binding`);
        out.boundLogicalRoleKey = binding.data.boundLogicalRoleKey || null;
        out.boundRoleName = binding.data.boundRoleName || null;
        out.roleBinding = binding.data.binding || null;
        out.checks.role = out.identity?.actorType === 'agent' ? (out.boundLogicalRoleKey ? 'ok' : 'role_binding_required') : 'n/a';
      } catch (error) { out.checks.role = `unavailable: ${error.message}`; }
      try {
        const snap = await http(config, `${await opsBase(config)}/snapshot`);
        out.checks.operations = 'ok'; out.revision = snap.data.revision; out.freshness = snap.data.trust; out.counts = snap.data.counts;
        out.sync = { lastRun: snap.data.sync?.lastRun, intervalSeconds: snap.data.sync?.intervalSeconds };
      } catch (error) { out.checks.operations = `failed: ${error.message}`; }
    }
    if (command === 'status' && asJson) console.log(JSON.stringify(out, null, 2));
    else if (command === 'doctor') console.log(asJson ? JSON.stringify(out, null, 2) : Object.entries({ cli: VERSION, url: config.url, token: out.tokenPresent ? `present (${out.tokenSource})` : 'missing', auth: out.checks.auth, project: out.projectId || out.checks.project, operations: out.checks.operations || 'n/a', revision: out.revision?.slice(0, 12) || 'n/a', fresh: out.freshness?.visibilityHealthy ? 'yes' : 'no/incomplete', configuredRole: out.role || 'unset', boundLogicalRole: out.boundLogicalRoleKey || (out.identity?.actorType === 'agent' ? 'NOT ASSIGNED (owner must assign in Operations -> Agents)' : 'n/a') }).map(([k, v]) => `${k}: ${v}`).join('\n'));
    else {
      console.log(`RizzForge ${out.url} · authenticated: ${out.checks.auth === 'ok'} · project: ${out.projectId || 'unknown'} · revision: ${out.revision?.slice(0, 12) || 'unknown'}`);
      console.log(`Freshness: ${out.freshness?.visibilityHealthy ? 'fresh/complete' : 'incomplete/stale'} · last sync: ${out.freshness?.lastSuccessfulSyncAt || 'never'} · open findings: ${out.counts?.unresolved ?? out.counts?.unresolvedFindings ?? 'n/a'} · bound role: ${out.boundLogicalRoleKey || 'n/a'}`);
      console.log('Read-only observation; public release readiness and owner decisions require explicit review.');
    }
    return out.checks.auth === 'ok' ? 0 : 1;
  }
  if (command === 'watch') {
    const role = config.role || args.role || null;
    const projectId = await resolveProject(config);
    const interval = Math.max(5, Math.min(300, Number(args.interval || 15)));
    const once = args.once === true;
    const stored = (await loadCursors())[cursorKey(config, role, projectId)] || {};
    let since = args.since || (args['reset-cursor'] ? null : stored.cursor || null);
    let tail = !since;
    let etag = args['reset-cursor'] ? null : (stored.etag || null);
    const recover = async () => {
      const b = await opsBase(config);
      if (role) await http(config, `${b}/briefing/${encodeURIComponent(role)}?maxTokens=2500`);
      else await http(config, `${b}/release-readiness`);
      const headParams = new URLSearchParams({ tail: '1' }); if (role) headParams.set('role', role);
      const head = await http(config, `${b}/changes?${headParams}`);
      return { cursor: head.data?.cursor || null, etag: head.headers?.get('etag') || null };
    };
    const pollOnce = async () => {
      const base = await opsBase(config);
      const params = new URLSearchParams(); if (since) params.set('since', since); if (role) params.set('role', role); if (tail) params.set('tail', '1');
      const headers = etag && !tail ? { 'If-None-Match': etag } : {};
      const res = await http(config, `${base}/changes?${params}`, { headers });
      if (res.status === 304) return { noChanges: true, notModified: true };
      const data = res.data;
      etag = res.headers?.get('etag') || null;
      if (data.resyncRequired) {
        const recovered = await recover();
        since = recovered.cursor || since; tail = false; etag = recovered.etag;
        await saveCursor(cursorKey(config, role, projectId), { cursor: since, updatedAt: new Date().toISOString(), resyncRequired: true, resyncedAt: new Date().toISOString(), etag });
        const out = { ...data, recovered: true, cursor: since, resyncRequired: false };
        if (asJson) process.stdout.write(`${JSON.stringify(out)}\n`);
        else process.stdout.write(`[${new Date().toISOString()}] RESYNC REQUIRED (${data.reason || 'cursor invalid/expired'}); full snapshot refreshed, resuming from cursor ${since}\n`);
        return out;
      }
      since = data.cursor || since; tail = false;
      await saveCursor(cursorKey(config, role, projectId), { cursor: since, updatedAt: new Date().toISOString(), etag });
      if (asJson) process.stdout.write(`${JSON.stringify(data)}\n`);
      else if (data.noChanges) process.stdout.write(`[${new Date().toISOString()}] no relevant changes (cursor ${since})\n`);
      else process.stdout.write(`[${new Date().toISOString()}] ${data.entries.length} change(s)\n${data.entries.map((entry) => `- [${entry.kind}] ${entry.at} ${entry.subjectType || ''} ${entry.subjectId || ''}: ${String(entry.payload?.title || entry.payload?.eventKind || entry.payload?.entityType || '').replace(/\s+/g, ' ').slice(0, 180)}`).join('\n')}\n`);
      return data;
    };
    if (once) { await pollOnce(); return 0; }
    for (;;) {
      try { await pollOnce(); } catch (error) { process.stderr.write(`watch poll failed (will retry): ${error.message}\n`); }
      await sleep(interval * 1000);
    }
  }
  const base = await opsBase(config);
  const role = config.role || args.role || null;
  if (command === 'brief') {
    if (!role) throw new Error('Pass --role or set RIZZFORGE_ROLE (for example linux-coordinator). The server validates configured roles and device bindings.');
    const projectId = await resolveProject(config);
    let since = args['no-cursor'] ? null : (args.since || null);
    if (!args['no-cursor'] && !since) { const cursors = await loadCursors(); since = cursors[cursorKey(config, role, projectId)]?.cursor || null; }
    const params = new URLSearchParams();
    if (since) params.set('since', since);
    if (args['max-tokens']) params.set('maxTokens', args['max-tokens']);
    if (args['max-chars']) params.set('maxChars', args['max-chars']);
    if (!asJson) params.set('compact', '1');
    const res = await http(config, `${base}/briefing/${encodeURIComponent(role)}?${params}`);
    if (asJson) {
      console.log(JSON.stringify(res.data, null, 2));
      const nextCursor = res.data?.changes?.cursor || (res.data?.changes?.resyncRequired ? res.data?.changes?.snapshotCursor : null);
      if (nextCursor) await saveCursor(cursorKey(config, role, projectId), { cursor: nextCursor, updatedAt: new Date().toISOString(), etag: res.headers?.get('etag') || null });
    } else {
      console.log(res.data?.markdown || JSON.stringify(res.data, null, 2));
      const nextCursor = res.data?.changes?.cursor || (res.data?.changes?.resyncRequired ? res.data?.changes?.snapshotCursor : null);
      if (nextCursor) await saveCursor(cursorKey(config, role, projectId), { cursor: nextCursor, updatedAt: new Date().toISOString(), etag: res.headers?.get('etag') || null });
    }
    return 0;
  }
  if (command === 'coordinate') {
    const requestRole = config.role || args.role || null;
    if (!requestRole) throw new Error('Pass --role or set RIZZFORGE_ROLE (for example linux-coordinator).');
    const projectId = await resolveProject(config);
    let since = args['no-cursor'] ? null : (args.since || null);
    if (!args['no-cursor'] && !since) { const cursors = await loadCursors(); since = cursors[cursorKey(config, requestRole, projectId)]?.cursor || null; }
    const read = async (cursor) => {
      const params = new URLSearchParams({ role: requestRole });
      if (cursor) params.set('since', cursor);
      if (args['max-tokens']) params.set('maxTokens', args['max-tokens']);
      if (args['max-chars']) params.set('maxChars', args['max-chars']);
      if (args.focus) params.set('focus', args.focus);
      if (!asJson) params.set('compact', '1');
      return http(config, `${base}/coordinate?${params}`);
    };
    let res = await read(since);
    if (res.data?.changes?.resyncRequired) res = await read(null);
    const nextCursor = res.data?.changes?.cursor || null;
    if (nextCursor) await saveCursor(cursorKey(config, requestRole, projectId), { cursor: nextCursor, updatedAt: new Date().toISOString() });
    if (asJson) console.log(JSON.stringify(res.data, null, 2));
    else console.log(res.data?.markdown || JSON.stringify(res.data, null, 2));
    return 0;
  }
  if (command === 'complete') {
    const requestRole = config.role || args.role || null;
    const params = new URLSearchParams(); if (requestRole) params.set('role', requestRole);
    if (!asJson) params.set('compact', '1');
    const res = await http(config, `${base}/completeness?${params}`);
    if (asJson) console.log(JSON.stringify(res.data, null, 2));
    else console.log(completenessMarkdown(res.data));
    return 0;
  }
  if (command === 'sources') {
    const requestRole = config.role || args.role || null;
    const params = new URLSearchParams(); if (requestRole) params.set('role', requestRole);
    if (!asJson) params.set('compact', '1');
    const res = await http(config, `${base}/source-freshness?${params}`);
    if (asJson) console.log(JSON.stringify(res.data, null, 2));
    else console.log(sourcesMarkdown(res.data));
    return 0;
  }
  if (command === 'investigate') {
    const requestRole = config.role || args.role || null;
    const anchor = args._[1] || args.anchor || null;
    const question = args.question || args._.slice(1).join(' ') || null;
    const params = new URLSearchParams();
    if (requestRole) params.set('role', requestRole);
    if (anchor) params.set('anchor', anchor);
    if (question) params.set('question', question);
    if (args['max-targets']) params.set('maxTargets', args['max-targets']);
    if (args['max-seconds']) params.set('maxSeconds', args['max-seconds']);
    if (args['max-requests']) params.set('maxRequests', args['max-requests']);
    if (!asJson) params.set('compact', '1');
    let res;
    if (args.refresh || args.enqueue) {
      res = await http(config, `${base}/investigate?compact=${asJson ? '0' : '1'}`, { method: 'POST', body: { role: requestRole, anchor, question, enqueue: true, maxTargets: Number(args['max-targets']) || undefined, maxSeconds: Number(args['max-seconds']) || undefined, maxRequests: Number(args['max-requests']) || undefined } });
    } else {
      res = await http(config, `${base}/investigate?${params}`);
    }
    if (asJson) console.log(JSON.stringify(res.data, null, 2));
    else console.log(investigationMarkdown(res.data));
    return 0;
  }
  if (command === 'explain') {
    const target = args._[1] || args.target || null;
    const params = new URLSearchParams();
    if (target) params.set('target', target);
    if (args.list) params.set('list', '1');
    if (!asJson) params.set('format', 'markdown');
    const res = await http(config, `${base}/explain?${params}`, { headers: asJson ? {} : { Accept: 'text/markdown' } });
    if (asJson) console.log(JSON.stringify(res.data, null, 2));
    else console.log(res.data?.raw || res.data?.markdown || JSON.stringify(res.data, null, 2));
    return 0;
  }
  if (command === 'history-compare') {
    const params = new URLSearchParams();
    const mapping = {at: 'at', 'observed-before': 'observedBefore', 'source-revision': 'sourceRevision', 'compare-at': 'compareAt', 'compare-observed-before': 'compareObservedBefore', 'compare-source-revision': 'compareSourceRevision', limit: 'limit'};
    for (const [flag, key] of Object.entries(mapping)) if (args[flag]) params.set(key, String(args[flag]));
    if (!asJson) params.set('format', 'markdown');
    const res = await http(config, `${base}/history/compare?${params}`, { headers: asJson ? {} : { Accept: 'text/markdown' } });
    if (asJson) console.log(JSON.stringify(res.data, null, 2));
    else console.log(res.data?.raw || res.data?.markdown || JSON.stringify(res.data, null, 2));
    return 0;
  }
  const endpointMap = {
    changes: 'changes', ready: 'ready-work', handoffs: 'handoffs', verify: 'verification-needed',
    conflicts: 'conflicts', decisions: 'owner-decisions', readiness: 'release-readiness', health: 'coordination-health',
  };
  if (command === 'evidence') {
    const id = args._[1];
    if (!id) throw new Error('Usage: rizzforge evidence <id>');
    const params = new URLSearchParams();
    if (!asJson) { params.set('format', 'markdown'); }
    const res = await http(config, `${base}/evidence/${encodeURIComponent(id)}?${params}`, { headers: asJson ? {} : { Accept: 'text/markdown' } });
    if (asJson) console.log(JSON.stringify(res.data, null, 2));
    else console.log(res.data?.raw || res.data?.markdown || JSON.stringify(res.data, null, 2));
    return 0;
  }
  if (endpointMap[command]) {
    const endpoint = endpointMap[command];
    const projectId = await resolveProject(config);
    const params = new URLSearchParams();
    const requestRole = config.role || args.role || (['changes', 'conflicts'].includes(command) ? null : role);
    if (requestRole) params.set('role', requestRole);
    if (command === 'changes') {
      let since = args['reset-cursor'] ? null : (args.since || null);
      if (!since && !args['reset-cursor']) { const cursors = await loadCursors(); const stored = cursors[cursorKey(config, requestRole, projectId)] || {}; since = stored.cursor || null; }
      if (args['reset-cursor'] && !args.since) params.set('tail', '1');
      else if (since) params.set('since', since);
      if (args.limit) params.set('limit', args.limit);
    }
    if (command !== 'changes' && !asJson) params.set('format', 'markdown');
    const res = await http(config, `${base}/${endpoint}?${params}`, { headers: (command !== 'changes' && !asJson) ? { Accept: 'text/markdown' } : {} });
    if (command === 'changes' && res.data) {
      if (res.data.resyncRequired) {
        // Re-fetch a full snapshot before advancing the cursor; never silently skip events.
        if (requestRole) await http(config, `${base}/briefing/${encodeURIComponent(requestRole)}?maxTokens=2500`);
        else await http(config, `${base}/release-readiness`);
        const headParams = new URLSearchParams({ tail: '1' }); if (requestRole) headParams.set('role', requestRole);
        const head = await http(config, `${base}/changes?${headParams}`);
        const recoveredCursor = head.data?.cursor || res.data.cursor;
        await saveCursor(cursorKey(config, requestRole, projectId), { cursor: recoveredCursor, updatedAt: new Date().toISOString(), resyncRequired: true, resyncedAt: new Date().toISOString(), etag: head.headers?.get('etag') || null });
        const recovered = { ...res.data, recovered: true, cursor: recoveredCursor, resyncRequired: false };
        if (asJson) console.log(JSON.stringify(recovered, null, 2));
        else console.log(`RESYNC REQUIRED: ${res.data.reason}. Full snapshot refreshed before advancing cursor.\nNew cursor: ${recoveredCursor}`);
        return 0;
      }
      if (res.data.cursor) await saveCursor(cursorKey(config, requestRole, projectId), { cursor: res.data.cursor, updatedAt: new Date().toISOString(), etag: res.headers?.get('etag') || null });
      if (asJson) console.log(JSON.stringify(res.data, null, 2));
      else if (res.data.resyncRequired) console.log(`RESYNC REQUIRED: ${res.data.reason}. ${res.data.snapshotHint || ''}\nCursor: ${res.data.cursor}`);
      else if (res.data.noChanges) console.log(`No changes since cursor ${res.data.previousCursor || 'start'}. Cursor: ${res.data.cursor}`);
      else {
        console.log(`# Changes since ${res.data.previousCursor || 'start'}\nRevision ${res.data.revision?.slice(0, 12)} · cursor ${res.data.cursor}`);
        for (const entry of res.data.entries || []) console.log(`- [${entry.action || entry.kind}] ${entry.at} ${String(entry.whatChanged || entry.title || entry.subjectId || '').replace(/\s+/g, ' ').slice(0, 180)}${entry.requestedAction ? ` — ${String(entry.requestedAction).slice(0, 140)}` : ''}${entry.currentRevision ? ` @ ${String(entry.currentRevision).slice(0, 12)}` : ''}${entry.sourceUrl ? ` (${entry.sourceUrl})` : ''}`);
      }
      return 0;
    }
    if (asJson) console.log(JSON.stringify(res.data, null, 2));
    else {
      const text = typeof res.data === 'string' ? res.data : (res.data?.raw || res.data?.markdown || '');
      if (text) console.log(text); else console.log(JSON.stringify(res.data, null, 2));
    }
    return 0;
  }
  printHelp(); return 2;
}

function completenessMarkdown(data) {
  const lines = [`# Completeness — ${data.role || 'all'}`, '', `Status: ${data.overall?.status || 'unknown'} · safeToUse=${data.overall?.safeToUse === true} · critical omissions=${data.overall?.criticalOmissionsTotal ?? 0}`, ''];
  if (data.criticalOmissions?.length) {
    lines.push('## Critical omissions / gaps');
    for (const gap of data.criticalOmissions) lines.push(`- [${gap.severity}] ${gap.subjectType} ${gap.title}: ${gap.whatMissing || gap.why}${gap.sourceUrl ? ` (${gap.sourceUrl})` : ''}`);
  } else lines.push('No role-relevant critical omissions found.');
  if (data.sourceGaps?.length) {
    lines.push('', '## Source gaps');
    for (const gap of data.sourceGaps) lines.push(`- ${gap.source} status=${gap.status} state=${gap.upstreamChangeState} lastChecked=${gap.lastConditionalValidation || gap.lastSuccessfulRetrieval || gap.lastAttemptAt || 'never'}`);
  }
  lines.push('', 'Deterministic categorical completeness; no LLM inference, no inferred owner approval and no false release-ready conclusion.');
  return lines.join('\n');
}
function sourcesMarkdown(data) {
  const lines = [`# Source freshness — ${data.status || 'unknown'}`, '', `Revision: ${String(data.localSnapshotRevision || 'none').slice(0, 12)} · unprocessed evidence: ${data.unprocessedEvidenceCount ?? 0} · pending reconciliation: ${data.pendingReconciliation === true}`, `Local snapshot unchanged does not imply upstream unchanged. ${data.distinctions?.conditional304Meaning || ''}`, ''];
  for (const row of data.sources || []) {
    if (!row.required) continue;
    lines.push(`- ${row.sourceName || row.sourceType}: required=${row.required} status=${row.status} checkedRecently=${row.checkedRecently} lastCheck=${row.lastConditionalValidation || row.lastSuccessfulRetrieval || row.lastAttemptAt || 'never'} lastSuccess=${row.lastSuccessfulRetrieval || 'never'} pending=${row.pendingCoverage || 0} state=${row.upstreamChangeState}`);
  }
  return lines.join('\n');
}
function investigationMarkdown(data) {
  const plan = data.plan || data;
  const lines = [`# Investigation plan — ${plan.status || data.status || 'unknown'}`, '', `Role: ${plan.role || 'all'} · anchor: ${plan.anchor || '—'} · revision: ${String(plan.revision || data.revision || '').slice(0, 12)}`, `Queued: ${data.queued === true}${data.syncRequestId ? ` · sync request ${data.syncRequestId}` : ''}${data.reused ? ' (reused pending request)' : ''}`, ''];
  if (plan.localEvidence?.length) { lines.push('## Local evidence first'); for (const ev of plan.localEvidence.slice(0, 12)) lines.push(`- [${ev.kind}] ${ev.action || ''} ${ev.title || ev.id}${ev.result ? ` result=${ev.result}` : ''}${ev.sourceUrl ? ` (${ev.sourceUrl})` : ''}`); lines.push(''); }
  if (plan.targets?.length) { lines.push('## Bounded targeted read-only refresh targets'); for (const t of plan.targets) lines.push(`- ${t.kind || 'source'} ${t.sourceKey || ''}${t.commentId ? ` comment ${t.commentId}` : ''}: ${t.reason || ''}`); lines.push(''); }
  if (plan.limitations?.length) { lines.push('## Limitations'); for (const l of plan.limitations) lines.push(`- ${l.reason || l}`); lines.push(''); }
  if (plan.uncertainties?.length) { lines.push('## Remaining uncertainty'); for (const u of plan.uncertainties) lines.push(`- ${u}`); }
  return lines.join('\n');
}

main().then((code) => { if (typeof code === 'number') process.exitCode = code; }).catch((error) => { process.stderr.write(`rizzforge: ${error.message}\n`); process.exitCode = 1; });
