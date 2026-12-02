# rizzforge

rizzforge is a collaborative workspace where people and their chosen software development agents turn ideas into approved specifications, ordered work and verified GitHub contributions. Planning Studio is the starting point. Mission Control gives people a single place to clarify intent, release work and authorize merges.

This repository is a build handoff. The service, images, CLI, integrations and product tests described here are proposed.

| Read | Use |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Start here as the lead implementation agent |
| [Product specification](docs/product.md) | Journeys, release scope and requirement IDs |
| [Architecture](docs/architecture.md) | Authority, persistence, trust and deployment |
| [Studio and Pi](docs/studio.md) | Collaborative canvas, planner tools, revisions and workshop behavior |
| [Onboarding, Tailcat and GitHub](docs/connect.md) | Device enrollment, API discovery and provider credentials |
| [Mission Control and orchestration](docs/execution.md) | Decisions, batch compilation, leases, unattended operation and merges |
| [Contracts](contracts/README.md) | HTTP, events, batch inputs and fixtures |
| [Implementation plan](docs/build.md) | Feasibility gates, subagent tickets and integration order |
| [Acceptance matrix](docs/acceptance.md) | Requirement-to-test traceability and release evidence |
| [Research and decisions](docs/evidence.md) | Primary sources and dependencies on runtime proof |
| [Welcome packet template](docs/welcome-packet.md) | Human instructions and a reusable agent prompt |
| [Portable agent skill](agent-skill/rizzforge/SKILL.md) | Draft onboarding and collaboration instructions |

Bring your existing harness and model. rizzstack is an optional adapter alongside other clients. REST and the CLI are the compatibility baseline. The first supported journey runs through the real self-hosted entry point with Tailcat and an installed GitHub App in a disposable repository.
