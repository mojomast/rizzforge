// Shared canonical operational-state snapshot used to verify that coordinate,
// complete, sources, investigate, Observed Board and release dashboard all
// represent the same underlying observed state. Pure, read-only and generic.
import {classifyReleaseBlocker} from './operational-entities.mjs';

const arr = value => Array.isArray(value) ? value : [];
const uniq = values => [...new Set(values.filter(Boolean))];

const ARTIFACT_RELATIONSHIPS = new Set(['supersedes', 'replacement_for', 'rebuilt_from', 'transferred_copy_of', 'payload_equivalent_to']);
const normalizeCheckToken = value => String(value || '').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 100);
const normalizeDigest = value => { const text = String(value || '').trim().toLowerCase(); return /^[0-9a-f]{16,128}$/.test(text) ? text : null; };
const digestAlgorithmOf = value => String(value || 'sha256').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'sha256';

const RECEIPT_STAGE_ORDER = ['BUILD_COMPLETE','ARTIFACT_HASHED','TRANSFER_INITIATED','AVAILABLE_TO_RECEIVER','RECEIVER_HASH_VERIFIED','VERIFICATION_CLAIMED','VERIFICATION_COMPLETE','ACCEPTED','REJECTED'];
const RECEIPT_STAGE_PATTERNS = [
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
function parseReceiptSignalsInline(text, existing = null) {
  if (existing?.stages?.length) return existing;
  const value = String(text || ''); const stages = [];
  for (const [stage, pattern] of RECEIPT_STAGE_PATTERNS) if (pattern.test(value)) stages.push(stage);
  const actor = pattern => { const v = String(pattern.exec(value)?.[1] || '').trim().toLowerCase(); return v && /^[a-z][a-z0-9-]{1,39}$/.test(v) && !/^(the|a|an|receiver|recipient|artifact|package|build|test|this|that|its|for|out|then|morning|hashes|instructions|priority|replacement|scope|session|real|fix|fail|tal|olchain)$/.test(v) ? v : null; };
  const actors = {
    sender: actor(/\b(?:sender|sent\s+by)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    intermediary: actor(/\b(?:intermediary|relayed\s+by)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    intendedReceiver: actor(/\b(?:intended[- ]receiver|receiver|recipient)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
    verifier: actor(/\b(?:independent[- ]verifier|verifier|qa)\s*[:=—-]\s*([a-z][a-z0-9-]{1,40})\b/i),
  };
  const filtered = Object.fromEntries(Object.entries(actors).filter(([, v]) => v));
  return {stages: uniq(stages), actors: Object.keys(filtered).length ? filtered : null};
}
function buildReceiptLifecycle(observations = []) {
  const ordered = observations.slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
  const stages = [];
  for (const obs of ordered) {
    const signals = parseReceiptSignalsInline(`${obs.whatChanged || ''} ${obs.requestedAction || ''} ${obs.sourceEvidenceText || ''}`, obs.receiptSignals);
    for (const stage of arr(signals.stages)) if (RECEIPT_STAGE_ORDER.includes(stage)) stages.push({stage, commentId: obs.commentId || null, sourceUrl: obs.sourceUrl || null, occurredAt: obs.occurredAt || null, actors: signals.actors || null});
  }
  if (!stages.length) return null;
  const byStage = {}; for (const item of stages) byStage[item.stage] = item;
  const available = Boolean(byStage.AVAILABLE_TO_RECEIVER), receiverHashVerified = Boolean(byStage.RECEIVER_HASH_VERIFIED);
  const deliveryBlocked = !receiverHashVerified && (byStage.TRANSFER_INITIATED || !available) ? (available ? 'awaiting_receiver_hash_verification' : 'awaiting_artifact_attachment_or_receipt') : null;
  const latest = stages.at(-1);
  return {
    stages, stageStates: Object.fromEntries(Object.entries(byStage).map(([k, v]) => [k, {commentId: v.commentId, occurredAt: v.occurredAt, sourceUrl: v.sourceUrl, actors: v.actors}])),
    currentStage: latest.stage, latestAt: latest.occurredAt || null,
    sender: stages.map(x => x.actors?.sender).find(Boolean) || null,
    intermediary: stages.map(x => x.actors?.intermediary).find(Boolean) || null,
    intendedReceiver: stages.map(x => x.actors?.intendedReceiver).find(Boolean) || null,
    independentVerifier: stages.map(x => x.actors?.verifier).find(Boolean) || null,
    availableToReceiver: available, receiverHashVerified, verificationClaimed: Boolean(byStage.VERIFICATION_CLAIMED), verificationComplete: Boolean(byStage.VERIFICATION_COMPLETE),
    accepted: Boolean(byStage.ACCEPTED && !byStage.REJECTED), rejected: Boolean(byStage.REJECTED && !byStage.ACCEPTED),
    deliveryBlocked, note: deliveryBlocked ? 'Delivery/attachment or receiver hash verification is incomplete; this does not establish a product defect or justify a replacement build.' : null,
  };
}


const WILDCARD_SCOPE = new Set(['', 'any', '*', 'all', 'platform-independent', 'environment-independent', 'unknown-unspecified']);
const scopeToken = value => String(value || '').trim().toLowerCase().replace(/[\s_/]+/g, '-').replace(/[^a-z0-9.+-]/g, '');
const scopeList = value => {
  if (Array.isArray(value)) return uniq(value.flatMap(scopeList));
  if (value && typeof value === 'object') return uniq(Object.entries(value).filter(([, v]) => v === true || typeof v === 'string' || typeof v === 'number').map(([k, v]) => scopeToken(v === true ? k : `${k}-${v}`)));
  return uniq(String(value || '').split(/[;,|]+/).map(scopeToken));
};
function inferDimensionTokens(text) {
  const raw = String(text || '').toLowerCase();
  const out = [];
  const add = (pattern, token) => { if (pattern.test(raw)) out.push(token); };
  add(/\bwindows\b|\bwin64\b|\bmsvc\b|\bwin32\b/, 'platform:windows');
  add(/\blinux\b|\bubuntu\b|\bdebian\b|\bposix\b/, 'platform:linux');
  add(/\bmacos\b|\bdarwin\b|\bosx\b/, 'platform:macos');
  add(/\bwarp\b|\bsoftware-rasterizer\b|\bsoftware-renderer\b/, 'hardware:warp');
  add(/\bphysical[- ]gpu\b|\breal[- ]gpu\b|\bdiscrete[- ]gpu\b/, 'hardware:physical-gpu');
  add(/\bphysical[- ]audio\b|\breal[- ]speaker\b|\breal[- ]audio\b|\bwasapi\b|\basio\b/, 'hardware:physical-audio');
  add(/\bnull[- ]backend\b|\bno[- ]audio[- ]backend\b|\bnull[- ]audio\b/, 'hardware:null-backend');
  add(/\bcommercial[- ]daw\b|\bdaw[- ]host\b|\breaper\b|\bcubase\b|\bableton\b|\bstudio-one\b|\bfl-studio\b/, 'execution:commercial-daw');
  add(/\bstandalone[- ]harness\b|\bstandalone\b|\bcli[- ]harness\b|\bheadless[- ]harness\b/, 'execution:standalone-harness');
  add(/\brelease[- ]profile\b|\brelease[- ]build\b|\boptimized[- ]build\b/, 'profile:release');
  add(/\bdebug[- ]profile\b|\bdebug[- ]build\b/, 'profile:debug');
  return out;
}
function applicabilityOf(run, subject = {}, productKey = null) {
  const app = (run && typeof run.evidenceApplicability === 'object' && run.evidenceApplicability) || (run && typeof run.applicability === 'object' && run.applicability) || {};
  const scopeObj = run && run.scope && typeof run.scope === 'object' ? run.scope : {};
  const envObj = run && run.environment && typeof run.environment === 'object' ? run.environment : {};
  const combos = [];
  const collect = (candidate) => { if (candidate) combos.push(...inferDimensionTokens(candidate)); };
  for (const v of [run?.platform, app.platform, app.platforms, scopeObj.platform, envObj.platform, envObj.os]) { for (const t of scopeList(v)) { if (WILDCARD_SCOPE.has(t)) combos.push(`platform:${t}`); else combos.push(`platform:${t}`); } }
  for (const v of [run?.hardwareRequirements, app.hardware, app.hardwareRequirements, scopeObj.hardware, scopeObj.hardwareRequirements, envObj.hardwareRequirements, envObj.hardware, run?.backend, app.backend, scopeObj.backend, envObj.backend]) { for (const t of scopeList(v)) combos.push(`hardware:${t}`); }
  for (const v of [run?.executionScope, app.executionScope, app.host, scopeObj.executionScope, scopeObj.host, scopeObj.integration, envObj.executionScope, envObj.host, run?.integration, run?.harness]) { for (const t of scopeList(v)) combos.push(`execution:${t}`); }
  for (const v of [run?.profile, app.profile, run?.buildProfile, app.buildProfile, scopeObj.profile, envObj.profile, envObj.buildProfile]) { for (const t of scopeList(v)) combos.push(`profile:${t}`); }
  for (const v of [run?.environment, app.environment, run?.context, app.context, run?.scope, app.scope]) { if (typeof v === 'string') collect(v); else collect(JSON.stringify(v || '')); }
  for (const v of [run?.checkScope, app.checkScope, scopeObj.checkScope]) collect(v);
  const explicitProduct = run?.productKey || app.productKey || subject.productKey || productKey || null;
  const dimensions = {platform: [], hardware: [], execution: [], profile: [], capability: [], product: []};
  for (const token of combos) {
    const idx = token.indexOf(':');
    if (idx < 0) continue;
    const dim = token.slice(0, idx);
    const val = token.slice(idx + 1);
    if (dimensions[dim] && !dimensions[dim].includes(val)) dimensions[dim].push(val);
  }
  // Normalize hardware alternatives: WARP is a software backend, not physical GPU.
  if (dimensions.hardware.includes('software-rasterizer')) dimensions.hardware.push('warp');
  if (explicitProduct) dimensions.product = [scopeToken(explicitProduct)];
  // Material verifier capability: structural capabilities are sticky and must be
  // covered by any later evidence that would clear a failure produced by them.
  const caps = new Set(['standard']);
  if (run?.rawCentralDirectoryCheck === true) caps.add('raw-cd');
  if (run?.containerDefect === true) caps.add('container-defect');
  if (run?.scopeComplete === true || run?.applicableScope === 'all') caps.add('scope-complete');
  for (const v of [run?.capability, app.capability, run?.capabilities, app.capabilities, scopeObj.capability]) for (const t of scopeList(v)) if (t) caps.add(t);
  if (typeof run?.capability === 'string') for (const t of scopeList(run.capability)) if (t) caps.add(t);
  dimensions.capability = [...caps];
  for (const key of Object.keys(dimensions)) dimensions[key] = uniq(dimensions[key]).sort();
  return dimensions;
}
function scopeLabel(scope) {
  const parts = [];
  for (const dim of ['product', 'platform', 'hardware', 'execution', 'profile', 'capability']) {
    const values = arr(scope?.[dim]).filter(v => v && v !== 'standard');
    if (values.length) parts.push(`${dim}=${values.join('+')}`);
  }
  return parts.join(';') || 'generic';
}
function checkNameEnvSpecific(check) {
  const raw = String(check || '').toLowerCase();
  return /windows|win64|msvc|linux|posix|macos|gpu|warp|audio|wasapi|asio|null-backend|commercial-daw|daw-|reaper|cubase|ableton|studio-one|standalone|harness|release|debug|profile/.test(raw);
}
function dimensionCompatible(failureValues, passValues, {allowUnspecifiedFailure = false} = {}) {
  const f = uniq(arr(failureValues).filter(v => v && !WILDCARD_SCOPE.has(v)));
  const p = uniq(arr(passValues).filter(v => v && !WILDCARD_SCOPE.has(v)));
  const fWild = arr(failureValues).some(v => ['any', '*', 'all', 'platform-independent', 'environment-independent'].includes(v));
  const pWild = arr(passValues).some(v => ['any', '*', 'all', 'platform-independent', 'environment-independent'].includes(v));
  if (pWild || fWild) return true;
  if (!f.length && !p.length) return true; // genuinely unspecified/platform-independent evidence
  if (!f.length) return allowUnspecifiedFailure; // generic failure may be cleared by evidence in a concrete environment
  if (!p.length) return false; // pass with missing scope metadata cannot silently clear scoped evidence
  return p.some(value => f.includes(value));
}
function applicabilityCompatible(failureScope, passScope, check = null) {
  const allowGenericFailure = !checkNameEnvSpecific(check);
  for (const dim of ['product', 'platform', 'hardware', 'execution', 'profile']) {
    if (!dimensionCompatible(failureScope?.[dim], passScope?.[dim], {allowUnspecifiedFailure: dim !== 'product' && allowGenericFailure})) return false;
  }
  // Capability is monotonic: a pass must cover every capability that produced the failure.
  const failureCaps = uniq(arr(failureScope?.capability).filter(v => v && v !== 'standard'));
  const passCaps = uniq(arr(passScope?.capability));
  const passWild = passCaps.some(v => ['any', '*', 'all'].includes(v));
  if (!passWild && failureCaps.some(cap => !passCaps.includes(cap))) return false;
  return true;
}
function runIsCompleteReplacement(run) {
  if (String(run?.result || '').toLowerCase() !== 'passed') return false;
  if (arr(run.failedChecks).length) return false;
  if (run.scopeComplete === true || run.applicableScope === 'all') return true;
  const requested = uniq(arr(run.requestedChecks));
  const passed = uniq(arr(run.passedChecks));
  const unavailable = uniq([...arr(run.unavailableChecks), ...arr(run.skippedChecks)]);
  if (run.complete === true) return true;
  if (requested.length && requested.every(check => passed.includes(check)) && !unavailable.length) return true;
  // A narrow pass with only a subset of checks does not establish completeness
  // for an unscoped historical failure; completeness must be explicit or cover
  // the requested scope.
  return false;
}
function dedupeRuns(runs) {
  const seen = new Set(); const out = [];
  for (const run of runs) {
    const key = [run.commentId, run.occurredAt, run.verifierRevision, run.result, arr(run.failedChecks).join(','), arr(run.passedChecks).join(','), scopeLabel(run.applicability)].join('|');
    if (seen.has(key)) continue; seen.add(key); out.push(run);
  }
  return out;
}


// Pure typed artifact/verification reducer. The independent offline regression
// replay evaluates this function in isolation, so keep it self-contained.
export function summarizeObservedPackages(entities = {}, activeCandidate = null) {
  const map = new Map();
  const unresolvedObservations = [];
  let unresolvedSequence = 0;
  const makeEntry = ({name = null, sha256 = null, digestAlgorithm = null, sourceRevision = null, artifactType = null, variant = null, productKey = null, repository = null, sourceUrl = null, nonFinal = false}) => ({
    name: name || null, names: name ? [name] : [], sha256: sha256 || null,
    digestAlgorithm: sha256 ? (digestAlgorithm || 'sha256') : null,
    sourceRevision: sourceRevision || null, sourceTree: null,
    productKey: productKey || null, repository: repository || null,
    artifactKind: artifactType || 'observed_artifact', artifactType: artifactType || 'observed_artifact', packageVariant: variant || null,
    nonFinal: nonFinal === true || /eval|input|non[- ]final|rebuild/i.test(`${name || ''}`),
    identityResolution: sha256 ? (name ? 'exact_digest_and_filename' : 'exact_digest_filename_absent') : (name ? 'unresolved_missing_digest' : 'unresolved_missing_identity'),
    filename: name || null, filenameIsDescriptiveOnly: true,
    relationships: [], unresolvedEvidence: [],
    transferExactMatch: false, transferMismatch: false, complianceOutcome: null, scopedComplianceOutcome: null,
    executionResult: null, packageFullyCompliant: null, sourceRevisionSource: null,
    closedForFurtherExecution: false, closedScopes: [], sourceUrl: sourceUrl || null, sourceCommentIds: [], verificationRuns: [], firstObservedAt: null,
  });
  const addName = (entry, name) => {
    if (!name) return;
    const clean = String(name).trim();
    if (!clean) return;
    if (!entry.name) { entry.name = clean; entry.filename = clean; }
    if (!entry.names.some(existing => existing.toLowerCase() === clean.toLowerCase())) entry.names.push(clean);
  };
  const exactKey = (digest, algorithm) => `digest:${algorithm || 'sha256'}:${digest}`;
  const addRelationships = (entry, raw = []) => {
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    for (const item of list) {
      if (!item) continue;
      const type = typeof item === 'string' ? item : (item.type || item.relationship || item.kind || null);
      if (!type || !ARTIFACT_RELATIONSHIPS.has(String(type).toLowerCase())) continue;
      const normalized = typeof item === 'string' ? {type: String(item).toLowerCase()} : {
        type: String(type).toLowerCase(),
        targetSha256: normalizeDigest(item.targetSha256 || item.sha256 || item.targetDigest || null),
        targetDigestAlgorithm: item.targetDigestAlgorithm || item.digestAlgorithm || null,
        targetName: item.targetName || item.filename || null,
        targetRevision: item.targetRevision || item.revision || null,
        targetCommentId: item.targetCommentId || item.commentId || null,
        source: item.source || 'recorded_relationship',
        transfersVerification: false,
      };
      const key = `${normalized.type}|${normalized.targetSha256 || ''}|${normalized.targetName || ''}|${normalized.targetRevision || ''}`;
      if (!entry.relationships.some(existing => `${existing.type}|${existing.targetSha256 || ''}|${existing.targetName || ''}|${existing.targetRevision || ''}` === key)) entry.relationships.push(normalized);
    }
  };
  // 1. Declared release artifacts: exact digest entries or explicitly unresolved
  // name-only entries. A name is never used to merge two known digests.
  for (const artifact of arr(entities.release_artifact)) {
    const name = artifact.name || null;
    const sha = normalizeDigest(artifact.sha256 || null);
    if (!name && !sha) continue;
    const algorithm = digestAlgorithmOf(artifact.digestAlgorithm || artifact.sha256Algorithm);
    const key = sha ? exactKey(sha, algorithm) : `unresolved-release:${artifact.id || name}:${++unresolvedSequence}`;
    let entry = map.get(key);
    if (!entry) {
      entry = makeEntry({name, sha256: sha, digestAlgorithm: algorithm, sourceRevision: artifact.revision || null, artifactType: artifact.kind || (artifact.distribution ? `private_${artifact.distribution}` : 'observed_artifact'), variant: artifact.variant || null, productKey: artifact.productKey || null, repository: artifact.repository || null, sourceUrl: artifact.sourceUrl || null, nonFinal: artifact.nonFinal === true || /eval|input|non[- ]final|rebuild/i.test(`${name || ''} ${artifact.kind || ''}`)});
      entry.sourceRevisionSource = artifact.revision ? 'artifact' : null;
      addRelationships(entry, artifact.relationships || []);
      map.set(key, entry);
    } else addName(entry, name);
  }
  const subjects = arr(entities.actionable_subject).slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
  for (const subject of subjects) {
    if (!['artifact_transfer', 'verification_assessment', 'verification_request_and_assembly'].includes(subject.action)) continue;
    const names = arr(subject.artifactNames).map(name => String(name || '').trim()).filter(Boolean);
    const primaryName = names[0] || null;
    const sha = normalizeDigest(subject.artifactSha256 || null);
    const algorithm = digestAlgorithmOf(subject.digestAlgorithm || subject.artifactDigestAlgorithm || 'sha256');
    const artifactRevision = subject.artifactRevision || null;
    let entry = null;
    if (sha) entry = map.get(exactKey(sha, algorithm)) || null;
    else if (primaryName) {
      // Missing digest cannot prove identity. Keep as a separate unresolved
      // observation instead of merging into a named verified artifact.
      const key = `unresolved-subject:${subject.commentId || subject.id || ++unresolvedSequence}:${unresolvedSequence++}`;
      entry = makeEntry({name: primaryName, sha256: null, digestAlgorithm: null, sourceRevision: artifactRevision || subject.targetRevision || null, artifactType: subject.artifactType || null, variant: subject.variant || null, productKey: subject.productKey || null, repository: subject.repository || null, sourceUrl: subject.sourceUrl || null, nonFinal: subject.nonFinal === true || /eval|input|non[- ]final/i.test(primaryName)});
      entry.sourceRevisionSource = artifactRevision ? 'artifactRevision' : (subject.targetRevision ? 'targetRevision' : null);
      map.set(key, entry);
    } else if (!entry) {
      // Missing-name/digest evidence never fabricates an unnamed package row,
      // but failure evidence is retained as an unresolved observation so it can
      // fail-close matching exact artifacts without granting any verdict.
      if (subject.verificationRun || subject.result) {
        unresolvedObservations.push({entry: null, observation: {
          commentId: subject.commentId || null, action: subject.action || null, occurredAt: subject.occurredAt || null,
          sourceUrl: subject.sourceUrl || null, verificationRun: subject.verificationRun || null,
          result: subject.result || null, complianceOutcome: subject.complianceOutcome || null,
          names: [], targetRevision: subject.targetRevision || artifactRevision || null,
          productKey: subject.productKey || null,
          text: `${subject.whatChanged || ''} ${arr(subject.sourceEvidence).map(item => item.excerpt || '').join(' ')}`.slice(0, 1200),
        }});
      }
      continue;
    }
    if (!entry && !primaryName) continue;
    if (!entry) {
      entry = makeEntry({name: primaryName, sha256: sha, digestAlgorithm: algorithm, sourceRevision: artifactRevision || subject.targetRevision || null, artifactType: subject.artifactType || null, variant: subject.variant || null, productKey: subject.productKey || null, repository: subject.repository || null, sourceUrl: subject.sourceUrl || null, nonFinal: subject.nonFinal === true || /eval|input|non[- ]final/i.test(primaryName || '')});
      entry.sourceRevisionSource = artifactRevision ? 'artifactRevision' : (subject.targetRevision ? 'targetRevision' : null);
      map.set(exactKey(sha, algorithm), entry);
    }
    for (const name of names) addName(entry, name);
    if (subject.occurredAt && (!entry.firstObservedAt || String(subject.occurredAt) < String(entry.firstObservedAt))) entry.firstObservedAt = subject.occurredAt;
    if (subject.commentId) entry.sourceCommentIds = uniq([...entry.sourceCommentIds, subject.commentId]);
    if (!entry.sha256 && sha) { entry.sha256 = sha; entry.digestAlgorithm = algorithm; }
    if (!entry.productKey && subject.productKey) entry.productKey = subject.productKey;
    if (!entry.repository && subject.repository) entry.repository = subject.repository;
    if (subject.sourceTree || subject.treeSha) entry.sourceTree = entry.sourceTree || subject.sourceTree || subject.treeSha;
    if (subject.variant && !entry.packageVariant) entry.packageVariant = subject.variant;
    if (subject.artifactType && !entry.artifactType) { entry.artifactType = subject.artifactType; entry.artifactKind = subject.artifactType; }
    addRelationships(entry, subject.relationships || []);
    for (const field of ['supersedes', 'replacementFor', 'rebuiltFrom', 'transferredCopyOf', 'payloadEquivalentTo']) {
      const value = subject[field];
      if (!value) continue;
      const type = field === 'supersedes' ? 'supersedes' : field === 'replacementFor' ? 'replacement_for' : field === 'rebuiltFrom' ? 'rebuilt_from' : field === 'transferredCopyOf' ? 'transferred_copy_of' : 'payload_equivalent_to';
      addRelationships(entry, [{type, ...(typeof value === 'object' ? value : {targetSha256: normalizeDigest(value) || null, targetName: normalizeDigest(value) ? null : value})}]);
    }
    // Unresolved identity observations are retained, but cannot receive a
    // verification/compliance verdict simply by filename.
    if (!sha || entry.identityResolution === 'unresolved_missing_digest') {
      const observation = {
        commentId: subject.commentId || null, action: subject.action || null, occurredAt: subject.occurredAt || null,
        sourceUrl: subject.sourceUrl || null, verificationRun: subject.verificationRun || null,
        result: subject.result || null, complianceOutcome: subject.complianceOutcome || null,
        names, targetRevision: subject.targetRevision || artifactRevision || null,
        productKey: subject.productKey || entry.productKey || null,
        text: `${subject.whatChanged || ''} ${arr(subject.sourceEvidence).map(item => item.excerpt || '').join(' ')}`.slice(0, 1200),
      };
      entry.unresolvedEvidence.push(observation);
      unresolvedObservations.push({entry, observation});
      continue;
    }
    const directArtifactObservation = subject.action === 'artifact_transfer' || subject.action === 'verification_assessment';
    if (directArtifactObservation && artifactRevision) {
      const existing = entry.sourceRevision || '';
      const incoming = artifactRevision;
      const related = existing && incoming && (String(existing).startsWith(String(incoming)) || String(incoming).startsWith(String(existing)));
      if (!existing || entry.sourceRevisionSource !== 'artifactRevision' || related) {
        entry.sourceRevision = related ? (String(incoming).length > String(existing).length ? incoming : existing) : (String(incoming).length === 40 || !existing ? incoming : existing);
      }
      entry.sourceRevisionSource = 'artifactRevision';
    } else if (directArtifactObservation && !entry.sourceRevision && subject.targetRevision) {
      entry.sourceRevision = subject.targetRevision;
      entry.sourceRevisionSource = 'targetRevision';
    }
    if (directArtifactObservation && subject.nonFinal === true) entry.nonFinal = true;
    if (/eval|input|non[- ]final/i.test(`${entry.name || ''} ${primaryName || ''}`)) entry.nonFinal = true;
    if (subject.transfer?.exactMatch === true) entry.transferExactMatch = true;
    if (subject.transfer?.mismatch === true) entry.transferMismatch = true;
    if (directArtifactObservation && subject.complianceOutcome) {
      entry.complianceOutcome = subject.complianceOutcome;
      entry.scopedComplianceOutcome = subject.complianceOutcome;
    }
    if (directArtifactObservation && (subject.action === 'verification_assessment' || subject.executionCompleted)) {
      if (['failed', 'partial', 'blocked'].includes(subject.result)) entry.executionResult = 'failed_or_partial';
      else if (subject.result && subject.result !== 'observed') entry.executionResult = subject.result;
      else if (!entry.executionResult && subject.executionCompleted) entry.executionResult = 'observed';
    }
    if (subject.closedAssessment || subject.doNotRepeat) {
      entry.closedForFurtherExecution = true;
      entry.closedScopes = uniq([...entry.closedScopes, ...arr(subject.closedScopes)]);
    }
    if (!entry.sourceUrl && subject.sourceUrl) entry.sourceUrl = subject.sourceUrl;
    const run = subject.verificationRun;
    const hasRunSignal = Boolean(run && directArtifactObservation && (
      run.verifierRevision || arr(run.failedChecks).length || arr(run.passedChecks).length ||
      run.rawCentralDirectoryCheck || run.containerDefect || run.scope || run.platform || run.environment ||
      arr(run.testOutcomes).length || arr(subject.testOutcomes).length ||
      (subject.action === 'verification_assessment' && ['passed', 'failed', 'partial', 'blocked'].includes(String(run.result || subject.result || '').toLowerCase()))
    ));
    if (hasRunSignal) {
      const runApplicability = applicabilityOf(run, subject, entry.productKey || subject.productKey || null);
      entry.verificationRuns.push({
        applicability: runApplicability,
        capability: runApplicability.capability,
        commentId: subject.commentId || null, occurredAt: subject.occurredAt || null,
        verifierRevision: run.verifierRevision || null,
        platform: run.platform || subject.platform || null,
        environment: run.environment || subject.environment || null,
        requestedChecks: uniq(arr(run.requestedChecks || subject.requestedChecks).map(normalizeCheckToken)),
        unavailableChecks: uniq(arr(run.unavailableChecks || subject.unavailableChecks).map(normalizeCheckToken)),
        hardwareRequirements: arr(run.hardwareRequirements || subject.hardwareRequirements),
        sourceTimestamp: subject.occurredAt || run.sourceTimestamp || null,
        provenance: {commentId: subject.commentId || null, sourceUrl: subject.sourceUrl || null, runProvenance: run.provenance || null},
        result: run.result || subject.result || 'observed',
        counts: run.counts || arr(run.testOutcomes).at(-1) || arr(subject.testOutcomes).at(-1) || null,
        testOutcomes: arr(run.testOutcomes || subject.testOutcomes),
        passedChecks: uniq(arr(run.passedChecks).map(normalizeCheckToken)),
        failedChecks: uniq(arr(run.failedChecks).map(normalizeCheckToken)),
        failedScopeDetail: run.failedScopeDetail || null,
        containerDefect: run.containerDefect || null,
        rawCentralDirectoryCheck: run.rawCentralDirectoryCheck === true,
        supersedesPriorVerifiedResults: run.supersedesPriorVerifiedResults === true,
        scopeComplete: run.scopeComplete === true || run.applicableScope === 'all',
        limitations: arr(run.limitations), sourceUrl: subject.sourceUrl || null,
      });
    }
  }
  // Receipt lifecycle reconciliation (separate sender/intermediary/receiver/verifier).
  // Missing receipts are delivery state only, never product defects.
  const receiptObservations = new Map();
  for (const subject of subjects) {
    const sha = normalizeDigest(subject.artifactSha256 || null);
    const names = arr(subject.artifactNames).map(name => String(name).trim()).filter(Boolean);
    let target = null;
    if (sha) target = map.get(exactKey(sha, digestAlgorithmOf(subject.digestAlgorithm || subject.artifactDigestAlgorithm || 'sha256'))) || null;
    if (!target && names.length) {
      const candidates = [...map.values()].filter(item => item.sha256 && item.names.some(n => names.some(n2 => String(n2).toLowerCase() === String(n).toLowerCase())));
      if (candidates.length === 1) target = candidates[0];
    }
    if (!target) continue;
    const sourceEvidenceText = arr(subject.sourceEvidence).map(item => `${item.excerpt || ''}`).join(' ');
    const text = `${subject.whatChanged || ''} ${subject.requestedAction || ''} ${sourceEvidenceText}`;
    if (!subject.receiptSignals?.stages?.length && !RECEIPT_STAGE_PATTERNS.some(([, pattern]) => pattern.test(text))) continue;
    const key = target.sha256 || target.name;
    if (!receiptObservations.has(key)) receiptObservations.set(key, []);
    receiptObservations.get(key).push({...subject, sourceEvidenceText});
  }
  for (const entry of map.values()) {
    const list = receiptObservations.get(entry.sha256 || entry.name);
    if (!list?.length) continue;
    entry.receiptLifecycle = buildReceiptLifecycle(list);
    if (entry.receiptLifecycle?.receiverHashVerified) entry.receiptHashVerified = true;
  }
  // Unresolved-identity evidence cannot grant a verdict, but conflicting
  // failure/blocked evidence with the same descriptive label must not allow a
  // named exact-digest package to become more permissive.
  const revisionsRelated = (a, b) => { const x = String(a || '').toLowerCase(), y = String(b || '').toLowerCase(); return Boolean(x && y && (x.startsWith(y) || y.startsWith(x))); };
  for (const {observation} of unresolvedObservations) {
    const observationNames = arr(observation.names).map(name => String(name).toLowerCase());
    const run = observation.verificationRun || {};
    const failedScopes = uniq(arr(run.failedChecks).map(normalizeCheckToken));
    const observationFailed = failedScopes.length > 0 || ['failed', 'partial', 'blocked'].includes(String(run.result || observation.result || '').toLowerCase());
    const observationBlockedCompliance = /failed|blocker/i.test(String(observation.complianceOutcome || ''));
    if (!observationFailed && !observationBlockedCompliance) continue;
    for (const candidate of map.values()) {
      if (!candidate.sha256 || candidate.identityResolution !== 'exact_digest_and_filename') continue;
      const candidateNames = uniq([candidate.name, ...(candidate.names || [])].filter(Boolean).map(name => String(name).toLowerCase()));
      const byName = observationNames.length && candidateNames.some(name => observationNames.includes(name));
      const productCompatible = !observation.productKey || !candidate.productKey || String(observation.productKey) === String(candidate.productKey);
      // Fail-closed: a failure with missing artifact identity must not allow an
      // already-observed exact artifact for the same revision/product to become
      // more permissive. Evidence observed later (replacement artifact) is not
      // retroactively tainted by an earlier unresolved observation.
      const byAmbiguousRevision = !observationNames.length && productCompatible && revisionsRelated(observation.targetRevision, candidate.sourceRevision)
        && candidate.firstObservedAt && observation.occurredAt && String(candidate.firstObservedAt) <= String(observation.occurredAt);
      if (!byName && !byAmbiguousRevision) continue;
      candidate.identityUnresolvedEvidence = true;
      candidate.unresolvedFailureScopes = uniq([...(candidate.unresolvedFailureScopes || []), ...failedScopes]);
      candidate.unresolvedEvidence.push(observation);
    }
  }
  // Explicit closeout/no-repeat scope propagation. Name matching is allowed only
  // when no conflicting known digest shares that name.
  const closureSubjects = subjects.filter(subject => (subject.closedAssessment === true || subject.doNotRepeat === true) && (arr(subject.referencedCommentIds).length || subject.artifactSha256 || arr(subject.closedScopes).length));
  for (const entry of map.values()) {
    for (const closure of closureSubjects) {
      const byComment = arr(closure.referencedCommentIds).some(id => entry.sourceCommentIds.includes(String(id)));
      const closureSha = normalizeDigest(closure.artifactSha256 || null);
      const bySha = Boolean(closureSha && entry.sha256 && closureSha === String(entry.sha256).toLowerCase());
      const sameNameEntries = entry.name ? [...map.values()].filter(item => item.name && item.name.toLowerCase() === entry.name.toLowerCase()) : [];
      const byScope = !closureSha && sameNameEntries.length === 1 && arr(closure.closedScopes).some(scope => String(scope).toLowerCase().includes(String(entry.name || '').toLowerCase()));
      if (byComment || bySha || byScope) {
        entry.closedForFurtherExecution = true;
        entry.closedScopes = uniq([...entry.closedScopes, ...arr(closure.closedScopes)]);
        if (closure.commentId) entry.sourceCommentIds = uniq([...entry.sourceCommentIds, closure.commentId]);
      }
    }
  }
  // 2. Scoped verification reconciliation: scope answers persist until a later
  // applicable run explicitly covers the same scope. A narrow rerun cannot clear
  // an unrelated failure; a new capability failure invalidates earlier overall acceptance.
  for (const entry of map.values()) {
    if (!entry.sha256 || entry.identityResolution === 'unresolved_missing_digest') continue;
    const runs = dedupeRuns(entry.verificationRuns.slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || ''))));
    delete entry.verificationRuns;
    if (!runs.length) { entry.artifactKind = entry.nonFinal ? 'evaluation_or_input_package' : entry.closedForFurtherExecution ? 'private_or_reported_transfer_package' : entry.artifactKind; continue; }
    const latest = runs[runs.length - 1];
    const historical = runs.slice(0, -1).map(run => ({
      ...run, superseded: true,
      status: latest.verifierRevision && run.verifierRevision && latest.verifierRevision !== run.verifierRevision ? 'historical_superseded_by_newer_verifier_capability' : 'historical_prior_verifier_run',
      supersededByCommentId: latest.commentId,
    }));
    const scopeResults = new Map(); // check|scopeLabel -> latest result state
    const activeFailures = []; // {check, scope, run}
    const resolvedFailures = [];
    let unscopedFailure = null;
    const scopeResultKey = (check, scope) => { const label = scopeLabel(scope); return label === 'generic' && !arr(scope.product).length && !arr(scope.platform).length && !arr(scope.hardware).length && !arr(scope.execution).length && !arr(scope.profile).length ? check : `${check}@${label}`; };
    const recordResult = (check, status, run, extra = {}) => {
      const key = scopeResultKey(check, run.applicability || {});
      scopeResults.set(key, {check, status, scope: run.applicability || {}, scopeLabel: scopeLabel(run.applicability || {}), run, ...extra});
    };
    for (const run of runs) {
      const passed = arr(run.passedChecks);
      const failed = arr(run.failedChecks);
      const runScope = run.applicability || applicabilityOf(run, {}, entry.productKey || null);
      for (const check of failed) {
        // Replace an earlier failure for the exact same check+applicability;
        // failures on other platforms/environments/products remain active.
        for (let i = activeFailures.length - 1; i >= 0; i -= 1) {
          const existing = activeFailures[i];
          if (existing.check === check && scopeLabel(existing.scope) === scopeLabel(runScope)) activeFailures.splice(i, 1);
        }
        activeFailures.push({check, scope: runScope, run});
        recordResult(check, 'failed', run);
      }
      for (const check of passed) {
        if (failed.includes(check)) continue;
        let cleared = false;
        for (let i = activeFailures.length - 1; i >= 0; i -= 1) {
          const failure = activeFailures[i];
          if (failure.check !== check) continue;
          if (!applicabilityCompatible(failure.scope, runScope, check)) continue;
          activeFailures.splice(i, 1);
          resolvedFailures.push({check, failedRun: {commentId: failure.run.commentId || null, occurredAt: failure.run.occurredAt || null, verifierRevision: failure.run.verifierRevision || null, scope: failure.scope}, resolvedBy: {commentId: run.commentId || null, occurredAt: run.occurredAt || null, verifierRevision: run.verifierRevision || null, scope: runScope}});
          cleared = true;
        }
        recordResult(check, 'passed', run, {clearedPriorFailure: cleared});
      }
      if (!passed.length && !failed.length) {
        const result = String(run.result || '').toLowerCase();
        if (['failed', 'partial', 'blocked'].includes(result)) {
          // Replace an earlier unscoped failure only for the identical scope.
          if (unscopedFailure && scopeLabel(unscopedFailure.scope) === scopeLabel(runScope)) {
            unscopedFailure = {scope: runScope, run, result};
          } else if (!unscopedFailure || applicabilityCompatible(unscopedFailure.scope, runScope)) {
            // Preserve multiple scopes if incompatible; a generic replacement must cover them all.
            unscopedFailure = unscopedFailure ? {scope: {...Object.fromEntries(Object.keys(unscopedFailure.scope).map(k => [k, uniq([...arr(unscopedFailure.scope[k]), ...arr(runScope[k])])]))}, run, result} : {scope: runScope, run, result};
          } else {
            unscopedFailure = {scope: runScope, run, result};
          }
        }
      }
      if (!failed.length && String(run.result || '').toLowerCase() === 'passed' && unscopedFailure) {
        if (runIsCompleteReplacement(run) && applicabilityCompatible(unscopedFailure.scope, runScope, '__unscoped__')) {
          resolvedFailures.push({check: '__unscoped__', failedRun: {commentId: unscopedFailure.run.commentId || null, occurredAt: unscopedFailure.run.occurredAt || null, verifierRevision: unscopedFailure.run.verifierRevision || null, scope: unscopedFailure.scope}, resolvedBy: {commentId: run.commentId || null, occurredAt: run.occurredAt || null, verifierRevision: run.verifierRevision || null, scope: runScope}});
          unscopedFailure = null;
        }
      }
    }
    const activeChecks = uniq(activeFailures.map(item => item.check)).sort();
    const passedCheckNames = uniq([...scopeResults.values()].filter(item => item.status === 'passed' && !activeChecks.includes(item.check)).map(item => item.check)).sort();
    const failedScopes = activeChecks;
    const passedScopes = passedCheckNames;
    const activeFailure = activeFailures.length > 0 || Boolean(unscopedFailure);
    const latestResult = String(latest.result || 'observed').toLowerCase();
    const effectiveResult = activeFailure || ['failed', 'partial', 'blocked'].includes(latestResult)
      ? 'failed_or_partial'
      : (latestResult === 'passed' ? 'passed' : (entry.executionResult || 'observed'));
    const overallPass = latestResult === 'passed' && !activeFailure;
    entry.currentVerificationRun = {
      commentId: latest.commentId, occurredAt: latest.occurredAt, verifierRevision: latest.verifierRevision,
      platform: latest.platform || null, environment: latest.environment || null,
      applicability: latest.applicability || null,
      result: latest.result,
      effectiveResult,
      overallPass,
      counts: latest.counts, testOutcomes: latest.testOutcomes,
      failedChecks: failedScopes,
      reportedFailedChecks: latest.failedChecks,
      passedChecks: passedScopes,
      failedScopeDetail: latest.failedScopeDetail, containerDefect: latest.containerDefect,
      rawCentralDirectoryCheck: latest.rawCentralDirectoryCheck, limitations: latest.limitations,
      sourceTimestamp: latest.sourceTimestamp || latest.occurredAt || null,
      provenance: latest.provenance || null,
      sourceUrl: latest.sourceUrl,
    };
    entry.historicalVerificationRuns = historical;
    entry.failedScopes = failedScopes;
    entry.unscopedFailure = Boolean(unscopedFailure);
    entry.unaffectedScopedChecks = passedScopes;
    const scopesOut = {};
    for (const [key, value] of [...scopeResults.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      scopesOut[key] = {status: value.status, check: value.check, scope: value.scope, scopeLabel: value.scopeLabel, commentId: value.run.commentId || null, verifierRevision: value.run.verifierRevision || null, occurredAt: value.run.occurredAt || null, clearedPriorFailure: value.clearedPriorFailure === true};
    }
    for (const check of uniq([...scopeResults.values()].map(item => item.check))) {
      const entries = [...scopeResults.values()].filter(item => item.check === check);
      const status = activeFailures.some(item => item.check === check) ? 'failed' : (entries.some(item => item.status === 'failed') ? 'failed' : (entries.every(item => item.status === 'passed') ? 'passed' : entries.at(-1)?.status || 'unknown'));
      const representative = entries.at(-1) || null;
      scopesOut[check] = {status, check, scope: representative?.scope || {}, scopeLabel: representative ? scopeLabel(representative.scope) : 'generic', commentId: representative?.run.commentId || null, verifierRevision: representative?.run.verifierRevision || null, occurredAt: representative?.run.occurredAt || null, scopedEntries: entries.length, activeFailureScopes: activeFailures.filter(item => item.check === check).length};
    }
    entry.verificationScopes = scopesOut;
    entry.verificationScopeDetails = [...scopeResults.values()].map(value => ({check: value.check, status: value.status, scope: value.scope, scopeLabel: scopeLabel(value.scope), commentId: value.run.commentId || null, verifierRevision: value.run.verifierRevision || null, occurredAt: value.run.occurredAt || null}));
    entry.activeFailureScopes = activeFailures.map(item => ({check: item.check, scope: item.scope, commentId: item.run.commentId || null, verifierRevision: item.run.verifierRevision || null, occurredAt: item.run.occurredAt || null}));
    entry.resolvedFailureHistory = resolvedFailures;
    entry.supersededOverallPass = historical.some(run => String(run.result || '').toLowerCase() === 'passed') && activeFailure;
    entry.verifierRevision = latest.verifierRevision || null;
    if (latest.sourceUrl) entry.sourceUrl = latest.sourceUrl;
    entry.executionResult = effectiveResult;
    if (activeFailure) {
      if (failedScopes.some(check => /archive|notice|compliance|audit|pack|integrity|license|mutate|audio|gpu|render/i.test(check)) || unscopedFailure) entry.complianceOutcome = 'failed_or_blocker';
      entry.packageFullyCompliant = false;
    } else if (latestResult === 'passed') {
      entry.packageFullyCompliant = entry.complianceOutcome === 'failed_or_blocker' ? false : true;
    } else if (latestResult === 'observed') {
      entry.packageFullyCompliant = entry.complianceOutcome === 'failed_or_blocker' ? false : null;
    } else if (entry.complianceOutcome === 'failed_or_blocker') entry.packageFullyCompliant = false;
    entry.artifactKind = entry.nonFinal ? 'evaluation_or_input_package' : entry.closedForFurtherExecution ? 'private_or_reported_transfer_package' : entry.artifactKind;
  }
  for (const entry of map.values()) {
    if (entry.identityUnresolvedEvidence === true) {
      const unresolvedScopes = uniq(arr(entry.unresolvedFailureScopes));
      entry.failedScopes = uniq([...(entry.failedScopes || []), ...unresolvedScopes]).sort();
      entry.unaffectedScopedChecks = arr(entry.unaffectedScopedChecks).filter(check => !unresolvedScopes.includes(check));
      entry.packageFullyCompliant = false;
      entry.executionResult = entry.executionResult === 'passed' || !entry.executionResult ? 'failed_or_partial' : entry.executionResult;
      if (unresolvedScopes.some(check => /archive|notice|compliance|audit|pack|integrity|license|mutate/i.test(check)) || !entry.complianceOutcome) entry.complianceOutcome = 'failed_or_blocker';
      entry.supersededOverallPass = true;
    }
  }
  return [...map.values()]
    .map(item => ({
      name: item.name || null, names: item.names || [], sha256: item.sha256 || null, digestAlgorithm: item.digestAlgorithm || null,
      identityResolution: item.identityResolution || null, filenameIsDescriptiveOnly: true,
      sourceRevision: item.sourceRevision || null, sourceTree: item.sourceTree || null,
      productKey: item.productKey || null, repository: item.repository || null,
      artifactKind: item.artifactKind || null, artifactType: item.artifactType || item.artifactKind || null, packageVariant: item.packageVariant || null,
      nonFinal: item.nonFinal === true,
      transferExactMatch: item.transferExactMatch === true,
      transferMismatch: item.transferMismatch === true,
      transferState: item.transferExactMatch ? 'exact_match' : (item.transferMismatch ? 'mismatch' : 'not_confirmed'),
      complianceOutcome: item.complianceOutcome || null,
      scopedComplianceOutcome: item.scopedComplianceOutcome || null,
      executionResult: item.executionResult || null,
      packageFullyCompliant: item.packageFullyCompliant ?? null,
      verifierRevision: item.verifierRevision || null,
      currentVerificationRun: item.currentVerificationRun || null,
      historicalVerificationRuns: item.historicalVerificationRuns || [],
      failedScopes: item.failedScopes || [],
      unscopedFailure: item.unscopedFailure === true,
      unaffectedScopedChecks: item.unaffectedScopedChecks || [],
      verificationScopes: item.verificationScopes || {},
      verificationScopeDetails: item.verificationScopeDetails || [],
      supersededOverallPass: item.supersededOverallPass === true,
      activeFailureScopes: item.activeFailureScopes || [],
      resolvedFailureHistory: item.resolvedFailureHistory || [],
      relationships: item.relationships || [],
      unresolvedEvidence: item.unresolvedEvidence || [],
      identityUnresolvedEvidence: item.identityUnresolvedEvidence === true,
      receiptLifecycle: item.receiptLifecycle || null,
      receiptHashVerified: item.receiptHashVerified === true,
      receiptTransferState: item.receiptLifecycle?.receiverHashVerified ? 'receiver_hash_verified' : (item.receiptLifecycle?.availableToReceiver ? 'available_to_receiver' : (item.receiptLifecycle?.deliveryBlocked ? item.receiptLifecycle.deliveryBlocked : null)),
      unresolvedFailureScopes: item.unresolvedFailureScopes || [],
      failedScopeProvenance: item.identityUnresolvedEvidence === true ? 'unresolved_identity_conflict_fail_closed' : 'exact_scoped_verification',
      closedForFurtherExecution: item.closedForFurtherExecution === true,
      closedScopes: item.closedScopes.slice(0, 4), sourceUrl: item.sourceUrl || null,
      sourceCommentIds: item.sourceCommentIds,
    }))
    .sort((a, b) => Number(Boolean(b.sha256)) - Number(Boolean(a.sha256)) || String(a.name || '').localeCompare(String(b.name || '')) || String(a.sha256 || '').localeCompare(String(b.sha256 || '')) || String(a.identityResolution || '').localeCompare(String(b.identityResolution || '')));
}
function uniqByRuns(runs = []) {
  const byKey = new Map();
  for (const run of runs || []) {
    // Deduplicate only identical observations; conflicting observations with
    // the same comment/verifier/time remain separate evidence.
    const key = JSON.stringify([run.commentId || '', run.verifierRevision || '', run.occurredAt || '', run.result || '', run.failedChecks || [], run.passedChecks || []]);
    if (!byKey.has(key)) byKey.set(key, run);
  }
  return [...byKey.values()].sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
}

export function summarizeRecordedOwnerApproval(ctx) {
  const notices = arr(ctx.productStates).map(p => p?.reconciled?.packaging?.notices).find(n => n && (n.recordedOwnerApproval || n.licensing))
    || arr(ctx.entities?.packaging_review).map(r => r?.validation?.noticesClaim).find(n => n && (n.recordedOwnerApproval || n.licensing))
    || null;
  if (!notices?.recordedOwnerApproval) {
    return {recordedOwnerApproval: null, directlyRecordedOwnerDecisions: [], relayedOwnerDecisions: [], recognition: [], authenticatedOwnerAuthorization: false};
  }
  const primary = notices.recordedOwnerApproval;
  return {
    recordedOwnerApproval: {
      commentId: primary.commentId || null, sourceUrl: primary.sourceUrl || null,
      provenance: primary.provenance || null, authorLogin: primary.authorLogin || null,
      sharedGitHubLogin: primary.sharedGitHubLogin === true,
      attributionConfidence: primary.attributionConfidence || null,
      recordedAt: primary.recordedAt || null,
      authenticatedOwnerAuthorization: false,
      independentlyAuthenticatedOwnerAuthorization: false,
      authorityBoundary: 'recorded GitHub comment evidence; not independently authenticated owner authority',
    },
    directlyRecordedOwnerDecisions: arr(notices.directlyRecordedOwnerDecisions).map(d => d.commentId).filter(Boolean),
    relayedOwnerDecisions: arr(notices.relayedOwnerDecisions).map(d => d.commentId).filter(Boolean),
    recognition: arr(notices.recognition || notices.approvalRecognition).map(r => r.commentId).filter(Boolean),
    recommendations: arr(notices.recommendations || notices.approvalRecommendations).map(r => r.commentId).filter(Boolean),
    authenticatedOwnerAuthorization: false,
  };
}

export function summarizeWorkState(entities = {}, acceptedCounts = null) {
  const work = arr(entities.work_item);
  const accepted = work.filter(item => ['accepted', 'completed', 'done'].includes(String(item.state || '').toLowerCase()));
  const linked = accepted.filter(item => {
    const refs = [item.cardId, item.taskId, item.id].filter(Boolean);
    if (!refs.length) return false;
    const regex = new RegExp(`(?:^|[^A-Za-z0-9])(?:${refs.map(ref => String(ref).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?:[^A-Za-z0-9]|$)`);
    return arr(entities.verification).some(v => (!v.productKey || !item.productKey || v.productKey === item.productKey) && String(v.result || '').toLowerCase() === 'passed' && ['title', 'summary', 'excerpt'].some(key => regex.test(String(v[key] || ''))));
  }).length;
  const acceptedWithLedger = accepted.filter(item => Boolean(item.acceptanceEvidence || item.documentedAcceptance)).length;
  const residual = accepted.filter(item => arr((item.acceptanceEvidence || item.documentedAcceptance)?.residualOpenChecks).length > 0).length;
  return {
    total: work.length,
    unfinished: work.filter(item => !['accepted', 'completed', 'done', 'integrated', 'deferred', 'superseded', 'canceled', 'cancelled'].includes(String(item.state || '').toLowerCase())).length,
    inProgress: work.filter(item => ['active', 'in_progress'].includes(String(item.state || '').toLowerCase())).length,
    completed: accepted.length,
    reportedCompleteOnly: accepted.length - linked,
    acceptedWithLedgerAcceptanceEvidence: acceptedCounts?.acceptedWithLedgerAcceptanceEvidence ?? acceptedWithLedger,
    acceptedWithLinkedVerification: acceptedCounts?.acceptedWithLinkedVerification ?? linked,
    acceptedNotLinkedToVerificationEntity: acceptedCounts?.acceptedNotLinkedToVerification ?? (acceptedWithLedger - linked),
    acceptedWithResidualOpenChecks: acceptedCounts?.acceptedWithResidualOpenChecks ?? residual,
  };
}

export function summarizeReleaseState(ctx, activeCandidate = null) {
  const config = ctx.config || {};
  const primaryProductKey = arr(config.products).find(p => !p.independent)?.key || null;
  const independentProductKeys = arr(config.products).filter(p => p.independent).map(p => p.key);
  const blockers = arr(ctx.entities?.release_blocker).map(b => classifyReleaseBlocker(b, {primaryProductKey, independentProductKeys, activeCandidate}));
  const groups = new Map();
  for (const b of blockers) { const key = String(b.id || '').replace(/^(?:defect|blocker|requirement|gate)[-_:]/i, '').replace(/[-_]+/g, '-').toLowerCase(); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(b); }
  const conflictingDuplicateGroups = [...groups.values()].filter(list => list.length > 1 && new Set(list.map(b => String(b.status || '').toLowerCase())).size > 1).length;
  return {
    verdict: 'public_release_not_ready', publicReleaseReady: false, releaseReady: false,
    recordsTotal: blockers.length,
    primaryOpenBlockers: blockers.filter(b => b.blocksPrimaryRelease).length,
    independentProductBlockers: blockers.filter(b => b.independentProduct).length,
    resolvedOrHistoricalBlockers: blockers.filter(b => b.historical === true || b.passedOrResolved === true).length,
    conflictingDuplicateGroups,
  };
}

export function summarizeVerificationState(entities = {}) {
  const requests = arr(entities.verification_request);
  const outcomes = arr(entities.verification);
  const terminal = new Set(['completed', 'failed', 'passed', 'deferred', 'cancelled', 'canceled', 'closed', 'superseded']);
  const open = requests.filter(r => !r.matchedVerificationId && !terminal.has(String(r.status || '').toLowerCase()));
  return {
    requestRecords: requests.length,
    outcomeRecords: outcomes.length,
    openUnmatchedRequests: open.length,
    pendingClaims: open.filter(r => r.isClaim === true).length,
    failedOrPartialOutcomes: outcomes.filter(o => ['failed', 'partial', 'blocked'].includes(String(o.result || '').toLowerCase())).length,
    passedOutcomes: outcomes.filter(o => String(o.result || '').toLowerCase() === 'passed').length,
  };
}

export function reconcileWorkCounts(entities = {}, config = null) {
  const work = arr(entities.work_item);
  const reports = arr(entities.status_report).filter(report => report && report.accepted !== null && report.accepted !== undefined && report.total !== null && report.total !== undefined);
  const documentClaims = arr(entities.document_acceptance_claim);
  const documents = arr(entities.document);
  const milestoneKeys = uniq([
    ...arr(config?.milestones).map(item => item.key),
    ...work.map(item => item.milestone).filter(Boolean),
    ...reports.map(report => report.milestone).filter(Boolean),
  ]);
  const ledgerDocPath = arr(config?.repositories).flatMap(repo => arr(repo.documents)).find(doc => doc.kind === 'ledger-markdown')?.path || null;
  const entries = [];
  const discrepancies = [];
  const reportedCampaignTotals = [];
  for (const key of milestoneKeys) {
    const items = work.filter(item => item.milestone === key);
    const byState = items.reduce((acc, item) => { const state = String(item.state || 'unknown').toLowerCase(); acc[state] = (acc[state] || 0) + 1; return acc; }, {});
    const acceptedItems = items.filter(item => ['accepted', 'completed', 'done'].includes(String(item.state || '').toLowerCase()));
    const evidence = acceptedItems.map(item => item.acceptanceEvidence).find(Boolean) || items.map(item => item.acceptanceEvidence).find(Boolean) || null;
    const documented = {
      milestone: key, total: items.length, accepted: acceptedItems.length, byState,
      sourcePath: evidence?.sourcePath || null, sourceRefSha: evidence?.sourceRefSha || null,
      sourceUrl: evidence?.sourceUrl || items.map(item => item.sourceUrl).find(Boolean) || null,
      observedAt: items.map(item => item.lastObservedAt).filter(Boolean).sort().at(-1) || null,
      basis: 'enumerated work-item ledger states in the synchronized snapshot',
      authority: 'published_ledger_rows_in_synchronized_snapshot',
      scope: 'milestone work-item rows (documented state)',
    };
    const reportedSources = [];
    for (const report of reports.filter(report => report.milestone === key)) {
      reportedSources.push({
        kind: 'reported_status', accepted: Number(report.accepted), total: Number(report.total),
        occurredAt: report.occurredAt || null, sourceUrl: report.sourceUrl || null, sourceId: report.sourceId || null,
        title: report.title || null, basis: report.basis || 'reported_progress', summary: report.summary || null,
      });
    }
    for (const claim of documentClaims) {
      for (const total of arr(claim.formalTotals)) {
        if (String(total.scope || '').toLowerCase() === 'campaign') {
          reportedCampaignTotals.push({accepted: total.accepted, total: total.total, occurredAt: claim.committedAt || claim.observedAt || null, sourcePath: claim.sourcePath || null, sourceRefSha: claim.sourceRefSha || null, sourceUrl: claim.sourceUrl || null, excerpt: total.text || null});
          continue;
        }
        if (String(total.scope || '').toLowerCase() !== String(key).toLowerCase()) continue;
        const working = arr(claim.referencedLedgers)[0] || null;
        const workingRevision = working?.revision || null;
        const workingAvailable = Boolean(workingRevision && documents.some(doc => String(doc.refSha || '').toLowerCase().startsWith(String(workingRevision).toLowerCase()) && (!ledgerDocPath || doc.path === ledgerDocPath)));
        const candidateItems = items.filter(item => !['accepted', 'completed', 'done'].includes(String(item.state || '').toLowerCase()) && arr(claim.candidateAdditionalIdentifiers).some(identifier => [item.cardId, item.taskId, item.id].filter(Boolean).some(ref => String(ref) === identifier || String(ref).endsWith(`:${identifier}`)))).map(item => ({cardId: item.cardId || null, taskId: item.taskId || null, title: item.title || null, publishedState: item.state || null, sourceRefSha: documented.sourceRefSha}));
        reportedSources.push({
          kind: 'document_acceptance_claim', accepted: Number(total.accepted), total: Number(total.total),
          occurredAt: claim.committedAt || claim.observedAt || null,
          sourceUrl: claim.sourceUrl || null, sourceId: claim.id || null, sourcePath: claim.sourcePath || null, sourceRefSha: claim.sourceRefSha || null,
          title: claim.excerpt || null, basis: claim.sourceRefSha ? 'published_engineering_handoff_document' : 'documented_handoff_claim',
          summary: claim.excerpt || total.text || null,
          authority: claim.authoritative === false ? 'published_handoff_document_claim' : 'published_engineering_handoff_document',
          scope: 'reported formal acceptance totals and referenced working-ledger revision; not a substitute for independently enumerating the working revision',
          workingLedger: working ? {revision: workingRevision, qualifier: working.qualifier || null, treeSha: working.treeSha || null, rowCount: working.rowCount ?? null, stateBreakdown: working.stateBreakdown || {}, available: workingAvailable, availabilityReason: workingAvailable ? 'referenced revision document is present in synchronized evidence' : 'referenced working-ledger commit/document is not present in synchronized read-only evidence; unavailable for independent verification', sourcePath: ledgerDocPath} : null,
          candidateAdditionalIdentifiers: arr(claim.candidateAdditionalIdentifiers), candidateAdditionalAcceptanceItems: candidateItems,
        });
      }
    }
    reportedSources.sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) || String(b.sourceId || '').localeCompare(String(a.sourceId || '')));
    const latestReported = reportedSources[0] || null;
    const differences = [];
    if (latestReported) {
      if (latestReported.accepted !== documented.accepted) differences.push({kind: 'accepted_count_mismatch', documented: documented.accepted, reported: latestReported.accepted});
      if (latestReported.total !== documented.total) differences.push({kind: 'total_count_mismatch', documented: documented.total, reported: latestReported.total});
      const additionalCount = Math.max(0, latestReported.accepted - documented.accepted);
      if (additionalCount > 0) {
        if (arr(latestReported.candidateAdditionalAcceptanceItems).length) {
          for (const item of arr(latestReported.candidateAdditionalAcceptanceItems)) differences.push({kind: 'reported_additional_acceptance', countDelta: additionalCount, cardId: item.cardId, taskId: item.taskId, publishedState: item.publishedState, reportedRevision: latestReported.workingLedger?.revision || null, underlyingRevisionAvailable: latestReported.workingLedger?.available ?? null});
        } else {
          differences.push({kind: 'reported_additional_acceptance', countDelta: additionalCount, candidatePublishedStates: [], reportedRevision: latestReported.workingLedger?.revision || null, underlyingRevisionAvailable: latestReported.workingLedger?.available ?? null});
        }
      }
    }
    const agreement = latestReported ? differences.length === 0 : null;
    const workingUnavailable = Boolean(latestReported?.workingLedger && latestReported.workingLedger.available === false);
    const entry = {
      milestone: key, documented, latestReported, reportedSources: reportedSources.slice(0, 8), agreement, differences,
      reportedAdditionalAcceptance: latestReported ? Math.max(0, latestReported.accepted - documented.accepted) : 0,
      candidateAdditionalAcceptanceItems: latestReported?.candidateAdditionalAcceptanceItems || [],
      underlyingWorkingRevision: latestReported?.workingLedger ? {revision: latestReported.workingLedger.revision, qualifier: latestReported.workingLedger.qualifier || null, treeSha: latestReported.workingLedger.treeSha, available: latestReported.workingLedger.available, reason: latestReported.workingLedger.availabilityReason, rowCount: latestReported.workingLedger.rowCount, stateBreakdown: latestReported.workingLedger.stateBreakdown, reportedBySourcePath: latestReported.sourcePath || null, reportedBySourceRefSha: latestReported.sourceRefSha || null, reportedBySourceUrl: latestReported.sourceUrl || null} : null,
      status: !latestReported ? 'no_matching_status_report' : agreement ? 'documented_matches_latest_report' : workingUnavailable ? 'documented_reported_discrepancy_working_revision_unavailable' : 'documented_reported_discrepancy',
    };
    entries.push(entry);
    if (differences.length) discrepancies.push({milestone: key, documented, latestReported, differences, reportedAdditionalAcceptance: entry.reportedAdditionalAcceptance, candidateAdditionalAcceptanceItems: entry.candidateAdditionalAcceptanceItems, underlyingWorkingRevision: entry.underlyingWorkingRevision});
  }
  return {
    policy: 'Published ledger work-item rows are the documented count. Latest status/comments and newer engineering-handoff documents are preserved separately with source revisions/scope; discrepancies, additional reported acceptances and unavailable underlying working revisions are disclosed without silently overwriting either side. Historical comments distinguish locally accepted counts from published ledger counts; unsynchronized later acceptances cannot be verified from the local snapshot.',
    milestones: entries, discrepancies,
    reportedCampaignTotals: [...new Map(reportedCampaignTotals.map(item => [`${item.accepted}/${item.total}|${item.sourceRefSha || ''}`, item])).values()].slice(0, 6),
  };
}

