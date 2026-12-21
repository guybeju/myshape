#!/usr/bin/env bash
# The status of each piece of work on the 機器 tab (adapter section 3.1): what
# fm-topic-board-read.sh reports of a task's agent, which status fm-board.sh
# feed gives it, and how the machines block joins it by home and task id.
# The busy records are written by the real fm-busy-event.sh and read by the
# real fm-busy-lib.sh. Most tests hand the reader a written snapshot, so one
# feed shows many cases; the last one runs the real fm-fleet-snapshot.sh and
# fm-crew-state.sh against a fake tmux, which pins the words the rules match.
# Every test has homes of its own, named after it, so none clears another's.
set -u

# shellcheck source=tests/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tests/lib.sh"
# shellcheck source=fm-board/test/helpers.sh
. "$ROOT/fm-board/test/helpers.sh"

command -v jq >/dev/null 2>&1 || { echo "skip: jq not found"; exit 0; }
TMP_ROOT=$(fm_test_tmproot fm-board-stage-1-agents)
tb_contain_fleet_reads "$TMP_ROOT/fleet-reads"
unset FM_DATA_OVERRIDE FM_STATE_OVERRIDE FM_CONFIG_OVERRIDE FM_PROJECTS_OVERRIDE FM_TASK_ID FM_TASK_INBOX TASKS_AXI_BACKEND
export TB_LOG="$TMP_ROOT/calls.log" TB_PLAY="$TMP_ROOT/play" TB_REMOTES="$TMP_ROOT/remotes"
export TB_SSH_HOSTS="$TMP_ROOT/hosts"
mkdir -p "$TB_PLAY" "$TB_REMOTES" "$TB_SSH_HOSTS"
: > "$TB_LOG"
HOLD_SET=2026-07-20T00:00:00Z
HOLD_EPOCH=$(jq -n --arg t "$HOLD_SET" '$t | fromdateiso8601')

# The code root of most tests: this checkout's scripts, with a snapshot that
# prints the home's own snapshot.json, and an fm-on.sh whose home <id> answers
# as an older version (no agent field) while $TB_REMOTES/<id>/old exists.
FAKE="$TMP_ROOT/root"
tb_make_fake_root "$FAKE"
rm "$FAKE/bin/fm-fleet-snapshot.sh"
cat > "$FAKE/bin/fm-fleet-snapshot.sh" <<'SH'
#!/usr/bin/env bash
# fm_backlog_archived_done_ids: the word the reader's capability check looks for.
exec cat "$FM_HOME/snapshot.json"
SH
mv "$FAKE/bin/fm-on.sh" "$FAKE/bin/tb-fm-on.sh"
cat > "$FAKE/bin/fm-on.sh" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [ "$2" = fm-topic-board-read.sh ] && [ -e "$TB_REMOTES/$1/old" ]; then
  "$(dirname "$0")/tb-fm-on.sh" "$@" | jq -c 'del(.tasks[].agent)'
  exit
fi
exec "$(dirname "$0")/tb-fm-on.sh" "$@"
SH
chmod +x "$FAKE/bin/fm-fleet-snapshot.sh" "$FAKE/bin/fm-on.sh"

# new_fleet <name>: a main home with the local secondmate sm1 and the remote
# far-<name>, all new and empty; sets MAIN, SM, FAR and FAR_ID, and CLOCK, the
# epoch every record and snapshot of the fleet is dated from, so an age does
# not depend on how long the test takes.
new_fleet() {
  local home
  CLOCK=$(date +%s)
  FAR_ID="far-$1"
  MAIN=$(tb_make_home "$1-main")
  SM=$(tb_make_secondmate_home "$1-sm" sm1)
  FAR=$(tb_make_secondmate_home "remotes/$FAR_ID" "$FAR_ID")
  cat > "$MAIN/data/secondmates.md" <<EOF
# Secondmates
- sm1 - Local helper (home: $SM; scope: sample work; projects: alpha; added 2026-11-01)
- $FAR_ID - Remote helper (host: farbox; root: /srv/fm; home: /srv/fm-home; scope: remote work; projects: beta; added 2026-11-01)
EOF
  for home in "$MAIN" "$SM" "$FAR"; do snapshot "$home"; done
}

# lane <home> <id> [<topic>]: an open lane of <home>, tagged when a topic is given.
lane() {
  fm_write_meta "$1/state/$2.meta" "window=firstmate:fm-$2" "worktree=$1/projects" \
    "project=sample" "harness=claude" "kind=ship" "mode=ship" "yolo=off"
  mkdir -p "$1/data/$2"
  [ -z "${3:-}" ] || printf '%s 2026-07-01T00:00:00Z\n' "$3" > "$1/data/$2/topic"
}

