# Integration record

Clean public baseline: `e2e8474c94129d9bbad293786bf677d70ba74633`. The supplied working directory contained no checkout or user changes. Integration branch `build/self-hosted-slice`. C0 freeze: `8ccd2dc`. Operation schemas, global manifests and the service integrator are owned by Astra. Each implementation lane writes to its own git worktree.

OpenCode's configured model catalog returned `openai/gpt-6.2-astra`, `openai/gpt-6.2-sol` and `openai/gpt-6.1-terra`. F0–F3 and the first core/board tickets launched using the `general` subagent and the explicit Sol model. Project profiles use `.opencode/agents/{sol,terra}.md`. The first named Sol launch returned `Agent not found`; the UI ticket was recovered with the explicitly selected Sol model. The subsequent named Sol client session and named Terra reviews completed. No broader tool permissions were required.

| Lane | Child session | Inputs, ownership and acceptance |
| --- | --- | --- |
| F0 Sol | `ses_dc73abc32ffeqDn29rykKo0Q2J` | baseline, architecture; Docker, infra, recovery; A01/A12 |
| F1 Sol | `ses_dc73abc2cffeHRO6jJwGXl0lwb` | baseline, tagged Tailcat, connect; Go module, transport and companion; A02/A08/A09 |
| F2 Sol | `ses_dc73abc28ffe816VurKMmc4slO` | baseline, GitHub rules, verified tuples; isolated provider code/fixtures; A07/A09/A10 |
| F3 Sol | `ses_dc73abc24ffek5synWH8YmKoXD` | baseline, Studio, Pi, Yjs; planner package and fixtures; A03/A04 |
| T01 Sol | `ses_dc73a3b40ffeLYmQrWk0HKGQzh` | baseline, local pg interface; identity migrations/auth and tests; A01/A02/A09 |
| T05/T07 Sol | `ses_dc73a3b2effezJpmFc6mf4dAeX` | baseline, approved snapshot/reducer interface; compiler, board and decisions; A05/A06/A07 |
| UI Sol | `ses_dc733a4c3ffedn9wqtgRj6ABfg` | baseline, local projection and tracked public mutations; web client/global styles; A01/A03–A07/A12 |
| Review Terra | `ses_dc736c2a1ffekMA414zuXqsCJj` | C0 freeze, independent trust-boundary fixtures and review; A01/A02/A07/A09/A12 |

Each lane's commands, results and unresolved proof belong in `docs/proofs/`. Synthetic work is allowed before external gates; no production capability is enabled merely because a ticket exists.

## Integrated handoffs

The history keeps the original lane commits and affected paths. For each SHA, `git show --stat <sha>` lists the exact change. The proofs link commands, measurements and remaining issues. All implementation rows used Sol; the independent rows used Terra.

| Assignment | Base → handoff | Child session (additional lanes) | Evidence |
| --- | --- | --- | --- |
| F0 / F1 | `e2e8474` → `fffb139` / `5d10b90` | above | [F0](proofs/f0.md), [F1](proofs/f1.md) |
| F2 / F3 | `e2e8474` → `27d1d03` / `8baeb24` | above | [F2](proofs/f2.md), [F3](proofs/f3.md) |
| Identity / board / web | `e2e8474` → `c6de24f` / `5b54513` / `5a345f2` | above | [identity](proofs/t01.md), [board](proofs/t05.md), [UI](proofs/ui.md) |
| Contract-independent review | `8ccd2dc` → `b0339b8` | above | [review](proofs/terra.md) |
| Client and events | `e1b2326` → `fd87e51` | `ses_dc7337bb6ffe1X9EdqNSsukOe7` | [CLI](client.md) |
| F3 draft service | `9855dc2` → `a13d4c4` | `ses_dc7322fceffe5eBTIAZ4iwmuy6` | [sync](proofs/sync.md) |
| Windows and HTTP bindings | `9855dc2` → `a88727d`; `bb1ed8f` → `e8dd0f2` | `ses_dc731c147ffedUMeVDG7mZKhNf`, `ses_dc72ba616ffen9NSlAdbJpMGFt` | [window API](proofs/window-api.md) |
| Participant UI and helper | `2b88001` → `41e451f` | `ses_dc73115eeffegOi66JKqHu8mgC` | [onboarding](onboarding.md) |
| Independent runtime review | `19fccc7` → `aae7ce3` | `ses_dc72fd0dfffe5a4ciOTuKvr9L7` | [revocation and races](proofs/terra-runtime.md) |
| Parked journey | `adf86e4` → `34753e2` | `ses_dc72f011dffeieS373PYeAkM2x` | [journey](proofs/journey.md) |
| Local owner recovery | `a0e5691` → `9d48b2d` | `ses_dc72e1c50ffepnmf6p09qXq6AR` | [recovery](proofs/owner-recovery.md) |
| Graph authorship | `a0e5691` → `6a7fde1` | `ses_dc72d2ac3ffep2MoqrTXFRnry4` | [graph](proofs/graph.md) |
| Independent screenshots | `dbc7315` → `04f7406` | `ses_dc72d4aceffeVYqD2L236BJGW0` | [screenshots](proofs/screenshots.md) |
| Browser collaboration | `659ed4c` → `544c7d6` | `ses_dc72c513cffeVMwK0D0ueL8jaK` | [two-client browser](proofs/draft-browser.md) |
| Quarantined restore | `d0b6b52` → `bd413fb` | `ses_dc72a00e5ffeMW8ojkYznAEHum` | [restore and upgrade](proofs/product-restore.md) |
| Independent axe + README review | `26667f2` → `f7cc2fb` | `ses_dc726579bffetYllZDhXS2yn9q` | [screenshots](proofs/screenshots.md) |
| Live local review surfaces | `26667f2` → `d78ab3e` | `ses_dc725c797ffeF1sd6ENvo2drTY` | [Mission Control](proofs/mission.md) |
| Dependency inventory | `26667f2` → `9161dc2` | `ses_dc725c76affeJ4QOl62W0d1LPs` | [supply chain](proofs/supply-chain.md) |
| Tailcat-to-API binding | `26667f2` → `0b3dfd1` | `ses_dc725c766ffe1ZOtpW8N6W7dBi` | [direct and private relay](proofs/t02.md) |
| CLI live local journey | `3e32608` → `1b12b58` | `ses_dc71f3667ffeXCHxnThHquZFD9` | [interop](proofs/interop.md) |
| Decision routing | `3e32608` → `2f1f595` | `ses_dc71f359fffenNGeglvfokHjT3` | [inbox](proofs/decision-inbox.md) |
| Independent final trust review | `88210e7` → `cde1df0` | `ses_dc71c149effeRpD2E8xDDiyNP6` | [findings](proofs/trust-final.md) |

