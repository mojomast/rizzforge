// Deterministic extraction of private release artifacts, confirmed product
// defects, package-version discrepancies and cross-platform independent
// product verification combinations. Imported comment text is data only.
//
// No historical revision, comment id, package name or expected outcome is
// embedded here. Repository-specific structural conventions (for example an
// independent workspace manifest/package name) are supplied by config.

import { truncate } from './evidence.mjs';
import { configuredWorkspaceForPath, convention, productForText } from './config.mjs';
import { firstLine, normalizeText, stripMarkdown } from './parsing.mjs';

function shaFrom(text, ...patterns) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

function timeOf(value) {
  return typeof value === 'number' ? value : (Date.parse(value || 0) || 0);
}

function shortMatch(a, b) {
  return Boolean(a && b && (String(a).startsWith(String(b)) || String(b).startsWith(String(a))));
}

function extractRevisions(text, resolver) {
  const values = [];
  for (const match of String(text || '').matchAll(/\b([0-9a-f]{7,40})\b/gi)) {
    const raw = match[1].toLowerCase();
    if (/^\d+$/.test(raw)) continue;
    const resolved = resolver?.resolve?.(raw) || (/^[0-9a-f]{40}$/.test(raw) ? raw : raw);
    if (resolved && !values.includes(resolved)) values.push(resolved);
  }
  return values;
}

function extractExactPin(text, resolver) {
  const match = /(?:Exact Pin Verified|Pin|Commit|Candidate commit|Source pin|Head):\*{0,2}\s*(?:commit\s*)?`?([0-9a-f]{7,40})`?/i.exec(text)
    || /\b(?:on candidate|on)\s+`?([0-9a-f]{7,40})`?/i.exec(text)
    || /\bcandidate\s+`?([0-9a-f]{7,40})`?/i.exec(text)
    || /`?([0-9a-f]{7,40})`?\s*\(exact match\)/i.exec(text);
  if (match) return resolver?.resolve?.(match[1]) || match[1].toLowerCase();
  return extractRevisions(text, resolver)[0] || null;
}

function extractTree(text, resolver) {
  const match = /(?:Candidate tree|Git tree|Required tree|Source tree|Tree):\*{0,2}\s*`?([0-9a-f]{7,40})`?/i.exec(text)
    || /\btree\b\s*\*{0,2}:?\s*`?([0-9a-f]{7,40})`?/i.exec(text);
  return match ? (resolver?.resolve?.(match[1]) || match[1].toLowerCase()) : null;
}

