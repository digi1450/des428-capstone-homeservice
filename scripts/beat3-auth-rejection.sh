#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node tests/final-stack/run.mjs --beat3
echo 'PASS Beat 3 — Keycloak gateway token was rejected with HTTP 401 on a Booking-only Payments endpoint.'
