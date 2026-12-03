import React, {useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AssistantRuntimeProvider, ComposerPrimitive, MessagePartPrimitive, MessagePrimitive, ThreadPrimitive, useAuiState, useExternalStoreRuntime} from '@assistant-ui/react';
import './chat.css';

const labels = {team:'Team', ask:'Ask Pi', pi:'Pi', question:'Interview question', answer:'Interview answer', recap:'Interview recap', system:'System'};
const turnLabels = {queued:'Queued', running:'Running', complete:'Completed', completed:'Completed', succeeded:'Completed', failed:'Failed', canceled:'Canceled', cancelled:'Canceled', interrupted:'Interrupted', unavailable:'Unavailable'};
const running = turn => ['queued','running'].includes(turn?.state);
const limits = {post:4000,ask:2048,answer:800,recap:12000,topic:256,selectedAnswers:4};
const identity = item => item;
const Text = () => <MessagePartPrimitive.Text smooth={false} />;
const partComponents = {Text};

function Sources({ids, messages}) {
  if (!ids?.length) return null;
  return <div className="rf-chat-sources">Sources: {ids.map((id,index) => {
    const message = messages.get(id);
    return <React.Fragment key={id}>{index > 0 && ', '}{message
      ? <button className="rf-chat-source-link" type="button" onClick={() => document.getElementById(`rf-chat-msg-${id}`)?.focus()}>Message {message.seq}</button>
      : <code>{id}</code>}</React.Fragment>;
  })}</div>;
}

function Message({messages}) {
  const id = useAuiState(s => s.message.id);
  const message = messages.get(id);
  if (!message) return null;
  return <MessagePrimitive.Root asChild>
    <article id={`rf-chat-msg-${id}`} tabIndex={-1} className="rf-chat-entry" data-kind={message.kind}>
      <header><strong>{message.authorName}</strong><span className="rf-chat-badge">{labels[message.kind] ?? 'Message'}</span>
        <time dateTime={message.at}>{new Date(message.at).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})}</time>
      </header>
      <div className="rf-chat-text"><MessagePrimitive.Parts components={partComponents} /></div>
      <Sources ids={message.sourceIds} messages={messages} />
    </article>
  </MessagePrimitive.Root>;
}

function Answer({question, own, actorId, locked, send}) {
  const [text,setText] = useState(own?.text ?? '');
  const [base,setBase] = useState(own?.revision ?? 0);
  const latest = own?.revision ?? 0;
  const changed = base !== latest;
  const submit = async value => {
    if (locked || changed || !value.trim()) return;
    const result = await send({kind:'answer',questionId:question.id,expectedRevision:base,text:value.trim()});
    if (result?.interview?.question?.id === question.id) {
      const saved = result.interview.answers.find(answer => answer.actorId === actorId);
      if (saved) { setText(saved.text); setBase(saved.revision); }
    }
  };
  return <form className="rf-chat-controls" onSubmit={e => {e.preventDefault(); void submit(text);}}>
    <label htmlFor="rf-chat-answer">Your answer</label>
    <textarea id="rf-chat-answer" rows={3} maxLength={limits.answer} value={text} onChange={e => setText(e.target.value)} disabled={locked} />
    {changed && <p role="status">Your saved answer changed. Review it before submitting again.</p>}
    {changed && <button type="button" onClick={() => {setText(own?.text ?? ''); setBase(latest);}}>Load saved answer</button>}
    <div className="rf-chat-buttons">
      <button type="submit" disabled={locked || changed || !text.trim()}>{own ? 'Update answer' : 'Submit answer'}</button>
      <button type="button" disabled={locked || changed} onClick={() => void submit('Not sure')}>Not sure</button>
      <button type="button" disabled={locked || changed} onClick={() => void submit('Skip')}>Skip</button>
    </div>
  </form>;
}

function Advance({interview, locked, send}) {
  const [selected,setSelected] = useState([]);
  return <form className="rf-chat-controls" onSubmit={e => {
    e.preventDefault();
    if (!locked && selected.length) void send({kind:'advance',expectedRevision:interview.revision,questionId:interview.question.id,answerIds:selected});
  }}>
    <fieldset disabled={locked}>
      <legend>Select answers to carry forward (up to four)</legend>
      {interview.answers.map(answer => <label className="rf-chat-choice" key={answer.id}>
        <input type="checkbox" checked={selected.includes(answer.id)} disabled={selected.length >= limits.selectedAnswers && !selected.includes(answer.id)} onChange={e => setSelected(e.target.checked
          ? [...selected,answer.id] : selected.filter(id => id !== answer.id))} />
        <span><strong>{answer.authorName}</strong> <span className="rf-chat-text">{answer.text}</span></span>
      </label>)}
    </fieldset>
    <button type="submit" disabled={locked || !selected.length}>Advance interview</button>
  </form>;
}

