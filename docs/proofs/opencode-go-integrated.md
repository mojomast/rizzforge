# OpenCode Go integrated offline verification — not yet run

**Status: blocked, not an end-to-end proof.** Base: `24ac12a106ab33f18a6408fe0c4e0ce3dea0ed90`. The base contains the frozen contract but not the Go adapter, broker, worker or coordinator implementations. Those are independent, in-progress tickets and have not been integrated into this worktree. No production image/API, disposable PostgreSQL, worker socket, grant ledger, selected profile, Ask, canvas confirmation, provenance, or save-without-inference was exercised in this pass. No real provider, account or key was used. Do not use this note as release evidence.

## Preparatory fixture only

`test/opencode-go-integrated/synthetic-upstream.mjs` supplies an in-process test-only Go-shaped transport with call counts and text, tool, exhausted allowance, bad billing, missing usage and disconnect scenarios. It opens no socket and sends no network traffic. It is not a production endpoint override and is not imported by the production binary or launcher. The fixture is modeled on the developing broker interface, not evidence that the final interface or synthetic payload is accepted by it. Nothing here demonstrates actual isolation of the integrated system.

Reproduction in this worktree:

```sh
TMPDIR="$HOME/.cache/rizzforge-go/tmp" node --test test/opencode-go-integrated/synthetic-upstream.test.mjs
git diff --check
```

On Linux x86-64 `6.12.113+deb13-cloud-amd64`, Node `v20.19.6`, Docker server `26.1.5+dfsg1`, both fixture unit tests passed. Node 20 is below the application's declared Node >=22.19 requirement; these results cover only the independent fixture, not application compatibility. No application dependencies or provider libraries were exercised.

## Remaining release evidence

Once the independently reviewed seams are integrated, create a **test-only process bootstrap**, not an override in the production binary or launcher, that connects this transport to the real grant-checking broker. Use the real shipped API or production image, a fresh disposable PostgreSQL database and real worker/broker Unix sockets under deny-by-default egress. Confirm that egress is actually disabled and that no secret or real account is available. Record the exact integrated commit, image digest, pinned SDK, runtime, commands and results. Exercise a real selected `opencode-go/kimi-k3` profile and explicit Ask through the API, verify text and/or strict tool output yields confirmation only, provenance and unchanged canvas before confirmation, and that save/check/activation does not invoke inference. Exercise exact grant binding, one-shot persistence across broker restart and failure/ambiguous submission, bad billing/missing usage and no fallback. Distinguish synthetic results from any separately authorized real-provider evidence. Do not mark this requirement complete until those tests actually pass.
