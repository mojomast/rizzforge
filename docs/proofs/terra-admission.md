# Independent admission and provider-review check

Review target: `1a70a7751efcaad2324c31488d72d0a430752ba7` (A09/A12); independent reviewer Terra. No live providers or real user data were used. The production-container tests exercise the shipped server, but the ownership changes are **synthetic direct PostgreSQL fixture edits**, not a supported ownership-transfer workflow. This is not release acceptance or evidence of a real-provider merge.

## Review

No new blocking defect identified in the reviewed admission binding. Approval captures the current installation owner generation and the approving human owner's actor/device generations. Confirmation and activation require those bindings and lock the installation before the authority rows. Triggers increment generations when relevant authority changes, including changes away and back. Additive migration leaves old bindings null instead of attributing them to the new owner. Active devices do not subsequently depend on the admission record. The split-role grant check verifies that the runtime role lacks direct generation-column updates and table-wide attempt updates; it does not establish security against a compromised database administrator or all possible preexisting custom grants.

The fixture tests exercise concurrent confirmation and activation blocked on an installation owner change, then denial after commit. The inspected installation-first ordering is consistent with setup/recovery. This is not exhaustive deadlock or concurrency verification; only the exercised interleaving is evidence. Restoration tests cover role, installation pointer and original approving device independently; fresh approvals work after recovery. The upgrade test checks two legacy pending records and an active session, not every possible historical database state.

The provider-review change is limited to synthetic adapter/broker verification of immutable reviewer and review identities and repeat observations; it is not provider-native enforcement. The shipped API does not wire a live merge broker, and no real dispatch was exercised. Two reads cannot close the gap between final observation and provider effect; reviewer eligibility, actual App permissions and enforcement remain unverified. Keep real dispatch disabled; see `provider-review.md` and `terra-worker.md`.

## Reproduction and results

Linux x86_64; Docker client/server `26.1.5+dfsg1`; Node `v22.23.5` extracted from the current production image. The split-role pre-binding baseline is ancestor `68767964a016ede5e6b79deb09d835f023eb8b77`; its schema has no `approval_owner_id`. Image IDs were `sha256:b249410b6560525080d0e78c31133e5d0864841b7f5b3ac75c5846cbf129b023` (current) and `sha256:2b8384138ad68bcbb36bad263589df6a072038f3d471a4ebf7439be0129ed2fd` (baseline). Build context is the target checkout or the baseline archive respectively:

```sh
docker build -t rizzforge-terra-review:current .
git archive 68767964a016ede5e6b79deb09d835f023eb8b77 | docker build -t rizzforge-terra-review:legacy -
id=$(docker create --entrypoint /bin/true rizzforge-terra-review:current)
docker cp "$id":/usr/local/bin/node /tmp/opencode/terra-node22
docker rm "$id"
RIZZFORGE_OWNERSHIP_IMAGE=rizzforge-terra-review:current \
RIZZFORGE_OWNERSHIP_LEGACY_IMAGE=rizzforge-terra-review:legacy \
  /tmp/opencode/terra-node22 --test test/ownership/container.test.mjs
/tmp/opencode/terra-node22 --test test/github/*.test.mjs
```

Ownership suite: **3 passed, 0 failed, 0 skipped**, using fresh disposable production containers and volumes, including a baseline-to-current upgrade. GitHub suite: **144 passed, 0 failed, 0 skipped**, all injected synthetic fixtures, not live GitHub. An initial run with host Node `v20.19.6` cancelled all three tests with a pending-promise/event-loop error; Node 20 is below the declared `>=22.19` requirement, and that run is not a pass. No screenshots were captured.
