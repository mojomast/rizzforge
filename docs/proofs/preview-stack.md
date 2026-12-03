# Preview stack audit

Read-only GitHub snapshot: 2026-12-03, 03:36–03:38 UTC, `mojomast/rizzforge`. Local integration base: `558f511c8dc24d17c13885d5367195d0f8c19d8e`. No GitHub writes, credentials or runtime execution for this audit. The lead owns all merge and branch decisions.

## Exact published stack

Anonymous GitHub pull metadata and `git ls-remote` agreed with the local objects. For every row, `git merge-base BASE HEAD` equals BASE and the left/right commit count is `0/N`. The file and line counts match the GitHub PR details. Patch fingerprints below are the SHA-256 of `git diff --no-ext-diff --no-textconv --binary --full-index BASE...HEAD` run from the repository root; `git diff --name-status BASE...HEAD` lists the exact paths.

| PR | Original base branch and SHA | Head branch and SHA | N | Files / lines | Patch SHA-256 |
|---|---|---|---:|---|---|
| [#1](https://github.com/mojomast/rizzforge/pull/1) | `main` `e2e8474c94129d9bbad293786bf677d70ba74633` | `build/self-hosted-slice` `a24c27fb8d3ef1a97187a7b5704a0482f2f011be` | 160 | 317 / +31116 −24 | `9ab157648c480e227b17a59e7031e0cf1d4bbaf6b5ab410dc151e8e56c527110` |
| [#2](https://github.com/mojomast/rizzforge/pull/2) | `build/self-hosted-slice` `a24c27fb8d3ef1a97187a7b5704a0482f2f011be` | `ui/redesign-browser-experience` `776174bbbc2c5d12bbbb20ec9ddde6e71bc4b4b6` | 16 | 44 / +8600 −1040 | `7f964f993907f6932c6e07a0232cf6e1cfc0bd5dea261653f4ae7e9c77c1f552` |
| [#3](https://github.com/mojomast/rizzforge/pull/3) | `ui/redesign-browser-experience` `776174bbbc2c5d12bbbb20ec9ddde6e71bc4b4b6` | `plan/pi-provider-settings` `3e631ac68a1c7780ecdcb4797094a0cf03e48632` | 1 | 1 / +100 −0 | `4fe99d70ff3ce89a15600059ca616d2fdda2f08947f69456daf48a7623556c23` |
| [#4](https://github.com/mojomast/rizzforge/pull/4) | `ui/redesign-browser-experience` `776174bbbc2c5d12bbbb20ec9ddde6e71bc4b4b6` | `impl/pi-workspace-settings` `fc732b6bd823fd5def5d3580fc78a3b4ee35d214` | 24 | 49 / +3939 −36 | `6d0a2fc34af6db63b60a0cecaf7450ec1dc8c58148bae2e362f25a0bf7c271e3` |
| [#5](https://github.com/mojomast/rizzforge/pull/5) | `impl/pi-workspace-settings` `fc732b6bd823fd5def5d3580fc78a3b4ee35d214` | `plan/pi-chat-tailcat` `98ad04620acb110946d61764e4b30b7061b7bf0c` | 2 | 4 / +241 −0 | `c47b26a0a6511df7dfb786be2553cd361f9de75dceec19188b32b265b8c67445` |
| [#6](https://github.com/mojomast/rizzforge/pull/6) | `impl/pi-workspace-settings` `fc732b6bd823fd5def5d3580fc78a3b4ee35d214` | `impl/contributor-studio` `a3099d8b50a8ff8e412fc54e48e82c51e5b5b471` | 56 | 170 / +25585 −48 | `adbe04b870cd9ecd8ff5772c4c8cd08988ccf3a1a5fd3c1e29d60ba505f26949` |
| [#7](https://github.com/mojomast/rizzforge/pull/7) | `impl/contributor-studio` `a3099d8b50a8ff8e412fc54e48e82c51e5b5b471` | `impl/contributor-hosted-relay` `558f511c8dc24d17c13885d5367195d0f8c19d8e` | 1 | 16 / +378 −32 | `c88cb6a7f8c062874be383dd9852b669b806a5a7dc14ba271074b502048e1ee8` |

## Rules, reviews and CI

- Public `/rulesets` and `/rules/branches/{branch}` returned `[]`; `/branches/{branch}` reported `protected:false`, protection disabled and no required status contexts for `main` and all four intermediate bases. This is an anonymous snapshot, not a claim about settings invisible to the caller or permission to bypass project review gates.
- All seven were open and unmerged; #1, #2, #4, #6 and #7 were drafts. All had `mergeable:true`; #1–#6 reported `mergeable_state:clean`, #7 `unstable`. `/pulls/{n}/reviews` returned `[]` and no reviewers were requested on any row: **zero recorded GitHub approvals**, including at the exact heads. Recheck after retargets and acquire the lead's required independent review before merging.
- Public PR HTML reports `defaultMergeMethod: MERGE`. Anonymous repo REST omitted allowed-method and automatic branch deletion settings, so confirm effective settings in the lead's authorized UI before changing anything. `rebaseable:false` for #1 (which has merge commits), `true` for #2–#7, describes GitHub's computation, not repository policy. Use normal merge commits to preserve parent-head ancestry; squash/rebase can make descendants show already integrated changes again.
- `.github/workflows/local.yml` runs `self-hosted-profile` on push and pull request. Exact-head public check runs below; all seven combined legacy-status endpoints returned zero contexts. An empty legacy status or successful fixture CI is not proof of live provider, public relay service, distinct-host access or release approval.

| PR | Exact-head `self-hosted-profile` results | GitHub Actions run IDs |
|---|---|---|
| #1 | 2 successful | `47007307620`, `47007302253` |
| #2 | 2 successful | `47007444136`, `47007439040` |
| #3 | 2 successful | `47009745075`, `47009735615` |
| #4 | 2 successful | `47013955609`, `47013947482` |
| #5 | 2 successful | `47017972467`, `47017970122` |
| #6 | 2 successful | `47025565354`, `47025558924` |
| #7 | 1 successful, 1 in progress at 03:38:56 UTC; not yet green | [47028394734](https://github.com/mojomast/rizzforge/actions/runs/47028394734), [47028306190](https://github.com/mojomast/rizzforge/actions/runs/47028306190) |

## Plan reconciliation

- **#3 is a true sibling, not included by history or file content.** `git rev-list --left-right --count 3e631ac...558f511` gave `1 81`. Its only change is [`docs/pi-provider-settings-plan.md`](../pi-provider-settings-plan.md), absent at the integration base. Restored that file byte-for-byte from `3e631ac68a1c7780ecdcb4797094a0cf03e48632` (blob `8cbc708b7c19f6ccd06f84b1a95ac9bcb0840df4`). This preserves the original plan, not a second implementation contract: see [Pi settings contract](../../contracts/pi-settings.md), [owner quickstart](../pi-planner-quickstart.md), [browser proof](pi-browser.md) and [upgrade proof](pi-settings-upgrade.md) for implemented routes and observed synthetic behavior. Keep #3's approved-catalog/fixed-egress, write-only credential, owner-only spend, explicit invocation, revision/cancellation fencing and conservative settlement decisions visible. Operator bindings, external credential checks, bounded monetary broker and real A04 are not established by restoring the plan; Q-PI-01/Q-PI-02 remain live gates.
- **#5 is already included by history.** Its two commits (`d1c6d6e24f879253d5fde5a5cd169162c31eccd3`, `98ad04620acb110946d61764e4b30b7061b7bf0c`) are ancestors of both #6 and #7; against #7 the count is `0 55`. [`contributor-preview-delivery-plan.md`](../contributor-preview-delivery-plan.md), [`graph-canvas-plan.md`](../graph-canvas-plan.md) and [`pi-chat-interviews-plan.md`](../pi-chat-interviews-plan.md) are byte-identical to #5. [`tailcat-contributor-plan.md`](../tailcat-contributor-plan.md) has exactly one paragraph replacement, from blob `24a271e8af38749a0da1ce29c4460fbd6f6ca262` to `72e15412f9c89162192499214bf20c1aa6831d72` at #7: hosted relays become the preview default; offline loopback and specifically approved operator-controlled relay for outage verification stay distinct. This does not grant real-host access or replace the separate two-host evidence gate. No #5 file needs replaying. Preserve explicitly requested, non-paid contributor Pi, durable scoped interviews, reviewed typed canvas changes with human apply, separate transport and app authority, and separate gates for real hosts, paid provider and trusted distribution. See [contributor evidence](contributor-preview.md) for observed behavior rather than treating proposed acceptance as completed.

## Suggested merge/retarget order (lead only)

1. Merge #1 into `main` with a **merge commit**, only after readiness, review and check gates. Keep original branches until dependent PRs are retargeted and plan dispositions recorded. Verify `a24c27f` is an ancestor of the new `main`.
2. Retarget #2 to `main`, revalidate exact base/head, merge-base, patch and fresh checks/reviews; merge normally. Then retarget #4 to `main` and repeat. #3 need not block #4. Prefer preserving the byte-identical #3 file with this audit as a docs-only follow-up; the lead may instead retarget and normally merge #3 after #2, in which case the audit follow-up must not re-add or claim to newly integrate that file.
3. Retarget #6 to `main` after #4. If the lead wants #5 individually merged, retarget #5 to `main` after #4, merge it normally, then retarget/merge #6 and expect its three-dot diff to shrink by #5's four doc additions. Otherwise include #5 via #6 and mark the plan superseded/included only after verifying `98ad046` is an ancestor of `main`; do not attempt an empty merge. Retarget #7 to `main` only after #6, and wait for verified green current checks and independent review.
4. Before every merge, confirm original dependency head is reachable from `main`, verify the intended diff (including any deliberate #3/#5 disposition), and refresh readiness, rules, exact-head approvals and CI. Stop on drift or if normal merge commits are unavailable. Do not squash/rebase this stack to make the button usable. Land the docs-only audit against the integrated tip if the lead chooses that disposition; it is not runtime or release evidence.
