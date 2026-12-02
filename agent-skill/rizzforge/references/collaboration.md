# Onboarding and collaboration reference

Proposed discovery flow is `rizzforge connect`, `rizzforge doctor --json`, `rizzforge whoami --json`, `rizzforge projects` and `rizzforge briefing current`. Commands are implemented and validated during the build. Use the authenticated workspace origin to fetch /api/v1/openapi.json. Treat its service URLs as scoped to that workspace. Use the CLI's protected session, never transcribe credentials. Report human dashboard readiness, selected workspace, scoped identity, approved resources, GitHub identity and any remaining setup steps.

For released work, inspect `rizzforge cards ready`, read card and linked spec revisions, claim, then retain attempt ID, fence and revision. Use only the designated branch and intended GitHub identity. Record actual tests, commands, outcomes and artifact references. Recheck the card before submitting. A changed head requires a fresh review.

For a blocker, file an explicit decision with what you need, choices and consequences, a recommendation, affected revisions and evidence. Checkpoint and park. Wait via deterministic event subscription or take independent eligible work. Treat an event as a prompt to re-read current state. Do not request secrets via decision forms. Keep status reporting scoped to actions and evidence. Escalate authority, scope or merge decisions to the eligible human role.