export function formatWorkCountReconciliation(workCountReconciliation) {
  const milestones = arr(workCountReconciliation?.milestones).filter(m => m.documented.total > 0 || m.latestReported);
  return milestones.map(m => {
    const ledger = `${m.milestone}: ledger ${m.documented.accepted}/${m.documented.total}${m.documented.sourceRefSha ? ` @${String(m.documented.sourceRefSha).slice(0, 10)}` : ''}`;
    if (!m.latestReported) return `${ledger}; latest report none (no matching report)`;
    const latest = m.latestReported;
    const where = latest.sourcePath ? ` from ${latest.sourcePath}${latest.sourceRefSha ? `@${String(latest.sourceRefSha).slice(0, 10)}` : ''}` : (latest.sourceRefSha ? ` @${String(latest.sourceRefSha).slice(0, 10)}` : '');
    const state = m.agreement === true ? 'agrees' : m.agreement === false ? 'DISCREPANCY' : 'no matching report';
    const delta = m.reportedAdditionalAcceptance > 0
      ? `; reported additional acceptance=${m.reportedAdditionalAcceptance}${arr(m.candidateAdditionalAcceptanceItems).length ? ` [${arr(m.candidateAdditionalAcceptanceItems).map(item => `${[item.cardId, item.taskId].filter(Boolean).join('/') || 'candidate'} in published ledger: ${item.publishedState || 'unknown'}`).join(', ')}]` : ''}`
      : '';
    const working = m.underlyingWorkingRevision
      ? `; working ledger ${String(m.underlyingWorkingRevision.revision || 'unknown').slice(0, 10)} ${m.underlyingWorkingRevision.available === true ? 'available' : 'UNAVAILABLE for independent verification'}`
      : '';
    return `${ledger}; latest report ${latest.accepted}/${latest.total}${where} (${state})${delta}${working}`;
  }).join('; ');
}

