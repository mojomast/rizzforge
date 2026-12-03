# Contributor transport verification — N0 / V4–V6

## Integrated V5 continuation — 50a16d5

The extended disposable product fixture was run on merged source `50a16d53234ed3e91dc12943a5b820e574c5304b` plus the verification harness. Use the reproduction commands in the next section with this revision. Same Debian, Go, Node, PostgreSQL fixture, Playwright and local headless Chromium profile. No public relay, other host, real credentials or screenshot. **V5 is still partial:** the outcomes below are local fixture observations, not physical-host or production proof.

Both direct and forced-private-relay runs passed the expanded test. For relay, the separate agent's disco probe classified the path as relay before the outage. With the real product SSE open, the private fixture DERP server and its sessions were disabled. The stream ended after 3.001 s with a read error; this is consistent with the companion's three-second idle bound and is not proof of a remote FIN. A fresh agent whoami during the outage returned HTTP 502. While the relay was disabled, the local owner posted synthetic content and the product project snapshot advanced. After restoration, agent whoami recovered after 3.016 s. The actual CLI reused its pre-outage cursor directory and delivered the event at the exact post-outage snapshot sequence; these product events are invalidations and do not carry the message text. The human browser then posted a new synthetic message through the compiled companion and an already-open owner browser observed it without reload. The run does not prove every intervening sequence or cursor behavior across an API restart.

Revocation while an active human product stream was open ended that stream after 707 ms direct and 148 ms relay, measured from before the owner revoke call; relay ended with a connection error, not a client timeout. After restarting the real API on the same database and socket configuration, the original human's fresh whoami returned HTTP 502 in both modes. This is a fail-closed observation, **not** an independently classified 401/403 authorization response. After also restarting the fixture work gateway, the revoked human's new activation failed while a separately reactivated agent using the same durable database and bearer returned whoami 200. Activation's public error does not distinguish denial from every possible tunnel failure, although the agent control shows that the restarted gateway and API were functional. No explicit admission audit or same-device browser login after the second restart was observed. No separate OS-user attester test was added.

During development the first relay attempt resumed watches looking for message text, but product events contain only invalidations; after consuming available events the unbounded watch hit the 95 s test timeout. The corrected test compares the persisted product snapshot sequence and imposes a 10 s bound on each watch. This failed attempt is not evidence of relay failure. Product gateway and API are restarted sequentially rather than simultaneously; the manual socket cleanup occurs only after stopping this disposable API. Cursor history changes on API restart, so the test does not claim transparent cursor reuse across that restart. Fixture `PathMode` is a disco probe, not per-byte telemetry. The preexisting V4/V6 and separate-host limitations remain.

## Integrated source rehearsal — 59c1dc5

**Partial V4/V5 fixture evidence; V6 physical acceptance not run.** The earlier baseline below was superseded for this section only. Source `59c1dc5` was merged into this verification worktree; `test/contributor-transport/run.sh` builds the real `rizzforge-net` source, creates a fresh disposable Postgres 17 container/schema, starts `apps/api/server.mjs` twice (bootstrap then opt-in pinned ingress) and runs `TestContributorProduct` twice. The Go test owns an in-process Tailcat enrollment/work gateway, a private loopback DERP/STUN and independent synthetic human/agent identities. The human uses a separate **compiled** `contributor-listen` process; the agent uses a Go companion and the actual Node CLI. This is not the shipped Docker application image, a packaged/signed companion, separate physical hosts, or separate OS security principals. No external relay or real provider is used. No screenshot was taken.

Observed on Debian 13.8 x86-64, kernel `6.12.113+deb13-cloud-amd64`, Node 22.19.0, Go 1.27.4, PostgreSQL image `postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`, Tailcat v0.8.0 and pinned Tailscale version in `go.mod`. The local Chromium headless shell was from Playwright build 1200. Direct and forced-private-relay runs both passed; `PathMode` verified the **agent** disco probe as direct and relay respectively, not per-byte telemetry for the human. In each run: owner setup and real invitation/approval, distinct human and observer-agent enrollment; bad invite, wrong-device confirm and replay denial; human browser pairing through the compiled companion; synthetic post and interview answer through shipped Chat UI with the already-open owner browser observing both without reload; agent CLI whoami, scoped briefing and two sequential history-bound watches using one cursor directory; CSRF, foreign owner cookie, admin/foreign project route denials; and device revoke with an active real product SSE stream. The stream ended with a connection error, not a client timeout, after 225 ms direct and 512 ms relay measured from immediately before the owner revoke request. Fresh agent whoami remained usable; after work-gateway restart, a new human activation was denied. The timer includes the revoke request, but these samples do not establish a universal five-second guarantee or prove which internal mechanism closed the connection.

