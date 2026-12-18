// Configuration for observed operations. A project config describes repositories,
// logical roles, products, shared technology boundaries and optional repository
// conventions. The generic engine must not contain historical project answers.


const SAFE_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAFE_REPO_PART = /^[A-Za-z0-9_.-]{1,100}$/;

function listOfStrings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()) : [];
}

function safeRelativePath(value, label) {
  requireString(value, label);
  if (value.startsWith('/') || value.includes('\\') || value.split('/').some((part) => part === '..' || part === '.')) {
    throw new ConfigError(`${label} must be a safe relative path`);
  }
  return value;
}

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
    this.code = 'invalid_operations_config';
  }
}

function requireArray(value, label) {
  if (!Array.isArray(value)) throw new ConfigError(`${label} must be an array`);
  return value;
}

function requireString(value, label, { optional = false } = {}) {
  if (value === undefined && optional) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > 4000) throw new ConfigError(`${label} must be a non-empty string`);
  return value;
}

function regexArray(value, label) {
  return requireArray(value, label).map((pattern) => {
    try { return new RegExp(pattern); }
    catch { throw new ConfigError(`${label} contains an invalid regular expression`); }
  });
}

export function validateConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ConfigError('config must be an object');
  if (input.schemaVersion !== 1) throw new ConfigError('unsupported config schemaVersion');
  const config = structuredClone(input);
  config.freshnessMinutes = Number.isFinite(config.freshnessMinutes) ? Math.max(1, Math.min(config.freshnessMinutes, 7 * 24 * 60)) : 30;
  config.stallHours = Number.isFinite(config.stallHours) ? Math.max(1, Math.min(config.stallHours, 24 * 365)) : 24;
  config.fullReconcileHours = Number.isFinite(config.fullReconcileHours) ? Math.max(1, Math.min(config.fullReconcileHours, 24 * 30)) : 6;
  config.activeBranchHours = Number.isFinite(config.activeBranchHours) ? Math.max(1, Math.min(config.activeBranchHours, 24 * 365)) : 72;
  config.pollIntervalSeconds = Number.isFinite(config.pollIntervalSeconds) ? Math.max(15, Math.min(config.pollIntervalSeconds, 24 * 3600)) : 120;
  requireString(config.projectKey, 'projectKey');
  requireString(config.displayName, 'displayName');
  const repos = requireArray(config.repositories, 'repositories');
  if (!repos.length) throw new ConfigError('at least one repository is required');
  for (const repo of repos) {
    if (!SAFE_REPO_PART.test(repo.owner || '') || !SAFE_REPO_PART.test(repo.name || '')) throw new ConfigError('invalid repository owner/name');
    requireString(repo.alias || repo.name, 'repository alias');
    requireString(repo.defaultBranch || 'main', 'repository defaultBranch');
    for (const doc of requireArray(repo.documents || [], 'repository documents')) {
      requireString(doc.path, 'document path');
      if (doc.path.split('/').some((part) => part === '..' || part === '.')) throw new ConfigError('document path traversal is not allowed');
      if (doc.refs !== undefined) requireArray(doc.refs, 'document refs').forEach((ref) => requireString(ref, 'document ref'));
    }
    for (const pattern of repo.trackedBranchPatterns || []) {
      try { new RegExp(pattern); } catch { throw new ConfigError('invalid tracked branch pattern'); }
    }
  }
  const roleKeys = new Set();
  for (const role of requireArray(config.roles, 'roles')) {
    if (!SAFE_KEY.test(role.key || '') || roleKeys.has(role.key)) throw new ConfigError('role keys must be unique safe identifiers');
    roleKeys.add(role.key);
    requireString(role.name, 'role name');
    if (!['persistent', 'temporary', 'human', 'advisory'].includes(role.kind)) throw new ConfigError('invalid role kind');
    if (!Array.isArray(role.responsibilities)) throw new ConfigError('role responsibilities must be an array');
    if (!Array.isArray(role.githubLogins)) role.githubLogins = [];
    for (const rule of role.signatureRules || []) {
      try { new RegExp(rule.pattern); } catch { throw new ConfigError('invalid role signature pattern'); }
    }
    for (const pattern of role.branchPatterns || []) {
      try { new RegExp(pattern); } catch { throw new ConfigError('invalid role branch pattern'); }
    }
    if (role.productKeys !== undefined) requireArray(role.productKeys, 'role productKeys').forEach((key) => { if (!SAFE_KEY.test(key || '')) throw new ConfigError('invalid role product key'); });
    if (role.ownerRole !== undefined) requireString(role.ownerRole, 'role ownerRole');
    if (role.briefing !== undefined) {
      if (!role.briefing || typeof role.briefing !== 'object' || Array.isArray(role.briefing)) throw new ConfigError('role briefing must be an object');
      for (const field of ['maxTokens', 'maxChars']) {
        if (role.briefing[field] !== undefined && (!Number.isFinite(Number(role.briefing[field])) || Number(role.briefing[field]) <= 0)) throw new ConfigError(`invalid role briefing ${field}`);
      }
    }
  }
  for (const role of config.roles) {
    if (role.ownerRole !== undefined && !roleKeys.has(role.ownerRole)) throw new ConfigError(`role ${role.key} references unknown ownerRole`);
  }
  const productKeys = new Set();
  for (const product of requireArray(config.products, 'products')) {
    if (!SAFE_KEY.test(product.key || '') || productKeys.has(product.key)) throw new ConfigError('product keys must be unique safe identifiers');
    productKeys.add(product.key);
    requireString(product.name, 'product name');
    requireString(product.repo || repos[0].alias || repos[0].name, 'product repo');
    requireArray(product.branchPatterns || [], 'product branchPatterns').forEach((pattern) => {
      try { new RegExp(pattern); } catch { throw new ConfigError('invalid product branch pattern'); }
    });
    requireArray(product.productionPaths || [], 'product productionPaths');
    requireArray(product.excludeProductionPaths || [], 'product excludeProductionPaths');
    for (const field of ['aliases', 'matchTerms', 'keywords']) {
      if (product[field] !== undefined) requireArray(product[field], `product ${field}`).forEach((term) => requireString(term, `product ${field} term`));
    }
    if (product.platforms !== undefined) requireArray(product.platforms, 'product platforms').forEach((platform) => requireString(platform, 'product platform'));
  }
  for (const role of config.roles) {
    for (const key of role.productKeys || []) if (!productKeys.has(key)) throw new ConfigError(`role ${role.key} references unknown product ${key}`);
  }
  for (const surface of config.sharedSurfaces || []) {
    if (!SAFE_KEY.test(surface.key || '')) throw new ConfigError('invalid shared surface key');
    requireArray(surface.paths || [], 'shared surface paths');
  }
  if (config.architecture !== undefined) {
    if (!config.architecture || typeof config.architecture !== 'object' || Array.isArray(config.architecture)) {
      throw new ConfigError('architecture must be an object');
    }
    const componentKeys = new Set();
    for (const component of requireArray(config.architecture.components || [], 'architecture components')) {
      if (!component || typeof component !== 'object' || !SAFE_KEY.test(component.key || '') || componentKeys.has(component.key)) {
        throw new ConfigError('architecture component keys must be unique safe identifiers');
      }
      componentKeys.add(component.key);
      requireString(component.name, 'architecture component name');
      if (component.summary !== undefined) requireString(component.summary, 'architecture component summary');
      if (component.kind !== undefined) requireString(component.kind, 'architecture component kind');
      if (component.group !== undefined) requireString(component.group, 'architecture component group');
      if (component.layer !== undefined && (!Number.isFinite(Number(component.layer)) || Number(component.layer) < 0 || Number(component.layer) > 12)) throw new ConfigError('architecture component layer must be a number from 0 to 12');
      for (const key of component.productKeys || []) {
        if (!productKeys.has(key)) throw new ConfigError(`architecture component ${component.key} references unknown product ${key}`);
      }
      for (const path of component.paths || []) safeRelativePath(path, 'architecture component path');
      if (component.evidence !== undefined && (typeof component.evidence !== 'object' || Array.isArray(component.evidence))) {
        throw new ConfigError('architecture component evidence must be an object');
      }
    }
    for (const relationship of requireArray(config.architecture.relationships || [], 'architecture relationships')) {
      if (!relationship || typeof relationship !== 'object') throw new ConfigError('architecture relationship must be an object');
      requireString(relationship.from, 'architecture relationship from');
      requireString(relationship.to, 'architecture relationship to');
      if (!componentKeys.has(relationship.from) && !productKeys.has(relationship.from)) throw new ConfigError(`architecture relationship references unknown from ${relationship.from}`);
      if (!componentKeys.has(relationship.to) && !productKeys.has(relationship.to)) throw new ConfigError(`architecture relationship references unknown to ${relationship.to}`);
      if (relationship.type !== undefined && !/^[a-z][a-z0-9_-]{0,31}$/.test(relationship.type)) throw new ConfigError('invalid architecture relationship type');
      if (relationship.label !== undefined) requireString(relationship.label, 'architecture relationship label');
      if (relationship.evidence !== undefined && (typeof relationship.evidence !== 'object' || Array.isArray(relationship.evidence))) {
        throw new ConfigError('architecture relationship evidence must be an object');
      }
    }
  }
  if (config.briefing !== undefined) {
    if (!config.briefing || typeof config.briefing !== 'object' || Array.isArray(config.briefing)) throw new ConfigError('briefing must be an object');
    for (const field of ['targetCoordinatorTokens', 'defaultWorkerTokens', 'defaultTokens', 'noChangeTargetTokens']) {
      if (config.briefing[field] !== undefined && (!Number.isFinite(Number(config.briefing[field])) || Number(config.briefing[field]) <= 0)) throw new ConfigError(`invalid briefing ${field}`);
    }
  }
  if (config.release !== undefined) {
    if (!config.release || typeof config.release !== 'object' || Array.isArray(config.release)) throw new ConfigError('release must be an object');
    if (config.release.version !== undefined) requireString(String(config.release.version), 'release version');
    for (const field of ['readinessDocument', 'ownershipDocument']) {
      if (config.release[field] !== undefined) safeRelativePath(config.release[field], `release ${field}`);
    }
  }
  if (config.conventions !== undefined) {
    if (!config.conventions || typeof config.conventions !== 'object' || Array.isArray(config.conventions)) throw new ConfigError('conventions must be an object');
    for (const field of ['packageScriptPath', 'workspaceManifestPath', 'workspaceAboutPath']) {
      if (config.conventions[field] !== undefined) safeRelativePath(config.conventions[field], `conventions ${field}`);
    }
    for (const workspace of config.conventions.independentWorkspaces || []) {
      if (!workspace || typeof workspace !== 'object') throw new ConfigError('independent workspace conventions must be objects');
      safeRelativePath(workspace.path, 'independent workspace path');
      if (workspace.manifestPath !== undefined) safeRelativePath(workspace.manifestPath, 'independent workspace manifestPath');
      if (workspace.aboutPath !== undefined) safeRelativePath(workspace.aboutPath, 'independent workspace aboutPath');
      if (workspace.packageName !== undefined) requireString(workspace.packageName, 'independent workspace packageName');
    }
    if (config.conventions.driftRules !== undefined && (typeof config.conventions.driftRules !== 'object' || Array.isArray(config.conventions.driftRules))) {
      throw new ConfigError('conventions driftRules must be an object');
    }
  }
  return config;
}

