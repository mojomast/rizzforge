import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AssistantRuntimeProvider, ComposerPrimitive, MessagePartPrimitive, MessagePrimitive, ThreadPrimitive, useAuiState, useExternalStoreRuntime} from '@assistant-ui/react';
import './chat.css';

const labels = {team:'Team', ask:'Ask Pi', pi:'Pi', question:'Interview question', answer:'Interview answer', recap:'Interview recap', system:'System'};
const turnLabels = {queued:'Queued', running:'Running', complete:'Completed', completed:'Completed', succeeded:'Completed', failed:'Failed', canceled:'Canceled', cancelled:'Canceled', interrupted:'Interrupted', unavailable:'Unavailable'};
const graphRules = new Map([
  ['missing_verify','Connect each acceptance criterion to its requirement with a verifies edge.'],
  ['missing_implements','Connect each work package to its requirement with an implements edge.'],
  ['unknown_ref','Select the existing artifact or create the referenced artifact before using it in an edge.'],
  ['unknown_dependency','Create or select the prerequisite package before linking the dependency.'],
  ['dependency_cycle','Remove the circular dependency between work packages.'],
  ['invalid_edge_endpoints','Check the edge direction and artifact types.'],
  ['owned_path_overlap','Resolve overlapping owned paths in the same dependency wave.'],
  ['invalid_graph_plan','Ask for one complete batch with only supported operations.'],
  ['graph_plan_truncated','The model reached its output limit before it finished the plan. Request a smaller slice or ask the operator to review the grant limit.'],
  ['graph_plan_too_large','The response exceeded the graph plan size limit. Request a smaller slice.'],
]);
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
const draftKeys = {compose:'chat:composer',answer:'chat:answer',recap:'chat:recap',reject:'chat:plan-rejection'};
const actionDraft = {post:draftKeys.compose,ask:draftKeys.compose,answer:draftKeys.answer,correct:draftKeys.recap};
const identity = item => item;
const Text = () => <MessagePartPrimitive.Text smooth={false} />;
const partComponents = {Text};
const planTextLimit = 1024;
const planSourceLimit = 8;
const planReasonLimit = 256;
const planActions = {
  createArtifact:'Create artifacts', updateArtifact:'Update artifacts', addEdge:'Add relationships', removeEdge:'Remove relationships',
};
const ownerGo = studio => studio?.pi?.mode === 'go' && studio.authority?.actorType === 'human' && studio.authority.role === 'owner';
const humanApply = studio => studio?.authority?.actorType === 'human' && studio.authority.role === 'owner' && studio.authority.canApplyProposal;
const sameRef = (a,b) => a.id === b.id && a.revision === b.revision;
const currentRef = (studio,ref) => studio.artifacts?.some(a => sameRef(a,ref)) ||
  (studio.specification && sameRef(studio.specification,ref));
const currentConfig = (studio,p) => p.provenance && studio?.pi?.mode === 'go' && studio.pi.revision === p.provenance.configRevision &&
  studio.pi.providerId === p.provenance.providerId && studio.pi.modelId === p.provenance.modelId;

