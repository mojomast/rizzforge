import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {LIMIT, TYPES, nextPlacement, sketchSession, viewBox} from './sketch-adapter.mjs';
import './sketch.css';

const title = item => item.text.trim() || `Untitled ${TYPES[item.type].toLowerCase()}`;
const sketchKinds = new Set(['add', 'update', 'remove']);

function Preview({items, selection, select}) {
  const byId = new Map(items.map(item => [item.id, item]));
  return <svg className="cs-preview" aria-hidden="true" viewBox={viewBox(items)}>
    {items.map(item => {
      const {id, x, y, width: w, height: h, type} = item;
      const cx = x + w / 2, cy = y + h / 2;
      const lines = title(item).split(/\s*\n\s*/).slice(0, 3);
      let shape;
      if (type === 'arrow') {
        const a = byId.get(item.from), b = byId.get(item.to);
        if (!a || !b) return null;
        const x1 = a.x + a.width / 2, y1 = a.y + a.height / 2;
        const x2 = b.x + b.width / 2, y2 = b.y + b.height / 2;
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const tip = (r, t) => `${x2 - r * Math.cos(angle + t)} ${y2 - r * Math.sin(angle + t)}`;
        shape = <path d={`M ${x1} ${y1} L ${x2} ${y2} M ${tip(14, .5)} L ${x2} ${y2} L ${tip(14, -.5)}`}/>;
      } else if (type === 'ellipse') {
        shape = <ellipse cx={cx} cy={cy} rx={w / 2} ry={h / 2}/>;
      } else {
        shape = <rect x={x} y={y} width={w} height={h} rx={Math.min(8, h / 2, w / 2)}/>;
      }
      const maxChars = Math.max(1, Math.min(26, Math.floor(w / (type === 'ellipse' ? 12 : 9))));
      return <g key={id} className={id === selection ? 'cs-item cs-picked' : 'cs-item'} onClick={() => select(id)}>
        <title>{title(item)}</title>{shape}
        {type !== 'arrow' && h >= 18 && <text x={cx} y={cy} dominantBaseline="middle" textAnchor="middle">
          {lines.map((line, i) => {
            if (i > 0 && h < 60) return null;
            const glyphs = Array.from(line);
            return <tspan key={i} x={cx} dy={i === 0 ? 0 : 17}>{glyphs.length > maxChars ? glyphs.slice(0, maxChars).join('') + '…' : line}</tspan>;
          })}
        </text>}
      </g>;
    })}
  </svg>;
}

