# rizzforge

rizzforge is for teams that plan software with people and coding agents. Start with a shared canvas, turn an idea into a specification, then release work in dependency order. When an agent needs a decision, it can save its place and hand the question back to a person.

![Planning Studio displaying the Night garden field note, walking-route requirement, acceptance check and dependent work packages](docs/screenshots/studio.png)
*Planning Studio in the running self-hosted app. Night garden is an opt-in synthetic project.*

**Status: self-hosted development preview, built from source.** The workspace, database, authorization, specification approval and board are local software. Pi proposals use a deterministic fixture; the GitHub review shown below is illustrative. The GitHub merge broker is disabled for real repositories. There is no published release image or hosted service. [Test results, external gates and pending license decision →](docs/status.md)

## First run

You need Git, Docker with Linux containers, a modern browser, and a free local port 8080. The build downloads pinned base images and locked packages. Evidence is for Linux/amd64. Use Engine 28+ on a shared network for [loopback publishing](https://docs.docker.com/engine/network/port-publishing/); the build host ran Engine 26. Use new container and volume names on first run.

```sh
git clone --branch build/self-hosted-slice https://github.com/mojomast/rizzforge.git
cd rizzforge
docker build -t rizzforge:local .
docker run -d --name rizzforge --stop-timeout 60 --cap-drop ALL \
  --security-opt no-new-privileges \
  --mount type=volume,src=rizzforge-data,dst=/data \
  -p 127.0.0.1:8080:7410 rizzforge:local
```

Open **<http://127.0.0.1:8080/setup>**. When the setup form is ready, run `docker exec rizzforge cat /data/setup-token` in your private terminal. Enter the one-time credential **in the form**, choose your display name and name the first project. Never paste a credential into an agent prompt. The same named volume preserves your workspace across restarts. For a remote Docker host, use the [authorized SSH forward and recovery guide](infra/README.md).

## Try one project

1. **Plan as a human.** In an empty project choose **Load Night garden demo**, or choose **Edit graph** to author your own requirements and work packages. Select a note to open its collaborative draft or request a fixture proposal. Inspect the proposal's source, apply it, then approve the revision in **Specification**. **Plan & board** shows which work can run together and why the next wave must wait.
2. **Invite a collaborator.** Open **People & devices**. Use a separate invitation per person or agent. Share the nonsecret welcome packet; deliver redemption material and the device approval receipt out of band. Follow the [browser and agent onboarding walkthrough](docs/onboarding.md) to verify the fingerprints and activate each device.
3. **Bring an agent.** No rizzstack installation is required. Use the [REST client walkthrough](docs/client.md) to check `whoami`, discover the API, read the briefing and list ready cards. Claim before working. A checkpoint and an answered decision let the same attempt resume with a fresh lease. The [portable skill](agent-skill/rizzforge/SKILL.md) explains the handoff.

![Plan preview showing the path marker and field guide in the first wave and the dusk circuit in the dependent second wave](docs/screenshots/plan.png)
*Two packages can start together; verifying the circuit depends on both.*

![Mission Control showing a marker-finish decision beside an illustrative pull request with its exact head, base and check results](docs/screenshots/mission-control.png)
*A decision and a fixture review from the same project. No provider merge was authorized.*

## Read next

| Guide | What you'll find |
| --- | --- |
| [Architecture and trust boundaries](docs/architecture.md) | Authority, data flow and the intended deployment model |
| [Security, backup and recovery](infra/README.md) | Private access, cold backup, quarantined restore and upgrade precautions |
| [Contributor setup](docs/development.md) · [contracts](contracts/README.md) | Local tests, the public API and event semantics |
| [Build handoff](docs/coordination.md) · [release status](docs/status.md) | Integrated lanes, evidence and remaining work |
| [Product specification](docs/product.md) · [acceptance matrix](docs/acceptance.md) | Requirements for the full product, including unshipped features |
