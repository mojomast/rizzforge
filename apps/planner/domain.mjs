import { createHash } from 'node:crypto';

export class PlannerError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export const fail = (code) => { throw new PlannerError(code); };
export const isId = (x) => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(x);
export const isRevision = (x) => Number.isSafeInteger(x) && x > 0;
export const exact = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x) &&
  Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
const plain = (x, max) => typeof x === 'string' && x.trim().length > 0 && x.length <= max && x.isWellFormed() && !/[<>\u0000-\u001f\u007f]/u.test(x);
const ids = (x, max = 16) => Array.isArray(x) && x.length > 0 && x.length <= max && x.every(isId) && new Set(x).size === x.length;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const copy = structuredClone;

/** Renderer/operation allowlist; generated values are text, never HTML or actions. */
export function validateCandidate(x) {
  if (!exact(x, ['changes', 'sourceIds', 'widget']) || !ids(x.sourceIds) || !Array.isArray(x.changes) ||
      x.changes.length < 1 || x.changes.length > 8) fail('invalid_output');
  const targets = new Set();
  for (const change of x.changes) {
    if (!exact(change, ['kind', 'id', 'value']) || !isId(change.id) || targets.has(change.id)) fail('invalid_output');
    targets.add(change.id);
    if (change.kind === 'set_requirement') {
      const r = change.value;
      if (!exact(r, ['statement', 'acceptanceIds']) || !plain(r.statement, 500) || !ids(r.acceptanceIds, 8)) fail('invalid_output');
    } else if (change.kind === 'rename_note') {
      if (!plain(change.value, 120)) fail('invalid_output');
    } else if (change.kind === 'move_package') {
      if (!Number.isSafeInteger(change.value) || change.value < 1 || change.value > 128) fail('invalid_output');
    } else fail('invalid_output');
  }
  if (x.widget !== null && (!exact(x.widget, ['type', 'label', 'objectIds']) || x.widget.type !== 'selection' ||
      !plain(x.widget.label, 120) || !ids(x.widget.objectIds))) fail('invalid_output');
  return copy(x);
}

export function makeProposal(id, selection, raw) {
  const { changes, sourceIds, widget } = validateCandidate(raw);
  const selected = new Map(selection.map((r) => [r.id, r]));
  const links = [...sourceIds, ...(widget?.objectIds ?? []), ...changes.flatMap(({ id, kind, value }) =>
    kind === 'set_requirement' ? [id, ...value.acceptanceIds] : [id])];
  if (links.some((link) => !selected.has(link))) fail('invalid_link');
  const types = { set_requirement: 'requirement', rename_note: 'note', move_package: 'work_package' };
  if (changes.some(({ id, kind, value }) => selected.get(id).type !== types[kind] ||
      (kind === 'set_requirement' && value.acceptanceIds.some((link) => selected.get(link).type !== 'acceptance_criterion')))) fail('invalid_link');
  const baseRevisions = selection.map(({ id, revision }) => ({ id, revision }));
  return { proposal: { id, revision: 1, state: 'open', changes, baseRevisions, sourceIds }, widget };
}