function ExcalidrawPreview({items, selection, select}) {
  const host = useRef(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const paint = JSON.stringify({items, selection});
  useEffect(() => {
    if (failed) return;
    let active = true;
    const target = host.current;
    async function render() {
      const {convertToExcalidrawElements, exportToCanvas} = await import('@excalidraw/excalidraw');
      if (!active) return;
      const {items: scene, selection: selected} = JSON.parse(paint);
      const byId = new Map(scene.map(item => [item.id, item]));
      const theme = getComputedStyle(target);
      const color = (token, fallback) => theme.getPropertyValue(token).trim() || fallback;
      const ink = color('--ink', '#14171a');
      const canvas = await exportToCanvas({
        elements: convertToExcalidrawElements(scene.flatMap(item => {
          const {id, type, x, y, width, height, text} = item;
          const strokeColor = id === selected ? color('--accent', '#1d4ed8') : ink;
          if (type === 'arrow') {
            const a = byId.get(item.from), b = byId.get(item.to);
            if (!a || !b) return [];
            const ax = a.x + a.width / 2, ay = a.y + a.height / 2;
            return [{id, type, x: ax, y: ay, strokeColor,
              points: [[0, 0], [b.x + b.width / 2 - ax, b.y + b.height / 2 - ay]]}];
          }
          // Keep preview labels bounded. The text inspector always displays
          // the complete authorized label even when the picture is clipped.
          const max = Math.max(1, Math.min(24, Math.floor(width / (type === 'ellipse' ? 14 : 10))));
          const glyphs = Array.from(title(item).replace(/\s+/g, ' '));
          const label = glyphs.length > max ? glyphs.slice(0, max).join('') + '…' : glyphs.join('');
          return [{id, type: type === 'note' ? 'rectangle' : type, x, y, width, height,
            label: height >= 26 ? {text: label, fontSize: 16} : undefined,
            strokeColor, fillStyle: 'solid',
            backgroundColor: id === selected ? color('--accent-soft', '#eff6ff') : color('--surface', '#ffffff')}];
        }), {regenerateIds: false}),
        appState: {viewBackgroundColor: color('--surface-canvas', '#efece4')},
        maxWidthOrHeight: 1200,
        files: null,
      });
      if (active) { target.replaceChildren(canvas); setReady(true); }
    }
    void render().catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [paint, failed]);
  if (failed) return <>
    <p role="status">Excalidraw preview could not load. Showing the basic preview.</p>
    <Preview items={items} selection={selection} select={select}/>
  </>;
  return <>
    {!ready && <p className="cs-render-status" role="status">Loading Excalidraw preview…</p>}
    <div ref={host} className="cs-preview cs-excalidraw" aria-hidden="true"/>
  </>;
}

function Add({items, busy, submit}) {
  const [type, setType] = useState('note'), [text, setText] = useState('');
  return <form className="cs-stack" onSubmit={async event => {
    event.preventDefault();
    if (await submit('add', {type, text, ...nextPlacement(items, type)})) setText('');
  }}>
    <h3>Add item</h3>
    <label>Type<select disabled={busy} value={type} onChange={event => setType(event.target.value)}>
      {['note', 'rectangle', 'ellipse'].map(value => <option value={value} key={value}>{TYPES[value]}</option>)}
    </select></label>
    <label>New item label<textarea maxLength={2000} disabled={busy} required={type === 'note'} rows={2} value={text} onChange={event => setText(event.target.value)}/></label>
    <div><button type="submit" disabled={busy}>Add {type === 'note' ? 'text note' : TYPES[type].toLowerCase()}</button></div>
  </form>;
}

function ItemEditor({item, busy, facilitate, submit}) {
  const [text, setText] = useState(item.text), [x, setX] = useState(String(item.x)), [y, setY] = useState(String(item.y));
  const [confirm, setConfirm] = useState(null);
  return <div className="cs-stack">
    <form className="cs-stack" onSubmit={event => { event.preventDefault(); void submit('label', {id: item.id, text}); }}>
      <label>Selected item label<textarea maxLength={2000} disabled={busy} rows={2} value={text} onChange={event => setText(event.target.value)}/></label>
      <div><button disabled={busy || text === item.text}>Save label</button></div>
    </form>
    {item.type !== 'arrow' && <form className="cs-stack" onSubmit={event => {
      event.preventDefault(); void submit('move', {id: item.id, x: Number(x), y: Number(y)});
    }}>
      <div className="cs-coords">
        <label>X<input type="number" disabled={busy} required step="1" min={-LIMIT} max={LIMIT} value={x} onChange={e => setX(e.target.value)}/></label>
        <label>Y<input type="number" disabled={busy} required step="1" min={-LIMIT} max={LIMIT} value={y} onChange={e => setY(e.target.value)}/></label>
      </div>
      <div><button disabled={busy || (Number(x) === item.x && Number(y) === item.y)}>Move item</button></div>
    </form>}
    {!confirm ? <div className="cs-actions">
      <button type="button" disabled={busy} onClick={() => setConfirm('remove')}>Remove item</button>
      {facilitate && <button type="button" disabled={busy || !item.text.trim()} onClick={() => setConfirm('promote')}>Propose as a requirement</button>}
    </div> : <div className="cs-stack cs-confirm">
      {confirm === 'promote' ? <>
        <p>Stage a requirement proposal using this saved Sketch label. It will need separate review and approval.</p>
        <blockquote>{item.text}</blockquote>
      </> : <p>Remove “{title(item)}” from the shared Sketch?</p>}
      <div className="cs-actions">
        <button type="button" disabled={busy} onClick={async () => {
          if (await submit(confirm, {id: item.id})) setConfirm(null);
        }}>{confirm === 'promote' ? 'Stage proposal' : 'Confirm removal'}</button>
        <button type="button" onClick={() => setConfirm(null)}>Cancel</button>
      </div>
    </div>}
  </div>;
}

function Sketch({state, session, selectedRef}) {
  const {current, busy, status} = state;
  const [selection, select] = useState(selectedRef ?? '');
  const items = current?.elements ?? [];
  const item = items.find(entry => entry.id === selection);
  const undo = current?.history.findLast(entry => entry.undoable);
  return <section className="cs-sketch">
    <header className="cs-header">
      <div><h2>Sketch</h2><p>Arrange shared notes and shapes. Sketch edits do not change the approved spec.</p></div>
      <button type="button" disabled={busy} onClick={() => void session.refresh()}>Refresh</button>
    </header>
    <p role="status" className="cs-status">{status}</p>
    {current && <>
      {!current.edit && <p>You can view this Sketch but cannot edit it.</p>}
      <div className="cs-layout">
        <div className="cs-board">
          {items.length ? <ExcalidrawPreview items={items} selection={selection} select={select}/> : <p>No Sketch items yet.</p>}
        </div>
        <aside className="cs-panel cs-stack" aria-label="Sketch controls and text alternative">
          {current.edit && <Add items={items} busy={busy} submit={session.submit}/>}
          <div className="cs-stack">
            <h3>Sketch items ({items.length})</h3>
            <label>Inspect item<select value={item?.id ?? ''} onChange={event => select(event.target.value)}>
              <option value="">Choose an item</option>
              {items.map(entry => <option key={entry.id} value={entry.id}>{TYPES[entry.type]}: {title(entry).slice(0, 90)}</option>)}
            </select></label>
            {item && <>
              <p className="cs-label">{title(item)}</p>
              <p>{TYPES[item.type]} · X {item.x}, Y {item.y} · {item.width} × {item.height}
                {item.type === 'arrow' && ` · From ${items.find(e => e.id === item.from)?.text || 'unavailable'} to ${items.find(e => e.id === item.to)?.text || 'unavailable'}`}
              </p>
              {current.edit && <ItemEditor key={`${item.id}:${item.revision}`} item={item} busy={busy} facilitate={current.facilitate} submit={session.submit}/>}
            </>}
          </div>
          {current.edit && undo && sketchKinds.has(undo.kind) && <div><button type="button" disabled={busy} onClick={() => void session.submit('undo', {historyId: undo.id})}>Undo last Sketch edit</button></div>}
        </aside>
      </div>
    </>}
  </section>;
}

const safeObservedUrl = value => typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;
const clampText = (value, max) => {
  const glyphs = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  return glyphs.length > max ? `${glyphs.slice(0, max - 1).join('')}…` : glyphs.join('');
};
function observedStatusClass(status) {
  const value = String(status || '').toLowerCase();
  if (['blocked', 'failed', 'critical', 'deferred', 'not_observed'].includes(value)) return 'danger';
  if (['in_progress', 'active', 'pending', 'claimed', 'review', 'ready'].includes(value)) return 'info';
  if (['passed', 'accepted', 'completed', 'resolved', 'ok'].includes(value)) return 'ok';
  return 'neutral';
}
function observedViewBox(items, bounds) {
  let left = 0, top = 0, right = 600, bottom = 360;
  for (const item of items) { left = Math.min(left, item.x - 30); top = Math.min(top, item.y - 30); right = Math.max(right, item.x + item.width + 30); bottom = Math.max(bottom, item.y + item.height + 30); }
  if (bounds?.width) right = Math.max(right, bounds.width); if (bounds?.height) bottom = Math.max(bottom, bounds.height);
  return `${left} ${top} ${Math.max(400, right - left)} ${Math.max(260, bottom - top)}`;
}
function effectiveElement(el, canvasKey, localState) {
  const saved = localState.positions?.[canvasKey]?.[el.id];
  return {...el, x: Number.isFinite(saved?.x) ? saved.x : el.x, y: Number.isFinite(saved?.y) ? saved.y : el.y};
}

function ObservedCanvasSvg({canvas, localState, selection, select, canvasKey}) {
  const generated = (canvas.elements || []).map(el => effectiveElement(el, canvasKey, localState));
  const annotations = (localState.annotations?.[canvasKey] || []).map(a => ({
    id: a.id, kind: 'annotation', title: a.text || 'Annotation', body: 'Human-authored annotation',
    x: a.x, y: a.y, width: a.width || 244, height: a.height || 76, status: 'human-authored',
    confidence: 'confirmed', evidenceType: 'human', generated: false, userAuthored: true, readOnly: false,
  }));
  const items = [...generated, ...annotations];
  const byId = new Map(items.map(i => [i.id, i]));
  const connectors = (canvas.connectors || []).filter(c => byId.has(c.from) && byId.has(c.to));
  const viewBox = observedViewBox(items, canvas.bounds);
  const groups = canvas.groups || [];
  return <svg className="cs-observed-svg" role="img" aria-label={`${canvas.title || 'Observed canvas'} diagram with ${items.length} elements`} viewBox={viewBox}>
    <defs>
      <marker id="cs-obs-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" /></marker>
    </defs>
    {connectors.map(c => {
      const from = byId.get(c.from), to = byId.get(c.to);
      const x1 = from.x + (from.width || 300) / 2, y1 = from.y + (from.height || 82) / 2;
      const x2 = to.x + (to.width || 300) / 2, y2 = to.y + (to.height || 82) / 2;
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2 - 6;
      return <g key={c.id} className={`cs-observed-connector${c.inferred ? ' is-inferred' : ''}`}>
        <line x1={x1} y1={y1} x2={x2} y2={y2} markerEnd="url(#cs-obs-arrow)" />
        <text x={mx} y={my} textAnchor="middle">{clampText(`${c.label}${c.inferred ? ' · inferred' : ''}`, 34)}</text>
      </g>;
    })}
    {groups.map(group => <g key={group.key} className="cs-observed-group">
      <rect x={group.x} y={group.y} width={group.width} height={group.height} rx="12" />
      <text x={group.x + 16} y={group.y + 26} className="cs-observed-group-title">{clampText(group.title, 44)}</text>
    </g>)}
    {groups.map(group => <g key={`${group.key}-elements`}>
      {(canvas.elements || []).filter(el => el.group === group.key).map(el => {
        const item = effectiveElement(el, canvasKey, localState);
        const selected = el.id === selection;
        return <g key={el.id} className={`cs-observed-node tone-${observedStatusClass(el.status)}${selected ? ' is-selected' : ''}`} onClick={() => select(el.id)} role="button" tabIndex="0" onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') select(el.id); }}>
          <rect x={item.x} y={item.y} width={item.width || 300} height={item.height || 82} rx="9" />
          <rect className="cs-observed-accent" x={item.x} y={item.y} width="6" height={item.height || 82} rx="3" />
          <text className="cs-observed-node-title" x={item.x + 16} y={item.y + 22}>{clampText(el.title || el.id, 38)}</text>
          <text className="cs-observed-node-body" x={item.x + 16} y={item.y + 42}>{clampText(el.body || '', 46)}</text>
          <text className="cs-observed-node-body" x={item.x + 16} y={item.y + 58}>{clampText(String(el.body || '').slice(47), 48)}</text>
          <text className="cs-observed-node-meta" x={item.x + 16} y={item.y + (item.height || 82) - 9}>{clampText(`${String(el.status || 'observed').replaceAll('_', ' ')} · ${String(el.confidence || '').replaceAll('_', ' ')} · ${el.evidenceType || 'observed'}`, 52)}</text>
        </g>;
      })}
    </g>)}
    {annotations.map(a => <g key={a.id} className={`cs-observed-annotation${a.id === selection ? ' is-selected' : ''}`} onClick={() => select(a.id)} role="button" tabIndex="0" onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') select(a.id); }}>
      <rect x={a.x} y={a.y} width={a.width} height={a.height} rx="8" />
      <text className="cs-observed-node-title" x={a.x + 12} y={a.y + 22}>Human note</text>
      <text className="cs-observed-node-body" x={a.x + 12} y={a.y + 42}>{clampText(a.title, 44)}</text>
      <text className="cs-observed-node-body" x={a.x + 12} y={a.y + 58}>{clampText(String(a.title || '').slice(45), 46)}</text>
    </g>)}
  </svg>;
}

function ObservedSketch({data, loading, error, bridge, onRefresh}) {
  const [localState, setLocalState] = useState({});
  const [mode, setMode] = useState('live');
  const [activeKey, setActiveKey] = useState('');
  const [selection, setSelection] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState(null);
  const [annotationText, setAnnotationText] = useState('');
  const [annotationX, setAnnotationX] = useState('60');
  const [annotationY, setAnnotationY] = useState('60');
  const [editTitle, setEditTitle] = useState('');
  const [editBody, setEditBody] = useState('');
  const [editX, setEditX] = useState('');
  const [editY, setEditY] = useState('');

  useEffect(() => {
    if (!data) return;
    const nextState = data.userState || {};
    setLocalState(nextState);
    setMode(nextState.projectionMode === 'frozen' && data.frozenSnapshot ? 'frozen' : 'live');
    const userDefaults = Array.isArray(nextState.userCanvases) && nextState.userCanvases.length ? nextState.userCanvases[0].key : '';
    setActiveKey(prev => {
      const generatedSource = data.generatedCanvases || data.canvases || [];
      const available = new Set([...generatedSource.map(c => c.key), ...(nextState.userCanvases || []).map(c => c.key)]);
      if (prev && available.has(prev)) return prev;
      if (nextState.activeCanvas && available.has(nextState.activeCanvas)) return nextState.activeCanvas;
      return generatedSource[0]?.key || userDefaults;
    });
  }, [data?.stateRevision, data?.projectionDigest]);

  const generatedCanvases = data?.generatedCanvases || data?.canvases || [];
  const frozenCanvases = data?.canvases || [];
  const userCanvases = Array.isArray(localState.userCanvases) ? localState.userCanvases : [];
  const availableCanvases = mode === 'frozen' ? [...frozenCanvases, ...userCanvases] : [...generatedCanvases, ...userCanvases];
  const activeCanvas = availableCanvases.find(c => c.key === activeKey) || availableCanvases[0] || null;
  const isUserCanvas = Boolean(activeCanvas && userCanvases.some(c => c.key === activeCanvas.key));
  const currentCanvasKey = activeCanvas?.key || '';
  const selectedElement = activeCanvas?.elements?.find(el => el.id === selection) || null;
  const selectedAnnotation = (localState.annotations?.[currentCanvasKey] || []).find(a => a.id === selection) || null;

  useEffect(() => {
    if (!selectedElement && !selectedAnnotation) return;
    setEditTitle(selectedElement ? selectedElement.title : selectedAnnotation.text);
    setEditBody(selectedElement ? selectedElement.body || '' : '');
    const eff = selectedElement ? effectiveElement(selectedElement, currentCanvasKey, localState) : selectedAnnotation;
    setEditX(String(eff.x)); setEditY(String(eff.y));
  }, [selection, currentCanvasKey, mode, activeCanvas?.elements?.length]);

  const saveState = async (next, message = 'Saved your personal observed-canvas state.') => {
    setBusy(true);
    try {
      const saved = await bridge.request('operations/hydration/state', {surface: 'sketch', state: next});
      setLocalState(saved.state || next);
      setNotice(message);
      return saved.state || next;
    } catch (err) {
      setNotice(err?.message || 'Could not save Sketch state.');
      return null;
    } finally { setBusy(false); }
  };
  const selectCanvas = async key => {
    setActiveKey(key); setSelection('');
    if (key !== activeKey) await saveState({...localState, activeCanvas: key});
  };
  const setModeLive = async () => {
    const next = {...localState, projectionMode: 'live', frozenSnapshotId: null};
    setMode('live');
    await saveState(next, 'Viewing live observed projection; frozen snapshots remain saved.');
    if (data?.frozenSnapshot) await onRefresh?.();
  };
  const freeze = async () => {
    setBusy(true);
    try {
      const name = `${activeCanvas?.title || 'Observed canvas'} · frozen ${new Date().toISOString().slice(0, 19)}Z`;
      const result = await bridge.request('operations/hydration/freeze', {surface: 'sketch', name, activate: true});
      setNotice(`Frozen snapshot saved: ${result.snapshot?.name || name}. This is an immutable historical projection.`);
      setMode('frozen');
      await onRefresh?.();
    } catch (err) { setNotice(err?.message || 'Could not freeze snapshot.'); }
    finally { setBusy(false); }
  };
  const resetGenerated = async () => {
    if (!window.confirm('Reset generated sketch positions and layout for your view? Human annotations and copies are preserved.')) return;
    setBusy(true);
    try {
      const result = await bridge.request('operations/hydration/reset', {surface: 'sketch', confirm: true});
      setNotice(`Generated layout reset. Cleared: ${result.cleared?.join(', ') || 'none'}. Preserved: ${result.preserved?.join(', ') || 'none'}.`);
      const next = {...localState}; delete next.positions; setLocalState(next);
      await onRefresh?.();
    } catch (err) { setNotice(err?.message || 'Could not reset generated layout.'); }
    finally { setBusy(false); }
  };
  const previewRegeneration = async () => {
    setBusy(true);
    try {
      const result = await bridge.request('operations/hydration/preview');
      setPreview(result);
    } catch (err) { setNotice(err?.message || 'Could not preview regeneration.'); }
    finally { setBusy(false); }
  };
  const duplicate = async () => {
    if (!activeCanvas) return;
    setBusy(true);
    try {
      const result = await bridge.request('operations/hydration/duplicate', {canvasKey: activeCanvas.key, name: `${activeCanvas.title} · planning copy`});
      setLocalState(result.userState || localState);
      setActiveKey(result.canvas?.id || '');
      setMode('live'); setSelection('');
      setNotice('Created an editable planning canvas copy. Generated observed canvas and managed Sketch state are unchanged.');
    } catch (err) { setNotice(err?.message || 'Could not duplicate canvas.'); }
    finally { setBusy(false); }
  };
  const addAnnotation = async event => {
    event.preventDefault();
    const text = annotationText.trim();
    const x = Number(annotationX), y = Number(annotationY);
    if (!text || !Number.isFinite(x) || !Number.isFinite(y)) { setNotice('Enter annotation text and numeric coordinates.'); return; }
    const id = `annotation-${crypto.randomUUID()}`;
    const annotations = {...(localState.annotations || {}), [currentCanvasKey]: [...((localState.annotations || {})[currentCanvasKey] || []), {id, text: text.slice(0, 800), x, y, width: 244, height: 76, createdAt: new Date().toISOString()}]};
    const next = {...localState, annotations}; setLocalState(next); setSelection(id); setAnnotationText('');
    await saveState(next, 'Manual annotation added to your Sketch overlay.');
  };
  const saveSelected = async event => {
    event.preventDefault();
    if (!selectedElement && !selectedAnnotation) return;
    const x = Number(editX), y = Number(editY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) { setNotice('Enter numeric whole coordinates.'); return; }
    if (selectedAnnotation) {
      const list = (localState.annotations?.[currentCanvasKey] || []).map(a => a.id === selectedAnnotation.id ? {...a, text: editTitle.slice(0, 800), x, y} : a);
      const next = {...localState, annotations: {...(localState.annotations || {}), [currentCanvasKey]: list}};
      setLocalState(next); await saveState(next, 'Annotation updated.');
      return;
    }
    if (isUserCanvas && activeCanvas) {
      const userCanvases = userCanvases.map(c => c.key !== activeCanvas.key ? c : {...c, elements: (c.elements || []).map(el => el.id === selectedElement.id ? {...el, title: editTitle.slice(0, 200), body: editBody.slice(0, 320), x, y} : el)});
      const next = {...localState, userCanvases}; setLocalState(next); await saveState(next, 'Planning canvas element updated.');
      return;
    }
    const positions = {...(localState.positions || {}), [currentCanvasKey]: {...((localState.positions || {})[currentCanvasKey] || {}), [selectedElement.id]: {x, y}}};
    const next = {...localState, positions}; setLocalState(next); await saveState(next, 'Personal position saved for observed element.');
  };
  const removeAnnotation = async () => {
    if (!selectedAnnotation) return;
    const list = (localState.annotations?.[currentCanvasKey] || []).filter(a => a.id !== selectedAnnotation.id);
    const next = {...localState, annotations: {...(localState.annotations || {}), [currentCanvasKey]: list}};
    setSelection(''); setLocalState(next); await saveState(next, 'Annotation removed.');
  };

  if (error && !data) return <section className="cs-sketch cs-observed"><header className="cs-header"><div><h2>Sketch</h2><p>Observed project canvases are unavailable right now.</p></div><button type="button" onClick={onRefresh}>Retry</button></header><p role="status">{error}</p></section>;
  if (!data) return <section className="cs-sketch cs-observed"><header className="cs-header"><div><h2>Sketch</h2><p>Loading observed Sketch canvases…</p></div></header><p role="status">{loading ? 'Loading observed canvases…' : notice}</p></section>;

  return <section className="cs-sketch cs-observed">
    <header className="cs-header">
      <div><h2>Sketch</h2><p>Generated observed canvases for the project. Generated evidence elements are separate from your human annotations, positions and planning copies; synchronization never overwrites user work.</p></div>
      <div className="row wrap"><button type="button" disabled={busy} onClick={onRefresh}>Refresh</button><button type="button" disabled={busy} onClick={previewRegeneration}>Preview regeneration</button></div>
    </header>
    <div className="cs-observed-banner">
      <span className={`badge ${mode === 'frozen' ? 'warn' : 'ok'}`}>{mode === 'frozen' ? 'Frozen historical snapshot' : 'Live observed projection'}</span>
      <span className="muted">source rev {String(data.sourceRevision || '').slice(0, 12)} · digest {String(data.projectionDigest || '').slice(0, 12)} · generated {data.generatedAt ? stampText(data.generatedAt) : '—'}</span>
      {mode === 'frozen' ? <button type="button" disabled={busy} onClick={setModeLive}>Return to live projection</button> : <button type="button" disabled={busy || !activeCanvas} onClick={freeze}>Freeze snapshot</button>}
    </div>
    {data.frozenSnapshot && mode === 'frozen' && <div className="state-banner warn"><span>Showing frozen snapshot <strong>{data.frozenSnapshot.name}</strong> ({data.frozenSnapshot.createdAt}) — live observed evidence may have moved on.</span></div>}
    {notice && <p role="status" className="cs-status">{notice}</p>}
    {preview && <div className="cs-observed-preview">
      <div className="row-between"><strong>Regeneration preview</strong><button type="button" onClick={() => setPreview(null)}>Dismiss</button></div>
      <p>{preview.changed ? 'Current Operations evidence differs from the materialized projection.' : 'Materialized projection already matches current Operations evidence.'} {preview.sourceRevisionChanged ? 'Source revision changed.' : ''} {preview.digestChanged ? 'Projection digest changed.' : ''}</p>
      <p className="muted">Counts: {Object.entries(preview.counts || {}).filter(([k]) => ['products','components','milestones','workPackages','activeAssignments','dependencies','verificationRecords','releaseBlockers','decisions','unmappedOrAmbiguous'].includes(k)).map(([k, v]) => `${k.replace(/[A-Z]/g, m => ` ${m.toLowerCase()}`)}: ${v}`).join(' · ')}</p>
      <button type="button" disabled={busy} onClick={async () => { setBusy(true); try { await bridge.request('operations/hydration/refresh', {}); await onRefresh?.(); setPreview(null); setNotice('Observed projection refreshed; user annotations and positions were preserved.'); } catch (err) { setNotice(err?.message || 'Could not refresh projection.'); } finally { setBusy(false); } }}>Refresh observed projection now</button>
    </div>}
    <div className="cs-observed-tabs" role="tablist" aria-label="Observed Sketch canvases">
      {availableCanvases.map(c => <button type="button" role="tab" aria-selected={c.key === currentCanvasKey} key={c.key} className={c.key === currentCanvasKey ? 'is-active' : ''} disabled={busy} onClick={() => void selectCanvas(c.key)}>
        {c.title || c.name || c.key}{isUserCanvas && c.key === currentCanvasKey ? ' · editable copy' : ''}
      </button>)}
      {!availableCanvases.length && <span className="muted">No observed canvases generated yet.</span>}
    </div>
    {activeCanvas && <div className="cs-observed-actions row wrap">
      <button type="button" disabled={busy || !activeCanvas} onClick={duplicate}>Duplicate as editable planning canvas</button>
      <button type="button" disabled={busy} onClick={resetGenerated}>Reset to generated layout</button>
      <span className="muted">{activeCanvas.title || activeCanvas.name} · {activeCanvas.elements?.length || 0} observed elements · {((localState.annotations || {})[currentCanvasKey] || []).length} human annotations</span>
    </div>}
    {activeCanvas && <div className="cs-layout cs-observed-layout">
      <div className="cs-board cs-observed-board">
        <ObservedCanvasSvg canvas={activeCanvas} localState={localState} selection={selection} select={setSelection} canvasKey={currentCanvasKey}/>
      </div>
      <aside className="cs-panel cs-stack" aria-label="Observed Sketch inspector and annotations">
        {(selectedElement || selectedAnnotation) ? <div className="cs-stack cs-observed-inspector">
          <h3>{selectedAnnotation ? 'Human annotation' : (isUserCanvas ? 'Planning canvas element' : 'Observed element')}</h3>
          <p className="muted">{selectedAnnotation ? 'User-authored· stored separately from generated observed data.' : `${String(selectedElement.kind || 'element').replaceAll('_', ' ')} · ${selectedElement.evidenceType || 'observed'} · confidence ${String(selectedElement.confidence || '').replaceAll('_', ' ')} · ${selectedElement.generated ? 'generated/read-only' : 'editable copy'}`}</p>
          <form className="cs-stack" onSubmit={saveSelected}>
            <label>{selectedAnnotation ? 'Annotation text' : 'Title'}<textarea rows="2" maxLength={selectedAnnotation ? 800 : 200} value={editTitle} onChange={e => setEditTitle(e.target.value)} /></label>
            {selectedElement && isUserCanvas && <label>Body<textarea rows="2" maxLength={320} value={editBody} onChange={e => setEditBody(e.target.value)} /></label>}
            <div className="cs-coords">
              <label>X<input type="number" step="1" value={editX} onChange={e => setEditX(e.target.value)} /></label>
              <label>Y<input type="number" step="1" value={editY} onChange={e => setEditY(e.target.value)} /></label>
            </div>
            <div className="row wrap">
              <button type="submit" disabled={busy}>{selectedAnnotation ? 'Save annotation' : isUserCanvas ? 'Save planning element' : 'Save personal position'}</button>
              {selectedAnnotation && <button type="button" disabled={busy} onClick={removeAnnotation}>Remove annotation</button>}
            </div>
          </form>
          {selectedElement && !selectedAnnotation && <>
            <p className="muted">ID <code>{selectedElement.id}</code>{selectedElement.group ? ` · section ${selectedElement.group}` : ''}</p>
            <p>{selectedElement.body}</p>
            <h4>Source evidence</h4>
            {selectedElement.evidenceRefs?.length ? <ul className="rf-observed-evidence">{selectedElement.evidenceRefs.map((ev, i) => {
              const url = safeObservedUrl(ev.url);
              return <li key={`${ev.label}-${i}`}>{url ? <a href={url} target="_blank" rel="noopener noreferrer">{ev.label || url}</a> : <span>{ev.label || ev.path || ev.sourceId}</span>}{ev.path && <code>{ev.path}</code>}</li>;
            })}</ul> : <p className="muted">No source link recorded for this element.</p>}
          </>}
        </div> : <p className="muted">Select an observed element or human annotation on the canvas to inspect its source evidence and edit its personal position.</p>}
        <form className="cs-stack" onSubmit={addAnnotation}>
          <h3>Add human annotation</h3>
          <p className="muted">Annotations are stored in your separate overlay and are never treated as observed evidence or managed specification content.</p>
          <label>Annotation text<textarea rows="2" maxLength={800} value={annotationText} onChange={e => setAnnotationText(e.target.value)} placeholder="Add a note for your review…" /></label>
          <div className="cs-coords">
            <label>X<input type="number" step="1" value={annotationX} onChange={e => setAnnotationX(e.target.value)} /></label>
            <label>Y<input type="number" step="1" value={annotationY} onChange={e => setAnnotationY(e.target.value)} /></label>
          </div>
          <button type="submit" disabled={busy || !annotationText.trim()}>Add annotation</button>
        </form>
        {(localState.annotations?.[currentCanvasKey] || []).length > 0 && <div className="cs-stack">
          <h3>Human annotations ({localState.annotations[currentCanvasKey].length})</h3>
          <ul className="cs-observed-annotations">{localState.annotations[currentCanvasKey].map(a => <li key={a.id}><button type="button" className={a.id === selection ? 'is-active' : ''} onClick={() => setSelection(a.id)}>{clampText(a.text, 70)}</button></li>)}</ul>
        </div>}
        {data.snapshots?.length > 0 && <details><summary>Frozen snapshots ({data.snapshots.length})</summary>
          <ul>{data.snapshots.map(s => <li key={s.id}><strong>{s.name}</strong> — {stampText(s.createdAt)} · {String(s.projectionDigest || '').slice(0, 12)}</li>)}</ul>
        </details>}
        {userCanvases.length > 0 && <p className="muted">Planning copies: {userCanvases.length} (editable copies stay in your Sketch overlay state).</p>}
      </aside>
    </div>}
  </section>;
}

function stampText(value) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '—';
}

function SketchWorkspace({bridge}) {
  const [managed, setManaged] = useState({current: null, busy: false, status: 'Loading Sketch…'});
  const [observed, setObserved] = useState(null);
  const [observedError, setObservedError] = useState('');
  const [observedLoading, setObservedLoading] = useState(false);
  const [mode, setMode] = useState(null);
  const hydrationConfigured = bridge.model()?.hydration?.configured === true;
  const effectiveMode = mode ?? (hydrationConfigured ? 'observed' : 'managed');
  const session = React.useMemo(() => sketchSession((...args) => bridge.request(...args), state => setManaged(state)), [bridge]);
  const refreshObserved = React.useCallback(async () => {
    if (!hydrationConfigured) return;
    setObservedLoading(true);
    try {
      const data = await bridge.request('operations/hydration/sketch');
      setObserved(data); setObservedError('');
    } catch (err) {
      setObservedError(err?.message || 'Could not load observed canvases.');
    } finally { setObservedLoading(false); }
  }, [bridge, hydrationConfigured]);
  useEffect(() => {
    session.publish();
    const unsubscribe = bridge.subscribe(() => { void session.refresh(); void refreshObserved(); });
    void session.refresh();
    void refreshObserved();
    return () => { unsubscribe?.(); session.destroy(); };
  }, []);
  if (hydrationConfigured) {
    return <div className="cs-workspace">
      <div className="cs-mode-tabs" role="group" aria-label="Sketch mode">
        <button type="button" className={`btn btn-sm${effectiveMode === 'observed' ? ' btn-primary' : ''}`} aria-pressed={effectiveMode === 'observed'} onClick={() => setMode('observed')}>Observed canvases</button>
        <button type="button" className={`btn btn-sm${effectiveMode === 'managed' ? ' btn-primary' : ''}`} aria-pressed={effectiveMode === 'managed'} onClick={() => setMode('managed')}>Managed sketch</button>
        <span className="muted">Observed canvases are generated read-only previews; managed Sketch remains the collaborative editable board.</span>
      </div>
      {effectiveMode === 'observed'
        ? <ObservedSketch data={observed} loading={observedLoading} error={observedError} bridge={bridge} onRefresh={refreshObserved}/>
        : <Sketch state={managed} session={session} selectedRef={bridge.selectedRef}/>}
    </div>;
  }
  return <Sketch state={managed} session={session} selectedRef={bridge.selectedRef}/>;
}

export function mount(host, bridge) {
  const root = createRoot(host);
  const update = () => {};
  const unsubscribe = bridge.subscribe(update);
  root.render(<SketchWorkspace bridge={bridge} />);
  return {update, destroy() { unsubscribe?.(); root.unmount(); }};
}
