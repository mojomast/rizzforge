// Configuration for observed operations. A project config describes repositories,
// logical roles, products and shared technology boundaries. RizzDAW is the first
// configured project; nothing in the engine is specific to its comment IDs.

const OWNER_ALIASES = new Map([
  ['windows integrator', 'windows-integrator'],
  ['linux coordinator', 'linux-coordinator'],
  ['forge plugin agent', 'forge-plugin'],
  ['forge plugin', 'forge-plugin'],
  ['windows verification agent', 'windows-verification'],
  ['windows verification', 'windows-verification'],
  ['release engineering agent', 'release-engineering'],
  ['release engineering', 'release-engineering'],
  ['shared forge interface agent', 'forge-shared-interface'],
  ['shared forge interface', 'forge-shared-interface'],
  ['shared forge interface agent', 'forge-shared-interface'],
  ['owner', 'human-owner'],
  ['human owner', 'human-owner'],
]);

const SAFE_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SAFE_REPO_PART = /^[A-Za-z0-9_.-]{1,100}$/;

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
  }
  for (const surface of config.sharedSurfaces || []) {
    if (!SAFE_KEY.test(surface.key || '')) throw new ConfigError('invalid shared surface key');
    requireArray(surface.paths || [], 'shared surface paths');
  }
  return config;
}

export function roleMap(config) {
  return new Map(config.roles.map((role) => [role.key, role]));
}

export function productMap(config) {
  return new Map(config.products.map((product) => [product.key, product]));
}

export function ownerRoleKey(config, ownerName) {
  if (typeof ownerName !== 'string') return null;
  const normalized = ownerName.trim().toLowerCase();
  if (OWNER_ALIASES.has(normalized)) {
    const key = OWNER_ALIASES.get(normalized);
    return roleMap(config).has(key) ? key : null;
  }
  for (const role of config.roles) {
    if (role.name.toLowerCase() === normalized) return role.key;
  }
  return null;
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
