#!/usr/bin/env bash
# AT4.1: fm-board.sh feed, the board's feed contract on Firstmate's side. It
# prints one home's report with the aggregator's additions, reads a local
# secondmate with --in-home and a remote one through fm-on.sh, and turns a
# remote checkout that has no reader, and a Firstmate that lacks a capability
# the report needs, into exit 4 with one line. Any other failed remote read
# keeps its exit code and says one fixed sentence, never the raw text of ssh.
# fm-board.sh topics prints some
# tasks' tags of the main home or a local secondmate, and the reader asks the
# snapshot for --board-input when it offers it. The main report carries the
# machines block from a background refresh that runs the real
# fm-fleet-capacity.sh against fakes only.
set -u

# shellcheck source=tests/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tests/lib.sh"
# shellcheck source=fm-board/test/helpers.sh
. "$ROOT/fm-board/test/helpers.sh"

command -v jq >/dev/null 2>&1 || { echo "skip: jq not found"; exit 0; }
TMP_ROOT=$(fm_test_tmproot fm-board-stage-1-feed)
tb_contain_fleet_reads "$TMP_ROOT/fleet-reads"
CONTRACT="$ROOT/myshape/test/contract"

# Only scratch homes are read: drop anything that points a run at another home.
unset FM_DATA_OVERRIDE FM_STATE_OVERRIDE FM_CONFIG_OVERRIDE FM_PROJECTS_OVERRIDE FM_TASK_ID FM_TASK_INBOX TASKS_AXI_BACKEND
export FM_SNAPSHOT_NOW=2026-07-25T00:00:00Z
export TB_LOG="$TMP_ROOT/calls.log" TB_PLAY="$TMP_ROOT/play" TB_REMOTES="$TMP_ROOT/remotes"
export FEED_ON_LOG="$TMP_ROOT/fm-on.log" FEED_ON_FAIL="$TMP_ROOT/fm-on-fail"
# The stand-in quota-axi (helpers.sh) logs every call here.
export TB_QUOTA_LOG="$TMP_ROOT/quota.log"
QUOTA="$ROOT/fm-board/test/quota-axi"
# The fleet-capacity wrapper (helpers.sh) logs every call here; its fake ssh
# answers the hosts under $TB_SSH_HOSTS and logs every call to $TB_SSH_LOG.
export TB_FLEET_LOG="$TMP_ROOT/fleet.log" TB_SSH_HOSTS="$TMP_ROOT/hosts" TB_SSH_LOG="$TMP_ROOT/ssh.log"
mkdir -p "$TB_PLAY" "$TB_REMOTES" "$FEED_ON_FAIL"
: > "$TB_LOG"

# FM_HOME is a decoy home: feed must read MYSHAPE_HOME instead.
DECOY=$(tb_make_home decoy)
export FM_HOME="$DECOY"
MAIN=$(tb_make_home main)
SM=$(tb_make_secondmate_home sm sm1)
FAR=$(tb_make_secondmate_home remotes/far1 far1)
tb_write_registry "$MAIN" "$SM"

# The code root every feed runs from: this checkout's scripts, except that
# fm-on.sh logs its argv and, when $FEED_ON_FAIL/<id> exists, fails with that
# file's first line as exit code and the rest as stderr; otherwise it hands over
# to the helpers' stand-in, which reads $TB_REMOTES/<id> and reaches no host.
# A fleet read (the machines block's background refresh) goes straight to the
# stand-in, so it neither shows in that log nor takes a failure meant for a feed.
FAKE="$TMP_ROOT/root"
tb_make_fake_root "$FAKE"
mv "$FAKE/bin/fm-on.sh" "$FAKE/bin/tb-fm-on.sh"
cat > "$FAKE/bin/fm-on.sh" <<'SH'
#!/usr/bin/env bash
set -u
case "$2" in
  fm-fleet-capacity.sh | fm-capacity.sh) exec "$(dirname "$0")/tb-fm-on.sh" "$@" ;;
esac
{ printf 'fm-on.sh'; printf ' %s' "$@"; printf '\n'; } >> "$FEED_ON_LOG"
id=$1
[ "$id" != --stdin ] || id=$2
if [ -f "$FEED_ON_FAIL/$id" ]; then
  IFS= read -r code < "$FEED_ON_FAIL/$id"
  tail -n +2 "$FEED_ON_FAIL/$id" >&2
  exit "$code"
fi
exec "$(dirname "$0")/tb-fm-on.sh" "$@"
SH
chmod +x "$FAKE/bin/fm-on.sh"

NOT_ON_FORK="還沒換到 fork：在那台的 code root 加上 fork remote、寫 config/self-update-source 為「fork carry」，再回主 home 跑 /updatefirstmate。它的 agent 不會顯示。"

write_main_fleet() {
  local home=$1
  cat > "$home/data/backlog.md" <<'EOF'
## In flight
- [ ] run-a - Running A (repo: sample) (kind: ship) (since 2026-07-07)

## Queued
- [ ] call-close - Merge it? (repo: sample) (kind: captain) (hold: 要合併嗎？) (hold-kind: captain)
  Captain hold set: 2026-07-20T00:00:00Z
  Captain hold origin: run-a
  Captain hold on answer: close
  Captain hold option results: [{"option":"A","result":"close"},{"option":"B","result":"later:14d"}]
- [ ] call-later - Later call (repo: sample) (kind: captain) (hold: 之後再看) (hold-kind: captain) (hold-until: 2026-12-01)
  Captain hold set: 2026-07-20T00:00:00Z
- [ ] q-parked - Parked (repo: sample) (kind: ship) (hold: 等 CI 修好)
- [ ] q-ready - Ready item (repo: sample) (kind: ship)
  topic: billing
- [ ] q-after - After run-a (repo: sample) (kind: ship) (blocked-by: run-a)
- [ ] q-load - Waits for a place (repo: sample) (kind: ship) (hold: 等空位) (hold-kind: load)
- [ ] q-dated - Waits for a vendor (repo: sample) (kind: ship) (hold: 等廠商回覆) (hold-kind: external) (hold-until: 2026-12-05)

## Done
- [x] call-done - Ship it? (repo: sample) (kind: captain) (done 2026-07-21) (hold: 要出貨嗎？) (hold-kind: captain)
  Resolution recorded by fm-captain-hold.
  Decision digest: d-call-done
  Resolution mode: answered

  Captain decision:
  要，今天出

  Captain hold origin: run-a
- [x] todo-done - Log in (repo: sample) (kind: captain) (done 2026-07-21) (hold: 動手：登入) (hold-kind: captain)
  Resolution recorded by fm-captain-hold.
  Decision digest: d-todo-done
  Resolution mode: answered

  Captain decision:
  Captain answered this call through myshape.
  Task: todo-done
  Answer: 做完了
EOF
  {
    printf '%s\n' '{"v":1,"ts":1795400000,"task":"call-done","occurrence":1,"event":"held"}'
    printf '%s\n' 'not json' '{"v":2,"ts":1,"task":"call-done","occurrence":1,"event":"resolved"}'
    printf '%s\n' '{"v":1,"ts":1795400600,"task":"call-done","occurrence":1,"event":"resolved"}'
    printf '%s\n' '{"v":1,"ts":1795409999,"task":"call-done","occurrence":1,"event":"resolved"}'
  } > "$home/state/captain-hold-events.jsonl"
  mkdir -p "$home/projects/w" "$home/data/run-a" "$home/data/gone-merged"
  fm_write_meta "$home/state/run-a.meta" "window=firstmate:fm-run-a" "worktree=$home/projects/w" \
    "project=sample" "harness=claude" "kind=ship" "mode=ship" "yolo=off"
  printf 'needs-decision: choose an API shape\n' > "$home/state/run-a.status"
  printf 'billing 2026-07-01T00:00:00Z\nt2 2026-07-02T00:00:00Z\n' > "$home/data/run-a/topic"
  printf 'solo 2026-07-03T00:00:00Z\n' > "$home/data/gone-merged/topic"
}

# write_one_task <home> <task>: a home whose only work is one in-flight task.
write_one_task() {
  local home=$1 task=$2
  printf '## In flight\n- [ ] %s - Only here (repo: sample) (kind: ship) (since 2026-07-07)\n\n## Queued\n\n## Done\n' \
    "$task" > "$home/data/backlog.md"
  mkdir -p "$home/projects/w"
  fm_write_meta "$home/state/$task.meta" "window=firstmate:fm-$task" "worktree=$home/projects/w" \
    "project=sample" "harness=claude" "kind=ship" "mode=ship" "yolo=off"
}

write_main_fleet "$MAIN"
write_one_task "$SM" sm-only
write_one_task "$FAR" far-only
write_one_task "$DECOY" decoy-only

# feed <root> <args...>: run fm-board.sh feed from <root> for the main home.
feed() {
  local root=$1
  shift
  MYSHAPE_HOME="$MAIN" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-board.sh" feed "$@"
}

# feed_code <root> <args...>: run feed, discard output, print the exit code.
feed_code() {
  local rc=0
  feed "$@" >/dev/null 2>&1 || rc=$?
  printf '%s\n' "$rc"
}

# key_paths: every key path of the JSON on stdin that ends in an object key,
# with array indexes collapsed and the task ids under topics replaced.
key_paths() {
  jq -c '[paths | select(.[-1] | type == "string")
    | map(if type == "number" then 0 else . end)
    | if .[0] == "topics" and length == 2 then ["topics", "<task>"] else . end] | unique'
}

with_ledger_on() {
  : > "$1/config/fleet-ledger"
}

with_ledger_off() {
  rm -f "$1/config/fleet-ledger"
}

