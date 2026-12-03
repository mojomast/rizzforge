# Invite someone to Contributor Studio

Use the Linux/amd64 source preview on a fresh volume. You'll need Git, Docker, Bash, curl, and an unused loopback port. The local demo and configured test models use no provider account or paid tokens.

```sh
git clone --branch impl/contributor-studio https://github.com/mojomast/rizzforge.git rizzforge-contributor
cd rizzforge-contributor
docker build --target production -t rizzforge:contributor .
bash infra/pi-test/run.sh start rizzforge-contributor-preview 7432 rizzforge:contributor
# Retrieve setup material privately on the Docker host:
docker exec rizzforge-contributor-preview cat /data/setup-token
```

**Owner.** Open `http://127.0.0.1:7432/setup` in your owner browser profile. Create your workspace. Open **Chat with Pi** and start a **Design interview** about one concrete topic (for example, what a newcomer should see first). To discuss a pending choice instead, use **Clarify a decision**. Under **People & devices**, invite a human **contributor** with a short expiry. Deliver the invitation proof privately and verify the instance/device fingerprints independently. Keep the owner tab available for approval.

**Contributor, same computer.** Open `http://127.0.0.1:7432/connect.html` in a separate browser profile. Enter the invitation and verified fingerprint. Give the owner the displayed device fingerprint through the trusted channel. The owner approves that exact device and privately returns the one-use authorization receipt. Choose **Activate and pair**, then **Answer the next question**. The thread tells you who can read it. Post to the team, or select **Ask Pi** explicitly. Your answer stays attributed to you. Close and reopen the workspace to return to the shared thread. For a second contributor, use another invite and profile; changing localhost ports does not isolate cookies.

**Owner, again.** Review the answers, select which to carry forward, and advance one question at a time. Review and correct the recap, then stage it. **Studio → Pi proposal queue** shows the proposed change and sources. Apply it, inspect the resulting draft, and approve it separately in **Specification**. Waiting for a person never needs a running model. Configure an exact sandbox model only if desired, using [Pi planner settings](pi-planner-quickstart.md).

**Explore the workspace.** Open **Project map** to inspect prerequisites or see what is blocked. An ordinary status update does not request a rearrangement. **Sketch** has keyboard-accessible controls for shared notes and shapes. Inside chat, open **Canvas commands with Pi**, inspect the suggested command, and confirm the changes you want. Undo is revision-checked. Promotion and dependencies go to human review; a sketch-only edit never approves a specification.

**Try it from chat:** outside an active interview, select **Ask Pi** and send `add note: Make the invite easy to find`. Choose **Review canvas suggestion**. The preview alone changes nothing. Authorize the edit, then open **Sketch** to see the note. Use the command picker for a guided move, group, arrange or undo. A facilitator can use **Propose a graph change with Pi** to stage semantic work for review.

Screenshots from the running preview with synthetic project data: [shared chat](screenshots/contributor-chat.png) · [recap before staging](screenshots/contributor-recap.png) · [Project map](screenshots/contributor-map.png) · [Sketch with Excalidraw](screenshots/contributor-excalidraw.png) · [Pi command preview](screenshots/contributor-pi-canvas.png).

To stop and resume without losing state:

```sh
bash infra/pi-test/run.sh stop rizzforge-contributor-preview
bash infra/pi-test/run.sh resume rizzforge-contributor-preview
```

For remote onboarding, enable the Tailcat contributor profile on the owner host and follow the [companion walkthrough](contributor-private-join.md) on each participant's machine. Each participant opens their own local pairing page. The [Docker host guide](contributor-docker-host.md) covers the default Tailscale-hosted relay and the offline rehearsal alternative. Physical two-host and controlled-outage evidence are tracked in the [transport report](proofs/contributor-transport.md).
