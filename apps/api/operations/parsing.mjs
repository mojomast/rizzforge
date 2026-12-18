// Deterministic parsing helpers for observed operations. These functions never call
// a model and never execute text found in imported records. All external content
// is treated as untrusted data.

import { ownerRoleKey, primaryProductKey, productForText, productsForBranch, roleByKey } from './config.mjs';
import { truncate } from './evidence.mjs';

export const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'under', 'after', 'before',
  'are', 'was', 'were', 'will', 'has', 'have', 'had', 'not', 'but', 'its', 'their', 'they', 'you',
  'your', 'our', 'all', 'any', 'can', 'may', 'one', 'two', 'per', 'via', 'use', 'used', 'using',
  'agent', 'agents', 'verification', 'verify', 'verified', 'pending', 'in_progress', 'blocked',
  'open', 'closed', 'active', 'complete', 'completed', 'status', 'report', 'request', 'requested',
  'test', 'tests', 'testing', 'result', 'results', 'run', 'runs', 'running', 'work', 'task', 'tasks',
  'windows', 'linux', 'native', 'msvc', 'current', 'new', 'old', 'not', 'only', 'remaining',
  'ready', 'readiness', 'release', 'candidate', 'pin', 'pinned', 'revision', 'commit', 'branch', 'github',
  'pull', 'issue', 'comment', 'note', 'notes', 'plan', 'planning', 'project', 'product', 'team',
  'tool', 'tools', 'check', 'checks', 'checking', 'full', 'partial', 'scope', 'needs', 'need',
  'still', 'yet', 'has', 'does', 'did', 'not', 'non', 'pre', 'post', 'first', 'second', 'next',
]);

export function normalizeText(text) {
  return String(text ?? '').replace(/\r\n/g, '\n');
}