# row <id> <state> <source> <detail> [<jq filter>]: a snapshot task row whose
# endpoint exists and whose status log is empty, changed by <filter>.
row() {
  jq -cn --arg id "$1" --arg state "$2" --arg source "$3" --arg detail "$4" '
    {id: $id, kind: "ship", harness: "claude", backend: "tmux",
     current_state: {state: $state, source: $source, detail: $detail},
     endpoint: {exists: true}, paths: {status_log: {last_event: {state: "", age_seconds: null}}},
     hints: {open_decisions: []}}' | jq -c "${5:-.}"
}

# said <verb> <age>: the filter that makes <verb>, written <age> s ago, a row's last status line.
said() {
  printf '.paths.status_log.last_event = {state: "%s", age_seconds: %s}' "$1" "$2"
}

# held <id> [<jq filter>]: a backlog record with a live captain hold, changed by <filter>.
held() {
  jq -cn --arg id "$1" --arg set "$HOLD_SET" '{structured: true, id: $id, title: $id, kind: "ship",
    state: "in-flight", hold_kind: "captain", hold_reason: "要合併嗎？", hold_bucket: "live",
    hold_until: null, hold_age_days: 1, hold_set: $set, body_lines: []}' | jq -c "${2:-.}"
}

# snapshot <home> [<row or record json>...]: write the home's snapshot, taken at
# CLOCK; an object with a structured key is a backlog record, others are tasks.
snapshot() {
  local home=$1
  shift
  printf '%s\n' "$@" | jq -cs --argjson at "$CLOCK" 'map(objects) | {generated: ($at | todate),
    tasks: map(select(has("structured") | not)), backlog: {records: map(select(has("structured")))}}' \
    > "$home/snapshot.json"
}

# turn <home> <id> <busy|idle|unknown> <age> [<source>]: the task's busy record
# as its harness writes it, with the event <age> s before CLOCK.
turn() {
  local gen
  gen=$("$ROOT/bin/fm-busy-event.sh" arm "$1/state" "$2") || fail "arming $2 failed"
  "$ROOT/bin/fm-busy-event.sh" apply "$1/state" "$2" "$3" --gen "$gen" \
    --source "${5:-claude-hook}" --event test || fail "the busy event of $2 failed"
  at "$1/state/$2.busy-state" "$4"
}

# at <file> <age>: make <file> changed <age> s before CLOCK (negative: after it).
at() {
  fm_touch_epoch "$((CLOCK - $2))" "$1"
}

# feed <home> [<root>]: fm-board.sh feed of <home> for MAIN.
feed() {
  local root=${2:-$FAKE}
  MYSHAPE_HOME="$MAIN" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-board.sh" feed "$1" 0 -
}

# refresh [<root>]: one reading of every machine for MAIN.
refresh() {
  local root=${1:-$FAKE}
  MYSHAPE_HOME="$MAIN" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-board.sh" machines-refresh || fail "machines-refresh failed"
}

# block [<root>]: the machines block of feed main.
block() {
  local out
  out=$(feed main "$@") || fail "feed main failed"
  jq -c '.machines' <<< "$out"
}

# work <block> [<machine>]: the machine's work (this machine's by default), one
# "<name> <topic> <status> <seconds from the last change to CLOCK> <mark>" a line.
work() {
  jq -r --arg id "${2:-}" --argjson at "$CLOCK" '.machines[]
    | select(if $id == "" then .label == "本 PC" else .id == $id end) | .resources.work.items[]
    | "\(.name) \(.topic // "-") \(.status) \(if .since == null then "-" else $at - .since end) \(.also_running // "-")"' <<< "$1"
}

# status <block> <name>: "<status> <age> <mark>" of this machine's <name>.
status() {
  work "$1" | awk -v name="$2" '$1 == name { print $3, $4, $5 }'
}

# near <expected> <actual> <message>: equal, with the age at most 3 s from the
# expected one: the real snapshot reads its clock more than once.
near() {
  local -a want got
  read -ra want <<< "$1"
  read -ra got <<< "$2"
  if [ "${want[1]:-}" != - ] && [[ "${got[1]:-}" =~ ^-?[0-9]+$ ]] &&
    [ $((got[1] - want[1])) -le 3 ] && [ $((want[1] - got[1])) -le 3 ]; then
    got[1]=${want[1]}
  fi
  assert_equals "$1" "${got[*]:-}" "$3"
}

CASES=()
EXPECTED=()

# case_of <id> <expected "<status> <age> <mark>"> <json>...: one case of the table.
case_of() {
  EXPECTED+=("$1 $2")
  lane "$MAIN" "$1"
  shift 2
  CASES+=("$@")
}