function Recap({interview, locked, facilitate, send, messages}) {
  const [edit,setEdit] = useState(null);
  const conflict = edit && edit.revision !== interview.revision;
  return <div className="rf-chat-controls">
    <p className="rf-chat-text">{interview.recap}</p>
    <Sources ids={interview.sourceIds} messages={messages} />
    {interview.proposalId && <p>Proposal staged for human review: <code>{interview.proposalId}</code>. <a href="#studio">Open Studio proposal queue</a>. This does not approve the specification.</p>}
    {interview.state === 'review_recap' && facilitate && <>
      {!edit && <div className="rf-chat-buttons">
        <button type="button" disabled={locked} onClick={() => setEdit({text:interview.recap ?? '',revision:interview.revision})}>Correct recap</button>
        <button type="button" disabled={locked} onClick={() => void send({kind:'stage',expectedRevision:interview.revision})}>Stage proposal for review</button>
      </div>}
      {edit && <form className="rf-chat-controls" onSubmit={async e => {
        e.preventDefault();
        if (!conflict && edit.text.trim() && await send({kind:'correct',expectedRevision:edit.revision,text:edit.text.trim()})) setEdit(null);
      }}>
        <label htmlFor="rf-chat-recap">Corrected recap</label>
        <textarea id="rf-chat-recap" rows={5} maxLength={limits.recap} value={edit.text} onChange={e => setEdit({...edit,text:e.target.value})} disabled={locked} />
        {conflict && <p role="status">The saved recap changed. Close this correction and review the new recap before editing again.</p>}
        <div className="rf-chat-buttons">
          <button type="submit" disabled={locked || conflict || !edit.text.trim()}>Save correction</button>
          <button type="button" disabled={locked} onClick={() => setEdit(null)}>Close correction</button>
        </div>
      </form>}
      <p className="rf-chat-help">Staging creates a reviewable requirement proposal, not a graph edit or approval.</p>
    </>}
  </div>;
}

function StartInterview({locked, send}) {
  const [topic,setTopic] = useState('');
  const [template,setTemplate] = useState('design');
  return <form className="rf-chat-controls" onSubmit={async e => {
    e.preventDefault();
    if (!locked && topic.trim() && await send({kind:'start',template,topic:topic.trim()})) setTopic('');
  }}>
    <label htmlFor="rf-chat-template">Interview template</label>
    <select id="rf-chat-template" value={template} onChange={e => setTemplate(e.target.value)} disabled={locked}>
      <option value="design">Design</option><option value="decision">Decision</option>
    </select>
    <label htmlFor="rf-chat-topic">Interview topic</label>
    <input id="rf-chat-topic" value={topic} maxLength={limits.topic} onChange={e => setTopic(e.target.value)} disabled={locked} />
    <button type="submit" disabled={locked || !topic.trim()}>Start interview</button>
  </form>;
}

function Interview({snapshot, actorId, locked, send, messages}) {
  const {interview:i, capabilities:c, turn} = snapshot;
  const own = i?.answers?.find(answer => answer.actorId === actorId);
  const collecting = i?.state === 'awaiting_answer' && i.question;
  const label = {awaiting_answer:'Awaiting answers',review_recap:'Review recap',complete:'Completed'}[i?.state];
  return <section className="rf-chat-panel" aria-labelledby="rf-chat-interview-title">
    <h2 id="rf-chat-interview-title">Interview</h2>
    {!i && <p>No interview yet. Interviews ask one question at a time and wait for a person to advance.</p>}
    {i && <>
      <p className="rf-chat-badge">{label ?? 'Interview'}</p>
      <h3>{i.topic}</h3>
      {collecting && <>
        <p className="rf-chat-question">{i.question.text}</p>
        {c.post && <Answer key={i.question.id} question={i.question} own={own} actorId={actorId} locked={locked} send={send} />}
        <h4>Current answers</h4>
        {!i.answers.length && <p>No answers yet.</p>}
        {i.answers.length > 0 && (c.facilitate
          ? <Advance key={`${i.question.id}:${i.revision}`} interview={i} locked={locked} send={send} />
          : <ul className="rf-chat-answers">{i.answers.map(a => <li key={a.id}><strong>{a.authorName}</strong> <span className="rf-chat-text">{a.text}</span></li>)}</ul>)}
      </>}
      {['review_recap','complete'].includes(i.state) && <Recap key={i.id} interview={i} locked={locked} facilitate={c.facilitate} send={send} messages={messages} />}
    </>}
    {(!i || i.state === 'complete') && (c.facilitate
      ? <StartInterview locked={locked || running(turn)} send={send} />
      : <p className="rf-chat-help">An owner or director can start an interview.</p>)}
  </section>;
}

