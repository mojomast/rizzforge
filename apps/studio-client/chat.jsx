import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AssistantRuntimeProvider, ComposerPrimitive, MessagePartPrimitive, MessagePrimitive, ThreadPrimitive, useAuiState, useExternalStoreRuntime} from '@assistant-ui/react';
import './chat.css';

const labels = {team:'Team', ask:'Ask Pi', pi:'Pi', question:'Interview question', answer:'Interview answer', recap:'Interview recap', system:'System'};
const turnLabels = {queued:'Queued', running:'Running', complete:'Completed', completed:'Completed', succeeded:'Completed', failed:'Failed', canceled:'Canceled', cancelled:'Canceled', interrupted:'Interrupted', unavailable:'Unavailable'};
const goErrors = new Map([
  ['pi_go_grant_unavailable', 'OpenCode Go is not enabled for this turn. Ask your server operator to provision access.'],
  ['pi_go_grant_consumed', 'This OpenCode Go authorization has already been used. Ask your server operator for a new one.'],
  ['go_unavailable', 'OpenCode Go is unavailable. Ask your server operator to check the broker.'],
  ['go_invalid_request', 'The broker rejected this OpenCode Go request. Ask your server operator to review the configuration.'],
  ['go_grant_denied', 'This question was not covered by the OpenCode Go authorization. Ask your server operator to review access.'],
  ['go_grant_binding_stale', 'The Go grant no longer matches the selected profile or configuration revision. Ask the operator to rotate the grant for the current selection.'],
  ['go_grant_consumed', 'This OpenCode Go authorization has already been used. Ask your server operator for a new one.'],
  ['go_entitlement', 'OpenCode Go subscription access could not be verified. Ask your server operator to check the subscription.'],
  ['go_credential_missing', 'The broker has no OpenCode Go key. Ask your server operator to provision it privately.'],
  ['go_invalid_key', 'OpenCode rejected the broker key. Ask your server operator to check the key before authorizing another turn.'],
  ['go_rate_limited', 'OpenCode rate-limited this turn. No retry was sent. Check your Go usage before authorizing another turn.'],
  ['go_allowance', 'OpenCode Go has insufficient allowance for this turn. Ask your server operator to check the remaining allowance.'],
  ['go_upstream', 'OpenCode Go did not return a usable response. Ask your server operator to review the turn before retrying.'],
  ['go_invalid_usage', 'OpenCode Go usage could not be confirmed. Ask your server operator to review the turn before retrying.'],
  ['go_timeout', 'The OpenCode Go request timed out. Ask your server operator to review the turn before retrying.'],
]);
const running = turn => ['queued','running'].includes(turn?.state);
const limits = {post:4000,ask:2048,answer:800,recap:12000,topic:256,selectedAnswers:4};
const draftKeys = {compose:'chat:composer',answer:'chat:answer',recap:'chat:recap'};
const actionDraft = {post:draftKeys.compose,ask:draftKeys.compose,answer:draftKeys.answer,correct:draftKeys.recap};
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

function Message({messages,bridge}) {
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
      {message.kind==='pi' && typeof message.canvasRequest==='string' && <button type="button" onClick={()=>bridge.reviewCanvas?.(message.canvasRequest)}>Review canvas suggestion</button>}
    </article>
  </MessagePrimitive.Root>;
}