function PlanComposer({studio,blocked,repair,clearRepair,planRequest,onAccepted}) {
  const text = useAuiState(s => s.composer.text).trim();
  const [selected,setSelected] = useState([]);
  const [preview,setPreview] = useState(null);
  const [filter,setFilter] = useState('');
  const {pi,revision} = studio;
  const previewBody = {text,artifactIds:selected,expectedGraphRevision:revision,...(repair && {repairProposalId:repair})};
  const key = JSON.stringify([pi.revision,previewBody]);
  const refsChanged = selected.some(ref => !currentRef(studio,ref));
  const tooLong = new TextEncoder().encode(text).length > planTextLimit;
  const disabled = blocked || refsChanged || !text || tooLong;
  const visiblePreview = preview?.key === key ? preview.result : null;
  const artifacts = (studio.artifacts ?? []).filter(a => `${a.title} ${a.id}`.toLowerCase().includes(filter.toLowerCase()));
  return <div className="rf-chat-controls">
    <p id="rf-chat-plan-help" className="rf-chat-help">Planning sends this paragraph and short excerpts of only the artifacts you select to OpenCode Go ({pi.modelId}). The 1,024-byte input budget includes format instructions, sources and any repair reason. Preview the input to check it fits. Select only material you can share externally. A plan is staged for review before any graph edit.</p>
    <details>
      <summary>Select artifacts for Pi (optional, {selected.length} selected)</summary>
      <fieldset disabled={blocked} className="rf-chat-controls">
        <legend>Planning context (up to {planSourceLimit} artifacts)</legend>
        <label htmlFor="rf-chat-plan-filter">Filter artifacts by title or ID</label>
        <input id="rf-chat-plan-filter" value={filter} onChange={e => setFilter(e.target.value)} onKeyDown={e => {if (e.key === 'Enter') e.preventDefault();}} />
        <div className="rf-chat-plan-sources">
          {!artifacts.length && <p>No matching artifacts.</p>}
          {artifacts.map(a => {
            const checked = selected.some(ref => sameRef(a,ref));
            return <label className="rf-chat-choice" key={a.id}>
              <input type="checkbox" checked={checked} disabled={!checked && selected.length >= planSourceLimit} onChange={e => {
                setPreview(null);
                setSelected([...selected.filter(ref => ref.id !== a.id),...(e.target.checked ? [{id:a.id,revision:a.revision}] : [])]);
              }} />
              <span>{a.title} · {a.type} · <code>{a.id}</code> @ rev {a.revision}</span>
            </label>;
          })}
        </div>
        {!!selected.length && <button type="button" onClick={() => {setSelected([]);setPreview(null);}}>Clear artifact selection</button>}
      </fieldset>
    </details>
    {refsChanged && <p role="status">A selected artifact revision changed. Clear and reselect the current revisions before planning.</p>}
    {tooLong && <p role="status">The planning paragraph must be at most {planTextLimit.toLocaleString()} UTF-8 bytes.</p>}
    {repair && <p>Includes the rejection reason from <code>{repair}</code>. <button type="button" disabled={blocked} onClick={clearRepair}>Start without repair context</button></p>}
    <div className="rf-chat-buttons">
      <button type="button" disabled={disabled} aria-describedby="rf-chat-plan-help" onClick={async () => {
        setPreview(null);
        const result = await planRequest('preview',previewBody,studio);
        if (result) setPreview({key,result});
      }}>Preview provider input locally</button>
      <button type="button" disabled={disabled} aria-describedby="rf-chat-plan-help" onClick={async () => {
        if (await planRequest('plan',{kind:'plan',...previewBody,expectedConfigRevision:pi.revision},studio)) {
          setPreview(null);setSelected([]);onAccepted(text);
        }
      }}>Plan with Pi</button>
    </div>
    {visiblePreview && <div className="rf-chat-controls" aria-label="Exact provider input">
      <p>Provider: {visiblePreview.providerId} / {visiblePreview.modelId} · configuration rev {visiblePreview.configRevision}</p>
      <p>Prompt SHA-256: <code>{visiblePreview.promptSha256}</code></p>
      <pre className="rf-chat-plan-exact">{visiblePreview.text}</pre>
    </div>}
  </div>;
}