The runner uses actual API event history, not `contributor-fixture.mjs`'s heartbeat. Sequential CLI watches establish cursor reuse against existing product events; they do **not** establish a relay-outage resume or compare all sequence continuity. Revoked fresh browser HTTP, device state after API/database restart, companion restart, outage/reconnect on this integrated path, sustained sibling stream delivery, separate Linux user/socket isolation, CSRF combinations, invite expiry/lost-response, spoofing beyond the listed cross-session check, and a Pi response/proposal are **not tested** here. No two-host, production networking or release claim follows. Owner starts the interview over the local owner API; no live Pi model was invoked. The first copied fixture failed intermittent activation when the same human node was first started in-process and immediately reused by the executable; the current test closes enrollment companions and does not create a duplicate work-side human client. An intermediate strict clean-EOF assertion failed on connection reset; the final test accepts non-timeout connection errors and reports that distinction.

### Reproduce

Requires Docker with the pinned image already available or authorized image access, cached Go modules, Node >=22.19, installed Playwright and compatible local Chromium. Set the two browser paths to locally installed executables; do not publish the private scratch directory. `npm ci --offline` requires a populated cache. The generated studio bundle is a local build artifact, not a tracked screenshot or distribution artifact.

```sh
export TMPDIR="$HOME/.cache/rizzforge-contrib/tmp"
mkdir -p "$TMPDIR" && chmod 700 "$TMPDIR"
export PATH="$HOME/.local/node_modules/node/bin:$HOME/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.27.4.linux-amd64/bin:$PATH"
export GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off
export CONTRIBUTOR_PLAYWRIGHT="$HOME/.cache/rizzforge-contrib/tmp/chat-fit/node_modules/playwright/index.mjs"
export CONTRIBUTOR_CHROMIUM="$HOME/.cache/rizzforge-contrib/tmp/browsers/chromium_headless_shell-1200/chrome-headless-shell-linux64/chrome-headless-shell"
npm ci --offline --ignore-scripts --no-audit --no-fund
npm ci --offline --ignore-scripts --no-audit --no-fund --prefix apps/studio-client
(cd apps/studio-client && node build.mjs)
cp -a apps/studio-client/dist apps/web/studio-ui
./test/contributor-transport/run.sh
rm -rf apps/web/studio-ui
```

The test suppresses browser/CLI credential-bearing output and uses private temporary files; the container and scratch are removed on exit. This harness starts processes as the same Linux user and does not claim to test its socket against another OS principal. Never run it against an operator database. The test is not isolated in a network namespace; the relay is loopback and the pinned image/browser/module prerequisites must be obtained under the operator's own egress policy.

**Result: baseline fixture passed; integrated contributor transport not available and V4–V6 not passed.** This is an independent verification at base `98ad04620acb110946d61764e4b30b7061b7bf0c`, not a review or acceptance of a later integration. On inspection, `contributor-slice/tunnel` was at `fe8e2eed5d69d535c92462aa48e10c14688fc16c`; relative to the base it contained only `infra/contributor-net/README.md`, a proposed seam, not the integrated enrollment or forwarding runtime. Consequently no speculative tests of that unimplemented interface were added. Recheck the actual integrated head before relying on this assessment.

## Reproduction and observed baseline

On disposable Debian GNU/Linux 13.8, kernel `6.12.113+deb13-cloud-amd64`, x86-64, Go `1.27.4`, Tailcat `v0.8.0`, Tailscale `v1.105.0-pre.0.20261118173401-6a92f86aceb2`, the following built the existing candidate from the exact committed Git archive and exercised its shipped `keygen` and `companion` entry points. Go's system launcher in this environment defaults to Go 1.24.4 under `GOTOOLCHAIN=local`; select the installed 1.27.4 binary explicitly. The destination must not already exist; module dependencies must be cached. The temporary directory must be private and have sufficient space. No external host or real relay is used.

