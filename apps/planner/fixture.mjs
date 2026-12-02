/** Synthetic Studio dataset for fixture mode. Install a real ACL before exposing any APIs. */
export function studioFixture() {
  const project = { workspaceId: 'studio-demo', projectId: 'draft-sync' };
  const row = (id, type, title, fields) => ({ ...project, id, type, title, revision: 1, ...fields });
  return {
    project,
    roomId: 'review-room',
    specificationId: 'spec-1',
    selectedIds: ['req-1', 'ac-1', 'note-1'],
    artifacts: [
      row('spec-1', 'specification', 'Draft collaboration', { artifactIds: ['req-1'] }),
      row('req-1', 'requirement', 'Reconnect', { text: 'Reconnect to the draft.', acceptanceIds: ['ac-1'], sourceIds: ['note-1'] }),
      row('ac-1', 'acceptance_criterion', 'Offline edit', { text: 'Each participant sees both edits after reconnect.' }),
      row('note-1', 'note', 'Workshop objection', { text: 'Do not overwrite offline work.' }),
      row('pkg-1', 'work_package', 'Draft persistence', { batch: 1 }),
      row('pkg-2', 'work_package', 'Reconnect client', { batch: 2, dependsOn: ['pkg-1'] }),
      row('pkg-3', 'work_package', 'Presentation overlay', { batch: 1, presentationArrows: ['pkg-1'] }),
    ],
  };
}
