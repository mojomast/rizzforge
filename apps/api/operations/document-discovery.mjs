// Generic discovery and cross-document interpretation of referenced engineering
// documents. No repository-specific paths, card IDs, counts or commit hashes.

const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const uniqBy = (items, keyFn) => { const seen = new Set(); const out = []; for (const item of items) { const key = keyFn(item); if (seen.has(key)) continue; seen.add(key); out.push(item); } return out; };
const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const trim = (value, max = 700) => { const text = norm(value); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };

export function extractBlobDocumentReferences(text, repository = null, {limit = 12, documentExtensions = ['md', 'markdown', 'json', 'txt', 'yaml', 'yml']} = {}) {
  const value = String(text || '');
  const base = String(repository?.htmlUrl || (repository?.owner && repository?.name ? `https://github.com/${repository.owner}/${repository.name}` : '')).replace(/\/$/, '');
  if (!base) return [];
  const ext = documentExtensions.map(escapeRegExp).join('|');
  const pattern = new RegExp(`${escapeRegExp(base)}/blob/([0-9a-f]{7,40})/([A-Za-z0-9_.%/-]+\\.(?:${ext}))`, 'gi');
  const found = [];
  for (const match of value.matchAll(pattern)) {
    let path;
    try { path = decodeURIComponent(match[2]); } catch { path = match[2]; }
    if (!path || path.startsWith('/') || path.split('/').some(part => part === '..' || part === '')) continue;
    const refSha = match[1].toLowerCase();
    const url = `${base}/blob/${refSha}/${path.split('/').map(encodeURIComponent).join('/')}`;
    found.push({path, ref: `commit/${refSha}`, refSha, stateKey: `docs:${path}@commit/${refSha}`, sourceUrl: url, referencedDocument: true, required: false});
    if (found.length >= limit) break;
  }
  return uniqBy(found, item => `${item.refSha}|${item.path}`);
}

