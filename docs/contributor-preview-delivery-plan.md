# Contributor preview delivery and verification

**Goal:** Give the owner a build they can hand to a first-time contributor. The contributor opens the project, chats with Pi, answers a guided question, and sees how an answer becomes part of a draft. They can join privately from a second machine through Tailcat. Their workflow should require project intent and answers, with operational settings handled by the owner.

Baseline: [draft PR #4](https://github.com/mojomast/rizzforge/pull/4) at `fc732b6bd823fd5def5d3580fc78a3b4ee35d214`, including the combined Studio and the deterministic provider/model settings. GitHub’s standard push and PR CI passed at that exact SHA. [Push CI](https://github.com/mojomast/rizzforge/actions/runs/47013947482) · [PR CI](https://github.com/mojomast/rizzforge/actions/runs/47013955609) · [browser evidence](https://github.com/mojomast/rizzforge/pull/4#issuecomment-7364691321)

| Read | Owns |
| --- | --- |
| [Pi chat and interviews](pi-chat-interviews-plan.md) | Participant UX, package selection and fit check, shared thread protocol, workflows and typed outputs |
| [Tailcat onboarding](tailcat-contributor-plan.md) | Owner invitations, companion, browser/API forwarding, identity and lifecycle |
| [Studio graph and canvas](graph-canvas-plan.md) | MIT package selection, Pi command parity, deterministic project-state projection and acceptance |
| [Existing Pi contract](../contracts/pi-settings.md) · [backend handoff](backend-handoff.md) | Current provider/test jobs, browser scopes and event recovery |
| [Product requirements](product.md) · [release and acceptance](acceptance.md) | Product boundaries and gates |

## Milestones

1. **Local contributor preview.** Start the same production Docker app and its deterministic Pi worker. Use the owner quickstart, then invite a contributor into a separate browser session. The contributor can post, ask Pi, answer a design interview or clarify an unrelated decision, and review the recap without opening settings. The owner can stage and review an actionable proposal. Works from a fresh project and after upgrading existing PR #4 data.
2. **Private contributor preview.** Enable the optional Tailcat host profile and use the packaged companion. A user on the second host opens the same browser workflow through the tunnel. An independently enrolled coding agent uses the project API and existing client. Restart, relay loss, recovery and revocation have measured tests. With only one available host, deliver the shipped fixture harness and record real two-host proof as blocked.
3. **Separate live and distribution gates.** Run live Pi only after exact provider, model, data, egress, credential binding and enforceable spend approvals under the existing [live run criteria](proofs/pi-live-readiness.md). Proving the chat with a deterministic transport is sufficient for local hands-on testing. Remote preview proof is independent of a live model and GitHub Apps. Production merge dispatch and publication remain outside this slice.

## Requirements and planned evidence

| Requirement | User-visible result | Ticket / check |
| --- | --- | --- |
| CHAT-01 (R-STU-01, R-PI-01) | Contributor has a proper shared chat with a familiar composer, attribution, source links, reply/cancel status and reconnect. | C0, C1–C3 / V1, V2 |
| CHAT-02 (R-STU-02, R-SPEC-01) | A durable design or decision interview collects attributed answers, continues with reviewed input, and makes a correctable recap and actionable proposal. | C1–C3 / V1, V2, V3 |
| CHAT-03 (R-PI-01, R-SEC-01) | Existing provider/model settings and budgets remain authoritative, with scoped data, safe proposals and no queued work spending during human waits. | C1, C2 / V2, V3 |
| NET-01 (R-ONB-02, R-NET-01) | Owner invite produces a usable private workspace on the contributor’s machine; separately enrolled agent can call the expected API. | N1, N2 / V4, V6 |
| NET-02 (R-NET-01, R-SEC-01, R-API-01) | Restricted discovery, scoped writes and read/stream forwarding survive reconnect and deny unauthorized or revoked sessions. | N1–N3 / V4–V6 |
| QA-01 (R-OPS-01, R-STU-02) | Fresh and existing deployments are testable from the README, with useful UI and honest verification boundaries. | Q1 / V1–V7 |

## Implementation tickets

Start **C0**, **N0**, and [**G0**](graph-canvas-plan.md#tickets-and-proof) in parallel. Coordinate the chat and canvas build boundary and shared context IDs. Run G1–G4 as a Studio workstream with its own proof while chat and transport proceed. Lead owns shared contracts, server entry point, migrations, build and notices, production launcher and any global UI changes. Freeze interface fixtures so component work can proceed early. Use separate worktrees. A ticket can start when its required fixture/input is available and may integrate only after its dependent boundary passes. Keep new code separate from the plan branch.

| Ticket | Inputs and owned boundary | Deliverables and verification |
| --- | --- | --- |
| C0 · Chat package and protocol | Lead + focused Sol feasibility; read [chat design](pi-chat-interviews-plan.md), [existing UI study](research/ui-redesign.md), Pi settings contract and package docs. Own the proposed internals and new build boundary. | Pinned assistant-ui spike through shipped CSP, package evidence, fixtures for timestamp/author, reply, question, recap, conflict and reconnect, and compact mocked journey. ChatScope fallback if fit fails. |
| N0 · Transport seam | Lead + Go/backend Sol; inspect [transport plan](tailcat-contributor-plan.md), F1/T02 and current app session/origin controls. Own narrow ingress, attester and current API integration decision. | Record admission, loopback cookie/origin, route allowlist, security and operator setup decisions. Provide direct and private-relay fixtures and route/interface contracts for N1/N2. |
| C1 · Durable chats/interviews | Sol; C0 contracts and existing project authorization/mutations. Own chat router, migrations and transcript/answer state. | Project-scoped linear conversation, immutable attribution, write receipts, question state transitions, scoped recovery and bounded event invalidation. DB tests race concurrent edits and advancement. |
| C2 · Pi orchestration | Sol; C0 reply/recap/typed apply contract, C1 storage fixture and existing worker policy. Own job adapter, typed outputs/validation, source links and staging. | Durable explicit work, no inference while waiting, cancellation/fencing, compatibility with current demo and configured deterministic Pi. Record delegated spending as unavailable until explicitly authorized and enforced. |
| C3 · Contributor experience | Sol or frontend owner; C0 adapter and contract fixture. Own chat island and contributor Studio/invite landing. | Shipped chat component, one-question UI, simple audience/help cues, plain-text rendering, recap review and safe proposal link. Terra verifies focus, reading order, live state and new user walkthrough. |
| N1 · Enroll and bind | Sol; N0 scope, [current enrollment](onboarding.md) and candidate tools. Own narrow enrollment bridge, durable identity binding/revoke operations and companion join/pair flow. | Operator and owner UX for a protected invite path with genuine activation. Test duplicate/expired/wrong-device invites, bounded recovery, tombstones, two distinct principals and protected material. |
| N2 · Workspace access | Sol; N0 and N1 fixtures, [transport plan](tailcat-contributor-plan.md). Own work gateway, attested ingress, allowlist and browser/API/SSE forwarding. | Shipped browser session/CSRF and agent bearer path, functional chat writes, bound stream recovery, no setup/admin leak, direct and relay integration tests. |
| N3 · Packaging and operations | Sol with Terra; shipped N1/N2. Own optional Docker profile, verified companion, protected config, restart/relay/revocation harness. | Exact Linux support matrix and fixture evidence. Prepare two-host run from the existing operator plan and run only on explicitly authorized resources. Continue local product integration while access is pending. |
| Q1 · Integrated preview | Lead integrates; Terra exercises the assembled production path. Starts fixture work during C1–C3/N1–N3. | User-ready owner/contributor quickstart, screenshots with synthetic data, artifact/commit IDs, exact Linux build/test commands and evidence matrix. Real provider/host/signer checks receive separate verdicts. |

## Planned acceptance through the shipped app

| Check | Scenario and required observation |
| --- | --- |
| V1 · First contribution | From a fresh volume invite a person. Without owner guidance once signed in, they find Chat with Pi or the next question, send a nonbillable team message, explicitly ask Pi, and answer and resume an interview. Repeat on narrow and wide screens. Test keyboard, focus after errors, 200% zoom, reduced motion and screen-reader announcements. Run a short task walkthrough with available contributors and record actual hesitations or list the research as not run. |
| V2 · Shared state | Two distinct contributor sessions post simultaneously and see author attribution and server order. Reconnect, reload, restart and exercise cursor expiry. Replay one accepted write and verify a single message. Test simultaneous answer and advancement, stale question, and role revocation. Foreign project/tenant cannot read, post or subscribe. The browser preserves authorized unsent input and clears private content on loss of access. |
| V3 · Interview and Pi | Design interview and decision clarification persist question, answer and source IDs. Observe no model requests while waiting. Test skip/uncertainty, bounded follow-ups, recap corrections and separate human apply and approval. Reject stale answers or typed output, unsafe text/actions, canceled job publication, and disabled/exhausted budget. Confirm no external provider requests in the deterministic profile and that existing PR #4 settings, history and fixture proposals survive the upgrade. |
| V4 · Private enrollment | Owner issues invite; remote human and agent generate independent keys and receive different app roles. Enrollment access cannot reach workspace, admin, setup or private data. Verify 401/403, one-time redemption, spoofed metadata rejection, expired/replayed token, lost response, browser pairing, whoami scope and audit. |
| V5 · Transport and revocation | On authorized direct and forced private-relay paths, test real same-origin project writes, auth and CSRF denials, SSE history recovery, gateway/companion restart, relay outage and reconnect. Reject cross-session or foreign-tenant access. Revoke one device and observe active stream close within the five-second target and fresh access denied, including after restart. A sibling remains usable. Confirm operator/participant control separation. |
| V6 · Combined contributor journey | Machine A runs the shipped Docker profile; a person on machine B opens the companion’s loopback dashboard from a welcome packet, answers an interview question, and A sees it without reloading. Run a separate agent whoami and authorized project read/subscription. Confirm the recap can lead to a scoped reviewed proposal. Report exact topology, host roles and route/revocation evidence. Namespace tests exercise the route but do not confer distinct-host acceptance. |
| V7 · Evidence and handoff | Run standard Linux checks and actual browser suites from a clean checkout. Include dependency and notice records for packaged UI, safe screenshot of contributor onboarding, chat and recap, exact image and commit, fresh and upgrade steps, limits, and measured outcomes. Mark fixture, live, blocked and incomplete distinctly. |

Existing commands are `npm run check`, `npm run test:release -- --profile self-hosted`, and the [Pi preview quickstart](pi-planner-quickstart.md). Existing [browser proof](proofs/ui.md) and [candidate client proof](proofs/transport-candidate.md) describe the evidence patterns. Q1 adds reproducible project-local runners for this slice and verifies them. Standard CI is not evidence for browser runs it does not execute. Provide UI screenshots with synthetic names and data and no credentials, fingerprints or private endpoints.

## Open decisions

- **Q1 · Two hosts.** Need owner designation of distinct Linux test hosts/operators, private relay/forwarding endpoints and authority to interrupt or revoke test access. This blocks V6 on real machines only. Package and exercise the disposable local harness first.
- **Q2 · Trusted artifacts.** Signer and distribution remain owner decisions. Verify per-build candidates with documented fixture/public-key boundaries. Keep published support claims gated.
- **Q3 · Live Pi.** Keep existing paid-provider activation disabled until explicitly approved and bounded. The contributor preview can be used and tested first. Any later collaborator paid grant needs an explicit owner policy.

**First ready tickets:** C0, N0 and G0. Finish the integrated deterministic contributor experience before requesting infrastructure and spend decisions that it does not need.
