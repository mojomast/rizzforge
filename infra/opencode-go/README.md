# Launch and renew scoped OpenCode Go grants

**Default: local planner.** Omit the grant ID to start an installation with the API and its networkless deterministic Pi worker:

```sh
infra/opencode-go/run.sh start pi-preview 17410 rizzforge:production
```

Open setup at `http://127.0.0.1:17410/setup`. The initial demo and optional Atlas/Cedar test profiles stay local. Use this same launcher for `show`, `stop` and `resume`. Existing installations created by `infra/pi-test/run.sh` still use their original launcher. The rest of this guide applies only if you opt in to Go when creating a separate installation.

## 1. Start a fresh, Go-prepared installation without any Go key

Run from this trusted checkout on Linux with Bash, Python 3, curl and a local **rootful Docker Engine without UID remapping** (including the legacy local image builder). The launcher connects only to `/var/run/docker.sock`; remote contexts, SSH/TCP sockets and rootless Docker are unsupported. Host root and trusted users who can access the socket through the existing Docker group can run every verb. With Docker group access already active in your login session, no `sudo` or root bootstrap is needed. Docker socket access is effectively host root access; do not grant it to untrusted users.

Use a trusted production image built from the same integrated revision, not the old Pi image. For a fresh build, use `docker build --target production -t rizzforge:production .`. Before using the launcher, load or explicitly fetch the Node base pinned in [Dockerfile](Dockerfile). The launcher resolves the production image to its local image ID; its sidecar builds use the local builder and `--network none`.

All launcher verbs reserve a per-installation container name on the daemon (`rizzforge.go.lock.NAME`); the reservation is never started. It excludes competing operator commands regardless of operator UID. **Upgrade boundary:** the older root-only launcher used a different host file lock. Wait for all old launcher invocations to exit before switching and do not run older launcher copies, other launchers, or equivalent raw Docker commands against the same installation alongside this launcher.

```sh
export TMPDIR="$HOME/.cache/rizzforge-go/tmp"
name=go-preview
port=17411
grant_id="go-$(cat /proc/sys/kernel/random/uuid)"  # nonsecret; record it for step 3
infra/opencode-go/run.sh start "$name" "$port" rizzforge:production "$grant_id"
```

If you run another workspace on `127.0.0.1`, **use a separate browser profile per workspace** before opening setup. Cookies do not distinguish ports: signing in to the Go installation can sign you out of the other one.

Open `http://127.0.0.1:17411/setup`. Retrieve `/data/setup-token` privately (`docker exec "$name" cat /data/setup-token`), finish owner setup and select the project where the authorized Ask will happen. Under **Workspace settings → Pi planner**, save `opencode-go / kimi-k3` or `opencode-go / deepseek-v4.1-flash`, optionally **Check local readiness**, then **Activate profile**. Do not enter a Go key into the UI. Save, check and activate are local; none proves subscription or makes a provider request. The initial grant ID is in a managed selector volume; there is no Go process yet.

**Existing Pi preview:** Docker cannot add an environment variable or mount to a created container. This launcher does not re-create/adopt existing `pi-test` containers or volumes, labelled or otherwise. Use a fresh name/port and the above preparation **before** completing setup in the preview where you intend to use Go. Attaching below preserves that installation's containers, data, Pi socket/key volumes and saved Go profile. It does not migrate an earlier preview.

## 2. Collect and approve the exact bindings

For graph authoring, use the local provider-input preview in **Chat with Pi** after writing the description and selecting any source artifacts. An exact grant must cover the generated input, not just the paragraph you typed. Changing the selection or including a rejection reason for repair can change that digest. **Plan with Pi** uses the same per-attempt and cumulative limits as Ask; a rejected proposal does not refund an attempt or authorize another one.

On a running managed installation with a broker, `infra/opencode-go/run.sh show "$name"` compares the issued binding with the current profile and configuration revisions. Before attachment, supply `WORKSPACE_ID PROJECT_ID ACTOR_ID` after the name. It reads no Go key and makes no provider request. See [report fields and volumes to back up](../../docs/opencode-go-operations.md).

