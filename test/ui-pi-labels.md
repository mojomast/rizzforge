# Pi browser selectors

Use accessible roles and names unless an attribute is noted. Settings is under
the `Workspace settings` navigation link (`#settings/pi`), heading `Pi planner`.

- `Saved profile` select (`New profile` or an option named `<providerId> / <modelId> · <profileId>`).
- `Provider`, `Model`, `Credential action` selects. Credential actions: `Leave unchanged`,
  `Replace credential`, `Unlink credential`. `Replacement credential` password input
  appears only for replacement. `Save profile`, then `Check profile`, then `Activate profile`.
- `Use demo planner`, `Disable planner`, `Reload Pi settings` buttons.
- Studio: `Queue Pi invocation` form with `Requirement` select,
  `Acceptance criteria` and `Source notes (optional)` checkbox groups, and `Planner prompt`.
  Submit button: `Queue invocation`. Legacy demo action: `Request Pi fixture`.
- `Pi invocation status` heading; `Reload job status` button. Rows have
  `data-pi-job-id`; each active row has `Cancel invocation`.
- `Pi proposal queue`: cards have `data-pi-proposal-id`; `Apply proposal` opens
  `Apply this Pi proposal?` with explicit `Apply proposal` confirmation.
- Specification: `Approved snapshot history` rows have `data-snapshot-digest`,
  `Inspect snapshot` and `Download snapshot JSON`. While approved, the top action
  `Open approved snapshot` also opens the frozen snapshot dialog.
