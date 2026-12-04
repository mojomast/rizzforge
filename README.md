# rizzforge

rizzforge is for teams that plan software with people and coding agents. Start with a shared canvas, turn an idea into a specification, then release work in dependency order. When an agent needs a decision, it can save its place and hand the question back to a person.

![Studio displaying the Night garden semantic canvas, gap-routed dependency edges, keyboard-operable relationship table, artifact inspector and Pi proposal queue](docs/screenshots/studio.png)
*Studio in the running self-hosted app: semantic canvas, recorded relationships, contextual inspector with history and collaborative draft links, and the deterministic Pi fixture queue. Night garden is an opt-in synthetic project.*

**Status: self-hosted development preview, built from source.** The workspace, database, authorization, specification approval and board run locally. Try Pi proposals with a deterministic fixture or connect OpenCode Go for a source-linked draft. The GitHub review shown below is illustrative; real GitHub merge dispatch is disabled. There is no published release image or hosted service. [Test results and release gates →](docs/status.md)

## Try it without a key

A fresh workspace starts in **Local demo**. Chat, interviews and canvas review work immediately, without an account or API key. The launcher also starts an isolated worker for the optional deterministic test profiles. [Contributor Studio](docs/contributor-studio-quickstart.md) and [Pi planner](docs/pi-planner-quickstart.md) use this same installation.