function PlanReview({proposal:p,studio,locked,request,repair,queueRepair,drafts}) {
  // The shell can remount this island on a live refresh. Preserve only the
  // unsent form for this exact proposal/revision in the scoped draft store.
  const key=`${p.id}:${p.revision}`;
  const saved=drafts.get(draftKeys.reject);
  const [rejecting,setRejecting] = useState(saved?.key===key);
  const [reason,setReason] = useState(saved?.key===key ? saved.reason : '');
  function editRejection(value) {
    if(value===null) drafts.delete(draftKeys.reject);
    else drafts.set(draftKeys.reject,{key,reason:value});
    setReason(value??''); setRejecting(value!==null);
  }
  const configMatches = currentConfig(studio,p);
  const baseMatches = studio.revision === p.baseRevision && Array.isArray(p.baseRevisions) && p.baseRevisions.every(ref => currentRef(studio,ref));
  const ops = Array.isArray(p.operations) ? p.operations : [];
  const canRepair = ownerGo(studio) && p.actorId === studio.authority.actorId;
  const validReason = reason.trim() && new TextEncoder().encode(reason.trim().replace(/\s+/gu,' ').normalize('NFC')).length <= planReasonLimit;
  // Keep the canonical order visible, even when an operation group recurs.
  const groups = [];
  ops.forEach((op,index) => {
    if (groups.at(-1)?.action !== op.action) groups.push({action:op.action,start:index+1,ops:[]});
    groups.at(-1).ops.push(op);
  });
  const canApply = humanApply(studio) && configMatches && baseMatches && ops.length > 0 && ops.every(op => Object.hasOwn(planActions,op.action));
  return <article className="rf-chat-panel rf-chat-plan-review" aria-labelledby="rf-chat-plan-review-title" data-proposal-id={p.id}>
    <h3 id="rf-chat-plan-review-title">Review graph plan</h3>
    <p role="status"><strong>{{open:'Open',applied:'Applied',rejected:'Rejected'}[p.state] ?? 'Unavailable'}</strong> · <code>{p.id}</code> @ rev {p.revision}</p>
    {p.summary && <p className="rf-chat-text">{p.summary}</p>}
    <p>Base graph revision: {p.baseRevision} · current: {studio.revision}</p>
    <p>Base artifact revisions: {p.baseRevisions?.length ? p.baseRevisions.map(ref => <React.Fragment key={ref.id}><code>{ref.id}</code> @ rev {ref.revision}{' · '}</React.Fragment>) : 'None'}</p>
    <h4>Provenance</h4>
    <pre className="rf-chat-plan-exact">{JSON.stringify(p.provenance ?? null,null,2)}</pre>
    {p.state === 'rejected' && p.rejection?.reason && <>
      <h4>Rejection reason</h4><p className="rf-chat-text">{p.rejection.reason}</p>
      {canRepair && repair !== p.id && <button type="button" disabled={locked} onClick={() => queueRepair(p.id)}>Use rejection in next plan</button>}
    </>}
    {groups.map(group => <section className="rf-chat-controls" key={group.start}>
      <h4>{planActions[group.action] ?? 'Unrecognized operations'}</h4>
      <ol className="rf-chat-plan-ops" start={group.start}>{group.ops.map((op,i) => <li key={i}>
        <dl>
          {Object.entries(op).map(([field,value]) => <React.Fragment key={field}>
            <dt>{field}</dt><dd className="rf-chat-text">{typeof value === 'string' ? value : JSON.stringify(value)}</dd>
          </React.Fragment>)}
        </dl>
      </li>)}</ol>
    </section>)}
    {p.state === 'open' && <>
      {!configMatches && <p role="status">Planner configuration no longer matches this proposal (current: {studio.pi?.mode ?? 'unavailable'} @ rev {studio.pi?.revision ?? 'unknown'}{studio.pi?.modelId ? ` · ${studio.pi.modelId}` : ''}). This plan cannot be applied.</p>}
      {!baseMatches && <p role="status">The working graph or a cited base revision changed. This plan cannot be applied.</p>}
      {!humanApply(studio) && <p>Applying this plan requires human proposal:apply authority.</p>}
      {canApply && <p className="rf-chat-help">Apply all operations to the working draft in one action. This does not approve the specification.</p>}
      <div className="rf-chat-buttons">
        {canApply && <button type="button" disabled={locked} onClick={() => void request('apply',{
          expectedRevision:p.revision,baseRevisions:p.baseRevisions,expectedGraphRevision:p.baseRevision,
        },studio,p.id)}>Apply plan</button>}
        {humanApply(studio) && ownerGo(studio) && !rejecting && <button type="button" disabled={locked} onClick={() => editRejection('')}>Reject with reason</button>}
      </div>
      {humanApply(studio) && ownerGo(studio) && rejecting && <form className="rf-chat-controls" onSubmit={async e => {
        e.preventDefault();
        if (!locked && validReason && await request('reject',{kind:'rejectGraphPlan',proposalId:p.id,expectedRevision:p.revision,reason:reason.trim()},studio,p.id)) {
          if (canRepair) queueRepair(p.id);
          editRejection(null);
        }
      }}>
        <label htmlFor="rf-chat-plan-reason">Reason for rejecting this plan</label>
        <textarea id="rf-chat-plan-reason" rows={3} maxLength={planReasonLimit} value={reason} disabled={locked} onChange={e => editRejection(e.target.value)} />
        {reason.trim() && !validReason && <p role="status">The rejection reason must be at most {planReasonLimit} UTF-8 bytes.</p>}
        <div className="rf-chat-buttons">
          <button type="submit" disabled={locked || !validReason}>Reject plan</button>
          <button type="button" disabled={locked} onClick={() => editRejection(null)}>Cancel rejection</button>
        </div>
      </form>}
    </>}
  </article>;
}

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