# check_cases <message>: one feed of every case, each compared with its expected row.
check_cases() {
  local shown line
  snapshot "$MAIN" "${CASES[@]}"
  refresh
  shown=$(block)
  for line in "${EXPECTED[@]}"; do
    assert_equals "${line#* }" "$(status "$shown" "${line%% *}")" "$1: ${line%% *}"
  done
  CASES=()
  EXPECTED=()
}

IDLE_DETAIL="no current-state source available"

test_the_groups() {
  new_fleet groups
  # A live captain hold comes first, with the mark only during a turn.
  case_of held-idle "needs_you $((CLOCK - HOLD_EPOCH)) -" "$(row held-idle "done" status-log ready)" "$(held held-idle)"
  turn "$MAIN" held-idle idle 60
  case_of held-busy "needs_you $((CLOCK - HOLD_EPOCH)) true" "$(row held-busy working pane 'harness busy (claude-hook)')" "$(held held-busy)"
  turn "$MAIN" held-busy busy 60
  case_of held-undated "needs_you - -" "$(row held-undated unknown none "$IDLE_DETAIL")" "$(held held-undated '.hold_set = "2026-07-20"')"
  case_of held-later "idle 60 -" "$(row held-later unknown none "$IDLE_DETAIL")" \
    "$(held held-later '.hold_bucket = "dated" | .hold_until = "2099-01-01"')"
  turn "$MAIN" held-later idle 60
  # In a turn.
  case_of run-pane "running 120 -" "$(row run-pane working pane 'harness busy (claude-hook)')"
  turn "$MAIN" run-pane busy 120
  case_of run-native "running - -" "$(row run-native working pane 'harness busy (herdr-native)')"
  case_of run-server "running - -" "$(row run-server working pane 'harness busy (t3code-native)' '.backend = "t3code"')"
  turn "$MAIN" run-server busy 30
  case_of run-launched "running 30 -" "$(row run-launched working pane 'harness busy (fm-spawn)')"
  turn "$MAIN" run-launched busy 30 fm-spawn
  case_of run-done "running 30 -" "$(row run-done "done" status-log 'all in' "$(said "done" 900)")"
  turn "$MAIN" run-done busy 30
  case_of run-gate "running 30 -" "$(row run-gate parked run-step 'gate: review')"
  turn "$MAIN" run-gate busy 30
  case_of run-slow "running 30 -" "$(row run-slow unknown none 'current-state read timed out after 10s')"
  turn "$MAIN" run-slow busy 30
  case_of run-parking "running 30 -" \
    "$(row run-parking paused review-park "parking on review: PR x; the agent's stop is not yet confirmed" "$(said "done" 300)")"
  turn "$MAIN" run-parking busy 30
  # Stuck.
  case_of stuck-blocked "stuck 300 -" "$(row stuck-blocked blocked status-log 'no key' "$(said blocked 300)")"
  turn "$MAIN" stuck-blocked idle 60
  case_of stuck-failed "stuck 300 -" "$(row stuck-failed failed status-log 'gave up' "$(said failed 300)")"
  case_of stuck-refused "stuck 300 -" "$(row stuck-refused blocked status-log 'head not pushed' "$(said "done" 300)")"
  case_of stuck-earlier "stuck - -" "$(row stuck-earlier blocked status-log 'no key' "$(said working 20)")"
  turn "$MAIN" stuck-earlier idle 60
  case_of stuck-run "stuck - -" "$(row stuck-run failed run-step 'test failed' "$(said working 20)")"
  turn "$MAIN" stuck-run idle 60
  # Waiting for something in the background or outside.
  case_of wait-asked "waiting 300 -" "$(row wait-asked parked status-log 'which shape' "$(said needs-decision 300)")"
  turn "$MAIN" wait-asked idle 60
  case_of wait-paused "waiting 300 -" "$(row wait-paused paused status-log 'a long job' "$(said paused 300)")"
  turn "$MAIN" wait-paused idle 60
  case_of wait-older "waiting 60 -" "$(row wait-older paused status-log 'a long job' "$(said resolved 20)")"
  turn "$MAIN" wait-older idle 60
  case_of wait-run "waiting 60 -" "$(row wait-run working run-step 'running: test' "$(said working 300)")"
  turn "$MAIN" wait-run idle 60
  case_of wait-review "waiting - -" \
    "$(row wait-review paused review-park 'parked on review: PR x; agent stopped, relaunches on review activity' "$(said "done" 300)")"
  turn "$MAIN" wait-review busy 60
  # Finished, not collected yet.
  case_of done-idle "finished 300 -" "$(row done-idle "done" status-log 'all in' "$(said "done" 300)")"
  turn "$MAIN" done-idle idle 60
  case_of done-answered "finished - -" "$(row done-answered "done" status-log 'all in' "$(said resolved 20)")"
  turn "$MAIN" done-answered idle 60
  case_of done-closed "finished 300 -" \
    "$(row done-closed "done" status-log 'all in · worker endpoint closed: backend target gone: x' "$(said "done" 300)")"
  turn "$MAIN" done-closed busy 60
  case_of done-silent "finished 300 -" \
    "$(row done-silent "done" status-log 'all in · worker endpoint x not answering (tmux endpoint state: unreadable)' "$(said "done" 300)")"
  turn "$MAIN" done-silent busy 60
  # Stopped with nothing declared.
  case_of idle-plain "idle 60 -" "$(row idle-plain unknown none "$IDLE_DETAIL")"
  turn "$MAIN" idle-plain idle 60
  case_of idle-working "idle 60 -" "$(row idle-working working status-log 'step 2' "$(said working 300)")"
  turn "$MAIN" idle-working idle 60
  case_of idle-cancelled "idle 60 -" "$(row idle-cancelled unknown run-step 'run cancelled: no verdict')"
  turn "$MAIN" idle-cancelled idle 60
  check_cases "each task is in its group, counted from its own time"
  pass "every group of the table: a live hold first, then a turn, stuck, waiting, finished and idle, each with its time"
}

