# A09: production image tenant isolation

**Result:** Bounded pass for two synthetic tenants on the shipped local HTTP/SQL profile (R-SEC-01, R-OPS-01). Not a full A09 sign-off. Candidate source: `bdd33952def2908a040b446cecad971de649b9e4`.

## Reproduce

```sh
git archive bdd33952 | docker build --target production -t rizzforge:a09-bdd33952 -
RIZZFORGE_TEST_IMAGE=rizzforge:a09-bdd33952 test/isolation-image/run.sh
```

Ran on Linux x86_64 with Docker `26.1.5+dfsg1`, Node `22.23.5` and PostgreSQL `17.12` (`17.12-1.pgdg12+1`), using local production image ID `sha256:b249410b6560525080d0e78c31133e5d0864841b7f5b3ac75c5846cbf129b023`. The archive build hit cached layers for the Dockerfile's digest-pinned dependencies. A separate `docker build --network=none` attempt missed the npm layer cache and did not complete; this is not an offline fresh-build claim. The **test** runs with Docker `--network none`, no published ports, no external services, a fresh disposable `/data` volume, the unmodified production entry point and healthcheck, and UID/GID `999:999`. Only read-only test code is mounted; the request driver uses in-container HTTP loopback. No raw fixture material is printed by the test. Temporary diagnostic capture is private and removed on exit.

## Fixture provisioning

- **A** uses shipped `/internal/setup`, then the complete local invitation → Ed25519 challenge and approval → confirmation → activation → `/internal/agent-credential` path to create an observer. The setup credential is denied after initial redemption.
- **B** needs fixture provisioning: the profile has one installation-owner slot and a second independent tenant cannot be set up or complete installation-owner enrollment through this profile. The local test driver connects to the existing peer socket as `rizzforge_admin`, inserts only B's workspace, project, owner/device and observer/device (preactivated with an ephemeral Ed25519 public key), and calls the shipped `issueCredential` for the B owner's cookie. It does not change the installation owner or seed B domain or audit state. B's agent gets its actual bearer credential via the HTTP device-challenge and exchange endpoints; the B challenge starts before A enrolls, then B exchanges afterward. Both observers resolve to their intended workspace and device and have only `workspace:read`. Both tenants seed project artifacts and produce event/receipt state through HTTP.

## Redacted results

| Check | Observed |
| --- | --- |
| Shipped split SQL roles | HTTP connections ran as `rizzforge`; `rizzforge_admin` owned the forced-RLS domain tables. Neither was superuser or `BYPASSRLS`. The runtime lacked admin membership, public-schema creation, audit `SELECT` and recovery grant `INSERT`, but could insert audit rows. |
| Serial session switch and reused API pool | A → B → A, with one unchanged runtime PostgreSQL backend PID across the serial sequence. Owner cookies returned the right session; observer credentials returned only their own project. Identical `marker` IDs resolved to the local author. Same idempotency key wrote independent notes and replayed each local receipt. Foreign project paths, a foreign artifact ID under the local project, foreign SSE, foreign-device revocation and observer invitation were denied. |
| Transaction-local database scoping | In a separate max-one pool **as runtime role**, read-only fixture queries against `rf_project`, `rf_event` and `rf_receipt` saw only the selected scope. No rows for unset/mixed tenant scope. Backend PID stayed unchanged; settings were absent at the start of each transaction, including after an intentional rollback. |
| HTTP boundary | Noncanonical Host, mismatched Origin and missing CSRF on otherwise normal local requests were denied. |
| SSE and revocation during use | Two open observer streams used the same cursor and saw distinct local artifact events. Revoking B closed B's open stream without delivering a subsequent B event; B's existing bearer and previously signed pending exchange were denied. A's open stream still received a new A event. Revoking A then closed A's stream, denied its bearer on artifact GET, and denied a fresh device challenge. |
| Audit and backup diagnostics | Audited issuance and revocation exactly once per observer in the correct workspace with expected actor/subject IDs. No known plaintext fixture material in captured audit rows, API/PostgreSQL Docker logs, or backup and archive-list diagnostics. The scanner uses ephemeral SHA-256 fingerprints and a positive control; it checks plaintext token-shaped substrings (setup, session, CSRF, invite proof, approval, grant, signature, challenge nonce and bearer), not arbitrary encoding or unknown secrets. Live backup refused on the data lock; cold backup streamed a readable production cluster archive. |

**Backup finding:** The first cold archive after setup shows `./setup-token` in its manifest. This is the spent setup credential file: redemption clears the database setup hash but removes the file only on the next startup. Restarting before the second cold backup removed that entry. This is a backup **payload** retention finding, not a diagnostics leak or a still-valid setup grant. The test did not extract or scan the physical PostgreSQL/WAL archive, and a clean diagnostic scan does **not** make a backup safe to disclose. Keep using the operator-managed encrypted backup procedure in [infra/README.md](../../infra/README.md#cold-backup-and-quarantined-restore).

## Boundaries and open work

- No actual WebSocket ingress in this candidate: `apps/api/server.mjs` has an HTTP request server and SSE but no upgrade handler; the production image does not ship or start another WebSocket listener. No WebSocket probe was sent.
- SQL role separation is **not** OS process isolation. Both API and PostgreSQL run under the same OS account, and the shipped peer map admits that account as **both** database roles. The test's local provisioning and read-only inspection use that intended trusted operator context. The identity layer is scoped by authenticated joins and workspace predicates; forced RLS evidence here concerns the three named domain tables, not every identity or worker table.
- No separate worker process/role, live GitHub/App token issuance or revocation, Tailcat/remote ingress, forged-provenance scenario, encrypted backup destination or restore drill, or independent review was exercised here. Do not treat this slice as evidence for those A09 requirements.
