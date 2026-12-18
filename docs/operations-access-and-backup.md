# Operations deployment: private access, backup/restore and VPS assessment

This deployment is **private/tailnet-only**. No public exposure, Tailscale Funnel, GitHub App installation or write-capable GitHub credential was added.

## 1. Private laptop access

Deployed URL (tailnet only):

- `http://mail.tailec998.ts.net:18084/#operations`
- Fallback using the host's Tailscale IP: `http://100.72.41.9:18084/#operations`

How it is exposed:

- Rizzforge itself listens on loopback only: `127.0.0.1:18080` → container port `7410`.
- A small host proxy (`/home/mojo/rizz-operations/tailscale-proxy.mjs`) binds **only** to the host's Tailscale address `100.72.41.9:18084` and forwards to `127.0.0.1:18080`, rewriting `Host`/`Origin` for the loopback Rizzforge origin.
- `tailscale serve` CLI was not usable in this environment (`401 Unauthorized` due uid mapping), so this explicit tailnet-bound proxy is the exposure path. It is not a public listener.

All RizzDAW agents are on the tailnet, so the intended connection for agents is the same private tailnet URL (`http://mail.tailec998.ts.net:18084` or `http://100.72.41.9:18084`); the proxy binds only the host's Tailscale IP and the enrollment protocol + device-auth helper accept tailnet origins. No SSH tunnel, public exposure, or external infrastructure change is required. `http://127.0.0.1:18080` remains available for same-host loopback clients.

Using it from a laptop/agent:

1. Install/start Tailscale and sign in to the same tailnet as the VPS.
2. Verify the tailnet address is reachable (for example `tailscale status` and `curl -I http://100.72.41.9:18084/healthz` from the laptop).
3. Open `http://mail.tailec998.ts.net:18084/#operations` or the IP URL and sign in through the normal Rizzforge owner/device session.
4. Do not enable Tailscale Funnel or forward port 18084/18080 in the VPS firewall. No public DNS/ingress entry is required.
5. To recover an expired/lost owner session, use the existing one-time recovery flow described in the owner runbook (mint grant inside the private container terminal; never paste tokens into chat). That flow intentionally invalidates older owner sessions; use a separate browser/device for recovery.

Operational verification:

```sh
# Host: only loopback + tailnet IP should be listening
ss -ltnp | grep -E '18080|18084'
docker ps --filter name=rizzforge-ops-rizzdaw --format '{{.Names}} {{.Status}} {{.Ports}}'
# Should show 127.0.0.1:18080->7410/tcp, not 0.0.0.0
```

The container mounts the read-only GitHub token file via the `rizzforge-ops-secrets` volume at `/run/secrets/github-read-token` (0400, read-only mount). The token is never placed in source, chat or application logs; the worker receives only the GET-only GitHub client. Authentication cookies, CSRF checks, RLS on shadow tables, and loopback-only origin checks remain enabled.

Temporary browser-validation device credentials created for automated screenshots/measurements are revoked after validation; revoke any unused extra device from the People & devices view.

## 2. Backup and restore

### What needs backup

- PostgreSQL database (application state, identity, operations shadow data, materialized snapshots).
- Persistent `/data` volume (contains the PostgreSQL data directory and lock files in this single-container profile).

### Tested operational backup command

The container runs as the non-superuser `rizzforge` database role; row-level security requires an explicit scope and `--enable-row-security`. The following scoped dump was **tested** (2026-12-17) and restored into a fresh database:

```sh
docker exec rizzforge-ops-rizzdaw sh -lc '
  export PGOPTIONS="-c rf.workspace=9d4a74f6-a6f3-48f5-9ef1-b60a49793dd2 -c rf.project=0b3182d2-7da8-4f96-aaaf-34f6b01a91a7"
  mkdir -p /data/backups
  pg_dump "postgresql://rizzforge@localhost/rizzforge?host=%2Frun%2Frizzforge-pg" \
    --enable-row-security \
    --exclude-table=identity_audit \
    --exclude-table=rf_merge_approval --exclude-table=rf_merge_intent --exclude-table=rf_merge_policy \
    --exclude-table=rf_schema \
    -Fc -f /data/backups/ops-$(date -u +%Y%m%dT%H%M%SZ).dump
  chmod 600 /data/backups/ops-*.dump
'
```