test_main_report_carries_the_backlog() {
  local out
  with_ledger_on "$MAIN"
  out=$(feed "$FAKE" main 0 -) || fail "feed main failed"
  assert_equals 'run-a|ship|unknown|false' \
    "$(jq -r '.tasks[] | "\(.id)|\(.kind)|\(.state)|\(.unstarted)"' <<< "$out")" \
    "tasks[] must carry the in-flight task with its kind and state word"
  assert_equals 'call-close|live|close|run-a|要合併嗎？|Merge it? call-later|dated|null||之後再看|Later call' \
    "$(jq -r '[.holds[] | "\(.id)|\(.hold_bucket)|\(.on_answer)|\(.origin)|\(.question)|\(.title)"] | join(" ")' <<< "$out")" \
    "holds[] must carry each captain hold with its bucket, answer outcome, origin, question and title"
  assert_equals '2026-12-01' "$(jq -r '.holds[] | select(.id == "call-later") | .hold_until' <<< "$out")" \
    "a dated hold must carry its date"
  assert_equals 'call-close|true|null call-later|true|null q-parked|false|null q-ready|false|billing q-after|false|null q-load|false|null q-dated|false|null' \
    "$(jq -r '[.queued[] | "\(.id)|\(.captain)|\(.topic_hint)"] | join(" ")' <<< "$out")" \
    "queued[] must list every queued item, whether the captain holds it, and its topic_hint"
  assert_equals '等 CI 修好' "$(jq -r '.queued[] | select(.id == "q-parked") | .hold' <<< "$out")" \
    "a parked item must carry its hold reason"
  assert_equals 'q-parked|null|false q-load|null|true q-dated|2026-12-05|false' \
    "$(jq -r '[.queued[] | select(.id | IN("q-parked", "q-load", "q-dated")) | "\(.id)|\(.hold_until)|\(.turn)"] | join(" ")' <<< "$out")" \
    "queued[] must carry a dated hold's date, and turn only for a hold of kind load, which first mate dispatches once a place frees"
  assert_equals '["run-a"]' "$(jq -c '.queued[] | select(.id == "q-after") | .blockers' <<< "$out")" \
    "an item blocked by an unfinished task must name it"
  assert_equals 'run-a|default|choose an API shape' \
    "$(jq -r '.status_decisions[] | "\(.id)|\(.key)|\(.summary)"' <<< "$out")" \
    "status_decisions[] must carry the worker's question"
  assert_equals "$(cat "$MAIN/data/run-a/topic")" "$(jq -r '.topics["run-a"]' <<< "$out")" \
    "topics must carry a tag file verbatim"
  assert_equals "$(cat "$MAIN/data/gone-merged/topic")" "$(jq -r '.topics["gone-merged"]' <<< "$out")" \
    "topics must carry the tag file of a task no longer in the backlog"
  assert_equals '' "$(jq -r '.tasks[] | select(.id == "decoy-only") | .id' <<< "$out")" \
    "feed must read MYSHAPE_HOME, not FM_HOME"
  assert_equals 'decoy-only' \
    "$(env -u MYSHAPE_HOME FM_ROOT_OVERRIDE="$FAKE" "$FAKE/bin/fm-board.sh" feed main 0 - | jq -r '.tasks[].id')" \
    "without MYSHAPE_HOME, feed must read FM_HOME"
  pass "feed main reports tasks, holds, queued items, worker questions and tags from MYSHAPE_HOME"
}

test_main_report_has_the_contract_keys() {
  local out expected actual
  with_ledger_on "$MAIN"
  the_usual_fleet
  refresh_machines
  out=$(feed "$FAKE" main 0 -) || fail "feed main failed"
  expected=$(key_paths < "$CONTRACT/report-main.json")
  actual=$(key_paths <<< "$out")
  assert_equals "$expected" "$actual" "feed main's key paths must equal contract/report-main.json's"
  with_ledger_on "$SM"
  assert_equals "$(jq -c '.tasks[0] | keys' "$CONTRACT/report-sm1.json")" \
    "$(feed "$FAKE" sm1 0 - | jq -c '.tasks[0] | keys')" "an sm1 task must have the keys of contract/report-sm1.json"
  assert_equals "$(jq -c 'keys' "$CONTRACT/report-sm1.json")" "$(feed "$FAKE" sm1 0 - | jq -c 'keys')" \
    "feed sm1's top-level keys must equal contract/report-sm1.json's"
  with_ledger_off "$FAR"
  assert_equals "$(jq -c '.tasks[0] | keys' "$CONTRACT/report-far1.json")" \
    "$(feed "$FAKE" far1 0 - | jq -c '.tasks[0] | keys')" "a far1 task must have the keys of contract/report-far1.json"
  assert_equals "$(jq -c 'keys' "$CONTRACT/report-far1.json")" "$(feed "$FAKE" far1 0 - | jq -c 'keys')" \
    "feed far1's top-level keys must equal contract/report-far1.json's"
  pass "feed's key paths equal the board's contract reports"
}

test_aggregator_block_and_read_hints() {
  local out
  with_ledger_on "$MAIN"
  out=$(feed "$FAKE" main 0 -) || fail "feed main failed"
  assert_equals '{"name":"firstmate","label":"first mate","update_hint":"請在主 home 跑 /updatefirstmate。"}' \
    "$(jq -c '.aggregator' <<< "$out")" "the main report must carry the aggregator block"
  assert_equals "sm1|false|$SM|null|null far1|true|/srv/fm-home|60|400" \
    "$(jq -r '[.secondmates[] | "\(.id)|\(.remote)|\(.home)|\(.read_every_s)|\(.read_timeout_s)"] | join(" ")' <<< "$out")" \
    "a remote secondmate must get read hints of 60 s and 400 s, a local one none, and both keep remote and home"
  assert_equals 'false false' \
    "$(feed "$FAKE" sm1 0 - | jq -r 'has("aggregator")') $(feed "$FAKE" far1 0 - | jq -r 'has("aggregator")')" \
    "only the main report carries the aggregator block"
  pass "the main report carries the aggregator block and read hints for remote secondmates"
}

test_ledger_hint_only_when_the_ledger_is_off() {
  local out
  with_ledger_on "$MAIN"
  with_ledger_on "$SM"
  with_ledger_on "$FAR"
  assert_equals 'true|false true|false true|false' \
    "$(feed "$FAKE" main 0 - | jq -r '"\(.ledger_enabled)|\(has("ledger_hint"))"') $(feed "$FAKE" sm1 0 - |
      jq -r '"\(.ledger_enabled)|\(has("ledger_hint"))"') $(feed "$FAKE" far1 0 - | jq -r '"\(.ledger_enabled)|\(has("ledger_hint"))"')" \
    "a home whose ledger is on must have no ledger_hint"
  with_ledger_off "$MAIN"
  with_ledger_off "$SM"
  with_ledger_off "$FAR"
  out=$(feed "$FAKE" main 0 -) || fail "feed main failed"
  assert_equals 'false|home main 的帳本未開，它的 task 不會有更新。在主 home 的終端機跑 bin/fm-board.sh setup' \
    "$(jq -r '"\(.ledger_enabled)|\(.ledger_hint)"' <<< "$out")" "the main home's hint must name setup"
  assert_equals 'false|home sm1 的帳本未開，它的 task 不會有更新。在主 home 的終端機跑 bin/fm-board.sh --in-home sm1 setup' \
    "$(feed "$FAKE" sm1 0 - | jq -r '"\(.ledger_enabled)|\(.ledger_hint)"')" \
    "a local secondmate's hint must name --in-home setup"
  assert_equals 'false|home far1 的帳本未開，它的 task 不會有更新。在主 home 的終端機跑 bin/fm-on.sh far1 fm-board.sh setup' \
    "$(feed "$FAKE" far1 0 - | jq -r '"\(.ledger_enabled)|\(.ledger_hint)"')" \
    "a remote secondmate's hint must name fm-on.sh setup"
  pass "ledger_hint appears exactly when a home's ledger is off, with the command for that home"
}

test_secondmates_are_read_in_their_own_homes() {
  local out
  out=$(feed "$FAKE" sm1 0 -) || fail "feed sm1 failed"
  assert_equals 'sm-only' "$(jq -r '[.tasks[].id] | join(" ")' <<< "$out")" "feed sm1 must read sm1's home"
  assert_equals false "$(jq -r 'has("secondmates")' <<< "$out")" "a secondmate's report lists no secondmates"
  : > "$FEED_ON_LOG"
  out=$(feed "$FAKE" far1 0 -) || fail "feed far1 failed"
  assert_equals 'fm-on.sh far1 fm-topic-board-read.sh 0 -' "$(cat "$FEED_ON_LOG")" \
    "feed far1 must run the reader through fm-on.sh"
  assert_equals 'far-only' "$(jq -r '[.tasks[].id] | join(" ")' <<< "$out")" "feed far1 must report far1's home"
  : > "$FEED_ON_LOG"
  feed "$FAKE" sm1 0 - >/dev/null || fail "feed sm1 from the fake root failed"
  feed "$FAKE" main 0 - >/dev/null || fail "feed main from the fake root failed"
  assert_equals '' "$(grep -F fm-topic-board-read.sh "$FEED_ON_LOG")" "a local home's reader must run without fm-on.sh"
  pass "feed reads a local secondmate with --in-home and a remote one through fm-on.sh"
}

test_a_remote_checkout_without_the_reader() {
  local out err rc text
  for text in "command is not tracked by the configured remote root" \
    "command is not a genuine executable in the configured remote root"; do
    printf '1\nfm-on.sh: fm-topic-board-read.sh: %s\nsecond line\n' "$text" > "$FEED_ON_FAIL/far1"
    rc=0
    out=$(feed "$FAKE" far1 0 - 2>"$TMP_ROOT/err") || rc=$?
    err=$(cat "$TMP_ROOT/err")
    expect_code 4 "$rc" "feed far1 when fm-on.sh says: $text"
    assert_equals "$NOT_ON_FORK" "$err" "the refusal must become exactly the one not-on-fork line"
    assert_equals '' "$out" "a refused read must print no report"
  done
  rm -f "$FEED_ON_FAIL/far1"
  pass "a remote checkout without the reader is exit 4 with one line"
}

# read_failed_line <code>: the fixed sentence for a failed remote read.
read_failed_line() {
  printf '%s' "讀取這個遠端的 home 失敗（exit $1）；通常下一次會恢復，一直這樣請告訴 firstmate。"
}

