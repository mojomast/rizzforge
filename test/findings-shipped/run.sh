#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
exec bash test/loop-browser/run.sh findings "$@"
