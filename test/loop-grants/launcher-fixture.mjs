import { createHash } from 'node:crypto';
import { chown, mkdir, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';

const [action, id, revision, arg] = process.argv.slice(2);
const hash = text => createHash('sha256').update(text).digest('hex');
const prompt = 'How should we review this change?';
const modelId = 'deepseek-v4.1-flash';
const scope = { grantId: id, workspaceId: 'fixture-workspace', projectId: 'fixture-project', actorId: 'fixture-actor',
  profileId: 'fixture-profile', profileRevision: 1, configRevision: Number(revision), modelId, promptSha256: hash(prompt) };

if (action === 'write') {
  await mkdir(arg, { mode: 0o700 });
  const key = `synthetic-${id}-key-only`;
  const grant = { ...scope, expiresAt: new Date(Date.now() + 300_000).toISOString(), policy: {
    dedicatedAccount: true, extraUsageDisabled: true, creditSpendingDisabled: true, autoRefillDisabled: true,
    balanceUSD: 0, verifiedAt: new Date().toISOString(), keySha256: hash(key), maxAllowanceUSD: 0.014, maxRequests: 1,
    worstInputUSDPerMTok: 3, worstOutputUSDPerMTok: 15, maxInputTokens: 2048, maxOutputTokens: 512, maxDurationMs: 30_000,
  } };
  for (const [name, body] of [['key', key], ['grant', JSON.stringify(grant)]]) {
    const path = join(arg, name);
    await writeFile(path, `${body}\n`, { mode: 0o400, flag: 'wx' });
    await chown(path, 999, 999);
  }
} else if (action === 'ask' || action === 'abandon') {
  const body = JSON.stringify({ binding: { ...scope, turnId: arg }, body: { model: modelId, stream: true, max_tokens: 512,
    stream_options: { include_usage: true }, messages: [
      { role: 'system', content: 'Give a short, plain-text collaboration suggestion. Do not take any actions. If the canvas preview tool is available, you may use it once with the exact user request (trim surrounding spaces) and no accompanying text.' },
      { role: 'user', content: prompt },
    ] } });
  const result = await new Promise((resolve, reject) => {
    const req = request({ socketPath: '/run/rizzforge-go-broker/broker.sock', path: '/chat', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, async res => {
      try {
        let data = '';
        for await (const part of res) data += part;
        resolve(res.statusCode === 200 && data.includes('Synthetic reply only.') ? 'ok' : JSON.parse(data).code);
      } catch (error) { reject(error); }
    });
    let drop;
    if (action === 'abandon') {
      drop = setInterval(() => {
        void stat('/var/lib/rizzforge-go/.fixture-drop').then(() => req.destroy(new Error('fixture abandoned')), () => {});
      }, 20);
      req.once('close', () => clearInterval(drop));
    }
    req.on('error', error => {
      if (error.message === 'fixture abandoned') resolve('client_abandoned');
      else reject(error);
    }).end(body);
  });
  console.log(result);
} else {
  throw new Error('unknown fixture operation');
}