# What says nothing certain is unknown, never idle or running.
test_what_is_not_known_is_unknown() {
  new_fleet unknown
  case_of run-no-record "unknown - -" "$(row run-no-record working run-step 'running: test')"
  case_of run-gone "unknown - -" "$(row run-gone working run-step 'running: test' '.endpoint.exists = false')"
  turn "$MAIN" run-gone idle 60
  case_of run-unsure "unknown - -" "$(row run-unsure unknown run-step 'run ordering unverified; run ids: a, b')"
  turn "$MAIN" run-unsure idle 60
  case_of idle-no-endpoint "unknown - -" "$(row idle-no-endpoint unknown none "$IDLE_DETAIL" '.endpoint.exists = false')"
  turn "$MAIN" idle-no-endpoint idle 60
  case_of idle-unread-endpoint "unknown - -" "$(row idle-unread-endpoint unknown none "$IDLE_DETAIL" '.endpoint.exists = null')"
  turn "$MAIN" idle-unread-endpoint idle 60
  case_of busy-no-endpoint "unknown - -" "$(row busy-no-endpoint unknown none "$IDLE_DETAIL" '.endpoint.exists = false')"
  turn "$MAIN" busy-no-endpoint busy 60
  case_of busy-gone "unknown - -" "$(row busy-gone unknown none 'backend target gone: x (agent gone, pane shell remains)')"
  turn "$MAIN" busy-gone busy 60
  case_of idle-gone "unknown - -" "$(row idle-gone unknown none 'backend target gone: x (agent gone, pane shell remains)')"
  turn "$MAIN" idle-gone idle 60
  case_of busy-silent "unknown - -" "$(row busy-silent unknown none 'backend unreachable (tmux endpoint state: unreadable)')"
  turn "$MAIN" busy-silent busy 60
  case_of busy-torn-down "unknown - -" "$(row busy-torn-down unknown none 'worktree gone (torn down?)')"
  turn "$MAIN" busy-torn-down busy 60
  case_of launch-prompt "unknown - -" "$(row launch-prompt unknown pane 'harness state unavailable (unknown launch-prompt)')"
  "$ROOT/bin/fm-busy-event.sh" arm "$MAIN/state" launch-prompt > /dev/null
  case_of idle-slow "unknown - -" "$(row idle-slow unknown none 'current-state read timed out after 10s')"
  turn "$MAIN" idle-slow idle 60
  # Records the busy contract does not trust.
  case_of missing "unknown - -" "$(row missing unknown none "$IDLE_DETAIL")"
  case_of malformed "unknown - -" "$(row malformed unknown none "$IDLE_DETAIL")"
  turn "$MAIN" malformed idle 60
  printf 'v1 state=idle\n' > "$MAIN/state/malformed.busy-state"
  case_of malformed-busy "unknown - -" "$(row malformed-busy unknown none "$IDLE_DETAIL")"
  turn "$MAIN" malformed-busy busy 60
  printf 'state=busy\n' >> "$MAIN/state/malformed-busy.busy-state"
  case_of other-gen "unknown - -" "$(row other-gen unknown none "$IDLE_DETAIL")"
  turn "$MAIN" other-gen idle 60
  printf 'g1.2.3\n' > "$MAIN/state/other-gen.busy-gen"
  case_of other-gen-busy "unknown - -" "$(row other-gen-busy unknown none "$IDLE_DETAIL")"
  turn "$MAIN" other-gen-busy busy 60
  printf 'g1.2.3\n' > "$MAIN/state/other-gen-busy.busy-gen"
  case_of no-gen "unknown - -" "$(row no-gen unknown none "$IDLE_DETAIL")"
  turn "$MAIN" no-gen idle 60
  rm "$MAIN/state/no-gen.busy-gen"
  case_of says-unknown "unknown - -" "$(row says-unknown unknown none "$IDLE_DETAIL")"
  turn "$MAIN" says-unknown unknown 60
  case_of other-harness "unknown - -" "$(row other-harness unknown none "$IDLE_DETAIL" '.harness = "gemini"')"
  turn "$MAIN" other-harness idle 60
  case_of other-harness-busy "unknown - -" "$(row other-harness-busy unknown none "$IDLE_DETAIL" '.harness = "gemini"')"
  turn "$MAIN" other-harness-busy busy 60
  case_of server-backed "unknown - -" "$(row server-backed unknown none "$IDLE_DETAIL" '.backend = "t3code"')"
  turn "$MAIN" server-backed idle 60
  check_cases "nothing certain is unknown"
  pass "a missing, malformed, stale-generation or untrusted record, a gone or silent agent and a slow read are unknown, never idle or running"
}

