# Linux Coordinator shadow pilot — owner instructions

Status: ready for the owner to initiate. RizzForge does not contact or onboard the Linux agent; the owner performs provisioning and delivers the onboarding prompt out of band. Detailed live validation and measured results: `docs/operations-pilot-readiness.md`.

## Exact owner-side credential provisioning

No live secrets belong in prompts, this repository, chat, screenshots or logs.

1. Sign in to the private RizzForge dashboard over the tailnet (`http://mail.tailec998.ts.net:18084/#operations` or `http://100.72.41.9:18084/#operations`).
2. Open **People & devices**. Under **Create a separate invitation**, choose **Invite agent (CLI)**.
3. Enter display name containing the logical role name, e.g. **`Linux Coordinator Pilot`** (role binding requires the display name to include the configured role key/name; without it role-scoped endpoints return `403 role_binding_required`).
4. Choose role **Observer** (`workspace:read` only; no mutation scopes), purpose Agent, and a short expiry (≤24h; use e.g. 1 hour). Create the invitation.
5. Deliver through separate trusted channels (never chat/prompts):
   - the non-secret **welcome packet** fields: private origin (loopback/approved SSH loopback forward/tailnet URL) and 64-hex instance fingerprint;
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
9. Send the coordinator the onboarding prompt from `agent/onboarding/linux-coordinator.md` and ask it to run `node agent/rizzforge.mjs doctor` first. Do not send any owner cookie/session.

### Connectivity options (private only)

- **Coordinator on the RizzForge host / same Linux VPS**: use loopback origin `http://127.0.0.1:18080` (enrollment helper and CLI both work; CLI also supports Agent credential URLs allowed by policy).
- **Remote coordinator with approved SSH access**: create a local forward (e.g. `ssh -N -L 18080:127.0.0.1:18080 user@vps`) and use loopback origin; do not expose port 18080/18084 publicly.
- **Tailnet-capable host**: use the private tailnet URL `http://mail.tailec998.ts.net:18084` (or `http://100.72.41.9:18084`); the origin guard accepts loopback/tailnet/HTTPS. Do not enable Tailscale Funnel/public exposure.
- **No direct connectivity**: safe read-only **briefing export fallback** — owner runs `node agent/rizzforge.mjs brief --role linux-coordinator --json` (and optionally `changes`/`readiness`) locally and transfers only the resulting read-only briefing JSON via the approved private channel. No credential is shared and no public listener is opened. The agent cannot call live endpoints until connectivity exists; note this limitation.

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
