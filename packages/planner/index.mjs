import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { validate } from './schema.mjs';

const schema = JSON.parse(readFileSync(new URL('../../contracts/compiler-input.schema.json', import.meta.url), 'utf8'));
const sets = ['dependsOn', 'resources', 'ownedPaths', 'requirements', 'acceptance', 'capabilities'];
export const ascii = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// RFC 8785 serialization for I-JSON values already validated at the boundary.
// Write keys directly; assigning sorted keys to an object reorders integer keys.
export function canonicalJSON(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJSON(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export const digest = value => createHash('sha256').update(canonicalJSON(value), 'utf8').digest('hex');

function fail(code, message, extras) {
  throw Object.assign(new Error(message), { status: 422, code }, extras);
}

function scopeKey(key, allowDirectory) {
  const parts = (allowDirectory ? key.replace(/\/$/, '') : key).toLowerCase().split('/');
  if (parts.some(part => !/^[a-z0-9_.-]+$/.test(part) || part === '.' || part === '..' || part.endsWith('.') || part === '.git')) {
    fail('invalid_input', 'Invalid ownership path or exclusive resource key.');
  }
  return parts.join('/');
}

const overlaps = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

function checkScopes(keys) {
  const members = new Set();
  for (const key of keys) {
    if (members.has(key)) fail('invalid_input', 'Aliased ownership paths or resource keys.');
    members.add(key);
  }
  for (const key of members) {
    for (let slash = key.indexOf('/'); slash >= 0; slash = key.indexOf('/', slash + 1)) {
      if (members.has(key.slice(0, slash))) fail('invalid_input', 'Overlapping ownership paths or resource keys.');
    }
  }
}

function checkCycles(packages, byId) {
  const visited = new Set();
  const positions = new Map();
  for (const { id } of packages) {
    if (visited.has(id)) continue;
    const stack = [];
    const enter = id => { positions.set(id, stack.length); stack.push({ id, next: 0 }); };
    enter(id);
    while (stack.length) {
      const frame = stack.at(-1);
      const deps = byId.get(frame.id).dependsOn;
      if (frame.next === deps.length) {
        visited.add(frame.id);
        positions.delete(frame.id);
        stack.pop();
        continue;
      }
      const dep = deps[frame.next++];
      if (positions.has(dep)) {
        const cycle = stack.slice(positions.get(dep)).map(f => f.id).concat(dep);
        fail('cycle', 'Dependency cycle.', { cycle });
      }
      if (!visited.has(dep)) enter(dep);
    }
  }
}

// Pure: the caller can persist the returned frozen input without mutating the request.
export function preparePlan(input) {
  const issue = validate(schema, input);
  if (issue) fail('invalid_input', 'Invalid compiler input.', { fields: [{ path: issue, code: 'invalid_input' }] });
  const packages = input.packages.map(pkg => ({ ...pkg,
    ...Object.fromEntries(sets.map(key => [key, [...pkg[key]].sort()]))
  })).sort((a, b) => ascii(a.id, b.id));
  const byId = new Map(packages.map(p => [p.id, p]));
  if (byId.size !== packages.length) fail('invalid_input', 'Duplicate package ID.');
  const conflicts = new Map();
  const dependents = new Map(packages.map(p => [p.id, []]));
  const indegree = new Map();
  for (const pkg of packages) {
    if (![pkg.title, pkg.verification, pkg.handoff].every(s => s.trim())) fail('invalid_input', 'Package instructions must not be blank.');
    const paths = pkg.ownedPaths.map(p => scopeKey(p, true));
    const resources = pkg.resources.map(r => scopeKey(r, false));
    checkScopes(paths);
    checkScopes(resources);
    conflicts.set(pkg.id, { paths, resources });
    indegree.set(pkg.id, pkg.dependsOn.length);
    for (const dep of pkg.dependsOn) {
      if (!byId.has(dep)) fail('unknown_dependency', 'Unknown prerequisite package.');
      dependents.get(dep).push(pkg);
    }
  }
  checkCycles(packages, byId);
  const waves = [];
  const ordered = (a, b) => a.priority - b.priority || ascii(a.id, b.id);
  let eligible = packages.filter(p => !p.dependsOn.length).sort(ordered);
  while (eligible.length) {
    const selected = [];
    const paths = [];
    const resources = [];
    const remaining = [];
    for (const pkg of eligible) {
      const keys = conflicts.get(pkg.id);
      if (selected.length >= input.maxParallel || keys.paths.some(a => paths.some(b => overlaps(a, b))) ||
          keys.resources.some(a => resources.some(b => overlaps(a, b)))) {
        remaining.push(pkg);
        continue;
      }
      selected.push(pkg);
      for (const path of keys.paths) paths.push(path);
      for (const resource of keys.resources) resources.push(resource);
    }
    waves.push({ index: waves.length + 1, packages: selected.map(p => p.id), gates: [...new Set(selected.map(p => p.gate).filter(Boolean))].sort() });
    let added = false;
    for (const pkg of selected) for (const successor of dependents.get(pkg.id)) {
      const next = indegree.get(successor.id) - 1;
      indegree.set(successor.id, next);
      if (next === 0) { remaining.push(successor); added = true; }
    }
    eligible = added ? remaining.sort(ordered) : remaining;
  }
  const normalizedInput = { ...input, packages };
  return { input: normalizedInput, manifest: { compilerVersion: '1', planDigest: digest(normalizedInput), waves } };
}

export const compilePlan = input => preparePlan(input).manifest;
