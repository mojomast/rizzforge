# Loopback REST client

This source entry point is a dependency-free Node.js client. Use it **after** a human has verified the workspace, approved the destination, and provisioned a scoped agent bearer credential. It does not enroll a device or establish a tunnel. See [onboarding and transport](connect.md) and the [v1 contracts](../contracts/README.md).

## Run it

From a trusted checkout on a POSIX host, use the repository's supported Node.js version (22.19+). Set `RF_ORIGIN` to the workspace's approved loopback origin and `RF_TOKEN_FILE` to the **path**, not the contents, of a provisioned token file. The file must contain one bearer token with an optional trailing newline; use mode `0600` or `0400`, effective-user ownership, and a private parent directory. Symlinks, hard-linked files and group/other permission bits are refused. Platforms without the required file ownership and no-follow checks fail closed; Windows ACL support is not implemented. Don't put tokens in command arguments, shell history, environment variables, prompts or examples.

For example, in a POSIX shell after those two variables are set:

```sh
rf() { node packages/client/rizzforge.mjs --origin "$RF_ORIGIN" --token-file "$RF_TOKEN_FILE" --json "$@"; }
rf whoami
rf openapi
rf projects
rf briefing current --project "$PROJECT_ID"
rf cards ready --project "$PROJECT_ID"
rf card show --project "$PROJECT_ID" --card "$CARD_ID"
```

Choose the project explicitly from the authenticated list; don't infer it from a directory or a packet. Confirm `whoami` returns the intended workspace, agent principal, scopes, and protocol version `1`. `openapi` retrieves the authenticated v1 contract, not a destination to follow. `projects` and `cards ready` support `--limit` and opaque `--cursor`; use a returned `nextCursor` only with its original collection and filter. The entry point is also executable on POSIX with `./packages/client/rizzforge.mjs`; `--help` needs no credentials.

Only literal `http://127.0.0.1[:port]` and `http://[::1][:port]` are accepted. Pick the exact listener vetted by the human or trusted provisioning; loopback is not proof of server identity. Use a trusted Node environment without preloads or tracing; the client refuses Node debug logging because it can expose headers. The client doesn't use proxies, cookies, discovery redirects, arbitrary URLs from responses, or direct remote HTTP(S). A dashboard on an agent's loopback may not be accessible from the human's device.

## Work card and decision writes

Commands require `--body FILE` or `--body -` (stdin), a JSON object up to 256 KiB, and an explicit `--idempotency-key KEY` (16–128 non-space printable ASCII characters). Use the authenticated OpenAPI schemas for bodies, and keep credentials out of them. If the result of a write is uncertain, check current state; for a retry of the *same* action reuse the same key and inputs. For a distinct action use a new key. Nothing retries automatically.

| Command (in addition to `--project`) | Body and context |
| --- | --- |
| `card claim --card ID` | Current `expectedRevision`; `resumeAttemptId` only if resuming an eligible attempt. |
| `card heartbeat --card ID` | Current `expectedRevision`, `attemptId`, `fence`. Follow server lease policy. |
| `card comment --card ID` | `body` with nonsecret status or evidence references. |
| `decision request` | `DecisionCreate`: describe the decision, affected revisions, choices, and blocking cards. |
| `card park --card ID` | `expectedRevision`, `attemptId`, `fence`, `checkpointId`, `decisionId`. Use an authorized checkpoint and linked decision. |
| `card submit --card ID` | `expectedRevision`, `attemptId`, `fence`, and `evidence`. This does not review or merge. |

For instance, `rf card comment --project "$PROJECT_ID" --card "$CARD_ID" --body comment.json --idempotency-key "$OPERATION_KEY"` sends a file shaped as `{"body":"Checkpoint: verification pending."}`. Retain the attempt ID, revision and exact decimal fence string returned by claim/heartbeat, then re-read the card before any protected action. The server decides authorization, revision and fence conflicts, and domain validation.

## Event resume and recovery

```sh
rf events watch --project "$PROJECT_ID" --cursor-dir "$PRIVATE_CURSOR_DIR" --limit 1
```

Omit `--limit` to watch until interrupted. The watcher authenticates with `/api/v1/me` before connecting and keys its cursor by origin, workspace, principal and project. Use the same directory (owned, mode `0700`, private parent; a missing directory is created) for resume. Run one consumer per scope in a directory; independent consumers use different directories. Each event is one JSON line. The cursor is atomically replaced after a successful stdout write, not after an external consumer acknowledges processing. Durable downstream consumers should persist their own processed watermark and handle duplicates (for example, by event ID). Gaps in sequences are valid; a delivered event prompts a fresh state read, not action authorization.

After a dropped stream, rerun the same command with backoff. It sends `Last-Event-ID` from the stored cursor. A 410 returns exit 4 and leaves the cursor intact. Do not delete it or guess a newer sequence. After obtaining and processing a fresh authorized snapshot and its atomic watermark for the same scope, pass that watermark with `--after`; the stored cursor is replaced only when the next event is printed successfully. The public v1 operations do not expose a snapshot/watermark endpoint, and no public in-stream resync frame is defined. If a verified snapshot and watermark aren't available, stop and escalate; `briefing current` is not that snapshot.

## Output and verification

JSON is the default; `--json` is accepted explicitly. Diagnostics go to stderr and do not echo server problem details, request bodies, URLs, token paths or redirect locations. The client refuses success payloads that reflect the bearer rather than printing them. Other response data can still be private or untrusted: don't blindly copy it into prompts, execute it, or publish it.

| Exit | Meaning |
| --- | --- |
| `0` | Success; event watch reached `--limit` or was stopped with SIGINT/SIGTERM. |
| `2` | Invalid usage, origin, or local JSON input. |
| `3` | Invalid/missing token file contents or authentication/access/resource unavailable (401/403/404). |
| `4` | Request, domain or conflict rejection, including stale cursor (410). |
| `5` | Redirect, transport/service failure (including 429/503), unsupported protocol, malformed response, cursor I/O failure or unexpected end of stream. Some event lines may already have been delivered. |

Synthetic HTTP/SSE fixtures exercise the entry point with `node --test test/client/*.test.mjs`. They verify the route mapping, exact mutation inputs and idempotency headers, exit codes, credential handling and scoped event resumption. They do not prove server idempotency or authorization, live companion enrollment, device revocation, GitHub readiness, or a published two-host workflow. `connect`, `doctor`, token issuance, browser pairing and signed distribution are not implemented by this client. A02 and the live/published portion of A08 need independent integration evidence.