function AskOption({mode, select, blocked}) {
  const tooLong = useAuiState(s => s.composer.text.length > limits.ask);
  return <label><input type="radio" name="rf-chat-mode" checked={mode === 'ask'} disabled={blocked || tooLong}
    onChange={() => select('ask')} aria-describedby="rf-chat-pi-mode" /> Ask Pi{tooLong && ' (2,048 character limit)'}</label>;
}

function Chat({state, refresh, send, bridge}) {
  const {snapshot, error, denied, busy, stale, loading} = state;
  const [mode,setMode] = useState('post');
  const runtimeRef = useRef(null);
  const model = bridge.model()?.pi;
  const actorId = bridge.actor?.actorId;
  const source = snapshot?.messages;
  const messages = useMemo(() => new Map(source?.map(m => [m.id,m])),[source]);
  const rows = useMemo(() => source?.map(m => ({id:m.id, role:['pi','question','recap','system'].includes(m.kind) ? 'assistant' : 'user', content:m.text})) ?? [],[source]);
  const turn = snapshot?.turn;
  const interviewActive = snapshot?.interview && snapshot.interview.state !== 'complete';
  const canPost = Boolean(snapshot?.capabilities.post);
  const askBlock = interviewActive ? 'Ask Pi is unavailable while an interview is active.'
    : running(turn) ? 'A Pi turn is already in progress.'
      : model?.mode === 'disabled' ? 'Ask Pi is disabled in workspace settings.' : '';
  const lock = Boolean(busy || stale);
  const runtime = useExternalStoreRuntime({messages:rows, convertMessage:identity, isDisabled:!canPost,
    isSendDisabled:lock || (mode === 'ask' && Boolean(askBlock)), onNew:async append => {
      const text = append.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      const accepted = text.trim() && (!askBlock || mode === 'post') && await send({kind:mode,text:text.trim()});
      const composer = runtimeRef.current?.thread.composer;
      if (!accepted && composer && !composer.getState().text) composer.setText(text);
    }});
  runtimeRef.current = runtime;
  const selectMode = next => {
    if (runtime.thread.composer.getState().text.length <= limits[next]) setMode(next);
  };

  return <section className="rf-chat" aria-labelledby="rf-chat-title">
    <header className="rf-chat-header">
      <div><h1 id="rf-chat-title">Project chat</h1><p>One shared thread for team messages, explicit Pi requests, and interviews.</p></div>
      {(stale || error) && !denied && <button type="button" disabled={busy || loading} onClick={refresh}>Refresh chat</button>}
    </header>
    {error && <p className="rf-chat-error" role="alert">{error}</p>}
    {loading && !snapshot && <p role="status">Loading conversation…</p>}
    {snapshot && <div className="rf-chat-layout">
      <section className="rf-chat-panel rf-chat-thread" aria-labelledby="rf-chat-thread-title">
        <h2 id="rf-chat-thread-title">Conversation</h2>
        <AssistantRuntimeProvider runtime={runtime}>
          <ThreadPrimitive.Root className="rf-chat-runtime">
            <ThreadPrimitive.Viewport className="rf-chat-log" tabIndex={0} role="log" aria-label="Recent project messages">
              {!rows.length && <p>No messages yet.</p>}
              <ThreadPrimitive.Messages>{() => <Message messages={messages} />}</ThreadPrimitive.Messages>
            </ThreadPrimitive.Viewport>
            {turn && <div className="rf-chat-turn">
              <p role="status"><strong>Pi turn:</strong> {turnLabels[turn.state] ?? 'Status unknown'}{turn.modelId ? ` · ${turn.modelId}` : ''}{turn.reason ? ` · ${turn.reason}` : ''}</p>
              {running(turn) && canPost && <button type="button" disabled={lock} onClick={() => void send({kind:'cancel',turnId:turn.id})}>Cancel Pi turn</button>}
            </div>}
            {canPost ? <ComposerPrimitive.Root className="rf-chat-controls" aria-label="Project message composer">
              <fieldset className="rf-chat-mode">
                <legend>Send to</legend>
                <label><input type="radio" name="rf-chat-mode" checked={mode === 'post'} onChange={() => selectMode('post')} /> Team</label>
                <AskOption mode={mode} select={selectMode} blocked={Boolean(askBlock)} />
              </fieldset>
              <p id="rf-chat-pi-mode" className="rf-chat-help">{askBlock || (model?.mode === 'demo' ? 'Ask Pi uses a deterministic local demo, not a live model.'
                : model?.mode === 'test' ? `Ask Pi uses the configured test sandbox${model.modelId ? ` (${model.modelId})` : ''}.`
                  : 'Ask Pi uses the workspace configuration. It never falls back from an unavailable configuration.')}</p>
              <label htmlFor="rf-chat-compose">{mode === 'ask' ? 'Question for Pi' : 'Team message'}</label>
              <ComposerPrimitive.Input asChild id="rf-chat-compose" maxLength={limits[mode]} aria-describedby="rf-chat-keys"
                autoFocus={false} unstable_focusOnRunStart={false} unstable_focusOnScrollToBottom={false} unstable_focusOnThreadSwitched={false}>
                <textarea rows={3} />
              </ComposerPrimitive.Input>
              <div className="rf-chat-buttons">
                <ComposerPrimitive.Send>{mode === 'ask' ? 'Send to Pi' : 'Post to team'}</ComposerPrimitive.Send>
                <span id="rf-chat-keys" className="rf-chat-help">Enter sends · Shift+Enter adds a line</span>
              </div>
            </ComposerPrimitive.Root> : <p className="rf-chat-help">Read-only. Your role can view messages but cannot post or answer.</p>}
          </ThreadPrimitive.Root>
        </AssistantRuntimeProvider>
      </section>
      <Interview snapshot={snapshot} actorId={actorId} locked={lock} send={send} messages={messages} />
    </div>}
    {busy && <p role="status" className="rf-chat-help">Saving conversation…</p>}
  </section>;
}

