import React, {useEffect, useId, useMemo, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Background, Controls, Handle, MarkerType, Position, ReactFlow} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './map.css';
import {branchIds, geometry, orderedEdges, orderedNodes, planArrangement, NODE_WIDTH, NODE_HEIGHT,
  MAX_ARRANGE_NODES, MAX_COORD} from './map-layout.mjs';

const relationships = {
  depends_on: ['work_package', 'work_package'],
  implements: ['work_package', 'requirement'],
  verifies: ['acceptance', 'requirement'],
  derived_from: ['requirement', 'note'],
};
const typeLabel = value => ({work_package: 'Work package', requirement: 'Requirement', acceptance: 'Acceptance check', note: 'Note'}[value] ?? words(value));
const words = value => String(value ?? '').replaceAll('_', ' ');
// React Flow 12.12.1's public Node.handles positions are relative to the
// node's absolute top-left, not to the viewport. Match the DOM Handle bounds
// (the default 6px handle is centered over the corresponding card edge).
const handleSize = 6;
const artifactHandles = [
  {id: 'in', type: 'target', position: Position.Left, x: -handleSize / 2},
  {id: 'out', type: 'source', position: Position.Right, x: NODE_WIDTH - handleSize / 2},
].map(handle => ({...handle, y: (NODE_HEIGHT - handleSize) / 2, width: handleSize, height: handleSize}));
const initialId = (nodes, model) => nodes.find(n => n.id === model?.selectedId)?.id ??
  nodes.find(n => n.status === 'blocked')?.id ?? nodes.find(n => n.type === 'project')?.id ?? nodes[0]?.id;
function destination(node) {
  if (['project', 'specification', 'approval'].includes(node.type)) return ['#specification', 'Open Specification'];
  if (['plan', 'card'].includes(node.type)) return ['#plan', 'Open Plan & board'];
  if (node.type === 'decision') return ['#mission/inbox', 'Open Decision inbox'];
  return [`#studio/${encodeURIComponent(node.id)}`, 'Open artifact in Studio'];
}
const nodeTypes = {artifact: function Artifact({data}) {
  return <>
    <div className="rf-map-card" title={data.title}>
      <span>{typeLabel(data.type)}{data.pinned ? ' · Pinned' : ''}</span>
      <strong>{data.title}</strong>
      <span>{words(data.status)}</span>
    </div>
    {artifactHandles.map(({id, type, position, width, height}) =>
      <Handle key={id} id={id} type={type} position={position} isConnectable={false} style={{width, height, boxSizing: 'border-box'}} />)}
  </>;
}};

function boundsFor(items) {
  const x = Math.min(...items.map(p => p.x)), y = Math.min(...items.map(p => p.y));
  return {x, y, width: Math.max(...items.map(p => p.x)) - x + NODE_WIDTH,
    height: Math.max(...items.map(p => p.y)) - y + NODE_HEIGHT};
}

function MoveForm({point, busy, send, revision}) {
  return <form className="rf-map-row" onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    send({kind: 'position', id: point.id, x: Number(fields.get('x')), y: Number(fields.get('y')), pinned: fields.has('pinned')}, revision);
  }}>
    <label>X <input type="number" name="x" defaultValue={point.x} min={-MAX_COORD} max={MAX_COORD} step="1" required disabled={busy} /></label>
    <label>Y <input type="number" name="y" defaultValue={point.y} min={-MAX_COORD} max={MAX_COORD} step="1" required disabled={busy} /></label>
    <label><input type="checkbox" name="pinned" defaultChecked={point.pinned} disabled={busy} /> Pin in place</label>
    <button type="submit" disabled={busy}>Save position</button>
  </form>;
}

