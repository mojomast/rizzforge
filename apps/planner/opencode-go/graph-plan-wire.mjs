import { exact, isId, isRevision } from '../domain.mjs';
import { strictJSON } from './broker-wire.mjs';

const artifactTypes = new Set(['note', 'requirement', 'acceptance', 'work_package']);
const edgeTypes = new Set(['depends_on', 'implements', 'verifies', 'derived_from', 'decorative']);
const maxOperations = 60;
export const INVALID_GRAPH_PLAN = 'invalid_graph_plan';
export const GRAPH_PLAN_TRUNCATED = 'graph_plan_truncated';
export const GRAPH_PLAN_TOO_LARGE = 'graph_plan_too_large';
export const GRAPH_TEXT_BYTES = 16 * 1024;
export const GRAPH_RESULT_BYTES = 64 * 1024;
export { GO_GRAPH_OUTPUT_TOKENS as GRAPH_OUTPUT_TOKENS } from './models.mjs'; // receipt ceiling, not an authorization
export const GRAPH_CONTROL_BYTES = 128;
export const relayIpcCodes = Object.freeze(['relay_frame_before_permit', 'relay_frame_after_permit',
  'relay_invalid_frame', 'relay_result_too_large', 'relay_eof_before_result', 'relay_sdk_error']);
export const isGraphResultError = code => [INVALID_GRAPH_PLAN, GRAPH_PLAN_TRUNCATED, GRAPH_PLAN_TOO_LARGE].includes(code);

export const isGraphOpIndex = index => Number.isSafeInteger(index) && index >= 0 && index < maxOperations;
const decline = opIndex => ({ graphError: INVALID_GRAPH_PLAN, ...(opIndex === undefined ? {} : { opIndex }) });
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
  if (!Array.isArray(tuple)) return;
  const [verb, x, y, z, w] = tuple;
  if (verb === 'c' && tuple.length === 5) return { action: 'createArtifact', ref: x, type: y, title: z, text: w };
  if (verb === 'u' && tuple.length === 4) return { action: 'updateArtifact', id: x, title: y, text: z };
  if ((verb === '+' || verb === '-') && tuple.length === 4) return { action: verb === '+' ? 'addEdge' : 'removeEdge', type: x, from: y, to: z };
}

export function graphCandidateFromText(text, baseRevision) {
  // Only a bare JSON object can be a candidate. A prose reply (including any
  // embedded example) is never extracted or interpreted as a plan.
  if (!text.trimStart().startsWith('{')) return;
  let value;
  try { value = strictJSON(text); } catch { return decline(); }
  if (!exact(value, ['summary', 'ops']) || !label(value.summary, 256) || !operationList(value.ops)) return decline();
  const operations = [];
  for (const [opIndex, tuple] of value.ops.entries()) {
    const op = expand(tuple);
    if (!validOperation(op)) return decline(opIndex);
    operations.push(op);
  }
  return { graphPlan: { baseRevision, summary: value.summary, operations } };
}
