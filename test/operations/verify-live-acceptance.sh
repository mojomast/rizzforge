#!/usr/bin/env bash
# Live read-only acceptance: cross-surface consistency is necessary but NOT
# sufficient. Independent factual correctness assertions run separately so
# surfaces that agree on an incorrect state still fail acceptance.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
: "${RIZZFORGE_ORIGIN:=http://127.0.0.1:18080}"
: "${RIZZFORGE_PROJECT_ID:=0b3182d2-7da8-4f96-aaaf-34f6b01a91a7}"
: "${RIZZFORGE_TOKEN_FILE:=/home/mojo/.config/rizzforge-private/token}"
: "${FACTUAL_EXPECTATIONS:=test/fixtures/operations-intelligence/live-factual-expectations-v2.3.json}"
export RIZZFORGE_ORIGIN RIZZFORGE_PROJECT_ID RIZZFORGE_TOKEN_FILE FACTUAL_EXPECTATIONS
node test/operations/verify-state-consistency.mjs
node test/operations/verify-factual-correctness.mjs
