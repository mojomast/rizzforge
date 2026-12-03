# Contributor transport verification — N0 / V4–V6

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
