# Try Workspace settings → Pi planner

This development preview runs the pinned Pi Agent with a deterministic model in a separate networkless Docker container. No provider account, key, or paid test is needed. The older Studio demo is a separate selection.

### Start a fresh workspace

Follow the [canonical clean-checkout guide](../README.md#try-it-without-a-key), then open **http://127.0.0.1:7432/setup**. If you run two workspaces on the same host, **use a separate browser profile per workspace**: cookies do not distinguish ports, so signing in to one can sign you out of the other. Enter the setup token, your owner name and a project name. If the port/name is in use, pick an unused pair and adjust the URL. The launcher refuses existing container and volume names. No existing workspace needs to be stopped, migrated, or deleted.

1. Open **Workspace settings → Pi planner**. Under **Saved profile**, choose **New profile**. Select **Atlas (test)** and model `atlas-small-v1`. Leave **Credential action** unchanged, choose **Save profile**, then **Activate profile**. **Check profile** is a separate, optional local check and does not generate a proposal. Don't enter a real provider key into a test connection.
2. In **Studio**, create a requirement (e.g. “Preserve edits when reconnecting”) and an acceptance criterion (“An offline note reappears after reconnect”). Optionally add a source note. Under **Queue Pi invocation**, select those records, enter a **Planner prompt**, and choose **Queue invocation**. In the **Pi proposal queue**, inspect the exact model, links to sources and suggested change.
3. Choose **Apply proposal** and confirm. Open **Specification** and approve that revision. Under **Approved snapshot history**, use **Download snapshot JSON** and **Inspect snapshot** on that digest. Later draft edits do not rewrite the approved copy.
4. Create another connection for `atlas-precise-v1` or **Cedar (test)** and activate it. Reload or restart the workspace. Request another proposal: the new invocation shows the new model, and prior invocations retain their original model and revisions.

Keep both data and keys between sessions:

```sh
bash infra/opencode-go/run.sh stop rizzforge-preview
bash infra/opencode-go/run.sh resume rizzforge-preview
```

The launcher creates distinctly named `-data`, `-socket` and `-key` volumes. Default database backups exclude the separately generated credential-encryption key. Preserve that key volume separately if using write-only credentials; a DB restore by itself must not silently revive the binding. The worker has only the socket, a read-only filesystem, and no provider credentials or network. The API and its local DB remain the trusted preview deployment. Do not publish this preview on a public interface.

**Browser evidence:** [active Go settings](screenshots/go-preview-settings.png) · [Go unavailable without a grant](screenshots/go-preview-missing-grant.png) · [test model settings](screenshots/pi-settings.png) · [source-linked proposal](screenshots/pi-proposal.png) · [owner and contributor Chromium runs](proofs/go-preview-browser.md).

### Plan and chat with OpenCode Go

1. Follow the [operator walkthrough](../infra/opencode-go/README.md) for the dedicated installation and protected grant. In **Workspace settings → Pi planner**, select **OpenCode Go** and `deepseek-v4.1-flash` or `kimi-k3`, then save and activate. The picker and check are local. They do not establish subscription entitlement.
2. In **Studio**, choose a requirement and 1–8 acceptance criteria. **Preview provider input locally** shows the exact generated prompt and its SHA-256 for an exact grant. Only bounded excerpts of the selected artifacts go to the model. No chat history, unrelated notes, or other project files are included. Previewing never queues a request.
3. Request the live plan explicitly. Review the staged statement, its source revisions and the `verifies` relationships before applying. **Apply proposal** changes the draft. **Approve specification** freezes a revision; compilation operates on the approved snapshot. If the selected source or configuration changed, refresh and review a new proposal.
4. Use **Chat with Pi → Ask Pi** without switching profiles. A canvas suggestion opens a local preview; **Authorize and send via Pi** uses your own permissions and the reviewed revision. If a send fails, reload its status before deliberately sending again.

Studio pauses live planning **status checks** while its tab is hidden; bring the tab to the foreground to see the latest status without sending the plan again.

### Default install: no grant, no broker

A normal self-hosted install starts on the local planner and never asks anyone for a key, a grant, a preflight or a broker. `infra/opencode-go/run.sh start NAME PORT IMAGE` (no grant id) creates the API and the deterministic Pi worker only: no selector volume, no generation volume, no Go containers. In Workspace settings the provider list shows the local test planners, and OpenCode Go is absent rather than listed with provisioning instructions.

### Opt in to OpenCode Go

OpenCode Go is an operator decision, made once per installation:

1. Start a new installation with a grant id: `run.sh start NAME PORT IMAGE GRANT_ID`.
2. Open Workspace settings. The catalog now offers OpenCode Go and its two supported model IDs. Save, check and activate the model you intend to use. At this point the account is not verified and settings have not sent a request.
3. Bind a grant to that model, workspace, actor and settings revision. Provision the protected key and grant files, run `run.sh preflight NAME KEY GRANT`, then `run.sh attach NAME KEY GRANT` ([details](../infra/opencode-go/README.md)). The broker checks the binding on dispatch.

An installation started without a grant id refuses `attach` with a plain message instead of a selector error, so there is no half-enabled state. Turning Go off again is a new installation, not a toggle: the receipt ledger and the generations stay with the installation that created them.

### Author a graph from chat

With Go active and an authorized grant, open **Chat with Pi** as the owner. Describe the work, for example: “Design a code review workflow. Include intake, reviewer assignment, checks and final review. Show which packages can start together.” You can start with an empty project. To work on existing artifacts, select the ones Pi may reference. The provider input preview lets you inspect what will be sent and obtain its digest for an exact grant.

1. Choose **Plan with Pi**. Review the proposed artifacts and the endpoints of each relationship. The graph is still unchanged. If the batch is wrong, reject it with a reason; a correction requires another explicit planning turn.
2. Choose **Apply plan** to add the whole reviewed batch to the draft. Open the Project map to inspect its dependencies. If the graph or selection changed since review, request and review a fresh plan rather than retrying the old apply.

Those two actions author the **draft**. To release work, approve the specification, compile the approved revision and release an eligible wave as usual. Use **Ask Pi** instead when you want a conversational answer.

For a multi-package plan, describe the intended dependencies and which packages can start together. Each new acceptance criterion must verify a requirement; each new package must implement one. When extending an existing requirement, select it so Pi can use its actual ID. If the answer reaches its output limit, no partial plan is staged. Ask for a smaller slice or review the grant limit. For a graph-rule failure, **Copy correction into draft** adds the rule and, when available, the operation number to the composer. Review the description and context before pressing **Plan with Pi** again; copying a correction makes no request.

### Historical Anthropic A04 proposal (not selectable)

Requested provider: **Anthropic**, exact model **`claude-haiku-4-5-20251001`**, fixed `POST https://api.anthropic.com/v1/messages`. Pi AI 1.7.0's installed `anthropicProvider().getModels()` lists that dated ID with `api: anthropic-messages`. That offline compatibility check neither verifies account entitlement nor authorizes traffic.

For one disposable test, approve one synthetic requirement, criterion and optional note, provider account/region and retention policy, the current contracted rate card, and **USD $0.02 maximum total**. Proposed envelope: one owner-triggered invocation, at most two provider requests (the second may follow the selected-context tool), 2,048 input and 512 output tokens per request, 30 seconds overall, no caching, retries, redirects, discovery or fallback. A one-use, project-restricted API key would be provisioned **out of band** as a read-only file mounted only into a separately reviewed provider broker, never pasted into chat or this test UI.

Approval alone will not enable a live request. It also requires a fixed-destination broker, enforceable pre-dispatch input/token/currency bounds against the approved rates, verified usage for every token category, and conservative settlement after cancellation or loss. If the broker cannot bound all chargeable input or attest model/usage, do not send. The deterministic budget counts test output tokens; it is not a monetary wallet or live provider proof.
