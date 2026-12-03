# Run the disposable contributor Docker host profile (Linux amd64)

This opt-in profile runs the **production app and its bundled PostgreSQL** in a fresh Docker volume. It is for a single authorized Linux rehearsal host with synthetic data, not a public dashboard or a production deployment. It does not mount or migrate an existing workspace. Keep the normal local installation and backups separate.

## Reproduce the browser + agent rehearsal

Prerequisites: a local rootful Docker daemon on the standard Unix socket, a trusted Linux amd64 operator shell, a locally built app image, Go 1.27.4 and its cached modules, Node, and local Playwright and Chromium. The image tag is only a lookup: the script checks the configured ID before starting the container. The example pins the combined preview image from `ca92c82`. For your own build from the reviewed source, set `RIZZFORGE_CONTRIBUTOR_IMAGE` to its local tag and `RIZZFORGE_CONTRIBUTOR_IMAGE_ID` to its verified local config ID after sourcing the example. A build on another host may have a different ID. No public relay or paid service is required.

From the repository root, in the authorized operator shell:

```bash
export TMPDIR="$HOME/.cache/rizzforge-contrib/tmp"
install -d -m 0700 "$TMPDIR"
source infra/contributor-docker/profile.env.example
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/node_modules/playwright/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/chrome-headless-shell
bash infra/contributor-docker/rehearsal.sh
```

The default runs direct and forced private relay **sequentially**. For one pass set `RIZZFORGE_CONTRIBUTOR_DOCKER_PATH=direct` or `relay`. The existing Go DERP/STUN fixture binds IPv4 loopback; the native gateways and companions run on the same kernel and use only that private region. No production container uses host networking. The test uses the existing contributor Chromium journey and agent CLI, and leaves out the separate relay-outage test. The only per-run persistent Docker resource is a fresh labelled data volume, used for one running app at a time. The launcher stops the owner-only app before starting the contributor-enabled app on **that same disposable volume**.

The pass reports the built companion SHA-256, probe mode, browser post and answer observed by the owner, agent CLI whoami/briefing and two cursor-bound event watches, and stream close time after owner revocation. Secrets, request bodies, local endpoint details and browser artifacts are suppressed. The `org.rizzforge.contrib.run` label and random `rfd.*` directory tie cleanup to the specific run; no global prune is used.

## Operator-controlled workflow

For an interactive rehearsal with an already approved private loopback DERP fixture, the same launcher can be driven in stages. Use the same environment as above. Select two **distinct free ports** for the owner and human companion. Leave the agent on its own third port. The example ports below are arbitrary and are not published by Docker.

```bash
profile=infra/contributor-docker/host.sh
run=$("$profile" init)
owner_port=17410
human_port=17411
"$profile" start-owner "$run" "$owner_port"
"$profile" owner-proxy "$run" "$owner_port" &
owner_proxy=$!
```

1. In a dedicated **owner** browser profile, visit `http://127.0.0.1:17410/setup`. Use the initial setup credential only through protected local delivery. As an operator, `docker exec "rizzforge-${run##*/}" cat /data/setup-token` can be **redirected** to a new mode-`0600` file in the private run directory (`umask 077` first); do not print it, log it, pass it as an argument, or share it with a participant. Remove the temporary copy immediately after setup. Create a synthetic workspace; obtain its workspace ID from the authenticated local session (`GET /internal/session`, `actor.workspaceId`). Use the workspace ID, not the project ID.
2. Generate one-day TLS material and enable the in-container contributor listener. The owner origin does not change:
   ```bash
   "$profile" prepare "$run" "$WORKSPACE_ID" "$human_port"
   "$profile" start-contributor "$run" "$owner_port"
   ```