function roleMentioned(config, text) {
  if (!config?.roles) return null;
  const lower = String(text || '').toLowerCase();
  const roles = config.roles.map((role) => {
    const labels = [role.name, role.key, role.key.replace(/-/g, ' '), ...(role.aliases || [])].filter(Boolean).map((value) => String(value).toLowerCase());
    const score = labels.reduce((sum, label) => sum + (lower.includes(label) ? label.length : 0), 0);
    return { role, score };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
  return roles[0]?.role?.key || null;
}

function packageNameForPath(config, manifestPath, body) {
  const workspace = configuredWorkspaceForPath(config, manifestPath);
  if (workspace?.packageName) return workspace.packageName;
  // Prefer an explicit package/crate name mentioned near version context.
  const explicit = /`?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`?\s+(?:package\s+)?version|(?:package|crate|workspace)\s+`?([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`?/i.exec(body);
  if (explicit) return explicit[1] || explicit[2];
  for (const match of String(body || '').matchAll(/`([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`/gi)) return match[1];
  const leaf = String(manifestPath || '').split('/').filter(Boolean).at(-2) || String(manifestPath || '').replace(/\.(?:toml|json)$/i, '') || 'workspace-package';
  return leaf;
}

function parseVersionDeclarations(body) {
  const declarations = [];
  const pattern = /`?([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:toml|json|ya?ml|props|csproj|gradle))(?::\d+)?`?[^.;\n]{0,110}?\bversion\s*=\s*["']?([0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?)["']?/gi;
  for (const match of body.matchAll(pattern)) {
    declarations.push({ manifestPath: match[1].replace(/^\.\//, ''), version: match[2] });
  }
  // Alternate prose form: <path> declares <version>, while <path> still declares <version>.
  const prosePattern = /`?([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\.(?:toml|json|ya?ml|props|csproj|gradle))(?::\d+)?`?(?:\s+declares|\s+has|\s+still\s+declares)?\s+`?([0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?)`?/gi;
  if (!declarations.length) {
    for (const match of body.matchAll(prosePattern)) declarations.push({ manifestPath: match[1].replace(/^\.\//, ''), version: match[2] });
  }
  return declarations.filter((item, index, list) => list.findIndex((other) => other.manifestPath === item.manifestPath && other.version === item.version) === index);
}

function versionResolutionMention(text, discrepancy) {
  if (!discrepancy.packageName && !/\b(?:version|lock delta)\b/i.test(text)) return false;
  const names = [discrepancy.packageName, discrepancy.component, discrepancy.manifestPath, String(discrepancy.component || '').split('/').at(-1)].filter(Boolean);
  const mentionsTarget = names.some((name) => String(text).toLowerCase().includes(String(name).toLowerCase()));
  const resolutionSignal = /(?:version\s+(?:blocker\s+)?(?:is\s+)?resolved|source[- ]version\s+blocker[^\n]{0,60}passed|version consistency[^\n]{0,60}(?:exit(?:s)?\s*0|passed)|version alignment|version[^\n.]{0,60}(?:aligned|updated|corrected|resolved)|lock delta[^\n]{0,100}(?:→|->)|source version consistency|compiling\s+[^\n]{0,60}\s+v?\d+\.\d+\.\d+|resolved[^\n]{0,60}version|version[^\n]{0,40}now\s+v?\d+\.\d+\.\d+)/i.test(text);
  if (!resolutionSignal) return false;
  if (mentionsTarget) return true;
  // If the discrepancy had no package identity, match explicit package context and any newer resolved version mention.
  const explicitPackage = new RegExp(`\\b${String(discrepancy.packageName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text);
  return !discrepancy.packageName || explicitPackage || /\bversion\b/i.test(text) && /(?:resolved|aligned|exited 0|exits 0|blocker)/i.test(text);
}

function detectForgeCombination(config, body, comment, resolver, commentId, createdAt) {
  const adapter = shaFrom(body,
    /Adapter(?:\s+pin)?:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i,
    /adapter\s+(?:pin\s+)?`?([0-9a-f]{8,40})`?/i,
    /adapterRevision\s*[:=]\s*`?([0-9a-f]{7,40})`?/i);
  const host = shaFrom(body,
    /Host(?:\s+pin)?:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i,
    /host(?:\s+pin)?\s*`?([0-9a-f]{8,40})`?/i,
    /hostRevision\s*[:=]\s*`?([0-9a-f]{7,40})`?/i);
  const clock = shaFrom(body,
    /(?:Live clock|live clock|Clock)(?:\s+pin)?:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i,
    /live clock(?:\s+pin)?\s*`?([0-9a-f]{8,40})`?/i,
    /clockRevision\s*[:=]\s*`?([0-9a-f]{7,40})`?/i);
  if (!adapter || !host || !clock) return null;
  const context = /(?:joint|combination|cross[- ]platform|parity|sample[- ]accurate|bit[- ]identical|actual\s+`?[\w.-]+\.(?:so|vst3|dll)|compiled\s+(?:plugin\s+)?module|accepted\s+joint)/i.test(body);
  if (!context) return null;
  if (/\bClaiming\b/i.test(body.slice(0, 320)) && !/\b(?:PASS|passed|verified)\b/i.test(body)) return null;
  const joint = shaFrom(body,
    /(?:Disposable [Jj]oint(?: tree)?|joint merge|Resulting Disposable Joint Tree|Disposable joint)[^`\n]*?`?([0-9a-f]{7,40})`?/i,
    /disposable joint\s*`?([0-9a-f]{8,40})`?/i);
  const jointTree = shaFrom(body, /joint[^\n]*?tree\s*`?([0-9a-f]{40})`?/i, /tree\s*`?([0-9a-f]{40})`?/i);
  const moduleSha = shaFrom(body, /Module SHA-256\s*`?([0-9a-f]{64})`?/i);
  const mentionsLinux = /\bLinux\b|\.so\b/i.test(body);
  const mentionsWindows = /\bWindows\b|\bMSVC\b|\.dll\b|\.vst3\b/i.test(body);
  const platform = mentionsLinux && !mentionsWindows ? 'linux' : mentionsWindows && !/\bLinux joint\b/i.test(body) ? 'windows' : mentionsLinux ? 'linux' : 'unknown';
  const accepted = /\b(?:PASS|passed|accepted|verified)\b/i.test(body);
  const productKey = productForText(config || { products: [] }, body, { fallback: null });
  const productConfig = (config?.products || []).find((product) => product.key === productKey) || null;
  if (!productConfig) return null;
  const effectiveProductKey = productConfig.key;
  const independentProduct = productConfig.independent === true;
  const compiled = /actual\s+[^\n]{0,60}(?:\.so|\.vst3|\.dll|DLL|module)|\b[\w.-]+\.(?:so|vst3|dll)\b[^\n]{0,40}(?:loaded|rendered|DLL|module)/i.test(body);
  return {
    id: `forge-combo:comment:${commentId}:${platform}`,
    platform,
    adapterRevision: resolver?.resolve?.(adapter) || adapter,
    hostRevision: resolver?.resolve?.(host) || host,
    clockRevision: resolver?.resolve?.(clock) || clock,
    jointRevision: joint ? (resolver?.resolve?.(joint) || joint) : null,
    jointTree,
    moduleSha256: moduleSha,
    productKey: effectiveProductKey,
    independentProduct,
    scope: compiled ? 'compiled_plugin_module' : 'tests_only',
    sampleAccurate: /sample-accurate|sample accurate|bitwise|bit-identical|parity/i.test(body),
    result: accepted ? 'passed' : 'reported',
    acceptedCombination: accepted,
    reportedAt: createdAt,
    reportedByRoleKey: comment.roleKey || null,
    sourceUrl: comment.htmlUrl || null,
    note: truncate(stripMarkdown(body), 900),
  };
}

export function extractArtifactSignals({ comments = [], resolver, now = Date.now(), config = null } = {}) {
  const resolvedComments = comments.slice().sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  const artifacts = [];
  const defects = [];
  const versionDiscrepancies = [];
  const forgeCombinations = [];
  const releaseVersion = config?.release?.version || null;
  const rootManifest = convention(config, 'workspaceManifestPath', 'Cargo.toml') || 'Cargo.toml';

  for (const comment of resolvedComments) {
    const body = normalizeText(comment.body);
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const createdAt = comment.createdAt || null;

    // Private release package / artifact delivery.
    if (/\.(?:zip|tar\.gz|tgz|7z)\b/i.test(body) && /(?:sha-?256|sha256)\*{0,2}:\s*`?[0-9a-fA-F]{64}`?/i.test(body) && /(?:source pin|source commit|commit|revision)\*{0,2}:\s*(?:commit\s*)?`?[0-9a-f]{7,40}`?/i.test(body)) {
      const sha256 = shaFrom(body, /(?:Zip\s+)?SHA-?256:\*{0,2}\s*`?([0-9a-f]{64})`?/i, /`?([0-9a-f]{64})`?/i);
      const name = /([A-Za-z0-9_.-]+\.(?:zip|tar\.gz|tgz|7z))\b/i.exec(body)?.[1] || 'package.bin';
      const revisionRaw = /(?:Source pin|Source commit|Commit|Revision):\*{0,2}\s*(?:commit\s*)?`?([0-9a-f]{7,40})`?/i.exec(body)?.[1];
      const revision = revisionRaw ? (resolver?.resolve?.(revisionRaw) || revisionRaw.toLowerCase()) : null;
      const treeRaw = extractTree(body, resolver);
      const sizeMatch = /(\d+(?:\.\d+)?)\s*MiB/i.exec(body);
      const filesMatch = /(\d+)\s+files\b/i.exec(body);
      const manifestEntries = /Manifest internal consistency:\s*all\s+(\d+)\s+entries hash-match/i.exec(body)?.[1] || /SHA256SUMS\.txt[^\n]*?(\d+)\s+entries/i.exec(body)?.[1] || /manifest consistent\s*\((\d+)\s+entries\)/i.exec(body)?.[1] || null;
      const manifestChecked = /Manifest internal consistency:[^\n]*hash-match|zero missing|manifest consistent/i.test(body || '');
      const cliVersion = /--version[^\n]*?([0-9]+\.[0-9]+\.[0-9]+)/i.exec(body)?.[1] || null;
      const delivered = /shipped to owner|delivered|private RC|private package/i.test(body);
      const privateScope = /private|shipped to owner Desktop/i.test(body);
      artifacts.push({
        id: `artifact:comment:${commentId}`,
        kind: 'private_release_package',
        name,
        sha256,
        version: /(\d+\.\d+\.\d+(?:-rc\d+)?)/i.exec(name)?.[1] || cliVersion || null,
        revision, tree: treeRaw,
        sizeMiB: sizeMatch ? Number(sizeMatch[1]) : null,
        fileCount: filesMatch ? Number(filesMatch[1]) : null,
        distribution: privateScope ? 'private_owner_delivery' : 'observed_artifact',
        delivered,
        publicRelease: false,
        packageChecks: {
          manifestEntries: manifestEntries ? Number(manifestEntries) : null,
          manifestInternalConsistency: manifestChecked,
          cliVersion,
          demoResolutionPresent: /(?:demo|resource)[^\n]*(?:resolution path|path)[^\n]*verified/i.test(body),
          devGeneratorsAbsent: /(?:dev generators?)[^\n]*(?:confirmed absent|absent)/i.test(body),
          guidesPresent: /(\d+)\s+guides/i.test(body),
          schemasPresent: /(\d+)\s+schemas/i.test(body),
          studioExactTargetOutput: /(?:[A-Za-z0-9_.-]+\.(?:exe|bin)) is the exact locked/i.test(body),
        },
        runtimeVerified: false,
        releaseReady: false,
        reportedAt: createdAt,
        reportedByRoleKey: comment.roleKey || null,
        sourceUrl: comment.htmlUrl || null,
        note: truncate(stripMarkdown(body), 1200),
      });
      continue;
    }

    // Confirmed product defect / respin blocker report. Candidate respin
    // summaries or generic verification reports mentioning defects are not
    // themselves confirmed-defect evidence.
    const candidateSummary = /^#{1,4}[^\n]*\bcandidate\s+(?:assembly|respin)\b|QA-confirmed defects corrected|corrective\s+(?:RC|candidate|build)/i.test(body);
    const defectHeading = /(?:Product Defect\s*[—-]|CONFIRMED[^\n]{0,80}(?:DEFECT|RESPIN-BLOCKING)|\bconfirmed\b[^\n]{0,80}\bdefect\b|\b(?:respin-blocking|release-blocking)\b[^\n]{0,60}\bdefect\b|\bproduct (?:CLI[- ]parsing )?defect\b)/i.test(body);
    const defectObservation = /(?:Observed:\*{0,2}[^\n]{0,120}(?:Exit\s*`?\d|stderr|repro|failed)|CONFIRMED[^\n]{0,80}(?:DEFECT|RESPIN-BLOCKING)|Product Defect\s*[—-]|definite\s+(?:product|CLI|runtime))/i.test(body);
    if (!candidateSummary && defectHeading && defectObservation) {
      const revision = extractExactPin(body, resolver);
      const tree = extractTree(body, resolver);
      const confirmed = /CONFIRMED[^\n]{0,80}(?:DEFECT|RESPIN-BLOCKING)|Product Defect\s*[—-]/i.test(body) || /Observed:\*{0,2}[^\n]*Exit\s*`?1`?/i.test(body) || /\bdefinite\s+(?:product|CLI|runtime)\b/i.test(body);
      const title = /^#{1,4}\s*(.+)$/m.exec(body)?.[1]?.trim() || firstLine(body, 220);
      const defectKind = /positional|--snap|argument parsing|CLI[- ]parsing/i.test(body) ? 'positional_cli_parsing' : 'product_defect';
      const existing = defects.find((item) => shortMatch(item.revision, revision) && item.kind === defectKind);
      const record = {
        id: `defect:comment:${commentId}`,
        kind: defectKind,
        title: truncate(title, 220),
        summary: truncate(stripMarkdown(body), 1600),
        revision, tree,
        classification: 'product_defect',
        confirmed,
        blocking: /respin-blocking|release blocker|not ready for packaging|actionable defect|blocking/i.test(body),
        fullVerificationComplete: !/held pending respin|Unexecuted Coverage|held pending/i.test(body),
        replacementCandidateRequired: /respin|replacement candidate|not ready for packaging/i.test(body),
        publicReleaseBlocked: false,
        responsibleRoleKey: roleMentioned(config, /(?:Responsible (?:Agent|Role|Owner):\s*)([^\n]+)/i.exec(body)?.[1] || ''),
        reportedByRoleKey: comment.roleKey || null,
        reportedAt: createdAt,
        sourceUrl: comment.htmlUrl || null,
        evidence: [
          { label: 'Defect report', url: comment.htmlUrl || null },
          ...(/%snap|--snap/i.test(body) ? [{ label: '--snap reproduction in report', url: comment.htmlUrl || null }] : []),
        ],
        note: truncate(stripMarkdown(body), 1200),
      };
      record.publicReleaseBlocked = Boolean(record.blocking && record.confirmed && !/corrected|fixed|resolved/i.test(body.slice(0, 240)));
      if (existing) {
        const existingTime = timeOf(existing.reportedAt);
        const nextTime = timeOf(record.reportedAt);
        Object.assign(existing, nextTime >= existingTime ? record : existing, {
          confirmed: existing.confirmed || record.confirmed,
          blocking: existing.blocking || record.blocking,
          publicReleaseBlocked: existing.publicReleaseBlocked || record.publicReleaseBlocked,
          replacementCandidateRequired: existing.replacementCandidateRequired || record.replacementCandidateRequired,
          fullVerificationComplete: existing.fullVerificationComplete && record.fullVerificationComplete,
        });
      } else defects.push(record);
    }

    // Independent/package workspace version discrepancy. Versions and paths
    // are parsed from evidence rather than assumed from a known package.
    const declarations = parseVersionDeclarations(body);
    const distinctVersions = [...new Set(declarations.map((item) => item.version))];
    const hasVersionDiscrepancySignal = /(?:version|package)[^\n.]{0,100}(?:differ|mismatch|discrep|stale|while|whereas)|(?:\bversion\s*=\s*["']?[0-9]+\.[0-9]+\.[0-9]+["']?[^\n.]{0,120}\bwhile|\bstill declares\b)/i.test(body);
    if (declarations.length >= 2 && distinctVersions.length >= 2 && hasVersionDiscrepancySignal) {
      const findWorkspace = (item) => configuredWorkspaceForPath(config, item.manifestPath);
      const nested = declarations.find((item) => item.manifestPath !== rootManifest && (findWorkspace(item) || item.manifestPath.includes('/')));
      const root = declarations.find((item) => item.manifestPath === rootManifest) || declarations.find((item) => item !== nested) || declarations[0];
      const packageDecl = nested || declarations.find((item) => item !== root) || declarations[0];
      const workspaceVersion = releaseVersion || root?.version || [...distinctVersions].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0] || null;
      const packageVersion = packageDecl?.version || distinctVersions.find((version) => version !== workspaceVersion) || null;
      const componentPath = packageDecl?.manifestPath ? packageDecl.manifestPath.replace(/\/[^/]+$/, '') : null;
      const workspaceConfig = packageDecl ? findWorkspace(packageDecl) : null;
      const packageName = packageNameForPath(config, packageDecl?.manifestPath || workspaceConfig?.manifestPath || '', body);
      if (packageVersion && workspaceVersion && packageVersion !== workspaceVersion) {
        const revision = extractExactPin(body, resolver);
        const existing = versionDiscrepancies.find((item) => item.packageName === packageName && item.packageVersion === packageVersion && item.workspaceVersion === workspaceVersion && (!item.revision || !revision || shortMatch(item.revision, revision)));
        const record = {
          id: `version-discrepancy:comment:${commentId}`,
          component: componentPath || workspaceConfig?.path || 'workspace',
          packageName,
          packageVersion,
          workspaceVersion,
          manifestPath: packageDecl?.manifestPath || workspaceConfig?.manifestPath || null,
          revision,
          independentWorkspace: Boolean((packageDecl?.manifestPath && packageDecl.manifestPath !== rootManifest) || workspaceConfig),
          classification: 'package_version_discrepancy',
          blocking: true,
          title: `Independent ${packageName} package version ${packageVersion} differs from workspace ${workspaceVersion}`,
          summary: truncate(stripMarkdown(body), 700),
          resolved: false,
          reportedAt: createdAt,
          reportedByRoleKey: comment.roleKey || null,
          sourceUrl: comment.htmlUrl || null,
        };
        if (existing) { if (timeOf(createdAt) >= timeOf(existing.reportedAt)) Object.assign(existing, record); }
        else versionDiscrepancies.push(record);
      }
    }

    const combo = detectForgeCombination(config, body, comment, resolver, commentId, createdAt);
    if (combo) forgeCombinations.push(combo);
  }

  // Resolve version discrepancies only when a later comment records an explicit
  // version alignment/resolution for the same package/component.
  for (const discrepancy of versionDiscrepancies) {
    if (discrepancy.resolved) continue;
    const later = resolvedComments.find((comment) => timeOf(comment.createdAt) > timeOf(discrepancy.reportedAt) && versionResolutionMention(normalizeText(comment.body), discrepancy));
    if (later) {
      discrepancy.resolved = true;
      discrepancy.resolvedAt = later.createdAt;
      discrepancy.resolvedRevision = extractExactPin(later.body, resolver);
      discrepancy.resolvedByRoleKey = later.roleKey || null;
      discrepancy.resolvedSourceUrl = later.htmlUrl || null;
      discrepancy.resolutionNote = truncate(stripMarkdown(later.body), 260);
    }
  }

  // Deduplicate cross-platform combinations by platform + exact pins, preferring
  // accepted/passing compiled-module evidence.
  const comboMap = new Map();
  for (const combo of forgeCombinations) {
    const key = `${combo.platform}|${combo.adapterRevision}|${combo.hostRevision}|${combo.clockRevision}`;
    const existing = comboMap.get(key);
    if (!existing) { comboMap.set(key, combo); continue; }
    const better = (combo.acceptedCombination ? 1 : 0) + (combo.result === 'passed' ? 1 : 0) >= (existing.acceptedCombination ? 1 : 0) + (existing.result === 'passed' ? 1 : 0) ? combo : existing;
    const merged = { ...existing, ...better };
    merged.jointRevision = combo.jointRevision || existing.jointRevision;
    merged.jointTree = combo.jointTree || existing.jointTree;
    merged.moduleSha256 = combo.moduleSha256 || existing.moduleSha256;
    merged.acceptedCombination = existing.acceptedCombination || combo.acceptedCombination;
    merged.result = existing.result === 'passed' || combo.result === 'passed' ? 'passed' : better.result;
    merged.scope = existing.scope === 'compiled_plugin_module' || combo.scope === 'compiled_plugin_module' ? 'compiled_plugin_module' : better.scope;
    merged.sampleAccurate = existing.sampleAccurate || combo.sampleAccurate;
    merged.sourceUrl = better.sourceUrl;
    merged.note = better.note;
    comboMap.set(key, merged);
  }
  const uniqueForgeCombinations = [...comboMap.values()];

  // A later corrective respin/artifact that explicitly supersedes or corrects the
  // defective revision resolves the old defect (historical artifact kept).
  for (const defect of defects) {
    if (!defect.confirmed || defect.resolved) continue;
    const defectTokens = new Set(String(`${defect.title} ${defect.kind} ${defect.summary}`).toLowerCase().match(/[a-z0-9-]{4,}/g) || []);
    const laterFix = resolvedComments.find((comment) => {
      if (timeOf(comment.createdAt) <= timeOf(defect.reportedAt)) return false;
      const body = normalizeText(comment.body);
      const corrective = /(?:QA-confirmed defects? corrected|corrective\s+(?:RC|candidate|build)|(?:defects?|regression)[^\n.]{0,80}(?:corrected|fixed|resolved)|supersedes\s+`?[0-9a-f]{7,40}`?[^\n.]{0,80}(?:correct|fix|pre-correction)|fix(?:es|ed)?[^\n.]{0,60}defect|resolves?[^\n.]{0,60}defect|no longer misclassif)/i.test(body);
      if (!corrective) return false;
      const mentionsRevision = defect.revision && (body.includes(defect.revision.slice(0, 7)) || extractRevisions(body, resolver).some((rev) => shortMatch(rev, defect.revision)));
      const mentionsKind = [...defectTokens].filter((token) => ['positional', 'snap', 'cli', 'parsing', 'defect'].includes(token)).some((token) => body.toLowerCase().includes(token));
      return mentionsRevision || mentionsKind;
    });
    if (laterFix) {
      defect.resolved = true;
      defect.resolvedAt = laterFix.createdAt;
      defect.resolvedByRevision = extractExactPin(laterFix.body, resolver);
      defect.resolvedByRoleKey = laterFix.roleKey || null;
      defect.resolvedSourceUrl = laterFix.htmlUrl || null;
      defect.resolutionNote = truncate(stripMarkdown(laterFix.body), 260);
      defect.publicReleaseBlocked = false;
    }
  }

  // Link artifacts to confirmed defects at the same revision.
  for (const artifact of artifacts) {
    const defect = defects.find((item) => item.revision && artifact.revision && shortMatch(item.revision, artifact.revision) && item.confirmed) || defects.find((item) => item.revision && artifact.revision && shortMatch(item.revision, artifact.revision));
    artifact.defects = defect ? [defect.id] : [];
    artifact.runtimeVerified = false;
    artifact.releaseReady = false;
    artifact.blockedByDefect = Boolean(defect && !defect.resolved);
  }
  return { releaseArtifacts: artifacts, productDefects: defects, versionDiscrepancies, forgeCombinations: uniqueForgeCombinations };
}