# assert_remote_failure <what> <code> <text> <line> [<feed-arg>...]: when
# fm-on.sh writes exactly <text> to stderr and exits <code>, feed far1 exits
# <code> too, prints no report, its whole stderr is <line> and a newline, and
# no temporary file with the raw text stays behind.
assert_remote_failure() {
  local what=$1 code=$2 text=$3 line=$4 rc=0 tmp
  shift 4
  tmp=$(mktemp -d "$TMP_ROOT/feed-tmp.XXXXXX")
  [ "$#" -gt 0 ] || set -- 0 -
  printf '%s\n%s' "$code" "$text" > "$FEED_ON_FAIL/far1"
  TMPDIR=$tmp feed "$FAKE" far1 "$@" > "$TMP_ROOT/out" 2> "$TMP_ROOT/err" || rc=$?
  rm -f "$FEED_ON_FAIL/far1"
  expect_code "$code" "$rc" "$what"
  assert_equals '' "$(cat "$TMP_ROOT/out")" "$what: a failed read must print no report"
  printf '%s\n' "$line" > "$TMP_ROOT/want"
  cmp -s "$TMP_ROOT/want" "$TMP_ROOT/err" ||
    fail "$what: stderr must be exactly: $line"$'\n'"got: $(cat "$TMP_ROOT/err")"
  assert_equals '' "$(ls -A "$tmp")" "$what: no temporary file may stay behind"
}

test_a_failed_remote_read_says_a_fixed_sentence() {
  assert_remote_failure "ssh refused, naming a login and a host" 255 \
    $'user@host: Permission denied (publickey).\n' "$(read_failed_line 255)"
  assert_remote_failure "another failure with several lines" 7 \
    $'first line\nuser@host: second line\nthird line\n' "$(read_failed_line 7)"
  assert_remote_failure "a failure that says nothing" 7 '' "$(read_failed_line 7)"
  assert_remote_failure "exit 2 with a closed decisions' cursor" 2 \
    $'user@host: bad cursor\n' "$(read_failed_line 2)" 0 - 0 -
  pass "a failed remote read keeps its exit code and says one fixed sentence, none of the raw text"
}

test_a_remote_reader_that_cannot_report_keeps_its_line() {
  local line="這個 home 的 first mate 缺少一個修正：先不回報。"
  local warning="Warning: Permanently added 'host' (ED25519) to the list of known hosts."
  assert_remote_failure "the reader's exit 4" 4 "$line"$'\n' "$line"
  assert_remote_failure "the reader's exit 4 after an ssh warning" 4 "$warning"$'\r\n'"$line"$'\n' "$line"
  assert_remote_failure "the reader's exit 4 before blank lines" 4 \
    "$warning"$'\n'"$line"$'\n\n \t\n\r\n' "$line"
  assert_remote_failure "exit 4 with empty stderr" 4 '' "$(read_failed_line 4)"
  assert_remote_failure "exit 4 with only blank lines" 4 $'\n \t\n\r\n' "$(read_failed_line 4)"
  pass "a remote reader's exit 4 passes on its own line only, and the fixed sentence when there is none"
}

# A code root whose fm-fleet-snapshot.sh lacks the fork's archived-blocker fix:
# feed of every kind of home is exit 4 with the reader's one line, the board's
# "this home cannot report" (C11). The stand-in passes the real snapshot
# through but lacks the fix's marker, which is all the check reads. A remote
# home is read by its own checkout's reader; here, as everywhere in this
# suite, that is the same code root.
test_a_missing_capability_is_exit_4() {
  local gap="$TMP_ROOT/gap-root" home out rc line
  tb_make_fake_root "$gap"
  rm "$gap/bin/fm-fleet-snapshot.sh"
  printf '#!/usr/bin/env bash\nexec %q "$@"\n' "$ROOT/bin/fm-fleet-snapshot.sh" > "$gap/bin/fm-fleet-snapshot.sh"
  chmod +x "$gap/bin/fm-fleet-snapshot.sh"
  line="這個 home 的 first mate 缺少封存 blocker 的修正：$(cd "$gap/bin" && pwd)/fm-fleet-snapshot.sh 會把已搬進 Done 封存的 blocker 當成沒完成，項目會看起來卡住，所以先不回報。把 fork 的這個修正（bin/fm-fleet-snapshot.sh 呼叫 bin/fm-backlog-archive-lib.sh 的 fm_backlog_archived_done_ids）移植到那個 code root，再更新。"
  : > "$TB_QUOTA_LOG"
  for home in main sm1 far1; do
    rc=0
    out=$(feed "$gap" "$home" 0 - 2>"$TMP_ROOT/err") || rc=$?
    expect_code 4 "$rc" "feed $home on a Firstmate without the archived-blocker fix"
    assert_equals "$line" "$(cat "$TMP_ROOT/err")" "feed $home: stderr must be exactly the one line naming the gap"
    assert_equals '' "$out" "feed $home: a home that cannot report must print no report"
  done
  assert_equals '' "$(cat "$TB_QUOTA_LOG")" "a home that cannot report must not run quota-axi"
  rc=0
  feed "$gap" main 0 - 0 - >/dev/null 2>&1 || rc=$?
  expect_code 4 "$rc" "feed main with a closed decisions' cursor on a Firstmate without the fix"
  rm "$gap/bin/fm-fleet-snapshot.sh"
  ln -s "$ROOT/bin/fm-fleet-snapshot.sh" "$gap/bin/fm-fleet-snapshot.sh"
  for home in main sm1 far1; do
    expect_code 0 "$(feed_code "$gap" "$home" 0 -)" "feed $home once the real snapshot is back"
  done
  pass "a Firstmate without the archived-blocker fix cannot report: exit 4 with one line, for every home"
}

# usage_of <case-dir>: the metrics block of feed main with the stand-in quota-axi answering
# from <case-dir>; it fails the test when the feed itself fails.
usage_of() {
  local out
  out=$(TB_QUOTA_PLAY=$1 feed "$FAKE" main 0 -) || fail "feed main failed with quota-axi answering from $1"
  jq -c '.metrics' <<< "$out"
}

# path_without_quota: PATH without any directory that holds a quota-axi.
path_without_quota() {
  local dir kept='' IFS=:
  for dir in $PATH; do
    [ -x "$dir/quota-axi" ] || kept="${kept:+$kept:}$dir"
  done
  printf '%s\n' "$kept"
}

# Only the stand-in answers, with the flags that keep the read from asking the vendor each
# time, from refreshing a credential, from prompting and from spending quota.
test_the_main_report_carries_this_machines_claude_usage() {
  local metrics
  with_ledger_on "$MAIN"
  : > "$TB_QUOTA_LOG"
  metrics=$(usage_of "$QUOTA/default")
  assert_equals '{"v":1,"stale_after_s":600,"groups":[{"id":"claude:default","label":"Claude","state":"ok","note":""}],"items":[{"id":"claude:default.five_hour","group":"claude:default","label":"5 小時","value":37,"unit":"%","severity":"normal","measured_at":"2026-11-27T15:46:51.000Z","resets_at":"2099-01-01T05:00:00.000Z"},{"id":"claude:default.seven_day","group":"claude:default","label":"7 天","value":12.5,"unit":"%","severity":"normal","measured_at":"2026-11-27T15:46:51.000Z","resets_at":"2099-01-03T00:00:00.000Z"}]}' \
    "$metrics" "the main report must carry each window's used percentage, its reset and when the vendor answered"
  assert_equals '--provider claude --json --no-credential-refresh --max-age 300' "$(cat "$TB_QUOTA_LOG")" \
    "feed must run quota-axi once, for Claude, with no credential refresh and a reuse bound"
  assert_equals '' "$(grep -E -e '--allow|--full|--profile' "$TB_QUOTA_LOG")" \
    "feed must never let quota-axi prompt, spend quota or print account identity"
  pass "the main report carries this machine's Claude usage from quota-axi, read with bounded, read-only flags"
}

test_usage_of_several_accounts() {
  local metrics
  with_ledger_on "$MAIN"
  metrics=$(usage_of "$QUOTA/accounts")
  assert_equals 'claude:default|Claude|ok claude:profile:0123456789abcdef01234567|Claude · profile:0123456789abcdef01234567|ok' \
    "$(jq -r '[.groups[] | "\(.id)|\(.label)|\(.state)"] | join(" ")' <<< "$metrics")" \
    "every account lane quota-axi reports must be its own group, named by its non-secret key"
  assert_equals 'claude:default.five_hour|5 小時|81|warn|2026-11-27T15:46:51.000Z claude:default.seven_day|7 天|40|normal|2026-11-27T15:46:51.000Z claude:default.model:fable|Fable week|5|normal|2026-11-27T15:46:51.000Z claude:profile:0123456789abcdef01234567.five_hour|5 小時|96|critical|2026-11-27T15:40:00.000Z' \
    "$(jq -r '[.items[] | "\(.id)|\(.label)|\(.value)|\(.severity)|\(.measured_at)"] | join(" ")' <<< "$metrics")" \
    "each lane's windows must carry its used percentage, rounded, with the hint at 80 and 95 and the lane's own time"
  pass "each Claude account lane is its own group of windows"
}

test_usage_that_cannot_be_read_shows_as_such() {
  local garbage="$TMP_ROOT/quota-garbage" slow="$TMP_ROOT/quota-slow" out start
  with_ledger_on "$MAIN"
  assert_equals 'unavailable|quota-axi：unavailable（not_in_snapshot）|0' \
    "$(usage_of "$QUOTA/unavailable" | jq -r '"\(.groups[0].state)|\(.groups[0].note)|\(.items | length)"')" \
    "a lane quota-axi could not read (its exit 1) must say so, with no number"
  assert_equals 'stale|quota-axi：stale（fetch failed）|0' \
    "$(usage_of "$QUOTA/stale" | jq -r '"\(.groups[0].state)|\(.groups[0].note)|\(.items | length)"')" \
    "a stale cached reading must not pass as current numbers"
  assert_equals 'claude|unavailable|quota-axi 讀取失敗（exit 2），這次沒有用量。' \
    "$(usage_of "$QUOTA/invalid" | jq -r '"\(.groups[0].id)|\(.groups[0].state)|\(.groups[0].note)"')" \
    "a failing quota-axi must leave a note and no number"
  mkdir -p "$garbage"
  printf 'not json\n' > "$garbage/out"
  printf '0\n' > "$garbage/code"
  assert_equals 'quota-axi 的輸出讀不懂，這次沒有用量。' "$(usage_of "$garbage" | jq -r '.groups[0].note')" \
    "output that is not a report must leave a note and no number"
  out=$(PATH=$(path_without_quota) feed "$FAKE" main 0 -) || fail "feed main failed without quota-axi"
  assert_equals 'unavailable|這台機器沒有 quota-axi，看不到 Claude 的用量。' \
    "$(jq -r '"\(.metrics.groups[0].state)|\(.metrics.groups[0].note)"' <<< "$out")" "a machine without quota-axi must say so"
  assert_equals 'run-a' "$(jq -r '[.tasks[].id] | join(" ")' <<< "$out")" "the rest of the report must not depend on quota-axi"
  mkdir -p "$slow"
  cp "$QUOTA/default/out" "$QUOTA/default/code" "$slow/"
  printf '30\n' > "$slow/sleep"
  start=$(date +%s)
  out=$(TB_QUOTA_PLAY=$slow feed "$FAKE" main 0 -) || fail "feed main failed with a slow quota-axi"
  [ "$(($(date +%s) - start))" -lt 25 ] || fail "a slow quota-axi must not hold the read past its bound"
  assert_equals 'quota-axi 在 10 秒內沒有回答，這次沒有用量。|run-a' \
    "$(jq -r '"\(.metrics.groups[0].note)|\([.tasks[].id] | join(" "))"' <<< "$out")" \
    "a slow quota-axi must be cut off at its bound and the report still printed"
  pass "a missing, failing, slow or stale quota-axi shows as such, never as numbers, and never fails the read"
}

