# OpenCode Go: local operator ledger

`infra/go-ledger/ledger.py` reports what this rizzforge installation recorded for Go chat and optionally records manual usage attribution for a terminal uncertain turn. It is **not** a provider statement or an account balance. Neither command calls a provider account, usage, entitlement, or inference API, contacts a worker/broker, or needs a provider key. A report is read-only: one repeatable-read, read-only transaction as the `rizzforge` runtime role, plus a read of the local journal. There is no HTTP route, browser feature, installation login, or remote Docker support.

## Run a report

Use a trusted Linux Docker host, the local `/var/run/docker.sock`, Python 3.9+, and the trusted, running [single-container production runtime](../infra/README.md) with its built-in PostgreSQL socket. Docker access is the operator privilege; granting it also grants control over the installation. Run the helper from a trusted checkout on that host. Supply the full Docker container ID from your deployment records, the expected installation fingerprint from the deployment receipt or trusted welcome packet, and the exact workspace and project IDs, not display names. A syntactically valid but wrong scope is refused; a real project without Go records has an empty report. There is no unscoped mode. A restored clone retains the installation fingerprint; the operator must choose the right full container ID, not infer authority from the fingerprint alone.

Once, create a dedicated private audit directory and empty journal **only for a new ledger** (on a local filesystem supporting `flock` and `O_APPEND`, owned by the operator). Use the same canonical journal across runs and scopes so duplicate checks cannot be bypassed by accidentally switching journals. Never recreate a missing previously used journal.

```sh
umask 077
audit_dir="$HOME/.local/rizzforge-go-audit"
mkdir -m 700 "$audit_dir" && (set -C; : > "$audit_dir/audit.jsonl")

# Set these from trusted deployment/project records before running:
python3 infra/go-ledger/ledger.py report \
  --container "$container_id" --instance "$instance_fingerprint" \
  --workspace "$workspace_id" --project "$project_id" --audit-dir "$audit_dir"
```

