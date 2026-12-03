# Managed-v2 findings: release evidence

The [original operator report](managed-v2-live-planning-2026-12-03.md) covers one live DeepSeek account on `27729be`. The verification below used separate disposable installations and synthetic provider data.

| Finding | Verification |
| --- | --- |
| N1: Studio appears blocked after load | Chromium navigated directly to Studio, selected a requirement and criterion, then repeated the check over three full reloads. Send became usable each time without clicking Reload planning status. Zero provider calls or conversation writes occurred during those reads. |
| N2: status stays queued | One explicit Send produced a queued turn. The fixture held the upstream reply until the browser displayed queued, then released it. Studio displayed completed and the exact proposal ID from the terminal conversation. Counts were one entitlement check, one inference, one action. The approved digest and graph did not change at staging. |
| N3: missing consequence | A trusted click selected the glossy marker. The corresponding consequence appeared, the alternative was absent, and the decision was still open. Confirmation displayed that same consequence; the public detail read then returned the selected option ID. Separate browser cases cover keyboard selection, stale confirmation and read-only roles. |
| N4: historical launcher stop | [Historical lifecycle fixture](../../test/findings-legacy/README.md): stop by exact container IDs, retained volumes/receipts, refusal on mismatched ownership or unsupported layout. |
| N5: Docker-group operation | [Socket fixture](../../test/findings-operator/README.md): real root/nonroot contention and owner-only input import on a local rootful daemon. [Operator guide](../../infra/opencode-go/README.md). |

## Reproduce the UI checks

```sh
docker build --target production -t rizzforge:findings .
export RIZZFORGE_TEST_IMAGE=rizzforge:findings
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium
bash test/findings-shipped/run.sh
bash test/loop-browser/run.sh
```

Both passed with the unmodified production app image built at `812a4d2` (local config ID `sha256:55c12b681a4aa9e06521cce1a4afd7dc70406ee52194f88e926053eb78f9b9f9`), Node 22.19.0 and Docker 26.1.5 on Linux. The browser reached the real HTTP app on loopback. The Go worker and grant broker had no external network; a test-only transport supplied the response. The second suite also delayed the initial project read and legacy jobs feed and completed apply, approve, compile and release without reloading. The original operator's exact UI timing was not consistently reproduced by the initial fast baseline fixture. These results cover the shipped fixes, not new live inference.