test_only_the_main_report_carries_usage() {
  with_ledger_on "$SM"
  : > "$TB_QUOTA_LOG"
  assert_equals 'false false' \
    "$(feed "$FAKE" sm1 0 - | jq -r 'has("metrics")') $(feed "$FAKE" far1 0 - | jq -r 'has("metrics")')" \
    "a secondmate's report must carry no metrics"
  assert_equals '' "$(cat "$TB_QUOTA_LOG")" "reading a secondmate's home must not run quota-axi"
  pass "only the main home's report carries this machine's usage"
}

# archive_row <home> <id> <answer-line...>: appends one released row to <home>'s Done archive.
archive_row() {
  local home=$1 id=$2 line
  shift 2
  {
    printf '\n## Archived 2026-07-22\n'
    printf -- '- [x] %s - Archived %s (repo: sample) (kind: captain) (done 2026-07-22) (hold-kind: captain)\n' "$id" "$id"
    printf '  Resolution recorded by fm-captain-hold.\n  Decision digest: d-%s\n  Resolution mode: released\n\n' "$id"
    printf '  Captain decision:\n'
    for line in "$@"; do printf '  %s\n' "$line"; done
  } >> "$home/data/done-archive.md"
}

test_closed_decisions() {
  local out cursor size sha
  rm -f "$MAIN/data/done-archive.md"
  printf 'backend = "markdown"\n' > "$MAIN/.tasks.toml"
  out=$(feed "$FAKE" main 0 -) || fail "feed main failed"
  assert_equals '2026-07-20T00:00:00Z 2026-07-20T00:00:00Z' "$(jq -r '[.holds[].hold_set] | join(" ")' <<< "$out")" \
    "holds[] must carry each hold's set time"
  assert_equals 'call-done|answered|要，今天出||d-call-done|1|run-a|1795400000|1795400600' \
    "$(jq -r '[.closed_holds[] | "\(.id)|\(.mode)|\(.answer)|\(.source)|\(.digest)|\(.occurrence)|\(.origin)|\(.opened_at)|\(.closed_at)"] | join(" ")' <<< "$out")" \
    "closed_holds[] must carry the answered decision and its earliest v1 hold times, and leave the main home's 動手： hold out"
  assert_equals '{"status":"start","to_offset":0,"to_prefix_sha256":"-","more":false}' "$(jq -c .closed_cursor <<< "$out")" \
    "without a cursor the closed decisions start at the present"
  archive_row "$MAIN" old-1 '先放著'
  out=$(feed "$FAKE" main 0 -) || fail "feed main failed"
  size=$(wc -c < "$MAIN/data/done-archive.md" | tr -d ' ')
  sha=$(sha256sum < "$MAIN/data/done-archive.md" | cut -d' ' -f1)
  assert_equals "start $size $sha call-done" \
    "$(jq -r '"\(.closed_cursor.status) \(.closed_cursor.to_offset) \(.closed_cursor.to_prefix_sha256) \([.closed_holds[].id] | join(" "))"' <<< "$out")" \
    "a first read must put the cursor at the archive's end and report no archived row"
  archive_row "$MAIN" new-1 'Captain answered this call through lavish.' 'Task: new-1' 'Answer: 好' \
    'Answer as shown to the captain: 好，繼續'
  out=$(feed "$FAKE" main 0 - "$size" "$sha") || fail "feed main with a closed cursor failed"
  assert_equals 'delta call-done new-1|released|好|好，繼續|lavish|Archived new-1' \
    "$(jq -r '"\(.closed_cursor.status) \(.closed_holds[0].id) \(.closed_holds[1] | "\(.id)|\(.mode)|\(.answer)|\(.label)|\(.source)|\(.title)")"' <<< "$out")" \
    "a cursor must report the rows archived after it, with a keyed answer's source and label"
  cursor=$(jq -r '"\(.closed_cursor.to_offset) \(.closed_cursor.to_prefix_sha256)"' <<< "$out")
  # shellcheck disable=SC2086  # the cursor is two words on purpose
  out=$(feed "$FAKE" main 0 - $cursor) || fail "feed main from the new cursor failed"
  assert_equals 'call-done' "$(jq -r '[.closed_holds[].id] | join(" ")' <<< "$out")" "a row is reported once from the archive"
  size=$(wc -c < "$MAIN/data/done-archive.md" | tr -d ' ')
  out=$(feed "$FAKE" main 0 - 3 "$sha") || fail "feed main with a cursor that does not match failed"
  assert_equals "continuity-broken $size call-done" \
    "$(jq -r '"\(.closed_cursor.status) \(.closed_cursor.to_offset) \([.closed_holds[].id] | join(" "))"' <<< "$out")" \
    "a cursor that no longer matches the archive starts over at its end"
  out=$(feed "$FAKE" sm1 0 - 0 -) || fail "feed sm1 with a closed cursor failed"
  assert_equals delta "$(jq -r .closed_cursor.status <<< "$out")" "a local secondmate gets the cursor too"
  : > "$FEED_ON_LOG"
  feed "$FAKE" far1 0 - 0 - >/dev/null || fail "feed far1 with a closed cursor failed"
  assert_equals 'fm-on.sh far1 fm-topic-board-read.sh --closed-since 0 - 0 -' "$(cat "$FEED_ON_LOG")" \
    "a remote home gets the cursor only as the board passed it"
  : > "$FEED_ON_LOG"
  feed "$FAKE" far1 0 - >/dev/null || fail "feed far1 failed"
  assert_equals 'fm-on.sh far1 fm-topic-board-read.sh 0 -' "$(cat "$FEED_ON_LOG")" \
    "without a cursor a remote home gets the arguments older code takes"
  printf 'backend = "markdown"\n[markdown]\narchive = "data/other.md"\n' > "$MAIN/.tasks.toml"
  out=$(feed "$FAKE" main 0 - "$size" "$sha") || fail "feed main with another archive failed"
  assert_equals 'continuity-broken 0' "$(jq -r '"\(.closed_cursor.status) \(.closed_cursor.to_offset)"' <<< "$out")" \
    "the archive is the one the backlog's .tasks.toml names"
  printf 'backend = "beads"\n' > "$MAIN/.tasks.toml"
  out=$(feed "$FAKE" main 0 - 0 -) || fail "feed main on another backend failed"
  assert_equals absent "$(jq -r .closed_cursor.status <<< "$out")" "a backend with no markdown archive has none"
  printf 'backend = "markdown"\n' > "$MAIN/.tasks.toml"
  rm -f "$MAIN/data/done-archive.md"
  for size in $(seq 1 700); do archive_row "$MAIN" "bulk-$size" "$(printf '答%.0s' $(seq 100))"; done
  out=$(feed "$FAKE" main 0 - 0 -) || fail "feed main of a large archive failed"
  cursor=$(jq -r '"\(.closed_cursor.to_offset) \(.closed_cursor.to_prefix_sha256)"' <<< "$out")
  assert_equals 'true' "$(jq -r '.closed_cursor.more and (.closed_cursor.to_offset <= 262144)' <<< "$out")" \
    "a read takes at most 256 KiB of the archive and says there is more"
  sha=$(jq -r '[.closed_holds[].id | select(startswith("bulk-"))] | length' <<< "$out")
  # shellcheck disable=SC2086  # the cursor is two words on purpose
  out=$(feed "$FAKE" main 0 - $cursor) || fail "feed main of the rest of a large archive failed"
  assert_equals '700 false' "$(jq -r --argjson first "$sha" \
    '"\($first + ([.closed_holds[].id | select(startswith("bulk-"))] | length)) \(.closed_cursor.more)"' <<< "$out")" \
    "the cut falls between rows, so the two reads report every row once"
  mv "$MAIN/state/captain-hold-events.jsonl" "$TMP_ROOT/events.keep"
  mkdir "$MAIN/state/captain-hold-events.jsonl"
  out=$(feed "$FAKE" main 0 -) || fail "a read whose closed decisions cannot be read must still succeed"
  assert_equals 'false false 2' "$(jq -r '"\(has("closed_holds")) \(has("closed_cursor")) \(.holds | length)"' <<< "$out")" \
    "closed decisions that cannot be read are left out, never reported as none"
  rmdir "$MAIN/state/captain-hold-events.jsonl"
  mv "$TMP_ROOT/events.keep" "$MAIN/state/captain-hold-events.jsonl"
  rm -f "$MAIN/.tasks.toml" "$MAIN/data/done-archive.md"
  pass "the reader reports each closed decision with its times, and archived ones once, after the board's cursor"
}

