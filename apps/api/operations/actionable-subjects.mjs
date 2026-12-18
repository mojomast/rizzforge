// Deterministic extraction of actionable operational subjects from observed
// comments. Generic patterns only: no repository names, commit hashes, comment
// IDs or historical answers are embedded here. The output is advisory evidence
// for event delivery, completeness and compact coordination responses.

const HEX = /\b[0-9a-f]{7,40}\b/gi;
const FULL_HASH = /\b[0-9a-f]{64}\b/gi;
const BRANCH_TOKEN = /\b(?:task|plan|feat|fix|docs|preview|devin|release|integration)\/[A-Za-z0-9_.\-/]+/gi;
const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const unique = values => [...new Set(values.filter(Boolean))];
const roleNamePattern = role => norm(role?.name || '').replace(/\s+agent$/i, '').toLowerCase();
const roleKeyPattern = role => String(role?.key || '').replace(/[-_]+/g, ' ').toLowerCase();

// Generic role addressing: distinguishes evidence authorship from the receiver
// a request/instruction is addressed to. Roles and aliases come from config;
// no repository-specific role keys, identities or historical answers are stored.

const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const genericTokens = new Set(['agent', 'team', 'shared', 'owner', 'role', 'worker', 'desktop', 'application', 'app', 'project']);
const tokenPattern = /^[a-z][a-z0-9]*$/;

function rolePhrases(role) {
  const name = norm(role?.name || '').replace(/\s+agent$/i, '').toLowerCase();
  return unique([
    name,
    String(role?.key || '').replace(/[-_]+/g, ' ').toLowerCase(),
    ...(Array.isArray(role?.aliases) ? role.aliases.map(alias => norm(alias).toLowerCase()) : []),
  ]).filter(phrase => phrase.length >= 4);
}

export function roleAliases(config = null) {
  const roles = Array.isArray(config?.roles) ? config.roles.filter(role => role?.key && role.kind !== 'advisory') : [];
  const entries = [];
  const add = (roleKey, alias, kind) => {
    const normalized = norm(alias).toLowerCase();
    if (!normalized || normalized.length < 3) return;
    if (entries.some(item => item.roleKey === roleKey && item.alias === normalized)) return;
    entries.push({roleKey, alias: normalized, kind, length: normalized.length});
  };
  for (const role of roles) {
    for (const phrase of rolePhrases(role)) add(role.key, phrase, 'phrase');
  }
  // A short token may be used as an addressee only when it uniquely identifies
  // one configured role across role keys/names (e.g. a distinctive key token).
  const tokenOwners = new Map();
  for (const role of roles) {
    const tokens = unique([
      ...String(role.key || '').toLowerCase().split(/[-_]+/),
      ...String(role.name || '').toLowerCase().replace(/\s+agent$/i, '').split(/\s+/),
    ]).filter(token => tokenPattern.test(token) && token.length >= 4 && !genericTokens.has(token));
    for (const token of tokens) {
      if (!tokenOwners.has(token)) tokenOwners.set(token, new Set());
      tokenOwners.get(token).add(role.key);
    }
  }
  for (const [token, owners] of tokenOwners) {
    if (owners.size === 1) add([...owners][0], token, 'distinctive_token');
  }
  return entries.sort((a, b) => b.length - a.length || a.roleKey.localeCompare(b.roleKey) || a.alias.localeCompare(b.alias));
}

export function mentionsRoleAliases(config, text) {
  const value = String(text || '').toLowerCase();
  const out = [];
  for (const entry of roleAliases(config)) {
    // Broad mentions use full role phrases or explicit configured aliases, not
    // single generic-looking tokens such as "release" or "verification".
    if (entry.kind !== 'phrase') continue;
    const pattern = new RegExp(`(?<![a-z0-9_-])${escapeRegExp(entry.alias)}(?![a-z0-9_-])`, 'i');
    if (pattern.test(value) && !out.includes(entry.roleKey)) out.push(entry.roleKey);
  }
  return out;
}

export function extractRequestedReceivers(config, text, {authorRoleKey = null} = {}) {
  const value = String(text || '');
  const aliases = roleAliases(config);
  const matches = [];
  for (const entry of aliases) {
    const escaped = escapeRegExp(entry.alias).replace(/\\ /g, '\\s+');
    const boundaryBefore = '(?<![A-Za-z0-9_-])';
    const boundaryAfter = '(?![A-Za-z0-9_-])';
    const patterns = [
      // "Plugin please run ...", "Windows Verification please mirror ...",
      // "Plugin: please carry ..." / "Plugin, please ..."
      [new RegExp(`${boundaryBefore}${escaped}\\s*(?:\\*\\*|\\*)?\\s*(?:,?\\s+please\\b|:\\s*please\\b)`, 'gi'), 'direct_please', 100],
      // "For Windows integrator — ..." / "**For Plugin — ...**"
      [new RegExp(`\\bfor\\s+${escaped}\\s*(?:\\*\\*|\\*)?\\s*[—–:-]`, 'gi'), 'for_recipient_prefix', 96],
      // Line/sentence-leading "Plugin: carry ..." / "Windows Verification — ..."
      [new RegExp(`(?:^|[\\n.!?]\\s+(?:[-*]\\s*)?)(?:\\*\\*|\\*)?${escaped}(?:\\*\\*|\\*)?\\s*[—–:-]\\s*(?:please|run|review|verify|mirror|check|prepare|carry|report|return|confirm|fix|complete|provide|continue|land|update|ensure|resolve|retest|re-?run)\\b`, 'gi'), 'addressed_heading', 92],
      // "please ask/route/send to Plugin", "requesting Plugin to ..."
      [new RegExp(`\\b(?:please\\s+(?:ask|notify|route|send|assign|request|contact)|(?:request(?:ing)?|ask(?:ing)?|assign(?:ing)?|rout(?:e|ing)|send(?:ing)?)\\s+(?:to\\s+)?)${escaped}${boundaryAfter}`, 'gi'), 'explicit_routing_verb', 90],
      [new RegExp(`@${escaped}${boundaryAfter}`, 'gi'), 'explicit_mention', 88],
    ];
    for (const [regex, method, score] of patterns) {
      for (const match of value.matchAll(regex)) {
        const full = match[0];
        const aliasOffset = full.toLowerCase().lastIndexOf(entry.alias);
        const index = (match.index || 0) + Math.max(0, aliasOffset);
        matches.push({
          roleKey: entry.roleKey, alias: entry.alias, method, score,
          index, end: index + entry.alias.length,
          excerpt: norm(value.slice(Math.max(0, index - 35), Math.min(value.length, index + entry.alias.length + 55))).slice(0, 150),
        });
      }
    }
  }
  // Prefer longer, more specific aliases when spans overlap; keep distinct roles.
  matches.sort((a, b) => b.score - a.score || (b.end - b.index) - (a.end - a.index) || a.index - b.index || a.roleKey.localeCompare(b.roleKey));
  const selected = [];
  for (const match of matches) {
    if (selected.some(item => match.index < item.end && match.end > item.index)) continue;
    if (selected.some(item => item.roleKey === match.roleKey)) continue;
    selected.push(match);
  }
  selected.sort((a, b) => a.index - b.index || a.roleKey.localeCompare(b.roleKey));
  return selected.map(item => ({
    roleKey: item.roleKey, alias: item.alias, method: item.method,
    isAuthorRole: Boolean(authorRoleKey && item.roleKey === authorRoleKey),
    excerpt: item.excerpt,
  }));
}

export function rolesMentioned(config, text) {
  const value = String(text || '').toLowerCase();
  const out = [];
  for (const role of config?.roles || []) {
    if (role.kind === 'human' || role.kind === 'advisory') continue;
    const phrases = unique([roleNamePattern(role), roleKeyPattern(role), ...(role.aliases || []).map(a => norm(a).toLowerCase())]).filter(p => p.length >= 5);
    if (phrases.some(phrase => value.includes(phrase))) out.push(role.key);
  }
  return out;
}

