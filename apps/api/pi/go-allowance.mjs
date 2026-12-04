import { isId } from '../../planner/domain.mjs';
import { fail } from '../store.mjs';
import { one } from '../identity/common.mjs';
import { GO_GRAPH_OUTPUT_TOKENS, GO_MODEL_ID, GO_OUTPUT_TOKENS, GO_PROVIDER_ID, isGoModel } from '../../planner/opencode-go/models.mjs';
import { readSelector } from '../../planner/opencode-go/broker-security.mjs';

export const GO_MS = 30_000;
export const GO_INPUT = 2048;
export const GO_OUTPUT = GO_OUTPUT_TOKENS;
export { GO_PROVIDER_ID as GO_PROVIDER, GO_MODEL_ID as GO_MODEL };
export const goGrant = () => {
  const selector = process.env.RIZZFORGE_GO_SELECTOR;
  if (selector !== undefined) {
    try { return selector === 'managed' ? readSelector() : null; } catch { return null; }
  }
  const id = process.env.RIZZFORGE_GO_GRANT_ID;
  return isId(id) ? id : null;
};

const key = row => [row.w, row.p, row.id, row.go_grant_id];
const binding = 'w=$1 AND p=$2 AND turn_id=$3 AND grant_id=$4';
// The API cannot read the secret grant. This is the application-side safety
// bound; only the broker knows the grant's actual cap and USD reservation.
const outputLimit = row => row.plan_binding?.kind === 'graph_plan' ? GO_GRAPH_OUTPUT_TOKENS : GO_OUTPUT;

// The caller holds the workspace settings row lock, so separate projects
// cannot race for a workspace slot, even when an operator rotates the grant.
export async function reserveGo(c, row) {
  if (!isGoModel(row.profile?.[3], row.model_id)) fail(422, 'invalid_fields');
  // Workspace serialization here is not a grant quota. The broker reserves
  // that quota atomically using the trusted grant policy and its own ledger.
  if (await one(c, `SELECT 1 FROM rf_pi_go_allowance WHERE w=$1 AND turn_id=$2`, [row.w, row.id])) {
    fail(429, 'pi_go_grant_consumed');
  }
  if (await one(c, `SELECT 1 FROM rf_pi_go_allowance WHERE w=$1
    AND (phase='reserved' OR busy_until>clock_timestamp()) LIMIT 1`, [row.w])) fail(429, 'rate_limited');
  await c.query(`INSERT INTO rf_pi_go_allowance(w,p,turn_id,grant_id,profile_id,profile_revision,
    config_revision,provider_id,model_id,source_ids,charged_output,reserved_output_limit) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)`,
  [...key(row), row.profile[0], row.profile[1], row.config_revision, row.profile[3], row.model_id, JSON.stringify(row.source_ids), outputLimit(row)]);
}

// This commit is the irreversible boundary. A process death after this commit
// cannot distinguish no write, a partial permit, or a completed upstream POST.
// Also keep the workspace slot for the broker's maximum lifetime after handoff
// unless verified usage settles it sooner. Refuse a pending historical row
// if its persisted bound no longer matches this turn mode; do not reinterpret
// the old allowance or let it understate a new upstream attempt.
export async function permitGo(c, row) {
  if (!isGoModel(row.profile?.[3], row.model_id)) return false;
  const { rowCount } = await c.query(`UPDATE rf_pi_go_allowance SET phase='uncertain',
    busy_until=clock_timestamp()+$5*interval '1ms' WHERE ${binding} AND phase='reserved'
    AND profile_id=$6 AND profile_revision=$7 AND config_revision=$8 AND provider_id=$9 AND model_id=$10 AND source_ids=$11
    AND reserved_output_limit=$12`,
  [...key(row), GO_MS, row.profile[0], row.profile[1], row.config_revision, row.profile[3], row.model_id, JSON.stringify(row.source_ids), outputLimit(row)]);
  return rowCount === 1;
}

export async function settleGo(c, row, outcome) {
  if (!row.permitted) {
    await c.query(`DELETE FROM rf_pi_go_allowance WHERE ${binding} AND phase='reserved'`, key(row));
  } else if (outcome) {
    await c.query(`UPDATE rf_pi_go_allowance SET phase='settled',busy_until=NULL,charged_input=$5,charged_output=$6,billing_source=$7,used_allowance_usd=$8
      WHERE ${binding} AND phase='uncertain'`, [...key(row), outcome.inputTokens, outcome.outputTokens, outcome.billingSource, outcome.allowance]);
  }
  // No confirmed outcome after permit: retain the worst-case charge forever;
  // busy_until prevents any overlapping replacement during the uncertainty.
}