test_the_mark_goes_when_the_turn_ends() {
  new_fleet mark
  lane "$MAIN" job
  refresh
  snapshot "$MAIN" "$(row job working pane 'harness busy (claude-hook)')" "$(held job)"
  turn "$MAIN" job busy 60
  assert_equals 'needs_you true' "$(status "$(block)" job | awk '{ print $1, $3 }')" "a held task in a turn is still the captain's, marked"
  snapshot "$MAIN" "$(row job "done" status-log ready "$(said "done" 5)")" "$(held job)"
  turn "$MAIN" job idle 0
  assert_equals 'needs_you -' "$(status "$(block)" job | awk '{ print $1, $3 }')" "the mark goes with the turn"
  snapshot "$MAIN" "$(row job "done" status-log ready "$(said "done" 5)")"
  assert_equals 'finished 5 -' "$(status "$(block)" job)" "with the hold answered the task is finished"
  pass "a held task in a turn keeps its group and loses the mark when the turn ends"
}

# The time is the record's own change time, read between two reads of the
# record. A stat stand-in writes the next event as the time is read, which is
# what a turn ending at that moment does.
test_a_record_that_changes_while_it_is_read_has_no_time() {
  local shims="$TMP_ROOT/shims" gen shown
  new_fleet race
  lane "$MAIN" job
  refresh
  snapshot "$MAIN" "$(row job unknown none "$IDLE_DETAIL")"
  gen=$("$ROOT/bin/fm-busy-event.sh" arm "$MAIN/state" job)
  mkdir -p "$shims"
  cat > "$shims/stat" <<SH
#!/usr/bin/env bash
case "\$*" in
  *job.busy-state) PATH="$PATH" "$ROOT/bin/fm-busy-event.sh" apply "$MAIN/state" job idle --gen "$gen" --source claude-hook --event stop ;;
esac
PATH="$PATH" exec stat "\$@"
SH
  chmod +x "$shims/stat"
  shown=$(PATH="$shims:$PATH" block)
  assert_equals 'idle - -' "$(status "$shown" job)" \
    "a record that changed between the two reads shows the newer state without a time"
  assert_equals "idle $((CLOCK - $(stat -c '%Y' "$MAIN/state/job.busy-state"))) -" "$(status "$(block)" job)" "the next read has the time"
  at "$MAIN/state/job.busy-state" -3600
  assert_equals 'idle - -' "$(status "$(block)" job)" "a time ahead of the clock is no time"
  pass "a record that changes while it is read, or is dated ahead, shows its status without a time"
}

# far_lanes <id>...: the remote's own capacity reading, on the machine FARBOX-M.
far_lanes() {
  mkdir -p "$FAR/tb-on"
  jq -cn --arg id "$FAR_ID" --argjson cap "$(capacity FARBOX-M "$FAR_ID" "$@")" '{schema: "fm-fleet-capacity.v1", generated_epoch: 0, elapsed_s: 1,
    routes: [{route: $id, via: null, source: "local", status: "ok", reason: null, capacity: $cap,
      nested: {status: "none", reason: null}, phones: {status: "absent", devices: []},
      claims: {status: "ok", reason: null, items: []}}]}' > "$FAR/tb-on/fm-fleet-capacity.sh"
}

