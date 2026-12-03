# Run the disposable contributor Docker host profile (Linux amd64)

This opt-in profile runs the **production app and its bundled PostgreSQL** in a fresh Docker volume. It is for a single authorized Linux rehearsal host with synthetic data, not a public dashboard or a production deployment. It does not mount or migrate an existing workspace. Keep the normal local installation and backups separate.

## Reproduce the browser + agent rehearsal

Prerequisites: a local rootful Docker daemon on the standard Unix socket, a trusted Linux amd64 operator shell, a locally built app image, Go 1.27.4 and its cached modules, Node, and local Playwright and Chromium. The image tag is only a lookup: the script checks the configured ID before starting the container. The example pins the combined preview image from `ca92c82`. For your own build from the reviewed source, set `RIZZFORGE_CONTRIBUTOR_IMAGE` to its local tag and `RIZZFORGE_CONTRIBUTOR_IMAGE_ID` to its verified local config ID after sourcing the example. A build on another host may have a different ID. No public relay or paid service is required.

From the repository root, in the authorized operator shell:

```bash
export TMPDIR="$HOME/.cache/rizzforge-contrib/tmp"
install -d -m 0700 "$TMPDIR"
source infra/contributor-docker/profile.env.example
export RIZZFORGE_CONTRIBUTOR_IMAGE=rizzforge:local
export RIZZFORGE_CONTRIBUTOR_IMAGE_ID=$(docker image inspect -f '{{.Id}}' "$RIZZFORGE_CONTRIBUTOR_IMAGE")
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/node_modules/playwright/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/chrome-headless-shell
bash infra/contributor-docker/rehearsal.sh
```

The test script defaults to two offline passes, direct and forced private relay. Set `RIZZFORGE_CONTRIBUTOR_DOCKER_PATH=direct` or `relay` for one offline pass. Set it to `hosted` to run the same Chromium and agent CLI checks with a **Tailscale-hosted relay** and direct UDP disabled. Use synthetic data for that pass and allow outbound access from the host processes. The offline test relay binds IPv4 loopback. All passes run on a single kernel and use a fresh labelled data volume. The launcher stops the owner-only app before starting the contributor-enabled app on **that same disposable volume**.

The pass reports the built companion SHA-256, probe mode, browser post and answer observed by the owner, agent CLI whoami/briefing and two cursor-bound event watches, and stream close time after owner revocation. Secrets, request bodies, local endpoint details and browser artifacts are suppressed. The `org.rizzforge.contrib.run` label and random `rfd.*` directory tie cleanup to the specific run; no global prune is used.

For a small live check without starting the app, send two synthetic enrollment requests through the hosted relay to a test-only Unix listener. The test checks the relay path and expects the synthetic invitation to be denied.

```bash
RIZZFORGE_TEST_HOSTED_RELAY=1 TS_DEBUG_NEVER_DIRECT_UDP=true \
  go test ./test/transport -run '^TestContributorDefaultRelay$' -count=1
```

## Operator-controlled workflow

When you enable contributor transport, the gateways default to **Tailscale's hosted Tailcat relays**. No Tailscale account or self-managed relay is required. The native gateway and companions need access to the [Tailcat relay map](https://tailcat.dev/derpmap.json) and the selected relay over HTTPS. Where UDP is available, Tailcat tries a direct encrypted connection. The shared relays carry end-to-end encrypted traffic as a rate-limited, best-effort fallback. The dashboard and database stay on their existing local interfaces. Use the same environment as above, with `jq` for the gateway setup below. [Tailcat v0.8.0 documentation](https://github.com/tailscale/tailcat/blob/v0.8.0/README.md)