/** Single-process domain fixture. Replace the synchronous transaction with the app's ACL + store. */
export function createPlanningDomain({ authorize, artifacts }) {
  const scope = (x) => JSON.stringify([x.workspaceId, x.projectId]);
  const key = (ctx, id) => JSON.stringify([scope(ctx), id]);
  const rows = new Map(artifacts.map((a) => [key(a, a.id), copy(a)]));
  const proposals = new Map();
  const snapshots = new Map();
  const auth = (ctx, action, id) => {
    if (!['actorId', 'workspaceId', 'projectId'].every((k) => isId(ctx?.[k])) ||
        authorize(ctx, action, id) !== true) fail('not_found');
  };
  const read = (ctx, id) => {
    auth(ctx, 'read', id);
    const row = rows.get(key(ctx, id));
    if (!row || row.deleted) fail('not_found');
    return row;
  };
  const prepare = (ctx, selectedIds) => {
    auth(ctx, 'invoke');
    if (!ids(selectedIds)) fail('invalid_selection');
    // Only projections defined for the model; never pass raw artifact records, headers, or tokens.
    return selectedIds.map((id) => {
      const { revision, type, title, text, updatedAt } = read(ctx, id);
      return { id, revision, type, title: String(title ?? '').slice(0, 120), text: String(text ?? '').slice(0, 700),
        ...(typeof updatedAt === 'string' && { updatedAt: updatedAt.slice(0, 32) }) };
    });
  };
  function checkChanges(ctx, changes) {
    const next = new Map();
    for (const { kind, id, value } of changes) {
      const row = read(ctx, id);
      const base = { ...row, revision: row.revision + 1 };
      if (kind === 'set_requirement' && row.type === 'requirement') {
        if (value.acceptanceIds.some((link) => read(ctx, link).type !== 'acceptance_criterion')) fail('invalid_link');
        next.set(id, { ...base, text: value.statement, acceptanceIds: value.acceptanceIds });
      } else if (kind === 'rename_note' && row.type === 'note') next.set(id, { ...base, title: value });
      else if (kind === 'move_package' && row.type === 'work_package') next.set(id, { ...base, batch: value });
      else fail('invalid_link');
    }
    if ([...next.values()].some((row) => row.type === 'work_package')) {
      const packages = new Map([...rows.values()].filter((r) => scope(r) === scope(ctx) && !r.deleted && r.type === 'work_package').map((r) => [r.id, next.get(r.id) ?? r]));
      for (const row of packages.values()) {
        // Only authoritative dependencies; presentation arrows never enter this check.
        for (const id of row.dependsOn ?? []) {
          if (!packages.has(id) || packages.get(id).batch >= row.batch) fail('prerequisite_conflict');
        }
      }
    }
    return next;
  }
  return Object.freeze({
    prepare,
    getArtifact: (ctx, id) => copy(read(ctx, id)),
    stage(ctx, invocation, selection, raw) {
      auth(ctx, 'invoke');
      const id = invocation.id;
      const { proposal, widget } = makeProposal(id, selection, raw);
      if (proposal.baseRevisions.some(({ id, revision }) => read(ctx, id).revision !== revision)) fail('stale');
      checkChanges(ctx, proposal.changes);
      const address = key(ctx, id);
      if (proposals.has(address)) fail('conflict');
      proposals.set(address, { proposal, widget, provenance: { ...invocation, ...ctx } });
      return copy({ proposal, widget });
    },
    preview(ctx, id) {
      auth(ctx, 'preview', id);
      const item = proposals.get(key(ctx, id));
      if (!item) fail('not_found');
      for (const base of item.proposal.baseRevisions) read(ctx, base.id);
      return copy(item);
    },
    apply(ctx, id, { expectedRevision, baseRevisions }) {
      auth(ctx, 'apply', id);
      const proposal = proposals.get(key(ctx, id))?.proposal;
      if (!proposal) fail('not_found');
      if (proposal.state !== 'open' || proposal.revision !== expectedRevision || !Array.isArray(baseRevisions) ||
          baseRevisions.length !== proposal.baseRevisions.length) fail('conflict');
      const supplied = new Map(baseRevisions.map((b) => {
        if (!exact(b, ['id', 'revision']) || !isId(b.id) || !isRevision(b.revision)) fail('conflict');
        return [b.id, b.revision];
      }));
      if (proposal.baseRevisions.some(({ id, revision }) => supplied.get(id) !== revision)) fail('conflict');
      for (const { id } of proposal.changes) auth(ctx, 'edit', id);
      const current = proposal.baseRevisions.map(({ id }) => read(ctx, id));
      if (current.some((row, i) => row.revision !== proposal.baseRevisions[i].revision)) {
        proposal.state = 'stale'; proposal.revision++;
        fail('stale');
      }
      const next = checkChanges(ctx, proposal.changes);
      // A changed linked record advances the specification draft revision, never an approved export.
      for (const spec of rows.values()) {
        if (spec.type !== 'specification' || spec.deleted || scope(spec) !== scope(ctx)) continue;
        const seen = new Set();
        const pending = [...spec.artifactIds];
        while (pending.length) {
          const target = pending.pop();
          if (next.has(target)) { next.set(spec.id, { ...spec, revision: spec.revision + 1 }); break; }
          if (seen.has(target)) continue;
          seen.add(target);
          const row = rows.get(key(ctx, target));
          pending.push(...(row?.acceptanceIds ?? []), ...(row?.sourceIds ?? []));
        }
      }
      for (const [target, row] of next) rows.set(key(ctx, target), row.type === 'specification' ? row : { ...row, sourceIds: [...proposal.sourceIds] });
      proposal.state = 'accepted'; proposal.revision++;
      return copy(proposal);
    },
    previewSpecification(ctx, id) {
      auth(ctx, 'preview_spec', id);
      return copy(materialize(ctx, id));
    },
    approve(ctx, id, { expectedRevision, snapshotDigest }) {
      auth(ctx, 'approve', id);
      const snapshot = materialize(ctx, id);
      const row = read(ctx, id);
      if (snapshot.digest !== snapshotDigest || row.revision !== expectedRevision) fail('stale');
      const address = key(ctx, snapshotDigest);
      if (snapshots.has(address)) fail('conflict');
      snapshots.set(address, { ...snapshot, approverId: ctx.actorId });
      return { id, revision: row.revision, state: 'approved', digest: snapshotDigest, artifactIds: [...row.artifactIds] };
    },
    exportSnapshot(ctx, hash) {
      const snapshot = snapshots.get(key(ctx, hash));
      if (!snapshot) fail('not_found');
      auth(ctx, 'export', snapshot.specificationId);
      for (const { id } of snapshot.manifest.artifacts) auth(ctx, 'read', id);
      return copy(snapshot);
    },
  });

  function materialize(ctx, id) {
    const spec = read(ctx, id);
    if (spec.type !== 'specification') fail('not_found');
    const revisions = new Map();
    const include = (target) => {
      if (revisions.has(target)) return;
      const { id, revision, type, title, text, acceptanceIds, sourceIds } = read(ctx, target);
      revisions.set(id, { id, revision, type, title: title ?? '', text: text ?? '',
        acceptanceIds: [...(acceptanceIds ?? [])].sort(), sourceIds: [...(sourceIds ?? [])].sort() });
      for (const link of [...(acceptanceIds ?? []), ...(sourceIds ?? [])]) include(link);
    };
    for (const target of spec.artifactIds) include(target);
    const records = [...revisions.keys()].sort().map((target) => revisions.get(target));
    const json = JSON.stringify({ specificationId: id, revision: spec.revision, artifacts: records });
    const escape = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]).replace(/[^\S ]/g, ' ').replace(/[!#*()[\]`_\\~]/g, '\\$&');
    const markdown = `# ${escape(spec.title ?? id)}\n\n` + records.map((r) =>
      `## ${escape(r.title || r.id)}\n\n${escape(r.text)}\n`).join('\n');
    const manifest = { jsonDigest: digest(json), markdownDigest: digest(markdown), artifacts: records.map(({ id, revision }) => ({ id, revision })) };
    return { specificationId: id, digest: digest(JSON.stringify(manifest)), markdown, json, manifest };
  }
}
