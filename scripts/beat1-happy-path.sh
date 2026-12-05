#!/usr/bin/env bash
# Beat 1 — authenticated booking, payment, notification, completion and payout.
set -euo pipefail
cd "$(dirname "$0")/.."

for command in node docker git openssl; do
  command -v "$command" >/dev/null || { echo "Missing required command: $command" >&2; exit 2; }
done
node -e 'if (+process.versions.node.split(".")[0] < 22) { console.error("Beat 1 requires Node 22+."); process.exit(2); }'
docker compose version >/dev/null

for variable in FINAL_STACK_DIRECTORY FINAL_STACK_PROJECT FINAL_STACK_KEEP FINAL_STACK_TELEMETRY FINAL_STACK_FAULTS FINAL_STACK_RESOURCES; do
  if [[ -n "${!variable:-}" ]]; then
    echo "Unset $variable before running the isolated Beat 1 demo." >&2
    exit 2
  fi
done

echo 'Beat 1: start a disposable authenticated stack and create one synthetic gateway booking.'
node tests/final-stack/run.mjs --beat1
echo 'PASS Beat 1 — booking paid, completion delivered, and one charge and one payout recorded.'