export function extractCommitDocumentReferences(commits = [], repository = null, {limit = 24, perCommitLimit = 8, documentPathPattern = /^(?:AGENTS\.md|docs\/.+\.(?:md|json))$/i} = {}) {
  const base = String(repository?.htmlUrl || (repository?.owner && repository?.name ? `https://github.com/${repository.owner}/${repository.name}` : '')).replace(/\/$/, '');
  const found = [];
  const seen = new Set();
  for (const commit of commits || []) {
    const sha = String(commit?.sha || '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    let added = 0;
    for (const file of commit.files || []) {
      if (added >= perCommitLimit || found.length >= limit) break;
      const path = String(file?.path || file?.filename || '').replace(/^\/+/, '');
      if (!path || path.includes('..') || /\s/.test(path) || !documentPathPattern.test(path)) continue;
      if (String(file?.status || '').toLowerCase() === 'removed') continue;
      const key = `${sha}|${path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({
        path, ref: `commit/${sha}`, refSha: sha, stateKey: `docs:${path}@commit/${sha}`,
        sourceUrl: base ? `${base}/blob/${sha}/${path}` : null,
        referencedDocument: true, commitDocument: true, required: false, commitCommittedAt: commit.committedAt || null,
      });
      added += 1;
    }
    if (found.length >= limit) break;
  }
  return found;
}

export function extractDocumentAcceptanceClaims(documents = [], {config = null, repository = null, identifierPatterns = null} = {}) {
  const claims = [];
  const milestoneTokens = (config?.milestones || []).flatMap(item => [item.key, ...(item.patterns || [])]).filter(token => typeof token === 'string' && /^[A-Za-z0-9_-]+$/.test(token));
  for (const doc of documents || []) {
    const content = String(doc.content || '');
    if (!content || !/\b(?:accepted|acceptance)\b/i.test(content) || !/\bledger\b/i.test(content)) continue;
    const refSha = doc.refSha || null;
    const sourceUrl = doc.sourceUrl || doc.htmlUrl || (repository?.htmlUrl && refSha ? `${String(repository.htmlUrl).replace(/\/$/, '')}/blob/${refSha}/${doc.path}` : null);
    const baseClaim = {
      sourcePath: doc.path || null, sourceRef: doc.ref || null, sourceRefSha: refSha,
      sourceUrl, committedAt: doc.committedAt || doc.refHeadCommittedAt || doc.sourceTimestamp || null, observedAt: doc.observedAt || null,
      blobSha: doc.blobSha || null, authoritative: doc.authoritative === true,
    };
    const formalTotals = [];
    for (const match of content.matchAll(/(?:formal\s+totals?|reported\s+totals?|acceptance\s+totals?)[^\n]{0,220}/gi)) {
      const snippet = match[0];
      for (const ratio of snippet.matchAll(/\b(\d+)\s*\/\s*(\d+)\s+([A-Za-z][A-Za-z0-9_-]{0,24})\b/g)) {
        const scope = ratio[3].toLowerCase() === 'campaign' ? 'campaign' : ratio[3];
        if (/^(?:stages?|tests?|checks?|passed|failed|ignored)$/i.test(scope)) continue;
        formalTotals.push({scope, accepted: Number(ratio[1]), total: Number(ratio[2]), text: trim(snippet, 300)});
      }
    }
    const referencedLedgers = [];
    const flat = norm(content);
    const sentences = flat.split(/(?<=[.!?])\s+/).map(norm).filter(Boolean);
    for (const sentence of sentences) {
      for (const match of sentence.matchAll(/\b(working|published|current|engineering|earlier|old|newer)\s+ledger\b[^`\n]{0,80}`?([0-9a-f]{7,40})`?/gi)) {
        const revision = match[2].toLowerCase();
        const qualifier = match[1].toLowerCase();
        const treeSha = /tree\s*`?([0-9a-f]{7,40})`?/i.exec(sentence)?.[1]?.toLowerCase() || null;
        const stateBreakdown = {};
        for (const state of sentence.matchAll(/\b(\d+)\s+(accepted|review|active|planned|blocked|deferred|completed|integrated|superseded)\b/gi)) stateBreakdown[state[2].toLowerCase()] = Number(state[1]);
        const rowsMatch = /\bamong\s+(\d+)\s+rows\b/i.exec(sentence);
        const rowCount = rowsMatch ? Number(rowsMatch[1]) : (Object.keys(stateBreakdown).length ? Object.values(stateBreakdown).reduce((sum, value) => sum + value, 0) : null);
        referencedLedgers.push({revision, qualifier, treeSha, rowCount, stateBreakdown, acceptedFromSummary: stateBreakdown.accepted ?? null, text: trim(sentence, 420)});
      }
    }
    const additionalAcceptanceMentions = [];
    const predatesIdentifiers = [];
    const configuredPatterns = identifierPatterns || config?.documentClaims?.identifierPatterns || config?.documentDiscovery?.identifierPatterns || null;
    for (const sentence of sentences) {
      if (!/\b(?:predates|precedes|before|prior to)\b[^.\n]{0,100}\bacceptance\b/i.test(sentence) && !/\bacceptance\b[^.\n]{0,80}\b(?:working\s+ledger|newer\s+ledger|after|subsequent|predates?)\b/i.test(sentence)) continue;
      let identifiers = [...sentence.matchAll(/\b(?:[A-Z]{1,4}\d{1,4}|[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-[A-Z0-9]+)\b/g)].map(item => item[0]);
      if (Array.isArray(configuredPatterns) && configuredPatterns.length) {
        for (const pattern of configuredPatterns) {
          try {
            const regex = pattern instanceof RegExp ? new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`) : new RegExp(String(pattern), 'g');
            identifiers.push(...[...sentence.matchAll(regex)].map(item => item[0]));
          } catch { /* ignore invalid configured pattern */ }
        }
      }
      identifiers = [...new Set(identifiers.filter(Boolean))];
      if (identifiers.length) {
        additionalAcceptanceMentions.push({text: trim(sentence, 360), identifiers});
        predatesIdentifiers.push(...identifiers);
      }
    }
    if (!formalTotals.length && !referencedLedgers.length) continue;
    claims.push({
      id: `document-acceptance-claim:${(doc.path || 'doc')}@${String(refSha || doc.ref || '').slice(0, 12)}`,
      claimType: 'cross_document_acceptance_and_ledger_reference', ...baseClaim,
      formalTotals: uniqBy(formalTotals, item => `${item.scope}|${item.accepted}/${item.total}`),
      referencedLedgers: uniqBy(referencedLedgers, item => `${item.qualifier}|${item.revision}`),
      additionalAcceptanceMentions,
      candidateAdditionalIdentifiers: [...new Set(predatesIdentifiers)],
      milestoneTokens: milestoneTokens.filter(token => new RegExp(`\\b${escapeRegExp(token)}\\b`, 'i').test(content)),
      confidence: 'strongly_inferred',
      excerpt: trim(referencedLedgers[0]?.text || formalTotals[0]?.text || content.slice(0, 420), 700),
    });
  }
  return uniqBy(claims, claim => claim.id);
}
