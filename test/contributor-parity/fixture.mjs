export const actor = {actorId: 'synthetic-alex', deviceId: 'synthetic-device', projectId: 'sample-project', workspaceId: 'sample-workspace', role: 'owner'};

const node = (id, type) => ({id, type, title: id, status: 'draft', revision: 1});
const shape = (id, type, data) => ({id, type, text: id, x: 20, y: 40, width: 160, height: 96, group: null, from: null, to: null,
  revision: 1, ...data});

export const fixture = () => ({version: 1, projectId: actor.projectId, workspaceId: actor.workspaceId, revision: 7,
  graphRevision: 3, approvedDigest: null, watermark: '23',
  nodes: [node('criterion', 'acceptance'), node('req', 'requirement'), node('source', 'note'), node('task-a', 'work_package'), node('task-b', 'work_package')],
  edges: [{from: 'task-a', to: 'task-b', type: 'depends_on'}, {from: 'task-b', to: 'req', type: 'implements'}],
  positions: [{id: 'task-a', x: 64, y: -160, pinned: true}],
  elements: [shape('arrow-a', 'arrow', {from: 'note-a', to: 'rect-a'}), shape('arrow-b', 'arrow', {from: 'arrow-a', to: 'rect-a'}),
    shape('note-a', 'note', {text: 'Review keyboard navigation'}), shape('rect-a', 'rectangle')],
  history: [{id: 'previous', kind: 'add', actorId: actor.actorId, via: 'human', undoable: true}], capabilities: {edit: true, facilitate: true},
  undoPreview: {historyId: 'previous', inverseDigest: '1'.repeat(64), changes: [
    {map: 'elements', id: 'arrow-b', before: shape('arrow-b', 'arrow', {from: 'arrow-a', to: 'rect-a'}), after: null},
  ]}});
