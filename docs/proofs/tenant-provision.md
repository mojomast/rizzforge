# A09 — independent self-hosted tenant provisioning

**Pass: A09 deployment-isolation slice** (R-SEC-01, R-OPS-01). [Operator entry point and runbook](../../infra/tenant-deploy/README.md). The profile runs one complete installation per tenant; it does **not** add shared-backend multi-tenant authorization or a tenant switcher.

## Reproduction

Runtime source: `b35c4ea3080a5e875e994a0ff1840fe9d1d769f4`, unchanged by this ticket. Local production image `rizzforge:verify-b35c4ea` (`sha256:ca6b977111626c358dd04a241dd0a6c0ea2660b0b73fe2fcd1404999da2cfebb`) on Debian 13 Linux x86_64, Docker Engine `26.1.5+dfsg1`, Python `3.13.5`, host Node `20.19.6`, image Node `22.23.5`, PostgreSQL `17.12`. The two deployments used the real `bash /opt/rizzforge/entrypoint.sh` and `node apps/api/server.mjs` with no database or identity fixture writes. The profile uses a local Docker health command that probes `/readyz` with the configured Host header; in this environment the inherited fetch-based check failed with a custom port even when the published `/readyz` returned 200.

```sh
export TMPDIR="$HOME/.cache/rizzforge-round4/tmp"
RIZZFORGE_TEST_IMAGE=rizzforge:verify-b35c4ea test/tenant-deploy/run.sh
```

The test uses local images, the local Docker socket, and HTTP loopback only. Setup, invitation and session material is generated for these disposable installations and held in process memory, not printed. Service logs are captured privately and checked for known fixture credentials. No remote provider, pull, push, or second host was involved. The operator helper intentionally leaves resources intact on failure; only the proof harness removes the synthetic resources it names for the run.

| Expected | Observed |
| --- | --- |
| Refuse to adopt or overwrite a pre-existing volume, duplicate tenant name or stopped tenant's reserved port. | Pass. A nonempty volume retained its sentinel file and label without creating a cluster, container or network. Both duplicate requests were refused. |
| Confirm the allocated volume and runtime rather than an arbitrary process on a known port. | Pass. Both original receipts verified; substituting the sibling's allocation, container, bridge, port, installation fingerprint, or PostgreSQL system identifier was refused. Both databases had distinct system IDs, private Unix sockets and no TCP listener. |
| Bootstrap one independent installation owner on each tenant. | Pass. Sibling setup secrets returned 401 before setup. Both local tokens created different owners, workspaces, projects and devices; second setup returned 409 and both setup files disappeared. |
| No foreign admin or browser enrollment. | Pass in both directions. The sibling owner cookie could neither authenticate nor invite or approve. A local owner could neither approve a sibling attempt nor revoke a sibling device. Foreign invite proofs, receipts, activation grants, pairing proofs and enrolled browser cookies all failed on the other instance. Local human enrollment completed through real HTTP endpoints, including device fingerprint approval, activation and issuance of a browser session. |
| Enrolled agents and artifacts stay local; revocation does not affect sibling. | Pass. Real enrolled agent credentials worked only locally and the sibling's project/artifact was denied. A's browser and agent credentials and an outstanding browser proof failed after revocation. B's owner, browser and agent still worked; B could still pair. |
| Restart keeps the same deployment identity; stopped sibling does not block verification. | Pass. B verified while A was stopped; A retained its original PostgreSQL system ID and installation fingerprint after restart with no setup file. |

## Limits and other evidence

- This is real **deployment** isolation. The [shared-backend A09 proof](isolation-image.md) uses a synthetic second scope in one database to exercise reused pools and transport/worker boundaries. That second scope is not a supported second installation, and this ticket does not replace that proof or claim all of A09.
- Browser pairing is tested via the real HTTP endpoints with separate simulated browser sessions, not via browser UI automation. Separate browser profiles are required in operations: the browser cookie is scoped to host, not port. No same-profile tenant switching, Tailcat, external network reachability, or hosted A13 path was tested.
- Docker Engine 26 local loopback success does not validate shared-L2 isolation. Use Engine 28+ on shared networks; second-host reachability and independent release review remain open. The Docker host and operators are trusted; separate bridges are not an outbound network policy. No shared runtime or contract changes were made.