3. Start the two pinned Tailcat gateways using `RIZZFORGE_CONTRIBUTOR_LOCAL=1 rizzforge-net gateway /path/to/private-gateway.json`. The [fixture](../test/transport/contributor_docker_test.go) shows the exact Go config used. In gateway `Enroll` and `Work` configs set the same workspace and `Contributor.Origin` (`http://127.0.0.1:17411`), use **different** fresh Tailcat node identities/PSKs and use the approved loopback DERP region. The enrollment config contains only the exact preauthorized public enrollment nodes, obtained from `rizzforge-join prepare`; the work config has no static `WorkPeers`. Each `Contributor.Hop.Socket` is `$run/hop/api.sock`. Read `ServerSHA256` from `$run/gateway/server-pin`; use `$run/gateway/enroll.{crt,key}` and `$run/gateway/work.{crt,key}` for the respective hops. Keep gateway settings and Tailcat address outputs mode `0600`, give the participant only the appropriate protected transport handoff, and never reuse an identity across the two gateways or across participants. If you don't have an approved loopback DERP fixture, use the automated rehearsal instead; do not substitute a public relay.
4. Issue and approve separate **human** and **agent** invitations through the owner’s **People & devices**. Follow [private contributor join](contributor-private-join.md). Verify the instance fingerprint, invitation purpose and exact device fingerprint separately. Use a distinct browser profile for the companion: ports alone do not isolate cookies. Do not use the owner profile for chat as a contributor, or share agent localhost/credentials with the human.
5. Stop the gateway and participant companion processes you started, close the rehearsal browser profiles, and stop the foreground owner proxy. Destroy only this run:
   ```bash
   kill "$owner_proxy"
   wait "$owner_proxy" || true
   "$profile" destroy "$run"
   ```
   `stop` is available instead of `destroy` if you intentionally need to keep the disposable data and keys temporarily. A failed or interrupted automated run should clean itself up; after a force kill, locate the specific `rfd.*` run and use its matching `destroy` command. Never remove another run’s container or use `docker volume prune`.

### Isolation and limits

- The production container runs as `999:999` with all capabilities dropped, `no-new-privileges`, `--network none` and **no published ports**. PostgreSQL does not listen on TCP. The ordinary app binds **container loopback** only. This avoids relying on Docker loopback port-publishing behavior on older daemons.
- Contributor ingress is TLS over a separate Unix socket only. The app gets a read-only mount of server credentials and the two **public client certs**, plus the dedicated writable socket directory. It never receives gateway private keys. The owner traffic uses a **different** Unix mount and a host bridge bound only to `127.0.0.1`. No Docker socket, host networking, broad bind mounts or host credentials enter the production container.
- The operator directory is mode `0700`; the shared Unix socket directory is setgid mode `2750`, with mode-`0660` sockets. The specific owner/operator shell’s host group is used for socket access. Short-lived, network-disabled permission helpers act only on the fresh run directory; they are not persistent services. Run this only with trusted same-host operator processes: this rehearsal does not isolate the owner from an operator or another process under the same OS identity. A live deployment would need separately managed OS identities and certificate lifecycles. Loopback HTTP cookies are not general HTTPS deployment guidance.
- Rehearsal proof does **not** cover distinct physical hosts (V6), trusted release signatures, public distribution, live Pi, or a claim of universal revocation timing. See the separate [transport evidence](proofs/contributor-transport.md) for the outage gate, not this Docker run.

## Recorded result

Tested on Linux amd64 `6.12.113+deb13-cloud-amd64`, Docker `26.1.5`, Go `1.27.4`, Tailcat `v0.8.0`, Node `20.19.6` on the host, Playwright `1.57.0`, Chromium `143.0.7499.4`. Image: `rizzforge:contrib-r4` as supplied for `50a16d5`, ID `sha256:e076656cbe823c63f1f046bf32b603cabe935846f8a3063dd0b01f9580c0396d`. Compiled `rizzforge-net` SHA-256: `9d0fe2f9b3e8da301af141127fe809aee3b6ea9764223a188055dbca2948de2b`.

| Test | Tailcat disco | Revoked SSE ended after start of owner revoke |
| --- | --- | --- |
| Production Docker, direct | `direct` | 702 ms |
| Production Docker, forced private relay | `relay` | 379 ms |

Both passes used production owner approval, pinned mTLS ingress and a compiled human companion. The Chromium participant posted a chat message and answered an interview question; the distinct owner browser observed both without reload. The agent used an independent enrollment and worked after the human was revoked. Scoped routes denied a foreign project, owner cookie and prohibited setup/recovery/provider paths; a Unix connection without a client certificate did not reach ingress. Restarting the work gateway did not re-admit the revoked node.