Use the intended human Ask author and the selected project. In the authenticated browser, use the Network panel's local `GET /internal/session` response for `actor.workspaceId` and `actor.actorId` (do not copy CSRF/cookies); get the selected `projectId` from the owner Settings network request `GET /internal/projects/<projectId>/pi/settings`. From the Settings response *after* save/check/activate, confirm `mode` is `go`, copy `activeProfileId`, the active profile's `revision` (`profileRevision`), and top-level `revision` (`configRevision`). Do not change, check or reactivate the profile after capturing these revisions without re-approving the resulting exact binding.

Approve one short, plain-text prompt. Use the precise UTF-8 text Studio will submit (the composer trims outer whitespace); hash those bytes without a trailing newline. A one-line prompt is easiest. Review everything before making it eligible for external transmission. Do not put credentials, private project records or confidential identifiers in a prompt used for a preview proof.

Independently verify the key belongs to a dedicated Go/Go Plus subscription with **Extra Usage off, no credit spending or automatic refill/top-up, and zero Console balance**. Verify the account will remain in that state with no concurrent use/config changes and record the audit privately. Do not provision if you cannot establish every condition. Verify current official model rates and review the allowance bound; no trial inference or entitlement request is needed for the offline steps below. The reference for Console controls and Go usage is [OpenCode Go V2 documentation](https://opencode.ai/v2/docs/console/go). A balance/billing check *after* an Ask detects a problem; it cannot prevent spending on a misconfigured account.

## 3. Provision protected files and run the offline preflight

Outside this checkout, use an operator-owned directory with mode `0700`, not a shared or synced folder. Import the key from a secret manager or a protected source file without putting its value on a command line, in an environment variable, command history or build context. Use this example to install a file already provisioned by the secret manager:

```sh
secret_dir="$HOME/.local/state/rizzforge-protected/go-preview"
umask 077
install -d -m 0700 "$secret_dir"
install -m 0400 /absolute/path/to/protected-key-file "$secret_dir/opencode-go-key"
```

Create `opencode-go-grant` in that directory as exact JSON. Every angle-bracket value below is a placeholder (revision fields must be JSON integers, not strings). Use UTC timestamps in `YYYY-MM-DDTHH:mm:ss.sssZ` format; make expiry short, within 24 hours of the actual account review and with more than 30 seconds remaining when approved. The `policy` Booleans attest to facts, not suggested defaults. The example allowance is USD (not a percentage) and covers the full reviewed rates of $3/M input and $15/M output plus rounding. If current rates exceed these, do not issue a grant using this example; re-review the price ceiling and the required buffer. The default `exact` grant authorizes one attempt at the reviewed prompt, even if a provider request fails. The broker permits at most 2,048 total input tokens including message/tool overhead, 512 output tokens and 30 seconds per request.

```json
{
  "grantId": "<the nonsecret ID passed to start>",
  "workspaceId": "<workspaceId>",
  "projectId": "<projectId>",
  "actorId": "<actorId>",
  "profileId": "<activeProfileId>",
  "profileRevision": "<replace with JSON integer>",
  "configRevision": "<replace with JSON integer>",
  "modelId": "kimi-k3",
  "promptSha256": "<SHA-256 of approved UTF-8 prompt bytes>",
  "expiresAt": "<short UTC expiry>",
  "policy": {
    "dedicatedAccount": true,
    "extraUsageDisabled": true,
    "creditSpendingDisabled": true,
    "autoRefillDisabled": true,
    "balanceUSD": 0,
    "verifiedAt": "<UTC verification time>",
    "keySha256": "<SHA-256 of trimmed key bytes>",
    "maxAllowanceUSD": 0.014,
    "worstInputUSDPerMTok": 3,
    "worstOutputUSDPerMTok": 15,
    "maxRequests": 1,
    "promptScope": "exact",
    "maxInputTokens": 2048,
    "maxOutputTokens": 512,
    "maxDurationMs": 30000
  }
}
```

For **Plan with Pi**, a newly authorized grant can set `maxOutputTokens` up to 8,192. Leaving the example at 512 keeps that cap even on graph turns. Ask and single-requirement Studio planning remain limited to 512. At the example rates, an 8,192-output graph turn requires just over $0.129 of worst-case allowance; a $0.13 per-attempt ceiling covers it. Use preflight to check the reservation against the approved rates. A larger grant does not fix an account billing mismatch. If upgrading from the experimental 64k branch, retained receipts keep their old ceilings; issue a new scoped grant at a supported ceiling before making a new request.

For local hashing, `sha256sum < /path/to/protected-exact-prompt-file` hashes exact bytes (no added newline). Obtain the key digest **in the private operator terminal** with `python3 -c 'from hashlib import sha256; from pathlib import Path; import sys; print(sha256(Path(sys.argv[1]).read_text().strip().encode()).hexdigest())' "$secret_dir/opencode-go-key"`. Keep the grant, key digest and approved prompt private. Write the grant with `umask 077` using a trusted editor that will not copy it outside the protected directory; then run `chmod 0400 "$secret_dir/opencode-go-grant"`. Use absolute paths without symlink components. Both input files must be single-link regular files owned by the invoking operator and mode `0400`; root can also import legacy files already owned by UID/GID `999:999`. Keep them unchanged while running a launcher operation.

The launcher opens and checks the files as the operator and streams the bytes to an offline helper over Docker stdin, not through arguments, environment, logs, build context or host bind mounts. It copies them into a short-lived private Docker volume as UID/GID `999:999`, `0400`, so the normal broker checks still apply. Only the offline preflight and staging helpers mount that import read-only. The broker uses its own protected generation, not the original paths; changing a source file after attachment cannot renew the grant. The Docker storage backing the import volume and generations must be treated as secret; removal is not a secure erase.

```sh
infra/opencode-go/run.sh preflight "$name" "$secret_dir/opencode-go-key" "$secret_dir/opencode-go-grant"
```

The disposable preflight container uses `--network none` and the broker's file, policy and receipt checks. It never consumes a grant; SQLite can recover an incomplete local transaction from its journal. It prints the per-attempt reservation and both ceilings, but cannot tell whether the browser bindings, billing audit, provider prices or entitlement are correct. With an absent file, expect nonzero status and no Go containers; there is nothing to retry on the provider. For local test-only operation, leave the installation here and do not attach live credentials.

## 4. Attach once, and operate deliberately

```sh
infra/opencode-go/run.sh attach "$name" "$secret_dir/opencode-go-key" "$secret_dir/opencode-go-grant"
```

Attachment preflights the input and immutable snapshot offline, then probes only bare Unix socket connections; no inference/usage request is sent. After approval, the intended user can explicitly **Ask** the exact approved prompt in the bound project. An exact grant does not authorize a second attempt or fallback. Treat an ambiguous attempt, rejected billing result, cancellation or loss of connection as spent: the full reservation is committed before upstream entitlement or inference. Do not erase receipts or reuse grant IDs.

| Process | Go mounts | Network |
| --- | --- | --- |
| API | Read-only worker socket volume at `/run/rizzforge-go` and read-only selector volume containing only nonsecret grant IDs | API published on host loopback |
| Go worker | Own socket (RW), private broker socket (RO); no key, receipt, Pi key or app data | `none` |
| Broker | Private socket (RW), selector and protected key/grant generations (RO), receipt volume at `/var/lib/rizzforge-go` (RW) | Dedicated Docker bridge; fixed Go destinations enforced by broker code, not a host firewall. No published port or proxy. |

Sockets and receipt directories are launcher-owned named volumes (UID/GID `999:999`, `0700`). The Pi key is a different launcher-generated key, kept in its existing Pi-style separate volume; the API's `/data` keeps its normal production Docker ownership. Go sidecars have read-only root filesystems, run as UID/GID 999:999 with all capabilities dropped, and have no Docker socket or shared app mounts. Docker administration and host root are trusted. Do not connect other containers to the broker's dedicated bridge or mount its volumes elsewhere.

### Optional broad grants (operator opt-in)

Use `promptScope: "any"` only after approving disclosure of **any prompt** from the exact bound actor/project/profile/model/revisions. Keep a valid 64-character `promptSha256` (e.g. all zeros); it is not an authorization check in this mode. Set integer `maxRequests` between 1 and 10,000, expiry within 30 days of a new key/account review, and an explicit `maxTotalAllowanceUSD`. `maxAllowanceUSD` remains a per-attempt ceiling of at most $1. The aggregate ceiling cannot exceed `maxRequests × maxAllowanceUSD`; choose the smallest viable value, normally far below that product. Use at most eight decimal places for ceilings. The broker holds the full cost of the effective token cap before each dispatch. A complete verified receipt replaces that hold with rounded-up actual allowance once; unverified attempts retain their whole hold. The attempt count never decreases. Grants stop at expiry, the attempt limit, or insufficient aggregate allowance for the next reservation. Operator ceilings bound reserved Go allowance, not possible Console charges on a misconfigured account. There is no automatic renewal or retry.

### Offline rotation without a restart

For renewal, re-audit the account and prepare a fresh grant covering the exact intended bindings. Use a new random ID, even if the only change is a config/profile revision. Do not reuse an ID from an older or interrupted publication. Once both protected inputs are ready, run:

```sh
new_grant_id="go-$(cat /proc/sys/kernel/random/uuid)"
# Set grantId to "$new_grant_id" in the newly reviewed grant before running renew.
infra/opencode-go/run.sh renew "$name" "$new_grant_id" "$secret_dir/opencode-go-key" "$secret_dir/opencode-go-grant"
```

Renew validates and snapshots both protected files without network, then atomically replaces one selector used by the API and broker. For `managed-v2` installations this works while running; no container starts, stops or restarts. Mounts, settings and the receipt ledger stay in place. Older `managed-v1` installations lack the handoff lock and must be stopped before renewing.

The broker holds a shared lock from its final authorization check until the attempt leaves the broker. Publication requires an exclusive lock; if an old attempt is already permitted and in progress, renewal exits with status `75`, leaves the old grant active, and does not burn the staged new ID. Wait for existing work to finish and retry **only the renewal command**, not the Ask. A request that loses the handoff race cannot start old-grant traffic. An upstream POST already sent before rotation can still be processed or billed, even if its result was lost or canceled; its worst-case receipt remains spent. Approval of a new grant does not authorize replay of any such attempt.

If validation fails, the previous selector stays in place. If interrupted during publication, the selector may still point to the previous generation or already point to the complete new generation; no mixed key/grant pair is selectable. Inspect the nonsecret `current` inside the selector volume (API path `/run/rizzforge-go-selector/current`) offline before resuming or issuing another new ID. If publication was attempted but the selector did not change, abandon that ID and use a fresh one. If settings changed since approval, an Ask with stale revisions fails before external traffic or receipt consumption; re-approve the current binding offline. Other identities, models and exact prompts remain denied. Do not infer that an unrelated earlier ambiguous Ask is safe to retry.

Use `infra/opencode-go/run.sh stop "$name"` to stop the installation without removing anything, and `resume` to start it again explicitly. Resume does not re-attest an audit, replenish a grant, or send an Ask. After a crash, it removes only a verified stale broker socket, never a receipt. Do not use raw `docker start` as a recovery path.

If a crash leaves the launcher reservation behind, first make sure **no operator process or its helpers are still running** against the installation. Inspect `rizzforge.go.lock.NAME`; check it is in `created` state and has label `org.rizzforge.go.operator-lock=NAME`. Check for a corresponding `rizzforge.go.import.FULL_LOCK_CONTAINER_ID` volume, verifying label `org.rizzforge.go.operator-import=FULL_LOCK_CONTAINER_ID`. Remove only that temporary import (check there are no remaining helper mounts), then remove the verified reservation by its full container ID with `docker rm -v`. If cleanup reported an import ID but already removed the reservation, the same import label check applies. Never prune volumes or remove receipts to clear a launcher lock.

For a recognized Go installation created before the selector, this launcher supports **stop only**. It checks the historical allocation, roles, mounts and image IDs before stopping by container ID. Repeating stop preserves the existing volumes and receipts. The managed-v1/v2 layouts support both stop and resume. Unlabelled or mismatched containers are not adopted. Do not downgrade a broker against an upgraded ledger or discard historical receipt files.

### Cleanup

For permanent retirement: stop the installation, verify labels (`org.rizzforge.go.installation`, `org.rizzforge.go.allocation`) on each object, then use `docker rm -v` on the exact API/Pi/Go containers and `docker network rm "$name-go-egress"`. Docker's `rm -v` removes anonymous volumes only; it retains the named volumes. If interrupted before a container pair is complete, inspect labels and mounts and remove **only** the stopped partial Go containers before reattaching with the same immutable files and receipt volume. Preserve app data, Pi key and Go receipts for the operator's backup/audit policy; never reset a receipt volume to retry. Back up receipt and selector state together while stopped; restoring an older snapshot can make capacity appear unused. For disposable installs only, remove the installation's checked volumes explicitly; do not run `docker volume prune`. Treat the generations volume as secret, revoke keys no longer needed and retire the protected volumes and source files under your secret-retention policy. No launcher command deletes an existing data volume, generation or receipt.
