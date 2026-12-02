# Owner session recovery (T01/T09)

Scope: owner-recovery portions of A01, A09 and A12; R-ONB-01, R-SEC-01 and R-OPS-01. Base: `a0e56913b64f9270a133d8f1b66f5dab0ded956a`.

## Operator and UI flow

1. From a private, unrecorded terminal on the deployment host (or an authorized SSH session), mint a grant in the **running** container:

   ```sh
   docker exec -it <container> node /app/apps/api/identity/recovery.mjs mint
   ```

   The command prints the grant once; it expires in five minutes. Minting again invalidates the previous grant but leaves existing sessions alone. Do not put the grant in a command argument, URL, saved transcript, or chat. If setup has never been completed, use the installation setup flow instead.
2. Open the dashboard at the configured loopback origin. For a remote deployment, forward that port over authorized SSH, e.g. `ssh -N -L 127.0.0.1:8080:127.0.0.1:8080 <deployment-host>` if the configured browser origin is `http://127.0.0.1:8080`. Do not open a public recovery listener. If currently signed in as a participant, use a separate browser profile or private window.
3. In the recovery form, paste the grant and submit. UI integration: same-origin `POST /internal/recover`, JSON with exactly `recoveryGrant`, and a fresh `Idempotency-Key` (e.g. `crypto.randomUUID()`). The browser supplies `Origin`; no CSRF token is needed on redemption. Clear the field after submission and don't persist it or put it in a URL. HTTP 200 sets the normal owner cookie and returns `{ actor, csrf }`; proceed as for an ordinary owner session. HTTP 401 means the grant is invalid, expired, superseded or already used. HTTP 403 with `separate_recovery_browser_required` calls for a separate browser profile.

After successful redemption all older devices/sessions for the installation owner are revoked. The workspace, project and owner actor are preserved, and participant sessions are unaffected. If the response is lost after commit and the browser did not receive the new cookie, mint a fresh grant. After restoring a backup, treat its old owner sessions as potentially active: keep the restore quarantined and recover again before normal access.

## Authorization and transaction boundary

- The mint entry point uses the production container's peer-authenticated admin Unix socket. The split API SQL role can read and consume grants, but has no insert/update/truncate privilege on the grant table. As in the container baseline, arbitrary code running as the trusted service OS account is outside that SQL-role boundary.
- Setup, mint, and redemption serialize on the installation row. Redemption revalidates the DB's active human owner, workspace and project, rejects an authenticated different actor, and takes device locks that wait for in-flight authorization. It checks expiry again after waiting. Grant consumption, previous-device revocation, replacement cookie issuance in the DB, and the redemption audit record commit together before HTTP headers are sent. The DB stores only the digest; the mint/redeem audit records share a non-secret grant ID.

## Verification

```sh
docker build --target production -t rizzforge:owner-recovery .
RIZZFORGE_OWNER_RECOVERY_IMAGE=rizzforge:owner-recovery node --test test/owner-recovery/container.test.mjs
```

Result: **pass** (1 integration test, no skips; Docker 26.1.5). The fixture starts the production image with a disposable volume and real peer-authenticated PostgreSQL, using the repository's pinned Linux/amd64 bases (Node v22.23.5, PostgreSQL 17.12). It tests pre-setup and demoted-owner mint denial, the TTY-only command, the lack of an HTTP mint route, split-role privileges, grant expiry and supersession, origin/Host rejection, tenant/role binding, a forced credential-write rollback, simultaneous redemption, previous-owner and participant session behavior, restart persistence, and audit/process log redaction. Secrets are generated in memory and checked without printing values.

Remaining release evidence: browser form wiring and smoke test on the integrated branch, independent security review, two-host forwarding and isolation, and the wider A09/A12 cross-ingress and restore/upgrade gates. The fixture is not a published-image or backup/restore test.
