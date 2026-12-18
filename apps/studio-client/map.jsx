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

const MAP_NODE_WIDTH = 212, MAP_NODE_HEIGHT = 84;
const observedHandles = [
  {id: 'in', type: 'target', position: Position.Left, x: -handleSize / 2},
  {id: 'out', type: 'source', position: Position.Right, x: MAP_NODE_WIDTH - handleSize / 2},
].map(handle => ({...handle, y: (MAP_NODE_HEIGHT - handleSize) / 2, width: handleSize, height: handleSize}));
const observedNodeTypes = {observedNode: function ObservedNode({data}) {
  return <>
    <div className={`rf-observed-card st-${data.statusTone || 'neutral'}${data.selected ? ' is-selected' : ''}${data.dimmed ? ' is-dimmed' : ''}`} title={data.title}>
      <div className="rf-observed-top"><span>{data.type.replaceAll('_', ' ')}</span><span className={`rf-conf conf-${data.confidence}`}>{data.confidence?.replaceAll('_', ' ')}</span></div>
      <strong>{data.title}</strong>
      {data.subtitle && <span className="rf-observed-sub">{data.subtitle}</span>}
      <div className="rf-observed-foot"><span className={`rf-status st-${data.statusTone || 'neutral'}`}>{String(data.status || 'observed').replaceAll('_', ' ')}</span><span>{data.evidenceType}</span></div>
    </div>
    {observedHandles.map(({id, type, position, x, y, width, height}) =>
      <Handle key={id} id={id} type={type} position={position} isConnectable={false} style={{left: x, top: y, width, height, boxSizing: 'border-box'}} />)}
  </>;
}};

function safeExternal(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;
}

