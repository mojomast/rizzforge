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
