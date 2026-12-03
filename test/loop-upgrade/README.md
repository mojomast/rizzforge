# Terra F1: Go allowance upgrade

From a checkout with Git history, use a disposable local PostgreSQL database owned by a non-superuser. Pass its connection options to `psql` through the runner:

```sh
bash test/loop-upgrade/postgres.sh -h /path/to/socket -U upgrade_fixture -d upgrade_fixture
node --test test/loop-upgrade/broker.test.mjs
```

The PostgreSQL probe loads the unmodified allowance DDL from the first one-shot schema (`8927a48`) and the last one-shot schema (`59112ed`), seeds settled, uncertain, and reserved receipts, and runs the shipped migration under its startup lock in two separate transactions. It compares whole retained rows (including billing provenance when present), verifies the primary-key constraint and index are not rebuilt on the second run, then checks that two turns under one grant can coexist and that a retained turn cannot be inserted again under a different grant. The broker test invokes the actual ledger code with synthetic receipts in both pre-SQLite formats. Both replay and a new turn on a previously consumed legacy grant are refused, with the legacy receipts left intact.

Verified with PostgreSQL 17.12 (`postgres:17-bookworm` image ID `sha256:850a2f036953dbe09006295666ee46737e4a15f9ede370bf3bf5718ec0a9e087`) in a networkless container over its Unix socket and with Linux Node 22.19.0 for the broker. Both PostgreSQL fixtures passed; the unmodified `e3acaaf` migration failed the primary-key assertion as expected. The broker test passed without provider access. This is a database/ledger regression probe, not an HTTP or live provider test.
