#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node tests/final-stack/run.mjs --beat2
echo 'PASS Beat 2 — Payments recovered one cancellation command and Booking released its holds.'
