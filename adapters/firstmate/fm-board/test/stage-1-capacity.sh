#!/usr/bin/env bash
# Behavior of fm-fleet-capacity.sh --json on a home that has no state/ folder:
# the board is still a valid document and still carries that home's phone claims.
set -u

# shellcheck source=tests/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tests/lib.sh"
# shellcheck source=fm-board/test/helpers.sh
. "$ROOT/fm-board/test/helpers.sh"

command -v jq >/dev/null 2>&1 || { echo "skip: jq not found"; exit 0; }
command -v tasks-axi >/dev/null 2>&1 || { echo "skip: tasks-axi not found"; exit 0; }
TMP_ROOT=$(fm_test_tmproot fm-board-stage-1-capacity)
tb_contain_fleet_reads "$TMP_ROOT/fleet-reads"
unset FM_DATA_OVERRIDE FM_STATE_OVERRIDE FM_CONFIG_OVERRIDE FM_TASK_ID FM_TASK_INBOX TASKS_AXI_FILE TASKS_AXI_BACKEND

# The local route is read on a home with no state/ folder, so the script's list
# of state folders stays empty. Bash older than 4.4 (the /bin/bash of macOS)
# ends the script there under set -u when the list is expanded without a guard;
# a newer bash does not, so under one this shows only the answer, not that fault.
test_a_home_without_state_reads_its_claims() {
  local home=$TMP_ROOT/no-state out
  mkdir -p "$home/data" "$home/config"
  cat > "$home/data/backlog.md" <<'BACKLOG'
## In flight
- [ ] phone-work - Change the phone (repo: sample) (kind: ship) (since 2026-07-07)
  device=SER-1

## Queued

## Done
BACKLOG
  out=$(FM_HOME="$home" FM_ROOT_OVERRIDE="$ROOT" "$ROOT/bin/fm-fleet-capacity.sh" --json) ||
    fail "fm-fleet-capacity.sh failed on a home without state/"
  assert_equals 'fm-fleet-capacity.v1|["local"]|ok|fm-lane-capacity.v1' \
    "$(jq -r '"\(.schema)|\([.routes[].source] | tojson)|\(.routes[0].status)|\(.routes[0].capacity.schema)"' <<< "$out")" \
    "a home without state/ must still give a document with its own route read"
  assert_equals '{"status":"ok","reason":null,"items":[{"home":"main","task":"phone-work","device":"SER-1"}]}' \
    "$(jq -c '.routes[0].claims' <<< "$out")" "a home without state/ must still have its phone claims read"
  [ ! -e "$home/state" ] || fail "the read must not create state/"
  pass "a home without state/ gives a valid document with its phone claims"
}

fm_test_run test_a_home_without_state_reads_its_claims
