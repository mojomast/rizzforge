# Contributor setup

Read [the build plan](build.md), [the acceptance matrix](acceptance.md) and [the contract boundary](../contracts/internal.md) first. The local profile has a single API process and PostgreSQL database. Keep leases, decisions and event publication in the same transaction as the protected project mutation. External effects need a separate durable intent and reconciliation proof.

Node dependencies are locked. `npm ci` installs the core, `npm run test:contracts` checks the published schemas, and `node packages/contracts/generate.mjs --check` verifies the checked-in operation bindings. To change a public operation, edit its schema and fixtures first, regenerate the bindings and exercise a real request. Do not use a successful adapter unit test as evidence that the corresponding hosted service works.

The local integration harness (`npm run test:e2e`) requires PostgreSQL 17 server binaries, `pg_config`, `curl` and Node on Linux. It creates a private temporary cluster and runs the service with a non-superuser role. Its destructive cleanup applies only to that temporary directory. Do not point proof runners at a customer deployment.