# capacity <machine> <home> <id>...: a capacity document of a home with those lanes.
capacity() {
  local machine=$1 home=$2
  shift 2
  jq -cn --arg m "$machine" --arg h "$home" --argjson now "$(date +%s)" '{schema: "fm-lane-capacity.v1",
    generated_epoch: $now, home: $h, machine: $m, threads: 8, lanes: {count: ($ARGS.positional | length), ids: $ARGS.positional},
    pressure: {level: "ok", load1: 1, avail_gb: 8, total_gb: 16, disks: []}}' --args "$@"
}

# names_no_home <block>: true when no key and no string of the block names a home.
names_no_home() {
  jq -e --arg main "$MAIN" --arg sm "$SM" --arg far "$FAR" --arg far_id "$FAR_ID" '
    ([.. | objects | keys[]] | any(. == "home" or . == "homes" or . == "agent") | not)
    and ([.. | strings] | all(. as $s | (["main", "sm1", $far_id] | index([$s]) | not)
      and ($s | contains($main) or contains($sm) or contains($far) | not)))' <<< "$1" > /dev/null
}

test_one_name_in_several_homes() {
  local shown home
  new_fleet names
  printf 'studio host=studio home=/srv/fm-home root=/srv/fm\n' > "$MAIN/config/fleet-capacity-routes"
  mkdir -p "$TB_SSH_HOSTS/studio/home"
  # The board-only route's home is called main too: its work must not take this main home's status.
  capacity STUDIO-M main same > "$TB_SSH_HOSTS/studio/capacity.json"
  lane "$MAIN" same build
  lane "$SM" same docs
  far_lanes same
  # The remote reaches another home of its own, whose lane has the same name again.
  jq -c --argjson cap "$(capacity NESTED-M "$FAR_ID" same)" '.routes += [.routes[0] + {route: "deeper", source: "registered", capacity: $cap}]' \
    "$FAR/tb-on/fm-fleet-capacity.sh" > "$FAR/tb-on/next"
  mv "$FAR/tb-on/next" "$FAR/tb-on/fm-fleet-capacity.sh"
  refresh
  snapshot "$FAR" "$(row same "done" status-log ok "$(said "done" 300)")"
  snapshot "$SM" "$(row same blocked status-log 'no key' "$(said blocked 200)")"
  snapshot "$MAIN" "$(row same working pane 'harness busy (claude-hook)')"
  for home in sm1 "$FAR_ID"; do feed "$home" > /dev/null || fail "feed $home failed"; done
  shown=$(block)
  assert_equals 'same build running;same docs stuck;' "$(work "$shown" | awk '{ printf "%s %s %s;", $1, $2, $3 }')" \
    "two homes on one machine: each row has its own home's topic and status"
  assert_equals 'finished 300 -' "$(work "$shown" FARBOX-M | cut -d' ' -f3-)" "the remote's row has the remote's status"
  assert_equals 'same - unknown - -' "$(work "$shown" STUDIO-M)" "a board-only route has no task state, whatever its home is called"
  assert_equals 'same - unknown - -' "$(work "$shown" NESTED-M)" "a route read through another machine has no task state"
  names_no_home "$shown" || fail "the block must name no home: $shown"
  # Neither the ssh hosts nor the remote answers from here on.
  rm "$FAR/tb-on/fm-fleet-capacity.sh"
  TB_SSH_HOSTS="$TMP_ROOT/no-hosts" refresh
  shown=$(block)
  assert_equals unreachable "$(jq -r '.machines[] | select(.id == "FARBOX-M") | .state' <<< "$shown")" "the remote's machine is out of reach now"
  assert_equals 'finished 300 -' "$(work "$shown" FARBOX-M | cut -d' ' -f3-)" "the kept reading of a machine still joins its home's status"
  names_no_home "$shown" || fail "a kept reading must name no home: $shown"
  pass "one task name in several homes keeps each home's own status and topic, and the block names no home (AT3.5)"
}

test_an_older_home() {
  local shown
  new_fleet older
  far_lanes in-turn stopped blocked asked
  refresh
  touch "$FAR/old"
  turn "$FAR" stopped idle 60
  snapshot "$FAR" "$(row in-turn working pane 'harness busy (claude-hook)')" "$(row stopped unknown none "$IDLE_DETAIL")" \
    "$(row blocked blocked status-log 'no key' "$(said blocked 200)")" "$(row asked "done" status-log ok)" "$(held asked)"
  feed "$FAR_ID" > /dev/null || fail "feed $FAR_ID failed"
  shown=$(block)
  assert_equals "in-turn running -;stopped unknown -;blocked stuck -;asked needs_you $((CLOCK - HOLD_EPOCH));" \
    "$(work "$shown" FARBOX-M | awk '{ printf "%s %s %s;", $1, $3, $4 }')" \
    "a home without the new fields shows what its report still says, without the times it lacks"
  pass "a home on an older version shows its work without the new times, and as unknown where they decide"
}

