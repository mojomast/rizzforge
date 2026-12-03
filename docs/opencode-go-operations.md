# Inspect a Go installation before rotation

From the trusted local Docker host, run `bash infra/opencode-go/run.sh show NAME` against a running managed installation. It reads the published selector, projects the selected grant's nonsecret binding **inside the broker**, and compares that binding with a read-only PostgreSQL snapshot of the active profile. It prints JSON; it does not open the Go key or perform a provider check.

- `issued` is the binding recorded at issuance. `current` identifies the eligible human, workspace/project, active Go model, and **current** `configRevision` and `profileRevision`. `bindingMatches` compares those fields only: it does not attest expiry, quota, billing controls, or entitlement.
- Before attaching a broker, pass the intended scope explicitly: `bash infra/opencode-go/run.sh show NAME WORKSPACE_ID PROJECT_ID ACTOR_ID`. Use the IDs from the owner's local session or the participant's verified enrollment. `issued` and `bindingMatches` will be `null`. If Go is not selected, `current` is `null` and `mode` identifies the current selection.
- To renew after settings change, review the new scope and use a **fresh grant ID**, not `selectedGrantId`. The report does not renew anything. See the [protected grant walkthrough](../infra/opencode-go/README.md).

## State to preserve

The application backup contains project data, profiles and application allowances. Back up the installation's separately named Pi key, `NAME-go-receipts` (the broker's `.grant-ledger.sqlite3`, including any SQLite journal), `NAME-go-selector` (current and issued markers), and `NAME-go-generations` (protected grant/key pairs) separately and securely. Quiesce the complete installation first and keep these volumes together at a coherent point in time. Restrict and encrypt the generation backups as credentials. A database restore by itself cannot establish a remaining Go allowance. Keep restored clones offline; never reactivate a previously consumed grant from an older backup. Preserve original receipts even for stopped pre-selector installations.
