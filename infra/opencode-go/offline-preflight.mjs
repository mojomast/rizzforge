// No socket, HTTP or transport code. Runs without network in the broker image.
import { allowanceBound, assertUnusedGrant, BrokerError, generationPaths, id, KEY_PATH, GRANT_PATH,
  LEDGER, loadSecrets, matchGrant } from './broker-security.mjs';

try {
  const [, , grantId, source] = process.argv;
  if (!id(grantId) || !['input', 'staged'].includes(source) || process.argv.length !== 4) throw new Error();
  const paths = source === 'staged' ? generationPaths(grantId) : [KEY_PATH, GRANT_PATH];
  const { key, grant } = await loadSecrets(...paths);
  const policy = matchGrant(grant, { ...grant, grantId }, key, Date.now());
  const charge = allowanceBound(policy);
  if (charge > policy.maxAllowanceUSD || charge > (policy.maxTotalAllowanceUSD ?? policy.maxAllowanceUSD)) {
    throw new BrokerError('go_allowance');
  }
  await assertUnusedGrant(LEDGER, grantId);
  console.log(`Offline preflight passed: ${policy.promptScope ?? 'exact'}, at most ${policy.maxRequests} attempt(s), ` +
    `$${charge.toFixed(8)} reserved per attempt ($${policy.maxAllowanceUSD.toFixed(8)} per-attempt ceiling; ` +
    `$${(policy.maxTotalAllowanceUSD ?? policy.maxAllowanceUSD).toFixed(8)} aggregate ceiling).`);
  console.log('Local files and ledger only: no provider request; live app bindings, prices and billing not verified.');
} catch (error) {
  const reasons = { go_grant_consumed: 'grant ID was used; issue a new ID', go_grant_binding_stale: 'selected ID does not match the grant',
    go_allowance: 'review the per-attempt and cumulative allowance', go_credential_missing: 'key is missing' };
  const why = error instanceof BrokerError && Object.hasOwn(reasons, error.message) ? reasons[error.message] : 'check key, grant, expiry, or ledger';
  console.error(`Offline preflight refused: ${why}. No provider request was sent.`);
  process.exitCode = 1;
}
