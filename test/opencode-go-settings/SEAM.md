# P3 settings seam (jobs and integrator)

Import `readPiGoSelection(ctx, { lock: true })` from `apps/api/pi/settings.mjs`
in the existing scoped transaction, using the standard authority → project →
settings lock order for admission and revalidation. It returns `null` when the
mode is not `go` or the active pair is unsupported, otherwise exactly
`{mode:'go', configRevision, profileId, profileRevision, providerId, modelId}`.
It does not read the test secret table, the broker key, or make network requests.
Revalidate the entire tuple to fence in-flight work. Actual broker availability
and provider entitlement are not certified by this read or by profile checks.

Catalog `opencode-go`, exact `kimi-k3` as in P1's `models.mjs`; see `PI_GO_PROVIDER_ID`
and `PI_GO_MODEL_ID` exported by settings. When merging P1, import or cross-check
its allowlist to keep the two catalogs in sync. Settings select `go` using the same
revisioned shape as `test`. Test profiles cannot be selected in Go mode or vice
versa. Legacy test job admission already rejects any non-test mode; `studioPropose`
already only accepts demo mode. Ask Pi in Go mode is the jobs lane's dispatch.

**Integrator glue (outside P3-owned paths):** merge the `piSettingsWire` export
from `./settings-wire.mjs` into `piWire` in `apps/api/pi/schema.mjs` (import and
spread after the existing entries, or remove the old settings-only entries).
The pre-receipt input validator must reject Go credential replacement before
extracting any submitted value. Update existing complete-default tests and
contract fixtures deliberately, preserving the sandbox-only fixture for the
test-worker descriptor test. `liveEnabled:false` is retained as a legacy test
capability; Go usability/entitlement is not inferred from it.

## Offline evidence

`test/opencode-go-settings/db-run.sh` passed both tests using the project's
cached `rizzforge:contributor-verified` image (Node 22.23.5, PostgreSQL 17),
with `--network none`, read-only source mounts, and a fresh tmpfs for the
disposable database. The test verifies a legacy schema upgrade, selection
preservation, profile storage without credentials, a local-only check, Go
selection persistence after migration replay and API pool restart, and refusal
of legacy jobs before reserving a test wallet. This is domain/SQL evidence,
not HTTP/browser or subscription-entitlement evidence.

```sh
export TMPDIR=$HOME/.cache/rizzforge-go/tmp
args=(); for dir in apps test packages contracts; do
  args+=(--mount "type=bind,src=$PWD/$dir,dst=/app/$dir,readonly")
done
docker run --pull=never --rm --network none \
  --tmpfs "$TMPDIR:uid=999,gid=999,mode=0700" -e TMPDIR="$TMPDIR" \
  "${args[@]}" --workdir /app --entrypoint /bin/bash \
  rizzforge:contributor-verified test/opencode-go-settings/db-run.sh
```