function Answer({question, own, actorId, locked, send, drafts}) {
  const savedDraft = drafts.get(draftKeys.answer);
  const draft = savedDraft?.questionId === question.id ? savedDraft : null;
  const [edit,setEdit] = useState(draft);
  const latest = own?.revision ?? 0;
  const text = edit?.text ?? own?.text ?? '';
  const base = edit?.revision ?? latest;
  const changed = base !== latest;
  const submit = async value => {
    if (locked || changed || !value.trim()) return;
    const result = await send({kind:'answer',questionId:question.id,expectedRevision:base,text:value.trim()});
    if (result?.interview?.question?.id === question.id && result.interview.answers.some(answer => answer.actorId === actorId)) setEdit(null);
  };
  return <form className="rf-chat-controls" onSubmit={e => {e.preventDefault(); void submit(text);}}>
    <label htmlFor="rf-chat-answer">Your answer</label>
    <textarea id="rf-chat-answer" rows={3} maxLength={limits.answer} value={text} onChange={e => {
      const next = {questionId:question.id,text:e.target.value,revision:base};
      drafts.set(draftKeys.answer,next); setEdit(next);
    }} disabled={locked} />
    {changed && <p role="status">Your saved answer changed. Review it before submitting again.</p>}
    {changed && <button type="button" onClick={() => {drafts.delete(draftKeys.answer); setEdit(null);}}>Discard draft and load saved answer</button>}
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

function Recap({interview, locked, facilitate, send, messages, drafts}) {
  const savedDraft = drafts.get(draftKeys.recap);
  const [edit,setEdit] = useState(savedDraft?.interviewId === interview.id ? savedDraft : null);
  const saveEdit = next => {
    if (next) drafts.set(draftKeys.recap,next); else drafts.delete(draftKeys.recap);
    setEdit(next);
  };
  const conflict = edit && edit.revision !== interview.revision;
  return <div className="rf-chat-controls">
    <p className="rf-chat-text">{interview.recap}</p>
    <Sources ids={interview.sourceIds} messages={messages} />
    {interview.proposalId && <p>Proposal staged for human review: <code>{interview.proposalId}</code>. <a href="#studio">Open Studio proposal queue</a>. This does not approve the specification.</p>}
    {interview.state === 'review_recap' && facilitate && <>
      {!edit && <div className="rf-chat-buttons">
        <button type="button" disabled={locked} onClick={() => saveEdit({interviewId:interview.id,text:interview.recap ?? '',revision:interview.revision})}>Correct recap</button>
        <button type="button" disabled={locked} onClick={() => void send({kind:'stage',expectedRevision:interview.revision})}>Stage proposal for review</button>
      </div>}
      {edit && <form className="rf-chat-controls" onSubmit={async e => {
        e.preventDefault();
        if (!conflict && edit.text.trim() && await send({kind:'correct',expectedRevision:edit.revision,text:edit.text.trim()})) setEdit(null);
      }}>
        <label htmlFor="rf-chat-recap">Corrected recap</label>
        <textarea id="rf-chat-recap" rows={5} maxLength={limits.recap} value={edit.text} onChange={e => saveEdit({...edit,text:e.target.value})} disabled={locked} />
        {conflict && <p role="status">The saved recap changed. Discard this correction and review the new recap before editing again.</p>}
        <div className="rf-chat-buttons">
          <button type="submit" disabled={locked || conflict || !edit.text.trim()}>Save correction</button>
          <button type="button" disabled={locked} onClick={() => saveEdit(null)}>Discard correction</button>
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
      <option value="design">Design interview</option><option value="decision">Clarify a decision</option>
    </select>
    <label htmlFor="rf-chat-topic">Interview topic</label>
    <input id="rf-chat-topic" value={topic} maxLength={limits.topic} onChange={e => setTopic(e.target.value)} disabled={locked} />
    <button type="submit" disabled={locked || !topic.trim()}>Start interview</button>
  </form>;
}

function Interview({snapshot, actorId, locked, send, messages, drafts}) {
  const {interview:i, capabilities:c, turn} = snapshot;
  const own = i?.answers?.find(answer => answer.actorId === actorId);
  const collecting = i?.state === 'awaiting_answer' && i.question;
  const label = {awaiting_answer:'Awaiting answers',review_recap:'Review recap',complete:'Completed'}[i?.state];
  return <section className="rf-chat-panel" aria-labelledby="rf-chat-interview-title">
    <h2 id="rf-chat-interview-title" tabIndex={-1}>Interview</h2>
    {!i && <p>No interview yet. Interviews ask one question at a time and wait for a person to advance.</p>}
    {i && <>
      <p className="rf-chat-badge">{label ?? 'Interview'}</p>
      <h3>{i.topic}</h3>
      {collecting && <>
        <h4 id="rf-chat-next-question" tabIndex={-1} className="rf-chat-question">{i.question.text}</h4>
        {c.post && <Answer key={i.question.id} question={i.question} own={own} actorId={actorId} locked={locked} send={send} drafts={drafts} />}
        <h4>Current answers</h4>
        {!i.answers.length && <p>No answers yet.</p>}
        {i.answers.length > 0 && (c.facilitate
          ? <Advance key={`${i.question.id}:${i.revision}`} interview={i} locked={locked} send={send} />
          : <ul className="rf-chat-answers">{i.answers.map(a => <li key={a.id}><strong>{a.authorName}</strong> <span className="rf-chat-text">{a.text}</span></li>)}</ul>)}
      </>}
      {['review_recap','complete'].includes(i.state) && <Recap key={`${i.id}:${c.facilitate}`} interview={i} locked={locked} facilitate={c.facilitate} send={send} messages={messages} drafts={drafts} />}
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

function Chat({state, refresh, send, bridge, drafts}) {
  const {snapshot, error, denied, busy, stale, loading} = state;
  const [mode,setMode] = useState('post');
  const [askBase,setAskBase] = useState(null);
  const runtimeRef = useRef(null);
  const studio = bridge.model();
  const model = studio?.pi;
  const configKey = JSON.stringify([model?.mode,model?.revision,model?.providerId,model?.modelId]);
  const configChanged = mode === 'ask' && askBase !== configKey;
  const actorId = bridge.actor?.actorId;
  const source = snapshot?.messages;
  const messages = useMemo(() => new Map(source?.map(m => [m.id,m])),[source]);
  const rows = useMemo(() => source?.map(m => ({id:m.id, role:['pi','question','recap','system'].includes(m.kind) ? 'assistant' : 'user', content:m.text})) ?? [],[source]);
  const turn = snapshot?.turn;
  const interviewActive = snapshot?.interview && snapshot.interview.state !== 'complete';
  const canPost = Boolean(snapshot?.capabilities.post);
  const askBlock = configChanged ? 'The Ask Pi configuration changed. Review the active model before sending your saved question.' : interviewActive ? 'Ask Pi is unavailable while an interview is active.'
    : running(turn) ? 'A Pi turn is already in progress.'
      : model?.mode === 'disabled' ? 'Ask Pi is disabled in workspace settings.' : '';
  const lock = Boolean(busy || stale || loading);
  const runtime = useExternalStoreRuntime({messages:rows, convertMessage:identity, isDisabled:!canPost,
    isSendDisabled:lock || (mode === 'ask' && Boolean(askBlock)), onNew:async append => {
      const text = append.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      if (text.trim() && !drafts.get(draftKeys.compose)) drafts.set(draftKeys.compose,{text,mode,askBase});
      const accepted = !lock && text.trim() && (!askBlock || mode === 'post') && await send({kind:mode,text:text.trim(),
        ...(mode === 'ask' && Number.isSafeInteger(model?.revision) ? {expectedConfigRevision:model.revision} : {})});
      const composer = runtimeRef.current?.thread.composer;
      const draft = drafts.get(draftKeys.compose);
      if (!accepted && composer && draft && !composer.getState().text) composer.setText(draft.text);
    }});
  runtimeRef.current = runtime;
  useLayoutEffect(() => {
    const draft = canPost ? drafts.get(draftKeys.compose) : null;
    runtime.thread.composer.setText(draft?.text ?? '');
    setMode(draft?.mode ?? 'post');
    setAskBase(draft?.askBase ?? null);
  },[canPost,drafts,runtime]);
  const nextQuestion = snapshot?.interview?.question;
  useEffect(() => {
    const focusQuestion = () => {
      if (location.hash === '#chat/next') document.getElementById(nextQuestion ? 'rf-chat-next-question' : 'rf-chat-interview-title')?.focus();
    };
    focusQuestion();
    window.addEventListener('hashchange',focusQuestion);
    return () => window.removeEventListener('hashchange',focusQuestion);
  },[snapshot !== null,nextQuestion?.id]);
  const selectMode = next => {
    const text = runtime.thread.composer.getState().text;
    if (text.length <= limits[next]) {
      if (text) drafts.set(draftKeys.compose,{text,mode:next,askBase:configKey});
      setAskBase(configKey);
      setMode(next);
    }
  };

  return <section className="rf-chat" aria-labelledby="rf-chat-title">
    <header className="rf-chat-header">
      <div><h1 id="rf-chat-title">Project chat</h1><p>Team messages, Pi requests and replies, and interview answers are visible to project members.</p></div>
      {(stale || error) && !denied && <button type="button" disabled={busy || loading} onClick={refresh}>Refresh chat</button>}
    </header>
    {error && <p className="rf-chat-error" role="alert">{error}</p>}
    {loading && !snapshot && <p role="status">Loading conversation…</p>}
    {snapshot && nextQuestion && <p><a href="#chat/next">Go to next interview question</a></p>}
    {snapshot && <div className="rf-chat-layout">
      <section className="rf-chat-panel rf-chat-thread" aria-labelledby="rf-chat-thread-title">
        <h2 id="rf-chat-thread-title">Conversation</h2>
        <AssistantRuntimeProvider runtime={runtime}>
          <ThreadPrimitive.Root className="rf-chat-runtime">
            <ThreadPrimitive.Viewport className="rf-chat-log" tabIndex={0} role="log" aria-label="Recent project messages">
              {!rows.length && <p>No messages yet.</p>}
              <ThreadPrimitive.Messages>{() => <Message messages={messages} bridge={bridge} />}</ThreadPrimitive.Messages>
            </ThreadPrimitive.Viewport>
            {turn && <div className="rf-chat-turn">
              <p role="status"><strong>{turn.kind === 'plan' ? 'Live planning turn:' : turn.modelId === 'local-demo' ? 'Deterministic demo turn:' : 'Pi turn:'}</strong> {turnLabels[turn.state] ?? 'Status unknown'}{turn.modelId ? ` · ${turn.modelId}` : ''}{turn.reason ? ` · ${goErrors.get(turn.reason) ?? turn.reason}` : ''}</p>
              {running(turn) && canPost && <button type="button" disabled={lock} onClick={() => void send({kind:'cancel',turnId:turn.id})}>Cancel Pi turn</button>}
            </div>}
            {turn?.kind === 'plan' && turn.proposalId && <p>Live planning staged a proposal. <a href="#studio">Review it in the Studio proposal queue</a>; apply and approval are separate actions.</p>}
            {canPost ? <ComposerPrimitive.Root className="rf-chat-controls" aria-label="Project message composer">
              <fieldset className="rf-chat-mode" disabled={busy || stale}>
                <legend>Send to</legend>
                <label><input type="radio" name="rf-chat-mode" checked={mode === 'post'} onChange={() => selectMode('post')} /> Team</label>
                <AskOption mode={mode} select={selectMode} blocked={Boolean(askBlock)} />
              </fieldset>
              <p id="rf-chat-pi-mode" className="rf-chat-help">{model?.mode === 'demo' ? 'Ask Pi uses a deterministic local demo, not a live model.'
                : model?.mode === 'test' ? `Ask Pi uses the configured test sandbox${model.modelId ? ` (${model.modelId})` : ''}.`
                  : model?.mode === 'go' ? `Ask Pi is live: it sends your question to OpenCode Go${model.modelId ? ` (${model.modelId})` : ''}, not the project history. It requires operator-provisioned access and never falls back to another model. Ordinary Ask Pi does not stage a proposal.`
                  : 'Ask Pi uses the workspace configuration. It never falls back from an unavailable configuration.'}</p>
              {askBlock && <p role="status">{askBlock}</p>}
              {configChanged && <button type="button" disabled={lock} onClick={() => selectMode('ask')}>Review current Ask Pi mode</button>}
              <label htmlFor="rf-chat-compose">{mode === 'ask' ? 'Question for Pi' : 'Team message'}</label>
              <ComposerPrimitive.Input asChild id="rf-chat-compose" maxLength={limits[mode]} aria-describedby="rf-chat-keys"
                onChange={e => {
                  if (e.target.value) drafts.set(draftKeys.compose,{text:e.target.value,mode,askBase});
                  else drafts.delete(draftKeys.compose);
                }}
                disabled={busy || stale} autoFocus={false} unstable_focusOnRunStart={false} unstable_focusOnScrollToBottom={false} unstable_focusOnThreadSwitched={false}>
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
      <Interview snapshot={snapshot} actorId={actorId} locked={lock} send={send} messages={messages} drafts={drafts} />
    </div>}
    {busy && <p role="status" className="rf-chat-help">Saving conversation…</p>}
  </section>;
}

const errorStatus = error => error?.status ?? error?.statusCode;

export function mount(host, bridge) {
  const root = createRoot(host);
  const drafts = bridge.drafts ?? new Map();
  const clearDrafts = () => Object.values(draftKeys).forEach(key => drafts.delete(key));
  const state = {snapshot:null,error:null,denied:false,busy:false,stale:false,loading:true};
  let generation = 0, destroyed = false, queued = false, timer;
  const draw = () => {
    if (!destroyed) root.render(<Chat state={{...state}} refresh={update} send={send} bridge={bridge} drafts={drafts} />);
  };
  function project(result) {
    const questionId = result.interview?.question?.id;
    if (!result.capabilities.post) drafts.delete(draftKeys.compose);
    if (!result.capabilities.post || drafts.get(draftKeys.answer)?.questionId !== questionId) drafts.delete(draftKeys.answer);
    if (!result.capabilities.facilitate || result.interview?.state !== 'review_recap' || drafts.get(draftKeys.recap)?.interviewId !== result.interview.id) drafts.delete(draftKeys.recap);
    state.snapshot = result;
  }
  function schedule() {
    clearTimeout(timer);
    if (!destroyed && running(state.snapshot?.turn)) timer = setTimeout(update,3000);
  }
  function failure(error, action) {
    const status = errorStatus(error);
    const goError = goErrors.get(error?.code);
    if (status === 401 || status === 404 || (!action && status === 403)) {
      clearDrafts();
      state.snapshot = null;
      state.denied = true;
      state.error = 'This session cannot view this conversation.';
    } else if (goError) {
      state.error = goError;
      return;
    } else if (status === 409) {
      state.error = 'Conversation changed. Your unsent message is preserved. Refresh chat, review the latest conversation, then send explicitly if still appropriate. Nothing was retried.';
    } else if (status === 403) {
      clearDrafts();
      state.snapshot = null;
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
      project(result);
      state.stale = state.denied = false;
      state.error = null;
    } catch (error) {
      if (destroyed || id !== generation) return;
      failure(error,false);
    } finally {
      if (!destroyed && id === generation) { state.loading = false; draw(); schedule(); }
    }
  }
  async function send(body) {
    if (destroyed || state.busy || state.stale || state.loading || !state.snapshot) return null;
    const c = state.snapshot.capabilities;
    if ((['post','ask','answer','cancel'].includes(body.kind) && !c.post) || (['start','advance','correct','stage'].includes(body.kind) && !c.facilitate)) return null;
    ++generation;
    state.busy = true;
    state.loading = false;
    state.error = null;
    draw();
    const key = actionDraft[body.kind];
    const submitted = drafts.get(key);
    try {
      const result = await bridge.request('conversation/action',body);
      if (submitted && drafts.get(key) === submitted) drafts.delete(key);
      if (destroyed) return null;
      project(result);
      return result;
    } catch (error) {
      if (!destroyed) {
        failure(error,true);
        if (errorStatus(error) === 403) { state.stale = false; queued = true; }
      }
      return null;
    } finally {
      if (!destroyed) {
        state.busy = false;
        draw();
        if (queued && !state.stale) {queued = false; void update();}
        else {queued = false; if (!state.stale) schedule();}
      }
    }
  }
  const unsubscribe = bridge.subscribe(() => { if (!state.stale) void update(); });
  void update();
  return {update, destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timer);
    unsubscribe?.();
    root.unmount();
  }};
}