Select two **distinct free ports** for the owner and human companion. Leave the agent on its own third port. The example ports below are arbitrary and are not published by Docker.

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
3. Start the two Tailcat gateways with separate node keys and pre-shared keys. Have each participant run `rizzforge-join prepare` on their own machine. Replace `$ENROLL_NODE` below with the verified **public** enrollment node. The example authorizes one participant. To authorize a separate agent, include its independently verified public node in `EnrollPeers` too.

   ```bash
   umask 077
   go build -trimpath -o "$run/rizzforge-net" ./cmd/rizzforge-net
   "$run/rizzforge-net" gateway-keygen "$run/enroll-identity.json"
   "$run/rizzforge-net" gateway-keygen "$run/work-identity.json"
   jq -n --arg run "$run" --arg workspace "$WORKSPACE_ID" \
     --arg origin "http://127.0.0.1:$human_port" --arg node "$ENROLL_NODE" \
     --arg pin "$(<"$run/gateway/server-pin")" \
     --slurpfile enroll "$run/enroll-identity.json" --slurpfile work "$run/work-identity.json" '
     def gateway($mode; $identity): {
       Mode: $mode, Workspace: $workspace, Identity: $identity,
       Contributor: {
         Origin: $origin,
         Hop: {
           Socket: ($run + "/hop/api.sock"), ServerSHA256: $pin,
           ClientCertFile: ($run + "/gateway/" + $mode + ".crt"),
           ClientKeyFile: ($run + "/gateway/" + $mode + ".key")
         }
       }
     };
     {
       Enroll: (gateway("enroll"; $enroll[0]) + {EnrollPeers: [$node]}),
       Work: gateway("work"; $work[0]),
       EnrollAddressFile: ($run + "/enroll-address.json"),
       WorkAddressFile: ($run + "/work-address.json")
     }' > "$run/gateway.json"
   RIZZFORGE_CONTRIBUTOR_LOCAL=1 "$run/rizzforge-net" gateway "$run/gateway.json"
   ```

   The two `gateway-keygen` commands print the respective public keys. Use them as the independent gateway pins in the participant handoffs. Read the JSON string values from the two address files into those handoffs using protected files. The addresses contain secrets, so keep the configs, outputs and handoffs mode `0600`. Avoid printing them.

   Omit `Region` to use the hosted default, **New York (301)**. The default stays fixed across restarts so an enrolled device can keep using its handoff. To select a closer region, set the same `Contributor.HostedRegionID` in both gateway configs to an ID from the [official map](https://tailcat.dev/derpmap.json). If you change regions after enrollment, issue new handoffs and invitations, have each participant join using a new state directory, and revoke the previous devices. The gateway command creates address files exclusively, so use new output paths when restarting. For an offline rehearsal, give both gateways an explicit loopback `Region` as shown in the [test fixture](../test/transport/contributor_docker_test.go), or use the automated offline script above. The companion's `origin` is local to each participant. Participants on different machines may use the same configured human port.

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
- Rehearsal proof covers one Linux host. Physical split-host verification (V6), deliberate relay interruption, trusted release signatures, distribution, and live Pi have separate evidence requirements. See the [transport evidence](proofs/contributor-transport.md) for the outage gate.

## Recorded result

Tested on Linux amd64 `6.12.113+deb13-cloud-amd64`, Docker `26.1.5`, Go `1.27.4`, Tailcat `v0.8.0`, Node `20.19.6` on the host, Playwright `1.57.0`, Chromium `143.0.7499.4`. Image: `rizzforge:contrib-r4` as supplied for `50a16d5`, ID `sha256:e076656cbe823c63f1f046bf32b603cabe935846f8a3063dd0b01f9580c0396d`. Compiled `rizzforge-net` SHA-256: `9d0fe2f9b3e8da301af141127fe809aee3b6ea9764223a188055dbca2948de2b`.

| Test | Tailcat disco | Revoked SSE ended after start of owner revoke |
| --- | --- | --- |
| Production Docker, direct | `direct` | 702 ms |
| Production Docker, forced private relay | `relay` | 379 ms |

Both passes used production owner approval, pinned mTLS ingress and a compiled human companion. The Chromium participant posted a chat message and answered an interview question; the distinct owner browser observed both without reload. The agent used an independent enrollment and worked after the human was revoked. Scoped routes denied a foreign project, owner cookie and prohibited setup/recovery/provider paths; a Unix connection without a client certificate did not reach ingress. Restarting the work gateway did not re-admit the revoked node.