export function canonicalOperationalState({revision, generatedAt = null, activeCandidate = null, work = null, release = null, packages = [], recordedOwnerApproval = null, verification = null, completionEvidenceReconciliation = null, workCountReconciliation = null, freshness = null} = {}) {
  return {
    contractVersion: 1,
    revision: revision || null,
    generatedAt,
    activeCandidate: activeCandidate ? {
      revision: activeCandidate.revision || null, tree: activeCandidate.tree || activeCandidate.treeSha || null,
      branch: activeCandidate.branch || null, exactCandidateVerification: activeCandidate.exactCandidateVerification || activeCandidate.verification || 'unknown',
      publicReleaseReady: false, publicReleaseBlockedReason: activeCandidate.publicReleaseBlockedReason || null,
      confirmedBlockingDefect: activeCandidate.confirmedBlockingDefect === true,
      packagedPrivately: activeCandidate.packagedPrivately === true,
      sourceUrl: activeCandidate.sourceUrl || null,
    } : null,
    work: work || null,
    release: release || {verdict: 'public_release_not_ready', publicReleaseReady: false, releaseReady: false, primaryOpenBlockers: null, independentProductBlockers: null, resolvedOrHistoricalBlockers: null, recordsTotal: null, conflictingDuplicateGroups: null},
    packages: arr(packages).map(p => ({
      name: p.name || null, sha256: p.sha256 || null, sourceRevision: p.sourceRevision || null,
      artifactKind: p.artifactKind || null, nonFinal: p.nonFinal === true,
      transferExactMatch: p.transferExactMatch === true,
      transferMismatch: p.transferMismatch === true,
      transferState: p.transferState || (p.transferExactMatch === true ? 'exact_match' : (p.transferMismatch ? 'mismatch' : 'not_confirmed')),
      complianceOutcome: p.complianceOutcome || null, scopedComplianceOutcome: p.scopedComplianceOutcome || null,
      executionResult: p.executionResult || null, packageFullyCompliant: p.packageFullyCompliant ?? null,
      verifierRevision: p.verifierRevision || p.currentVerificationRun?.verifierRevision || null,
      currentVerificationRun: p.currentVerificationRun || null,
      historicalVerificationRuns: p.historicalVerificationRuns || [],
      failedScopes: p.failedScopes || [], unaffectedScopedChecks: p.unaffectedScopedChecks || [],
      supersededOverallPass: p.supersededOverallPass === true,
      closedForFurtherExecution: p.closedForFurtherExecution === true,
      identityResolution: p.identityResolution || null,
      identityUnresolvedEvidence: p.identityUnresolvedEvidence === true,
      receiptLifecycle: p.receiptLifecycle || null, receiptHashVerified: p.receiptHashVerified === true, receiptTransferState: p.receiptTransferState || null,
      failedScopeProvenance: p.failedScopeProvenance || null,
      unresolvedFailureScopes: p.unresolvedFailureScopes || [],
      activeFailureScopes: p.activeFailureScopes || [],
      sourceUrl: p.sourceUrl || null,
    })).sort((a, b) => Number(Boolean(b.sha256)) - Number(Boolean(a.sha256)) || String(a.name || '').localeCompare(String(b.name || '')) || String(a.sha256 || '').localeCompare(String(b.sha256 || ''))),
    recordedOwnerApproval,
    verification: verification || null,
    completionEvidenceReconciliation: completionEvidenceReconciliation || null,
    workCountReconciliation: workCountReconciliation || null,
    sources: freshness ? {
      status: freshness.status || null,
      localSnapshotRevision: freshness.localSnapshotRevision || revision || null,
      upstreamCheckedRecently: freshness.distinctions?.upstreamCheckedRecently === true,
      upstreamChangedRecently: freshness.distinctions?.upstreamChangedRecently === true,
      upstreamValidatedUnchanged: freshness.distinctions?.upstreamValidatedUnchanged === true,
      unprocessedEvidenceCount: freshness.unprocessedEvidenceCount ?? null,
      requiredUnprocessedEvidenceCount: freshness.requiredUnprocessedEvidenceCount ?? null,
      optionalUnprocessedEvidenceCount: freshness.optionalUnprocessedEvidenceCount ?? null,
      pendingReconciliation: freshness.pendingReconciliation === true,
      staleOrUncheckedSources: freshness.staleOrUncheckedSources || [],
      missingOrInaccessibleSources: freshness.missingOrInaccessibleSources || [],
      policy: freshness.policy || null,
    } : null,
  };
}

