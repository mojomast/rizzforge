// Generic role addressing: distinguishes evidence authorship from the receiver
// a request/instruction is addressed to. Roles and aliases come from config;
// no repository-specific role keys, identities or historical answers are stored.

const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const uniq = values => [...new Set(values.filter(Boolean))];
const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const genericTokens = new Set(['agent', 'team', 'shared', 'owner', 'role', 'worker', 'desktop', 'application', 'app', 'project']);
const tokenPattern = /^[a-z][a-z0-9]*$/;

function rolePhrases(role) {
  const name = norm(role?.name || '').replace(/\s+agent$/i, '').toLowerCase();
  return uniq([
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
    const tokens = uniq([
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
