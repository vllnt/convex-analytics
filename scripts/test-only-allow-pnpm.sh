#!/usr/bin/env bash
#
# test-only-allow-pnpm.sh — the root preinstall check accepts pnpm (and no user agent)
# and refuses npm, yarn and bun with a clear message.

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT/scripts/only-allow-pnpm.mjs"
failures=0

run() {
  local name="$1" expected="$2" agent="$3" output status
  if [[ "$agent" == "<unset>" ]]; then
    output="$(env -u npm_config_user_agent node "$SCRIPT" 2>&1)"
  else
    output="$(npm_config_user_agent="$agent" node "$SCRIPT" 2>&1)"
  fi
  status=$?
  if [[ "$status" != "$expected" ]]; then
    printf 'FAIL %s: expected exit %s, got %s\n%s\n' "$name" "$expected" "$status" "$output" >&2
    failures=$((failures + 1))
    return
  fi
  if [[ "$expected" == 1 ]] && ! grep -qF "installs with pnpm" <<< "$output"; then
    printf 'FAIL %s: no clear message\n%s\n' "$name" "$output" >&2
    failures=$((failures + 1))
    return
  fi
  printf 'OK    %s\n' "$name"
}

run "pnpm is allowed" 0 "pnpm/10.34.8 npm/? node/v24.22.1 linux x64"
run "no user agent is allowed" 0 "<unset>"
run "npm is refused" 1 "npm/11.6.2 node/v24.22.1 linux x64 workspaces/false"
run "yarn is refused" 1 "yarn/1.22.22 npm/? node/v24.22.1 linux x64"
run "bun is refused" 1 "bun/1.3.0 npm/? node/v24.22.1 linux x64"

if [[ "$failures" -ne 0 ]]; then
  echo "FAILED $failures test-only-allow-pnpm case(s)" >&2
  exit 1
fi
echo "OK    test-only-allow-pnpm.sh"
exit 0
