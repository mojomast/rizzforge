# Contributor Studio v1 (internal)

All suffixes below are relative to `/internal/projects/{projectId}/`. Session, exact Origin/Host, CSRF, live human device, project RLS and `Idempotency-Key` on POST are required. Authorization precedes receipt replay. Scoped, bounded `rf_project.value.conversation` and `.canvas` live outside all spec/plan digests. Lock with `runDomain`; publish `artifact.updated` invalidations with synthetic subject `conversation` or `canvas` in that same transaction. Read-only observers/reviewers may view; owner/director/contributor may post and edit presentation. Only owner/director can facilitate, stage semantic proposals or confirm semantic graph edits. Every write shape is closed. No paid delegation or privilege derived from Pi text.

## Chat (single shared project thread)

`POST conversation/plan-preview` takes `{requirement:{id,revision},acceptance:[{id,revision},…]}` and returns the exact provider input to the owner without dispatch. Submit the selection with `kind:"plan"` and `expectedConfigRevision` on `conversation/action` to request planning explicitly. A completed plan turn includes its staged `proposalId`. Studio also sends `expectedConfigRevision` on Ask. See the [Go review contract](opencode-go.md).

For chat graph authoring the local preview takes `{text, artifactIds:[{id,revision},…], expectedGraphRevision}` with an optional `repairProposalId`. An empty selection starts from the description alone. Send the same selection with `kind:'plan'` and `expectedConfigRevision` to request a graph turn. The server resolves the selected revisions; neither unselected project records nor the shared chat history are implicit provider input. A typed result can stage one open proposal; prose cannot. Review the ordered operations and both ends of every edge before using the existing apply endpoint. `{kind:'rejectGraphPlan', proposalId, expectedRevision, reason}` records a human rejection; it does not send another turn.

Canvas GET can include an `undoPreview` for the eligible editor, with the exact inverse and its digest. A Pi Undo command must bind the reviewed `expectedGraphRevision` and `inverseDigest`. Undo preview data is excluded from write receipts and local exports.

GET `conversation` and POST `conversation/action` return `{revision,messages,interview,turn,capabilities}`. Messages `{id,seq,authorId,authorName,kind,text,at,sourceIds}`; kind `team|ask|pi|question|answer|recap|system`. Server identity/time. Caps `{post,facilitate}`. Thread recent 100 ordered messages; bounded source records independently retained. `turn:null|{id,state,reason,modelId}`. `interview:null|{id,revision,template,topic,state,index,question,answers,recap,sourceIds,proposalId}`. `question:null|{id,text}`; answers current question array `{id,actorId,authorName,text,revision}`. State `awaiting_answer|review_recap|complete`. Optional pause/reopen through explicit transitions. GET never schedules. POST `kind`-discriminated bodies:

- `{kind:'post'|'ask',text}`. Plain post never schedules; ask uses current configured sandbox, or explicitly labeled local demo on a demo workspace; never fallback from unavailable settings. Cancel `{kind:'cancel',turnId}`. One active turn. No automatic inference during an interview or while awaiting a person.
- `{kind:'start',template:'design'|'decision',topic}`; facilitator. One active question. `{kind:'answer',questionId,expectedRevision,text}` with expectedRevision the current **own answer** revision (0 first write), or explicit answer `Not sure`/`Skip`. Never silently choose among concurrent answers.
- `{kind:'advance',expectedRevision,questionId,answerIds}` facilitator selects current answers; question/interview revision precondition. `{kind:'correct',expectedRevision,text}` corrects sourced recap. `{kind:'stage',expectedRevision}` stages reviewable add-requirement proposal (distinct apply/approve). Preserve source IDs, reviewed recap, actor, server timestamp and immutable approved history.

## Canvas

GET `canvas` -> `{version:1,projectId,workspaceId,revision,graphRevision,approvedDigest,watermark,nodes,edges,elements,positions,history,capabilities}`. `revision` = presentation CAS (initial 1). nodes sorted `{id,type,title,status,revision}` with stable IDs, edges sorted `{from,to,type}`; `positions` array `{id,x,y,pinned}`; no viewport state in DB. `elements` sorted `{id,type:'note'|'rectangle'|'ellipse'|'arrow',text,x,y,width,height,group,from,to,revision}` (nullable group/from/to). History summary `{id,kind,actorId,via,undoable}`; caps `{edit,facilitate}`. POST `canvas/command` `{expectedRevision,via:'human'|'pi',command}` -> updated projection. Both sources require the exact same human permission; `via` is a UI attribution hint, never an actor credential. Chat command composer previews and confirms typed payloads; model text cannot execute commands. Server command catalog:

| command.kind | other fields |
|---|---|
| add | `type,text,x,y,width,height` (+ `from,to` existing elements for arrow) |
| update | `id,patch` nonempty subset `text,x,y,width,height,group` |
| remove | `id` |
| position | `id,x,y,pinned` (semantic node) |
| arrange | `positions:[{id,x,y}]` semantic nodes, preserve pinned; compute suggestion with shared Dagre adapter |
| undo | `historyId` (latest eligible own or facilitator, CAS; never undo human approval) |
| promote | `id` (sketch element → sourced requirement proposal for separate review) |
| proposeEdge | `from,to,type,graphRevision` (human review/confirm through graph service) |
| proposeGraph | `action` is the complete existing closed `studioGraph` body, including expected graph revision. Supports artifact create/update (including work metadata) and edge add/remove. Stage a validated before/after preview; explicit human proposal apply revalidates. |

Personal inspect/focus/export the authorized read projection without mutating it. Require bounded integers, finite sizes, known IDs, no HTML/URLs or arbitrary SDK objects. Receipts and terminal stale conflicts. Optional further commands must add parity fixtures. Sketch CAS prevents scene-wide LWW and resurrection. Existing semantic graph editor retains pre-existing controls and validations.

## Islands

`mount(host,bridge) -> {update(),destroy()}`; `bridge.request(suffix,body?)`, `actor`, `model()`, `navigate('#…')`, `subscribe(fn)->unsubscribe`. Stable bridge per project/principal/device. `update()` invalidates; guard against out-of-order GET completions. `model()` returns existing Studio view. Mount chat on `#chat`, map on `#map`, sketch on `#sketch`; navigation links remain ordinary accessible anchors. Server owns audience, authorship and access. No secret in a browser route. Vendor assets lazy, same origin, exact static file allowlist. No external font/CDN fallback or relaxed CSP.