function RelationshipForm({nodes, graphRevision, revision, send, busy}) {
  const field = useId();
  const [type, setType] = useState('depends_on');
  const [from, setFrom] = useState(''), [to, setTo] = useState('');
  const [source, target] = relationships[type];
  const sources = nodes.filter(n => n.type === source);
  const targets = nodes.filter(n => n.type === target && n.id !== from);
  const valid = sources.some(n => n.id === from) && targets.some(n => n.id === to);
  return <details className="rf-map-details">
    <summary>Propose a relationship</summary>
    <p>A proposal needs separate review in Studio. For “depends on”, select the dependent as source and the prerequisite as target.</p>
    <form className="rf-map-row" onSubmit={event => {
      event.preventDefault();
      if (valid) send({kind: 'proposeEdge', type, from, to, graphRevision}, revision);
    }}>
      <label><span id={`${field}-type`}>Relationship</span><select aria-labelledby={`${field}-type`} value={type} disabled={busy} onChange={event => {setType(event.target.value); setFrom(''); setTo('');}}>
        {Object.keys(relationships).map(value => <option key={value} value={value}>{words(value)}</option>)}
      </select></label>
      <label><span id={`${field}-source`}>Source</span><select aria-labelledby={`${field}-source`} value={from} disabled={busy} onChange={event => {setFrom(event.target.value); setTo('');}}>
        <option value="">Select source</option>{sources.map(n => <option key={n.id} value={n.id}>{n.title}</option>)}
      </select></label>
      <label><span id={`${field}-target`}>Target</span><select aria-labelledby={`${field}-target`} value={to} disabled={busy} onChange={event => setTo(event.target.value)}>
        <option value="">Select target</option>{targets.map(n => <option key={n.id} value={n.id}>{n.title}</option>)}
      </select></label>
      <button type="submit" disabled={busy || !valid}>Stage relationship proposal</button>
    </form>
  </details>;
}

