# A11: overnight workflow and handover in the production image

Base `bdd33952def2908a040b446cecad971de649b9e4`. This is shipped-image evidence for the **local implementation-only** portion of [A11 / R-MC-02](../acceptance.md), not a full A11 release-gate pass.

## What passed

- **Known DAG, overlap, and release.** The approved Studio fixture compiles to `[guide, marker] → [pilot]`. Two decisions block the parked guide. Answering one leaves the other visible in handover and resume is still denied. Parking frees the only parallel slot for the independent marker. The second answer reopens guide eligibility, and resume advances the fence without changing attempt ID. Wave two is denied before completion, including after both submissions when the guide still awaits review. It releases exactly once after distinct human review accepts both prerequisites, and the pilot card is `ready` but outside the original grant.
- **Forecast versus observed work.** In the 90-second grant, preview forecasts `0–1` low-confidence card completions with the one-minute guide projected and marker effort unknown. Handover shows two actual local acceptances, not two provider integrations. The five-second forecast counts neither the one-minute guide nor the unknown marker. Grant horizon and expiry use live database timestamps, not simulated time or edited leases.
- **Budget, pause, and clock expiry.** With the only slot free and the marker `ready`, the one-claim grant refuses the next claim and reports budget exhaustion. A pause with the resumed guide still active does not revoke its fence: a retry returns the original receipt without charging the budget again, and new local submission and review still land. In a separate five-second grant, the lease remains active after the grant expires. The unused claim is denied for missing active authorization, while the existing fence can renew, submit, and settle. Neither clock projection nor a rejected fresh claim appends an event.
- **Actual handover and history.** The test replays authenticated SSE through the handover watermark. Each counted fence is matched to the claim's card ID/revision, actor, and database timestamp and to its authorization revision. Decisions, park, submission and distinct reviewer revisions, and downstream release are checked against that history. Handover reports the exact local evidence digest and artifact check, does not transfer evidence to a superseded fence, and attributes a rejected failed check only to the grant that admitted that attempt.

## Reproduce

The [runner](../../test/handover-image/run.sh) builds the Dockerfile `production` target by default. It starts a separate loopback-only production container with a fresh named data volume per case, uses the image entry point and bundled PostgreSQL, and removes its containers and volumes. The test driver uses shipped HTTP and enrollment routes, with no database mutations, patched binaries, fake clock, or HTTP doubles. The driver captures the setup token and scans the container logs privately for fixture credentials; it does not print either. Docker, curl, and host Node 20+ are required; no host npm install is needed.

```sh
docker build --target production \
  --label org.opencontainers.image.revision=bdd33952def2908a040b446cecad971de649b9e4 \
  -t rizzforge:handover-image-bdd3395 .
RIZZFORGE_TEST_IMAGE=rizzforge:handover-image-bdd3395 test/handover-image/run.sh
```

Verified: **2 passed, 0 failed, 0 skipped** on Linux x86-64 with Docker `26.1.5+dfsg1`, host Node `20.19.6`, and image `sha256:94030a6ae616722f2922420b124cd79274614247cfcd42252278cbe14f8f1b3e` (Node `22.23.5`, PostgreSQL `17.12`). The image used the Node `sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb` and PostgreSQL `sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7` pins from the base Dockerfile.

## Not run

No repository or provider credentials are configured, no dispatch is enabled, and no provider state is injected. Empty external/in-flight handover lists are expected here. The post-pause and post-expiry behavior proves preservation of **local fenced work**, not provider reconciliation against real external history. That A11 portion still needs a separately authorized provider-backed proof. No separate browser or network-traffic audit was part of this run.
