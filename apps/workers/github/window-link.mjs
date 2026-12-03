// Read-side attribution only. Register once, while the checked approval and
// project are locked. Never rebuild an old link from a newer card/claim.
export function windowLink(state, cardId, repositoryId) {
  const card = state.board?.cards?.[cardId];
  const sub = card?.submissions?.at(-1);
  const attempt = state.board?.attempts?.[sub?.attemptId];
  if (!sub || sub.evidence.repositoryId !== repositoryId || attempt?.status !== 'submitted' ||
      attempt.cardId !== cardId || attempt.actorId !== sub.actorId || typeof attempt.fence !== 'string') return null;
  const matches = Object.entries(state.windows?.byId ?? {}).filter(([id, w]) => w.id === id &&
    w.planDigest === card.view.planDigest && w.repositoryIds.includes(repositoryId) &&
    w.packages.some(p => p.packageId === card.view.packageId && p.repositoryId === repositoryId) &&
    w.claims.some(c => c.cardId === cardId && c.attemptId === sub.attemptId && c.actorId === sub.actorId && c.fence === attempt.fence));
  return matches.length === 1 ? {windowId: matches[0][0], cardId} : null;
}
