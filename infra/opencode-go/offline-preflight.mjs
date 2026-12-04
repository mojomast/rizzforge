// No socket, HTTP or transport code. Runs without network in the broker image.
import { allowanceBound, assertUnusedGrant, BrokerError, effectivePolicy, generationPaths, id, KEY_PATH, GRANT_PATH,
  LEDGER, loadSecrets, matchGrant } from './broker-security.mjs';

try {
  const [, , grantId, source] = process.argv;
  if (!id(grantId) || !['input', 'staged'].includes(source) || process.argv.length !== 4) throw new Error();
  const paths = source === 'staged' ? generationPaths(grantId) : [KEY_PATH, GRANT_PATH];
  const { key, grant } = await loadSecrets(...paths);
  const policy = matchGrant(grant, { ...grant, grantId }, key, Date.now());
  const ordinary = effectivePolicy(policy, false);
  const graph = effectivePolicy(policy, true);
  const charge = allowanceBound(graph);
  const ceiling = policy.maxTotalAllowanceUSD ?? policy.maxAllowanceUSD;
  if (charge > policy.maxAllowanceUSD || charge > ceiling) {
    throw new BrokerError('go_allowance');
  }
  await assertUnusedGrant(LEDGER, grantId);
  console.log(`Offline preflight passed: ${policy.promptScope ?? 'exact'}, at most ${policy.maxRequests} attempt(s), ` +
    `$${policy.maxAllowanceUSD.toFixed(8)} per-attempt ceiling; $${ceiling.toFixed(8)} aggregate ceiling.`);
  console.log(`Broker worst-case per attempt: ordinary ${ordinary.maxOutputTokens} output tokens ` +
    `($${allowanceBound(ordinary).toFixed(8)}); explicit graph ${graph.maxOutputTokens} output tokens ($${charge.toFixed(8)}). ` +
    'The app reports conservative token bounds for unsettled turns, not secret grant reservations.');
  console.log('Local files and ledger only: no provider request; live app bindings, prices and billing not verified.');
} catch (error) {
  const reasons = { go_grant_consumed: 'grant ID was used; issue a new ID', go_grant_binding_stale: 'selected ID does not match the grant',
    go_allowance: 'review the per-attempt and cumulative allowance', go_credential_missing: 'key is missing' };
  const why = error instanceof BrokerError && Object.hasOwn(reasons, error.message) ? reasons[error.message] : 'check key, grant, expiry, or ledger';
  console.error(`Offline preflight refused: ${why}. No provider request was sent.`);
  process.exitCode = 1;
}
