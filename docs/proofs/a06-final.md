# A06 shipped-image follow-up

Runtime base: `e7e11c7ed165e552e8fba00bc4cf9657cc61507f`. This follow-up addresses the two local A06 evidence gaps in [Terra's workflow review](terra-workflow.md) (R-BOARD-01 and R-MC-01). No app code, browser code, image definition, contracts, or provider settings changed.

1. **Expired submit before reassignment.** The enrolled device wins the claim, parks with a checkpoint, and uses its freed slot to claim an independent card. With the original blocker still unanswered, the journey observes the independent card project as ready after its real 120-second database-clock lease expires. The original device sends both heartbeat and a submission with its original attempt, fence and still-current card revision. The exact-head evidence refers to a real project checkpoint, attached test result and the requirement frozen into both wave-one packages; the journey later submits the same evidence successfully on the live, resumed sibling card. On the expired card, both requests return `409 stale_lease` before any reassignment, with unchanged card projection and project event watermark. No database writes or clock overrides simulate expiry.
2. **No Pi inference invocation while waiting.** A read-only test preload runs before the image's real API entry module. It wraps the installed Pi SDK's `Agent.prototype.prompt` and `continue` methods and delegates to their original implementation. In the API process on each boot, a single positive control calls the actual shipped `createPiAdapter`; it has to produce a validated result and reach the pinned SDK's in-memory faux transport exactly once. A synchronous ledger on the disposable data volume records only fixed labels. Its full contents must match exactly one boot/prompt/transport-completion sequence before the decision and after park/snooze, and exactly two such sequences after restart and at the end of the unanswered wait. The wait includes server-projected snooze expiry, explicit reopening without answering, and the rest of the independent lease; a resume request still fails with `decision_pending` before the human answer. This is invocation observation, not a count of an unused fake transport, and no product request selects or uses the positive control.

The Pi proof covers the API process and the shipped planner adapter's SDK entry points for this fixture and interval. It is not a packet capture, live-model test, or proof for a separately launched worker or a different inference path. The unmodified container command does not launch a separate Pi worker. The two prior workflow clauses (duplicate grouping and distinct authorized scope promotion) remain supported by the separate HTTP/PG evidence in Terra's review; this run does not reproduce those clauses in the image. No provider credentials, real repository, or external provider writes were used. This is local gate evidence, not a full release environment sign-off.

## Reproduction

Linux x86-64 kernel `6.12.113+deb13-cloud-amd64`, Docker Engine `26.1.5+dfsg1`, Node `22.23.5` (host and image), PostgreSQL `17.12` (image), locked Pi SDK `1.7.0`. Production image from the runtime base: `sha256:c9b175c099f7cf2ef4543efcf68966d051281402ee6b066bc42ef3196b5af682`.

```sh
# On a host with Node >=22.19 and Docker; use a disposable fixture.
docker build -q --target production -t rizzforge:a06-e7e11c7 .
export RIZZFORGE_TEST_IMAGE=rizzforge:a06-e7e11c7
bash test/e2e/a06-run.sh    # same image, observed API process
bash test/e2e/run.sh        # ordinary runner, no preload
```

The instrumented journey passed **1/1** twice (about 122 seconds each): both expired writes were denied, card and watermark stayed unchanged, and exactly two positive controls reached SDK transport (one per API boot), with zero other Pi invocations through the unanswered wait. The ordinary runner independently passed **1/1** (121 seconds) and its review checks passed **6/6**. Both used the same production image and passed the journey's Docker log credential check. No live provider inference or merge was run.