test_usage_errors() {
  expect_code 2 "$(feed_code "$FAKE" nobody 0 -)" "feed of an unknown home"
  expect_code 2 "$(feed_code "$FAKE" '../x' 0 -)" "feed of a malformed home id"
  expect_code 2 "$(feed_code "$FAKE" main -1 -)" "feed with a negative offset"
  expect_code 2 "$(feed_code "$FAKE" main x -)" "feed with a non-numeric offset"
  expect_code 2 "$(feed_code "$FAKE" main '' -)" "feed with an empty offset"
  expect_code 2 "$(feed_code "$FAKE" main 0 nothex)" "feed with a malformed sha"
  expect_code 2 "$(feed_code "$FAKE" main 0 "$(printf 'A%.0s' $(seq 64))")" "feed with an upper-case sha"
  expect_code 2 "$(feed_code "$FAKE" main 0 "$(printf 'a%.0s' $(seq 63))")" "feed with a short sha"
  expect_code 2 "$(feed_code "$FAKE" main 0)" "feed with a missing argument"
  expect_code 2 "$(feed_code "$FAKE" main 0 - extra)" "feed with an extra argument"
  expect_code 2 "$(feed_code "$FAKE" main 0 - 0 nothex)" "feed with a malformed closed sha"
  expect_code 2 "$(feed_code "$FAKE" main 0 - x -)" "feed with a malformed closed offset"
  expect_code 2 "$(feed_code "$FAKE" main 0 - 0 - extra)" "feed with one argument too many"
  expect_code 0 "$(feed_code "$FAKE" main 0 "$(printf 'a%.0s' $(seq 64))")" "feed with a well-formed sha"
  pass "an unknown home and a malformed offset or sha are usage errors"
}

# topics <root> <args...>: run fm-board.sh topics from <root> for the main home.
topics() {
  local root=$1
  shift
  MYSHAPE_HOME="$MAIN" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-board.sh" topics "$@"
}

# topics_code <root> <args...>: run topics, discard output, print the exit code.
topics_code() {
  local rc=0
  topics "$@" >/dev/null 2>&1 || rc=$?
  printf '%s\n' "$rc"
}

# The board's call for some tasks' tags (contracts section 4): the same text
# the full report's topics carries, read in the home it names.
test_topics_reads_the_tag_files_of_the_home() {
  local out
  out=$(topics "$FAKE" main run-a gone-merged no-tag) || fail "topics main failed"
  assert_equals "$(feed "$FAKE" main 0 - |
    jq -cS '{topics: (.topics | with_entries(select(.key == "run-a" or .key == "gone-merged")))}')" \
    "$(jq -cS . <<< "$out")" \
    "topics main must print the full report's tag text of each task asked for, and leave out one with no tag file"
  assert_equals "$(printf 'billing 2026-07-01T00:00:00Z\nt2 2026-07-02T00:00:00Z')" \
    "$(jq -r '.topics["run-a"]' <<< "$out")" "a tag file is carried whole, without its trailing newline"
  assert_equals '{"topics":{}}' "$(topics "$FAKE" main no-tag)" "a task with no tag file is left out"
  assert_equals '{"topics":{}}' "$(topics "$FAKE" main sm-tagged)" "the main home must not read a secondmate's tags"
  mkdir -p "$SM/data/sm-tagged"
  printf 'solo 2026-07-04T00:00:00Z\n' > "$SM/data/sm-tagged/topic"
  assert_equals '{"topics":{"sm-tagged":"solo 2026-07-04T00:00:00Z"}}' "$(topics "$FAKE" sm1 sm-tagged run-a)" \
    "topics sm1 must read the local secondmate's own tag files"
  assert_equals '{"topics":{}}' "$(topics "$FAKE" main sm-tagged)" "the main home must not read a secondmate's tags"
  assert_equals '{"topics":{}}' "$(env -u MYSHAPE_HOME FM_ROOT_OVERRIDE="$FAKE" "$FAKE/bin/fm-board.sh" topics main run-a)" \
    "without MYSHAPE_HOME, topics must read FM_HOME"
  rm -r "$SM/data/sm-tagged"
  pass "topics prints the tag files of the tasks asked for, from the main home or a local secondmate"
}

test_topics_leaves_a_remote_home_and_bad_arguments_to_the_full_read() {
  : > "$FEED_ON_LOG"
  expect_code 2 "$(topics_code "$FAKE" far1 far-only)" "topics of a remote secondmate"
  assert_equals '' "$(cat "$FEED_ON_LOG")" "topics of a remote secondmate must not reach it"
  expect_code 2 "$(topics_code "$FAKE" nobody t1)" "topics of an unknown home"
  expect_code 2 "$(topics_code "$FAKE" main)" "topics without a task"
  expect_code 2 "$(topics_code "$FAKE" main run-a ../x)" "topics with a task id that leaves the data directory"
  expect_code 2 "$(topics_code "$FAKE" main -x)" "topics with a task id that starts with -"
  expect_code 2 "$(topics_code "$FAKE" main 'a b')" "topics with a task id holding a space"
  assert_equals '' "$(topics "$FAKE" main run-a ../x 2>/dev/null)" "a refused topics call prints nothing on stdout"
  pass "topics is exit 2 for a remote secondmate, an unknown home, and a malformed task id"
}

# snapshot_logger <root> <text>: <root>'s fm-fleet-snapshot.sh becomes one
# that logs its arguments to $TMP_ROOT/snapshot.log and passes the real
# snapshot's --json report through. <text> is the only part of it the reader's
# checks see besides the archived-blocker fix's marker: an argument parser with
# a --board-input case label makes it a snapshot that offers that option, the
# word only in a comment does not.
snapshot_logger() {
  rm "$1/bin/fm-fleet-snapshot.sh"
  printf '#!/usr/bin/env bash\n# fm_backlog_archived_done_ids\n%s\nprintf "%%s\\n" "$*" >> %q\nexec %q --json\n' \
    "$2" "$TMP_ROOT/snapshot.log" "$ROOT/bin/fm-fleet-snapshot.sh" > "$1/bin/fm-fleet-snapshot.sh"
  chmod +x "$1/bin/fm-fleet-snapshot.sh"
}

# snapshot_asks: "<--board-input calls> <--json calls>" in $TMP_ROOT/snapshot.log.
snapshot_asks() {
  printf '%s %s\n' "$(grep -cx -e --board-input "$TMP_ROOT/snapshot.log")" \
    "$(grep -cx -e --json "$TMP_ROOT/snapshot.log")"
}

test_the_reader_asks_for_board_input_when_the_snapshot_offers_it() {
  local root="$TMP_ROOT/snapshot-root" expected
  tb_make_fake_root "$root"
  with_ledger_on "$MAIN"
  expected=$(feed "$FAKE" main 0 - | jq -c '{tasks, holds, queued}')
  snapshot_logger "$root" $'case "$1" in\n  --json|--board-input) ;;\nesac'
  : > "$TMP_ROOT/snapshot.log"
  assert_equals "$expected" "$(feed "$root" main 0 - | jq -c '{tasks, holds, queued}')" \
    "the report must be the same through a snapshot that offers --board-input"
  feed "$root" sm1 0 - >/dev/null || fail "feed sm1 through a snapshot that offers --board-input failed"
  assert_equals "2 0" "$(snapshot_asks)" \
    "the reader must ask a snapshot that offers --board-input for it, in every home, and never for --json"
  snapshot_logger "$root" "# Offers the full report only."
  : > "$TMP_ROOT/snapshot.log"
  assert_equals "$expected" "$(feed "$root" main 0 - | jq -c '{tasks, holds, queued}')" \
    "the report must be the same through a snapshot without --board-input"
  assert_equals "0 1" "$(snapshot_asks)" "the reader must ask a snapshot without --board-input for --json"
  snapshot_logger "$root" "# Offers --board-input, the board's cheaper read."
  : > "$TMP_ROOT/snapshot.log"
  assert_equals "$expected" "$(feed "$root" main 0 - | jq -c '{tasks, holds, queued}')" \
    "the report must be the same through a snapshot that names --board-input only in a comment"
  assert_equals "0 1" "$(snapshot_asks)" \
    "the reader must ask a snapshot that names --board-input only in a comment for --json"
  pass "the reader asks the snapshot for --board-input when its parser offers it, else --json"
}

# --- the machines block -------------------------------------------------------
# Every refresh runs the real bin/fm-fleet-capacity.sh: this machine's route
# reads the scratch homes with the real fm-capacity.sh, a board-only route
# (config/fleet-capacity-routes) reaches a host of the fake ssh, and far1 is
# answered by the fake fm-on.sh (helpers.sh says how each answers).

MACHINES_DIR="$MAIN/state/fm-board"
HOST_HOME="$FAKE/tb-host-home"
HOME_IDS='["main", "sm1", "far1"]'

# wait_for_refresh [<home>]: block until no refresh of <home> (main) holds its lock.
wait_for_refresh() {
  local lock="${1:-$MAIN}/state/fm-board/machines.lock" i=0
  while [ -d "$lock" ] && [ "$i" -lt 400 ]; do
    sleep 0.1
    i=$((i + 1))
  done
  [ ! -d "$lock" ] || fail "a machines refresh still holds $lock after 40 s"
}

# wait_for_reading [<home>]: block until <home> (main) has a saved reading and no refresh runs.
wait_for_reading() {
  local file="${1:-$MAIN}/state/fm-board/machines.json" i=0
  while [ ! -f "$file" ] && [ "$i" -lt 400 ]; do
    sleep 0.1
    i=$((i + 1))
  done
  [ -f "$file" ] || fail "no machines reading appeared at $file within 40 s"
  wait_for_refresh "${1:-$MAIN}"
}

# wait_for_valid_reading: block until main's saved reading is a reading again and no refresh runs.
wait_for_valid_reading() {
  local i=0
  while ! jq -e '.attempt_epoch' "$MACHINES_DIR/machines.json" > /dev/null 2>&1 && [ "$i" -lt 400 ]; do
    sleep 0.1
    i=$((i + 1))
  done
  jq -e '.attempt_epoch' "$MACHINES_DIR/machines.json" > /dev/null 2>&1 ||
    fail "no refresh replaced the corrupt reading within 40 s"
  wait_for_refresh
}

# refresh_machines [<root> [<home>]]: one refresh of <home> (main) from <root>
# (the fake root), run here after any running one ends.
refresh_machines() {
  local root=${1:-$FAKE} home=${2:-$MAIN}
  wait_for_refresh "$home"
  MYSHAPE_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-board.sh" machines-refresh ||
    fail "machines-refresh failed"
}