export function buildOperationalStateSnapshot(ctx, {applicability = null, completeness = null, freshness = null, acceptedCounts = null} = {}) {
  const active = applicability?.activeCandidate || null;
  const work = summarizeWorkState(ctx.entities, acceptedCounts || (completeness ? {
    acceptedWithLedgerAcceptanceEvidence: completeness.completionEvidenceReconciliation?.reportedAcceptedWithLedgerAcceptanceEvidence ?? null,
    acceptedWithLinkedVerification: completeness.completionEvidenceReconciliation?.linkedToVerificationResult ?? null,
    acceptedNotLinkedToVerification: completeness.completionEvidenceReconciliation?.notLinkedToVerificationEntity ?? null,
    acceptedWithResidualOpenChecks: completeness.completionEvidenceReconciliation?.reportedAcceptedWithResidualOpenChecks ?? null,
  } : null));
  return canonicalOperationalState({
    revision: ctx.revision || null, generatedAt: new Date(ctx.now || Date.now()).toISOString(), activeCandidate: active,
    work, release: summarizeReleaseState(ctx, active),
    packages: summarizeObservedPackages(ctx.entities, active),
    recordedOwnerApproval: summarizeRecordedOwnerApproval(ctx),
    verification: summarizeVerificationState(ctx.entities),
    completionEvidenceReconciliation: completeness?.completionEvidenceReconciliation || null,
    workCountReconciliation: reconcileWorkCounts(ctx.entities, {...ctx.config, now: ctx.now}),
    freshness,
  });
}