export function productMentioned(config, text) {
  const value = String(text || '').toLowerCase();
  const products = config?.products || [];
  const explicit = [];
  for (const product of products) {
    const terms = unique([product.key, product.name, ...(product.aliases || [])].map(v => String(v || '').toLowerCase())).filter(t => t.length >= 4);
    if (terms.some(term => value.includes(term))) explicit.push(product.key);
  }
  if (explicit.length === 1) return explicit[0];
  if (explicit.length > 1) return null;
  const matches = [];
  for (const product of products) {
    const terms = unique([...(product.matchTerms || [])].map(v => String(v || '').toLowerCase())).filter(t => t.length >= 4);
    if (terms.some(term => value.includes(term))) matches.push(product.key);
  }
  return matches.length === 1 ? matches[0] : null;
}

function explicitRevisions(text, sourceComment, matched = {}) {
  const value = String(text || '');
  const found = [];
  const add = (sha, label, score, extra = {}) => {
    if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha) || !/[a-f]/i.test(sha)) return;
    const normalized = sha.toLowerCase();
    if (found.some(item => item.sha === normalized && item.label === label)) return;
    found.push({sha: normalized, label, score, ...extra});
  };
  const labelPatterns = [
    [/\b(?:candidate\s+source\s+checkout|candidate\s+revision|source\s+revision|exact\s+candidate(?:\s+verified)?|active\s+candidate|current\s+candidate|source\s+checkout)\b[^`\n]{0,30}`?([0-9a-f]{7,40})`?/gi, 'candidate', 100],
    [/\b(?:independent\s+replay\s+PASS|verified|re-?verified|pass(?:ed)?)\s+on\s+`?([0-9a-f]{7,40})`?/gi, 'verified_pin', 92],
    [/\b(?:amended\s+pin|respin\s+target|(?:target|pin)\s+(?:is\s+)?now|new\s+target|target\s+pin|current\s+pin|amend(?:ed|ment)?\s+pin)\b[^`\n]{0,30}`?([0-9a-f]{7,40})`?/gi, 'target', 95],
    [/\b(?:declared\s+(?:pin|revision|head|commit)|(?:pin|target|head|commit)\s+(?:is\s+|[:=]\s*))`?([0-9a-f]{7,40})`?/gi, 'pin_or_target', 94],
    [/\bexact\s+source\s+identity\s*[:—-]?\s*(?:commit\s+)?`?([0-9a-f]{7,40})`?/gi, 'exact_head', 112],
    [/\bexact\s+(?:source\s+)?(?:head|commit|revision)\b[^`\n]{0,30}`?([0-9a-f]{7,40})`?/gi, 'exact_head', 110],
    [/\b(?:[Ff]orge\s+)?[Pp]in\s+`?([0-9a-f]{7,40})`?/g, 'pin_or_target', 94],
    [/\b(?:coordination\s+)?target\s+`?([0-9a-f]{7,40})`?/gi, 'pin_or_target', 93],
    [/\b(?:over|previous|prior|supersedes?|replaces?)\s+`?([0-9a-f]{7,40})`?/gi, 'previous_revision', 15],
    [/\b(?:task|plan|feat|fix|docs|preview|devin|release|integration)\/[A-Za-z0-9_.\-/]+`?\s+(?:commit|head)\s*`?([0-9a-f]{7,40})`?/gi, 'artifact_revision', 102],
    [/\b(?:source\s+payload\s+pin|payload\s+pin)\b[\s\S]{0,160}?\b([0-9a-f]{40})\b/gi, 'artifact_revision', 101],
    [/`?([0-9a-f]{7,40})`?\s+(?:evaluation\s+build|candidate\s+input|respin|non[- ]final)/gi, 'evaluation_or_input_build', 76],
    [/`?(?:[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+)`?\s*\(`?([0-9a-f]{7,40})`?\)/gi, 'labeled_artifact_revision', 78],
    [/\b(?:PR\s+head|pull\s+request\s+head)\b[^`\n]{0,20}`?([0-9a-f]{7,40})`?/gi, 'pr_head', 45],
    [/@\s*`?([0-9a-f]{7,40})`?/gi, 'at_revision', 90],
    [/\b(?:task|plan|feat|fix|docs|preview|devin|release|integration)\/[A-Za-z0-9_.\-/]+\s*(?:@|at)\s*`?([0-9a-f]{7,40})`?/gi, 'branch_revision', 88],
    [/\b(?:git\s+tree|tree)\s*[:`\s]*([0-9a-f]{7,40})/gi, 'tree', 60],
    [/\b(?:commit|revision|pin)\b[^`\n]{0,24}`?([0-9a-f]{7,40})`?/gi, 'revision', 60],
    [/\b(?:upstream|dependency|dependency\s+revision|tooling|verifier)\b[^`\n]{0,40}`?([0-9a-f]{7,40})`?/gi, 'dependency_or_tooling', 10],
  ];
  for (const [regex, label, score] of labelPatterns) {
    for (const match of value.matchAll(regex)) {
      const context = value.slice(Math.max(0, match.index - 45), Math.min(value.length, match.index + match[0].length + 20)).toLowerCase();
      let adjusted = score;
      if (label === 'revision' && /\b(?:upstream|dependency|tooling|verifier|old|previous|parent)\b/.test(context)) adjusted = 15;
      if (label === 'at_revision' && /\b(?:upstream|dependency|tooling|previous|parent)\b/.test(context)) adjusted = 20;
      const before = value.slice(Math.max(0, match.index - 35), match.index).toLowerCase();
      if (/\b(?:supersed(?:es|ed|ing)?|replaces?|replaced|previous|earlier|prior|from)\b/.test(before) && label !== 'candidate') adjusted = Math.max(5, adjusted - 40);
      add(match[1], label, adjusted, {excerpt: norm(value.slice(Math.max(0, match.index - 35), match.index + match[0].length + 35)).slice(0, 180)});
    }
  }
  for (const source of [matched.request, matched.handoff, matched.verification, matched.decision]) {
    const sha = source?.primaryRevision || source?.revision || source?.currentRevision || null;
    if (sha && /^[0-9a-f]{7,40}$/i.test(sha)) add(sha, 'matched_entity', 98);
  }
  return found.sort((a, b) => b.score - a.score || String(a.sha).localeCompare(String(b.sha)));
}

