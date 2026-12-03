import {mount} from '../../apps/studio-client/map.jsx';
import './spike.css';

const contributor = {actorId: 'member', role: 'contributor'};
let current = {
  version: 1, projectId: 'garden', workspaceId: 'workspace', revision: 1, graphRevision: 3,
  nodes: [{id: 'work', title: 'Lay stone path', type: 'work_package', status: 'blocked', revision: 1},
    {id: 'source', title: 'Inspect soil', type: 'work_package', status: 'ready', revision: 1}],
  edges: [{type: 'depends_on', from: 'work', to: 'source'}],
  positions: [{id: 'source', x: 24, y: 28, pinned: true}, {id: 'work', x: 300, y: 28, pinned: false}],
  elements: [], history: [], capabilities: {edit: true, facilitate: true},
};
const writes = [];
let onChange, navigation, stale, hold, denied = false;
const api = mount(document.getElementById('root'), {
  actor: contributor, model: () => ({project: {id: 'garden'}}),
  navigate: hash => {navigation = hash;},
  subscribe: fn => {onChange = fn; return () => {onChange = null;};},
  request: async (suffix, body) => {
    if (denied) throw Object.assign(new Error('denied'), {status: 403});
    if (suffix === 'canvas') {
      if (hold) {
        const previous = structuredClone(current);
        await new Promise(resolve => {stale = resolve;});
        return previous;
      }
      return structuredClone(current);
    }
    if (suffix !== 'canvas/command') throw new Error('Unexpected suffix');
    writes.push(body);
    if (body.expectedRevision !== current.revision) throw Object.assign(new Error('stale'), {status: 409});
    if (body.command.kind === 'arrange') {
      const planned = new Map(body.command.positions.map(p => [p.id, p]));
      current.positions = current.positions.map(p => ({...p, ...planned.get(p.id)}));
      current.revision++;
    }
    return structuredClone(current);
  },
});
window.fixture = {
  writes, navigation: () => navigation, subscribed: () => !!onChange,
  changeStatus: (status, beforeEmit) => {
    if (beforeEmit) hold = true;
    current.nodes.find(n => n.id === 'work').status = status;
    onChange();
  },
  release: () => {hold = false; stale();},
  makeReadOnly: () => {current.capabilities = {edit: false, facilitate: false}; onChange();},
  deny: () => {denied = true; onChange();}, destroy: api.destroy,
};