export function roleMap(config) {
  return new Map(config.roles.map((role) => [role.key, role]));
}

export function productMap(config) {
  return new Map(config.products.map((product) => [product.key, product]));
}

function roleAliases(role) {
  const aliases = new Set();
  const add = (value) => {
    if (typeof value !== 'string') return;
    const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!normalized) return;
    aliases.add(normalized);
    const stripped = normalized.replace(/\bagent\b/g, '').replace(/\s+/g, ' ').trim();
    if (stripped) aliases.add(stripped);
  };
  add(role.key); add(role.key.replace(/-/g, ' ')); add(role.name);
  for (const match of String(role.name || '').matchAll(/\(([^)]+)\)/g)) add(match[1]);
  add(String(role.name || '').replace(/\([^)]*\)/g, ''));
  for (const alias of listOfStrings(role.aliases)) add(alias);
  if (role.kind === 'human') { add('owner'); add('human owner'); }
  return aliases;
}

export function ownerRoleKey(config, ownerName) {
  if (typeof ownerName !== 'string') return null;
  const normalized = ownerName.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return null;
  const roles = (config.roles || []).slice().sort((a, b) => Number(b.kind === 'human') - Number(a.kind === 'human'));
  for (const role of roles) {
    if (roleAliases(role).has(normalized)) return role.key;
  }
  return null;
}