function ObservedMap({bridge}) {
  const [data, setData] = useState(null);
  const [perspective, setPerspective] = useState('architecture');
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [positions, setPositions] = useState({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('Loading observed project projection…');
  const [busy, setBusy] = useState(false);
  const [flow, setFlow] = useState(null);
  const [highlightDependencies, setHighlightDependencies] = useState(true);
  const initialized = React.useRef(false);
  const saveTimer = React.useRef(null);
  const collapseByPerspectiveRef = React.useRef({});

  const applyResponse = (value, {initial = false} = {}) => {
    if (!value?.map) throw new Error('Observed map projection is unavailable.');
    setData(value);
    const saved = value.observedState || {};
    if (initial) {
      const savedPerspective = saved.perspective && value.perspectives?.some(p => p.key === saved.perspective) ? saved.perspective : null;
      const activePerspective = savedPerspective || value.perspective || 'architecture';
      setPerspective(activePerspective);
      const savedCollapses = saved.collapses && typeof saved.collapses === 'object' && !Array.isArray(saved.collapses) ? {...saved.collapses} : {};
      collapseByPerspectiveRef.current = savedCollapses;
      const defaultGroups = (perspectiveKey, nodes) => perspectiveKey === 'roadmap'
        ? (nodes || []).filter(n => n.collapsible && n.childCount > 0).map(n => n.id) : [];
      const savedCollapse = Array.isArray(savedCollapses[activePerspective]) ? savedCollapses[activePerspective]
        : (!saved.collapses && (Array.isArray(saved.collapse) || Array.isArray(saved.collapsed)) ? (saved.collapse || saved.collapsed) : null);
      const nextCollapse = savedCollapse ?? defaultGroups(activePerspective, value.map.nodes);
      collapseByPerspectiveRef.current = {...savedCollapses, [activePerspective]: nextCollapse};
      setCollapsed(new Set(nextCollapse));
      setPositions(saved.positions && typeof saved.positions === 'object' ? saved.positions : {});
      if (typeof saved.query === 'string') setQuery(saved.query.slice(0, 120));
      if (typeof saved.typeFilter === 'string') setTypeFilter(saved.typeFilter);
      if (typeof saved.statusFilter === 'string') setStatusFilter(saved.statusFilter);
      if (typeof saved.selectedId === 'string' && value.map.nodes?.some(n => n.id === saved.selectedId)) setSelectedId(saved.selectedId);
      setHighlightDependencies(saved.highlightDependencies !== false);
    } else {
      setPerspective(value.perspective || perspective);
    }
    setNotice('');
  };

  const load = async (key = null, {initial = false} = {}) => {
    setError('');
    setBusy(true);
    try {
      const suffix = key ? `operations/hydration/map?perspective=${encodeURIComponent(key)}` : 'operations/hydration/map';
      const value = await bridge.request(suffix);
      applyResponse(value, {initial});
      if (initial && value.observedState?.perspective && value.observedState.perspective !== value.perspective) {
        const next = await bridge.request(`operations/hydration/map?perspective=${encodeURIComponent(value.observedState.perspective)}`);
        applyResponse(next, {initial: true});
      }
      setBusy(false);
    } catch (err) {
      setBusy(false);
      setError(err?.message || 'Could not load observed project projection.');
      setNotice('');
    }
  };

  useEffect(() => {
    initialized.current = true;
    void load(null, {initial: true});
    return () => { if (saveTimer.current) clearTimeout(saveTimer.current); };
  }, []);

  const persist = (next = {}) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const {collapses: overrideCollapses, collapse: overrideCollapse, ...rest} = next || {};
      const nextPerspective = rest.perspective || perspective;
      const nextCollapse = Array.isArray(overrideCollapse) ? overrideCollapse : [...collapsed];
      const collapses = {...collapseByPerspectiveRef.current, [perspective]: [...collapsed], [nextPerspective]: [...nextCollapse], ...(overrideCollapses || {})};
      collapseByPerspectiveRef.current = collapses;
      const state = {
        perspective: nextPerspective, selectedId, query, typeFilter, statusFilter,
        collapse: [...nextCollapse], collapses, positions, highlightDependencies, ...rest,
      };
      void bridge.request('operations/hydration/state', {surface: 'map', state}).catch(() => {});
    }, 280);
  };

  const switchPerspective = async key => {
    if (!data || key === perspective || busy) return;
    setBusy(true); setError('');
    collapseByPerspectiveRef.current = {...collapseByPerspectiveRef.current, [perspective]: [...collapsed]};
    try {
      const value = await bridge.request(`operations/hydration/map?perspective=${encodeURIComponent(key)}`);
      setData(value);
      setPerspective(key);
      setSelectedId('');
      const savedForNext = collapseByPerspectiveRef.current[key];
      const defaultNext = key === 'roadmap' ? (value.map.nodes || []).filter(n => n.collapsible && n.childCount > 0).map(n => n.id) : [];
      const nextCollapse = Array.isArray(savedForNext) ? savedForNext : defaultNext;
      collapseByPerspectiveRef.current = {...collapseByPerspectiveRef.current, [key]: nextCollapse};
      setCollapsed(new Set(nextCollapse));
      setNotice('');
      persist({perspective: key, selectedId: '', collapse: nextCollapse});
      requestAnimationFrame(() => flow?.fitView({padding: 0.16, duration: 180}));
    } catch (err) { setError(err?.message || 'Could not load perspective.'); }
    finally { setBusy(false); }
  };

  const map = data?.map;
  const nodes = map?.nodes || [];
  const edges = map?.edges || [];
  const nodeById = useMemo(() => new Map(nodes.map(n => [n.id, n])), [nodes]);
  const typeOptions = useMemo(() => [...new Set(nodes.map(n => n.type))].sort(), [nodes]);
  const statusOptions = useMemo(() => [...new Set(nodes.map(n => n.status).filter(Boolean))].sort(), [nodes]);
  const collapsedSet = useMemo(() => new Set(collapsed), [collapsed]);
  const matching = useMemo(() => {
    const q = query.trim().toLowerCase();
    return new Set(nodes.filter(n => {
      if (!q && collapseAncestor(n, nodeById, collapsedSet)) return false;
      if (q && !`${n.title} ${n.subtitle || ''} ${n.type} ${n.group || ''}`.toLowerCase().includes(q)) return false;
      if (typeFilter !== 'all' && n.type !== typeFilter) return false;
      if (statusFilter !== 'all' && n.status !== statusFilter) return false;
      return true;
    }).map(n => n.id));
  }, [nodes, query, typeFilter, statusFilter, collapsedSet, nodeById]);
  const selected = nodeById.get(selectedId) || null;
  const neighborIds = useMemo(() => {
    if (!selectedId || !highlightDependencies) return new Set();
    const ids = new Set([selectedId]);
    for (const e of edges) { if (e.from === selectedId) ids.add(e.to); if (e.to === selectedId) ids.add(e.from); }
    return ids;
  }, [selectedId, edges, highlightDependencies]);
  const flowNodes = useMemo(() => nodes.filter(n => matching.has(n.id)).map(n => {
    const saved = positions?.[n.id];
    const position = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? {x: saved.x, y: saved.y} : {x: n.x, y: n.y};
    return {
      id: n.id, type: 'observedNode', position, width: MAP_NODE_WIDTH, height: MAP_NODE_HEIGHT,
      measured: {width: MAP_NODE_WIDTH, height: MAP_NODE_HEIGHT}, handles: observedHandles,
      data: {...n, selected: n.id === selectedId, dimmed: Boolean(selectedId && highlightDependencies && !neighborIds.has(n.id))},
      selected: n.id === selectedId,
    };
  }), [nodes, matching, positions, selectedId, highlightDependencies, neighborIds]);
  const flowEdges = useMemo(() => {
    const visible = matching;
    return edges.filter(e => visible.has(e.from) && visible.has(e.to)).map(e => {
      const incident = selectedId && (e.from === selectedId || e.to === selectedId);
      const dimmed = Boolean(selectedId && highlightDependencies && !incident);
      return {
        id: e.id, source: e.from, target: e.to, sourceHandle: 'out', targetHandle: 'in',
        label: `${e.label}${e.inferred ? ' (inferred)' : ''}`, type: 'smoothstep',
        animated: Boolean(incident),
        markerEnd: {type: MarkerType.ArrowClosed},
        className: `rf-observed-edge${incident ? ' is-incident' : ''}${dimmed ? ' is-dimmed' : ''}`,
        style: {
          stroke: incident ? '#2563eb' : (e.inferred ? '#b45309' : '#64748b'),
          strokeWidth: incident ? 2.6 : 1.6,
          strokeDasharray: e.inferred ? '7 4' : undefined,
          opacity: dimmed ? 0.16 : 1,
        },
        labelStyle: {fontSize: 10, fill: e.inferred ? '#92400e' : '#475569', opacity: dimmed ? 0.2 : 1},
      };
    });
  }, [edges, matching, selectedId, highlightDependencies]);

  const selectNode = id => {
    setSelectedId(id);
    persist({selectedId: id});
  };
  const focusSelected = () => {
    if (!selected || !flow) return;
    const saved = positions?.[selected.id];
    const x = saved?.x ?? selected.x, y = saved?.y ?? selected.y;
    flow.setCenter(x + MAP_NODE_WIDTH / 2, y + MAP_NODE_HEIGHT / 2, {zoom: Math.max(1, Number(flow.getZoom?.() || 1))});
  };
  const fit = () => flow?.fitView({padding: 0.16, duration: 180});
  const toggleCollapse = id => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      collapseByPerspectiveRef.current = {...collapseByPerspectiveRef.current, [perspective]: [...next]};
      persist({collapse: [...next]});
      setNotice(next.has(id) ? 'Group collapsed. Child observed nodes remain in the projection and can be expanded again.' : '');
      return next;
    });
  };
  const expandAll = () => { setCollapsed(new Set()); collapseByPerspectiveRef.current = {...collapseByPerspectiveRef.current, [perspective]: []}; persist({collapse: []}); };
  const collapseGroups = () => {
    const next = new Set(nodes.filter(n => n.collapsible && n.childCount > 0).map(n => n.id));
    setCollapsed(next); collapseByPerspectiveRef.current = {...collapseByPerspectiveRef.current, [perspective]: [...next]}; persist({collapse: [...next]});
  };
  const resetLayout = () => {
    const defaultNext = perspective === 'roadmap' ? nodes.filter(n => n.collapsible && n.childCount > 0).map(n => n.id) : [];
    setPositions({}); setCollapsed(new Set(defaultNext)); collapseByPerspectiveRef.current = {...collapseByPerspectiveRef.current, [perspective]: defaultNext};
    persist({positions: {}, collapse: defaultNext}); requestAnimationFrame(fit); setNotice('Restored deterministic generated layout for your map view.');
  };

  if (error && !data) return <div className="rf-observed-panel"><div className="state-banner warn"><span>{error}</span><button type="button" onClick={() => void load(null, {initial: true})}>Retry</button></div></div>;
  if (!data || !map) return <div className="rf-observed-panel"><p role="status">{notice || 'Loading observed project projection…'}</p></div>;

  const renderEvidence = item => {
    const items = item?.evidence || [];
    if (!items.length) return <p className="muted">No source evidence links recorded for this observed object.</p>;
    return <ul className="rf-observed-evidence">{items.map((ev, index) => {
      const url = safeExternal(ev.url);
      return <li key={`${ev.label}-${index}`}>
        {url ? <a href={url} target="_blank" rel="noopener noreferrer">{ev.label || url}</a> : <span>{ev.label || ev.path || ev.sourceId || 'Observed evidence'}</span>}
        {ev.path && <code>{ev.path}</code>}
        {ev.confidence && <small> · {ev.confidence}</small>}
        {ev.observedAt && <small> · {ev.observedAt}</small>}
      </li>;
    })}</ul>;
  };

  return <div className="rf-observed-panel" aria-label="Observed project map">
    <div className="rf-observed-meta">
      <div className="row wrap">
        {data.perspectives.map(p => <button type="button" key={p.key} className={`btn btn-sm${perspective === p.key ? ' btn-primary' : ''}`} aria-pressed={perspective === p.key} disabled={busy} onClick={() => void switchPerspective(p.key)}>{p.label}</button>)}
      </div>
      <span className="mono muted">observed · {data.perspective} · source rev {String(data.sourceRevision || '').slice(0, 12)} · digest {String(data.projectionDigest || '').slice(0, 12)}</span>
    </div>
    <p className="rf-observed-description">{map.description}</p>
    {notice && <p role="status" className="rf-observed-notice">{notice}</p>}
    {error && <p className="state-banner warn">{error}</p>}
    <div className="rf-map-row wrap">
      <label>Search <input type="search" value={query} onChange={e => { setQuery(e.target.value); persist({query: e.target.value}); }} placeholder="Component, work package, role…" /></label>
      <label>Type <select value={typeFilter} onChange={e => { setTypeFilter(e.target.value); persist({typeFilter: e.target.value}); }}>
        <option value="all">All types</option>{typeOptions.map(t => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}
      </select></label>
      <label>Status <select value={statusFilter} onChange={e => { setStatusFilter(e.target.value); persist({statusFilter: e.target.value}); }}>
        <option value="all">All statuses</option>{statusOptions.map(t => <option key={t} value={t}>{String(t).replaceAll('_', ' ')}</option>)}
      </select></label>
      <button type="button" onClick={fit}>Fit to screen</button>
      <button type="button" onClick={focusSelected} disabled={!selected}>Focus selected</button>
      <button type="button" onClick={resetLayout}>Reset generated layout</button>
      <button type="button" onClick={() => { const next = !highlightDependencies; setHighlightDependencies(next); persist({highlightDependencies: next}); }} aria-pressed={highlightDependencies}>Dependency highlighting: {highlightDependencies ? 'on' : 'off'}</button>
      <button type="button" onClick={expandAll}>Expand all</button>
      <button type="button" onClick={collapseGroups}>Collapse groups</button>
    </div>
    <div className="rf-map-grid rf-observed-grid">
      <section className="rf-map-panel rf-map-outline" aria-label="Observed node outline">
        <h3>Observed objects ({matching.size}/{nodes.length})</h3>
        {!matching.size && <p>No nodes match the current search/filter or expanded groups.</p>}
        {!!matching.size && <ul>{nodes.filter(n => matching.has(n.id)).map(n => <li key={n.id}>
          <button type="button" aria-current={n.id === selectedId ? 'true' : undefined} onClick={() => selectNode(n.id)}>
            <strong>{n.title}</strong>
            <small>{n.type.replaceAll('_', ' ')} · {String(n.status || 'observed').replaceAll('_', ' ')}{n.confidence ? ` · ${n.confidence}` : ''}</small>
          </button>
          {n.collapsible && <button type="button" className="btn btn-sm btn-quiet" onClick={() => toggleCollapse(n.id)}>{collapsedSet.has(n.id) ? `Expand (${n.childCount})` : `Collapse (${n.childCount})`}</button>}
        </li>)}</ul>}
      </section>
      <section className="rf-map-panel rf-map-visual" aria-label="Observed project map graph">
        <p className="rf-map-legend">Solid blue arrows connect the selected object to its dependencies; dashed amber arrows are inferred/configured relationships. Drag cards to save personal positioning. Observed nodes are read-only projections.</p>
        <div className="rf-map-flow rf-observed-flow">
          <ReactFlow
            key={`${data.projectionDigest}:${perspective}`}
            nodes={flowNodes} edges={flowEdges} nodeTypes={observedNodeTypes}
            minZoom={0.08} maxZoom={1.6}
            onInit={instance => { setFlow(instance); requestAnimationFrame(() => instance.fitView({padding: 0.16})); }}
            onNodeClick={(_, node) => selectNode(node.id)}
            onNodeDragStop={(_, node) => { setPositions(prev => { const next = {...prev, [node.id]: {x: Math.round(node.position.x), y: Math.round(node.position.y)}}; persist({positions: next}); return next; }); }}
            nodesDraggable nodesConnectable={false} elementsSelectable zoomOnScroll={false} preventScrolling={false}
          >
            <Background /><Controls showInteractive={false} />
          </ReactFlow>
        </div>
      </section>
    </div>
    {selected && <section className="rf-map-panel rf-observed-inspector" aria-label="Observed source evidence inspector">
      <div className="row-between">
        <h3>Source evidence · {selected.title}</h3>
        <div className="row">
          <span className="badge">{selected.type.replaceAll('_', ' ')}</span>
          <span className="badge">{String(selected.status || 'observed').replaceAll('_', ' ')}</span>
          <span className="badge">{selected.confidence?.replaceAll('_', ' ')}</span>
          <span className="badge">{selected.evidenceType}</span>
        </div>
      </div>
      {selected.subtitle && <p>{selected.subtitle}</p>}
      <p className="rf-observed-id">Observed ID <code>{selected.id}</code> · layer {selected.layer} · group {selected.group || '—'} · read-only evidence</p>
      {selected.metadata && Object.keys(selected.metadata).length > 0 && <details><summary>Structured observed metadata</summary><pre>{JSON.stringify(selected.metadata, null, 2)}</pre></details>}
      <h4>Observed provenance</h4>
      {renderEvidence(selected)}
      {selected.collapsible && <button type="button" onClick={() => toggleCollapse(selected.id)}>{collapsedSet.has(selected.id) ? `Expand ${selected.childCount} child node(s)` : `Collapse ${selected.childCount} child node(s)`}</button>}
      <h4>Relationships</h4>
      {edges.filter(e => e.from === selected.id || e.to === selected.id).length ? <ul>{edges.filter(e => e.from === selected.id || e.to === selected.id).map(e => {
        const other = nodeById.get(e.from === selected.id ? e.to : e.from);
        return <li key={e.id}><strong>{e.label}</strong> ({e.evidenceType}, {e.confidence}) → <button type="button" className="link-button" onClick={() => selectNode(other?.id)}>{other?.title || (e.from === selected.id ? e.to : e.from)}</button></li>;
      })}</ul> : <p>No relationships to this node in the selected perspective.</p>}
    </section>}
    {selectedId && selected && !matching.has(selectedId) && <p className="muted">Selected node is hidden by the current search/filter/collapsed group; clear filters or expand its group to see it in the graph.</p>}
  </div>;
}

