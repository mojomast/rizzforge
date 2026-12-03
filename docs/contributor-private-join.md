# Join a private contributor workspace (Linux preview)

Use this path for the opt-in, disposable Linux amd64 contributor preview, after the [canonical clean-checkout guide](../README.md#invite-a-remote-contributor). The operator enables Tailcat and gives you a protected handoff. The default uses Tailscale's hosted Tailcat relays, which require no Tailscale account; they are best-effort transport, not hosted rizzforge. If the operator provides the offline loopback variant, run the companion on the same rehearsal host. Your browser always opens the companion's local pairing page. Keep the owner’s local setup and recovery in a separate browser profile. [Operator setup](contributor-docker-host.md)

## 1. Build and verify

Get the full source commit SHA from the operator over a trusted channel. Use a trusted checkout of the build script, the exact Go version in the pinned commit’s `go.mod` on `PATH`, and a preprovisioned module cache. Both commands build the archived commit offline; verification compares the supplied binary and manifest with a fresh rebuild, not just with a checksum shipped next to the binary.

```sh
infra/contributor-companion/source.sh build "$COMMIT" ./join-artifact
infra/contributor-companion/source.sh verify "$COMMIT" ./join-artifact
JOIN="$PWD/join-artifact/rizzforge-join-linux-amd64"
```

## 2. Prepare your device and verify the workspace

On the device that will open the browser, create a private directory for the handoffs. Let the companion create its own new state directory and keys:

```sh
umask 077
mkdir -m 700 "$HOME/rizzforge-join-input"
"$JOIN" prepare "$HOME/rizzforge-human-device"
```

Give the operator the **public enrollment node** printed by `prepare`. They must preauthorize that exact public node before you start. The owner creates a **browser** invitation in **People & devices**. Obtain three things:

1. The exact lowercase, 64-character **instance fingerprint**, independently verified with the owner. Never infer it from the transport handoff or the network response.
2. A protected `transport.json` from the operator. It contains `workspace`, `kind` (`human`), `origin`, `enrollmentAddress`, `enrollmentGateway`, `workAddress`, and `workGateway`. The gateway values are the public node pins; the address values are secret because they contain PSKs. `origin` must be the operator-configured `http://127.0.0.1:<port>` with an explicit port other than 80. It is where the companion will *listen*, not where enrollment proof is sent.
3. A separately protected `invite.json` with only `inviteId` and `inviteProof`, using the values provided by the owner. Do not create or follow an invitation link with this material in it. Do not put it in a command, shell history, log, AI prompt, or screenshot.

Save both files as mode `0600` in the private input directory. Use your approved secret-file delivery tool; below, arguments are only file paths and the public fingerprint. `-` can replace the invitation or receipt path when an approved secret tool writes directly to an anonymous pipe. Do not type the secret into the command or terminal.

```sh
IN="$HOME/rizzforge-join-input"
STATE="$HOME/rizzforge-human-device"
"$JOIN" start "$STATE" "$INSTANCE_FINGERPRINT" "$IN/transport.json" "$IN/invite.json"
```

If the instance fingerprint does not match, stop. No invite proof is sent in that case. If the command succeeds, it reports **Waiting for owner approval**. Give the owner the printed **device fingerprint** separately. That is a different fingerprint from the instance fingerprint. The owner compares all 64 characters, checks invitation purpose and role, and approves the matching attempt in **People & devices**. The owner delivers the separate one-use authorization receipt as a mode-`0600` text file (one line, not JSON).

```sh
"$JOIN" confirm "$STATE" "$IN/receipt"
"$JOIN" serve "$STATE"
```

After confirmation, remove the delivered invitation, receipt and transport handoff using your approved secret-handling procedure; the companion retains the transport material and device keys in its private state. It never modifies handoff files. Do not share or copy the state directory to another participant.

## 3. Open the workspace

Keep `serve` running. In a **dedicated browser profile on this same machine**, open the printed loopback pairing page and paste only the `Code` value from the protected `pairing.json` file in the state directory into its password field. Open the file with a local private viewer; do not print it to the terminal. The code expires after five minutes and can only be used once. Ports do not isolate cookies: use a separate browser profile for each workspace and another for owner administration.

To return, run `serve` with the same state directory and pair again. If you lose the confirmation response, do **not** start over with the same invitation. Ask the owner to check for the created device, revoke it if necessary, and issue a fresh invitation. If `serve` was killed, stop any remaining companion first, then remove only its stale `pairing.json` or `agent.token` and restart. An unavailable relay or revoked device can prevent reconnection; confirm status with the operator or owner. Do not replay a write if you do not know whether it committed.

## Optional: enroll an agent separately

On the agent's machine, repeat `prepare`, `start`, and `confirm` with a **new state directory**, its own preauthorized node, an **agent** invitation, a handoff with `kind: "agent"`, and a separately approved receipt. If both listeners must coexist on the same machine, the operator should assign the agent a different free loopback port. Never hand the agent a human pairing code/cookie or share its loopback address with a human on another machine. A human can join without an agent.

Run `serve` under the same OS identity as the agent CLI. It creates `agent.token` as a private **raw bearer file** and prints the local origin and project ID. Leave it running and use that origin and project in the existing CLI:

```sh
node packages/client/rizzforge.mjs --origin "$AGENT_ORIGIN" --token-file "$AGENT_STATE/agent.token" whoami
node packages/client/rizzforge.mjs --origin "$AGENT_ORIGIN" --token-file "$AGENT_STATE/agent.token" projects
node packages/client/rizzforge.mjs --origin "$AGENT_ORIGIN" --token-file "$AGENT_STATE/agent.token" openapi
mkdir -m 700 "$AGENT_STATE/events"
node packages/client/rizzforge.mjs --origin "$AGENT_ORIGIN" --token-file "$AGENT_STATE/agent.token" events watch --project "$PROJECT" --cursor-dir "$AGENT_STATE/events" --limit 1
```

`whoami` should report an agent, not a human. The project list and event stream are scoped to the invited project; watching for one event will wait if there is no event to deliver. OpenAPI describes the application; not every documented operation is forwarded by the limited contributor profile. Restart the same companion to get a fresh short-lived bearer when it expires. Treat verified local enrollment, actual browser writes, revocation, and real split-host support as separate evidence gates.

Operator/rehearsal references: [transport seam](../infra/contributor-net/README.md) and [command contract](../infra/contributor-companion/contract.md).