The helper uses Docker's local socket and PostgreSQL's in-container Unix socket only. For a fully disconnected report, it also works against a correctly scoped running installation with `--network none`. The source needs a running PostgreSQL service, not a mounted-but-stopped database directory. An operator investigating a cold backup can use the [quarantined restore procedure](../infra/README.md#cold-backup-and-quarantined-restore) on disposable storage, start the trusted production image with `--network none` and replace its API command with `/usr/bin/sleep infinity` (keep the production entrypoint to start PostgreSQL). Use the clone's exact container ID and a private **copy** of the corresponding journal for reports. Never record a new attribution against a stale backup or promote a journal from a clone. Report times are database snapshot times, not a guarantee about the age of a restore.

### Read the JSON

A local broker refusal can leave an `uncertain` row. The app commits its permit before the broker checks the grant binding and quota. If the broker then refuses a stale binding or insufficient allowance, the app retains the same row it would retain for a sent request whose receipt was lost. The report alone cannot tell those cases apart: `uncertain` proves neither spend nor zero spend. Leave it uncertain unless you can [independently verify a matching provider receipt](#record-manual-attribution-only-with-independently-verified-evidence); a local error is not grounds for a refund or retry.

- `total.app` and `byGrantModel[].app` separate `reserved` (held before a permit), `settled` (app-confirmed outcome), and `uncertain` (permit committed; provider billing not confirmed by the app). Reserved/uncertain input and output are accounting bounds, not measured usage. Pre-permit releases removed by the app are not in the ledger.
- `knownUsedAllowanceUsd` is an exact decimal **string** for known allowance usage only, or `null` if none is known; check `allowanceKnownTurns` before drawing conclusions. Older settled rows can have tokens but no recorded allowance. This is not a balance debit, remaining quota, or a zero-charge/no-send determination. The report projects selected metadata only, not prompts, replies, source payloads, credentials, or raw evidence. Treat the report's identifiers as operator metadata and keep the report private.
- `uncertainTurns` gives the binding and timestamps needed for operator investigation. `eligibleForManualEvidence` only means the application has no matching active chat turn and its overlap window has expired; it says nothing about what reached the provider. `manuallyAttributed` marks the local overlay. `manualAttribution` summarizes this subset separately, and `unattributedUncertainTurns` counts the remainder. Do not add the overlay to the application bounds or treat it as reducing the charged envelope.

## Record manual attribution (only with independently verified evidence)

**Stop unless an independent verifier has authenticated an authoritative provider receipt and verified a one-to-one link to this exact installation/workspace/project/turn/grant and profile/config/model.** For example, a separately retained trusted dispatch-to-provider request mapping, where available, must bind the same unique provider event ID as the receipt. Match the completed event, Go billing source, token counts, allowance amount, and zero balance charge. Verify the receipt refers to the authorized provider account, not another account or request. Timestamps, prompt text similarity, equal token counts, metering changes, absence of a provider event, and the broker's local consumed marker are **not** evidence of that link. Existing app rows do not retain a provider receipt ID. If independent correlation or a stable unique provider event ID is unavailable, leave the turn uncertain. No automatic reconciliation is supported.

The verifier supplies an exact JSON object (regular nonsymlink mode-0600 file, operator-owned) with these keys and no others. Keep authenticated original evidence and correlation records in a separate, restricted evidence store. The helper validates the normalized attestation's scope, binding, usage and timestamps, checks journal uniqueness, and **does not authenticate the original receipt**. The verifier and operator are trusted; the confirmation flag records an explicit operator decision, not a cryptographic proof.

| Keys | Value |
| --- | --- |
| `version`, `verification` | Integer `1`, string `independent-provider-receipt` |
| `instanceFingerprint`, `workspaceId`, `projectId` | Exact report scope |
| `turnId`, `grantId`, `providerId`, `modelId`, `profileId`, `profileRevision`, `configRevision` | Exact matching uncertain turn binding from report; revisions are JSON integers |
| `verifierId` | Assigned nonsecret ID of independent reviewer (alphanumeric, hyphen, underscore; 1–96 characters, starts alphanumeric) |
| `providerEventAt`, `verifiedAt` | UTC RFC3339 timestamps ending in `Z`, optional microseconds; verified event must fall between `createdAt` and `busyUntil`, and verification cannot precede the event or be in the future |
| `providerReceiptIdSha256` | Lowercase SHA-256 of the exact UTF-8 bytes of the canonical, globally unique provider receipt/event ID (no added newline); do not create a new ID from local scope or export filename |
| `evidenceSha256`, `correlationSha256` | Lowercase SHA-256 of the retained authenticated receipt and retained independent one-to-one correlation record, respectively; no raw text or IDs from either record |
| `inputTokens`, `outputTokens` | Confirmed positive JSON integers within that turn's original bounds. Input ≤2,048. The app records unconfirmed output bounds of 512 (chat/Studio planning) or 8,192 (explicit graph plan); retained 64k experimental rows keep their historical ceiling. `appReservedOutputTokens` is not a secret grant limit or a dollar amount. |
| `billingSource`, `usedAllowanceUsd`, `balanceCostUsd` | `go` or `go-plus`; exact positive decimal string (no exponent, at most 1); exact string `0` for no balance cost |

```sh
python3 infra/go-ledger/ledger.py reconcile \
  --container "$container_id" --instance "$instance_fingerprint" \
  --workspace "$workspace_id" --project "$project_id" --audit-dir "$audit_dir" \
  --evidence "$verified_manifest" --confirm-independent-verification
```

This appends and syncs a local record after checking the live app snapshot; it does not turn `uncertain` into `settled`, change dispatch history, publish chat, grant capacity, refund, authorize a new turn, or retry. A later report shows the overlay without altering the original bounds. Reuse of a turn, receipt ID digest, receipt artifact digest, or correlation digest is refused across the journal. The operator is responsible for using a single authoritative journal and stable provider IDs; the tool cannot detect a duplicate supplied with fraudulent identifiers or an external journal. The journal is append-only through the tool, not tamper-proof against its owner or a Docker administrator. Keep protected backups with the matching installation evidence; do not manually edit or replace history. If journaling fails or is interrupted, inspect the report and audit integrity before doing anything else, never retry a provider request. A truncated, malformed, or conflicting journal fails closed; escalate and recover from independently verified intact history, not by resetting it.

## Verification

`RIZZFORGE_TEST_IMAGE=rizzforge:loop-verify-b8bb841 python3 test/loop-ledger/test-ledger.py /tmp/opencode` exercised the operator entry point on a disposable `--network none` production image (`sha256:488a66b91d3809b7b9908c5e7c2b986c1aea8455367ce4a3dd866859308cdcd6`) using Docker 26.1.5 and Debian 13.8. The synthetic fixture checked exact scope, co-resident projects/workspaces, token/allowance aggregates, redaction, refusal paths (including live and still-busy turns), cross-entry duplication checks, unchanged app rows, and append-only output. Real provider receipt availability/authentication and real dispatch correlation were not tested; no remote access was used.