## Delivery checks

### Resumed backend engineering

Astra `openai/gpt-6.2-astra` resumed session `ses_dc73c35cdffe3k3q5Rgw8ZHniH`. The checked-in Sol and Terra agent configurations select `openai/gpt-6.2-sol` and `openai/gpt-6.1-terra`. `368ab1b` was fetched from draft PR #1 (both starting checks green). Each `resume/*` lane had its own worktree; the lead retained shared contracts, worker authorization, CI integration and the [redesign handoff](backend-handoff.md). No web assets were edited by the backend lanes.

| Lane / privately owned changes | Base → implementation / review head | Child session and proof |
| --- | --- | --- |
| Sol: Pi adapter/wallet + PG tests | `368ab1b` → `bfb8cc2` | `ses_dc6f6cdf4ffejcuJkQa40Cp6ed` · [A04](proofs/pi-controls.md) |
| Sol: source CLI / agent skill | `368ab1b` → `c9ef1c6` | `ses_dc6f6cdd0ffe4Khum20eCLSIIA` · [A08](proofs/agent-resync.md) |
| Sol: CLI history receipts / restart | `475743d` → `6896b76` | `ses_dc6ed9c59ffejXw9dPhn4uzl8K` · [A08](proofs/resync-history.md) |
| Sol: transport tests and companion packaging | `368ab1b` → `d0606b2` | `ses_dc6f6cda1ffeY5Rd7IN67ES1Zx` · [A02/A08](proofs/transport-candidate.md) |
| Sol: action pins, offline image verification | `368ab1b` → `0936ac8` | `ses_dc6f6cda0ffeGG66bALeN5zP1W` · [A12](proofs/release-candidate-supply.md) |
| Sol: workflow tests, window projection | `368ab1b` → `1684b09` | `ses_dc6f6cd9fffeLm8ZaAH32pFmWt` · [A03/A06/A09/A11](proofs/workflow-candidate.md) |
| Sol: provider adapter and broker policy | `368ab1b` → `4cd35d9` → `09adc64` | `ses_dc6f6cd60ffeOtHHUxyojwm110` · [A07/A10](proofs/provider-rules.md) |
| Sol: preview recovery fixtures | `368ab1b` → `a124d7d` | `ses_dc6f6cd5fffeTN2AlF6rEN4nt0` · [A06/A12](proofs/preview-upgrade.md) |
| Sol: worker DB proof (no worker implementation writes) | `2bbb8ab` → `cf3716d` | `ses_dc6f0561bffeHz3sEP1AIxP24i` · [A07/A09](proofs/worker-authority.md) |
| Terra: independent retirement, grants, resync, consent, after-marker races | `368ab1b` → `eef3946`; `2bbb8ab` → `4a6e51c`; `4675ceb` → `2a6af0e` | `ses_dc6f6cd8dffetAHh8xVHmzZ3Rj` · [initial](proofs/terra-resume.md), [worker](proofs/terra-worker.md), [integrated](proofs/terra-4675.md) |

Backend ownership paths, reproduction commands, environments and fixture/live boundaries are in each linked proof and the corresponding `git show --stat`. Checks run on the engineering PR do not exercise the gated product merge.

