# Notice provenance follow-up (A12 / R-OPS-01)

Scope: the 39 records with no collected legal files in the Linux/amd64 inventory for `bdd33952def2908a040b446cecad971de649b9e4`. This is evidence collection, not a license determination, coverage of all obligations, or release approval.

| Baseline records | Production scope | Evidence and disposition |
| --- | --- | --- |
| 26 `@esbuild/*@0.28.2` | `linux-x64` build-only; 25 other platform packages absent | Each platform tarball has no standalone license. The upstream release Makefile builds `./cmd/esbuild` for each platform, and the official package provenance binds each locked tarball SHA-512 to [`evanw/esbuild@609683d`](https://github.com/evanw/esbuild/tree/609683d892977362a0f99026cb74b96263d728a9). Use that source tree's `LICENSE.md` (also byte-identical to `npm/esbuild/LICENSE.md`). An instrumented build of the same Docker recipe showed `linux/x64`, only `@esbuild/linux-x64` installed, and the binary reporting `0.28.2`. The draft build then removes the entire draft-client directory before production `COPY`. The generated browser bundle **is** shipped; this is not a bundle composition or bundled-Go-license analysis. |
| 4 `@earendil-works/pi-{agent-core,ai,schema,telemetry}@1.7.0` | Shipped npm installs | The four provenance subjects match the locked tarballs and point to [`earendil-works/pi@fb0fe82`](https://github.com/earendil-works/pi/tree/fb0fe823539f6d04850f6e34748c01f01f212e1f), release `v1.7.0`. Collect the official root `LICENSE`. `pi-schema` additionally ships `package/THIRD_PARTY_NOTICES/typebox-LICENSE`; the previous filename-only collector missed it. Keep these two origins separate. |
| AWS `credential-provider-http@3.972.89`, `credential-provider-login@3.972.94`, `nested-clients@3.998.5` | Shipped npm installs | The registry version records have no `gitHead` or build-provenance attestation. Match official monorepo publish commits by package name, exact package version and byte-identical tarball README in `packages-internal/<name>`: [`v3.1182.0`](https://github.com/aws/aws-sdk-js-v3/tree/f7aa731022bb14845455077992d1ce9c3a7d5422) for HTTP and [`v3.1177.0`](https://github.com/aws/aws-sdk-js-v3/tree/8ce96b9eee28d4dacf268ab9918e8f8bb6c8e41f) for login and nested clients. Collect the upstream root `LICENSE` at those commits. This is release-source corroboration, not a signed artifact-to-source link. |
| `data-uri-to-buffer@4.0.1`, `pg-types@2.2.0`, `pgpass@1.0.5` | Shipped npm installs | Their own locked tarballs contain full copyright and permission text in `package/README.md`. Collect the exact README bytes (no heuristic scans or text substitutions). |
| `standardwebhooks@1.4.1` | Shipped npm install | [`standard-webhooks/standard-webhooks@1b26aca`](https://github.com/standard-webhooks/standard-webhooks/tree/1b26acab97e04d7350341a632999ef3d45fea966) is bound by the npm provenance subject. The JS manifest declares MIT, but the source root `LICENSE` is Apache 2.0. Retain the upstream file as context only, mark `review-required`, and obtain upstream clarification. |
| `proxy-agent-negotiate@1.1.0` | Shipped npm install | The tarball and [`TooTallNate/proxy-agents@b7e5f7c`](https://github.com/TooTallNate/proxy-agents/tree/b7e5f7ccce1a3ac5b339cc4c587974e8989cbc16) at the provenance commit have no notice in the package directory or at the repository root. The manifest's MIT declaration is not the missing text. Other packages' licenses are not substitutes. Obtain the notice from upstream. |
| `github.com/go4org/plan9netshell@v0.0.0-20250324183649-788daa080737` | Absent from Linux/amd64 production and from the selected `rizzforge-net` dependency list | The zip and exact [`go4org/plan9netshell@788daa0`](https://github.com/go4org/plan9netshell/tree/788daa080737944a6cb6526e996cde8f677b97a8) tree contain a copyright/SPDX header, not complete notice text. Keep the gap explicit; do not substitute the fork parent's license. Plan 9 was not built or assessed. |

At pin enrollment, the 32 npm SLSA bundles (26 esbuild, four Pi, standardwebhooks and proxy-agent-negotiate) passed Sigstore verification using npm 10.8.2's bundled `sigstore` verifier and its TUF trust data. Subjects were separately checked for exact npm purl and locked SHA-512, and their source URI and commit against the repos above. The inventory replays **reviewed** version/name/artifact pins and exact legal-file SHA-256; it does not fetch or reverify mutable attestations or tags at runtime. Re-enroll changed artifacts instead of copying a pin forward. Missing or altered pinned notice bytes cause inventory generation to fail, including when fetching is enabled. `not-observed` is deliberately weaker than `absent`: another build could bundle code not seen as an installed package. Recipe-based esbuild labels apply only to the reviewed Dockerfile and draft-client lock digests. Go companion selection is for the recorded toolchain and Linux/amd64 checkout, separate from the Docker image.

## Reproduce / handoff

Environment: Linux amd64, Docker 26.1.5, Go 1.27.4, Python 3.13.5. Use an exact clean candidate checkout and local Linux/amd64 production image built from its Git archive; see [candidate supply evidence](release-candidate-supply.md) for Go cache priming, Docker build and SBOM schema inputs. Existing npm cache entries can be copied into `.tmp/supply-chain/npm-cache/` without modifying the original cache. The first run may GET missing pinned tarballs and notice files; neither replay nor cache validation needs a network request. `notices.json` links each collected original file, its verification origin and digest, and the observation scope. A `collected` status only means files were collected, not that legal review passed. Look at both `missing` and `review-required` before release.

```sh
python3 -B -m unittest discover -s test/supply-chain -v
python3 -B infra/supply-chain/inventory.py --source "$CANDIDATE" --image "$image" \
  --out notices-candidate --fetch-npm --fetch-notices
python3 -B infra/supply-chain/inventory.py --source "$CANDIDATE" --image "$image" \
  --out notices-replay
a=.tmp/supply-chain
diff -qr "$a/notices-candidate" "$a/notices-replay"
(cd "$a/notices-candidate"; sha256sum -c --quiet SHA256SUMS)
python3 -B test/supply-chain/validate_sboms.py "$a/feeds" "$a/notices-candidate"
jq -r '.[] | select(.status != "collected") | [.scope,.name,.version,.status] | @tsv' \
  "$a/notices-candidate/notices.json"
```