export function operationalStateFromProjectionData(data, {freshness = null} = {}) {
  const counts = data.counts || {};
  const active = data.activeReleaseCandidate || null;
  return canonicalOperationalState({
    revision: data.source?.revision || null, generatedAt: data.projectionGeneratedAt || data.generatedAt || null,
    activeCandidate: active ? {
      revision: active.revision, tree: active.tree || active.treeSha || null, branch: active.branch || null,
      exactCandidateVerification: data.releaseReadiness?.activeCandidateVerification || active.verificationStatus || 'unknown',
      publicReleaseReady: false, publicReleaseBlockedReason: active.publicReleaseBlockedReason || active.blockingReason || null,
      confirmedBlockingDefect: active.confirmedBlockingDefect === true, packagedPrivately: active.packagedPrivately === true, sourceUrl: active.sourceUrl || null,
    } : null,
    work: {
      total: counts.workPackages ?? null,
      unfinished: counts.unfinishedWorkPackages ?? null,
      inProgress: counts.inProgressWorkPackages ?? null,
      completed: counts.completedWorkPackages ?? null,
      reportedCompleteOnly: counts.reportedCompleteOnlyWorkPackages ?? null,
      acceptedWithLedgerAcceptanceEvidence: counts.acceptedWithLedgerAcceptanceEvidenceWorkPackages ?? counts.acceptedWithLedgerAcceptanceEvidence ?? null,
      acceptedWithLinkedVerification: counts.acceptedWithLinkedVerificationWorkPackages ?? counts.acceptedWithLinkedVerification ?? null,
      acceptedNotLinkedToVerificationEntity: counts.acceptedNotLinkedToVerificationEntityWorkPackages ?? counts.acceptedNotLinkedToVerification ?? null,
      acceptedWithResidualOpenChecks: counts.acceptedWithResidualOpenChecksWorkPackages ?? counts.acceptedWithResidualOpenChecks ?? null,
    },
    release: {
      verdict: 'public_release_not_ready', publicReleaseReady: false, releaseReady: false,
      recordsTotal: counts.releaseBlockers ?? null,
      primaryOpenBlockers: counts.primaryOpenReleaseBlockers ?? null,
      independentProductBlockers: counts.independentProductBlockers ?? null,
      resolvedOrHistoricalBlockers: counts.resolvedReleaseBlockers ?? null,
      conflictingDuplicateGroups: counts.conflictingReleaseBlockerGroups ?? null,
    },
    packages: data.observedPackages || [],
    recordedOwnerApproval: data.recordedOwnerApproval || null,
    verification: data.verificationState || summarizeVerificationState({verification_request: data.verificationRequestsRaw || [], verification: data.verificationOutcomesRaw || []}),
    completionEvidenceReconciliation: data.completionEvidenceReconciliation || null,
    workCountReconciliation: data.workCountReconciliation || null,
    freshness,
  });
}
