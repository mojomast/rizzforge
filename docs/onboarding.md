# Local enrollment and device management

This is the T02/T08 `local-dev` flow using the [T01 identity protocol](proofs/t01.md). Use the verified loopback origin (or the approved SSH loopback forward). The installation fingerprint identifies the instance but does not attest the network transport. Tailcat is disabled in this fixture.

## Owner and browser contributor

1. An operator retrieves the setup secret from the service-owned file and completes `/setup` as described in T01. In the same owner browser profile, open `/connect.html` and expand **Nonsecret welcome packet**. Share the packet without invitation material and verify the installation fingerprint out of band.
2. Create a browser or agent invitation with the intended role. Send the invitation ID and proof separately from the packet over a trusted channel. The page displays them only on creation. Clear the one-time material after delivery; it also clears after at most two minutes or on navigation.
3. In a separate browser profile on the same local origin, the contributor opens `/connect.html`, enters the independently verified instance fingerprint and the invitation, and starts enrollment. Send the displayed device fingerprint to the owner through the trusted channel. The owner refreshes the list, checks the person, role, device type and invite ID, and enters the independently received full fingerprint for that attempt. Deliver the resulting authorization receipt separately; it is not recoverable from the lists.
4. The contributor enters that receipt to confirm, activate and pair. Return to the workspace using the same profile. The browser persists one nonextractable Ed25519 private key with its device ID and instance fingerprint in IndexedDB. **Pair again** gets a fresh challenge and a new HttpOnly browser session without changing the device key. The key is origin- and profile-local; clearing site data or forgetting the key does not revoke it server-side.
5. To deny access, revoke the pending invitation or the enrolled device in **Manage users and devices**. The latter invalidates credentials for that device. If confirmation was consumed but its response was lost, revoke the pending device and issue a replacement invitation. If only the activation response was lost, try **Pair again** first.

Do not share a cookie hostname with untrusted services (cookies do not distinguish ports). Treat this browser profile and all same-origin scripts as trusted: a nonextractable key can still sign. Keep one enrollment tab open; leaving it discards an unfinished attempt before confirmation. To recover the initial owner session, [mint a local recovery grant](proofs/owner-recovery.md), then open `/setup` in a separate signed-out browser profile and choose **Recover an existing owner session**.

## One-time agent helper

Use Node 22+ on a supported Unix host. Create an owned private directory (mode `0700`) and use an approved handoff that writes files with mode `0600`. The invitation file is JSON with string fields `inviteId` and `inviteProof`; the separate receipt file contains only the one-use receipt. Never put values in argv, shell history, terminal transcripts, chat or agent prompts. `-` accepts a bounded non-TTY stdin stream from a trusted producer; direct terminal input is refused. Disable debug logging. Use an explicit literal `127.0.0.1` origin with no extra path or query.

```sh
node packages/enroll/agent.mjs start "$ORIGIN" "$INSTANCE_FINGERPRINT" "$PRIVATE_DIR/invite.json" "$PRIVATE_DIR/pending.json"
# Owner verifies the printed device fingerprint and delivers the authorization receipt separately.
node packages/enroll/agent.mjs confirm "$PRIVATE_DIR/pending.json" "$PRIVATE_DIR/receipt" "$PRIVATE_DIR/token"
node packages/client/rizzforge.mjs --origin "$ORIGIN" --token-file "$PRIVATE_DIR/token" whoami
```

The pending state contains an Ed25519 private key, not the invite proof. The helper consumes it before submitting confirmation and writes a plain bearer with a trailing newline to a new private file compatible with the CLI; existing outputs are not overwritten. Delete handed-off input files after use, and remove stale pending/token files in this private directory. Do not copy the bearer into a prompt. Use the approved CLI to check identity, scopes, project, OpenAPI and briefing before work. The local token lasts 15 minutes. This helper is one-time enrollment, not a key vault or renewal client; expired tokens require a new approved enrollment path. If confirmation or subsequent exchange fails after consuming pending state, ask the owner to revoke the resulting device (if present) and reissue.

## Integration and verification

The static dispatcher must explicitly map `/connect.html` → `connect.html` and `/connect.js` → `connect.js`, with its existing CSP and no-store headers. This lane owns only the page, script, helper, docs and tests; the integrator owns `apps/api/http.mjs` and any workspace/setup link to the standalone page.

```sh
node --test test/onboarding/*.test.mjs

# From the integrated checkout, builds and runs a disposable real server unless ONBOARD_TEST_IMAGE is set.
ONBOARD_TEST_PLAYWRIGHT=/absolute/path/to/playwright/index.mjs \
ONBOARD_TEST_CHROMIUM=/absolute/path/to/chromium \
bash test/onboarding/run.sh
```

For an already running disposable server, set `ONBOARD_TEST_ORIGIN`, `ONBOARD_TEST_SETUP_FILE`, `ONBOARD_TEST_PLAYWRIGHT`, and `ONBOARD_TEST_CHROMIUM` and run the Node command directly. The test consumes first-time setup. Set `ONBOARD_TEST_CLI` to the CLI entrypoint to additionally verify `whoami` from the generated token file; the container runner defaults to this checkout's CLI if present. Do not run the fixture against a live workspace.

Lane evidence: the direct test ran with Node 20.19.6 (1 pass, 1 environment skip). The container runner ran with Node 22.19.0, PostgreSQL 17.12, Playwright 1.64.1 and Chromium Headless Shell 152.0.7977.30 (2 pass, 0 skip, CLI `whoami` enabled). The image was a disposable projection of integration commit `659ed4ca86556bf3e7b4be8d85a901addd5970a4` with this lane's page/script/helper and the two explicit static mappings, not a published image.

Coverage: A01 / R-ONB-01 uses the real setup endpoint and owner session for UI management; setup UI, restart and second-host denial are outside this test. A02 / R-ONB-02 covers out-of-band approval, browser key reentry after removing the session cookie, separate agent and browser devices, pending-invitation revocation, device revocation and sibling continuity on loopback. A08 / R-API-01 covers agent token-file compatibility and scoped identity/project discovery. Full briefing/comment/claim/event-resume, published skill and image, two-host/Tailcat admission, relay, and live stream cutoff are not established by this lane.
