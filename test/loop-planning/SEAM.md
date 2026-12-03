# D10 Go planning seam

Use the existing authenticated conversation action POST with the usual idempotency key:

```json
{"kind":"plan","requirement":{"id":"quiet_path","revision":1},"acceptance":[{"id":"field_check","revision":1}]}
```

- Owner only. Explicit action; an ordinary Ask never stages a proposal. Only active OpenCode Go is eligible; demo/test/disabled have no fallback (`pi_go_required`). Use the Studio artifact catalog (`type: requirement` and `type: acceptance`) to select one requirement and 1–8 distinct acceptance/source artifact revisions. Do not send artifact text. Existing `verifies` edges are not required: applying the reviewed proposal adds missing selected edges. Unselected records are not sent or linked.
- Reply is the normal conversation projection. A plan `turn` has the additional fields `kind: "plan"` and `proposalId: null | string`. These fields are absent on other turns. The ID is non-null only for `completed` and points to the open Studio proposal created in the same commit. The existing turn ID, queued/failed/canceled states, cancel action and conversation event/polling are reused. A successful plan also adds a normal Pi message, with the selected artifact IDs as sources. The initiating message is a fixed team activity message, not a copy of the prompt.
- Known plan-specific errors: `owner_required`, `pi_go_required`, `stale_revision` (selected source missing or revision changed), `invalid_fields` (malformed selection/wrong artifact type), `invalid_output` (not usable as one plain-text requirement statement), `proposal_capacity`; existing turn/provider errors continue to apply. Reload Studio on a completed plan, use `proposalId` to find the exact proposal, show the statement and selected references, and keep Apply separate and explicit using the existing `applyProposal` endpoint and `{expectedRevision,baseRevisions}`. This is a typed `set_requirement` with `provenance.mode: "go"`; test provenance remains `"test"`.
- A stale source/config before settlement produces no proposal; after staging, it prevents Apply. Generated text never changes the requirement or specification by itself. Broker grant checks are unchanged: an `exact` grant must match the synthesized prompt, while an operator's `any` grant may admit the computed prompt for its bound actor, project and active profile. No deployment/payment/live-spend claims follow from local synthetic tests.

Verification commands:

```sh
node --test test/loop-planning/go-plan.test.mjs test/contributor-domain/conversation.test.mjs
RIZZFORGE_TEST_IMAGE=rizzforge:loop-verify-b8bb841 bash test/loop-planning/shipped.sh
```