function Chat({state, refresh, send, planRequest, bridge, drafts}) {
  const {snapshot, error, denied, busy, stale, loading} = state;
  const [mode,setMode] = useState('post');
  const [askBase,setAskBase] = useState(null);
  const [repair,setRepair] = useState(null);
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
  const planStudio = state.planStudio;
  const proposal = planStudio?.proposals?.find(p => p.id === state.reviewId);
  const planBlocked = lock || running(turn) || interviewActive || !Number.isSafeInteger(planStudio?.revision) || !Number.isSafeInteger(planStudio?.pi?.revision);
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
              <p role="status"><strong>{turn.kind === 'plan' ? 'Live planning turn:' : turn.modelId === 'local-demo' ? 'Deterministic demo turn:' : 'Pi turn:'}</strong> {turnLabels[turn.state] ?? 'Status unknown'}{turn.modelId ? ` · ${turn.modelId}` : ''}{turn.reason ? ` · ${goErrors.get(turn.reason) ?? turn.reason}` : ''}{Number.isSafeInteger(turn.opIndex) ? ` (operation ${turn.opIndex + 1})` : ''}</p>
              {running(turn) && canPost && <button type="button" disabled={lock} onClick={() => void send({kind:'cancel',turnId:turn.id})}>Cancel Pi turn</button>}
              {turn.kind==='plan' && turn.state==='failed' && graphRules.has(turn.reason) && <>
                <p>{graphRules.get(turn.reason)} Nothing was staged.</p>
                {ownerGo(planStudio) && <button type="button" disabled={lock} onClick={()=>{
                  const composer=runtime.thread.composer;
                  const hint=`${turn.reason}${Number.isSafeInteger(turn.opIndex)?` at operation ${turn.opIndex+1}`:''}: ${graphRules.get(turn.reason)}`;
                  const current=composer.getState().text.trim();
                  if(!current.includes(hint)) {
                    const text=[current,hint].filter(Boolean).join('\n');
                    drafts.set(draftKeys.compose,{text,mode,askBase}); composer.setText(text);
                  }
                }}>Copy correction into draft</button>}
              </>}
            </div>}
            {proposal?.kind === 'graph_plan' && <PlanReview key={`${proposal.id}:${proposal.revision}`} proposal={proposal} studio={planStudio} locked={lock} request={planRequest} repair={repair} queueRepair={setRepair} drafts={drafts} />}
            {proposal && proposal.kind !== 'graph_plan' && <p>Live planning staged a proposal. <a href="#studio">Review it in the Studio proposal queue</a>; apply and approval are separate actions.</p>}
            {state.reviewId && !proposal && <p role="status">{loading ? 'Loading the staged proposal…' : 'The staged proposal is not available in this review. Refresh chat to check again.'}</p>}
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
              {ownerGo(planStudio) && <PlanComposer studio={planStudio} blocked={planBlocked} repair={repair} clearRepair={() => setRepair(null)} planRequest={planRequest} onAccepted={text => {
                if (runtime.thread.composer.getState().text.trim() === text) runtime.thread.composer.setText('');
                setRepair(null);
              }} />}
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
  const state = {snapshot:null,planStudio:null,reviewId:bridge.planReviewRef ?? null,error:null,denied:false,busy:false,stale:false,loading:true};
  let generation = 0, destroyed = false, queued = false, timer;
  const draw = () => {
    if (!destroyed) root.render(<Chat state={{...state}} refresh={update} send={send} planRequest={planRequest} bridge={bridge} drafts={drafts} />);
  };
  function project(result) {
    const questionId = result.interview?.question?.id;
    if (!result.capabilities.post) drafts.delete(draftKeys.compose);
    if (!result.capabilities.post || drafts.get(draftKeys.answer)?.questionId !== questionId) drafts.delete(draftKeys.answer);
    if (!result.capabilities.facilitate || result.interview?.state !== 'review_recap' || drafts.get(draftKeys.recap)?.interviewId !== result.interview.id) drafts.delete(draftKeys.recap);
    if (!bridge.planReviewRef && result.turn?.kind === 'plan' && result.turn.id !== state.snapshot?.turn?.id) state.reviewId = null;
    if (!bridge.planReviewRef && result.turn?.kind === 'plan' && result.turn.proposalId) state.reviewId = result.turn.proposalId;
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
      state.planStudio = null;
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
      if (bridge.readPlanStudio && (state.reviewId || ownerGo(bridge.model()) || ownerGo(state.planStudio))) {
        const projection = await bridge.readPlanStudio();
        if (destroyed || id !== generation) return;
        state.planStudio = projection;
      }
    } catch (error) {
      if (destroyed || id !== generation) return;
      failure(error,false);
    } finally {
      if (!destroyed && id === generation) { state.loading = false; draw(); schedule(); }
    }
  }
  async function planRequest(kind,body,projection,proposalId) {
    if (!bridge.planRequest || destroyed || state.busy || state.stale || state.loading || !state.snapshot || state.planStudio !== projection) return null;
    if (kind === 'plan' || kind === 'preview') {
      if (!ownerGo(projection) || !state.snapshot.capabilities.post || running(state.snapshot.turn) ||
          (state.snapshot.interview && state.snapshot.interview.state !== 'complete') ||
          body.expectedGraphRevision !== projection.revision || !body.artifactIds.every(ref => currentRef(projection,ref)) ||
          (kind === 'plan' && body.expectedConfigRevision !== projection.pi.revision)) return null;
    } else {
      const p = projection.proposals?.find(p => p.id === proposalId);
      if (proposalId !== state.reviewId || p?.kind !== 'graph_plan' || p.state !== 'open' || p.revision !== body.expectedRevision || !humanApply(projection)) return null;
      if (kind === 'reject' && !ownerGo(projection)) return null;
      if (kind === 'apply' && (!currentConfig(projection,p) || body.expectedGraphRevision !== p.baseRevision || p.baseRevision !== projection.revision ||
          body.baseRevisions !== p.baseRevisions || !p.baseRevisions.every(ref => currentRef(projection,ref)))) return null;
    }
    ++generation;
    state.busy = true;
    state.error = null;
    draw();
    const submitted = drafts.get(draftKeys.compose);
    try {
      const result = await bridge.planRequest(kind,body,projection,proposalId);
      if (destroyed) return null;
      if (kind === 'preview') {
        if (result?.configRevision !== projection.pi.revision || result.providerId !== projection.pi.providerId || result.modelId !== projection.pi.modelId ||
            typeof result.text !== 'string' || !/^[a-f0-9]{64}$/.test(result.promptSha256)) throw Object.assign(Error('Preview changed.'),{status:409,code:'pi_config_changed'});
        return result;
      }
      if (kind === 'plan') {
        if (result?.turn?.kind !== 'plan' || !result.turn.id) throw Error('Planning receipt missing.');
        if (drafts.get(draftKeys.compose) === submitted) drafts.delete(draftKeys.compose);
        // A request from a linked review returns to the newly requested plan,
        // not an unrelated proposal. Never issue another write during refresh.
        if (bridge.planReviewRef) bridge.navigate('#chat');
        project(result);
      }
      queued = true;
      return true;
    } catch (error) {
      if (!destroyed) {
        const status = errorStatus(error);
        if (status === 401 || status === 403 || status === 404) {
          clearDrafts();
          state.planStudio = null;
          state.error = 'The plan or current session authorization is unavailable. Refresh chat to check access.';
        } else {
          const cause = goErrors.get(error?.code) ?? ({pi_config_changed:'The planner configuration changed.',stale_revision:'The reviewed revisions changed.',
            stale_graph_revision:'The working graph changed.',stale_proposal:'The proposal or its base changed.',
            pi_budget_exceeded:'The request and selected context did not fit the provider input budget. Try a shorter paragraph or fewer artifacts.',
            turn_active:'A Pi turn is already in progress.',interview_active:'Planning is unavailable while an interview is active.'}[error?.code]);
          state.error = `${cause ?? (kind === 'preview' ? 'Could not preview provider input.' : 'Could not confirm the plan action.')} Refresh chat and review the current state. Nothing was retried.`;
        }
        state.stale = true;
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