You need Linux/amd64, Git, Bash, curl, Docker with Linux containers, a modern browser, and a free local port 7432. The build downloads pinned base images and locked packages. Use Engine 28+ on a shared network for [loopback publishing](https://docs.docker.com/engine/network/port-publishing/). Use new container and volume names on first run.

```sh
git clone https://github.com/mojomast/rizzforge.git
cd rizzforge
docker build --target production -t rizzforge:local .
bash infra/opencode-go/run.sh start rizzforge-preview 7432 rizzforge:local
```

Open **<http://127.0.0.1:7432/setup>**. When the setup form is ready, retrieve the one-time credential privately with `docker exec rizzforge-preview cat /data/setup-token`; enter it **in the form**, choose your display name and name the first project. Never paste a credential into an agent prompt, screenshot or log. Stop with `bash infra/opencode-go/run.sh stop rizzforge-preview` and resume with `bash infra/opencode-go/run.sh resume rizzforge-preview`; named volumes preserve state. If you originally used `infra/pi-test/run.sh`, continue using that launcher for that installation. Use a separate browser profile for each workspace: ports do not isolate cookies. For a remote Docker host, use the [authorized SSH forward and recovery guide](infra/README.md).

Leave the default **Local demo** selected. Open **Chat with Pi → Ask Pi**, enter `add note: First contribution`, then send. Choose **Review canvas suggestion**: the preview leaves the canvas unchanged. Confirm the edit, then open **Sketch** to see the note. Under **Design interview**, ask a question for the team. Use [the fresh contributor profile steps](docs/contributor-studio-quickstart.md) to invite someone on this computer and see their attributed answer. For deterministic specification proposals, **Load Night garden demo** and follow the [Atlas planner walkthrough](docs/pi-planner-quickstart.md).

## Connect OpenCode Go

OpenCode Go is absent from the default installation. To use it, start a fresh installation with `infra/opencode-go/run.sh start NAME PORT IMAGE GRANT_ID`. Under **Workspace settings → Pi planner → New profile**, choose **OpenCode Go** and the model you intend to authorize: `deepseek-v4.1-flash` or `kimi-k3`. **Save profile → Activate profile**. These steps make no provider calls. The picker lists supported models; only the model bound in the broker grant can be used.

Follow the [operator walkthrough](infra/opencode-go/README.md) to provision the broker privately. The default grant covers one exact prompt; choosing a broader grant also requires an explicit cumulative allowance. Verify the dedicated account’s billing controls, including **Extra Usage off**.

In **Chat with Pi**, describe a project and choose **Plan with Pi** to request a graph from the selected Go model. Review its artifacts and relationships, then choose **Apply plan** to write the batch to the draft. **Ask Pi** remains conversational. For a single requirement, use the existing Studio planning form. Approve the specification separately before compiling it. [Chat graph walkthrough](docs/pi-planner-quickstart.md#author-a-graph-from-chat) · [Studio planning](docs/pi-planner-quickstart.md#plan-and-chat-with-opencode-go) · [operator-reported live Studio planning and rotation](docs/proofs/managed-v2-live-planning-2026-12-03.md).

## Invite a remote contributor

Remote access uses a separate opt-in Docker host profile. Follow the [operator host guide](docs/contributor-docker-host.md), then have each participant [build and verify the Linux/amd64 companion](docs/contributor-private-join.md). Tailcat uses Tailscale's hosted relays by default and needs no Tailscale account. A private loopback relay is available for offline rehearsal. Verify fingerprints independently, deliver one-time credentials privately, and enroll humans and agents separately.

**Verification:** a human browser and a separate agent used the hosted relay on **one Linux host**. A physical two-host run is still outstanding. [Transport and release status](docs/status.md)

## Try one project

1. **Plan as a human.** In an empty project choose **Create first artifact** to author your own requirements, acceptance criteria, work packages and typed relationships directly in **Studio**, or choose **Load Night garden demo** to explore a connected example. Select any artifact to edit it, open its collaborative draft, compare snapshot history or request a deterministic Pi fixture proposal. Approve the baseline in **Specification**. **Plan & board** shows which packages can run in parallel, why a later wave is blocked and who or what can unblock it.
2. **Invite people and agents separately.** Open **People & devices** in the workspace rail. Share the non-secret welcome packet and verify the instance fingerprint out of band. Use separate **Invite person (Browser)** and **Invite agent (CLI)** flows so every actor has explicit scope, expiry and independent revocation without exposing credentials. Follow the [browser and agent onboarding walkthrough](docs/onboarding.md) to verify fingerprints and activate each device.
3. **Supervise in Mission Control.** **Mission Control** unifies the decision inbox, exact-head local reviews, bounded work windows and handover reports under one operational mode bar. No rizzstack installation is required for coding agents: use the [REST client walkthrough](docs/client.md) to check `whoami`, read the briefing, claim ready cards, park on blocking decisions and submit exact-head evidence. The [portable skill](agent-skill/rizzforge/SKILL.md) explains the handoff.

![People and devices view showing the non-secret welcome packet, separate human browser and agent CLI invitation flows with granted scope, and active enrolled devices](docs/screenshots/onboarding.png)
*Separate human and agent enrollment in People & devices. One-time invitation proofs and receipts are delivered privately once and never displayed in lists.*

![Plan and board displaying parallel Wave 1 release eligibility alongside Wave 2 blocker explanations and copyable plan and specification digests](docs/screenshots/plan.png)
*Wave 1 packages can run in parallel; Wave 2 explains which prerequisites and wave settlements are required before release.*

![Mission Control showing the operational mode bar, unified navigation tabs, a parked-card decision ordered from decision through affected work, options, evidence and consequences, and an illustrative review panel](docs/screenshots/mission-control.png)
*Actionable Mission Control state with a real parked-card decision on the left and illustrative review context on the right. Local review acceptance, GitHub merge authorization and provider-confirmed merge stay distinct; the merge broker remains disabled.*

## Read next

| Guide | What you'll find |
| --- | --- |
| [UI research-to-design record](docs/research/ui-redesign.md) | Baseline walkthrough, control-surface comparisons, primary source mapping and backend dependencies |
| [Architecture and trust boundaries](docs/architecture.md) | Authority, data flow and the intended deployment model |
| [Security, backup and recovery](infra/README.md) | Private access, cold backup, quarantined restore and upgrade precautions |
| [Contributor setup](docs/development.md) · [contracts](contracts/README.md) | Local tests, the public API and event semantics |
| [Build handoff](docs/coordination.md) · [release status](docs/status.md) | Integrated lanes, evidence and remaining work |
| [Product specification](docs/product.md) · [acceptance matrix](docs/acceptance.md) | Requirements for the full product, including unshipped features |
