# Provider review identity: A07 / A10

**Synthetic fixture pass; live provider and release acceptance remain blocked.** Base `4675ceb731bef242179514ddfbc559e4d49ae6de`; R-GH-01/02 and R-MC-01/02. This extends the [provider policy proof](provider-rules.md) from observing a configured review count to observing and matching submitted provider approvals. No real repository, GitHub App, credentials, or network calls to GitHub were used.

## Supported evidence

- The preflight and final policy observations each `GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews?per_page=100` ([GitHub REST: List reviews](https://docs.github.com/en/rest/pulls/reviews#list-reviews-for-a-pull-request), pinned API version `2026-03-10`). The route is resolved from the scoped installation's verified repository, with the PR, branch and repository consistency checks retained. Each request uses the existing read-only policy token (`pull_requests: read`). Plain polling and reconciliation do not request reviews. The live host still cannot mint a write token or call merge.
- The endpoint returns an array, not a total count. A short, unlinked page is the only supported complete listing. Any `Link` header, a full or oversized page, non-array data, invalid JSON or read failure denies; no pagination URLs are followed. Only one submitted `APPROVED` review per distinct, non-author `User` with safe, immutable reviewer and review IDs and the exact commit is supported. Dismissed, stale, duplicate, pending, commented, changes-requested, unknown or malformed histories deny, even if there is an otherwise matching approval. No attempt is made to infer which review supersedes another.
- The broker matches the existing local independent review grant's `reviewerProviderId` to an observed review and excludes the PR author, observer and writer identities. A local actor ID or provider login is not a substitute. The signed worker projection currently binds **one** provider reviewer. A rule requiring more than one approval is unsupported, even if other accounts approved the same commit. The worker projection, `mergeEvidenceDigest` format, and marker payload are unchanged.
- Before the send marker, the broker compares both complete normalized sets (review IDs, immutable reviewer IDs, user type, commit, state and submission timestamp), along with the review minimum, and rechecks the local grant. Replacement or dismissal on the final read, or a switch to a different granted provider reviewer, cannot arm a send. Array order and login changes do not change identity.

## Verification

Linux x86_64, Node `v22.23.5`; existing lockfiles installed offline in the worktree. The provider fixtures inject Fetch, clock and synthetic data; the DB suite uses a disposable loopback PostgreSQL container pinned by `test/sync/run.sh`.

| Command | Result |
| --- | --- |
| `node --test test/github/*.test.mjs` | 144 passed, 0 failed, 0 skipped. Includes distinct local actors using the same GitHub account as the PR author, unmatched immutable IDs despite equal login, incomplete first/final review pages, stale and conflicting decisions, unmet minimum, final-read replacement/dismissal, and no marker attempt after a last-read dismissal. |
| `npm run check` | 193 passed, 0 failed, 1 skipped (DB-only planner case). |
| `bash test/sync/run.sh` | Passed, including unchanged PostgreSQL worker intent and signed authority fixtures using the updated fake provider. Covers existing one-marker, revocation and recovery behavior with the unchanged worker projection. |
| `git diff --check` | Passed. |

## Blockers

Two reads are not an atomic provider guard: a review, base, or protection change can still occur after the final observation. The review list is not proof of GitHub's effective approvals, collaborator permission, last-push eligibility, or native enforcement at send. A07/A10 still require validation of the registered private repository, actual App scopes and attribution, reviewer-account provisioning and provider enforcement. No live writer is enabled and no shipped live acceptance run is claimed.
