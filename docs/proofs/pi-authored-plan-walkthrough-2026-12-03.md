# Proof: authoring a code review workflow with Pi (manual today)

Date 2026-12-03 · build `rizzforge:main-d30ae8f` (`8b17a64918e9`) · fresh self-hosted install, `main` @ `d30ae8f` · Pi on OpenCode Go serving `deepseek-v4.1-flash` · owner session, local board live, GitHub merge disabled.

This records what a person actually had to do to turn one sentence into a planned, released wave, and where the app made them retype what Pi had already said. It is the evidence behind [the Pi graph authoring plan](../pi-graph-authoring-plan.md).

## What was asked and what happened

**Turn 1 (Ask Pi).** "We need a code review workflow for our repositories… sketch the stages and say what has to exist." → **Failed** · `go_invalid_usage` · "OpenCode Go usage could not be confirmed". The broker recorded an `uncertain` allowance row (`charged_input 2048`, `charged_output 512`, phase `uncertain`) and consumed the attempt (`charge 1382401`).

**Turn 2 (Ask Pi, retry).** Shorter prompt → **Completed**. Pi returned three stages (author prep, peer review, resolve and merge).

**Interview (design template, topic "Code review workflow").** Three questions asked and answered by the person; Pi produced a sourced recap; **Stage proposal for review** created proposal `3f72649e…`. Applying it in Studio created the requirement **Code review workflow** rev 1 — the only structural artifact Pi caused to exist.

**Planning invocation.** Requirement + four acceptance criteria selected, provider input previewed (prompt SHA-256 `718114fa…`), turn completed, proposal applied → requirement rev 2 with Pi's one-line statement.

**Hand authoring after that.** Four acceptance criteria via the create dialog; four work packages via the create dialog (priority, verification instructions, handoff instructions, owned paths); eleven relationships (`verifies` ×4, `implements` ×4, `depends_on` ×3) — the first four attempted through **Add relationship** failed, the rest were added through the graph API.

**Result.** Specification rev 18 approved (digest `c71c7abf…`), plan `33dffd37…` compiled: Wave 1 released (card `ready`), Wave 2 blocked on it, Wave 3 two parallel packages blocked on Wave 2.

![Chat with Pi: the design conversation and the interview recap side by side](../screenshots/pi-authoring-chat.png)
![Studio semantic canvas after the manual authoring](../screenshots/pi-authoring-studio.png)

## Cost of the manual middle

| Step | Model contribution | Person's work |
| --- | --- | --- |
| 2 chat turns | the whole design | one sentence each |
| interview (3 Q) | recap text | 3 answers, 3 advance actions |
| 1 proposal apply | requirement statement | apply click |
| acceptance criteria | none | 4 dialogs, ~12 fields |
| work packages | none | 4 dialogs, ~24 fields |
| relationships | none | 11 submits |

Pi produced the reasoning and roughly 1 of the 9 artifacts. The other 8 and all 11 edges were transcribed by hand.

![Project map with typed dependency edges after arranging](../screenshots/pi-authoring-map.png)
![Plan and board: Wave 1 released, Waves 2 and 3 blocked with reasons](../screenshots/pi-authoring-plan.png)

## Defects observed

1. **`go_invalid_usage` on a long Ask.** A prompt asking for a multi-stage design failed with "usage could not be confirmed" while the identical shape of request succeeded when shortened and when replayed directly against the provider with usage on the terminal frame. Left an `uncertain` ledger row that cannot be reconciled. Probable class: response shape under a longer completion (terminal frame without usage, or an interrupted stream) is treated as terminal.
2. **Work-package creation fails silently.** With a required field empty, the create dialog does not submit, does not send a request, and shows no error or field highlight. The form uses native constraint validation inside a dialog with no visible message.
3. **Add relationship can open the wrong dialog.** After a create, the create dialog remains open; the relationship entry point then re-renders "Create artifact", so the relation is never staged. Reported here from three consecutive attempts.
4. **Two "with Pi" sheets are deterministic parsers.** Both say so in their own copy ("Nothing here is sent to a model", "chat replies cannot submit changes"), while chat says Pi is live. A person reading the UI reasonably concludes Pi can write the graph. It cannot.

## Not verified

- Native desktop tab-switch behaviour for the hidden-tab status (visibility was emulated by overriding `document.hidden`, as the shipped browser test does).
- Any live GitHub merge path — the broker is disabled by design in this build.
- Multi-user concurrency on the same graph while a bundle is applied (no bundle exists yet).
