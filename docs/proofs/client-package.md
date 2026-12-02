# Offline client package candidate

Scope: **A08 interop** (R-API-01, R-ONB-02) and the client artifact/signature portion of **A12** (R-OPS-01). This is a local candidate, not a release. Nothing was published, and no trusted release signer, key enrollment, trust-root distribution, or authorized release policy has been established by this proof.

## Build and verify

From a trusted repository checkout, choose the full source commit SHA independently. Run `infra/client-package/candidate.sh build "$SOURCE_SHA" "$NEW_DIR"`. The builder reads only the seven literal regular-file paths from the named commit's Git objects, not the working tree, an npm install, or a recursive export. The allowlist is the two agent-skill files, the REST CLI and its two modules, the runtime operation bindings, and the enrollment helper. No `node_modules`, container/web assets, transport companion, test fixtures, setup or device credentials, or signer keys are shipped. The package preserves the relative imports and uses only Node built-ins. Fixed ordering, entry modes, timestamps, uid/gid, ustar format, and a gzip header without name or timestamp make repeated builds byte-for-byte reproducible with the same toolchain.

The output directory contains `rizzforge-client.tar.gz` and `manifest.txt`. The canonical manifest binds the format, source commit, artifact name, compressed SHA-256, and Node minimum. To verify a signed candidate, run `infra/client-package/candidate.sh verify "$SOURCE_SHA" "$CANDIDATE_DIR" "$PINNED_PUBLIC_KEY"`. The verifier first compares the complete canonical manifest, then verifies `manifest.txt.sig` with the **independently pinned** single Ed25519 `.pub` key, principal `rizzforge-client`, and signature namespace `rizzforge-client-v1`. Do not use a key delivered with the bundle; do not extract an unsigned or failed bundle. Retain the verified files in a private directory between verification and extraction, and extract to a new private directory. The verifier authenticates the manifest and archive under the supplied pin; it does not prove who controls that key or replace comparing a rebuild from the expected commit. The builder/verifier has no signing action. Only the offline test creates a temporary key and signs; do not distribute that key or trust its signature for deployment.

## Runtime and platform

- **Client:** Node.js **22.19.0 or later**, a POSIX local filesystem supporting ownership and `0700` directories/`0600` files, and a human-approved HTTP loopback listener. The tested platform is **Linux amd64**; other platforms and Node versions were not verified. Node is not bundled. No npm install or rizzstack is needed. Use `node packages/enroll/agent.mjs` for enrollment and `node packages/client/rizzforge.mjs` for REST commands from the extracted root. Follow the included skill for post-enrollment use; a human must provision enrollment and approve the device fingerprint. Keep private input, token, and cursor files outside the package.
- **Build and verification:** Linux Bash, Git (SHA-1 repository, exact commit and selected blobs locally present), GNU tar, gzip, GNU coreutils, awk, and OpenSSH with `ssh-keygen -Y`. Verification itself does not require the Git objects, Node, Docker, or network access.
- **Live proof:** The offline tools plus host Node meeting the bound, curl, and a local Docker daemon. The image build may fetch pinned bases and locked npm dependencies; the live test is loopback-only from the client and does not involve a real provider.

## Evidence

Source commit `8db3c184531d2cc668f6ce59792ea46943339df4`. Build tools: Git 2.47.3, GNU tar 1.35, gzip 1.13, OpenSSH 10.0p2. Run from the repository root:

```sh
SOURCE_SHA=8db3c184531d2cc668f6ce59792ea46943339df4
bash -n infra/client-package/candidate.sh
bash -n test/client-package/run.sh
test/client-package/run.sh "$SOURCE_SHA" --offline
test/client-package/run.sh "$SOURCE_SHA" # put Node 22.19+ first on PATH
```

**Offline candidate: pass.** Two builds matched byte-for-byte, including the manifests; archive size **14,639 B** (budget 32 KiB), SHA-256 `6c153e1ff66bb28259914af003ca2ac1b1ad22f09047a59b019973acecbae5e5`. The archive contained exactly the seven expected regular files with contents matching the source commit, and both entry points were executable. A detached signature verified under the disposable out-of-band key. Verification rejected a missing signature, another pin, another source SHA, a rewritten SHA, modified archive bytes with and without an updated manifest digest, and a signature made in the companion namespace. Fixtures, keys and output artifacts lived in a private temporary directory and were removed by teardown.

**Live fixture: pass (1/1 TAP, about 7 seconds for the test).** Docker 26.1.5+dfsg1 built the `production` target from the named commit and ran image ID `sha256:e804c6256f2d6a369685acba11ef6befb06cba8217503849cea7c434a24515fb` on Linux amd64 with a new container and volume. Host and image Node were both v22.23.5. The runner launched the unchanged exact-commit `test/interop/interop.test.mjs` from the extracted installation; only the test's C0 contract JSON files were added to that working directory to check API parity. The test program and its HTTP fixture helper lived separately. Both entry points ran from the verified archive, not the repository or container filesystem. No rizzstack or transport companion was used.

The fixture exercised enrollment start and confirmation with human fingerprint approval and private bearer output; scoped `whoami`, briefing, claim and comment; denied observer writes and idempotent replays; SSE reconnect, invalid cursor handling, and revocation. Snapshot staging left the cursor unchanged, a cross-principal acknowledgment failed, and explicit acceptance advanced to the snapshot watermark before replaying the next event. Restart invalidated the prior history's cursor and receipt; a fresh accepted snapshot recovered streaming. The test checked known fixture secrets against entry-point output and container logs without printing them.

**Remaining gates:** Independent integration review and trusted signing/distribution require owner authorization. This proof does not cover published onboarding, a real provider or two-host transport, Windows/macOS, or the full A12 upgrade/recovery/SBOM/release gate.
