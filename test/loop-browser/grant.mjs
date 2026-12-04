// Invoked with synthetic scope JSON on stdin in the offline sidecar only.
import { createHash, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
let input = '';
for await (const chunk of process.stdin) input += chunk;
const { workspaceId, projectId, actorId, profileId, profileRevision, configRevision, text, scale } = JSON.parse(input);
const hash = value => createHash('sha256').update(value).digest('hex');
const key = randomBytes(32).toString('hex');
const now = Date.now();
const grant = { grantId: 'synthetic-grant', workspaceId, projectId, actorId, profileId, profileRevision, configRevision,
  modelId: 'deepseek-v4.1-flash', promptSha256: hash(text || 'synthetic'), expiresAt: new Date(now + 300_000).toISOString(),
  policy: { dedicatedAccount: true, extraUsageDisabled: true, creditSpendingDisabled: true, autoRefillDisabled: true,
    balanceUSD: 0, verifiedAt: new Date(now - 1000).toISOString(), keySha256: hash(key), maxAllowanceUSD: scale ? 0.14 : 0.014,
    worstInputUSDPerMTok: 3, worstOutputUSDPerMTok: 15, maxRequests: 3, maxTotalAllowanceUSD: scale ? 0.42 : 0.042, promptScope: 'any', maxInputTokens: 2048,
    maxOutputTokens: scale ? 8192 : 512, maxDurationMs: 30_000 } };
await writeFile('/run/secrets/opencode-go-key', key + '\n', { mode: 0o400, flag: 'wx' });
await writeFile('/run/secrets/opencode-go-grant', JSON.stringify(grant) + '\n', { mode: 0o400, flag: 'wx' });