export function primaryProduct(config, products = null) {
  const list = (products || config?.products || []).slice();
  return list.find((product) => product.independent !== true) || list[0] || null;
}

export function primaryProductKey(config, products = null) {
  return primaryProduct(config, products)?.key || null;
}

export function independentProducts(config, products = null) {
  return (products || config?.products || []).filter((product) => product.independent === true);
}

export function independentProductKeys(config, products = null) {
  return independentProducts(config, products).map((product) => product.key);
}

export function productTermList(product) {
  return [product.key, product.key.replace(/-/g, ' '), product.name, ...listOfStrings(product.aliases), ...listOfStrings(product.matchTerms), ...listOfStrings(product.keywords)]
    .filter(Boolean).map((value) => value.toLowerCase());
}

export function productForText(config, text, { branch = null, fallback = null, products = null } = {}) {
  const list = products || config?.products || [];
  const value = String(text || '').toLowerCase();
  if (branch) {
    const branchMatches = (config?.products || list).filter((product) => (product.branchPatterns || []).some((pattern) => new RegExp(pattern).test(branch)));
    if (branchMatches.length === 1) return branchMatches[0].key;
    if (branchMatches.length > 1) {
      // Prefer the most specific match by counting alias/term hits in text.
      const scored = branchMatches.map((product) => ({ product, score: scoreProduct(product, value) })).sort((a, b) => b.score - a.score);
      if (scored[0].score > 0) return scored[0].product.key;
    }
  }
  const scored = list.map((product, index) => ({ product, index, score: scoreProduct(product, value) })).filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || (Number(a.product.independent) - Number(b.product.independent)) || a.index - b.index);
  if (scored.length) return scored[0].product.key;
  if (fallback !== undefined) return fallback;
  return primaryProductKey(config, list);
}