test_a_code_root_without_the_busy_library() {
  local root="$TMP_ROOT/nolib" name
  new_fleet nolib
  mkdir -p "$root/myshape"
  cp -R "$FAKE/bin" "$root/bin"
  ln -s "$ROOT/myshape/dist" "$root/myshape/dist"
  cp "$FAKE/tb-fake.env" "$root/tb-fake.env"
  for name in tb-host-home tb-ssh-path; do cp -R "$FAKE/$name" "$root/$name"; done
  rm "$root/bin/fm-busy-lib.sh"
  lane "$MAIN" job
  lane "$MAIN" other
  refresh
  turn "$MAIN" job idle 60
  snapshot "$MAIN" "$(row job unknown none "$IDLE_DETAIL")" "$(row other "done" status-log ok "$(said "done" 300)")"
  assert_equals 'unknown - -' "$(status "$(block "$root")" job)" "without the library no turn is known"
  assert_equals 'finished 300 -' "$(status "$(block "$root")" other)" "what needs no turn is still shown"
  pass "a Firstmate without fm-busy-lib.sh still reports; only the turns are missing"
}

test_an_old_report_is_unknown() {
  local file saved
  new_fleet old
  lane "$SM" job
  refresh
  snapshot "$SM" "$(row job blocked status-log 'no key' "$(said blocked 200)")"
  feed sm1 > /dev/null || fail "feed sm1 failed"
  file="$MAIN/state/fm-board/agents/sm1.json"
  saved=$(cat "$file")
  assert_equals 'stuck 200 -' "$(status "$(block)" job)" "a report just read counts"
  jq -c '.report_epoch -= 150' <<< "$saved" > "$file"
  assert_equals 'stuck 200 -' "$(status "$(block)" job)" "a report within three minutes counts"
  jq -c '.report_epoch -= 190' <<< "$saved" > "$file"
  assert_equals 'unknown - -' "$(status "$(block)" job)" "a report older than three minutes says nothing about now"
  jq -c '.report_epoch += 3600' <<< "$saved" > "$file"
  assert_equals 'unknown - -' "$(status "$(block)" job)" "a report dated well ahead says nothing either"
  printf 'not json\n' > "$file"
  assert_equals 'unknown - -' "$(status "$(block)" job)" "a report that cannot be read says nothing"
  rm "$file"
  assert_equals 'unknown - -' "$(status "$(block)" job)" "a home never read says nothing"
  pass "a saved report older than the board's three minutes, unreadable or missing is unknown"
}

test_work_that_comes_and_goes() {
  new_fleet moves
  lane "$MAIN" leaving
  refresh
  snapshot "$MAIN" "$(row coming working pane 'harness busy (claude-hook)')"
  assert_equals 'leaving - unknown - -' "$(work "$(block)")" \
    "work the report no longer has is unknown, and new work waits for the next reading of the machine"
  lane "$MAIN" coming
  rm "$MAIN/state/leaving.meta"
  refresh
  assert_equals 'coming - running - -' "$(work "$(block)")" "the next reading has the new work and not the old"
  pass "a task just started or just cleaned up is never given another status than its own"
}

test_the_reports_are_kept_private() {
  local dir out
  new_fleet private
  lane "$MAIN" job
  refresh
  snapshot "$MAIN" "$(row job blocked status-log 'a private reason' "$(said blocked 200)")"
  dir="$MAIN/state/fm-board/agents"
  out=$(feed main) || fail "feed main failed"
  assert_equals 'null' "$(jq -c '.tasks[0].agent' <<< "$out")" "the board is not handed the agent fields of a task"
  assert_equals '700 600 ' "$(stat -c '%a' "$dir" "$dir/main.json" | tr '\n' ' ')" "the kept report must be 0600 in a 0700 directory"
  assert_equals 'main.json' "$(ls -A "$dir")" "no temporary file may stay behind"
  assert_equals '["home","report_epoch","schema","tasks"]|["since","status"]' \
    "$(jq -r '"\(keys | tojson)|\(.tasks.job | keys | tojson)"' "$dir/main.json")" "only what the join needs is kept"
  assert_not_contains "$(cat "$dir/main.json")" 'private reason' "no detail text is kept"
  # A kept report with more in it, as another version might write one.
  out=$(jq -c '.home = "sm1" | .tasks.job += {title: "a private title"}' "$dir/main.json")
  lane "$SM" job
  refresh
  printf '%s\n' "$out" > "$dir/sm1.json"
  assert_equals '["name","since","status"]' "$(block | jq -c '[.machines[].resources.work.items[] | keys[]] | unique')" \
    "only a status, its time and the mark are taken from a kept report"
  # A home where the kept reports cannot go: a file is in their directory's place.
  new_fleet inway
  mkdir -p "$MAIN/state/fm-board"
  printf 'in the way\n' > "$MAIN/state/fm-board/agents"
  lane "$MAIN" job
  refresh
  snapshot "$MAIN" "$(row job blocked status-log 'no key' "$(said blocked 200)")"
  assert_equals 'blocked' "$(feed main 2> /dev/null | jq -r '.tasks[0].state')" "a report that cannot be kept is still handed over"
  pass "each home's kept report holds ids, statuses and times only, private, and never costs the board its report"
}

