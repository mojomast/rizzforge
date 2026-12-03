import { exact, fail, isId, isRevision } from '../domain.mjs';
import { strictJSON } from './broker-wire.mjs';

const artifactTypes = new Set(['note', 'requirement', 'acceptance', 'work_package']);
const edgeTypes = new Set(['depends_on', 'implements', 'verifies', 'derived_from', 'decorative']);
const maxOperations = 60;
// Graph plans are text-only. Reject escaped controls and link targets in the
// decoded strings, not merely in the provider's JSON serialization.
const label = (value, max) => typeof value === 'string' && value.length <= max && !!value.trim() && value.isWellFormed() &&
  !/[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && !/\b(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|javascript:|data:|www\.)|\]\s*\(/iu.test(value);

function validOperation(op) {
  switch (op?.action) {
    case 'createArtifact':
      return exact(op, ['action', 'ref', 'type', 'title', 'text']) && isId(op.ref) && artifactTypes.has(op.type) &&
        label(op.title, 256) && label(op.text, 12000);
    case 'updateArtifact':
      return exact(op, ['action', 'id', 'title', 'text']) && isId(op.id) && label(op.title, 256) && label(op.text, 12000);
    case 'addEdge':
    case 'removeEdge':
      return exact(op, ['action', 'type', 'from', 'to']) && edgeTypes.has(op.type) && isId(op.from) && isId(op.to);
    default: return false;
  }
}

const operationList = ops => Array.isArray(ops) && ops.length >= 1 && ops.length <= maxOperations;
export const validGraphPlan = plan => exact(plan, ['baseRevision', 'summary', 'operations']) && isRevision(plan.baseRevision) &&
  label(plan.summary, 256) && operationList(plan.operations) && [...plan.operations].every(validOperation);

function expand(tuple) {
  if (!Array.isArray(tuple)) fail('invalid_output');
  const [verb, x, y, z, w] = tuple;
  if (verb === 'c' && tuple.length === 5) return { action: 'createArtifact', ref: x, type: y, title: z, text: w };
  if (verb === 'u' && tuple.length === 4) return { action: 'updateArtifact', id: x, title: y, text: z };
  if ((verb === '+' || verb === '-') && tuple.length === 4) return { action: verb === '+' ? 'addEdge' : 'removeEdge', type: x, from: y, to: z };
  fail('invalid_output');
}

export function graphPlanFromText(text, baseRevision) {
  // Only a bare JSON object can be a candidate. A prose reply (including any
  // embedded example) is never extracted or interpreted as a plan.
  if (!text.trimStart().startsWith('{')) return;
  let value;
  try { value = strictJSON(text); } catch { fail('invalid_output'); }
  if (!exact(value, ['summary', 'ops']) || !operationList(value.ops)) fail('invalid_output');
  const plan = { baseRevision, summary: value.summary, operations: value.ops.map(expand) };
  if (!validGraphPlan(plan)) fail('invalid_output');
  return plan;
}
