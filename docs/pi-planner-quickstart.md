# Try Workspace settings → Pi planner

This development preview runs the pinned Pi Agent with a deterministic model in a separate networkless Docker container. No provider account, key, or paid test is needed. The older Studio demo is a separate selection.

### Start a fresh workspace

Follow the [canonical clean-checkout guide](../README.md#try-it-without-a-key), then open **http://127.0.0.1:7432/setup**. Enter the setup token, your owner name and a project name. Use a separate browser profile if you already have a rizzforge workspace on loopback: cookies are scoped to hosts, not ports. If the port/name is in use, pick an unused pair and adjust the URL. The launcher refuses existing container and volume names. No existing workspace needs to be stopped, migrated, or deleted.

1. Open **Workspace settings → Pi planner**. Under **Saved profile**, choose **New profile**. Select **Atlas (test)** and model `atlas-small-v1`. Leave **Credential action** unchanged, choose **Save profile**, then **Activate profile**. **Check profile** is a separate, optional local check and does not generate a proposal. Don't enter a real provider key into a test connection.
2. In **Studio**, create a requirement (e.g. “Preserve edits when reconnecting”) and an acceptance criterion (“An offline note reappears after reconnect”). Optionally add a source note. Under **Queue Pi invocation**, select those records, enter a **Planner prompt**, and choose **Queue invocation**. In the **Pi proposal queue**, inspect the exact model, links to sources and suggested change.
3. Choose **Apply proposal** and confirm. Open **Specification** and approve that revision. Under **Approved snapshot history**, use **Download snapshot JSON** and **Inspect snapshot** on that digest. Later draft edits do not rewrite the approved copy.
4. Create another connection for `atlas-precise-v1` or **Cedar (test)** and activate it. Reload or restart the workspace. Request another proposal: the new invocation shows the new model, and prior invocations retain their original model and revisions.

Keep both data and keys between sessions:

```sh
bash infra/pi-test/run.sh stop rizzforge-preview
bash infra/pi-test/run.sh resume rizzforge-preview
```

The launcher creates distinctly named `-data`, `-socket` and `-key` volumes. Default database backups exclude the separately generated credential-encryption key. Preserve that key volume separately if using write-only credentials; a DB restore by itself must not silently revive the binding. The worker has only the socket, a read-only filesystem, and no provider credentials or network. The API and its local DB remain the trusted preview deployment. Do not publish this preview on a public interface.

**Browser evidence:** [active Go settings](screenshots/go-preview-settings.png) · [Go unavailable without a grant](screenshots/go-preview-missing-grant.png) · [test model settings](screenshots/pi-settings.png) · [source-linked proposal](screenshots/pi-proposal.png) · [owner and contributor Chromium runs](proofs/go-preview-browser.md).

### Connect OpenCode Go for chat

In **Workspace settings → Pi planner**, select **New profile → OpenCode Go → kimi-k3 → Save profile → Activate profile**. The picker and local check do not transmit the prompt, verify entitlement, or consume allowance. The selection survives restart. Go runs only when an authorized human explicitly sends **Ask Pi** outside an interview. Specification proposals continue to use the demo or an active deterministic test profile. To prepare a dedicated installation and provision the one-use grant and key privately, see [the broker operator walkthrough](../infra/opencode-go/README.md). Check the [verification status](status.md) before enabling it.

### Historical Anthropic A04 proposal (not selectable)

Requested provider: **Anthropic**, exact model **`claude-haiku-4-5-20251001`**, fixed `POST https://api.anthropic.com/v1/messages`. Pi AI 1.7.0's installed `anthropicProvider().getModels()` lists that dated ID with `api: anthropic-messages`. That offline compatibility check neither verifies account entitlement nor authorizes traffic.

For one disposable test, approve one synthetic requirement, criterion and optional note, provider account/region and retention policy, the current contracted rate card, and **USD $0.02 maximum total**. Proposed envelope: one owner-triggered invocation, at most two provider requests (the second may follow the selected-context tool), 2,048 input and 512 output tokens per request, 30 seconds overall, no caching, retries, redirects, discovery or fallback. A one-use, project-restricted API key would be provisioned **out of band** as a read-only file mounted only into a separately reviewed provider broker, never pasted into chat or this test UI.

Approval alone will not enable a live request. It also requires a fixed-destination broker, enforceable pre-dispatch input/token/currency bounds against the approved rates, verified usage for every token category, and conservative settlement after cancellation or loss. If the broker cannot bound all chargeable input or attest model/usage, do not send. The deterministic budget counts test output tokens; it is not a monetary wallet or live provider proof.
