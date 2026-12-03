# Invite someone to Contributor Studio

Start with the [canonical clean-checkout guide](../README.md#try-it-without-a-key). This Linux/amd64 local preview uses synthetic data and deterministic models; it needs no provider account or paid tokens. The steps below use that installation; do not run a second launcher on the same port.

**Owner.** Open `http://127.0.0.1:7432/setup` in your owner browser profile. Create your workspace. Open **Chat with Pi** and start a **Design interview** about one concrete topic (for example, what a newcomer should see first). To discuss a pending choice instead, use **Clarify a decision**. Under **People & devices**, invite a human **contributor** with a short expiry. Deliver the invitation proof privately and verify the instance/device fingerprints independently. Keep the owner tab available for approval.

**Contributor, same computer.** Open `http://127.0.0.1:7432/connect.html` in a separate browser profile. Enter the invitation and verified fingerprint. Give the owner the displayed device fingerprint through the trusted channel. The owner approves that exact device and privately returns the one-use authorization receipt. Choose **Activate and pair**, then **Answer the next question**. The thread tells you who can read it. Post to the team, or select **Ask Pi** explicitly. Your answer stays attributed to you. Close and reopen the workspace to return to the shared thread. For a second contributor, use another invite and profile; changing localhost ports does not isolate cookies.

**Owner, again.** Review the answers, select which to carry forward, and advance one question at a time. Review and correct the recap, then stage it. **Studio → Pi proposal queue** shows the proposed change and sources. Apply it, inspect the resulting draft, and approve it separately in **Specification**. Waiting for a person never needs a running model. Configure an exact sandbox model only if desired, using [Pi planner settings](pi-planner-quickstart.md).

**Explore the workspace.** Open **Project map** to inspect prerequisites or see what is blocked. An ordinary status update does not request a rearrangement. **Sketch** has keyboard-accessible controls for shared notes and shapes. Inside chat, open **Canvas commands with Pi**, inspect the suggested command, and confirm the changes you want. Undo is revision-checked. Promotion and dependencies go to human review; a sketch-only edit never approves a specification.

**Try it from chat:** outside an active interview, select **Ask Pi** and send `add note: Make the invite easy to find`. Choose **Review canvas suggestion**. The preview alone changes nothing. Authorize the edit, then open **Sketch** to see the note. Use the command picker for a guided move, group, arrange or undo. A facilitator can use **Propose a graph change with Pi** to stage semantic work for review.

Screenshots from the running preview with synthetic project data: [shared chat](screenshots/contributor-chat.png) · [recap before staging](screenshots/contributor-recap.png) · [Project map](screenshots/contributor-map.png) · [Sketch with Excalidraw](screenshots/contributor-excalidraw.png) · [canvas before authorization](screenshots/go-preview-canvas-review.png).

To stop and resume without losing state:

```sh
bash infra/pi-test/run.sh stop rizzforge-preview
bash infra/pi-test/run.sh resume rizzforge-preview
```

For remote onboarding, enable the Tailcat contributor profile on the owner host and follow the [companion walkthrough](contributor-private-join.md) on each participant's machine. Each participant opens their own local pairing page. The [Docker host guide](contributor-docker-host.md) covers the default Tailscale-hosted relay and the offline rehearsal alternative. Physical two-host and controlled-outage evidence are tracked in the [transport report](proofs/contributor-transport.md).