# machines_of: the machines block of feed main.
machines_of() {
  local out
  out=$(feed "$FAKE" main 0 -) || fail "feed main failed"
  jq -c '.machines' <<< "$out"
}

# set_routes <line>...: main's config/fleet-capacity-routes, one board-only route a line.
set_routes() {
  printf '%s\n' "$@" > "$MAIN/config/fleet-capacity-routes"
}

no_routes() {
  rm -f "$MAIN/config/fleet-capacity-routes"
}

# route_line <name> [<host>]: a board-only route line for a host of the fake ssh.
route_line() {
  printf '%s host=%s home=/srv/fm-home root=/srv/fm\n' "$1" "${2:-$1}"
}

# capacity <machine> [<jq filter>]: an fm-lane-capacity.v1 document read now,
# with every field the block takes, changed by <filter>.
capacity() {
  jq -cn --arg m "$1" --argjson now "$(date +%s)" '{schema: "fm-lane-capacity.v1",
    generated_epoch: $now, home: "main", machine: $m, threads: 16,
    lanes: {count: 2, pr_ready: 0, ids: ["far-run", "far-check"]},
    pressure: {level: "ok", load1: 2.5, avail_gb: 20.5, total_gb: 31.9,
      disks: [{label: "data", free_gb: 100.5, total_gb: 500}]},
    vitals: {wsl: true, host: {avail_gb: 30.1, total_gb: 48.9}}}' | jq -c "${2:-.}"
}

# fake_host <host> <capacity-json>: a host the fake ssh answers with that capacity document.
fake_host() {
  mkdir -p "$TB_SSH_HOSTS/$1/home"
  rm -f "$TB_SSH_HOSTS/$1/sleep"
  printf '%s\n' "$2" > "$TB_SSH_HOSTS/$1/capacity.json"
}

# facts <host-home> <age-s> <devices-json>: that host's phone list, written <age-s> ago.
facts() {
  mkdir -p "$1/.local/state/fm-host-facts"
  jq -n --argjson at "$(($(date +%s) - $2))" --argjson devices "$3" \
    '{schema: "fm-host-facts.v1", generated_epoch: $at, machine: "x", devices: $devices}' \
    > "$1/.local/state/fm-host-facts/host-facts.json"
}

no_facts() {
  rm -f "$1/.local/state/fm-host-facts/host-facts.json"
}

# far_board [<jq filter>]: what far1's fm-fleet-capacity.sh prints through
# fm-on.sh: its own machine FARBOX-M running far-only, which claims SER-S.
far_board() {
  mkdir -p "$FAR/tb-on"
  rm -f "$FAR/tb-on/"*
  jq -cn --argjson cap "$(capacity FARBOX-M '.home = "far1" | .lanes.ids = ["far-only"] | del(.vitals)')" \
    '{schema: "fm-fleet-capacity.v1", generated_epoch: 0, elapsed_s: 1, routes: [
      {route: "far1", via: null, source: "local", status: "ok", reason: null, capacity: $cap,
       nested: {status: "none", reason: null}, phones: {status: "absent", devices: []},
       claims: {status: "ok", reason: null, items: [{home: "far1", task: "far-only", device: "SER-S"}]}}]}' |
    jq -c "${1:-.}" > "$FAR/tb-on/fm-fleet-capacity.sh"
}

no_far_board() {
  rm -f "$FAR/tb-on/"*
}

# the_usual_fleet: this machine with one phone, the board-only route studio
# (machine STUDIO-M, on WSL, with a phone that far1's work claims) and far1.
the_usual_fleet() {
  set_routes "$(route_line studio)"
  fake_host studio "$(capacity STUDIO-M)"
  facts "$TB_SSH_HOSTS/studio/home" 10 '[{"serial": "SER-S", "state": "device", "source": "usb"}]'
  facts "$HOST_HOME" 10 '[{"serial": "SER-1", "state": "device", "source": "usb"}]'
  far_board
}

# card <block> <id>: the machine card with that id.
card() {
  jq -c --arg id "$2" '.machines[] | select(.id == $id)' <<< "$1"
}

# local_card <block>: the card of this machine.
local_card() {
  jq -c '.machines[] | select(.label == "本 PC")' <<< "$1"
}

# board_view <block>: what the board's own parser (myshape/dist/machines.js)
# keeps of the block: "ok <machines kept> <dropped>", or the kind it reads.
board_view() {
  if ! command -v node > /dev/null 2>&1; then
    echo "ok - skip: node not found, the block was not read by the board's parser"
    printf 'ok %s []\n' "$(jq '.machines | length' <<< "$1")"
    return
  fi
  # shellcheck disable=SC2016 # a JavaScript template literal, not a shell expansion.
  node --input-type=module -e '
    const { parseMachines } = await import(process.argv[1]);
    const parsed = parseMachines(JSON.parse(process.argv[2]));
    console.log(parsed.kind === "ok"
      ? `ok ${parsed.machines.length} ${JSON.stringify(parsed.dropped)}` : parsed.kind);
  ' "$ROOT/myshape/dist/machines.js" "$1"
}

# names_no_home <block>: true when nothing in the block names a home: no key
# home or homes, no string that is a home id, and no home's path.
names_no_home() {
  jq -e --argjson ids "$HOME_IDS" --arg main "$MAIN" --arg sm "$SM" --arg far "$FAR" '
    ([.. | objects | keys[]] | any(. == "home" or . == "homes") | not)
    and ([.. | strings] | all(. as $s | ($ids | index([$s]) | not)
      and ($s | contains("sm1") or contains("far1") | not)
      and ($s | contains($main) or contains($sm) or contains($far) | not)))' <<< "$1" > /dev/null
}

test_the_main_report_carries_the_saved_machines_reading() {
  local block here studio far now
  the_usual_fleet
  now=$(date +%s)
  refresh_machines
  block=$(machines_of)
  assert_equals 'ok 3 []' "$(board_view "$block")" "the board's parser must keep all three machines"
  assert_equals '1|240|本 PC|studio|FARBOX-M' \
    "$(jq -r '"\(.v)|\(.stale_after_s)|" + ([.machines[].label] | join("|"))' <<< "$block")" \
    "the block must carry version 1, the 240 s staleness, and this machine, the board-only route, then far1 in that order"
  here=$(local_card "$block")
  assert_equals 'ok|run-a:t2,sm-only:|SER-1 usb ' \
    "$(jq -r '[.state, ([.resources.work.items[] | "\(.name):\(.topic // "")"] | join(",")),
        (.phones.devices[0] | "\(.serial) \(.source) " + (.used_by | join(",")))] | join("|")' <<< "$here")" \
    "this machine's card must list every local home's lane with its topic, and its phone"
  [ "$(jq -r '.measured_epoch' <<< "$here")" -ge "$now" ] ||
    fail "the reading must be timed by this machine's clock when it was taken"
  studio=$(card "$block" STUDIO-M)
  assert_equals 'studio|true|2.5/16/16|20.5/31.9|30.1/48.9|data 100.5/500|2:far-run,far-check|SER-S far-only' \
    "$(jq -r '[.label, (.wsl | tostring),
        "\(.resources.load1)/\(.resources.threads)/\(.resources.usable_threads)",
        "\(.resources.memory.linux.avail_gb)/\(.resources.memory.linux.total_gb)",
        "\(.resources.memory.windows.avail_gb)/\(.resources.memory.windows.total_gb)",
        (.resources.disks[0] | "\(.label) \(.free_gb)/\(.total_gb)"),
        (.resources.work | "\(.count):" + ([.items[].name] | join(","))),
        (.phones.devices[0] | "\(.serial) " + (.used_by | join(",")))] | join("|")' <<< "$studio")" \
    "a board-only route's card carries its name, resources, lanes and the work that claims its phone"
  far=$(card "$block" FARBOX-M)
  assert_equals 'FARBOX-M|far-only|null' \
    "$(jq -r '[.label, ([.resources.work.items[].name] | join(",")), (.phones | tostring)] | join("|")' <<< "$far")" \
    "a registered remote's card is named by its machine and carries that home's lanes"
  names_no_home "$block" || fail "the block must name no home: $block"
  assert_equals 'null' "$(feed "$FAKE" sm1 0 - | jq -c '.machines')" "only the main report carries the machines block"
  pass "the main report carries the saved machines reading, each card with the work placed on it and no home named"
}

test_a_failing_route_names_no_home() {
  local block
  no_routes
  no_facts "$HOST_HOME"
  far_board
  printf 'exit\n' > "$FAR/tb-on/fm-capacity.sh"
  printf '2\n' > "$FAR/tb-on/fm-capacity.sh.exit"
  printf 'far1: home %s is broken\n' "$FAR" > "$FAR/tb-on/fm-capacity.sh.err"
  printf '1\n' > "$FAR/tb-on/fm-fleet-capacity.sh.exit"
  printf 'far1 cannot read its routes\n' > "$FAR/tb-on/fm-fleet-capacity.sh.err"
  printf 'not a document\n' > "$FAR/tb-on/fm-fleet-capacity.sh"
  wait_for_refresh
  rm -f "$MACHINES_DIR/machines.json"
  refresh_machines
  block=$(machines_of)
  assert_equals 'farbox|unreachable|farbox 的容量程式出錯（exit 2）。請告訴 firstmate 檢查 farbox。' \
    "$(card "$block" farbox | jq -r '[.label, .state, .note] | join("|")')" \
    "a registered route never read is named by its ssh host and says only its exit code"
  names_no_home "$block" || fail "a failing route's block must name no home: $block"
  no_far_board
  refresh_machines
  assert_equals 'farbox|unreachable|連不上 farbox（ssh 連線失敗）。請看 farbox 有沒有開機、網路通不通；恢復後這裡會自己更新。' \
    "$(card "$(machines_of)" farbox | jq -r '[.label, .state, .note] | join("|")')" \
    "an unreachable registered route says so plainly"
  pass "a registered route that fails is a card named by its ssh host, and its error text stays off the page"
}