function MapView({projection, busy, bridge, send}) {
  const {edit, facilitate} = projection.capabilities;
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState(() => initialId(orderedNodes(projection), bridge.model()));
  const [lens, setLens] = useState('branch');
  const [flow, setFlow] = useState(null);
  const [focus, setFocus] = useState(0);
  const [preview, setPreview] = useState(null);
  const nodes = useMemo(() => orderedNodes(projection), [projection]);
  const edges = useMemo(() => orderedEdges(projection), [projection]);
  const points = useMemo(() => new Map(geometry(projection).map(p => [p.id, p])), [projection]);
  const byId = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);
  const selected = byId.get(selection) ?? byId.get(initialId(nodes, bridge.model()));
  const selectedId = selected?.id;
  const visible = useMemo(() => lens === 'all' ? new Set(byId.keys()) : branchIds(projection, selectedId, lens === 'blocked'), [projection, byId, selectedId, lens]);
  const flowNodes = nodes.filter(n => visible.has(n.id)).map(n => {
    const {x, y, width, height, pinned} = points.get(n.id);
    // The fixed dimensions and named handles initialize every edge on node
    // adoption, including after lens changes or refreshed node objects.
    return {id: n.id, type: 'artifact', position: {x, y}, width, height, measured: {width, height},
      handles: artifactHandles, data: {...n, pinned}, selected: n.id === selectedId};
  });
  const flowEdges = edges.filter(e => visible.has(e.from) && visible.has(e.to) && (lens !== 'blocked' || ['depends_on', 'materializes', 'blocks'].includes(e.type))).map(e => ({
    id: `${e.type}:${e.from}:${e.to}`, source: e.type === 'depends_on' ? e.to : e.from,
    target: e.type === 'depends_on' ? e.from : e.to, sourceHandle: 'out', targetHandle: 'in', label: words(e.type), type: 'smoothstep',
    markerEnd: e.type === 'decorative' ? undefined : {type: MarkerType.ArrowClosed},
  }));
  // A projection refresh updates data, not the local viewport. Capture the
  // current bounds only when the flow initializes or the user requests focus.
  useEffect(() => {
    if (!flow) return;
    const items = [...visible].map(id => points.get(id)).filter(Boolean);
    if (!items.length) return;
    const bounds = boundsFor(items);
    const point = points.get(selectedId);
    if (lens !== 'all' && point && (bounds.width > 2400 || bounds.height > 1200)) {
      void flow.setCenter(point.x + NODE_WIDTH / 2, point.y + NODE_HEIGHT / 2, {zoom: 1});
    } else void flow.fitBounds(bounds, {padding: 0.18});
  }, [flow, focus]);
  const refocus = () => setFocus(n => n + 1);
  const select = id => {setSelection(id); setLens('branch'); refocus();};
  const changeLens = next => {setLens(next); refocus();};
  const matching = nodes.filter(n => n.title.toLowerCase().includes(query.trim().toLowerCase()));
  const incident = edges.filter(e => e.from === selectedId || e.to === selectedId);
  const hasBlockers = branchIds(projection, selectedId, true).size > 1;
  const latestUndo = [...projection.history].reverse().find(item => item.undoable && ['position', 'arrange'].includes(item.kind) &&
    (facilitate || item.actorId === bridge.actor?.actorId));
  const previewCurrent = preview?.revision === projection.revision && preview?.graphRevision === projection.graphRevision;
  const point = points.get(selectedId);
  const [href, linkText] = selected ? destination(selected) : [];

  return <>
    <div className="rf-map-row">
      <button type="button" aria-pressed={lens === 'all'} onClick={() => changeLens('all')}>Show all artifacts</button>
      <button type="button" aria-pressed={lens === 'branch'} onClick={() => changeLens('branch')}>Focus branch</button>
      {hasBlockers &&
        <button type="button" aria-pressed={lens === 'blocked'} onClick={() => changeLens('blocked')}>Show why this is blocked</button>}
      {edit && <button type="button" disabled={busy || !nodes.length || nodes.length > MAX_ARRANGE_NODES} onClick={() => {
        try {setPreview({revision: projection.revision, graphRevision: projection.graphRevision, positions: planArrangement(projection)});}
        catch {setPreview({error: true});}
      }}>Arrange automatically</button>}
      {edit && latestUndo && <button type="button" disabled={busy} onClick={() => send({kind: 'undo', historyId: latestUndo.id}, projection.revision)}>Undo latest map change</button>}
    </div>
    {edit && nodes.length > MAX_ARRANGE_NODES && <p>Automatic arrangement is available for maps with up to {MAX_ARRANGE_NODES} artifacts.</p>}
    {edit && preview && <section className="rf-map-panel" aria-label="Arrangement preview">
      <h3>Arrangement preview</h3>
      {preview.error ? <p>Could not generate a bounded arrangement for this map.</p> : !previewCurrent ? <p>The map changed. Generate a new preview before applying.</p> : <>
        <p>{preview.positions.length ? `${preview.positions.length} artifacts will move. Pinned artifacts stay in place.` : 'No artifacts need to move.'}</p>
        {!!preview.positions.length && <details><summary>Review planned coordinates</summary><ul>{preview.positions.map(p => <li key={p.id}>{byId.get(p.id)?.title}: ({p.x}, {p.y})</li>)}</ul></details>}
        <button type="button" disabled={busy || !preview.positions.length} onClick={async () => {
          if (await send({kind: 'arrange', positions: preview.positions}, preview.revision)) setPreview(null);
        }}>Apply arrangement</button>
      </>}
      <button type="button" onClick={() => setPreview(null)}>Dismiss preview</button>
    </section>}
    <div className="rf-map-grid">
      <section className="rf-map-panel rf-map-outline" aria-label="Artifact outline">
        <h3>Artifact outline</h3>
        <label>Search by title <input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
        {matching.length ? <ul>{matching.map(n => <li key={n.id}>
          <button type="button" aria-current={n.id === selectedId ? 'true' : undefined} onClick={() => select(n.id)}>
            <strong>{n.title}</strong><small>{typeLabel(n.type)}{n.status ? ` · ${words(n.status)}` : ''}</small>
          </button>
        </li>)}</ul> : <p>{nodes.length ? 'No matching artifacts.' : 'No artifacts yet.'}</p>}
      </section>
      <section className="rf-map-panel rf-map-visual" aria-label="Visual project map">
        <p className="rf-map-legend">Dependency arrows point from prerequisite to dependent. The inspector lists recorded source and target.</p>
        {nodes.length > 0 && <div className="rf-map-flow">
          <ReactFlow nodes={flowNodes} edges={flowEdges} nodeTypes={nodeTypes} minZoom={0.08} maxZoom={1.5}
            onInit={setFlow} onNodeClick={(_, node) => select(node.id)}
            nodesDraggable={false} nodesConnectable={false} nodesFocusable={false} edgesFocusable={false}
            elementsSelectable={false} zoomOnScroll={false} preventScrolling={false}>
            <Background /><Controls showInteractive={false} />
          </ReactFlow>
        </div>}
      </section>
    </div>
    {selected && <section className="rf-map-panel rf-map-inspector" aria-label="Artifact inspector">
      <h3>Artifact inspector</h3>
      <p role="status"><strong>{selected.title}</strong> · {typeLabel(selected.type)}{selected.status ? ` · ${words(selected.status)}` : ''}</p>
      <a href={href} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault(); bridge.navigate(event.currentTarget.hash);
      }}>{linkText}</a>
      <h4>Recorded relationships</h4>
      {incident.length ? <ul>{incident.map(e => {
        const other = e.from === selectedId ? e.to : e.from;
        return <li key={`${e.type}:${e.from}:${e.to}`}>
          <span>{byId.get(e.from).title} <strong>{words(e.type)}</strong> {byId.get(e.to).title}</span>{' '}
          {other !== selectedId && <button type="button" onClick={() => select(other)}>Focus {byId.get(other).title}</button>}
        </li>;
      })}</ul> : <p>No recorded relationships for this artifact.</p>}
      <details className="rf-map-details">
        <summary>Artifact details and position</summary>
        <p>ID: <code>{selectedId}</code> · Revision {selected.revision} · Position: ({point.x}, {point.y}){point.pinned ? ' · Pinned' : ''}</p>
        {edit && <MoveForm key={`${selectedId}:${point.x}:${point.y}:${point.pinned}`} point={point} busy={busy} send={send} revision={projection.revision} />}
      </details>
    </section>}
    {facilitate && <RelationshipForm nodes={nodes} revision={projection.revision} graphRevision={projection.graphRevision} send={send} busy={busy} />}
  </>;
}