Notes:
- The excluded tables are the tables without grants for the application role (`rf_schema`, merge-approval internals, identity audit). For a complete disaster-recovery backup including those, use an operator-level/cold volume backup (below). The workspace/project IDs above identify the live RizzDAW project.
- Measured dump: ~2.1 MB custom-format earlier; re-verified 2026-12-17 at **2,551,259 bytes**, mode 0600, 351 restorable TOC entries for the current 53 MB database; restore into a fresh database verified earlier with matching entity/finding/event counts and snapshot revision.
- Do not place backup files in the repository or share them in chat; they contain workspace data and credential hashes. Encrypt before off-host storage if that is required by policy.

### Tested restore verification

Restore was verified by creating a fresh database on a separate PostgreSQL instance, creating the `rizzforge` role, restoring the dump with `--exit-on-error`, and comparing counts:

- Restored `ops_entities`: 586
- Restored `ops_findings`: 44
- Restored `ops_events`: 739
- Restored snapshot revision matched the source at dump time.

For recovery after a container/host loss:

1. Start the normal Rizzforge container once so the base schema and roles exist (or create the `rizzforge` role/database manually in an operator profile).
2. Restore the dump into the `rizzforge` database with the database owner/superuser (`pg_restore --exit-on-error`), using the same container image.
3. Restart the container and verify `GET /healthz` and `GET /readyz` on loopback, then check the Operations snapshot/revision in the dashboard.
4. Re-run a sync cycle; the read-only worker reconciles from GitHub if any evidence was missing.

### Cold/full disaster-recovery backup

For a full cluster backup including excluded tables, stop the container briefly and copy the PostgreSQL data volume (or run an operator-level `pg_dump` as the database superuser). Keep the volume copy encrypted and restore it to the same image version before starting the container. This path was not needed for the scoped restore test above.

### Rollback

The previous image container is retained as `rizzforge-ops-rizzdaw-old` (stopped) until the final deployment is accepted. Rollback is: stop the new container, start the previous image with the same volumes/environment. Schema changes are additive (`CREATE TABLE IF NOT EXISTS` for `ops_snapshots`, `ops_sync_pages`, `ops_view_state` and indexes), and earlier code ignores the new tables.

## 3. Resource measurements and VPS assessment

Measured live with `docker stats --no-stream` and database size queries:

| Resource | Measured |
| --- | --- |
| Container memory | 141.4 MiB / 15.62 GiB limit (0.9%) latest; earlier 255.7 MiB peak during sync/validation |
| CPU sample | 6.59% of one host CPU during latest sampling (sync/API activity; idle polling lower) |
| PIDs | 38 (entrypoint + PostgreSQL + Node API + GET-only sync worker) |
| Database size | 53 MB latest |
| `/data` volume | ~170 MB (includes PostgreSQL data directory; includes backups) |
| Compressed operational dump | ~2.1 MB |
| Browser JS heap (headless overview) | ~5–6 MB |
| Sync API budget observed | 4,896–4,897 remaining of 5,000; reset shown in dashboard |

VPS assessment: the existing 4 vCPU / 16 GB Linux VPS has ample headroom; the Operations deployment uses roughly 0.25–0.3 GB RAM, <1 vCPU typical, and a small database. The dominant future costs would be additional observed repositories, longer raw-event retention, and GitHub API rate-limit budget rather than CPU/RAM. Keep the existing host and private tailnet deployment; no separate production VPS is required for this single-repository shadow observation. If more repositories or longer retention are added, revisit database volume/backups, poll interval and the bounded referenced-commit budget first.

## 4. Operational guardrails

- Dashboard and sync remain strictly read-only toward RizzDAW/GitHub: no comments, merges, branch changes, settings, App installs, leases or dispatch.
- Findings lifecycle actions and identity corrections mutate only local Rizzforge shadow records (with RLS and CSRF).
- Snapshot polling is conditional (`If-None-Match`) and pauses when the tab is hidden; unchanged polls do not repaint the DOM.
- The temporary validation browser session should be revoked; the only long-term owner session should be the owner's own paired laptop/browser.