test_a_hosts_login_name_stays_off_the_page() {
  local home file block
  home=$(tb_make_home loginhost)
  write_one_task "$home" loginhost-only
  cat > "$home/data/secondmates.md" <<'EOF'
# Secondmates
- rem-a - Remote helper (host: someone@host-a.example; root: /srv/fm; home: /srv/fm-home; scope: remote work; projects: beta; added 2026-11-01)
- rem-b - Remote helper (host: host-b.example; root: /srv/fm; home: /srv/fm-home; scope: remote work; projects: beta; added 2026-11-01)
EOF
  refresh_machines "$FAKE" "$home"
  file="$home/state/fm-board/machines.json"
  block=$(MYSHAPE_HOME="$home" FM_ROOT_OVERRIDE="$FAKE" "$FAKE/bin/fm-board.sh" feed main 0 - | jq -c '.machines') ||
    fail "feed main failed"
  assert_equals 'host-a.example|host-a.example|連不上 host-a.example（ssh 連線失敗）。請看 host-a.example 有沒有開機、網路通不通；恢復後這裡會自己更新。' \
    "$(jq -r '.machines[1] | "\(.id)|\(.label)|\(.note)"' <<< "$block")" \
    "a remote never read is named by what follows the @ of its ssh host, in its id, label and reason"
  assert_equals 'host-b.example|host-b.example|連不上 host-b.example（ssh 連線失敗）。請看 host-b.example 有沒有開機、網路通不通；恢復後這裡會自己更新。' \
    "$(jq -r '.machines[2] | "\(.id)|\(.label)|\(.note)"' <<< "$block")" \
    "a remote whose ssh host has no @ is named by the whole host"
  assert_not_contains "$block$(cat "$file")" "someone" \
    "the login name must be neither in the block nor in the saved reading"
  pass "a remote never read is named by its ssh host without the login name"
}

# shown <home>: feed main's machines of <home> after this one, one
# "<id>|<label>|<state>|<load1>" a line.
shown() {
  MYSHAPE_HOME="$1" FM_ROOT_OVERRIDE="$FAKE" "$FAKE/bin/fm-board.sh" feed main 0 - |
    jq -r '.machines.machines[1:][] | "\(.id)|\(.label)|\(.state)|\(.resources.load1)"'
}

test_two_logins_on_one_host_are_one_machine() {
  local home file
  home=$(tb_make_home twologins)
  write_one_task "$home" twologins-only
  cat > "$home/data/secondmates.md" <<'EOF'
# Secondmates
- rem-c - Remote helper (host: someone@host-a.example; root: /srv/fm; home: /srv/fm-home; scope: remote work; projects: beta; added 2026-11-01)
- rem-d - Remote helper (host: other@host-a.example; root: /srv/fm; home: /srv/fm-home; scope: remote work; projects: beta; added 2026-11-01)
EOF
  file="$home/state/fm-board/machines.json"
  mkdir -p "$home/state/fm-board"
  jq -cn '{schema: "fm-board-machines.v1", attempt_epoch: 1, note: "", route_of: {}, machines: [
    {id: "someone-host-a.example", label: "someone@host-a.example", state: "unreachable", note: "someone@host-a.example"},
    {id: "other-host-a.example", label: "other@host-a.example", state: "unreachable", note: "other@host-a.example"}]}' > "$file"
  refresh_machines "$FAKE" "$home"
  assert_equals 'host-a.example|host-a.example|unreachable|null' "$(shown "$home")" \
    "two never-read logins on one host are one card, and the cards saved under the old ids are gone"
  assert_equals 'null|null' "$(jq -r '"\(.route_of["rem-c"])|\(.route_of["rem-d"])"' "$file")" \
    "a route never read must be bound to no machine"
  FAR="$TB_REMOTES/rem-d" far_board '.routes[0].capacity.machine = "host-a.example"'
  refresh_machines "$FAKE" "$home"
  assert_equals 'host-a.example|host-a.example|ok|2.5' "$(shown "$home")" \
    "once one login reads the machine, its card is that reading"
  FAR="$TB_REMOTES/rem-d" no_far_board
  refresh_machines "$FAKE" "$home"
  assert_equals 'host-a.example|host-a.example|unreachable|2.5' "$(shown "$home")" \
    "when that login fails too, the machine keeps its last reading, though the never-read login is listed first"
  pass "two logins on one ssh host are one machine, which keeps its last reading"
}

test_a_fresh_reading_starts_no_refresh() {
  no_routes
  refresh_machines
  : > "$TB_FLEET_LOG"
  machines_of > /dev/null
  sleep 1
  wait_for_refresh
  assert_equals '' "$(cat "$TB_FLEET_LOG")" "a reading younger than 60 s must start no refresh"
  pass "a reading younger than 60 s starts no refresh"
}

test_feed_starts_one_background_refresh_and_does_not_wait() {
  local block
  the_usual_fleet
  printf '8\n' > "$TB_SSH_HOSTS/studio/sleep"
  wait_for_refresh
  rm -f "$MACHINES_DIR/machines.json"
  : > "$TB_FLEET_LOG"
  block=$(machines_of)
  machines_of > /dev/null
  [ ! -f "$MACHINES_DIR/machines.json" ] || fail "feed main waited for the refresh, whose route takes 8 s"
  assert_equals '0|null' "$(jq -r '"\(.machines | length)|\(.generated_epoch)"' <<< "$block")" \
    "without a saved reading the block must have no machines"
  assert_contains "$(jq -r '.note' <<< "$block")" "第一次讀取已經開始" "the block must say why it has no machines"
  wait_for_reading
  assert_equals 'STUDIO-M' "$(jq -r '.machines[1].id' "$MACHINES_DIR/machines.json")" \
    "the background refresh must finish after feed returned and save its reading"
  assert_equals "fleet --json --timeout 20" "$(cat "$TB_FLEET_LOG")" \
    "two feeds during one refresh must run the fleet reading once, with a 20 s bound for each call"
  rm -f "$TB_SSH_HOSTS/studio/sleep"
  pass "feed main starts one background refresh and hands over the board without waiting for it"
}

test_a_failed_route_keeps_the_last_reading() {
  local block
  the_usual_fleet
  refresh_machines
  rm -rf "${TB_SSH_HOSTS:?}/studio"
  no_far_board
  refresh_machines
  block=$(machines_of)
  assert_equals 'STUDIO-M|unreachable|2.5|SER-S' \
    "$(card "$block" STUDIO-M | jq -r '[.id, .state, .resources.load1, .phones.devices[0].serial] | map(tostring) | join("|")')" \
    "a machine whose route fails keeps its last numbers and phones"
  assert_equals '連不上 studio（ssh 連線失敗）。請看 studio 有沒有開機、網路通不通；恢復後這裡會自己更新。' \
    "$(card "$block" STUDIO-M | jq -r '.note')" "an ssh failure must say so plainly, by the card's label"
  assert_equals 'FARBOX-M|unreachable' "$(card "$block" FARBOX-M | jq -r '"\(.id)|\(.state)"')" \
    "a registered route that fails keeps the machine it was read on"
  assert_equals 'ok' "$(local_card "$block" | jq -r '.state')" "the routes that read stay ok"
  pass "a route that fails keeps its machine's last reading, marked unreachable with a plain reason"
}

test_phones_absent_or_stale() {
  no_routes
  no_far_board
  no_facts "$HOST_HOME"
  refresh_machines
  assert_equals 'null' "$(local_card "$(machines_of)" | jq -c '.phones')" \
    "a machine with no phone list must have no phones section"
  facts "$HOST_HOME" 10 '[{"serial": "SER-1", "state": "device", "source": "usb"}]'
  refresh_machines
  facts "$HOST_HOME" 420 '[]'
  refresh_machines
  assert_equals 'fault|手機清單 7 分鐘沒更新|SER-1' \
    "$(local_card "$(machines_of)" | jq -r '.phones | "\(.state)|\(.note)|\([.devices[].serial] | join(","))"')" \
    "a stale phone list is a fault line that keeps the last list"
  pass "a machine without a phone list shows none; a stale list is a fault that keeps the last one"
}