export function firstLine(text, max = 200) {
  const line = normalizeText(text).split('\n').find((value) => value.trim()) || '';
  return truncate(line.replace(/^#{1,6}\s*/, '').replace(/\*\*/g, '').trim(), max);
}

export function stripMarkdown(value) {
  return String(value ?? '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractUrls(text) {
  const found = [];
  const re = /https?:\/\/[^\s<>"')\]]+/g;
  let match;
  while ((match = re.exec(String(text ?? '')))) {
    const url = match[0].replace(/[.,;:]+$/, '');
    if (!/[?&](?:token|access_token|sig|signature)=/i.test(url) && !/presigned_proxy/i.test(url)) found.push(url);
  }
  return [...new Set(found)];
}

export function extractSessions(text) {
  const sessions = new Set();
  const re = /app\.devin\.ai\/sessions\/([0-9a-f]{16,64})/gi;
  let match;
  while ((match = re.exec(String(text ?? '')))) sessions.add(match[1].toLowerCase());
  return [...sessions];
}

export function extractFullShas(text) {
  const found = new Set();
  const re = /\b[0-9a-f]{40}\b/gi;
  let match;
  while ((match = re.exec(String(text ?? '')))) found.add(match[0].toLowerCase());
  return [...found];
}

export function createShaResolver(evidence, extraTexts = []) {
  const known = new Set();
  const add = (value) => {
    const text = String(value || '').toLowerCase();
    if (/^[0-9a-f]{40}$/.test(text)) known.add(text);
  };
  for (const branch of evidence.branches || []) add(branch.headSha);
  for (const commit of evidence.commits || []) {
    add(commit.sha);
    add(commit.treeSha);
    for (const parent of commit.parents || []) add(parent);
  }
  for (const pull of evidence.pulls || []) {
    add(pull.headSha); add(pull.baseSha); add(pull.mergeCommitSha);
  }
  for (const tag of evidence.tags || []) add(tag.commitSha);
  const texts = [
    ...(evidence.pulls || []).map((pull) => pull.body),
    ...(evidence.comments || []).map((comment) => comment.body),
    ...(evidence.documents || []).map((doc) => doc.content),
    ...extraTexts,
  ];
  for (const text of texts) for (const sha of extractFullShas(text)) known.add(sha);
  const sorted = [...known].sort();
  const branchesByName = new Map((evidence.branches || []).map((branch) => [branch.name, branch]));
  function resolve(value) {
    if (typeof value !== 'string') return null;
    const candidate = value.trim().toLowerCase();
    if (/^[0-9a-f]{40}$/.test(candidate)) return candidate;
    if (!/^[0-9a-f]{7,39}$/.test(candidate)) return null;
    const matches = sorted.filter((sha) => sha.startsWith(candidate));
    return matches.length === 1 ? matches[0] : null;
  }
  function resolvePrefixes(text) {
    const values = [];
    const re = /(?<![0-9a-f])([0-9a-f]{7,12})(?![0-9a-f])/gi;
    let match;
    while ((match = re.exec(String(text ?? '')))) {
      const resolved = resolve(match[1]);
      if (resolved && !values.includes(resolved)) values.push(resolved);
    }
    return values;
  }
  return { known: sorted, resolve, resolvePrefixes, branchesByName };
}

export function branchNameFromText(text) {
  const re = /\b(?:task|preview|plan|docs|devin|integration)\/[A-Za-z0-9][A-Za-z0-9._/-]{2,120}/g;
  const found = [];
  let match;
  while ((match = re.exec(String(text ?? '')))) {
    const value = match[0].replace(/[.,;:)]+$/, '');
    if (!found.includes(value)) found.push(value);
  }
  return found;
}

function patternsFrom(config, path, fallback = []) {
  const value = path.reduce((current, key) => current && typeof current === 'object' ? current[key] : undefined, config);
  const list = Array.isArray(value) ? value : fallback;
  return list.map((pattern) => { try { return new RegExp(pattern, 'i'); } catch { return null; } }).filter(Boolean);
}

function roleLabels(role) {
  const labels = [role.key, role.key.replace(/-/g, ' '), role.name, ...(role.aliases || [])].filter(Boolean).map((label) => String(label).toLowerCase());
  for (const match of String(role.name || '').matchAll(/\(([^)]+)\)/g)) labels.push(match[1].toLowerCase());
  const stripped = String(role.name || '').toLowerCase().replace(/\bagent\b/g, '').replace(/\s+/g, ' ').trim();
  if (stripped) labels.push(stripped);
  return [...new Set(labels.filter((label) => label.length >= 4))];
}

function mentionedRoleKeys(config, text) {
  if (!config?.roles) return [];
  const lower = String(text || '').toLowerCase();
  return config.roles.map((role) => ({
    key: role.key,
    score: roleLabels(role).reduce((sum, label) => sum + (lower.includes(label) ? Math.max(1, label.length) : 0), 0),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).map((item) => item.key);
}

const roleRuleCache = new WeakMap();
function compiledRoleRules(config) {
  if (roleRuleCache.has(config)) return roleRuleCache.get(config);
  const compiled = [];
  for (const role of config.roles) {
    for (const rule of role.signatureRules || []) {
      compiled.push({
        roleKey: role.key,
        regex: new RegExp(rule.pattern, 'i'),
        weight: Number(rule.weight) || 3,
        scope: rule.scope === 'any' ? 'any' : 'head',
      });
    }
  }
  roleRuleCache.set(config, compiled);
  return compiled;
}

export function matchRoleBySignature(config, text, authorLogin) {
  const value = normalizeText(text);
  const head = value.slice(0, 900).trimStart();
  const full = value.slice(0, 16000);
  const scores = new Map();
  const rules = compiledRoleRules(config);
  for (const rule of rules) {
    const target = rule.scope === 'head' ? head : full;
    rule.regex.lastIndex = 0;
    if (!rule.regex.test(target)) continue;
    const current = scores.get(rule.roleKey) || { score: 0, head: 0, any: 0, bestScope: null, bestWeight: 0 };
    current.score += rule.weight;
    if (rule.scope === 'head') current.head += rule.weight;
    else current.any += rule.weight;
    if (rule.weight > current.bestWeight || (rule.weight === current.bestWeight && rule.scope === 'head')) {
      current.bestWeight = rule.weight;
      current.bestScope = rule.scope;
    }
    scores.set(rule.roleKey, current);
  }
  const ranked = [...scores.entries()].map(([roleKey, value]) => ({ roleKey, ...value }))
    .sort((a, b) => b.score - a.score || b.head - a.head || a.roleKey.localeCompare(b.roleKey));
  if (!ranked.length || ranked[0].score < 4) return { roleKey: null, confidence: 'unknown', score: 0, candidates: ranked.slice(0, 3), rationale: 'no role signature matched' };
  const top = ranked[0];
  const second = ranked[1] || null;
  if (second && second.score >= 6 && second.score >= top.score * 0.72 && top.roleKey !== second.roleKey) {
    return {
      roleKey: null, confidence: 'conflicting', score: top.score, candidates: ranked.slice(0, 3),
      rationale: `conflicting role signatures (${top.roleKey} ${top.score} vs ${second.roleKey} ${second.score})`,
    };
  }
  const role = config.roles.find((item) => item.key === top.roleKey);
  const loginMatches = Boolean(authorLogin && role?.githubLogins?.includes(authorLogin));
  let confidence;
  if ((top.bestWeight >= 8 || top.head >= 8) && top.score >= 8) confidence = loginMatches ? 'confirmed' : 'strongly_inferred';
  else if (top.score >= 6) confidence = 'strongly_inferred';
  else confidence = 'tentative';
  const basis = top.bestScope === 'head' ? 'explicit heading or self-identification' : 'explicit role signature';
  const shared = role?.sharedLogin ? `; GitHub account @${authorLogin || 'unknown'} is shared across roles` : '';
  return {
    roleKey: top.roleKey,
    confidence,
    score: top.score,
    candidates: ranked.slice(0, 3),
    rationale: `${basis} (${top.roleKey}, score ${top.score})${shared}`,
    loginMatches,
  };
}

export function tokenSet(text) {
  const tokens = new Set();
  const raw = String(text ?? '').toLowerCase();
  for (const match of raw.matchAll(/\b\d+\/\d+\b/g)) tokens.add(match[0]);
  for (const match of raw.matchAll(/\b[a-z0-9][a-z0-9_-]{2,}\b/g)) {
    for (const part of match[0].split(/[_-]+/)) {
      if (part.length >= 3 && !STOPWORDS.has(part) && !/^\d+$/.test(part)) tokens.add(part);
    }
  }
  return tokens;
}

export function topicOverlap(a, b) {
  const left = a instanceof Set ? a : tokenSet(a);
  const right = b instanceof Set ? b : tokenSet(b);
  const shared = [];
  for (const token of left) if (right.has(token)) shared.push(token);
  return shared;
}

export function tokenOverlapCount(a, b) {
  return topicOverlap(a, b).length;
}

export function parseTableBlocks(markdown) {
  const lines = normalizeText(markdown).split('\n');
  const blocks = [];
  let current = null;
  const splitRow = (line) => {
    const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
    const cells = [];
    let cell = '';
    let escaped = false;
    for (const char of trimmed) {
      if (escaped) { cell += char; escaped = false; continue; }
      if (char === '\\') { escaped = true; continue; }
      if (char === '|') { cells.push(cell.trim()); cell = ''; continue; }
      cell += char;
    }
    cells.push(cell.trim());
    return cells;
  };
  const isSeparator = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (!current) {
        const next = lines[index + 1];
        if (next && isSeparator(next)) {
          current = { headers: splitRow(line).map((cell) => stripMarkdown(cell).toLowerCase()), rows: [], startLine: index + 1 };
          index += 1;
        }
      } else if (isSeparator(line)) {
        // separator within existing block (should be consumed at header)
      } else {
        const cells = splitRow(line);
        current.rows.push({ cells, rawCells: cells, line: index + 1 });
      }
    } else if (current) {
      blocks.push(current);
      current = null;
    }
  }
  if (current) blocks.push(current);
  return blocks;
}

export function columnIndex(headers, patterns) {
  for (const pattern of patterns) {
    const index = headers.findIndex((header) => pattern.test(header));
    if (index >= 0) return index;
  }
  return -1;
}

function countMatches(regex, text) {
  const matches = [...String(text ?? '').matchAll(regex)];
  return matches;
}

export function parseCounts(text) {
  const value = normalizeText(text);
  const num = (textValue) => Number(String(textValue).replace(/,/g, ''));
  let passed = null, failed = null, ignored = null, total = null, unexecuted = null;
  const pair = /(\d[\d,]*)\s*\/\s*(\d[\d,]*)`?\s+(?:Windows\s+)?(?:MSVC\s+)?(?:native\s+)?(?:tests?\s+|cases?\s+)?passed/gi;
  for (const match of countMatches(pair, value)) {
    const p = num(match[1]), t = num(match[2]);
    if (total === null || t > total || (t === total && p > passed)) { passed = p; total = t; }
  }
  const ratioTests = /(\d[\d,]*)\s*\/\s*(\d[\d,]*)`?\s+tests?\b/gi;
  for (const match of countMatches(ratioTests, value)) {
    const p = num(match[1]), t = num(match[2]);
    if (t > 0 && t <= 100000 && (total === null || t >= total)) { passed = p; total = t; }
  }
  for (const match of countMatches(/(\d[\d,]*)\s+passed;\s*(\d[\d,]*)\s+failed;\s*(\d[\d,]*)\s+ignored/gi, value)) {
    passed = Math.max(passed ?? 0, num(match[1]));
    failed = num(match[2]);
    ignored = num(match[3]);
    total = passed + failed + ignored;
  }
  for (const match of countMatches(/(\d[\d,]*)\s+passed;\s*(\d[\d,]*)\s+failed(?!;\s*\d[\d,]*\s+ignored)/gi, value)) {
    if (passed === null) { passed = num(match[1]); failed = num(match[2]); total = passed + failed + (ignored ?? 0); }
  }
  for (const match of countMatches(/(\d[\d,]*)\s+passed,\s*(\d[\d,]*)\s+failed,\s*(\d[\d,]*)\s+ignored/gi, value)) {
    passed = num(match[1]); failed = num(match[2]); ignored = num(match[3]); total = passed + failed + ignored;
  }
  if (passed === null) {
    const bare = [...value.matchAll(/(?<![\/\d])(\d[\d,]*)\s+passed(?![;,\s]*\d[\d,]*\s+failed)/gi)].map((m) => num(m[1]));
    if (bare.length) passed = Math.max(...bare);
  }
  if (failed === null) {
    const failedMatch = /\b(\d[\d,]*)\s+failed\b/i.exec(value);
    if (failedMatch && !/^0 failed$/i.test(failedMatch[0])) failed = num(failedMatch[1]);
    else if (/0 failed/i.test(value)) failed = 0;
  }
  for (const match of countMatches(/(\d+)\s+(?:Linux-only |runtime |host |GUI )?tests?\s+(?:remain\s+|are\s+)?(?:uncompiled|unexecuted|not compiled|not run|did not run)/gi, value)) {
    unexecuted = Math.max(unexecuted ?? 0, Number(match[1]));
  }
  for (const match of countMatches(/(?:only\s+\*\*)?(\d+)\s*\/\s*(\d+)\*\*\s+tests?\s+compile and execute/gi, value)) {
    unexecuted = Number(match[2]) - Number(match[1]);
  }
  for (const match of countMatches(/(\d+)\s+(?:Linux-only\s+)?`?tests?`?\s+(?:remain\s+)?unexecuted/gi, value)) {
    unexecuted = Math.max(unexecuted ?? 0, Number(match[1]));
  }
  const compileFailure = /compile failure|does not compile|could not compile|\bE0308\b/i.test(value) && !/\b0\s+E0308|PASS with Test-Reporting|fixed at/i.test(value);
  if (compileFailure && /zero tests|0 tests executed|does not compile/i.test(value)) {
    passed = 0; failed = null; total = 0;
  }
  if (total === null && passed !== null) total = passed + (failed ?? 0) + (ignored ?? 0) + (unexecuted ?? 0);
  return { passed, failed, ignored, total, unexecuted, compileFailure, zeroTests: compileFailure && (passed === 0 || /zero tests/i.test(value)) };
}

function cleanLine(value) {
  return stripMarkdown(String(value ?? '').replace(/^[-*]\s+/, '').replace(/^\d+\.\s+/, '')).trim();
}

export function extractLimitations(text) {
  const lines = normalizeText(text).split('\n');
  const found = [];
  const add = (value) => {
    const cleaned = cleanLine(value);
    if (cleaned.length < 12 || cleaned.length > 600) return;
    if (/^https?:\/\//.test(cleaned)) return;
    if (!found.some((item) => item.toLowerCase() === cleaned.toLowerCase())) found.push(truncate(cleaned, 360));
  };
  const limitationSection = /^(?:#{1,5}\s*)?(?:\*\*)?(?:Unexecuted|Scoped-Out|Remaining unexecuted|Remaining manual|Delegated|Not yet claimed|Not done|Not yet done|Known limits|Coverage Boundary|Scope Boundary|Remaining manual checks|Scoped-out)/i;
  const stops = /^(?:#{1,5}\s+|\*\*[A-Z][^*]{2,60}\*\*$)/;
  let inSection = false;
  let sectionLevel = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (limitationSection.test(trimmed)) {
      inSection = true; sectionLevel = /^#{1,5}\s/.test(trimmed) ? (trimmed.match(/^#+/) || [''])[0].length : 0;
      const remainder = trimmed.replace(/^#{1,5}\s*/, '').replace(/^\*\*|\*\*$/g, '').replace(/^[^:]+:\s*/, '').trim();
      if (remainder && remainder.length > 20 && !/^(?:Unexecuted|Delegated)/i.test(remainder)) add(remainder);
      continue;
    }
    if (inSection) {
      if (/^#{1,5}\s/.test(trimmed) && sectionLevel > 0 && (trimmed.match(/^#+/) || [''])[0].length <= sectionLevel) { inSection = false; continue; }
      if (stops.test(trimmed) && sectionLevel === 0 && /^\*\*[A-Z]/.test(trimmed)) { inSection = false; continue; }
      if (/^\|/.test(trimmed) || /^```/.test(trimmed)) continue;
      if (/^-{3,}$/.test(trimmed)) continue;
      add(trimmed);
      continue;
    }
    if (/(?:not run|not executed|unexecuted|uncompiled|delegated|not installed|skipped|remain open|remain unexecuted|not exercised|not verified|cannot run|not yet claimed|not done|manual|headless|scoped-out|scoped out|does not cover|not repeated|no physical|no hardware|without physical)/i.test(trimmed) &&
        !/^\|/.test(trimmed) && trimmed.length < 600) {
      for (const sentence of cleanLine(trimmed).split(/(?<=[.!?])\s+/)) {
        if (/(?:not run|not executed|unexecuted|uncompiled|delegated|not installed|skipped|remain open|remain unexecuted|not exercised|not verified|cannot run|not yet claimed|not done|manual|headless|scoped-out|scoped out|does not cover|not repeated|no physical|no hardware|without physical)/i.test(sentence)) add(sentence);
      }
    }
  }
  return found.slice(0, 18);
}

export function parseVerificationText(text, context = {}) {
  const value = normalizeText(text);
  const config = context.config || null;
  const verificationConfig = config?.conventions?.verification || {};
  const heading = firstLine(value, 240);
  const statusLine = value.split('\n').find((line) => /Verification Status\s*:/i.test(line));
  const resultSourceLine = value.split('\n').find((line) => /\*\*Result:\*\*/i.test(line));
  const statusText = statusLine
    ? statusLine.replace(/\*/g, '').replace(/^.*?Verification Status\s*:\s*/i, '').trim()
    : resultSourceLine ? resultSourceLine.replace(/\*/g, '').replace(/^.*?Result\s*:\s*/i, '').trim() : '';
  const counts = parseCounts(value);
  let result = 'unknown';
  const opening = value.slice(0, 700);
  const explicitFailure = new RegExp([
    'compile failure', 'does not compile', 'could not compile', '0 tests executed', 'zero tests executed',
    '\\b\\d+\\s*[×x]\\s*E0308\\b', '^\\s*#{1,4}\\s*[^\\n]*\\b(?:FAIL|FAILED)\\b',
  ].join('|'), 'i').test(`${opening}\n${statusText}`) && !/PASS with Test-Reporting|Finding Resolved|\bfixed at\b/i.test(`${opening}\n${statusText}`);
  const passScope = /Validation actually run|Checks actually run/i.test(value) ? value : `${statusText}\n${opening}`;
  const explicitPass = /\b(?:PASS|passed|SUCCESS|complete|COMPLETE|all green|exited?\s*`?0`?|exit 0|ALL PASSED|Finding Resolved)\b/i.test(passScope)
    || /(?:^|\n)\s*\|[^\n]*\|\s*PASS\s*\|/.test(value);
  const mixedFailures = (counts.failed ?? 0) > 0 && (counts.passed ?? 0) > 0;
  const explicitStatus = statusText || '';
  if (explicitStatus && /\bPASS\b|passed|SUCCESS/i.test(explicitStatus) && !/FAIL/i.test(explicitStatus)) result = 'passed';
  else if (explicitStatus && /FAIL|FAILED/i.test(explicitStatus)) result = counts.passed ? 'partial' : 'failed';
  else if (explicitFailure) result = 'failed';
  else if (mixedFailures) result = 'partial';
  else if (explicitPass) result = 'passed';
  else if ((counts.failed ?? 0) > 0) result = 'failed';
  else if (/\bFAIL\b|\bfailed\b/i.test(value) && /(?:\d[\d,]*\s+failed|FAIL\s*[—(])/i.test(value)) result = 'partial';
  else if (/blocked|not run|not_run/i.test(statusText)) result = 'blocked';

  // Scope / platform / toolchain hints.
  const scopeLine = /\*\*Scope:\*\*\s*([^\n]+)/i.exec(value)?.[1] || /^Scope:\s*([^\n]+)/im.exec(value)?.[1] || null;
  const osLine = /\*\*OS:\*\*\s*([^\n]+)/i.exec(value)?.[1] || /^OS:\s*([^\n]+)/im.exec(value)?.[1] || null;
  const hardwareLine = /\*\*Hardware:\*\*\s*([^\n]+)/i.exec(value)?.[1] || /^Hardware:\s*([^\n]+)/im.exec(value)?.[1] || null;
  const toolchainLine = /\*\*Toolchain:\*\*\s*([^\n]+)/i.exec(value)?.[1] || /^Toolchain:\s*([^\n]+)/im.exec(value)?.[1] || null;

  const headingSaysWindows = /windows verification|windows live-bundle|windows msvc|scoped windows|windows native verification|windows cloud-vm|windows `?pluginval`?|windows retest|windows verification report/i.test(heading);
  const windowsSignals = /windows server|windows 11|msvc|x86_64-pc-windows|cl\.exe|win64|windows x64/i.test(value);
  const linuxSignals = /x86_64-unknown-linux|ubuntu|linux\/x86_64|linux x86_64|FORGE_PLUGINVAL=\/|\/tmp\/pluginval|\(linux/i.test(value);
  let platform = context.platform || null;
  const roleInfo = roleByKey(config, context.roleKey);
  const roleImpliesWindows = Boolean(roleInfo && /windows/i.test(`${roleInfo.name || ''} ${roleInfo.environment || ''} ${(roleInfo.platforms || []).join(' ')}`));
  if (!platform) {
    if (headingSaysWindows || roleImpliesWindows) platform = 'windows';
    else if (windowsSignals && !linuxSignals) platform = 'windows';
    else if (linuxSignals && !/windows verification report/i.test(heading)) platform = 'linux';
    else platform = 'unspecified';
  }
  let toolchain = null;
  if (roleImpliesWindows || platform === 'windows') {
    const msvc = /MSVC\s*([0-9.]+)?|cl\.exe\s*[0-9.]+|x86_64-pc-windows-msvc|Microsoft Windows Server [^\n,|]+/i.exec(value);
    if (msvc) toolchain = truncate(msvc[0], 160);
  }
  if (!toolchain && /rustc\s+[0-9.]+/i.test(value)) toolchain = truncate(/rustc\s+[0-9.]+(?:\s*\([^)]*\))?/i.exec(value)[0], 160);

  const limitations = extractLimitations(value);
  const preCandidate = /Pre-Candidate|pre-candidate/i.test(`${heading}\n${value}`) && /NOT release-candidate verification|not release.candidate verification/i.test(value);
  if (preCandidate) {
    const note = 'Pre-candidate verification evidence only — not release-candidate verification.';
    if (!limitations.some((line) => /pre-candidate/i.test(line))) limitations.unshift(note);
  }
  const failureClassifications = [];
  const addFailure = (textValue, classification) => {
    const cleaned = truncate(cleanLine(textValue), 280);
    if (cleaned.length < 12 || failureClassifications.some((item) => item.text === cleaned)) return;
    failureClassifications.push({ text: cleaned, classification });
  };
  const valueLines = value.split('\n');
  for (const line of valueLines) {
    if (!/FAIL|failed|ModuleNotFoundError|infrastructure|not a product defect|environment prerequisite|candidate assembly|lockfile defect/i.test(line)) continue;
    if (/not a product defect|infrastructure|WARP|toolchain|environment prerequisite|cloud VM environment|ModuleNotFoundError/i.test(line) && !/candidate assembly\/lockfile defect/i.test(line)) {
      addFailure(line, 'infrastructure_environment');
    } else if (/candidate assembly|lockfile defect|candidate defect|product defect/i.test(line)) {
      addFailure(line, 'candidate_defect');
    } else if (/(?:FAIL|failed)\b/i.test(line)) {
      addFailure(line, /hardware|gpu|warp|pillow|python/i.test(line) ? 'infrastructure_environment' : 'unclassified');
    }
  }
  const physicalText = /physical|wasapi|hardware|real device|device switching|real-speaker/i.test(value);
  const physicalUnverified = physicalText && /(?:not run|not executed|unexecuted|cannot run|delegated|remain|no physical|no real audio hardware|not exercised|not verified|outstanding|deferred)/i.test(value);
  const physicalAudio = physicalText ? (physicalUnverified ? false : (/passed|verified|complete|green/i.test(value) ? true : null)) : null;

  const resolvedPatterns = patternsFrom(config, ['conventions', 'verification', 'reportingDefect', 'resolvedPatterns'], [/Finding Resolved/i, /reporting defect[^\n]{0,160}corrected/i, /no longer emit/i]);
  const resolvedContextPatterns = patternsFrom(config, ['conventions', 'verification', 'reportingDefect', 'resolvedContextPatterns'], [/parity/i, /reporting defect/i, /coverage/i]);
  const defectPatterns = patternsFrom(config, ['conventions', 'verification', 'reportingDefect', 'defectPatterns'], [/test[- ]reporting finding/i, /coverage[^\n]{0,40}defect/i, /reporting defect/i, /overstates[^\n]{0,40}coverage/i]);
  const scopePatterns = patternsFrom(config, ['conventions', 'verification', 'reportingDefect', 'scopePatterns'], [/linux-only/i, /cfg\(target_os\s*=\s*"linux"\)/i, /linux[^\n]{0,20}gated/i, /parity-report/i, /coverage[^\n]{0,40}(?:mismatch|overstat)/i]);
  const resolvesReportingDefect = resolvedPatterns.some((pattern) => pattern.test(value)) && resolvedContextPatterns.some((pattern) => pattern.test(value));
  const scopeDefect = !resolvesReportingDefect && defectPatterns.some((pattern) => pattern.test(value)) && scopePatterns.some((pattern) => pattern.test(value));

  // Commands and outcomes.
  const commandPatterns = patternsFrom(config, ['conventions', 'verification', 'commandPatterns'], [/\b(?:cargo|python3?|powershell|bash|sh|node|npm|pnpm|yarn|dotnet|go|make|cmake|ctest|pytest|pluginval|git)\b/i, /scripts\/|\.[a-z0-9]+\s+--/i]);
  const looksLikeCommand = (line) => commandPatterns.some((pattern) => pattern.test(line));
  const commands = [];
  for (const line of value.split('\n')) {
    if (!/^\s*\|/.test(line)) continue;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
    if (cells.length < 3 || /^[-: ]+$/.test(cells[0])) continue;
    if (!looksLikeCommand(line)) continue;
    const command = truncate(stripMarkdown(cells.find((cell) => /`/.test(cell)) || cells[1] || cells[0]), 260);
    const exit = cells.find((cell) => /^\s*`?\d+`?\s*$/.test(cell))?.replace(/`/g, '').trim() ?? null;
    const outcome = truncate(stripMarkdown(cells.slice(-1)[0] || ''), 240);
    if (command && !commands.some((item) => item.command === command)) commands.push({ command, exit, outcome });
  }
  for (const match of value.matchAll(/```(?:powershell|sh|bash)?\n([\s\S]*?)```/g)) {
    for (const line of match[1].split('\n')) {
      if (looksLikeCommand(line) && /\s/.test(line.trim())) {
        const command = truncate(line.trim(), 240);
        if (command && !commands.some((item) => item.command === command)) commands.push({ command, exit: null, outcome: null });
      }
    }
  }

  const artifacts = [];
  for (const match of value.matchAll(/\b([a-f0-9]{64})\b/gi)) {
    const before = value.slice(Math.max(0, match.index - 120), match.index);
    if (!/sha-?256|checksum|manifest|\.wav|\.dll|\.json|\.zip|\.exe|\.log/i.test(before)) continue;
    const label = truncate(cleanLine(before.split(/\n/).slice(-1)[0]).replace(/[-:]+$/, ''), 120);
    if (!artifacts.some((item) => item.sha256 === match[1].toLowerCase())) artifacts.push({ label: label || 'artifact', sha256: match[1].toLowerCase() });
    if (artifacts.length >= 12) break;
  }

  // Revision context around full commit SHAs.
  const shaMatches = [...value.matchAll(/\b[0-9a-f]{40}\b/gi)].map((match) => {
    const before = value.slice(Math.max(0, match.index - 140), match.index);
    const after = value.slice(match.index + 40, match.index + 100);
    return { sha: match[0].toLowerCase(), before, after };
  });
  const labelled = [];
  let treeSha = null;
  let integrationCommit = null;
  let baselineParent = null;
  let pluginPin = null;
  let primaryRevision = null;
  const addLabelled = (label, sha) => {
    if (!sha) return;
    if (!labelled.some((item) => item.sha === sha && item.label === label)) labelled.push({ label, sha });
  };
  for (const item of shaMatches) {
    const contextText = `${item.before} ${item.after}`;
    if (/Resulting Git Tree|tree\s*[:=]?\s*`?$/i.test(item.before.slice(-60)) || /^\s*`?\s*\(\*\*exact match\*\*/.test(item.after) && /Git Tree/i.test(item.before)) {
      treeSha = item.sha; addLabelled('Resulting Git Tree', item.sha); continue;
    }
    if (/Disposable merge commit|merge commit/i.test(item.before.slice(-80))) { integrationCommit = item.sha; addLabelled('Disposable merge commit', item.sha); continue; }
    if (/Baseline parent|Parent 1|first parent/i.test(item.before.slice(-80))) { baselineParent = item.sha; addLabelled('Baseline parent', item.sha); continue; }
    if (/(?:Plugin pin|Parent 2|second parent)/i.test(item.before.slice(-140))) { pluginPin = item.sha; addLabelled('Plugin pin', item.sha); continue; }
    const tail = item.before.slice(-160);
    const branchAtEnd = branchNameFromText(tail).filter((branch) => new RegExp(branch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*`?\\s*(?:@|at)?\\s*`?$', 'i').test(tail)).at(-1) || null;
    if (branchAtEnd) {
      addLabelled(`branch ${branchAtEnd}`, item.sha);
      if (!primaryRevision) primaryRevision = item.sha;
      continue;
    }
    if (/Commit:|Pin validated by script|ready at|resolved at|at\s+`?$|Exact Revision|Exact Pin|Pin Verified|verified revision|pin\s+`?$/i.test(item.before.slice(-100))) {
      addLabelled('commit', item.sha);
      if (!primaryRevision) primaryRevision = item.sha;
      continue;
    }
    addLabelled('mentioned', item.sha);
  }
  if (!primaryRevision) primaryRevision = pluginPin || shaMatches.find((item) => !/mention/i.test(item.before))?.sha || null;
  if (!primaryRevision && shaMatches.length === 1) primaryRevision = shaMatches[0].sha;
  if (/tree\s+`?([0-9a-f]{40})`?/i.test(value) || /(?:Resulting |Git )?Tree:?\*{0,2}\s*`?([0-9a-f]{40})`?/i.test(value)) {
    const match = /(?:Resulting |Git )?Tree:?\*{0,2}\s*`?([0-9a-f]{40})`?/i.exec(value) || /tree\s+`?([0-9a-f]{40})`?/i.exec(value);
    if (match) { treeSha = match[1].toLowerCase(); addLabelled('Git Tree', treeSha); }
  }
  const mergeParents = [];
  if (baselineParent) mergeParents.push(baselineParent);
  if (pluginPin) mergeParents.push(pluginPin);
  if (!primaryRevision && mergeParents.length) primaryRevision = pluginPin || baselineParent;
  const branches = branchNameFromText(value);
  let primaryBranch = context.branch || null;
  if (!primaryBranch) {
    const near = primaryRevision ? value.slice(Math.max(0, value.indexOf(primaryRevision) - 140), value.indexOf(primaryRevision) + 80) : '';
    primaryBranch = branchNameFromText(near)[0] || branches[0] || context.pullHeadRef || null;
  }

  const countLabel = counts.passed !== null && counts.total !== null ? `${counts.passed}/${counts.total}` : (counts.passed !== null ? `${counts.passed} passed` : null);
  const summaryBits = [result.toUpperCase(), platform !== 'unspecified' ? platform : null, countLabel, counts.zeroTests ? '0 executed' : null].filter(Boolean);

  return {
    title: heading || context.title || 'Verification evidence',
    summary: truncate(summaryBits.join(' · ') || heading, 240),
    result,
    statusText: truncate(statusText, 160),
    platform,
    os: osLine ? truncate(cleanLine(osLine), 220) : null,
    hardware: hardwareLine ? truncate(cleanLine(hardwareLine), 220) : null,
    toolchain: toolchainLine ? truncate(cleanLine(toolchainLine), 220) : toolchain,
    scope: scopeLine ? truncate(cleanLine(scopeLine), 500) : null,
    limitations,
    physicalAudio,
    counts,
    commands,
    artifacts,
    revisions: {
      primaryRevision,
      primaryBranch,
      branches,
      mergeParents,
      integrationCommit,
      treeSha,
      labels: labelled,
    },
    scopeDefect,
    resolvesReportingDefect,
    findingResolved: /Finding Resolved/i.test(value),
    preCandidate,
    releaseCandidateVerification: /release[- ]candidate verification|exact[- ]candidate gate/i.test(value),
    failureClassifications,
    searchText: truncate(value, 20000),
    excerpt: truncate(value, 2500),
  };
}

export function splitVerificationChunks(text) {
  const value = normalizeText(text);
  const headingMatch = /^#{1,3}\s+([^\n]+)/.exec(value.trimStart());
  const header = headingMatch ? headingMatch[0] : firstLine(value, 180);
  const positions = [];
  const re = /^###\s+\d+\.\s+/gm;
  let match;
  while ((match = re.exec(value))) {
    if (match.index > 0) positions.push(match.index);
  }
  if (positions.length >= 1) {
    const firstSection = positions[0];
    const prelude = firstSection > 0 ? value.slice(0, firstSection).replace(/\n-{3,}\s*$/g, '').trim() : header;
    const cuts = [...positions, value.length];
    const chunks = [];
    for (let i = 0; i < cuts.length - 1; i += 1) {
      let section = value.slice(cuts[i], cuts[i + 1]).replace(/\n-{3,}\s*$/g, '').trim();
      if (!/^#{1,3}\s+/.test(section) || section.length < 80) continue;
      // Keep the report prelude (scope/revision metadata) with each section while
      // letting the section heading lead the extracted title.
      const withPrelude = prelude && !section.includes('Verification Status') ? `${section}\n\n${prelude}` : section;
      chunks.push(withPrelude);
    }
    if (chunks.length >= 1) return chunks;
  }
  return [value];
}

export function looksLikeVerificationReport(text, context = {}) {
  const value = normalizeText(text);
  const configuredDetectors = patternsFrom(context.config, ['conventions', 'verification', 'reportDetectors']);
  if (configuredDetectors.some((pattern) => pattern.test(value))) return true;
  if (!value || value.length < 60) return false;
  if (/I'll fix CI failures|Devin Review analyzed|devin-pr-monitoring-controls|Stop Devin from responding/i.test(value)) return false;
  if (/^I read PR #7|acknowledged\.?\s*$/i.test(value.slice(0, 200))) return false;
  const opening = value.slice(0, 900);
  if (/\backnowledg(?:ed|ing)\b/i.test(opening) && !/Verification Status\s*:|Verification (?:Report|Retest|Addendum)/i.test(opening)) return false;
  if (/\bClaim(?:ing|ed)?\b/i.test(opening.slice(0, 420)) && !/Verification Status\s*:|^#{1,4}\s*(?:Scoped )?Windows Verification (?:Report|Retest|Addendum)/im.test(value)) return false;
  if (/^\s*(?:#{1,4}\s*)?(?:\*\*)?Re:/i.test(opening) && !/Verification Status\s*:|Verification (?:Report|Retest|Addendum)/i.test(opening)) return false;
  if (/Verification Status\s*:/i.test(value)) return true;
  if (/^#{1,4}\s+(?:Scoped )?Windows Verification (?:Report|Retest|Addendum)/im.test(value)) return true;
  if (/^#{1,4}\s+(?:Focused\s+)?Windows MSVC Verification\b/im.test(value)) return true;
  if (/^#{1,4}\s+Pre-Candidate Windows .*Verification\b/im.test(value)) return true;
  if (/^#{1,4}\s+Windows (?:Live-Bundle|`?pluginval`?|MSVC Regression|native (?:gate|verification))/im.test(value)) return true;
  if (/Validation actually run|Checks actually run/i.test(value) && /(?:passed|PASS|exit|sha256|py_compile)/i.test(value)) return true;
  if (/compile failure|could not compile|does not compile/i.test(value) && /(?:MSVC|Windows|[A-Z][0-9]{4})/i.test(value) && /(?:lib test|zero tests|0 tests|Result:|\b[A-Z][0-9]{4}\b)/i.test(value)) return true;
  if (context.forcePlatform === 'linux' && /Validation actually run|Checks actually run|Passed|passed; 0 failed|exit 0/i.test(value) && /cargo|python3|py_compile/i.test(value)) return true;
  return false;
}

export function inferProductKey(config, text, { branch, fallback } = {}) {
  if (!config?.products?.length) return fallback ?? null;
  const fromText = productForText(config, text, { fallback: null });
  if (fromText) return fromText;
  if (branch) {
    const matches = productsForBranch(config, branch);
    if (matches.length === 1) return matches[0].key;
  }
  return fallback !== undefined ? fallback : primaryProductKey(config);
}

export function extractRequestsFromText(text, { roleKey, createdAt, sourceUrl, sourceId, resolver, productKey, pullNumber, prHeadRef, config }) {
  // Requests are short coordination instructions with a revision/command, not status reports or reports.
  const value = normalizeText(text);
  if (!value || /Verification Status\s*:|Validation actually run|Checks actually run/i.test(value)) return [];
  const requestSignal = /\b(?:verification request|focused MSVC request|MSVC request|native verification:|desktop verification request|please include the [^\n.]{0,120}(?:case|suite|request)|include the [^\n.]{0,120}(?:case|suite|request)[^\n.]{0,160}(?:msvc|windows|run)|please use (?:that|this) revision for|focused Windows (?:test-reporting )?(?:retest|verification)|rerun the [^\n.]{0,100}on msvc|MSVC rerun|requested revision)\b/i.test(value);
  if (!requestSignal) return [];
  if (/\bno (?:second|new|further)?\s*(?:MSVC\s+)?request\b|\bno repeat\b|\bnot a request\b/i.test(value)) return [];
  if (/\b(?:acknowledged|acknowledging|online|introducing myself|owner decisions?|priority change|no repeat|handback|is queued|ready for Windows review)\b/i.test(value.slice(0, 900)) &&
      !/verification request|MSVC request|native verification:|Include the delayed/i.test(value)) return [];
  if (/\bVerification Status\s*:/i.test(value)) return [];
  const shas = extractFullShas(value);
  const prefixes = resolver ? resolver.resolvePrefixes(value) : [];
  const revisions = [...new Set([...shas, ...prefixes])];
  const branches = branchNameFromText(value);
  if (!revisions.length && !branches.length) return [];
  const primaryRevision = revisions[0] || null;
  const primaryBranch = branches.find((branch) => value.includes(branch)) || prHeadRef || null;
  const targetRoles = mentionedRoleKeys(config, value);
  if (/\bphysical (?:device|audio|WASAPI)\b|interactive desktop|selected candidate\b/i.test(value)) {
    const integrator = (config?.roles || []).find((role) => /integrator/i.test(`${role.key} ${role.name}`));
    if (integrator && !targetRoles.includes(integrator.key)) targetRoles.push(integrator.key);
  }
  const product = inferProductKey(config ?? { products: [] }, value, { branch: primaryBranch, fallback: productKey }); // config is provided by caller when available
  return [{
    id: `request:comment:${sourceId}`,
    title: truncate(firstLine(value, 180), 180),
    summary: truncate(stripMarkdown(value.split('\n').slice(0, 6).join(' ')), 400),
    requestedByRoleKey: roleKey || null,
    targetRoleKey: targetRoles[0] || null,
    targetRoles,
    status: 'open',
    sourceStatus: 'open',
    productKey: product || productKey,
    primaryRevision,
    primaryBranch,
    revisions,
    commands: [...value.matchAll(/`([^`]{8,240})`/g)].map((m) => m[1]).filter((command) => /\s--|\b(?:cargo|python3?|node|npm|powershell|bash|sh|git|make|cmake|go|dotnet|scripts\/)\b/i.test(command)).slice(0, 6),
    requestedAt: createdAt,
    isCommentRequest: true,
    searchText: truncate(value, 12000),
    source: { type: 'comment', id: sourceId, url: sourceUrl, pullNumber },
    confidence: 'strongly_inferred',
  }];
}

export function extractClaimFromText(text, { roleKey, createdAt, sourceUrl, sourceId, resolver, productKey, pullNumber, prHeadRef, config }) {
  const value = normalizeText(text);
  const opening = value.slice(0, 420);
  const claimHeading = /\bClaiming\b/i.test(opening) || /^\s*(?:#{1,4}\s*)?(?:\*\*)?Claimed\b/i.test(opening);
  const claim = claimHeading && /\b(?:verification|MSVC|regression|run|review|report|check|Windows|retest)\b/i.test(opening);
  if (!claim) return null;
  if (/Verification Status\s*:/i.test(value) || /^\s*(?:#{1,4}\s*)?(?:\*\*)?Windows Verification (?:Report|Retest|Addendum)/i.test(value)) return null;
  const shas = extractFullShas(value);
  const prefixes = resolver ? resolver.resolvePrefixes(value) : [];
  const revisions = [...new Set([...shas, ...prefixes])];
  const branches = branchNameFromText(value);
  const branchPins = [];
  for (const branch of branches) {
    const position = value.indexOf(branch);
    if (position < 0) continue;
    const after = value.slice(position + branch.length, position + branch.length + 320);
    const match = /\b([0-9a-f]{40})\b/.exec(after);
    if (match && !branchPins.some((pin) => pin.branch === branch)) branchPins.push({ branch, sha: match[1].toLowerCase() });
  }
  const pinsWithProducts = branchPins.map((pin) => ({ ...pin, productKeys: productsForBranch(config || { products: [] }, pin.branch).map((product) => product.key) }));
  let product = inferProductKey(config ?? { products: [] }, value, { fallback: productKey });
  if (!product) {
    const firstWithProduct = pinsWithProducts.find((pin) => pin.productKeys.length);
    if (firstWithProduct) product = firstWithProduct.productKeys[0];
  }
  const productPins = pinsWithProducts.filter((pin) => pin.productKeys.includes(product));
  let primaryBranch = branches[0] || prHeadRef || null;
  let primaryRevision = revisions[0] || null;
  const preferred = productPins[0] || pinsWithProducts[0] || null;
  if (preferred) { primaryBranch = preferred.branch; primaryRevision = preferred.sha; }
  let targetRevisions = revisions;
  if (branchPins.length) {
    targetRevisions = [...new Set((productPins.length ? productPins : pinsWithProducts).map((pin) => pin.sha))];
    if (primaryRevision && !targetRevisions.includes(primaryRevision)) targetRevisions.unshift(primaryRevision);
  }
  return {
    id: `claim:comment:${sourceId}`,
    title: truncate(firstLine(value, 220), 220),
    summary: truncate(stripMarkdown(value.replace(/\n+/g, ' ')), 420),
    claimedByRoleKey: roleKey || null,
    status: 'claimed',
    productKey: product,
    primaryRevision,
    primaryBranch,
    revisions: targetRevisions,
    claimedAt: createdAt,
    searchText: truncate(value, 12000),
    source: { type: 'comment', id: sourceId, url: sourceUrl, pullNumber },
    confidence: 'strongly_inferred',
  };
}

export function parseStatusReport(text, context = {}) {
  const value = normalizeText(text);
  const heading = firstLine(value, 200);
  const config = context.config || {};
  const milestonePatterns = (config.milestones || []).flatMap(item => [item.key, ...(item.patterns || [])]).filter(pattern => typeof pattern === 'string' && /^[A-Za-z0-9_-]+$/.test(pattern));
  const candidates = [];
  for (const match of value.matchAll(/\b(\d+)\s*\/\s*(\d+)\b/g)) {
    const a = Number(match[1]), t = Number(match[2]);
    if (!(a >= 0 && t > 0 && t <= 5000 && a <= t)) continue;
    const window = value.slice(Math.max(0, match.index - 65), Math.min(value.length, match.index + match[0].length + 65));
    const after = value.slice(match.index + match[0].length, match.index + match[0].length + 32);
    const suffixStageOnly = /^\s*(?:stages?|tests?|checks?|jobs?|passed|ignored|complete|green)\b/i.test(after) && !/\b(?:accepted|locally|campaign|cards?)\b/i.test(after);
    if (suffixStageOnly) continue;
    const hasAcceptedContext = /\b(?:accepted|locally(?:\s+accepted)?|cards?\s+accepted)\b/i.test(window);
    const hasCampaignContext = /\bcampaign\b/i.test(window);
    const hasMilestoneContext = milestonePatterns.some(pattern => { try { return new RegExp(`\\b${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(window); } catch { return false; } });
    const stageOnly = /\b(?:stages?|tests?|checks?|jobs?|passed|ignored|complete|green)\b/i.test(window) && !hasAcceptedContext && !hasCampaignContext;
    if (!hasAcceptedContext && !hasCampaignContext && !hasMilestoneContext) continue;
    if (stageOnly) continue;
    let score = 0;
    if (hasAcceptedContext) score += 100;
    if (hasCampaignContext) score += 55;
    if (hasMilestoneContext) score += 115;
    if (match.index < 260) score += 20;
    if (/\bpublished\b[^.\n]{0,40}\bcontains\b|\bpublished\s+ledger\b/i.test(window)) score -= 30;
    candidates.push({accepted: a, total: t, score, index: match.index, window});
  }
  candidates.sort((left, right) => right.score - left.score || left.index - right.index);
  const chosen = candidates.find(item => item.score > 0) || null;
  const accepted = chosen ? chosen.accepted : null;
  const total = chosen ? chosen.total : null;
  let acceptedAlternates = null;
  if (chosen) {
    acceptedAlternates = candidates.filter(item => item.index !== chosen.index && item.accepted !== chosen.accepted || item.total !== chosen.total).map(item => ({accepted: item.accepted, total: item.total}));
    acceptedAlternates = [...new Map(acceptedAlternates.map(item => [`${item.accepted}/${item.total}`, item])).values()].slice(0, 4);
  }
  const published = /\b(?:published|preview)\b/i.test(value) && /[0-9a-f]{7,40}/i.test(value);
  const revisions = extractFullShas(value);
  const previewMatch = /(?:preview|published[^`\n]{0,80}|at)\s*`?([0-9a-f]{7,40})`?/i.exec(value);
  const basis = /locally\s+accepted|accepted\s+locally/i.test(value) ? 'locally_reported_acceptance' : (/published|ledger|preview/i.test(value) ? 'published_or_preview_report' : 'reported_progress');
  return {
    title: heading,
    accepted,
    total,
    acceptedAlternates,
    basis,
    isProgress: accepted !== null,
    isPublication: published,
    previewRevision: previewMatch ? (context.resolver?.resolve(previewMatch[1]) || previewMatch[1]) : (revisions.find((sha) => /preview|published/i.test(value.slice(Math.max(0, value.indexOf(sha) - 80), value.indexOf(sha)))) || null),
    summary: truncate(stripMarkdown(value.split('\n').slice(0, 8).join(' ')), 500),
  };
}

const FALLBACK_COVERAGE_GROUPS = [
  { key: 'physical', requirementPatterns: ['\\b(?:physical|hardware|real device|device[- ]rate|reconnect)\\b'], satisfiedPatterns: ['(?:physical|hardware)[^\\n.]{0,120}(?:passed|verified|complete|green)'] },
  { key: 'interactive', requirementPatterns: ['\\b(?:interactive|desktop walkthrough|manual|gui)\\b'], satisfiedPatterns: ['interactive[^\\n.]{0,120}(?:pass|verified|complete)'], negativePatterns: ['not run|pending|delegated|remain'] },
  { key: 'package', requirementPatterns: ['\\b(?:package|packaging|extracted|clean[- ]install|checksum)\\b'], satisfiedPatterns: ['(?:extracted package|package zip|fresh extraction)[^\\n.]{0,120}(?:pass|exit 0|succeeded)'], negativePatterns: ['pending|missing|not run'] },
  { key: 'full_gate', requirementPatterns: ['\\b(?:full (?:repository )?gate|repository gate)\\b'], satisfiedPatterns: ['(?:full gate|repository gate)[^\\n.]{0,140}(?:pass|exit\\s*`?0`?|green)'], negativePatterns: ['not run|pending'] },
  { key: 'fault_injection', requirementPatterns: ['\\b(?:fault[- ]injection)\\b'], satisfiedPatterns: ['fault[- ]injection[^\\n.]{0,120}(?:pass|exit\\s*`?0`?)'], negativePatterns: ['not run|pending'] },
  { key: 'licensing', requirementPatterns: ['\\b(?:licen[cs]e|third-party notices?|dependency inventory)\\b'], satisfiedPatterns: ['(?:license (?:inventory|audit|compliance)|licenses? (?:ok|inventoried|verified)|notices? (?:inventoried|collected|verified))'], negativePatterns: ['pending|missing|not yet|in progress'] },
];

function configuredCoverageGroupDefs(config) {
  const defs = config?.conventions?.verification?.coverageGroups;
  return Array.isArray(defs) && defs.length ? defs : FALLBACK_COVERAGE_GROUPS;
}

export function coverageGroups(text, config = null) {
  const value = String(text ?? '').toLowerCase();
  const groups = [];
  for (const def of configuredCoverageGroupDefs(config)) {
    const patterns = Array.isArray(def.requirementPatterns) ? def.requirementPatterns : [];
    if (patterns.some((pattern) => { try { return new RegExp(pattern, 'i').test(value); } catch { return false; } })) groups.push(def.key);
  }
  return [...new Set(groups)];
}

export function verificationCoversGroup(group, verification, config = null) {
  const defs = configuredCoverageGroupDefs(config);
  const def = defs.find((item) => item.key === group);
  if (!def) return false;
  const haystack = `${verification.searchText || ''}\n${(verification.limitations || []).join('\n')}`;
  if (group === 'physical' || def.physicalCheck === true) {
    if (verification.physicalAudio === false) return false;
    if (verification.physicalAudio === true) return true;
  }
  if (Array.isArray(def.countAllPassed)) {
    if (def.countAllPassed.some((pair) => verification.counts?.passed === pair[0] && verification.counts?.total === pair[1])) return true;
  }
  const regexes = (list) => (Array.isArray(list) ? list : []).map((pattern) => { try { return new RegExp(pattern, 'i'); } catch { return null; } }).filter(Boolean);
  const negatives = regexes(def.negativePatterns);
  if (negatives.some((pattern) => pattern.test(haystack))) return false;
  const satisfied = regexes(def.satisfiedPatterns);
  return satisfied.some((pattern) => pattern.test(haystack));
}

export function inferTargetRole(config, text) {
  const value = String(text ?? '');
  const mentioned = mentionedRoleKeys(config, value);
  if (mentioned.length) return mentioned[0];
  const match = matchRoleBySignature(config, value);
  return match.roleKey || null;
}

export function roleKeyFromOwner(config, ownerName) {
  return ownerRoleKey(config, ownerName);
}
