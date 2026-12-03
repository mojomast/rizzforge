# N4: stopping historical Go installations

The `2accfdeb38d3bd75609876b6b1d5b316220867dc` launcher had allocation/role labels, six labelled named volumes and a labelled broker bridge. Its API stored `org.rizzforge.go.grant-id` and `RIZZFORGE_GO_GRANT_ID`; an attached broker had read-only key/grant bind mounts and a persistent receipt volume. It did not have a selector label or selector/generation volumes. Its bundled DDL used `PRIMARY KEY (w, grant_id)` in `rf_pi_go_allowance`; its broker's one-shot receipt was a per-grant file. `e95bd700d9ec949b56a2dd74920906a62b64bc66` introduced `managed-v1`, and `18a22c95c9878befe3b8a274497abea703313009` introduced `managed-v2`. Those are the only managed versions recognized here.

The current launcher supports **only stop** for a recognized pre-selector installation. It validates the allocation, roles, resource labels, fixed-grant API markers, mounts and attached image IDs before any stop. It rejects explicitly empty/future selectors, reserved-name collisions and auto-removing containers. It stops by exact container ID, API first and Pi last, including a valid partially attached stack. It does not migrate, adopt, rename or delete resources, nor read protected file contents or invoke the managed generation tool for legacy stop. Managed installations retain their usual resume path.

## Reproduce

Run as root on a disposable local Docker host from a checkout with the three commits above. Preload the launchers' pinned Node base (`node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb`) and supply local production images for `2accfde` and a managed build. Requires Bash, Git, Node, curl and Docker with the classic builder. `TMPDIR` must be a writable path visible to the daemon for fixture bind mounts.

```bash
bash -n infra/opencode-go/run.sh
bash -n test/findings-legacy/run.sh
bash -n test/findings-legacy/docker.sh
bash test/findings-legacy/run.sh rizzforge:go-main-2accfdeb38d3 rizzforge:verify-8586d42
```

The fixture uses unmodified historical launcher sources and real local Docker containers. Its CLI shim adds `--internal` to broker bridge creation and records arguments to `docker stop`; no Docker decisions are mocked. The Pi/Go workers and helper containers use `--network none`; only the localhost API's readiness endpoint is queried. The fixture creates its own synthetic key, grant and receipt, and cleans up only its disposable resources. No provider request is sent.

## Recorded result (2026-12-03)

Docker Engine `26.1.5+dfsg1`, Linux `6.12.113+deb13-cloud-amd64`, host Node `v20.19.6`. Legacy production image ID `sha256:52ab539056d8d35b725d20b63357af59990ae2de9698f7f0f082300a7fbd8e88`; managed production image ID `sha256:96d364d462345e68f9682972a18579234e05787eca3bed4e85018eed8de4d55d` for both managed launcher layouts. The harness root was UID-mapped and could not write the host `/run`; the passing run used a private mount namespace with a writable `/run` containing the same host Docker socket. The production lock-directory code was not modified or bypassed.

- **Legacy keyless:** rejected unsupported lifecycle operations, a foreign broker name, a matching-label auto-removing broker, a reserved managed volume, and empty, future and malformed selector values without issuing a stop. Verified repeated exact-ID stop and the old database primary key after booting again with the original launcher.
- **Legacy attached and broker-only:** verified repeated exact-ID stop and byte-identical historical receipt after both layouts.
- **Managed v1/v2:** verified exact-ID repeated stop and readiness on resume, first keyless then attached, with selector/generation volumes retained.

Not tested: live provider access, full upgrade/restore or an in-place legacy migration. None is required for stopping an existing historical stack.
