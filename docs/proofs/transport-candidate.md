# Linux companion candidate — A02 / A08 transport slice

This packages the existing `cmd/rizzforge-net` entry point, not a new client or a product release. The tested profile uses the F1 synthetic endpoints and in-memory revocation. See [F1](f1.md) for adapter boundaries and [T02](t02.md) for separate local T01/HTTP integration evidence.

## Build, sign and verify

Prerequisites: Linux amd64, the exact Go binary declared in `go.mod` on `PATH`, a pre-populated module cache matching `go.sum`, standard Linux utilities and OpenSSH `ssh-keygen` with SSHSIG support. Build disables module/toolchain downloads and uses a Git archive of the explicit full commit, not the working tree. It produces a Linux amd64 (v1), CGO-disabled raw executable and canonical `manifest.txt`. Two builds are checked for byte equality; this is reproducibility with the tested toolchain and dependencies, not independent supply-chain attestation.

```sh
commit=$(git rev-parse HEAD) # Use an independently approved full commit for release verification.
candidate=./infra/companion/candidate.sh
mkdir -p .tmp
export TMPDIR="$PWD/.tmp"
unshare -Urn "$candidate" build "$commit" .tmp/companion
unshare -Urn ./infra/companion/test-candidate.sh "$commit"
./test/transport/candidate-linux.sh "$PWD/.tmp/companion/rizzforge-net-linux-amd64"
```

For an authorized release signer only, pass an explicit Ed25519 private key. For consumers, obtain the expected commit and the signer public key **independently of the bundle**. Do not execute an artifact before verification, or use a writable-by-others directory for verification and execution.

```sh
$candidate sign "$commit" .tmp/companion "$authorized_ed25519_private_key"
$candidate verify "$commit" .tmp/companion "$independently_pinned_ed25519_public_key"
```

The bundle is `rizzforge-net-linux-amd64`, `manifest.txt`, and (after signing) `manifest.txt.sig`. Verification regenerates the manifest from the expected commit, fixed artifact name and SHA-256 of the actual binary; compares canonical bytes; then verifies the detached signature for the single pinned key and `rizzforge-companion-v1` namespace. Signing ignores the SSH agent. The offline test generates and deletes disposable keys, checks a reproducible build and successful verification, and rejects unsigned, wrong-signer, wrong-commit, wrong-namespace and artifact/manifest substitution cases. **Trusted release signing is blocked:** no authorized key or independently approved signer pin was supplied. A disposable signature is not a release signature.

## Runtime scope

The candidate runtime harness launches real `keygen` and `companion` processes in an isolated user/network namespace. The synthetic Go test owns the Tailcat work gateway and private DERP/STUN fixture and calls `Gateway.Revoke` directly; it does not add a revocation endpoint to the binary. Fresh authenticated reads with private DERP stopped demonstrate direct connectivity; the relay profile sets `TS_DEBUG_NEVER_DIRECT_UDP=true` and tests stream interruption on relay loss, recovery in the same companion process and cursor resume. Reopening on both profiles uses the same file and checks that the node can still activate and identify itself. The revocation probe measures active SSE/WebSocket closure and fresh whoami/SSE denial against a five-second bound; a different authorized sibling must still open fresh whoami, SSE and WebSocket requests.

Local sample from source `368ab1b2ed2cdf237b703fef68a76f166442bb30`: Debian 13, Linux `6.12.113+deb13-cloud-amd64`, amd64, Go `1.27.4`, OpenSSH `10.0p2`, Tailcat `v0.8.0`, Tailscale `v1.105.0-pre.0.20261118173401-6a92f86aceb2`. The binary SHA-256 was `42be5b8c7f043d0eac86659791ed9538fb63e35b784924f44d9f85d3f91f0841`. Both profiles passed: revoked streams closed in about 1 ms in that run; loss of the private relay closed streams in about 3 s, and the companion answered whoami about 3 s after relay restoration. These are local samples, not service guarantees.

Same-kernel namespaces and a private fixture relay do not prove real split-host, NAT/firewall, public relay or production availability. **Distinct-host testing was not run** because no distinct authorized hosts were supplied. This lane does not establish invitation lifecycle, human/agent session separation, durable revocation across process or database failure, product event retention, or published interop. A02/A08 remain partial.