function scoreProduct(product, loweredText) {
  if (!loweredText) return 0;
  let score = 0;
  for (const term of productTermList(product)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matches = loweredText.match(new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'g'));
    if (matches) score += Math.max(1, term.length >= 8 ? 2 : 1) * matches.length;
  }
  return score;
}

export function configuredWorkspaceForPath(config, path) {
  const workspaces = config?.conventions?.independentWorkspaces || [];
  return workspaces.find((workspace) => path === workspace.path || path.startsWith(`${workspace.path}/`) || workspace.manifestPath === path || workspace.aboutPath === path) || null;
}

export function configuredWorkspaces(config) {
  return (config?.conventions?.independentWorkspaces || []).map((workspace) => ({
    path: workspace.path,
    packageName: workspace.packageName || null,
    manifestPath: workspace.manifestPath || `${workspace.path}/Cargo.toml`,
    aboutPath: workspace.aboutPath || `${workspace.path}/about.toml`,
  }));
}

export function convention(config, key, fallback = null) {
  const value = config?.conventions?.[key];
  return value === undefined || value === null ? fallback : value;
}

export function repositoryList(config) {
  return config.repositories.map((repo) => ({
    ...repo,
    id: `${repo.owner}/${repo.name}`,
    alias: repo.alias || repo.name,
    defaultBranch: repo.defaultBranch || 'main',
    htmlUrl: `https://github.com/${repo.owner}/${repo.name}`,
  }));
}

export function primaryRepository(config) {
  return repositoryList(config)[0];
}

export function repoMatches(config, repoId) {
  return repositoryList(config).find((repo) => repo.id === repoId || repo.alias === repoId) || null;
}

export function isProductionPath(product, path) {
  const normalized = String(path || '').replace(/^\.\//, '');
  const excluded = (product.excludeProductionPaths || []).some((prefix) => normalized === prefix || normalized.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));
  if (excluded) return false;
  const included = (product.productionPaths || []).some((prefix) => normalized === prefix || normalized.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));
  if (!included) return false;
  if (/(^|\/)(tests?|benches)\//.test(normalized) || /(^|\/)tests?\.rs$/.test(normalized) || /_test\.(rs|py|mjs|js)$/.test(normalized)) return false;
  if (/\.(md|mdx|txt)$/i.test(normalized)) return false;
  return true;
}

