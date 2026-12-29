#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

ALLOW_TEST_MODE="false"
if [[ "${1:-}" == "--allow-test-mode" ]]; then
  ALLOW_TEST_MODE="true"
fi

echo "==> 1. Running Worker unit test suite..."
node test/worker.test.mjs

if [[ "$ALLOW_TEST_MODE" != "true" ]] && grep -Eq '^\s*TEST_MODE\s*=\s*"true"' wrangler.toml; then
  echo "ERROR: Refusing production deploy with TEST_MODE=\"true\" in wrangler.toml!" >&2
  exit 1
fi

echo "==> 2. Deploying Worker via wrangler..."
npx wrangler deploy

echo "==> 3. Verifying live /v1/health..."
HEALTH_JSON="$(curl -fsSL https://morning-gazette-ai-proxy.morning-gazette.workers.dev/v1/health)"
echo "$HEALTH_JSON"
if [[ "$ALLOW_TEST_MODE" != "true" ]] && echo "$HEALTH_JSON" | grep -q '"test_mode":true'; then
  echo "ERROR: Live /v1/health still reports test_mode: true!" >&2
  exit 1
fi
echo "Worker deploy & health verification PASSED."
