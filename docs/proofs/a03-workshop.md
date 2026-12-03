# A03 workshop collaboration and semantic edges

Base: `bdd33952def2908a040b446cecad971de649b9e4`. Evidence: the commit containing this document and the [Docker workshop journey](../../test/a03-workshop/workshop.test.mjs). Scope: R-STU-01 draft convergence and semantic validation; R-STU-02 source, dissent and briefing preservation. This is partial A03 acceptance, not a release sign-off. Implementation and local verification were done in separate passes; independent integration review is pending.

## Reproduce

```sh
docker build --target production --tag rizzforge:a03-local .
npm ci --prefix test/a03-workshop --no-audit --no-fund
RIZZFORGE_TEST_IMAGE=rizzforge:a03-local CHROMIUM_BIN=/path/to/chrome-headless-shell \
  bash test/a03-workshop/run.sh
```

Local verification: Linux x86_64, kernel `6.12.113+deb13-cloud-amd64`, Docker `26.1.5+dfsg1`, Node `22.23.5` on host and in image, PostgreSQL `17.12`, Chrome for Testing headless shell `152.0.7977.30`, Playwright Core `1.53.2`. Production image ID: `sha256:b249410b6560525080d0e78c31133e5d0864841b7f5b3ac75c5846cbf129b023`. The complete journey passed three consecutive runs on fresh volumes. No app code, static assets, build wiring, or entrypoint was substituted.

The runner creates a fresh loopback-only container and named volume, verifies the mount and binding before accessing setup or restarting, and removes both on exit. Use only disposable images/deployments. Sessions and enrollment material stay in memory; no screenshots, traces, response bodies or server logs are emitted. The test checks the private container logs in memory for known enrollment/session material and the observed synthetic update bodies/text.

## Observed

- Two enrolled human sessions (setup owner and approved contributor) ran in separate Chromium contexts. Both opened the shipped collaborative draft from Studio. The owner emitted the first POST, which Playwright held before forwarding. The contributor edited offline without seeing the owner edit, reconnected and got server sequence 1; the held owner POST then got sequence 2. Reposting the contributor's same bytes with the original key returned its original receipt; a fresh key returned `duplicate: true` without adding a sequence. Both textareas showed the same two lines. This reverses concurrent browser requests across actors; it does not simulate reordering causally dependent requests from one browser.
- After durable ACKs and convergence, the runner restarted the container with `docker restart --time 60` and its original volume. Both reloaded sessions converged on the acknowledged text without resending, and the original POST receipt replayed with sequence still 2. This is a clean restart, not a crash or power-loss test. The approved specification, graph, and historical snapshot were unchanged by draft edits.
- The contributor's authored source note and an open, attributed objection (recorded as a decision request with that source as evidence) survived restart. The accepted deterministic proposal still had its source link, the resulting requirement retained provenance, and the returning contributor's project briefing referenced the source and requirement. No real model/provider, moderator workflow, or separate workshop objection entity is implied.
- The same deployed service denied the contributor's GET and an otherwise valid exact POST replay against a genuine second project with the same artifact ID (`404 project_not_found`). The second draft stayed empty and the original stayed at sequence 2. No public create-project API exists, so the fixture creates only the alternate identity project and moves the existing owner there after the collaboration/graph observations; the owner creates its artifacts via the shipped sample endpoint. The moved owner is also denied access to the original draft. The checks use real HTTP sessions and don't read or seed draft data via SQL.
- Through the shipped Graph editor, adding `marker → pilot` as decorative succeeded. Approving the decorated revision changed the snapshot and plan digests, but the compiled wave order, membership and gates were identical: `guide` and `marker` in wave 1, `pilot` in wave 2. Submitting those same endpoints as a dependency (which would reverse the existing prerequisite) returned `422 dependency_cycle` and displayed the cycle alert. The current project view including its watermark, both approved snapshots, and the last approved compiler result were unchanged.

## Observed accessibility and remaining gaps

- Draft: Tab reached **Back to Studio** then **Draft text**. Chromium's accessibility tree exposed the named textbox and the polite live status. Graph: after focusing the labeled **Relation** selector, Home/ArrowDown chose the relation and endpoints, Tab traversed all three selects to **Add link**, and Enter submitted. Playwright located the cycle message by its alert role.
- Manual screen-reader/AT output was not observed. The shipped Graph editor uses a labeled form; the canvas does not expose the A03 drag-to-propose gesture. The form validates a revision-bound write directly rather than creating a reviewable rejected proposal record. The observed rejection does not satisfy the literal drag/proposal step of [A03](../acceptance.md). Closing that gap requires a product/contract decision or implementation outside this ticket; no backend fix is needed for the exercised path.