```sh
export TMPDIR="$HOME/.cache/rizzforge-contrib/tmp"
mkdir -p "$TMPDIR"
chmod 700 "$TMPDIR"
export PATH="$HOME/go/pkg/mod/golang.org/toolchain@v0.0.1-go1.27.4.linux-amd64/bin:$PATH"
mkdir -p "$TMPDIR/net-evidence-98ad046"
unshare -Urn ./infra/companion/candidate.sh build \
  98ad04620acb110946d61764e4b30b7061b7bf0c "$TMPDIR/net-evidence-98ad046/bundle"
sha256sum "$TMPDIR/net-evidence-98ad046/bundle/rizzforge-net-linux-amd64"
./test/transport/candidate-linux.sh "$TMPDIR/net-evidence-98ad046/bundle/rizzforge-net-linux-amd64"
```

The build and both profiles passed. The candidate SHA-256 was `42be5b8c7f043d0eac86659791ed9538fb63e35b784924f44d9f85d3f91f0841`. Direct: reopening with the same identity succeeded; both peers remained reachable with fixture DERP disabled; after in-process revoke, two streams closed in 1 ms each and fresh synthetic whoami and SSE were denied in 3 ms, while a sibling opened fresh API, SSE and WebSocket. Forced relay (`TS_DEBUG_NEVER_DIRECT_UDP=true`): relay loss closed two streams in 3.010 and 3.013 s; same-process whoami recovered in 69 ms after restoration and the fixture resumed with a synthetic cursor; revoke closed both streams in 1 ms and fresh whoami/SSE were denied in 2 ms; sibling fresh requests succeeded. These are samples, not latency guarantees. The script creates a user/network namespace and isolated veth; the in-process Go test owns a synthetic gateway and private DERP/STUN relay and calls `Gateway.Revoke`. It is not a product revoke operation. An earlier attempt with the system Go and `GOTOOLCHAIN=local` failed because it was 1.24.4; the explicit toolchain resolved it. A first packaging attempt also correctly refused an already-existing output directory; the above uses a new child directory.

The candidate is an unsigned local build, not a trusted release or signed distribution. No screenshot, credentials, external network endpoint or real workspace was used. Timings and result lines above are sanitized observations; no private configuration, address, key or bearer is retained here.

## Evidence mapping and remaining gates

| Check | Evidence and boundary |
| --- | --- |
| N0 | Existing F1 direct and private fixture relay paths exercised as above. The proposed N0 seam on the inspected tunnel head is documentation only; no integrated interface or direct/relay product fixture is demonstrated by this run. |
| V4 | **Not run / blocked on implementation.** F1 keygen and fixture activation are not owner invitation, human browser pairing, independent agent enrollment, app-role issuance, audited one-time redemption, scope isolation or spoof/replay/expiry/lost-response denial. |
| V5 | **Partial fixture evidence only.** F1 synthetic SSE/WebSocket cutoff and recovery do not prove same-origin app writes, CSRF and auth denial, product SSE history, durable revoke, gateway restart, app authorization after restart, tenant separation, or participant/operator control separation. The test reopens the companion with its identity before revocation, not the gateway or durable revoked state afterward. Its sibling checks fresh streams, not delivery of a new product event to a preexisting sibling subscription. |
| V6 | **Blocked / not run.** Neither shipped integrated Docker profile nor remote human/agent journey exists at the inspected heads; no distinct authorized hosts or operator-controlled real relay were provided. Same-kernel namespace is not two-host evidence. |

When an integrated head is provided, independently exercise the shipped server and companion against synthetic human and agent identities: separate invitations/credentials, approved and denied scopes, same-origin writes and CSRF controls, SSE resume, gateway and companion restart, relay interruption, durable device revocation and continued sibling event delivery. Run in both direct and forced private-relay fixture modes first. Record the actual head, artifact digest, topology, timings and failures without exposing credentials. Physical V6 remains a separately authorized two-host gate; see [two-host readiness](two-host-readiness.md) and [transport plan](../tailcat-contributor-plan.md).
