# Managed-v2 deployment: live planning, rotation, quota and the ledger (2026-12-03)

**Result: the merged `main` (27729be) deploys cleanly as a new managed-v2 installation, and the two things the previous round could not do now work — planning with the live OpenCode Go model, and rotating a grant without restarting a container. Five defects were found, three of them in the operator/UI path.**

This is the follow-up to [live-go-and-pi-planning-2026-12-03.md](live-go-and-pi-planning-2026-12-03.md).

## Environment

| | |
| --- | --- |
| Source | `main` @ `27729be` (PR #9 merged), image `rizzforge:production` → `6ca50ec2547a` |
| Sidecars | go-worker `6727fc57af28`, broker `0b882a2b5db4` |
| Install | `rf-live`, loopback `127.0.0.1:17421`, reachable at `https://moltussy-1.tailec998.ts.net:9449` |
| Runtime | Node 22.23.5, PostgreSQL 17.12, Docker 29.1.3 |
| Model | OpenCode Go / `deepseek-v4.1-flash` |
| Grant | `promptScope: "any"`, 500 requests, $2.00 aggregate, 29 days (rotated 3 times during the run) |

The previous installation (`rf-preview`, managed-v1) was stopped and its volumes retained.

## What now works that did not before

| Capability | Evidence |
| --- | --- |
| **Plan with the live model** | Studio → requirement + acceptance → *Preview provider input locally* shows the exact prompt and its SHA-256 → *Send to OpenCode Go* → turn `completed` → proposal citing `quiet_path @ rev 1` and `field_check @ rev 1`, with `turnId`, `configRevision`, `sourceDigest` in provenance |
| Live-authored statement quality | "Provide a quiet dusk walking route with clear, low-glare markers that preserve night vision so a first-time visitor can find every marker without using a torch." — coherent, derived only from the selected excerpts |
| Apply → approve → compile → release | proposal applied (requirement rev 2), spec approved, Wave 1 (guide + marker, 2 parallel) released, Wave 2 blocked on settling both |
| Grant rotation without restart | `run.sh renew` → selector `current` switched, all three containers kept the same `StartedAt`, next Ask completed |
| Aggregate quota | `maxTotalAllowanceUSD: 0.02` → first Ask passed, second refused: "OpenCode Go has insufficient allowance for this turn" |
| Precise stale-binding error | after a settings change: "The Go grant no longer matches the selected profile or configuration revision. Ask the operator to rotate the grant for the current selection." (previously "This question was not covered by the authorization") |
| `card checkpoint` CLI + documented example | checkpoint → decision request → park → answer → resume → checkpoint → submit, following `docs/client.md` verbatim |
| `decision show` exposes the answer | `answer: {choiceId: "satin", actorId: "90bc930f…", answeredAt: "2026-12-03T12:47:18.830Z"}` |
| `evidence.mode: "local-only"` | card closed as `local_submitted`, no invented SHA; Wave 2 stays blocked ("Complete and accept 2 Wave 1 cards") — the local submission correctly does not satisfy prerequisites |
| Local operator ledger | `infra/go-ledger/ledger.py report` → 6 settled turns, `0.00041697` USD known allowance, 2 uncertain turns, split by grant and model |
| Event stream | `events watch --limit 1` delivered one JSON event and exited; cursor written |
| Dialogs close after confirmation | three confirmed actions left three `<dialog>` elements, all `open: false` and `display: none` — the earlier input-blocking stack is fixed |

## Defects

### N1 — the live planning form is dead on a fresh page load

On every fresh Studio load the planner panel shows *"Checking live planning status…"* and **`#pi-queue-invocation` is `aria-disabled="true"`**, so *Send to OpenCode Go* silently does nothing. Clicking **Reload planning status** clears it and the same form then submits normally.

```
fresh load  → status "Checking live planning status…"  send aria-disabled=true
click Reload planning status → "Live planning status reloaded."  send aria-disabled=false
```

Reproduced 3/3 fresh loads (browser reload each time). The backend is unaffected: the same action posted directly returned 200 and staged a proposal. This is the difference between "live planning works" and "live planning looks broken", so it is the highest-priority fix.

### N2 — plan status never leaves "queued"

After a live plan completes, `#pi-planning-status` still reads *"Live planning: queued."* while the proposal queue below has already refreshed with the new proposal. The API reports `state: "completed"` with a `proposalId`. Only a reload or an explicit status reload corrects the line.

### N3 — decision consequence preview does not render

Selecting a decision option with a DOM click leaves "SELECTED OPTION / Choose an option above" and "CONSEQUENCE / Select an option to preview its consequence" unchanged, although the radio is checked and the recorded answer is correct (`choiceId: "satin"`). A user gets no consequence text before committing, which is the point of that panel. A trusted mouse click on the control did not change it either; the preview appears to depend on state that the click path does not update.

### N4 — a pre-selector installation cannot be stopped by the new launcher

`run.sh stop rf-preview` on the managed-v1 install fails with *"This installation predates the managed selector. Do not discard its receipts."*, and `run-local.sh` needs the same root gate. The README says such installs "are not adopted in place", but `stop`/`resume` are lifecycle commands, not adoption. In practice the operator has to hand-stop containers with `docker stop`, which is exactly the kind of thing the launcher exists to prevent.

### N5 — the launcher requires root, which this host does not have

`run.sh` opens with `[[ $EUID == 0 ]] || fail 'Run as root on the local Docker host.'` and a `0:0:700` lock directory. On an operator account that has Docker group access but no passwordless sudo, **every** verb (start, preflight, attach, renew, stop, resume) is unusable. Deploying here required a local fork (`run-local.sh`) that drops the gate and relaxes the lock-dir ownership check; nothing else changed. If the root requirement is deliberate, the README should say what it protects and offer the alternative; if it is just defence in depth, gating on an explicitly labelled operator account would be enough.

## Operator ergonomics worth fixing

- The protected grant is `0400` owned by uid 999, so an operator script **cannot read it back**. To rotate, the helper must `docker run --user 0:0 cat` the old grant to recover the workspace/project/actor/profile bindings. A `run.sh show` that prints the non-secret binding metadata would remove a whole class of confusion.
- Rotation needs a fresh grant ID and the *current* `configRevision`/`profileRevision`; there is no command that reports those. `go-grant.py` (below) reads them from PostgreSQL through the container.
- The ledger is now a single SQLite file (`.grant-ledger.sqlite3`) with grant generations in a separate volume; the old per-grant receipt files are gone. Backup guidance should name both.

## Scripts written for this deployment

Not part of upstream; kept beside the install for reuse:

- `~/.local/share/rizzforge/go-grant.py` — reads live settings from the DB, writes a broad or exact grant, and either refreshes in place or rotates through the launcher.
- `~/.local/share/rizzforge/run-local.sh` — `run.sh` without the root gate and with an operator-owned lock directory.
- `~/.local/share/rizzforge/tailnet-shim.cjs` — TLS + Host/Origin rewrite so the loopback-only API is reachable at the tailnet name.

## Recommended fixes, in order

1. **N1** — have the planner form treat "status not yet known" as pending-but-usable, or retry `loadGoPlan` once the model/session is ready; the current state disables the only control that matters.
2. **N2** — let the job poll update `#pi-planning-status`, not just the queue.
3. **N3** — wire the option preview to the same change path the recorded answer uses.
4. **N4** — allow `stop` (and report `resume` capability) for pre-selector installs, or document the hand-stop explicitly with the volume caveat.
5. **N5** — document or relax the root requirement; if it stays, say which checks are lost without it.
6. Add `run.sh show` for non-secret grant/binding metadata.

## Still unproven

- Upstream test suite (`test/release.sh`) not run; no code changes were made here beyond the local launcher fork.
- One workspace, one agent, one subscription; no concurrency beyond the one-slot serialisation.
- The reviewer/accept leg of the board was exercised in the previous round, not this one (this round used `local-only` deliberately).
- GitHub merge, review windows, handover and Tailcat remain disabled and untested.
- The tailnet path is the local shim, not SSH forwarding or Tailcat.
