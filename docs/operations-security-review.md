# Defensive security and reliability review

Scope: Operations HTTP/API, identity/device credential path, CLI/device-auth package, SQL store/change log, extraction of untrusted GitHub content, private deployment and recovery.

## Controls verified

| Area | Control / result | Evidence |
| --- | --- | --- |
| Device-bound role authorization | Agent logical roles are stored in `ops_agent_role_bindings` per device credential; display names/GitHub logins never authorize. All agent operations endpoints require active binding (`role_binding_required`); requesting a different role returns `role_forbidden`. Revoking binding denies; revoking device invalidates token and renewal. | Unit tests (`candidate-scenarios`, `generalization`), live E2E (`pilot-e2e` checks: binding revoke denial, device revoke denial) |
| Read-only agent scope | Agent credentials are `observer` with `workspace:read` only; mutation endpoints are human owner/director only + CSRF. CLI/device-auth never dispatch/write GitHub/merge. | Identity/operations tests; live doctor `scopes:['workspace:read']` |
| Cross-workspace/project isolation | RLS/scope checks and route project/actor binding; cross-project requests fail. Sync worker has GET-only client. | Operations/http tests, identity tests, deployment config; no public listener |
| Credential file handling | Device private dir 0700, invite/receipt/token/device-key files 0600; CLI checks token mode; secrets not printed/logged; renewal via Ed25519 possession proof. | `device-auth` tests, live E2E modes/outputs checked; logs inspected without secrets |
| Credential expiry/revocation | Short-lived bearer renewed only with protected device key; revoked device cannot renew; initial/renewed tokens expire. | Live E2E forced invalid token auto-renewal and revocation denial; identity tests |
| Imported content safety | GitHub comments/docs are parsed as data; no JavaScript/eval/execution of imported text; prompt-injection text is never treated as instructions; UI renders via DOM text nodes (`textContent`-style helpers), no `innerHTML`. | Static scan (`grep innerHTML/eval` zero hits), extraction code review, `generalization.test.mjs` |
| Markdown/evidence safety | Server Markdown is deterministic text; JSON retains provenance/source URLs; URLs sanitized to GitHub/approved hosts; no credentials in responses/briefings. | `operations-agent-api`, evidence tests, live logs |
| Cursor durability / interruption | Initial briefing returns head cursor; change log durable in PostgreSQL; invalid/expired cursors return `resyncRequired` + snapshot cursor; CLI refreshes full snapshot before advancing; no-change returns same cursor; duplicate/out-of-order/restart safe. | `candidate-scenarios`, `historical-replay`, `generalization`, live E2E container restart/change no-change |
| GitHub API degradation | GET-only read client with conditional caching, bounded requests, rate-limit/error handling, required-source freshness/D14 visibility failures; partial sync never resolves findings falsely. | `github-read.test.mjs`, `drift-synthetic.test.mjs`, `lifecycle.test.mjs`, live worker logs D14 healthy |
| DB/container restart | Container restart preserves identity/device bindings/credentials/cursors; worker reconciles idempotently; E2E restart recovery passed. | Live E2E container restart check; snapshot/persist tests |
| Backup/restore | Scoped RLS-aware `pg_dump` and restore into fresh database verified (see access/backup doc); additive schema only; rollback image retained. Backup files kept outside git/chat. | `docs/operations-access-and-backup.md` |
| Incomplete evidence | Unknown/ambiguous states preserved (`unknown`, `ambiguous`, `insufficient_evidence`); no assumed answers; recorded approval not treated as authenticated owner authorization; private artifacts never release-ready. | `candidate-scenarios`, `generalization`, live briefing/readiness |
| Observation vs execution | RizzForge never writes RizzDAW/GitHub, merges, dispatches, assigns work or approves decisions. Human owner decisions remain explicit; agents advisory only. | Module boundary/get-only worker tests, docs, live read-only token mount |

## Live validation notes

- Tailnet proxy binds only `100.72.41.9:18084`; service listens loopback `127.0.0.1:18080`; no public exposure/Funnel changed.
- Temporary validation devices/sessions are deleted after validation; real owner device (`429bd442-…`) remains active; old revoked device retained as historical revocation record only.
- No credentials appear in service logs; `device-auth`/CLI diagnostics never print tokens or keys.
