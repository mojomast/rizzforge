# Architecture and operations

The initial architecture is a TypeScript modular application with React UI, a separately constrained Pi worker, PostgreSQL and a Go Tailcat gateway/companion. REST and PostgreSQL keep the core insulated from transport and harness churn. F0 validates the single-image packaging. F1 validates Tailcat. Paths and numeric thresholds are proposed defaults. [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) · [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)

```mermaid
flowchart LR
  L[Owner local setup] --> API
  C[Participant companion] --> T[Tailcat gateways]
  T --> API[Web and API]
  H[Hosted HTTPS ingress] --> API
  API --> DB[(PostgreSQL)]
  API --> A[(Private artifacts)]
  DB --> W[Durable workers]
  W --> P[Restricted Pi worker]
  W --> G[GitHub integration]
  W --> API
```

## Authority and placement

| Boundary | Owns | Durable facts |
| --- | --- | --- |
| Identity and access | Workspaces, memberships, projects, principals, devices, credentials and scoped grants | Identity state, expiry, revocation and audit |
| Studio | Rooms, messages, workshop templates, draft documents, canvas projections and proposals | Semantic artifact versions, CRDT updates and snapshots |
| Specifications | Requirements, revisions, source and verification links | Approved revision snapshot, digest and approvers |
| Planning and board | Plan DAG, batch compilation, card and attempt lifecycles | Frozen input/output, leases, reservations, artifact references |
| Mission Control | Decisions, authorization windows, merge intents and policy versions | Answers, exact allow conditions and append-only transitions |
| Integrations | GitHub mapping, polling and reconciliation, Pi provider adapter, deployment transport | Provider IDs, cursors, delivery receipts and usage |
| Workers | Durable asynchronous effects and timers | Job attempts, scheduling and reconciliation evidence |

Tables carry workspace ID and, where applicable, project ID. Use composite foreign keys for scoped entities, unique indexes backing idempotency and transactional state changes under contention. Application authorization runs before data access. PostgreSQL RLS adds defense in depth on tenant tables. Use a non-owner runtime role without BYPASSRLS, FORCE where applicable and transaction-local context with pool reuse tests. Admin migration and backup roles use separate credentials. Artifact storage paths are opaque, authorization precedes download, content types are allowlisted and attachment keys are scoped. Restrict attachment count and size, scan for unsafe content when supported, and serve untrusted files as downloads. Treat logs, markdown, provider payloads, skill instructions and model results as untrusted data.

Every accepted mutation validates actor and revision, writes domain state plus event and audit in one transaction, then acknowledges. Local job claims use row locks or conditional updates. Persist external intent before execution, assign a stable deduplication key, verify provider results, and reconcile ambiguous writes before retrying. Audit records include tenant, actor/type, action, target, outcome, effective policy and a correlation ID. Restrict audit export and redact before persistence. Ordinary runtime roles cannot update or delete audit records. A durable cursor is based on committed publication order. Assign per-project event sequence from a locked counter in the same commit as the event, or prove equivalent ordering where a slower commit cannot be skipped. At-least-once consumers dedupe and reconcile projections. [PostgreSQL locking clauses](https://www.postgresql.org/docs/current/sql-select.html)

## Access rules

Owner controls membership, roles, tenant policies and settings. Project directors can approve project artifacts, release batches, resolve routed decisions and authorize merges only with the matching project grants. Contributors edit drafts and submit suggestions. Reviewers can provide review evidence under explicit assignment. Observers read assigned artifacts. Agents have declared capability and explicit scopes for reads, comments, proposals, claims or reviews, bounded by project policy. Pi has scoped planner privileges. Merge execution uses a distinct service identity. Network admission never grants any application role. All long-lived streams periodically check live actor and device state and close on revocation. Use deny-by-default checks on REST, WebSocket sync, SSE fanout, downloads, job dispatch and credential issuance.

Threat model includes stolen invites and credentials, local cross-origin requests, compromised clients, prompt injection from artifacts, cross-tenant references, malicious assets, fake checks, stale approvals and unexpected provider behavior. Trust role and approval records from their authoritative store. Use strict request schemas, body and resource limits, safe Markdown, origin and Host rules, secret redaction, log injection protection and restrictive service egress. Research adapters use allowlisted providers or a restricted fetch service that checks resolved destinations and redirects and rejects non-public addresses. Release checks include dependency review, lockfile integrity, SBOM, third-party license inventory and signed release artifacts. The app license remains undecided. [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/)

## Deployment and lifecycle

Self-hosted packaging target is an immutable image with persistent PostgreSQL and workspace storage under /data, supervised process failure handling, non-root runtime services, volumes with explicit permissions, graceful stop and distinct liveness/readiness. Proposed shared Docker fixture uses an app-owned writable volume and publishes the owner UI through host loopback only. A separately managed database is an optional production profile. Stop and ship evidence before replacing the embedded database if F0 cannot demonstrate recovery. Persist DB, artifact manifest, cryptographic server identity, encrypted provider credentials and versioned configuration. Keep encryption material recoverable through a separate protected operating procedure. Backup consistently across records and artifacts and test encrypted restore in a disposable instance.

Upgrade by backing up, checking available space and supported schema versions, then applying migrations with exclusive migration ownership. Use expandable/backfillable schema changes where versions overlap, and document irreversible steps and restore/forward repair. Restore into a quarantined instance with GitHub effects and sessions disabled until identity, policies and outstanding intents are reconciled. Recovery needs an explicit choice to preserve or rotate network identity. Never run two live instances with the same Tailcat server identity without proven behavior.

SaaS uses the same project and agent contracts, managed PostgreSQL, object storage, secrets management, TLS ingress, per-tenant rate limits, tenant-aware jobs and billing boundaries. On provision, assign tenant ID, identity, data region and quotas. Entitlements gate optional features and usage before work is accepted. Usage records carry a stable source ID and approved billing dimension. Reconcile provider subscriptions from verified events and periodic reads. Deduplicate events, tolerate reordering and use the latest verified provider state. Add tenant export, deletion and retention, credential rotation, backups, restore drills and incident playbooks. Publish terms, data processing and regional choices before selling service. [Stripe webhook behavior](https://docs.stripe.com/webhooks)

## Observability and proposed quality budgets

Track outbox lag, reconnect rates, collaboration backlog, lease expiry, DLQ jobs, pending external intents, GitHub rate limits, approval delay, model usage and tenant limit hits. Metrics use bounded labels and exclude sensitive values. F0 records the reference host and load fixture. Proposed self-hosted target on 4 vCPU and 8 GiB is p95 interactive API latency under 500 ms excluding providers with 20 simultaneous users, 10 active agents and 1,000 card records. Measure draft fanout under 1 second for healthy colocated clients. Report direct and relayed results separately. Proposed backup targets are 24 hours RPO and 2 hours RTO under the reference dataset. Measure restore end to end before accepting either target.
