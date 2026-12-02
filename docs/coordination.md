# Integration record

Clean public baseline: `e2e8474c94129d9bbad293786bf677d70ba74633`. The supplied working directory contained no checkout or user changes. Integration branch `build/self-hosted-slice`. C0 freeze: `8ccd2dc`. Operation schemas, global manifests and the service integrator are owned by Astra. Each implementation lane writes to its own git worktree.

OpenCode's configured model catalog returned `openai/gpt-6.2-astra`, `openai/gpt-6.2-sol` and `openai/gpt-6.1-terra`. F0–F3 and the first core/board tickets launched using the `general` subagent and the explicit Sol model. Project profiles use `.opencode/agents/{sol,terra}.md`; UI and independent review launched by the named profiles. No broader tool permissions were required.

| Lane | Child session | Inputs, ownership and acceptance |
| --- | --- | --- |
| F0 Sol | `ses_dc73abc32ffeqDn29rykKo0Q2J` | baseline, architecture; Docker, infra, recovery; A01/A12 |
| F1 Sol | `ses_dc73abc2cffeHRO6jJwGXl0lwb` | baseline, tagged Tailcat, connect; Go module, transport and companion; A02/A08/A09 |
| F2 Sol | `ses_dc73abc28ffe816VurKMmc4slO` | baseline, GitHub rules, verified tuples; isolated provider code/fixtures; A07/A09/A10 |
| F3 Sol | `ses_dc73abc24ffek5synWH8YmKoXD` | baseline, Studio, Pi, Yjs; planner package and fixtures; A03/A04 |
| T01 Sol | `ses_dc73a3b40ffeLYmQrWk0HKGQzh` | baseline, local pg interface; identity migrations/auth and tests; A01/A02/A09 |
| T05/T07 Sol | `ses_dc73a3b2effezJpmFc6mf4dAeX` | baseline, approved snapshot/reducer interface; compiler, board and decisions; A05/A06/A07 |
| UI Sol | `ses_dc73981f7ffe3WZJ236fqC580i` | baseline, local projection and tracked public mutations; web client/global styles; A01/A03–A07/A12 |
| Review Terra | `ses_dc736c2a1ffekMA414zuXqsCJj` | C0 freeze, independent trust-boundary fixtures and review; A01/A02/A07/A09/A12 |

Each lane's commands, results and unresolved proof belong in `docs/proofs/`. Synthetic work is allowed before external gates; no production capability is enabled merely because a ticket exists.
