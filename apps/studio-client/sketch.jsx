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

export function mount(host, bridge) {
  const root = createRoot(host);
  const session = sketchSession((...args) => bridge.request(...args), state => root.render(<Sketch state={state} session={session} selectedRef={bridge.selectedRef}/>));
  const update = () => { void session.refresh(); };
  const unsubscribe = bridge.subscribe(update);
  session.publish();
  update();
  return {update, destroy() { unsubscribe?.(); session.destroy(); root.unmount(); }};
}