| Follow-up lane | Base → verified head | Session / proof |
| --- | --- | --- |
| Sol: provider reviewer identity and immutable review IDs | `4675ceb` → `7e82813` | `ses_dc6e348c7ffeqEiFDUe4Iy1KH4` · [provider review](proofs/provider-review.md) |
| Sol: isolated synthetic Pi process, then PostgreSQL wallet integration | `b4bdb53` → `2f4c545` → `18c3645` | `ses_dc6e9eae4ffe9k3j4PmCvSXcSf` · [A04](proofs/pi-process.md) |
| Sol: separate worker-role fixture topology | `b4bdb53` → `c541548` → `024dac9` | `ses_dc6e9eae3ffe1Vl1uClkOB9Gpn` · [A09, historical fixture only](proofs/worker-role.md) |
| Sol: packaged enrollment, CLI and skill | `8db3c18` → `dc986cc` | `ses_dc6df6c46ffesgQ0A1of7ivFUE` · [A08/A12](proofs/client-package.md) |
| Terra: clause-by-clause workflow and Pi process review | `391950d` → `0acd181` | `ses_dc6f6cd8dffetAHh8xVHmzZ3Rj` · [A03/A06/A09/A11](proofs/terra-workflow.md) |
| Sol: DB-fixture ownership changes, then enrollment fencing | `4675ceb` → `ddfb81e` → `6ea5820` | `ses_dc6e3e444ffeyrdW61E9vaPpP6` · [A06/A09/A12](proofs/ownership-transition.md) |
| Sol: expired submission and observed Pi inactivity in the shipped journey | `e7e11c7` → `d895b7b` | `ses_dc6ddffd5ffeVfkgUXZlgnikJf` · [A06](proofs/a06-final.md) |
| Terra: final A06 and restricted-wallet review | `3fe62b5` → `45e5d24` | `ses_dc6f6cd8dffetAHh8xVHmzZ3Rj` · [local acceptance](proofs/terra-a06-final.md) |
| Terra: enrollment authority, migration and provider review scope | `1a70a77` → `19ff89c` | `ses_dc6d7e297ffesh3OJaDtLHcxca` · [A09/A12](proofs/terra-admission.md) |

At `4675ceb`, a clean detached checkout passed the self-hosted release suite, push and PR CI, and the separate upgrade drill from `26667f2` (17 events, 7.052 s to verified restored state). Linux/amd64, Node 22.19.0, PostgreSQL 17.12, Docker 26.1.5; local production image `sha256:9099b7fedddf30d99ebe3164e02b52151fdb6a5984fefdc2e7d35c8a5f474f64`. `4d04648` and `e60d832` failed CI because the recovery report indexed a missing Docker labels map; `4675ceb` handles the unlabelled image. At `0b5b9ab`, `TMPDIR=/tmp/opencode bash test/pi-process/run-wallet.sh` passed 5 sandbox/wallet and 7 database tests with Node 22.23.5 and the synthetic transport.

The development branch is submitted for review in [mojomast/rizzforge#1](https://github.com/mojomast/rizzforge/pull/1). The repository About text was read through the GitHub API and matched the requested baseline exactly. The branch README was rendered on github.com in headless Chromium: all three screenshot images decoded at 1600 × 1100 and had descriptive alt text. None is a design mockup. The first CI run exposed a fixture that assumed `/tmp/opencode`; replacing the path with the OS temp directory fixed it. GitHub Actions passed both push and PR checks at `f7bfc78`.

Clean local release-profile runs at `26667f2` and `88210e7` passed; the latter includes real owner recovery, scoped PostgreSQL marker tests, live window claim/pause/handover, encrypted product restore, and crash recovery. A separate clean-checkout Chromium run at `e15613f` passed two-client draft editing and revocation. The [upgrade drill](proofs/product-restore.md) records a successful upgrade from `19fccc7` with both databases on 17.12. An inventory rerun at `88210e7` counted 426 records, 387 with collected notices; manifest checksum verification and four inventory tests passed. Missing notices and advisory dispositions remain open. CI/test runs establish development behavior, not provider authorization or release signatures.

## Preview continuation from bdd33952

Sol used independent worktrees from `bdd33952`: A03 workshop `4d4e8b8`, A09 Docker isolation `7f670e1`, A11 Docker handover `6038c36`, npm/Debian assessment `dc5749f`, notice provenance `486636e`, offline GitHub `3e3566f`, Pi `d37348c` and Tailcat `6035fcd` readiness. Their proofs and verification scopes are indexed in [release status](status.md). Terra independently verified real HTTP retention at the baseline (`e6bb167`). Astra integrated the worker association and watermark lock at `0d54c7f`, setup-file cleanup at `51da503`, and the expanded release profile at `89bde7f`. No web assets were changed. The [UI handoff](https://github.com/mojomast/rizzforge/pull/2#issuecomment-7362812885) supplies recovery fixtures and documents the fetch contract.
