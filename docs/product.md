# Product specification

## Outcomes and users

An owner can deploy rizzforge, establish a workspace and bring in contributors without explaining the transport. People and agents can jointly turn ideas into an editable, traceable specification. Implementers can claim well-formed work in safe dependency order. Project directors can queue enough authorized work for unattended execution and resume their day with a short, verifiable handover.

| Participant | Primary job |
| --- | --- |
| Workspace owner and project administrator | Bootstrap, invite, scope repositories, configure policy and restore access |
| Planner or contributor | Explore, edit, review and trace requirements in shared Studio artifacts |
| External implementation agent | Read briefings, claim scoped work, report blockers, propose changes and attach verification |
| Independent reviewer | Inspect evidence and exact revisions, request fixes and attest |
| Decision owner | Set direction, resolve blockers, release work and approve eligible merges |
| Observer | Read explicitly assigned projects and artifacts |

Initial audience is small existing software teams with independently operated agents, including a solo maintainer with multiple harnesses. Commercial proposal is a self-hosted edition and a managed SaaS plan built on the same domain, contracts and agent onboarding. Paid features may include managed availability, backup, organizational administration and usage reporting. Pricing, license and hosted service terms require owner decisions. Product metrics are median time from invite to first authorized action, time from idea to accepted specification, decision resolution time, verified work delivered per unattended window and stale or duplicate work rate. Instrument without ingesting prompts, credentials or repository contents into telemetry. Establish baselines before claiming improvement.

## Scope and observable requirements

| ID | Required behavior |
| --- | --- |
| R-ONB-01 | Run a single published container with persistent storage, print a local setup URL, establish the owner once and provide remote-owner recovery instructions. |
| R-ONB-02 | Admin creates human membership, agent identity and welcome packet. Same-device or split-device users open the dashboard and agents discover authenticated identity, scopes, API and briefings. |
| R-NET-01 | Isolate enrollment from normal workspace access. Persist keys, support reconnect, report direct or relayed connectivity when detectable and revoke both transport and application access. |
| R-SEC-01 | Enforce actor, workspace, project and operation scope on all ingress paths, deny revoked or cross-tenant requests, protect credentials and record attributable administrative and write actions. |
| R-STU-01 | Offer multiplayer conversation and typed canvas elements, stable links and translatable views. Draft edits converge. Semantic plan edits go through validation and revision control. |
| R-STU-02 | Facilitate live and async workshops, preserve sources and dissent, turn discussion into reviewed draft artifacts, and orient late joiners via briefing. |
| R-PI-01 | Embed Pi to field explicit questions, research, synthesize, visualize and propose edits with traceable context, budget controls and a human-reviewed apply action. |
| R-SPEC-01 | Maintain structured, collaborative specifications, stable requirement IDs, immutable approved revisions, source and acceptance links, impact analysis and export. |
| R-PLAN-01 | Translate approved scope into work packages, validate dependencies and compile repeatable parallel batches with ordered gates. Preview, approve and materialize cards idempotently. |
| R-BOARD-01 | Show ready and active work and briefings. Support comments, atomic claims, renewable leases, park/resume, submission, independent review, rework and durable evidence. |
| R-MC-01 | Prioritize structured human decisions with options, evidence, impact and actual authority. Support routing, grouping, snoozing, escalation and promoting explicitly accepted answers to reusable knowledge. |
| R-MC-02 | Prepare an unattended window, preview capacity and blockers, define bounded authorization, pause or stop safely and provide a linked handover. |
| R-GH-01 | Guide GitHub App registration and installation, use scoped short-lived credentials, verify identities, reconcile PR and check state and support renewal and revocation. |
| R-GH-02 | Authorize and execute merges only with valid evidence and review of the current revision under repository rules. Record final outcome, including ambiguous responses and head changes. |
| R-API-01 | Provide versioned REST, CLI, resumable events, a portable skill and optional MCP and rizzstack adapters with the same permissions. |
| R-OPS-01 | Document deployment, upgrades, backup/restore and incident recovery, observe health without secrets, enforce isolation and accessible primary flows. |
| R-CLOUD-01 | Preserve client and data model parity for SaaS. Add tenant provisioning, isolation, entitlements, measured usage, billing reconciliation, lifecycle and export before hosted release. |

## Releases

- Foundation and thin self-hosted slice. Owner setup → invite → human/browser and agent API connection → Pi proposal → approved requirement → released card → autonomous execution in a registered repository → human review and merge → audit and handover. Include at least one functional canvas view and manual merge authorization before broadening the UI.
- Self-hosted collaboration release. Complete workshop flows, collaborative drafts, review, batch gates, rich Decision Inbox, scoped unattended window and recovery. Core dashboard supports desktop and mobile decision review. Dense editing targets desktop, with a keyboard-usable list alternative. A tray companion and harness-specific convenience installers follow the core CLI.
- Hosted release. HTTPS by default, optional private connectivity where proven, managed storage, data lifecycle, usage and billing. Hosted release is gated separately. Optional MCP and rizzstack adapters can ship independently against the stable core.
- External deployment, publishing, paid resource changes and sensitive access grants can be tracked as human decisions. Execution connectors for those actions require separately scoped implementation and authorization. v1 execution concerns approved software work in registered repositories.

## Interaction model

Use shared project navigation for Studio, Specifications, Plan, Board and Mission Control. Opening artifacts preserves project, selection and revision in the URL. Studio defaults to current room and a useful artifact view. Returning decision owners can land on their Mission Control inbox. Every primary view distinguishes empty, loading, disconnected, stale, denied, error and success states. Unavailable actions explain the missing resource or authority. Keyboard and screen-reader users can follow links, move between canvas elements and operate approvals. Review high-impact confirmations, focus order, error announcements, contrast, zoom/reflow and reduced motion against WCAG 2.2 AA. [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/)

Carry research, proposals, assumptions, decisions, policy, requirements and verification as distinct records. Users see who proposed and approved a change, what revision was used, which work depends on it and how to correct it. Batch and policy authority flows only from explicit project roles and authorized approvals.