const errorStatus = error => error?.status ?? error?.statusCode;

export function mount(host, bridge) {
  const root = createRoot(host);
  const state = {snapshot:null,error:null,denied:false,busy:false,stale:false,loading:true};
  let generation = 0, destroyed = false, queued = false, timer;
  const draw = () => {
    if (!destroyed) root.render(<Chat state={{...state}} refresh={update} send={send} bridge={bridge} />);
  };
  function schedule() {
    clearTimeout(timer);
    if (!destroyed && running(state.snapshot?.turn)) timer = setTimeout(update,3000);
  }
  function failure(error, action) {
    const status = errorStatus(error);
    if ((!action && [401,403,404].includes(status)) || status === 401) {
      state.snapshot = null;
      state.denied = true;
      state.error = 'This session cannot view this conversation.';
    } else if (status === 409) {
      state.error = 'Conversation changed or this action is no longer available. Review the latest conversation before retrying.';
    } else if (status === 403) {
      state.error = 'Your current permissions do not allow this action.';
    } else if (status === 400 || status === 422) {
      state.error = 'The conversation rejected this action. Check the fields before retrying.';
    } else {
      state.error = action ? 'Could not confirm the action. Refresh and check the conversation before retrying.'
        : state.snapshot ? 'Could not refresh. Showing the last loaded conversation.' : 'Could not load the conversation.';
    }
    state.stale = true;
  }
  async function update() {
    if (destroyed) return;
    if (state.busy) {queued = true; return;}
    const id = ++generation;
    state.loading = true;
    draw();
    try {
      const result = await bridge.request('conversation');
      if (destroyed || id !== generation) return;
      state.snapshot = result;
      state.stale = state.denied = false;
    } catch (error) {
      if (destroyed || id !== generation) return;
      failure(error,false);
    } finally {
      if (!destroyed && id === generation) { state.loading = false; draw(); schedule(); }
    }
  }
  async function send(body) {
    if (destroyed || state.busy || state.stale || !state.snapshot) return null;
    const c = state.snapshot.capabilities;
    if ((['post','ask','answer','cancel'].includes(body.kind) && !c.post) || (['start','advance','correct','stage'].includes(body.kind) && !c.facilitate)) return null;
    ++generation;
    state.busy = true;
    state.loading = false;
    state.error = null;
    draw();
    try {
      const result = await bridge.request('conversation/action',body);
      if (destroyed) return null;
      state.snapshot = result;
      return result;
    } catch (error) {
      if (!destroyed) {
        failure(error,true);
        if ([403,409].includes(errorStatus(error))) queued = true;
      }
      return null;
    } finally {
      if (!destroyed) {
        state.busy = false;
        draw();
        if (queued) {queued = false; void update();} else schedule();
      }
    }
  }
  const unsubscribe = bridge.subscribe(update);
  void update();
  return {update, destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timer);
    unsubscribe?.();
    root.unmount();
  }};
}