function extractArtifacts(text) {
  const value = String(text || '');
  const hashes = [];
  for (const match of value.matchAll(FULL_HASH)) {
    const before = value.slice(Math.max(0, match.index - 80), match.index).toLowerCase();
    const after = value.slice(match.index + match[0].length, match.index + match[0].length + 80).toLowerCase();
    const context = before + ' ' + after;
    if (!/(?:sha-?256|sha256|hash|zip|tar|tgz|7z|artifact|package|wheel|image|binary|transferred|re-hashed|reported|expected|local\/transfer)/i.test(context)) continue;
    hashes.push({sha256: match[0].toLowerCase(), context: norm(value.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60)).slice(0, 180), index: match.index});
  }
  const names = unique([...value.matchAll(/`?([A-Za-z0-9][A-Za-z0-9_.-]{2,120}\.(?:zip|tar\.gz|tgz|tar\.bz2|tar\.xz|7z|whl|deb|rpm|dmg|pkg|exe|bin))(?![A-Za-z0-9_])/gi)].map(m => m[1]));
  const reportHashes = [];
  for (const name of names) {
    const index = value.indexOf(name);
    const nearby = hashes.filter(h => Math.abs(h.index - index) <= 650)
      .sort((a, b) => Math.abs(a.index - index) - Math.abs(b.index - index))[0] || null;
    if (nearby) reportHashes.push({name, sha256: nearby.sha256});
  }
  return {hashes: unique(hashes.map(h => h.sha256)).map(sha => hashes.find(h => h.sha256 === sha)), names, artifacts: reportHashes};
}

// Context-aware statement semantics shared by extraction and verification
// scoring. Clauses are classified before failure vocabulary is interpreted;
// negated controls, requirements, hypotheses, quoted instructions, and
// historical/corrected failures are never promoted into active failures.
const STATEMENT_CHECK_STOP = new Set([
  'all', 'passed', 'passed-checks', 'failed', 'failure', 'failures', 'checks', 'check', 'other', 'exit', 'zip', 'raw',
  'entries', 'pass', 'fail', 'skip', 'skipped', 'status', 'result', 'results', 'test', 'tests', 'verification', 'release',
  'package', 'notes', 'readme', 'verifier', 'rerun', 'bin', 'raw-cd', 'evidence', 'reused', 'rc3', 'rc4',
  'nothing', 'unchanged', 'state', 'history', 'recents', 'compliance', 'blocker', 'blockers', 'remains', 'open',
  'verified', 'saves', 'save', 'invalid', 'input', 'previously', 'earlier', 'unexpected', 'zero', 'no', 'not',
  'with', 'without', 'when', 'if', 'should', 'must', 'expected', 'negative', 'control', 'controls', 'successfully',
  'mutate', 'mutates', 'mutated', 'mutation', 'change', 'changes', 'changed', 'error', 'errors', 'probe', 'evidence', 'only', 'first', 'primary', 'secondary', 'final', 'the', 'and', 'or', 'is', 'are', 'was', 'were',
]);

export function statementClauses(value) {
  const clauses = [];
  for (const rawLine of String(value || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.includes('|') && line.split('|').length >= 3) { clauses.push(line); continue; }
    const parts = line.split(/(?<=[.!?])\s+|;\s+/).map(norm).filter(Boolean);
    clauses.push(...parts);
  }
  return clauses;
}

export function classifyStatementClause(clause) {
  const text = norm(clause);
  const lower = text.toLowerCase();
  const tableResultRow = /\|\s*\*{0,2}`?[a-z][a-z0-9-]{2,50}`?\*{0,2}\s*\|\s*\*{0,2}(?:FAILED|FAIL|failed)\b/i.test(text);
  const negativeControl = /\b(?:negative\s*controls?|negative\s+tests?|expected\s+(?:failure|rejection|to\s+(?:fail|reject|stay|leave|remain|not)))\b/i.test(text)
    || /\b(?:cancel(?:led|ing|s)?|fail(?:ed|ing|ure|ures)?|invalid\s+input|reject(?:ed|ing|s)?|deletion|error)\b[^.;]{0,90}\b(?:nothing|unchanged|intact|no\s+(?:change|mutation|state|history)|does\s+not|do\s+not|never|leaves?\s+(?:state|history|recents?)?\s*unchanged|rejected\s+successfully)\b/i.test(text)
    || /\b(?:does|do|did|is|are|will|would|should|must|can)\s+not\s+(?:fail|mutate|change|modify|alter|clear|affect|suppress|remove|reset|write)\b/i.test(text)
    || /\b(?:doesn't|don't|didn't|isn't|aren't|won't|wouldn't|shouldn't|mustn't|can't|cannot|never)\b[^.;]{0,60}\b(?:fail|mutate|change|modify|alter|clear|affect|remove|reset|write)\b/i.test(text)
    || /\b(?:no\s+(?:unexpected\s+)?failures?|zero\s+(?:failures?|failed)|0\s+(?:failed|failures?)|no\s+failed\s+checks?)\b/i.test(text)
    || /\bleaves?\s+(?:[^.;]{0,60}\s+)?unchanged\b/i.test(text)
    || /\b(?:mutate|change|modify|alter)\s+nothing\b/i.test(text)
    || /\bnothing\s+(?:is\s+)?(?:changed|mutated|modified|written)\b/i.test(text)
    || /\bwithout\s+(?:mutating|changing|modifying|altering|clearing|affecting)\b/i.test(text);
  const historical = /\b(?:previously|formerly|earlier|prior|historically|initial(?:ly)?|old|former)\b[^.;]{0,90}\b(?:fail(?:ed|ure|ing|s)?|defect|blocker|error|issue)\b/i.test(text)
    || /\b(?:previously\s+failed|earlier\s+failure|old\s+failure|historical\s+failure)\b/i.test(text)
    || /\b(?:was|were|had\s+been)\s+(?:failed|broken|failing|blocked)\b/i.test(text)
    || /\b(?:corrected|fixed|resolved|remediated|now\s+passes?|now\s+passing|passes?\s+now|no\s+longer\s+fails?|no\s+longer\s+failed)\b/i.test(text);
  const conditional = /^\s*(?:if|when|unless|given|for\s+an?\s+invalid)\b/i.test(text)
    || /\b(?:if|when)\b[^.;]{0,80}\b(?:cancel|fail|invalid|reject|error)\b/i.test(text)
    || /\b(?:would|could)\s+(?:have\s+)?(?:failed|fail|rejected)\b/i.test(text);
  const expected = Boolean(conditional)
    || /\b(?:should|must|expected(?:\s+outcome)?|expects?|requirement|required|test\s+that|verify\s+that|ensure\s+that|hypothesis|assum(?:e|ption)|supposed\s+to|needs?\s+to|negative\s+controls?|rejected\s+successfully|expected\s+to\s+(?:fail|reject|stay|leave|remain))\b/i.test(text);
  const quoted = /\b(?:expected|prints?|says?|states?|message|example|test\s+(?:name|description)|asserts?|quoted)\b[^.;]{0,80}["“][^"“]{0,180}["”]/i.test(text)
    || /^\s*["“][^"”]{1,200}["”]\s*$/.test(text);
  let kind = 'observed';
  if (negativeControl) kind = 'negative_control';
  else if (historical) kind = 'historical_or_corrected';
  else if (quoted) kind = 'quoted_or_test_instruction';
  else if (expected) kind = 'requirement_or_expectation';
  else if (tableResultRow) kind = 'observed';
  return {text, kind, activeFailure: kind === 'observed', flags: {negativeControl, historical, expected, quoted, conditional, tableResultRow}};
}

export function extractStatementClaims(value) {
  return statementClauses(value).map(clause => {
    const classified = classifyStatementClause(clause);
    const failedScopes = classified.activeFailure ? extractFailedScopesFromActiveClause(clause) : [];
    return {...classified, failedScopes};
  });
}

function validCheckToken(token) {
  const normalized = String(token || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(normalized)) return null;
  if (normalized.length < 3 || STATEMENT_CHECK_STOP.has(normalized)) return null;
  return normalized;
}

function parseCheckList(fragment) {
  const text = String(fragment || '');
  const out = [];
  const backticked = [...text.matchAll(/`([^`]{2,80})`/g)].map(match => validCheckToken(match[1])).filter(Boolean);
  if (backticked.length) return unique(backticked);
  const pieces = text.split(/[,;|\u2192]|\s+(?:and|or)\s+/).map(piece => piece.trim()).filter(Boolean);
  for (const piece of pieces) {
    const first = piece.split(/\s+/)[0].replace(/^[*_`"']+|[*_`"'.]+$/g, '').toLowerCase();
    const token = validCheckToken(first);
    if (token) out.push(token);
  }
  if (!out.length) {
    const first = text.trim().split(/\s+/)[0]?.replace(/^[*_`"']+|[*_`"'.]+$/g, '').toLowerCase();
    const token = validCheckToken(first);
    if (token) out.push(token);
  }
  return unique(out);
}

function extractFailedScopesFromActiveClause(clause) {
  const value = String(clause || '');
  const found = [];
  const push = token => { const clean = validCheckToken(token); if (clean && !found.includes(clean)) found.push(clean); };
  // Table rows: | check | FAILED | ...
  for (const match of value.matchAll(/\|\s*\*{0,2}`?([a-z][a-z0-9]*(?:-[a-z0-9]+)*)`?\*{0,2}\s*\|\s*\*{0,2}(?:FAILED|FAIL|failed)\b/gi)) push(match[1]);
  // Explicit result/failure label followed by a check list.
  for (const match of value.matchAll(/\b(?:failed\s+checks?|checks?\s+failed|first\s*(?:&\s*only)?\s*failure|only\s+failure|first\s+failure|failure|failed)\s*\*{0,2}\s*:\s*\*{0,2}\s*([^.;\n|]+)/gi)) {
    for (const token of parseCheckList(match[1])) push(token);
  }
  // `<check> failure:` / `<check> failed` / backticked check followed by failed.
  for (const match of value.matchAll(/`?([a-z][a-z0-9-]{2,50})`?\s*(?:check\s+)?failure\s*:/gi)) push(match[1]);
  for (const match of value.matchAll(/`?([a-z][a-z0-9-]{2,50})`?\s*(?:\||—|:)\s*\*{0,2}(?:FAILED|failed|FAIL)\b/gi)) push(match[1]);
  for (const match of value.matchAll(/`([a-z][a-z0-9-]{2,50})`\s*(?:\([^)]*\)\s*)?(?:FAILED|failed|fails?)\b/gi)) push(match[1]);
  for (const match of value.matchAll(/\b([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\s+(?:FAILED|failed|fails?)\b/gi)) push(match[1]);
  for (const match of value.matchAll(/(?:→|->)\s*`?([a-z][a-z0-9-]{2,50})`?\s+(?:FAILED|failed)\b/gi)) push(match[1]);
  for (const match of value.matchAll(/\bcheck\s+`?([a-z][a-z0-9-]{2,50})`?\s+(?:FAILED|failed)\b/gi)) push(match[1]);
  for (const match of value.matchAll(/\bfailed\s+`?([a-z][a-z0-9-]{2,50})`?\s+checks?\b/gi)) push(match[1]);
  for (const match of value.matchAll(/`?([a-z][a-z0-9-]{2,50})`?\s*\(\s*exit\s*=?\s*1\s*\)/gi)) push(match[1]);
  const stop = new Set(['the','a','an','this','that','these','those','current','prior','previous','earlier','new','old','result','check','checks','test','tests','task','step','run','verify','verification','and','or','if','when','then','it','was','were','is','are','has','have','all','only','first','last','one','failing','failed','failure','none','no','would','will','could','should','may','might','can','not','be','been','being','has','had','have','do','does','did','otherwise','merely','only','still','already','ever','never','simply']);
  const normalizePhrase = raw => {
    const tokens = String(raw || '').toLowerCase().split(/\s+/).map(t => t.replace(/^[^a-z0-9]+|[^a-z0-9-]+$/g,'')).filter(t => t && !stop.has(t));
    if (!tokens.length || tokens.some(t => !/^[a-z][a-z0-9-]*$/.test(t))) return null;
    const token = tokens.join('-');
    return token.length >= 3 ? token : null;
  };
  for (const match of value.matchAll(/\b((?:[a-z][a-z0-9-]*\s+){0,2})([a-z][a-z0-9-]*)\s+check\s+(?:FAILED|failed)\b/gi)) {
    const token = normalizePhrase(`${match[1] || ''} ${match[2] || ''}`);
    if (token && !/^(?:the|this|that|current|prior|previous|earlier|a|an)$/.test(token)) push(token);
  }
  for (const match of value.matchAll(/\b((?:[a-z][a-z0-9-]*\s+){0,2}[a-z][a-z0-9-]*)\s+(?:FAILED|failed)\b/gi)) {
    const token = normalizePhrase(match[1]);
    if (token) push(token);
  }
  return unique(found).sort();
}

export function extractFailedScopesFromStatement(value) {
  const found = [];
  for (const claim of extractStatementClaims(value)) {
    if (!claim.activeFailure) continue;
    for (const scope of claim.failedScopes) if (!found.includes(scope)) found.push(scope);
  }
  return found.sort();
}

const RECEIPT_STAGE_PATTERNS = [
  ['BUILD_COMPLETE', /\bBUILD_COMPLETE\b|\bbuild\s+(?:is\s+)?complete(?:d)?\b/i],
  ['ARTIFACT_HASHED', /\bARTIFACT_HASHED\b|\b(?:artifact|package)\s+(?:was\s+)?hashed\b/i],
  ['TRANSFER_INITIATED', /\bTRANSFER_INITIATED\b|\btransfer\s+(?:was\s+)?initiated\b|\bdelivery\s+(?:started|initiated)\b/i],
  ['AVAILABLE_TO_RECEIVER', /\bAVAILABLE_TO_RECEIVER\b|\bavailable\s+to\s+(?:the\s+)?(?:receiver|recipient)\b|\battached\s+(?:the\s+)?(?:artifact|zip|package)\b/i],
  ['RECEIVER_HASH_VERIFIED', /\bRECEIVER_HASH_VERIFIED\b|\breceiver\s+(?:independently\s+)?(?:re-?hash(?:ed)?|hash\s+verified|verified\s+hash)\b|\b(?:receiver|recipient)\s+(?:confirmed|verified)\s+(?:sha-?256|hash)/i],
  ['VERIFICATION_CLAIMED', /\bVERIFICATION_CLAIMED\b|\b(?:claiming|claimed)\s+(?:native\s+)?(?:windows\s+)?(?:qa|verification|review)\b/i],
  ['VERIFICATION_COMPLETE', /\bVERIFICATION_COMPLETE\b|\bverification\s+(?:complete|completed|finished)\b/i],
  ['ACCEPTED', /\bACCEPTED\b|\b(?:verdict|assessment|result|status|state)\s*[:=—-]\s*\*{0,2}ACCEPTED\b/],
  ['REJECTED', /\bREJECTED\b|\b(?:verdict|assessment|result|status|state)\s*[:=—-]\s*\*{0,2}REJECTED\b/],
];
function extractReceiptSignals(text) {
  const value = String(text || '');
  const stages = [];
  for (const [stage, pattern] of RECEIPT_STAGE_PATTERNS) if (pattern.test(value)) stages.push(stage);
  if (!stages.length) return {stages: [], actors: null};
  const clean = raw => { const v = String(raw || '').trim().toLowerCase(); return v && /^[a-z][a-z0-9-]{1,39}$/.test(v) && !/^(the|a|an|receiver|recipient|artifact|package|build|test|this|that|its|for|out|then|morning|hashes|instructions|priority|replacement|scope|session|real|fix|fail|tal|olchain)$/.test(v) ? v : null; };
  const actor = pattern => clean(pattern.exec(value)?.[1]);
  const actors = {
    sender: actor(/\b(?:sender|sent\s+by)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    intermediary: actor(/\b(?:intermediary|relayed\s+by)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    intendedReceiver: actor(/\b(?:intended[- ]receiver|receiver|recipient)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    verifier: actor(/\b(?:independent[- ]verifier|verifier|qa)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
  };
  const meaningfulActors = Object.fromEntries(Object.entries(actors).filter(([, v]) => v));
  return {stages: unique(stages), actors: Object.keys(meaningfulActors).length ? meaningfulActors : null};
}

function extractOutcome(text) {
  const value = String(text || '');
  const counts = [];
  for (const match of value.matchAll(/\b([\d,]+)\s+passed\s*(?:[,;\/]|\band\b)\s*([\d,]+)\s+failed(?:\s*(?:[,;\/]|\band\b)\s*([\d,]+)\s+(?:skipped|ignored))?/gi)) {
    counts.push({passed: Number(match[1].replaceAll(',', '')), failed: Number(match[2].replaceAll(',', '')), skipped: match[3] === undefined ? null : Number(match[3].replaceAll(',', ''))});
  }
  const exitCodes = [...value.matchAll(/\bexit\s+code\s*[:=]?\s*(\d+)/gi)].map(m => Number(m[1]));
  const hasResult = counts.length > 0 || exitCodes.length > 0 || /\b(?:verification|gate|assessment|replay)\b/i.test(value);
  const failedChecks = extractFailedScopesFromStatement(value);
  const activeStatementText = extractStatementClaims(value).filter(claim => claim.activeFailure).map(claim => claim.text).join(' ');
  const explicitPassVerdict = /\b(?:independent\s+replay\s+PASS|all\s+[^.\n]{0,50}\bpassed\b|overall\s+verdict\s*[:—-]?\s*(?:\*\*)?\s*PASS|verification\s+(?:complete|passed)\b|now\s+pass(?:es|ing)\b)/i.test(activeStatementText || value);
  const explicitFailVerdict = /\boverall\s+verdict\s*[:—-]?\s*(?:\*\*)?\s*FAIL|verification\s+(?:failed|blocked)\b/i.test(activeStatementText);
  const priorProbeFailures = /\b(?:first|earlier|prior|initial)\b[^.\n]{0,80}\bfailed\b/i.test(value) && explicitPassVerdict;
  const failed = counts.some(c => c.failed > 0) || (!priorProbeFailures && (exitCodes.some(c => c !== 0) || failedChecks.length > 0 || explicitFailVerdict));
  const passed = !failed && (counts.some(c => c.passed > 0 && c.failed === 0) || explicitPassVerdict);
  let result = null;
  if (hasResult) result = failed ? 'failed' : passed ? 'passed' : (/partial|inconclusive|mixed/i.test(value) ? 'partial' : 'observed');
  const complianceMention = /\b(?:compliance|notices?|license|licensing|rune-notices|audit-archive|audit-tree)\b/i.test(value);
  let complianceOutcome = null;
  if (complianceMention) {
    // Zero-count phrases such as "0 missing" are passing evidence, not failures.
    const complianceFailureText = value.replace(/\b(?:0|zero)\b[`*\s]{0,4}(?:mismatches?|missing|failed|errors?|extra|different)\b/gi, 'zero_ok');
    const failurePatterns = [
      /\b(?:compliance[- ]blocker|packaging[- ]compliance[- ]blocker|notice gap|not fully clean|omits)\b/i,
      /\b(?:rune-notices|notice coverage|notices?|compliance|audit-(?:archive|tree))[^\n]{0,80}?(?<!0 )\b(?:FAILED|failed|missing|gap|incomplete)\b/i,
      /\b(?:FAILED|failed|missing)[^\n]{0,80}\b(?:rune-notices|notices?|compliance)\b/i,
      /\b\d{1,2}\s*\/\s*(?:25|[1-9]\d{0,2})\s*(?:passed)?[^\n]{0,60}\b\d{1,2}\s*\/\s*(?:25|[1-9]\d{0,2})\s*failed\b/i,
      /\bremains? (?:an? )?(?:open|blocking)\b[^\n]{0,80}\b(?:compliance|notices?|license|licensing)\b/i,
    ];
    if (failurePatterns.some(pattern => pattern.test(complianceFailureText))) complianceOutcome = 'failed_or_blocker';
    else if (/\b(?:25\/25|notices gate[^.\n]{0,80}passed|certifiable by construction|compliance[^.\n]{0,50}(?:pass|passed|verified|closed)|rune-notices[^\n]{0,400}25\/25)\b/i.test(value)) complianceOutcome = 'passed';
  }
  const outstanding = [];
  for (const [patterns, label] of [
    [/\breal[- ]GPU\b/i, 'real GPU visual review'], [/\bphysical audio\b|\breal[- ]speaker\b|\baudio endpoints?\b/i, 'physical audio / real-speaker checks'],
    [/\bMIDI\b/i, 'MIDI hardware check'], [/\binteractive (?:keyboard|GUI)\b|\bkeyboard\/GUI\b/i, 'interactive keyboard/GUI acceptance'],
    [/\bhardware checks?\b|\bhands-on hardware\b/i, 'hands-on hardware checks'],
  ]) if (patterns.test(value)) outstanding.push(label);
  const reproducibility = [];
  if (/\breproducib/i.test(value)) reproducibility.push('reproducibility limitation recorded');
  if (/\b(?:byte differences?|bit-for-bit|exe differences?|hash mismatch)\b/i.test(value)) reproducibility.push('artifact bytes/hash differ from independent rebuild; not automatically a runtime defect');
  const exactMatch = /\b(?:exact(?:\s+byte-for-byte)?\s+match|matched\s+exactly|re-?hash(?:ed)?[^.\n]{0,120}(?:exact|identical|byte-for-byte|same\s+sha-?256)|hash[^.\n]{0,60}(?:exact\s+match|matches|agreement|byte-for-byte|identical)|same\s+sha-?256|byte-for-byte[^.\n]{0,48}(?:match|agreement|identical)|0\s+mismatches)\b/i.test(value);
  const transferContext = (/\b(?:transfer\s+provenance|local\s*\/\s*transfer|re-hashed|transfer\s+complete|transferred\s+(?:via|to)|exact\s+artifact\s+transfer|artifact\s+transfer)\b/i.test(value) || exactMatch) && /\b(?:sha-?256|zip|archive)\b/i.test(value);
  const transferMismatch = transferContext && !exactMatch && /\b(?:hash\s+mismatch|sha-?256\s+mismatch|does\s+not\s+match|hashes?\s+differ|mismatch(?:ed)?\s+hash|different\s+sha-?256)\b/i.test(value);
  return {
    executionCompleted: hasResult && (counts.length > 0 || exitCodes.length > 0 || /completed|finished|passed|failed|verified/i.test(value)),
    executionStatus: hasResult ? (failed ? 'completed_with_failures' : passed ? 'completed_passed' : 'observed_result') : 'not_a_verification_report',
    result, testOutcomes: counts, exitCodes, failedChecks, complianceOutcome,
    outstandingHardwareChecks: outstanding, reproducibilityLimitations: reproducibility,
    transfer: transferContext ? {observed: true, exactMatch, mismatch: transferMismatch, nonFinal: /\b(?:rc4[- ]input|non[- ]final|not\s+(?:the\s+)?final|input\s*\/\s*non[- ]final|evaluation build)\b/i.test(value)} : null,
    publicationEligible: false,
  };
}

function extractVerificationRunDetails(text, outcome = {}) {
  const value = String(text || '');
  const verifierPatterns = [
    /(?:RE\s+Consolidated\s+Verifier|Consolidated\s+Verifier|Current\s+Stable\s+Helper|Stable\s+Helper|Verifier)\s*Pin[^`\n]{0,24}`?([0-9a-f]{7,40})`?/i,
    /`?([0-9a-f]{7,40})`?\s+(?:Raw-CD\s+)?Verifier\b/i,
    /Verifier\s+(?:Rerun|Revision|Pin)\s*[:\-]?\s*[*`\s]*`?([0-9a-f]{7,40})`?/i,
    /Helper\s+Pin\s*[:\-]?\s*[*`\s]*`?([0-9a-f]{7,40})`?/i,
  ];
  let verifierRevision = null;
  for (const pattern of verifierPatterns) { const match = pattern.exec(value); if (match && /[a-f]/i.test(match[1])) { verifierRevision = match[1].toLowerCase(); break; } }
  const stop = new Set(['all', 'passed', 'failed', 'checks', 'check', 'other', 'exit', 'zip', 'raw', 'entries', 'pass', 'fail', 'skip', 'skipped', 'status', 'result', 'results', 'test', 'tests', 'verification', 'release', 'package', 'notes', 'readme', 'verifier', 'rerun', 'bin', 'raw-cd', 'evidence', 'reused', 'rc3', 'rc4']);
  const checkToken = (token, allowSingle = false) => {
    const normalized = String(token || '');
    return /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(normalized) && (allowSingle || normalized.includes('-')) && !stop.has(normalized);
  };
  const failedChecks = extractFailedScopesFromStatement(value);
  const passedSet = new Set();
  for (const line of value.split(/\n+/)) {
    if (/All\s+\d+\s+other\s+checks?\s+passed/i.test(line)) {
      const after = line.slice(line.search(/All\s+\d+\s+other\s+checks?\s+passed/i));
      for (const token of after.matchAll(/`?([a-z][a-z0-9-]{2,50})`?/g)) if (checkToken(token[1], true) && !failedChecks.includes(token[1])) passedSet.add(token[1]);
      continue;
    }
    if (!/(?:all\s+(?:\d+\s+)?(?:other\s+)?checks?\s+passed|—\s*all\s+`?passed`?|all\s+\d+\/\d+\s+(?:CONSOLIDATED\s+)?(?:CHECKS\s+)?PASS)/i.test(line)) continue;
    for (const token of line.matchAll(/`([a-z][a-z0-9-]{2,50})`/g)) if (checkToken(token[1], true) && !failedChecks.includes(token[1])) passedSet.add(token[1]);
  }
  for (const token of [...passedSet]) if (failedChecks.includes(token)) passedSet.delete(token);
  const limitations = [];
  if (/blind\s*spot|normalizes?[^\n.]{0,80}backslash|pass(?:ed)?[^\n.]{0,100}despite/i.test(value)) limitations.push('verifier capability blind spot explicitly identified');
  if (/not\s+(?:the\s+)?final\s+(?:combined\s+)?candidate|not\s+final\s+archive-layout\s+acceptance/i.test(value)) limitations.push('scope boundary: not final combined candidate / not final archive-layout acceptance');
  if (/prior[^\n.]{0,120}(?:runs?|outputs?|evidence)[^\n.]{0,60}(?:preserved|intact)/i.test(value)) limitations.push('prior verifier evidence preserved intact');
  if (/unaffected|remain(?:s|ed)?\s+valid\s+supporting\s+evidence/i.test(value)) limitations.push('unaffected scoped checks remain valid supporting evidence');
  const supersedesPriorVerifiedResults = /\bsupersed(?:ed|es|ing)\b[^\n.]{0,160}(?:prior|earlier|14\/14|overall|archive-layout)|(?:prior|earlier)[^\n.]{0,120}\b(?:superseded|not final archive-layout acceptance)\b|invalidat(?:e|es|ed|ing)\s+(?:an?\s+)?earlier\s+(?:overall\s+)?pass/i.test(value);
  const rawCentralDirectoryCheck = /raw[- ]CD|raw\s+(?:ZIP\s+)?central[- ]directory|PK\\x01\\x02|0x5C|backslash\s+separator/i.test(value);
  const containerMatch = /(\d+)\s*\/\s*(\d+)[`*\s]+(?:raw\s+)?(?:central-directory\s+)?entries[^\n.]{0,100}(?:0x5C|backslash)/i.exec(value) || /(?:0x5C|backslash)[^\n.]{0,100}(\d+)\s*\/\s*(\d+)/i.exec(value);
  const containerDefect = containerMatch ? {kind: 'backslash_path_separators', affectedEntries: Number(containerMatch[1]), totalEntries: Number(containerMatch[2]), rawCentralDirectoryInspected: true, detail: norm(value.slice(Math.max(0, (containerMatch.index || 0) - 120), (containerMatch.index || 0) + 260)).slice(0, 360)} : null;
  const counts = arrOutcomeCounts(outcome);
  const hasSignal = Boolean(verifierRevision || failedChecks.length || passedSet.size || supersedesPriorVerifiedResults || rawCentralDirectoryCheck || containerDefect || outcome.result === 'failed' || outcome.result === 'passed');
  let failedScopeDetail = null;
  if (failedChecks.length) {
    const first = failedChecks[0];
    const index = value.indexOf(first);
    failedScopeDetail = norm(value.slice(Math.max(0, index - 80), index + 280)).slice(0, 420) || null;
  }
  return hasSignal ? {
    verifierRevision, passedChecks: [...passedSet].sort(), failedChecks, failedScopeDetail,
    limitations: unique(limitations), supersedesPriorVerifiedResults,
    rawCentralDirectoryCheck, containerDefect,
    result: outcome.result || null, executionCompleted: outcome.executionCompleted === true,
    counts, testOutcomes: outcome.testOutcomes || [],
  } : null;
}
function arrOutcomeCounts(outcome = {}) { return (outcome.testOutcomes || []).at(-1) || null; }

function extractionContext(comment, matched, artifacts = {names: []}) {
  const text = String(comment.body || '');
  const closedScopes = [];
  for (const match of text.matchAll(/\b(?:no further|no additional)[^.\n]{0,40}(?:QA\s+)?(?:execution|verification)[^.\n]{0,60}\b(?:needed|useful|required)[^.\n]{0,80}/gi)) closedScopes.push(norm(match[0]).slice(0, 240));
  if (/\b(?:no further QA execution is needed|no additional QA execution is useful)\b/i.test(text)) closedScopes.push('exact artifact verification scope closed for further execution');
  const closedAssessment = closedScopes.length > 0 || /\b(?:QA assessment|acknowledgement of QA|acknowledges?[^.\n]{0,80}assessment)\b/i.test(text);
  const doNotRepeat = /\b(?:no further|no additional)[^.\n]{0,50}(?:QA\s+)?(?:execution|verification)[^.\n]{0,50}(?:needed|useful|required)|\bdo not repeat\b|\bno additional (?:QA )?execution\b/i.test(text);
  const nonFinalPattern = /\b(?:rc4[- ]input|non[- ]final|not\s+(?:the\s+)?final|input\s*\/\s*non[- ]final|evaluation build|not a release candidate)\b/i;
  let nonFinal = false;
  const primaryNames = artifacts.names.map(name => name.toLowerCase());
  if (primaryNames.some(name => /eval|input|non[- ]final/i.test(name))) nonFinal = true;
  for (const match of text.matchAll(new RegExp(nonFinalPattern.source, 'gi'))) {
    const context = text.slice(Math.max(0, match.index - 180), Math.min(text.length, match.index + match[0].length + 180)).toLowerCase();
    if (/\b(?:this artifact|this package|these (?:two )?(?:exact )?artifacts|input\s*\/\s*non[- ]final|not a release candidate|evaluation build)\b/.test(context) || primaryNames.some(name => context.includes(name))) { nonFinal = true; break; }
  }
  if (!nonFinal && nonFinalPattern.test(text.slice(0, 360))) nonFinal = true;
  const superseded = [];
  for (const match of text.matchAll(/\b(?:supersedes?|replaces?|superseded|obsoletes?)\s+(?:the\s+)?(?:prior|previous|declared\s+respin|evaluation\s+package)?\s*`?([A-Za-z0-9][A-Za-z0-9_.\/-]{2,80})`?/gi)) superseded.push(match[1]);
  for (const match of text.matchAll(/\b([0-9a-f]{7,40})\s+is\s+superseded\b/gi)) superseded.push(match[1]);
  return {
    closedScopes: unique(closedScopes), closedAssessment, doNotRepeat, nonFinal, supersededEvidence: unique(superseded),
    handoffClosure: /\b(?:agreed|acknowledg(?:e|ed|ement)|no further[^.\n]{0,60}(?:needed|useful)|hold for the corrected|closing|closed)\b/i.test(text),
    ownerDecisionContext: /^\s*(?:#{1,4}\s*)?(?:\*\*)?\s*(?:Owner\s+decisions?|Owner\s+decision\s+received|Decision)\b/im.test(text),
    claimContext: /^\s*(?:#{1,4}\s*)?(?:\*\*)?\s*Claiming\b|\b(?:i\s+am|we\s+are)\s+claiming\b|\bclaiming\s+(?:native\s+)?(?:windows\s+)?(?:qa|verification|review|execution)\b/i.test(text),
    requestContext: /\b(?:requesting\b[^.\n]{0,80}\b(?:re-?verification|verification|re-?run|review|run|check)|request(?:ed|s)?\s+(?:re-?verification|verification|review|re-?run|run|check)|ready\s+for\s+re-?verification|respin\s+ready\s+for\s+re-?verification|re-?verification\s+requested|please\s+(?:verify|review|run|check|carry|continue|keep|prepare|record|confirm|coordinate|handle|land|update|ensure|complete|provide|return|report|resolve|fix|retest|re-?run|mirror|inventory|bring)|awaiting\s+(?:your\s+)?(?:re-?verification|verification|review)|re-?run\s+(?:requested|on)|requesting\s+[A-Z][^.\n]{0,60}(?:re-run|re-verification|verification)|requesting\s+[A-Za-z ]{2,40}\s+re-?run)\b/i.test(text),
    amendmentContext: /\b(?:pin\s+amendment|amended\s+(?:pin|target)|(?:target|pin)\s+is\s+now|respin\s+target|new\s+target\s*(?:pin)?|amendment\s+pin)\b/i.test(text),
    transferContext: /\b(?:transfer\s+provenance|local\s*\/\s*transfer|re-hashed|transfer\s+complete|transferred\s+(?:via|to)|artifact\s+transfer)\b/i.test(text) && /\.(?:zip|tar\.gz|tgz|7z|whl|deb|rpm|dmg|pkg)\b|\barchive\b|\bSHA-?256\b/i.test(text),
    assemblyContext: /\b(?:assembly|evaluation package|notice[- ]only|notices? branch|cut\s+RC\d|transfer complete|requesting[^.\n]{0,40}(?:re-run|verification))\b/i.test(text),
    acknowledgementContext: /\b(?:acknowledg(?:e|es|ed|ement|ing)|agreed?\.?|release engineering acknowledgement)\b/i.test(text),
    directReplyContext: /\b(?:reply to|response to|re:)\b[^\n]{0,200}(?:comment|#issuecomment-|\b(?:blocker|request|finding)\b|\(`?\d{4,}`?\))/i.test(text),
    assessmentContext: (() => {
      const direct = /\b(?:QA\s*[—–:-]|(?:package\s+verification|QA assessment|artifact assessment|independent replay|tooling verification|release candidate gate|verification report|respin gate|assessment|verifier\s+rerun|raw[- ]cd\s+verifier|verifier\s+confirms?|addendum\s+\d*\s*[—-]?[^\n]{0,100}verifier)\b)/i.test(text);
      if (direct) return true;
      const domain = 'verification|verifier|probe|replay|gate|assessment|check|test(?:s|ing)?';
      const result = 'PASS|FAIL|passed|failed|executed|result';
      return new RegExp(`(?:\\b(?:${domain})\\b[\\s\\S]{0,220}\\b(?:${result})\\b|\\b(?:${result})\\b[\\s\\S]{0,220}\\b(?:${domain})\\b)`, 'i').test(text);
    })(),
  };
}

export function extractActionableSubject(comment, {config = null, matched = {}, now = Date.now()} = {}) {
  const text = String(comment.body || '');
  const commentId = String(comment.commentKey || '').split(':').at(-1) || null;
  const outcome = extractOutcome(text);
  const artifacts = extractArtifacts(text);
  const context = extractionContext(comment, matched, artifacts);
  const verificationRun = extractVerificationRunDetails(text, outcome);
  const revisions = explicitRevisions(text, comment, matched);
  const targetRevision = revisions.find(r => r.score >= 60 && !/dependency|tree/i.test(r.label)) || [...revisions].sort((a, b) => b.score - a.score).find(r => !/dependency|tree/i.test(r.label)) || revisions[0] || null;
  const artifactRevision = revisions.find(r => ['artifact_revision', 'labeled_artifact_revision', 'candidate', 'evaluation_or_input_build'].includes(r.label) && !/verifier/i.test(r.label))?.sha || null;
  const branches = unique([...(text.matchAll(BRANCH_TOKEN) || [])].map(m => m[0]).filter(b => b.length <= 120));
  const requestedBranch = /\b(?:requesting|re-?run|verify|verification|on)\b[^`\n]{0,40}`?((?:task|plan|feat|fix|docs|preview|devin|release|integration)\/[A-Za-z0-9_.\-/]+)`?/i.exec(text)?.[1] || null;
  const branchNearTarget = targetRevision ? (branches.find(branch => {
    const idx = text.indexOf(branch);
    const after = text.slice(idx, idx + branch.length + 120);
    return after.includes(targetRevision);
  }) || null) : null;
  const targetBranch = matched.request?.primaryBranch || matched.handoff?.branch || matched.verification?.branch || requestedBranch || branchNearTarget || branches[0] || null;
  const authorRole = comment.roleKey || null;
  const requestedReceivers = extractRequestedReceivers(config, text, {authorRoleKey: authorRole});
  const requestedReceiverRoleKeys = unique(requestedReceivers.map(item => item.roleKey));
  const requestedReceiverRoleKey = requestedReceiverRoleKeys[0] || null;
  const mentionedRoles = unique([...rolesMentioned(config, text), ...(matched.request?.targetRoleKey ? [matched.request.targetRoleKey] : []), ...(matched.handoff?.toRoleKey ? [matched.handoff.toRoleKey] : []), ...(matched.verification?.roleKey ? [matched.verification.roleKey] : [])]);
  const productKey = matched.request?.productKey || matched.handoff?.productKey || matched.verification?.productKey || matched.decision?.productKey || productMentioned(config, text) || null;
  const fallbackReceiver = requestedReceiverRoleKey || matched.request?.targetRoleKey || matched.handoff?.toRoleKey || mentionedRoles.find(r => r !== authorRole) || null;
  const responsibleRoleKey = fallbackReceiver;
  const roleKeys = unique([...mentionedRoles, ...requestedReceiverRoleKeys, authorRole]);
  const lines = text.split(/\r?\n/).map(l => norm(l).replace(/^#+\s*/, '').replace(/^\*\*/, '').replace(/\*\*$/, '')).filter(Boolean);
  const heading = lines.slice(0, 5).find(l => /(?:^|\s)(?:Owner decisions?|verification|gate|assessment|replay|transfer|package|amendment|request|respin|release|notice|forge|respin|decision)/i.test(l)) || lines[0] || '';
  const requestSentence = (text.match(/\b(?:requesting|please|requires?|must|should|awaiting|re-run|re-verification|hold|supersedes?|target is now|pin amendment)[^.\n]{0,160}/i) || [null])[0];
  const completedAssessmentEvidence = Boolean(context.assessmentContext && (outcome.executionCompleted || outcome.result || outcome.testOutcomes.length > 0));
  const explicitAmendment = Boolean(context.amendmentContext && !(completedAssessmentEvidence && !/\b(?:pin\s+amendment|amended\s+(?:pin|target)|(?:target|pin)\s+is\s+now|respin\s+target|new\s+target\s*(?:pin)?)\b/i.test(text)));
  const leadingReport = /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?[^\n]{0,140}\b(?:PASS|FAIL|verdict|assessment|QA\s*[—–:-]|result)\b/i.test(text.slice(0, 360));
  const requestPrimary = Boolean(context.requestContext && !leadingReport);
  let action = 'comment';
  if (context.ownerDecisionContext) action = 'owner_decision';
  else if ((matched.response || matched.acknowledgement) || (context.acknowledgementContext && context.handoffClosure && !context.requestContext) || (context.directReplyContext && /\b(?:matches?|agree[sd]?|confirmed|acknowledged|resolved|closed|accepted)\b/i.test(text))) action = 'handoff_acknowledgement';
  else if (explicitAmendment) action = 'target_amendment';
  else if (context.claimContext) action = 'verification_claim';
  else if (context.assemblyContext && context.requestContext) action = 'verification_request_and_assembly';
  else if (context.transferContext && (outcome.transfer?.observed || artifacts.hashes.length) && !context.requestContext) action = 'artifact_transfer';
  else if (requestPrimary) action = 'verification_request';
  else if (completedAssessmentEvidence) action = 'verification_assessment';
  else if (context.requestContext) action = 'verification_request';
  else if (matched.request) action = 'verification_request';
  else if (matched.handoff) action = 'handoff_request';
  else if (matched.verification) action = 'verification_report';
  else if (matched.decision) action = 'decision';
  else if (context.assessmentContext) action = 'assessment_or_report';
  else if (context.handoffClosure) action = 'completion_or_closeout';
  const actionable = action !== 'comment' && (action !== 'assessment_or_report' || Boolean(outcome.executionCompleted || outcome.result || artifacts.hashes.length || context.closedAssessment || context.nonFinal));
  const genericHeading = /^(?:what this is|overview|summary|context|update|comment|response|details?)$/i.test(norm(heading));
  const whatChanged = norm((!genericHeading && heading) || matched.request?.title || matched.handoff?.title || matched.verification?.title || matched.decision?.title || heading || text.slice(0, 220)).slice(0, 260);
  const requestedAction = action === 'owner_decision' ? 'record owner decision evidence; do not infer authenticated authorization'
    : action === 'verification_claim' ? 'await claimed verification result; avoid duplicate execution and link results to this claim'
    : action.includes('verification_request') ? (requestSentence || 'act on requested verification scope')
      : action === 'target_amendment' ? 're-target outstanding requests to the amended pin/branch; supersede earlier target'
        : action === 'artifact_transfer' ? 'record transfer/receipt identity; verify exact artifact if not already closed'
          : action === 'verification_assessment' ? 'record verification execution/result/compliance separately; avoid duplicate exact-artifact execution when closed'
            : action === 'completion_or_closeout' || action === 'handoff_acknowledgement' ? 'close or acknowledge the addressed obligation without suppressing resulting follow-ups'
              : matched.handoff ? 'acknowledge or act on handoff' : null;
  const urgency = /owner_decision|artifact_transfer|target_amendment|verification_request/.test(action) ? 'high' : (action === 'verification_assessment' ? 'normal' : 'normal');
  const scopeText = norm(text.slice(0, 800));
  const referencedCommentIds = unique([
    ...[...text.matchAll(/(?:#issuecomment-|comments?\s+`?)(\d{4,})/gi)].map(m => m[1]),
    ...[...text.matchAll(/\b(?:blocker|request|finding|assessment|probe)\b[^\d\n]{0,20}(\d{4,12})\b/gi)].map(m => m[1]),
    ...[...text.matchAll(/\b(\d{8,12})\b/g)].map(m => m[1]),
  ]).filter(id => id !== commentId).sort();
  const linkedArtifactHash = artifacts.artifacts.find(item => item.name === artifacts.names[0])?.sha256 || null;
  const transferredHash = artifacts.hashes.find(h => /transferred|re-hashed|local/i.test(h.context))?.sha256 || null;
  const artifactSha256 = ['artifact_transfer', 'verification_assessment', 'verification_request_and_assembly', 'verification_claim', 'assessment_or_report', 'handoff_acknowledgement'].includes(action)
    ? (artifacts.names.length ? (linkedArtifactHash || (context.transferContext ? transferredHash : null)) : (context.transferContext ? transferredHash : null))
    : null;
  return {
    id: commentId ? `actionable:comment:${commentId}` : `actionable:${comment.commentKey || 'comment'}`,
    eventKey: comment.commentKey ? `comment:${comment.commentKey}` : null,
    commentId, sourceUrl: comment.htmlUrl || null, pullNumber: comment.pullNumber || null,
    occurredAt: comment.createdAt || null, observedAt: new Date(now).toISOString(),
    authorLogin: comment.authorLogin || null, authorRoleKey: authorRole,
    evidenceAuthorRoleKey: authorRole,
    requestedReceiverRoleKeys, requestedReceiverRoleKey,
    recipientAttribution: requestedReceiverRoleKey ? {
      basis: requestedReceivers[0].method, alias: requestedReceivers[0].alias, matches: requestedReceivers,
    } : {basis: fallbackReceiver ? (matched.request?.targetRoleKey === fallbackReceiver ? 'matched_request_target' : matched.handoff?.toRoleKey === fallbackReceiver ? 'matched_handoff_recipient' : 'mentioned_non_author_role') : 'unresolved', alias: null, matches: []},
    attributionConfidence: comment.attribution?.confidence || null, attributionRationale: comment.attribution?.rationale || null,
    action, actionable, whatChanged, requestedAction, claimContext: context.claimContext === true,
    productKey, affectedRoleKeys: roleKeys, responsibleRoleKey, targetRoleKeys: requestedReceiverRoleKeys.length ? requestedReceiverRoleKeys : mentionedRoles.filter(r => r !== authorRole),
    previousRevision: revisions.find(r => /previous|earlier|parent/i.test(r.label + ' ' + (r.excerpt || '')) && r.score < 80)?.sha || null,
    currentRevision: targetRevision?.sha || null, targetRevision: targetRevision?.sha || null, targetRevisionBasis: targetRevision?.label || null,
    artifactRevision: artifactRevision || null,
    targetTree: revisions.find(r => r.label === 'tree')?.sha || null, targetBranch,
    supersededEvidence: context.supersededEvidence,
    verificationRequirements: unique([outcome.complianceOutcome ? 'compliance/notices' : null, outcome.testOutcomes.length ? 'test execution/result' : null, outcome.outstandingHardwareChecks.length ? 'outstanding hardware checks' : null, context.nonFinal ? 'non-final input/package status' : null]).filter(Boolean),
    artifactSha256,
    artifactSha256Candidates: artifacts.hashes.map(h => h.sha256), artifactNames: artifacts.names,
    referencedCommentIds,
    transfer: outcome.transfer, receiptSignals: extractReceiptSignals(text), verificationRun, executionCompleted: outcome.executionCompleted, executionStatus: outcome.executionStatus,
    result: outcome.result, testOutcomes: outcome.testOutcomes, exitCodes: outcome.exitCodes, failedChecks: outcome.failedChecks,
    complianceOutcome: outcome.complianceOutcome, outstandingHardwareChecks: outcome.outstandingHardwareChecks,
    reproducibilityLimitations: outcome.reproducibilityLimitations, nonFinal: context.nonFinal,
    closedAssessment: context.closedAssessment, closedScopes: context.closedScopes, doNotRepeat: context.doNotRepeat,
    actionableEvidenceScopes: context.closedScopes.map(scope => ({scope, sourceCommentId: commentId, sourceUrl: comment.htmlUrl || null, reason: 'exact scope assessed and closed for further execution'})),
    sourceEvidence: [{type: 'comment', commentId, url: comment.htmlUrl || null, pullNumber: comment.pullNumber || null, authorLogin: comment.authorLogin || null, excerpt: scopeText.slice(0, 300)}],
    confidence: comment.attribution?.confidence || 'strongly_inferred', urgency,
    dedupeKey: `${action}:${commentId || comment.commentKey || ''}:${targetRevision?.sha || artifactSha256 || productKey || ''}`,
  };
}

export function extractActionableSubjects(comments = [], {config = null, requests = [], handoffs = [], verifications = [], decisions = [], claims = [], acknowledgements = [], now = Date.now()} = {}) {
  const byComment = url => {
    const m = /#issuecomment-(\d+)/.exec(String(url || '')) || /comment[:\s]+(\d+)/i.exec(String(url || ''));
    return m ? m[1] : null;
  };
  const commentOf = record => record?.commentId || byComment(record?.sourceUrl) || byComment(record?.source?.url);
  const requestMap = new Map((requests || []).filter(r => commentOf(r)).map(r => [String(commentOf(r)), r]));
  const handoffMap = new Map((handoffs || []).filter(h => String(h.id || '').includes(':comment:')).map(h => [String(h.id).split(':comment:')[1].split(':')[0], h]));
  const verificationMap = new Map((verifications || []).filter(v => commentOf(v)).map(v => [String(commentOf(v)), v]));
  const claimMap = new Map((claims || []).filter(c => commentOf(c)).map(c => [String(commentOf(c)), c]));
  const decisionMap = new Map((decisions || []).filter(d => commentOf(d)).map(d => [String(commentOf(d)), d]));
  const ackMap = new Map((acknowledgements || []).filter(a => commentOf(a)).map(a => [String(commentOf(a)), a]));
  return (comments || []).map(comment => {
    const id = String(comment.commentKey || '').split(':').at(-1) || commentOf(comment);
    const matched = {request: requestMap.get(id), handoff: handoffMap.get(id), verification: verificationMap.get(id), claim: claimMap.get(id), decision: decisionMap.get(id), acknowledgement: ackMap.get(id)};
    return extractActionableSubject(comment, {config, matched, now});
  }).filter(subject => subject.actionable);
}