test_without_the_fleet_script_the_tab_says_why() {
  local home root block
  home=$(tb_make_home nofleet)
  write_one_task "$home" nofleet-only
  root="$TMP_ROOT/root-nofleet"
  tb_make_fake_root "$root"
  rm "$root/bin/fm-fleet-capacity.sh"
  block=$(MYSHAPE_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-board.sh" feed main 0 - | jq -c '.machines') ||
    fail "feed main failed without the fleet script"
  wait_for_reading "$home"
  block=$(MYSHAPE_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-board.sh" feed main 0 - | jq -c '.machines')
  assert_equals '0|這次沒有讀完各機器（這台的 Firstmate 沒有 bin/fm-fleet-capacity.sh）。請把這台的 Firstmate 更新到帶著看板的版本，看板同步會帶來這支程式。' \
    "$(jq -r '"\(.machines | length)|\(.note)"' <<< "$block")" \
    "without the fleet script the block must say why it has no machines"
  refresh_machines "$FAKE" "$home"
  refresh_machines "$root" "$home"
  block=$(MYSHAPE_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-board.sh" feed main 0 - | jq -c '.machines')
  assert_equals 'unreachable|這次沒有讀完各機器（這台的 Firstmate 沒有 bin/fm-fleet-capacity.sh）' \
    "$(jq -r '.machines[0] | "\(.state)|\(.note)"' <<< "$block" | sed 's/。.*//')" \
    "a machine read before keeps its card, unreachable, with the reason"
  pass "without bin/fm-fleet-capacity.sh the machines tab says why, and keeps what it read before"
}

# path_without <name>...: a PATH with every program of this one except <name>s.
path_without() {
  local farm="$TMP_ROOT/path-without" dir file name skip
  rm -rf "$farm"
  mkdir -p "$farm"
  local IFS=:
  for dir in $PATH; do
    for file in "$dir"/*; do
      [ -x "$file" ] && [ -f "$file" ] || continue
      name=${file##*/}
      skip=0
      for wanted in "$@"; do [ "$name" != "$wanted" ] || skip=1; done
      [ "$skip" = 1 ] || [ -e "$farm/$name" ] || ln -s "$file" "$farm/$name"
    done
  done
  printf '%s\n' "$farm"
}

test_without_flock_or_setsid_the_refresh_still_runs_once() {
  local path block
  path=$(path_without flock setsid)
  env PATH="$path" bash -c 'command -v flock || command -v setsid' > /dev/null &&
    fail "the test PATH must have neither flock nor setsid"
  the_usual_fleet
  printf '8\n' > "$TB_SSH_HOSTS/studio/sleep"
  wait_for_refresh
  rm -f "$MACHINES_DIR/machines.json"
  : > "$TB_FLEET_LOG"
  PATH="$path" feed "$FAKE" main 0 - > /dev/null || fail "feed main failed without flock and setsid"
  PATH="$path" feed "$FAKE" main 0 - > /dev/null || fail "feed main failed without flock and setsid"
  [ ! -f "$MACHINES_DIR/machines.json" ] || fail "feed main waited for the refresh without flock and setsid"
  wait_for_reading
  block=$(PATH="$path" machines_of)
  assert_equals 'ok 3 []' "$(board_view "$block")" "the refresh must read every machine without flock and setsid"
  assert_equals 'fleet --json --timeout 20' "$(cat "$TB_FLEET_LOG")" \
    "two feeds during one refresh must run the fleet reading once without flock"
  rm -f "$TB_SSH_HOSTS/studio/sleep"
  pass "without flock and setsid a feed still starts one bounded background refresh"
}

test_an_unmergeable_document_still_saves_a_reading() {
  local block before
  set_routes "$(route_line oddbox)"
  fake_host oddbox "$(capacity ODD-M '.pressure = "high" | .lanes = 3 | .threads = "many" | .vitals = [] | .budget = 7')"
  no_far_board
  refresh_machines
  block=$(machines_of)
  assert_equals 'ok 3 []' "$(board_view "$block")" "a capacity document of the wrong shape must still give a card"
  assert_equals 'ok|null|0' "$(card "$block" ODD-M | jq -r '[.state, .resources.threads, (.resources.work.items | length)] | map(tostring) | join("|")')" \
    "the fields that cannot be read are empty"
  printf 'not json\n' > "$MACHINES_DIR/machines.json"
  touch -d '2 minutes ago' "$MACHINES_DIR/machines.json"
  : > "$TB_FLEET_LOG"
  machines_of > /dev/null
  wait_for_valid_reading
  before=$(jq -r '.attempt_epoch' "$MACHINES_DIR/machines.json")
  assert_equals 'ODD-M' "$(jq -r '.machines[1].id' "$MACHINES_DIR/machines.json")" "the new reading must carry the machines"
  machines_of > /dev/null
  machines_of > /dev/null
  sleep 1
  wait_for_refresh
  assert_equals 'fleet --json --timeout 20' "$(cat "$TB_FLEET_LOG")" \
    "feeds after a saved reading must start no further refresh"
  assert_equals "$before" "$(jq -r '.attempt_epoch' "$MACHINES_DIR/machines.json")" "the saved reading must stand"
  pass "a capacity document of the wrong shape, or a corrupt saved reading, still saves a reading, so no feed starts another"
}

test_a_capacity_document_without_home_keeps_its_machine() {
  local block
  set_routes "$(route_line nohome)"
  fake_host nohome "$(capacity NOHOME-M 'del(.home)')"
  no_far_board
  refresh_machines
  block=$(machines_of)
  assert_equals 'ok 3 []' "$(board_view "$block")" "a capacity document without home must not drop its machine"
  assert_equals 'ok|far-run,far-check' "$(card "$block" NOHOME-M | jq -r '"\(.state)|\([.resources.work.items[].name] | join(","))"')" \
    "the machine must carry its work"
  pass "a capacity document without home keeps its machine and its work"
}

test_every_field_is_cut_to_the_boards_limits() {
  local block wide i lines=() disks ids phones claims long
  long=$(printf 'x%.0s' $(seq 1 150))
  wide="r$(printf 'w%.0s' $(seq 1 99))"
  disks=$(jq -cn '[range(20) | {label: ("disk\u0007\u202e " + ("d" * 100)), free_gb: 1, total_gb: 2}]')
  ids=$(jq -cn --arg long "$long" '[range(140) | "t\(.)-" + $long]')
  fake_host "$wide" "$(capacity WIDE-M ".machine = \"-wide machine/$long\" | .pressure.disks = $disks | .lanes.ids = $ids | .pressure.load1 = 5e9")"
  phones=$(jq -cn '[range(40) | {serial: "P\(.)", state: ("s" * 100), source: "usb"}] + [{serial: "-bad", state: "device", source: "usb"}]')
  facts "$TB_SSH_HOSTS/$wide/home" 10 "$phones"
  lines=("$(route_line "$wide")")
  for i in $(seq -w 2 17); do
    fake_host "h$i" "$(capacity "M$i")"
    lines+=("$(route_line "r$i" "h$i")")
  done
  set_routes "${lines[@]}"
  claims=$(jq -cn '[range(10) | {home: "far1", task: "claim-\(.)", device: "P0"}]')
  far_board ".routes[0].claims.items = $claims"
  refresh_machines
  block=$(machines_of)
  assert_equals 'ok 16 []' "$(board_view "$block")" "the board's parser must keep 16 machines and drop none"
  assert_contains "$(jq -r '.note' <<< "$block")" "還有 3 台沒列出" "the block must say how many machines it left out"
  assert_equals "80|${wide:0:80}|16|80|140|128|128|32|80|8|null" \
    "$(card "$block" "m-wide-machine-${long:0:113}" | jq -r '[(.label | length), .label, (.resources.disks | length),
        (.resources.disks[0].label | length), .resources.work.count, (.resources.work.items | length),
        (.resources.work.items[0].name | length), (.phones.devices | length), (.phones.devices[0].state | length),
        (.phones.devices[] | select(.serial == "P0") | .used_by | length), .resources.load1] | map(tostring) | join("|")')" \
    "every list and field must be cut to the board's limits"
  assert_equals '' "$(jq -r '.. | strings | select(test("[\\p{Cc}\u202a-\u202e\u2066-\u2069]"))' <<< "$block")" \
    "no field may carry a control or direction character"
  assert_equals '' "$(jq -r '.machines[].phones.devices[]? | select(.serial == "-bad") | .serial' <<< "$block")" \
    "a serial outside the board's id grammar must be left out"
  pass "every field is cut to the board's limits, so the board drops no machine"
}

test_a_slow_route_times_out_alone() {
  local block started took stale
  the_usual_fleet
  set_routes "$(route_line studio)" "$(route_line slowbox)"
  fake_host slowbox "$(capacity SLOW-M)"
  printf '30\n' > "$TB_SSH_HOSTS/slowbox/sleep"
  started=$(date +%s)
  refresh_machines
  took=$(($(date +%s) - started))
  [ "$took" -lt 60 ] || fail "one slow route must cost its own 20 s bound, not the whole reading (${took} s)"
  block=$(machines_of)
  assert_equals 'slowbox|unreachable|連不上 slowbox（逾時）' \
    "$(card "$block" slowbox | jq -r '[.label, .state, .note] | join("|")' | sed 's/。.*//')" \
    "the slow route must be unreachable for its timeout"
  assert_equals 'ok|ok' "$(jq -r '[(.machines[] | select(.label == "本 PC" or .id == "STUDIO-M") | .state)] | join("|")' <<< "$block")" \
    "the other routes must still be read"
  stale=$(jq -r '.stale_after_s' <<< "$block")
  [ "$stale" -gt $((60 + 10 + 120 + 10 + 5)) ] ||
    fail "stale_after_s ($stale) must outlast the refresh age, a feed interval, the bound, a feed interval and a page poll"
  rm -f "$TB_SSH_HOSTS/slowbox/sleep"
  pass "a slow route times out alone, and the staleness outlasts the slowest refresh"
}

test_the_reading_is_the_adapters_own_and_private() {
  local before after mode left entry
  mkdir -p "$MAIN/state/myshape"
  printf 'old board file\n' > "$MAIN/state/myshape/machines.json"
  before=$(ls -la --time-style=+%s "$MAIN/state/myshape")
  no_routes
  no_far_board
  refresh_machines
  after=$(ls -la --time-style=+%s "$MAIN/state/myshape")
  assert_equals "$before" "$after" "the refresh must leave the board's state/myshape/ untouched"
  mode=$(stat -c '%a' "$MACHINES_DIR" "$MACHINES_DIR/machines.json" | tr '\n' ' ')
  assert_equals '700 600 ' "$mode" "the reading must be 0600 in a 0700 directory"
  left=""
  for entry in "$MACHINES_DIR"/*; do
    case "${entry##*/}" in rules* | agents) ;; *) left="$left ${entry##*/}" ;; esac
  done
  assert_equals ' machines.json' "$left" "no lock, fleet output or temporary file may stay behind"
  rm -f "$MAIN/state/myshape/machines.json"
  pass "the reading lives in state/fm-board/, private, and state/myshape/ is untouched"
}

fm_test_run test_main_report_carries_the_backlog test_main_report_has_the_contract_keys \
  test_aggregator_block_and_read_hints test_the_main_report_carries_this_machines_claude_usage \
  test_usage_of_several_accounts test_usage_that_cannot_be_read_shows_as_such test_only_the_main_report_carries_usage \
  test_ledger_hint_only_when_the_ledger_is_off \
  test_secondmates_are_read_in_their_own_homes test_a_remote_checkout_without_the_reader \
  test_a_failed_remote_read_says_a_fixed_sentence test_a_remote_reader_that_cannot_report_keeps_its_line \
  test_a_missing_capability_is_exit_4 \
  test_closed_decisions test_usage_errors test_topics_reads_the_tag_files_of_the_home \
  test_topics_leaves_a_remote_home_and_bad_arguments_to_the_full_read \
  test_the_reader_asks_for_board_input_when_the_snapshot_offers_it \
  test_the_main_report_carries_the_saved_machines_reading test_a_failing_route_names_no_home \
  test_a_hosts_login_name_stays_off_the_page test_two_logins_on_one_host_are_one_machine \
  test_a_fresh_reading_starts_no_refresh test_feed_starts_one_background_refresh_and_does_not_wait \
  test_a_failed_route_keeps_the_last_reading test_phones_absent_or_stale \
  test_without_the_fleet_script_the_tab_says_why test_without_flock_or_setsid_the_refresh_still_runs_once \
  test_an_unmergeable_document_still_saves_a_reading test_a_capacity_document_without_home_keeps_its_machine \
  test_every_field_is_cut_to_the_boards_limits test_a_slow_route_times_out_alone \
  test_the_reading_is_the_adapters_own_and_private