export function classifyPaths(config, repoId, paths) {
  const result = { production: [], docs: [], tests: [], ci: [], other: [] };
  const relevantProducts = config.products.filter((product) => (product.repo || config.repositories[0]?.alias) === repoId);
  for (const raw of paths || []) {
    const path = String(raw || '').replace(/^\.\//, '');
    if (!path) continue;
    if (/^\.github\//.test(path)) { result.ci.push(path); continue; }
    if (/(^|\/)(docs?|documentation|handoff|evidence|changes)\//.test(path) || /\.(md|mdx|txt|rst)$/i.test(path) || /^docs\//.test(path) || /^AGENTS\.md$/.test(path)) {
      result.docs.push(path); continue;
    }
    if (/(^|\/)(tests?|benches)\//.test(path) || /(^|\/)tests?\.rs$/.test(path) || /_test\.(rs|py|mjs|js)$/.test(path) || /\.test\.(mjs|js|ts)$/.test(path)) {
      result.tests.push(path); continue;
    }
    if (relevantProducts.some((product) => isProductionPath(product, path))) { result.production.push(path); continue; }
    if (/\.(rs|ts|tsx|js|mjs|py|ps1|sh|toml|json|lock|go)$/i.test(path)) result.production.push(path);
    else result.other.push(path);
  }
  const classification = result.production.length ? 'production'
    : result.tests.length ? 'test_only'
    : result.docs.length ? 'docs_only'
    : result.ci.length ? 'ci_only'
    : result.other.length ? 'other' : 'empty';
  return { ...result, classification };
}

export function productsForBranch(config, branch) {
  return config.products.filter((product) => (product.branchPatterns || []).some((pattern) => new RegExp(pattern).test(branch)));
}

export function trackedBranch(repo, branch) {
  return (repo.trackedBranchPatterns || []).some((pattern) => new RegExp(pattern).test(branch));
}

export function docConfigForPath(repo, path) {
  return (repo.documents || []).find((doc) => doc.path === path) || null;
}

export function safeUrl(url) {
  if (typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol)) return null;
    if (!['github.com', 'www.github.com', 'raw.githubusercontent.com'].includes(parsed.hostname)) return null;
    parsed.username = '';
    parsed.password = '';
    // Preserve fragment anchors (issuecomment links) but never query credentials.
    for (const key of [...parsed.searchParams.keys()]) parsed.searchParams.delete(key);
    return parsed.toString();
  } catch { return null; }
}

export function roleByKey(config, key) {
  return (config?.roles || []).find((role) => role.key === key) || null;
}

export function roleKeys(config) {
  return (config?.roles || []).map((role) => role.key);
}

export function roleProductKeys(config, roleKey) {
  const role = roleByKey(config, roleKey);
  if (!role) return [];
  if (Array.isArray(role.productKeys) && role.productKeys.length) return role.productKeys;
  if (role.kind === 'temporary' && role.ownerRole) return roleProductKeys(config, role.ownerRole);
  return (config?.products || []).map((product) => product.key);
}

export function matchingRolesForProduct(config, productKey) {
  return (config?.roles || []).filter((role) => (role.productKeys || []).includes(productKey)).map((role) => role.key);
}

export function roleKind(config, roleKey) {
  return roleByKey(config, roleKey)?.kind || null;
}

export function roleIsCoordinator(config, roleKey) {
  const role = roleByKey(config, roleKey);
  if (!role) return false;
  if (role.coordinator === true) return true;
  if (role.kind === 'human') return true;
  return /(?:^|[-_ ])(?:coordinator|integrator|lead)(?:$|[-_ ])/i.test(`${role.key} ${role.name}`);
}

export function configuredRoleBudgets(config) {
  const budgets = {};
  for (const role of config?.roles || []) {
    if (role.briefing?.maxTokens) budgets[role.key] = Number(role.briefing.maxTokens);
  }
  return budgets;
}