# The rest runs the real snapshot and crew state against a fake tmux: the
# windows of $TB_PANES, one "<window> <foreground command>" a line.
REAL="$TMP_ROOT/real-root"
tb_make_fake_root "$REAL"
PANES="$TMP_ROOT/pane-path"
mkdir -p "$PANES"
cat > "$PANES/tmux" <<'SH'
#!/usr/bin/env bash
case "${1:-}" in
  list-windows) cut -d' ' -f1 "$TB_PANES" ;;
  display-message)
    case "$*" in *'#{pane_current_command}'*) ;; *) exit 0 ;; esac
    for word in "$@"; do case "$word" in *:*) target=${word##*:}; break ;; esac; done
    awk -v window="${target#=}" '$1 == window { print $2 }' "$TB_PANES"
    ;;
  capture-pane) printf 'all quiet\n> \n' ;;
esac
SH
cat > "$PANES/no-mistakes" <<'SH'
#!/usr/bin/env bash
exit 1
SH
chmod +x "$PANES/tmux" "$PANES/no-mistakes"
export TB_PANES="$TMP_ROOT/panes"

# real_task <id> <turn> <foreground command, "" for no window> [<status line>]
real_task() {
  lane "$MAIN" "$1"
  [ "$2" = none ] || turn "$MAIN" "$1" "$2" 60
  [ -z "$3" ] || printf 'fm-%s %s\n' "$1" "$3" >> "$TB_PANES"
  [ -z "${4:-}" ] || printf '%s\n' "$4" > "$MAIN/state/$1.status"
}

test_the_real_scripts_words() {
  local shown line ago
  new_fleet real
  : > "$TB_PANES"
  ago=$((CLOCK - 300))
  printf '## In flight\n- [ ] asks - Asks (repo: sample) (kind: ship) (since 2026-07-07) (hold: 要合併嗎？) (hold-kind: captain)\n  Captain hold set: %s\n\n## Queued\n\n## Done\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$MAIN/data/backlog.md"
  real_task asks busy claude
  real_task turning busy claude "blocked [at=$ago]: no key"
  real_task blocked idle claude "blocked [at=$ago]: no key"
  real_task paused idle claude "paused [at=$ago]: a long job"
  real_task questions idle claude "needs-decision [at=$ago]: which shape"
  real_task gave-up idle claude "failed [at=$ago]: no way"
  real_task quiet idle claude
  real_task working idle claude "working [at=$ago]: step 2"
  real_task shell-left busy bash
  real_task no-window busy ""
  real_task no-record none claude "working [at=$ago]: step 2"
  PATH="$PANES:$PATH" refresh "$REAL"
  shown=$(PATH="$PANES:$PATH" block "$REAL")
  while IFS= read -r line; do
    near "${line#* }" "$(status "$shown" "${line%% *}")" "the real scripts' reading of ${line%% *}"
  done <<'ROWS'
turning running 60 -
blocked stuck 300 -
paused waiting 300 -
questions waiting 300 -
gave-up stuck 300 -
quiet idle 60 -
working idle 60 -
shell-left unknown - -
no-window unknown - -
no-record unknown - -
ROWS
  assert_equals 'needs_you true' "$(status "$shown" asks | awk '{ print $1, $3 }')" "the real scripts' reading of a held task in a turn"
  pass "the real snapshot, crew state and busy record give each task its group"
}

fm_test_run test_the_groups test_what_is_not_known_is_unknown test_the_mark_goes_when_the_turn_ends \
  test_a_record_that_changes_while_it_is_read_has_no_time test_one_name_in_several_homes test_an_older_home \
  test_a_code_root_without_the_busy_library test_an_old_report_is_unknown test_work_that_comes_and_goes \
  test_the_reports_are_kept_private test_the_real_scripts_words