function collapseAncestor(node, byId, collapsedSet) {
  if (!node.parentId) return false;
  return collapsedSet.has(node.parentId);
}

export function mount(host, bridge) {
  const root = createRoot(host);
  let disposed = false, generation = 0, reading = false, busy = false, projection = null, notice = 'Loading map…';
  const hydrationConfigured = bridge.model()?.hydration?.configured === true;
  let viewMode = hydrationConfigured ? 'observed' : 'managed';
  const paint = () => {
    if (disposed) return;
    root.render(<section className="rf-map" aria-label="Project map">
      <h1>Project map</h1>
      <p>Explore observed project evidence and managed artifacts, prerequisites and recorded relationships. Observed projections are read-only; your focus, filters and zoom are personal.</p>
      {hydrationConfigured && <div className="rf-map-row rf-observed-toggle" role="group" aria-label="Map mode">
        <button type="button" className={`btn btn-sm${viewMode === 'observed' ? ' btn-primary' : ''}`} aria-pressed={viewMode === 'observed'} onClick={() => { viewMode = 'observed'; paint(); }}>Observed project</button>
        <button type="button" className={`btn btn-sm${viewMode === 'managed' ? ' btn-primary' : ''}`} aria-pressed={viewMode === 'managed'} onClick={() => { viewMode = 'managed'; paint(); }}>Managed map</button>
        <span className="muted">Observed perspectives come from reconciled Operations evidence; managed map comes from the working Studio graph.</span>
      </div>}
      {hydrationConfigured && viewMode === 'observed' ? <ObservedMap bridge={bridge} /> : <>
        <p role="status">{notice}</p>
        {!projection && !reading && <button type="button" onClick={update}>Retry loading the map</button>}
        {projection && <MapView projection={projection} busy={busy} bridge={bridge} send={send} />}
      </>}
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
