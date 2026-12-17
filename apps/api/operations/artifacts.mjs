// Deterministic extraction of private release artifacts, confirmed product
// defects, package-version discrepancies and independent Forge cross-platform
// verification combinations. Imported comment text is data only.

import { truncate } from './evidence.mjs';
import { firstLine, normalizeText, stripMarkdown } from './parsing.mjs';

const SHA256 = /([0-9a-f]{64})/i;

function shaFrom(text, ...patterns) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

export function extractArtifactSignals({ comments = [], resolver, now = Date.now() }) {
  const shortMatch = (a, b) => Boolean(a && b && (String(a).startsWith(String(b)) || String(b).startsWith(String(a))));
  const revisionCandidateText = (text) => String(text || '');
  const timeOf = (value) => typeof value === 'number' ? value : Date.parse(value || 0) || 0;
  const resolvedComments = comments.slice().sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  const artifacts = [];
  const defects = [];
  const versionDiscrepancies = [];
  const forgeCombinations = [];
  for (const comment of resolvedComments) {
    const body = normalizeText(comment.body);
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const createdAt = comment.createdAt || null;

    // Private RC / package artifact delivery.
    if (/\.zip\b/i.test(body) && /(?:zip\s+)?SHA-256:\*{0,2}\s*`?[0-9a-fA-F]{64}`?/i.test(body) && /Source pin:\*{0,2}\s*(?:commit\s*)?`?[0-9a-f]{7,40}`?/i.test(body)) {
      const sha256 = shaFrom(body, /(?:Zip\s+)?SHA-256:\*{0,2}\s*`?([0-9a-f]{64})`?/i);
      const name = /([A-Za-z0-9_.-]+\.zip)\b/i.exec(body)?.[1] || 'package.zip';
      const revisionRaw = /Source pin:\*{0,2}\s*(?:commit\s*)?`?([0-9a-f]{7,40})`?/i.exec(body)?.[1];
      const revision = revisionRaw ? (resolver?.resolve?.(revisionRaw) || revisionRaw.toLowerCase()) : null;
      const treeRaw = /(?:Source pin:[^\n]*?tree|tree)\s*`?([0-9a-f]{40})`?/i.exec(body)?.[1];
      const sizeMatch = /(\d+(?:\.\d+)?)\s*MiB/i.exec(body);
      const filesMatch = /(\d+)\s+files\b/i.exec(body);
      const manifestEntries = /Manifest internal consistency:\s*all\s+(\d+)\s+entries hash-match/i.exec(body)?.[1] || /SHA256SUMS\.txt[^\n]*?(\d+)\s+entries/i.exec(body)?.[1] || /manifest consistent\s*\((\d+)\s+entries\)/i.exec(body)?.[1] || null;
      const manifestChecked = /Manifest internal consistency:[^\n]*hash-match|zero missing|manifest consistent/i.test(body || '');
      const cliVersion = /--version[^\n]*?([0-9]+\.[0-9]+\.[0-9]+)/i.exec(body)?.[1] || null;
      const delivered = /shipped to owner|delivered|private RC/i.test(body);
      const privateScope = /private|shipped to owner Desktop/i.test(body);
      artifacts.push({
        id: `artifact:comment:${commentId}`,
        kind: 'private_release_package',
        name,
        sha256,
        version: /(\d+\.\d+\.\d+(?:-rc\d+)?)/i.exec(name)?.[1] || cliVersion || null,
        revision, tree: treeRaw ? (resolver?.resolve?.(treeRaw) || treeRaw.toLowerCase()) : null,
        sizeMiB: sizeMatch ? Number(sizeMatch[1]) : null,
        fileCount: filesMatch ? Number(filesMatch[1]) : null,
        distribution: privateScope ? 'private_owner_delivery' : 'observed_artifact',
        delivered,
        publicRelease: false,
        packageChecks: {
          manifestEntries: manifestEntries ? Number(manifestEntries) : null,
          manifestInternalConsistency: manifestChecked,
          cliVersion,
          demoResolutionPresent: /Exe-relative demo resolution path verified/i.test(body),
          devGeneratorsAbsent: /Dev generators[^\n]*(?:confirmed absent|absent)/i.test(body),
          guidesPresent: /(\d+)\s+guides/i.test(body),
          schemasPresent: /(\d+)\s+schemas/i.test(body),
          studioExactTargetOutput: /studio\.exe is the exact locked/i.test(body),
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
    const candidateSummary = /^#{1,4}\s*0\.9\.1 candidate (?:assembly|respin)\b|QA-confirmed defects corrected/i.test(body);
    const defectReport = /(?:Product Defect\s*[—-]|CONFIRMED RESPIN-BLOCKING CLI DEFECT|\bproduct (?:CLI[- ]parsing )?defect\b|positional-project parsing[^\n]{0,80}misclassif|treats `?--snap`? as a positional)/i.test(body);
    if (!candidateSummary && defectReport && /(?:--snap|positional|product defect|respin-blocking)/i.test(body)) {
      const revisionRaw = /Exact Pin Verified:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1]
        || /on candidate\s+`?([0-9a-f]{7,40})`?/i.exec(body)?.[1]
        || /candidate\s+`?([0-9a-f]{7,40})`?/i.exec(body)?.[1];
      const revision = revisionRaw ? (resolver?.resolve?.(revisionRaw) || revisionRaw.toLowerCase()) : null;
      const treeRaw = /(?:Git Tree|Required Tree|tree):\*{0,2}\s*`?([0-9a-f]{40})`?/i.exec(body)?.[1];
      const confirmed = /CONFIRMED[^\n]{0,80}(?:DEFECT|RESPIN-BLOCKING)|Product Defect\s*[—-]/i.test(body) || /Observed:\*{0,2}[^\n]*Exit\s*`?1`?/i.test(body);
      const title = /^#{1,4}\s*(.+)$/m.exec(body)?.[1]?.trim() || firstLine(body, 220);
      const defectKind = /positional|--snap/i.test(body) ? 'positional_cli_parsing' : 'product_defect';
      const existing = defects.find((item) => shortMatch(item.revision, revision) && item.kind === defectKind);
      const record = {
        id: `defect:comment:${commentId}`,
        kind: defectKind,
        title: truncate(title, 220),
        summary: truncate(stripMarkdown(body), 1600),
        revision, tree: treeRaw ? (resolver?.resolve?.(treeRaw) || treeRaw.toLowerCase()) : null,
        classification: 'product_defect',
        confirmed,
        blocking: /respin-blocking|release blocker|not ready for packaging|actionable defect/i.test(body),
        fullVerificationComplete: !/held pending respin|Unexecuted Coverage|held pending/i.test(body),
        replacementCandidateRequired: /respin|replacement candidate|not ready for packaging/i.test(body),
        publicReleaseBlocked: false,
        responsibleRoleKey: /Windows Integrator|Rune Entrypoint/i.test(body) ? 'windows-integrator' : null,
        reportedByRoleKey: comment.roleKey || null,
        reportedAt: createdAt,
        sourceUrl: comment.htmlUrl || null,
        evidence: [
          { label: 'Defect report', url: comment.htmlUrl || null },
          ...(/%snap|--snap/i.test(body) ? [{ label: '--snap reproduction in report', url: comment.htmlUrl || null }] : []),
        ],
        note: truncate(stripMarkdown(body), 1200),
      };
      record.publicReleaseBlocked = Boolean(record.blocking && record.confirmed);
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

    // Independent Rune package-version discrepancy (separate from root workspace version).
    const versionResolvedNote = /(?:version blocker is resolved|source[- ]version blocker is marked passed|source version consistency now exits 0|lock delta is only[^\n]*0\.0\.1[^\n]*0\.9\.1|version alignment[^\n]*0\.9\.1|Compiling rizzdaw-rune v0\.9\.1)/i.test(body);
    if (versionResolvedNote) {
      for (const item of versionDiscrepancies) {
        if (item.resolved) continue;
        if (!item.revision || /ade89114|8e4e63ce/i.test(revisionCandidateText(comment.body))) {
          item.resolved = true; item.resolvedAt = createdAt; item.resolvedByRoleKey = comment.roleKey || null; item.resolvedSourceUrl = comment.htmlUrl || null;
          item.resolutionNote = truncate(stripMarkdown(body), 260);
        }
      }
    }
    if (!versionResolvedNote && /(?:\brizzdaw-rune\b|experimental\/rune\/Cargo\.toml)/i.test(body) && /\b0\.0\.1\b/.test(body) && /(?:version|package)/i.test(body) && /(?:0\.9\.1|workspace version|version check|version =)/i.test(body)) {
      const validSha = (value) => /^(?=.*[a-f])[0-9a-f]{7,40}$/i.test(String(value || ''));
      const revisionRaw = [...body.matchAll(/`?([0-9a-f]{40})`?/gi)].map((m) => m[1]).find(validSha) || null;
      const revision = revisionRaw ? (resolver?.resolve?.(revisionRaw) || revisionRaw.toLowerCase()) : null;
      const existing = versionDiscrepancies.find((item) => shortMatch(item.revision, revision) || (!item.revision && !revision));
      const record = {
        id: `version-discrepancy:comment:${commentId}`,
        component: 'experimental/rune',
        packageName: 'rizzdaw-rune',
        packageVersion: '0.0.1',
        workspaceVersion: '0.9.1',
        revision,
        independentWorkspace: true,
        classification: 'package_version_discrepancy',
        blocking: true,
        title: 'Independent rizzdaw-rune package version 0.0.1 differs from root workspace 0.9.1',
        summary: truncate(stripMarkdown(body), 700),
        reportedAt: createdAt,
        reportedByRoleKey: comment.roleKey || null,
        sourceUrl: comment.htmlUrl || null,
      };
      if (existing) { if (timeOf(createdAt) >= timeOf(existing.reportedAt)) Object.assign(existing, record); }
      else versionDiscrepancies.push(record);
    }

    // Accepted Forge cross-platform verification combination.
    if (/2085d9b4/i.test(body) && /58f087c9/i.test(body) && /3056b1c0/i.test(body)) {
      const revisionOf = (pattern) => {
        const raw = pattern.exec(body)?.[1];
        return raw ? (resolver?.resolve?.(raw) || raw.toLowerCase()) : null;
      };
      const adapter = shaFrom(body, /Adapter(?:\s+pin)?:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i, /adapter\s+`?([0-9a-f]{8,40})`?/i);
      const host = shaFrom(body, /Host(?:\s+pin)?:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i, /host(?:\s+pin)?\s*`?([0-9a-f]{8,40})`?/i);
      const clock = shaFrom(body, /(?:Live clock|live clock|Clock)(?:\s+pin)?:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i, /live clock(?:\s+pin)?\s*`?([0-9a-f]{8,40})`?/i);
      const joint = shaFrom(body, /(?:Disposable [Jj]oint(?: tree)?|joint merge|Resulting Disposable Joint Tree)[^`\n]*?`?([0-9a-f]{7,40})`?/i, /disposable joint\s*`?([0-9a-f]{8,40})`?/i);
      const jointTree = shaFrom(body, /joint[^\n]*?tree\s*`?([0-9a-f]{40})`?/i, /tree\s*`?([0-9a-f]{40})`?/i);
      const moduleSha = shaFrom(body, /Module SHA-256\s*`?([0-9a-f]{64})`?/i);
      const platform = /\bWindows\b/i.test(body) && !/\bLinux joint PASS\b/i.test(body) ? 'windows' : 'linux';
      const accepted = /PASS|accepted|passed|verified/i.test(body) && /actual (?:compiled )?(?:Forge\.so|Forge\.vst3|DLL|module)|sample-accurate|parity/i.test(body);
      if (adapter && host && clock) {
        forgeCombinations.push({
          id: `forge-combo:comment:${commentId}:${platform}`,
          platform,
          adapterRevision: resolver?.resolve?.(adapter) || adapter,
          hostRevision: resolver?.resolve?.(host) || host,
          clockRevision: resolver?.resolve?.(clock) || clock,
          jointRevision: joint ? (resolver?.resolve?.(joint) || joint) : null,
          jointTree,
          moduleSha256: moduleSha,
          productKey: 'forge-vst3',
          independentProduct: true,
          scope: /actual .*?(?:Forge\.so|Forge\.vst3|DLL)/i.test(body) ? 'compiled_plugin_module' : 'tests_only',
          sampleAccurate: /sample-accurate|sample accurate|bitwise|bit-identical|parity/i.test(body),
          result: accepted ? 'passed' : 'reported',
          acceptedCombination: true,
          reportedAt: createdAt,
          reportedByRoleKey: comment.roleKey || null,
          sourceUrl: comment.htmlUrl || null,
          note: truncate(stripMarkdown(body), 900),
        });
      }
    }
  }
  // A later explicit version-alignment / respin note resolves older Rune package-version discrepancies.
  for (const discrepancy of versionDiscrepancies) {
    const later = resolvedComments.find((comment) => timeOf(comment.createdAt) > timeOf(discrepancy.reportedAt) &&
      /(?:rizzdaw-rune|experimental\/rune)/i.test(comment.body) && /\b0\.9\.1\b/.test(comment.body) &&
      /(?:resolved|version alignment|version blocker|Compiling rizzdaw-rune v0\.9\.1|aligned)/i.test(comment.body));
    if (later) {
      discrepancy.resolved = true;
      discrepancy.resolvedAt = later.createdAt;
      discrepancy.resolvedByRoleKey = later.roleKey || null;
      discrepancy.resolvedSourceUrl = later.htmlUrl || null;
      discrepancy.resolutionNote = truncate(stripMarkdown(later.body), 260);
    }
  }
  // Deduplicate Forge combinations by platform + exact accepted pins, preferring accepted/compiled evidence.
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
  // A later corrective respin/artifact that explicitly supersedes the defective
  // candidate and states the QA defects are corrected resolves the old defect
  // finding for the active candidate track (the historical artifact remains
  // recorded with its defect link).
  for (const defect of defects) {
    if (!defect.confirmed || defect.resolved) continue;
    const laterFix = resolvedComments.find((comment) => timeOf(comment.createdAt) > timeOf(defect.reportedAt) &&
      /(?:QA-confirmed defects corrected|correcting the QA-confirmed positional-CLI defect|corrective RC|Positional CLI parsing[^\n]*now|supersedes\s+`?[0-9a-f]{7,40}`?[^\n]*pre-correction)/i.test(comment.body) &&
      /(?:positional|--snap|defect|supersedes)/i.test(comment.body));
    if (laterFix) {
      const revMatch = /\b(ade89114[0-9a-f]*|[0-9a-f]{40})\b/i.exec(laterFix.body);
      defect.resolved = true;
      defect.resolvedAt = laterFix.createdAt;
      defect.resolvedByRevision = revMatch?.[1] || null;
      defect.resolvedByRoleKey = laterFix.roleKey || null;
      defect.resolvedSourceUrl = laterFix.htmlUrl || null;
      defect.resolutionNote = truncate(stripMarkdown(laterFix.body), 260);
      defect.publicReleaseBlocked = false;
    }
  }
  // Link artifacts to confirmed defects.
  for (const artifact of artifacts) {
    const defect = defects.find((item) => item.revision && artifact.revision && shortMatch(item.revision, artifact.revision) && item.confirmed) || defects.find((item) => item.revision && artifact.revision && shortMatch(item.revision, artifact.revision));
    artifact.defects = defect ? [defect.id] : [];
    artifact.runtimeVerified = false;
    artifact.releaseReady = false;
    artifact.blockedByDefect = Boolean(defect && !defect.resolved);
  }
  return { releaseArtifacts: artifacts, productDefects: defects, versionDiscrepancies, forgeCombinations: uniqueForgeCombinations };
}
