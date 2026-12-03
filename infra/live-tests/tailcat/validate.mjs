// Offline record checker. Neither submitted receipts nor topology claims are attested here.
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const plan = JSON.parse(readFileSync(new URL('plan.json', import.meta.url), 'utf8'));
const bound = 64 * 1024;
const digest = /^[a-f0-9]{64}$/;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, key) => Object.hasOwn(o, key);
const fields = (v, keys, exact = true) => object(v) && (!exact || keys.length === Object.keys(v).length) &&
  Object.keys(v).every(k => keys.includes(k));
const receipt = v => typeof v === 'string' && digest.test(v);
const inputKeys = [...new Set(Object.values(plan.stages).flatMap(stage => stage.inputs))];
const assert = (ok, code) => { if (!ok) throw new Error(code); };
const keys = ['version', 'base', 'profile', 'hosts', 'peerReceipt', 'inputs', 'stages'];
const statuses = ['observed', 'failed', 'blocked', 'not-run'];

export function validate(record) {
  assert(fields(record, keys) && record.version === plan.version && record.base === plan.base, 'invalid-record');
  const { profile, hosts, peerReceipt, inputs, stages } = record;
  assert(['unassigned', 'fixture', 'operator'].includes(profile), 'invalid-profile');
  assert(hosts === null || (fields(hosts, ['server', 'client']) && receipt(hosts.server) && receipt(hosts.client)), 'invalid-host-references');
  assert(profile !== 'unassigned' || hosts === null, 'ineligible-host-references');
  assert(peerReceipt === null || receipt(peerReceipt), 'invalid-peer-reference');
  assert(peerReceipt === null || (profile === 'operator' && hosts !== null && hosts.server !== hosts.client), 'ineligible-peer-reference');
  assert(fields(inputs, inputKeys, false) && Object.values(inputs).every(receipt), 'invalid-input-references');
  assert(fields(stages, Object.keys(plan.stages), false), 'unknown-stage');
  const topology = profile === 'fixture' ? 'fixture-only' : hosts === null ? 'unassigned' :
    hosts.server === hosts.client ? 'same-host' : peerReceipt === null ? 'peer-unverified' : 'peer-reference-unverified';
  const summary = {};
  const complete = id => summary[id].observationsComplete;
  for (const [id, stage] of Object.entries(plan.stages)) {
    const checks = own(stages, id) ? stages[id] : {};
    assert(fields(checks, stage.checks, false), 'unknown-check');
    const eligible = stage.profile === 'fixture' ? profile === 'fixture' :
      stage.profile === 'operator' && topology === 'peer-reference-unverified';
    const missingInputs = stage.inputs.filter(key => !own(inputs, key));
    const pendingStages = stage.requires.filter(dep => !complete(dep));
    const readiness = stage.profile === 'unavailable' ? 'capability-blocked' :
      !eligible ? 'profile-or-peer-blocked' : missingInputs.length || pendingStages.length ? 'prerequisites-blocked' : 'recordable';
    const result = {};
    for (const name of stage.checks) {
      if (!own(checks, name)) { result[name] = 'not-run'; continue; }
      const check = checks[name];
      assert(fields(check, ['status', 'evidence', 'elapsedMs'], false) && statuses.includes(check.status), 'invalid-check-record');
      const exercised = check.status === 'observed' || check.status === 'failed';
      assert(!exercised || readiness === 'recordable', 'stage-not-recordable');
      assert(exercised ? receipt(check.evidence) : !own(check, 'evidence'), 'invalid-evidence-reference');
      if (name === 'stream-cutoff' && exercised) {
        // An absent measurement is allowed only for a failure (e.g. no closure).
        assert(check.status === 'failed' && !own(check, 'elapsedMs') ||
          Number.isSafeInteger(check.elapsedMs) && check.elapsedMs >= 0, 'invalid-cutoff-measurement');
        assert(check.status !== 'observed' || check.elapsedMs <= plan.cutoffBoundMs, 'cutoff-outside-bound');
      } else {
        assert(!own(check, 'elapsedMs'), 'unexpected-measurement');
      }
      result[name] = check.status;
    }
    summary[id] = { acceptanceIds: stage.acceptance, readiness, missingInputs, pendingStages, checks: result,
      observationsComplete: stage.checks.every(name => result[name] === 'observed') };
  }
  return { record: 'valid', topology, physicalAcceptance: 'not-assessed', stages: summary };
}

function load(path) {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(path, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > bound) throw new Error();
    const buf = Buffer.alloc(bound + 1);
    let size = 0;
    for (let n; size < buf.length && (n = readSync(fd, buf, size, buf.length - size, null));) size += n;
    if (size > bound) throw new Error();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, size)));
  } finally {
    closeSync(fd);
  }
}

function main(args) {
  let record;
  let code = 'usage';
  if (args.length === 1 && !args[0].startsWith('-') && !args[0].startsWith('/dev/')) {
    try { record = load(args[0]); } catch { code = 'unreadable-record'; }
  }
  if (record !== undefined) {
    try {
      console.log(JSON.stringify(validate(record), null, 2));
      return;
    } catch (err) { code = err.message; } // validate() uses only constant diagnostics.
  }
  console.error(JSON.stringify({ record: 'invalid', code, physicalAcceptance: 'not-assessed' }));
  process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
