# Linux Coordinator shadow pilot — owner instructions

Status: ready for the owner to initiate. RizzForge does not contact or onboard the Linux agent; the owner performs provisioning and delivers the onboarding prompt out of band. Detailed live validation and measured results: `docs/operations-pilot-readiness.md`.

## Exact owner-side credential provisioning

No live secrets belong in prompts, this repository, chat, screenshots or logs.

1. Sign in to the private RizzForge dashboard over the tailnet (`http://mail.tailec998.ts.net:18084/#operations` or `http://100.72.41.9:18084/#operations`).
2. Open **People & devices**. Under **Create a separate invitation**, choose **Invite agent (CLI)**.
3. Enter a human-readable label, e.g. **`Linux Coordinator Pilot`**. The label is informational only; authorization uses the explicit device binding assigned in step 8 (unbound agent devices get `403 role_binding_required`).
4. Choose role **Observer** (`workspace:read` only; no mutation scopes), purpose Agent, and a short expiry (≤24h; use e.g. 1 hour). Create the invitation.
5. Deliver through separate trusted channels (never chat/prompts):
   - the non-secret **welcome packet** fields: private tailnet origin (all agents are on the tailnet — `http://mail.tailec998.ts.net:18084` or `http://100.72.41.9:18084`) and 64-hex instance fingerprint;
   - the one-time **invitation ID + proof** written as JSON `{"inviteId":"…","inviteProof":"…"}` to a mode-0600 file in the agent's private directory;
   - the reviewed `agent/` integration package (source/tarball) via an approved channel.
6. The coordinator runs:
   ```sh
   mkdir -p ~/.config/rizzforge-private && chmod 700 ~/.config/rizzforge-private
   node agent/device-auth.mjs start "$ORIGIN" "$INSTANCE_FINGERPRINT" \
     ~/.config/rizzforge-private/invite.json ~/.config/rizzforge-private
   ```
   It prints a 64-hex device fingerprint. The owner independently verifies it.
7. In **People & devices → Enrollment attempts**, find the matching pending attempt (check display name, Agent, Observer, invite id, fingerprint), paste/verify the fingerprint and approve. Deliver the resulting one-use **authorization receipt** separately to a mode-0600 file (e.g. `receipt`) in the agent's private directory.
8. The coordinator runs:
   ```sh
   node agent/device-auth.mjs confirm ~/.config/rizzforge-private \
     ~/.config/rizzforge-private/receipt ~/.config/rizzforge-private/token
   ```
   This produces a short-lived bearer (0600) and retains `device-key.json` (0600) for automatic possession-proof renewal. Delete handed-off invite/receipt files. The device remains independently revocable in People & devices; revocation immediately invalidates tokens and renewal.
9. Open **Operations → Agents → Agent device role bindings**, select the newly enrolled agent device and logical role **Linux Coordinator**, and click **Assign logical role to device**. (Owner API equivalent: `POST /operations/agent-bindings` with `{deviceId, logicalRoleKey: "linux-coordinator"}` using the owner's authenticated dashboard session; never give that session to the agent.) The binding is per device credential, not display name, and is independently revocable.
10. Send the coordinator the onboarding prompt from `agent/onboarding/linux-coordinator.md` and ask it to run `node agent/rizzforge.mjs doctor` first; confirm `boundLogicalRole: linux-coordinator`, `auth: ok`, `workspace:read` only, and freshness. Do not send any owner cookie/session.

### Connectivity options (private only)

- **All RizzDAW agents are on the tailnet — intended primary path**: use private URL `http://mail.tailec998.ts.net:18084` (or `http://100.72.41.9:18084`). The RizzForge proxy listens only on tailnet IP `100.72.41.9:18084` and forwards to loopback `127.0.0.1:18080`; verified `/healthz` and `/enroll/v1/protocol` return 200 from the tailnet address. Device-auth and CLI accept this tailnet origin; no SSH forward or external infrastructure change is required.
- **Same-host/loopback**: `http://127.0.0.1:18080` remains available.
- **If tailnet connectivity is unavailable**: safe read-only **briefing export fallback** — owner runs `node agent/rizzforge.mjs brief --role linux-coordinator --json` (and optionally `changes`/`readiness`) locally and transfers only the resulting read-only briefing JSON via the approved private channel. No credential is shared and no public listener is opened.

## Revocation / rotation

- Owner revokes the agent device under **People & devices → Devices → Revoke**; current bearer immediately returns 401 and `device-auth renew` fails.
- If a token or device key file is lost, revoke the device and create a fresh invitation; do not re-enable the old device.
- The short-lived agent bearer (15 min) auto-renews within the CLI using the protected device-key Ed25519 possession proof; if the device is revoked renewal fails closed.

## Ready-to-deliver onboarding prompt

The complete prompt is in `agent/onboarding/linux-coordinator.md`. It covers: private read-only connection/enrollment, `doctor` identity/scope check, compact `brief` (Markdown/JSON), durable local cursor `changes`, verifying `handoffs`, `verify`, `ready`, `conflicts`, `decisions`, `readiness`, `health`, evidence retrieval, restart/resync behavior, role/boundary rules and untrusted-content handling.

## Pilot measurement log

For each briefing sample record: timestamp/revision/cursor; known obligations in normal GitHub investigation vs briefing (correctly identified, missed, false positive); attribution errors; stale revision/candidate references; context consumed (tokens/chars vs manual notes); GitHub requests avoided (with method and whether measured or estimated); time to reconstruct state; cases needing raw GitHub investigation; resync/cursor events; duplicate notifications for unchanged evidence.

Suggested acceptance targets (do not claim achieved without evidence): 100% detection of known critical regression scenarios; zero false release-ready conclusions; zero inferred human approvals; zero lost obligations across restart/cursor recovery; zero duplicate notifications for unchanged evidence; ≥95% precision for confirmed actionable findings; ≥90% recall on independently labelled known cases; ≥70% reduction in routine briefing context where baseline supports measurement; zero LLM inference for unchanged-state detection; zero GitHub writes.

The pilot begins with the Linux coordinator only; other role onboarding prompts are prepared but must not be distributed/executed by RizzForge.
