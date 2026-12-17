#!/usr/bin/env node
// Portable read-only RizzForge Operations CLI. It never dispatches agents,
// launches work, writes to GitHub, merges or approves anything.
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { renewDeviceToken } from './device-auth.mjs';

const VERSION = '0.1.0';
const COMMANDS = ['status', 'brief', 'changes', 'ready', 'handoffs', 'verify', 'conflicts', 'decisions', 'readiness', 'health', 'evidence', 'watch', 'doctor', 'help'];

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item.startsWith('--')) {
      const [key, inline] = item.slice(2).split('=');
      if (inline !== undefined) args[key] = inline;
      else if (['json', 'once', 'no-cursor', 'reset-cursor', 'markdown', 'insecure-loopback'].includes(key)) args[key] = true;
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

async function http(config, path, { method = 'GET', headers = {}, retries = 2 } = {}) {
  const requestHeaders = { Accept: 'application/json', ...headers };
  if (config.token) requestHeaders.Authorization = `Bearer ${config.token}`;
  let lastError;
  let renewed = false;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const res = await fetch(`${config.url}${path}`, { method, headers: requestHeaders, signal: controller.signal, redirect: 'error' });
      clearTimeout(timer);
      const text = await res.text();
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
  process.stdout.write(`rizzforge ${VERSION} — read-only operations intelligence CLI\n\nUsage:\n  rizzforge <command> [options]\n\nCommands:\n  status                 Connection, credential, project and freshness status\n  doctor                 Diagnostics (never prints credentials)\n  brief [--role R]       Role-specific briefing (Markdown; --json for structured JSON)\n  changes [--role R]     Durable-cursor change feed\n  ready [--role R]       Advisory work eligibility (READY/BLOCKED/...)\n  handoffs [--role R]    Incoming/outgoing handoffs and integration decisions\n  verify [--role R]      Verification needed, stale evidence and applicability\n  conflicts [--role R]   Conflicts/contradictions grouped as incidents\n  decisions [--role R]   Pending owner decisions and recorded directives\n  readiness              Release readiness (Desktop and independent Forge)\n  health                 Coordination health and deterministic metrics\n  evidence <id>          Evidence lookup by finding/verification/entity id\n  watch [--role R]       Bounded polling for relevant changes (no execution)\n\nOptions:\n  --url URL              Rizzforge base URL (env RIZZFORGE_URL)\n  --token-file PATH      Agent credential file (0600; env RIZZFORGE_TOKEN_FILE)
  --device-key-file PATH Protected device key for automatic short-lived token renewal\n  --project ID           Project id (env RIZZFORGE_PROJECT_ID; auto-discovered if single)\n  --role ROLE            Role key (env RIZZFORGE_ROLE/config)\n  --json                 Structured JSON output\n  --markdown             Markdown output (brief default)\n  --since CURSOR         Explicit durable change cursor\n  --no-cursor            Ignore locally stored cursor for brief\n  --reset-cursor         Restart change cursor from current head (explicit resync)\n  --max-tokens N         Briefing token target (critical obligations retained)\n  --max-chars N          Briefing character budget\n  --interval SEC         Watch poll interval (default 15)\n  --once                 Watch one poll only\n  --timeout-ms N         Request timeout (default 15000)\n\nRead-only boundary: no GitHub writes, merges, dispatch, assignment or approval authority. Agent statements never imply owner approval.\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] || 'help';
  if (command === 'help' || command === '--help' || command === '-h' || !COMMANDS.includes(command)) { printHelp(); return command === 'help' || command === '--help' ? 0 : 2; }
  const config = await loadConfig(args);
  const asJson = args.json === true;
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
    const interval = Math.max(5, Math.min(300, Number(args.interval || 15)));
    const once = args.once === true;
    let since = args.since || null;
    if (!since) { const cursors = await loadCursors(); since = args['reset-cursor'] ? null : (cursors[cursorKey(config, role, await resolveProject(config))]?.cursor || null); }
    const pollOnce = async () => {
      const base = await opsBase(config); const projectId = await resolveProject(config);
      const params = new URLSearchParams(); if (since) params.set('since', since); if (role) params.set('role', role);
      const res = await http(config, `${base}/changes?${params}`);
      const data = res.data;
      if (data.resyncRequired) {
        process.stdout.write(`${asJson ? JSON.stringify(data) : `RESYNC REQUIRED: ${data.reason || 'cursor invalid/expired'}. ${data.snapshotHint || ''}`}\n`);
        if (asJson) { /* caller decides */ }
        // Do not silently lose events: advance only to returned cursor after explicit resync notice (full sync snapshot available via brief/readiness).
        since = data.cursor || since;
        await saveCursor(cursorKey(config, role, projectId), { cursor: since, updatedAt: new Date().toISOString(), resyncRequired: true });
        return data;
      }
      since = data.cursor || since;
      await saveCursor(cursorKey(config, role, projectId), { cursor: since, updatedAt: new Date().toISOString() });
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
    if (!role) throw new Error('Pass --role or set RIZZFORGE_ROLE (e.g. linux-coordinator, windows-integrator, windows-verification, forge-plugin, forge-shared-interface, release-engineering, human-owner, advisory).');
    const projectId = await resolveProject(config);
    let since = args['no-cursor'] ? null : (args.since || null);
    if (!args['no-cursor'] && !since) { const cursors = await loadCursors(); since = cursors[cursorKey(config, role, projectId)]?.cursor || null; }
    const params = new URLSearchParams();
    if (since) params.set('since', since);
    if (args['max-tokens']) params.set('maxTokens', args['max-tokens']);
    if (args['max-chars']) params.set('maxChars', args['max-chars']);
    const res = await http(config, `${base}/briefing/${encodeURIComponent(role)}?${params}`);
    if (asJson) {
      console.log(JSON.stringify(res.data, null, 2));
      if (res.data?.changes?.cursor) await saveCursor(cursorKey(config, role, projectId), { cursor: res.data.changes.cursor, updatedAt: new Date().toISOString() });
    } else {
      console.log(res.data?.markdown || JSON.stringify(res.data, null, 2));
      if (res.data?.changes?.cursor) await saveCursor(cursorKey(config, role, projectId), { cursor: res.data.changes.cursor, updatedAt: new Date().toISOString() });
    }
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
      if (!since) { const cursors = await loadCursors(); since = cursors[cursorKey(config, requestRole, projectId)]?.cursor || null; }
      if (since) params.set('since', since);
      if (args.limit) params.set('limit', args.limit);
    }
    if (command !== 'changes' && !asJson) params.set('format', 'markdown');
    const res = await http(config, `${base}/${endpoint}?${params}`, { headers: (command !== 'changes' && !asJson) ? { Accept: 'text/markdown' } : {} });
    if (command === 'changes' && res.data) {
      if (res.data.cursor) await saveCursor(cursorKey(config, requestRole, projectId), { cursor: res.data.cursor, updatedAt: new Date().toISOString(), resyncRequired: res.data.resyncRequired === true });
      if (asJson) console.log(JSON.stringify(res.data, null, 2));
      else if (res.data.resyncRequired) console.log(`RESYNC REQUIRED: ${res.data.reason}. ${res.data.snapshotHint || ''}\nCursor: ${res.data.cursor}`);
      else if (res.data.noChanges) console.log(`No changes since cursor ${res.data.previousCursor || 'start'}. Cursor: ${res.data.cursor}`);
      else {
        console.log(`# Changes since ${res.data.previousCursor || 'start'}\nRevision ${res.data.revision?.slice(0, 12)} · cursor ${res.data.cursor}`);
        for (const entry of res.data.entries || []) console.log(`- [${entry.kind}] ${entry.at} ${entry.subjectType || ''} ${entry.subjectId || ''}: ${String(entry.payload?.title || entry.payload?.eventKind || entry.payload?.entityType || '').replace(/\s+/g, ' ').slice(0, 200)}`);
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

main().then((code) => { if (typeof code === 'number') process.exitCode = code; }).catch((error) => { process.stderr.write(`rizzforge: ${error.message}\n`); process.exitCode = 1; });
