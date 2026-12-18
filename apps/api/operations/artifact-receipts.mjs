// RizzForge v2.4 artifact receipt/lifecycle conventions. Pure, read-only module.
// Receipts are delivery/provenance evidence, not verification verdicts, product
// defects, release authorization or dispatch instructions.
export const ARTIFACT_RECEIPT_STAGES = Object.freeze([
  'BUILD_COMPLETE', 'ARTIFACT_HASHED', 'TRANSFER_INITIATED', 'AVAILABLE_TO_RECEIVER',
  'RECEIVER_HASH_VERIFIED', 'VERIFICATION_CLAIMED', 'VERIFICATION_COMPLETE', 'ACCEPTED', 'REJECTED',
]);
export const RECEIPT_ACTOR_FIELDS = Object.freeze(['sender', 'intermediary', 'intendedReceiver', 'verifier']);
const STAGE_PATTERNS = [
  ['BUILD_COMPLETE', /\bBUILD_COMPLETE\b|\bbuild\s+(?:is\s+)?complete(?:d)?\b/i],
  ['ARTIFACT_HASHED', /\bARTIFACT_HASHED\b|\b(?:artifact|package)\s+(?:was\s+)?hashed\b/i],
  ['TRANSFER_INITIATED', /\bTRANSFER_INITIATED\b|\btransfer\s+(?:was\s+)?initiated\b|\bdelivery\s+(?:started|initiated)\b/i],
  ['AVAILABLE_TO_RECEIVER', /\bAVAILABLE_TO_RECEIVER\b|\bavailable\s+to\s+(?:the\s+)?(?:receiver|recipient)\b|\battached\s+(?:the\s+)?(?:artifact|zip|package)\b/i],
  ['RECEIVER_HASH_VERIFIED', /\bRECEIVER_HASH_VERIFIED\b|\breceiver\s+(?:independently\s+)?(?:re-?hash(?:ed)?|hash\s+verified|verified\s+hash)\b|\b(?:receiver|recipient)\s+(?:confirmed|verified)\s+(?:sha-?256|hash)/i],
  ['VERIFICATION_CLAIMED', /\bVERIFICATION_CLAIMED\b|\b(?:claiming|claimed)\s+(?:native\s+)?(?:windows\s+)?(?:qa|verification|review)\b/i],
  ['VERIFICATION_COMPLETE', /\bVERIFICATION_COMPLETE\b|\bverification\s+(?:complete|completed|finished)\b/i],
  ['ACCEPTED', /\bACCEPTED\b|\b(?:verdict|assessment|result|status|state)\s*[:=—-]\s*\*{0,2}ACCEPTED\b/],
  ['REJECTED', /\bREJECTED\b|\b(?:verdict|assessment|result|status|state)\s*[:=—-]\s*\*{0,2}REJECTED\b/],
];
const uniq = values => [...new Set(values.filter(Boolean))];
const cleanActor = value => {
  const v = String(value || '').trim().toLowerCase();
  return v && /^[a-z][a-z0-9-]{1,39}$/.test(v) && !/^(?:the|a|an|receiver|recipient|artifact|package|build|test|this|that|its|for|out|then|morning|hashes|instructions|priority|replacement|scope|session|real|fix|fail|tal|olchain)$/.test(v) ? v : null;
};
export function parseReceiptSignals(text) {
  const value = String(text || '');
  const stages = [];
  for (const [stage, pattern] of STAGE_PATTERNS) if (pattern.test(value)) stages.push(stage);
  const actor = pattern => cleanActor(pattern.exec(value)?.[1] || null);
  const actors = {
    sender: actor(/\b(?:sender|sent\s+by)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    intermediary: actor(/\b(?:intermediary|relayed\s+by)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    intendedReceiver: actor(/\b(?:intended[- ]receiver|receiver|recipient)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    verifier: actor(/\b(?:independent[- ]verifier|verifier|qa)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
  };
  const filtered = Object.fromEntries(Object.entries(actors).filter(([, value]) => value));
  return {stages: uniq(stages), actors: Object.keys(filtered).length ? filtered : null};
}
export function reconcileReceiptTimeline(observations = []) {
  const ordered = observations.slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
  const stages = [];
  for (const obs of ordered) {
    const parsed = obs.receiptSignals || parseReceiptSignals(`${obs.whatChanged || ''} ${obs.requestedAction || ''}`);
    for (const stage of parsed.stages) stages.push({
      stage, commentId: obs.commentId || null, sourceUrl: obs.sourceUrl || null, occurredAt: obs.occurredAt || null,
      actors: parsed.actors || null, provenance: obs.provenance || null,
    });
  }
  const byStage = {};
  for (const item of stages) byStage[item.stage] = item;
  const latest = stages.at(-1) || null;
  const accepted = Boolean(byStage.ACCEPTED && !byStage.REJECTED);
  const rejected = Boolean(byStage.REJECTED && !byStage.ACCEPTED);
  const receiverHashVerified = Boolean(byStage.RECEIVER_HASH_VERIFIED);
  const available = Boolean(byStage.AVAILABLE_TO_RECEIVER);
  const claimed = Boolean(byStage.VERIFICATION_CLAIMED);
  const verificationComplete = Boolean(byStage.VERIFICATION_COMPLETE);
  const deliveryBlocked = (!receiverHashVerified && (byStage.TRANSFER_INITIATED || !available)) ? (available ? 'awaiting_receiver_hash_verification' : 'awaiting_artifact_attachment_or_receipt') : null;
  return {
    stages, stageStates: Object.fromEntries(Object.entries(byStage).map(([k, v]) => [k, {commentId: v.commentId, occurredAt: v.occurredAt, sourceUrl: v.sourceUrl, actors: v.actors}])),
    currentStage: latest?.stage || null, latestAt: latest?.occurredAt || null,
    sender: stages.map(s => s.actors?.sender).find(Boolean) || null,
    intermediary: stages.map(s => s.actors?.intermediary).find(Boolean) || null,
    intendedReceiver: stages.map(s => s.actors?.intendedReceiver).find(Boolean) || null,
    independentVerifier: stages.map(s => s.actors?.verifier).find(Boolean) || null,
    availableToReceiver: available, receiverHashVerified, verificationClaimed: claimed, verificationComplete,
    accepted, rejected, deliveryBlocked,
    note: deliveryBlocked ? 'Delivery/attachment is incomplete; this does not establish a product defect or justify a replacement build.' : null,
  };
}
export function reconcileReceiptsByArtifact({subjects = [], packages = []} = {}) {
  const out = new Map();
  const subjectList = Array.isArray(subjects) ? subjects : [];
  for (const subject of subjectList) {
    const sha = String(subject.artifactSha256 || '').toLowerCase() || null;
    const names = (Array.isArray(subject.artifactNames) ? subject.artifactNames : []).map(x => String(x).toLowerCase());
    const matches = Array.isArray(packages) ? packages.filter(pkg => (sha && pkg.sha256 && String(pkg.sha256).toLowerCase() === sha) || (!sha && names.length && pkg.name && names.includes(String(pkg.name).toLowerCase()))) : [];
    if (matches.length !== 1) continue;
    const key = matches[0].sha256 || matches[0].name;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(subject);
  }
  return Object.fromEntries([...out.entries()].map(([key, list]) => [key, reconcileReceiptTimeline(list)]));
}