export function mount(host, bridge) {
  const root = createRoot(host);
  let disposed = false, generation = 0, reading = false, busy = false, projection = null, notice = 'Loading map…';
  const paint = () => {
    if (disposed) return;
    root.render(<section className="rf-map" aria-label="Project map">
      <h1>Project map</h1>
      <p>Explore project artifacts, prerequisites, and recorded relationships. Your focus and zoom are personal.</p>
      <p role="status">{notice}</p>
      {!projection && !reading && <button type="button" onClick={update}>Retry loading the map</button>}
      {projection && <MapView projection={projection} busy={busy} bridge={bridge} send={send} />}
    </section>);
  };
  const lostAccess = error => [401, 403, 404].includes(error?.status);
  async function read() {
    if (disposed || reading || busy) return;
    reading = true;
    const requested = generation;
    try {
      const value = await bridge.request('canvas');
      if (disposed || requested !== generation) return;
      const modelId = bridge.model()?.project?.id;
      if (value?.version !== 1 || (modelId && value.projectId !== modelId)) {
        projection = null;
        notice = 'The map is unavailable for this project.';
      } else {
        projection = value;
        if (!notice || notice === 'Loading map…' || notice === 'Could not refresh the map. Try again when connected.') notice = '';
      }
    } catch (error) {
      if (disposed || requested !== generation) return;
      if (lostAccess(error)) {
        projection = null;
        notice = 'You no longer have access to this map.';
      } else {
        notice = 'Could not refresh the map. Try again when connected.';
      }
    } finally {
      reading = false;
      if (requested !== generation) void read();
      paint();
    }
  }
  function update() {
    if (disposed) return;
    generation++;
    void read();
  }
  async function send(command, expectedRevision) {
    if (disposed || busy || !projection || expectedRevision !== projection.revision) return false;
    if (!(command.kind === 'proposeEdge' ? projection.capabilities.facilitate : projection.capabilities.edit)) return false;
    busy = true;
    generation++; // Any read already in flight predates this write.
    notice = 'Saving…';
    paint();
    try {
      await bridge.request('canvas/command', {expectedRevision, via: 'human', command});
      notice = command.kind === 'proposeEdge' ? 'Relationship proposal staged for review in Studio.' : 'Map presentation saved.';
      return !disposed;
    } catch (error) {
      if (lostAccess(error)) projection = null;
      notice = error?.status === 409 ? 'The map changed before saving. Review the current map and try again.'
        : lostAccess(error) ? 'This map action is no longer available to you.' : 'Could not save the map action.';
      return false;
    } finally {
      busy = false;
      update();
      paint();
    }
  }
  const unsubscribe = bridge.subscribe(update);
  update();
  paint();
  return {update, destroy() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    root.unmount();
  }};
}
