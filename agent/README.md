# RizzForge Operations agent integration package

Portable read-only integration for Devin Cloud, OpenCode, Codex, Claude Code, Hermes and generic HTTP-capable agents.

- `rizzforge.mjs` — dependency-free Node 22 CLI (JSON + Markdown output, durable local cursors, bounded watch polling, diagnostics, retries, automatic token renewal).
- `device-auth.mjs` — one-time agent invitation enrollment and possession-proof token renewal (`start`, `confirm`, `renew`).
- `SKILL.md` — universal agent skill/policy.
- `onboarding/*.md` — ready-to-use prompts for each RizzDAW logical role.
- `operations-openapi.json` — machine-readable schema for the deterministic read-only Operations API.

## Setup

1. Owner invites a separate revocable `agent_device` with least-privilege role `observer` (scope `workspace:read`) using People & devices. After device enrollment, owner explicitly assigns a logical role (e.g. `linux-coordinator`) to that specific device in **Operations → Agents → Agent device role bindings** (display names are not authorization). Never share the owner session.
2. Put the resulting bearer token in a 0600 file outside the repository, e.g. `~/.config/rizzforge/agent-token`.
3. Write `~/.config/rizzforge/config.json` (0600) or use env vars (`RIZZFORGE_URL`, `RIZZFORGE_TOKEN_FILE`, `RIZZFORGE_ROLE`, optional `RIZZFORGE_PROJECT_ID`).
4. Enroll with `node agent/device-auth.mjs start ...` → owner approves fingerprint in People & devices → separate receipt → `confirm ...` (retains device key for renewal).
5. Run `node agent/rizzforge.mjs doctor`.
6. Run `node agent/rizzforge.mjs brief --role <role>`.

Connectivity options and limitations are documented in `docs/operations-access-and-backup.md` and `docs/operations-agent-api.md`.

One-command connection diagnostic: `node agent/rizzforge.mjs diagnose --url <origin> --fingerprint <64-hex>`; see `docs/operations-linux-pilot.md` for owner onboarding, troubleshooting, revocation/rollback and ten-cycle shadow protocol.
