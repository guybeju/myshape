#!/usr/bin/env bash
# Behavior of fm-topic-board-read.sh against the real fm-fleet-snapshot.sh.
set -u

# shellcheck source=tests/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tests/lib.sh"
# shellcheck source=fm-board/test/helpers.sh
. "$ROOT/fm-board/test/helpers.sh"

command -v jq >/dev/null 2>&1 || { echo "skip: jq not found"; exit 0; }
TMP_ROOT=$(fm_test_tmproot myshape-stage-1-read)
tb_contain_fleet_reads "$TMP_ROOT/fleet-reads"

sha_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -d' ' -f1; else shasum -a 256 | cut -d' ' -f1; fi
}

write_fleet() {
  local home=$1
  cat > "$home/data/backlog.md" <<'EOF'
## In flight
- [ ] run-a - Running A (repo: sample) (kind: ship) (since 2026-07-07)

## Queued
- [ ] live-hold - Live call (repo: sample) (kind: captain) (hold: choose a route) (hold-kind: captain)
  Captain hold set: 2026-07-20T00:00:00Z
  Captain hold origin: run-a
  Captain hold on answer: release
  Captain hold option results: [{"option":"派","result":"release"},{"option":"先不要","result":"later:14d"}]
- [ ] dated-hold - Dated call (repo: sample) (kind: captain) (hold: revisit later) (hold-kind: captain) (hold-until: 2026-12-01)
  Captain hold set: 2026-07-20T00:00:00Z
  Captain hold on answer: later
  Captain hold option results: not a list
- [ ] plain-hold - Not a captain hold (repo: sample) (kind: ship) (hold: waiting for a vendor)
- [ ] queued - Plain queued (repo: sample) (kind: ship)
- [ ] handed - Handed off (repo: sample) (kind: ship)
  Some context for the mate.
  topic: billing

## Done
EOF
  mkdir -p "$home/projects/w" "$home/data/run-a"
  fm_write_meta "$home/state/run-a.meta" "window=firstmate:fm-run-a" "worktree=$home/projects/w" \
    "project=sample" "harness=claude" "kind=ship" "mode=ship" "yolo=off"
  printf 'needs-decision: choose an API shape\n' > "$home/state/run-a.status"
  printf 'billing 2026-07-01T00:00:00Z\nt2 2026-07-02T00:00:00Z\n' > "$home/data/run-a/topic"
  # A topic question (contracts C78): the item asks whether to open a topic.
  mkdir -p "$home/data/live-hold"
  printf '2026-07-03T00:00:00Z Route choices\n' > "$home/data/live-hold/topic-ask"
}

read_board() {  # <home> <args...>
  local home=$1
  shift
  FM_SNAPSHOT_NOW=2026-07-25T00:00:00Z tb_run "$home" "$BOARD_READ" "$@"
}

test_first_read_reports_the_whole_home() {
  local home out
  home=$(tb_make_home read-full)
  write_fleet "$home"
  out=$(read_board "$home" 0 -) || fail "first read failed"
  assert_equals 1 "$(printf '%s' "$out" | jq -r '.schema')" "schema must be 1"
  assert_equals "$(git -C "$ROOT" rev-parse HEAD)" "$(printf '%s' "$out" | jq -r '.code_commit')" \
    "code_commit must be the code root's commit"
  assert_equals false "$(printf '%s' "$out" | jq -r '.ledger_enabled')" "ledger must be reported closed"
  assert_equals absent "$(printf '%s' "$out" | jq -r '.ledger.status')" "a missing ledger must be absent"
  assert_equals 'run-a|ship|unknown|false' \
    "$(printf '%s' "$out" | jq -r '.tasks[] | "\(.id)|\(.kind)|\(.state)|\(.unstarted)"')" \
    "tasks must carry id, kind, state, and whether the harness is still on its spawn seed"
  assert_equals 'live-hold|live|run-a|choose a route|Live call' \
    "$(printf '%s' "$out" | jq -r '.holds[] | select(.id == "live-hold") | "\(.id)|\(.hold_bucket)|\(.origin)|\(.question)|\(.title)"')" \
    "a live captain hold must carry its bucket, origin, question, and title"
  assert_equals 'dated|2026-12-01|' \
    "$(printf '%s' "$out" | jq -r '.holds[] | select(.id == "dated-hold") | "\(.hold_bucket)|\(.hold_until)|\(.origin)"')" \
    "a dated captain hold must carry its date and an empty origin"
  assert_equals 'live-hold=release dated-hold=null' \
    "$(printf '%s' "$out" | jq -r '[.holds[] | "\(.id)=\(.on_answer)"] | join(" ")')" \
    "a hold must report its recorded answer outcome, and null for none or an unknown value"
  assert_equals 'live-hold=[{"option":"派","result":"release"},{"option":"先不要","result":"later:14d"}] dated-hold=null' \
    "$(printf '%s' "$out" | jq -r '[.holds[] | "\(.id)=\(.option_results | tojson)"] | join(" ")')" \
    "a hold must report its recorded option results as sent, and null for none or a value that is no list"
  assert_equals 2 "$(printf '%s' "$out" | jq -r '.holds | length')" "only captain holds belong in holds[]"
  assert_equals 'live-hold|captain|Live call|choose a route|true dated-hold|captain|Dated call|revisit later|true plain-hold|ship|Not a captain hold|waiting for a vendor|false queued|ship|Plain queued||false handed|ship|Handed off||false ' \
    "$(printf '%s' "$out" | jq -r '.queued[] | "\(.id)|\(.kind)|\(.title)|\(.hold // "")|\(.captain)"' | tr '\n' ' ')" \
    "queued[] must list every queued backlog item with its title, hold reason, and whether the hold is the captain's"
  assert_equals '[]' "$(printf '%s' "$out" | jq -c '[.queued[] | select(.id == "run-a")]')" "an in-flight item is not queued"
  assert_equals 'queued=null handed=billing' \
    "$(printf '%s' "$out" | jq -r '[.queued[] | select(.id == "handed" or .id == "queued") | "\(.id)=\(.topic_hint)"] | join(" ")')" \
    "queued[] must carry the topic named on a \"topic:\" line of the item's body, and null without one"
  assert_equals 'run-a|default|choose an API shape' \
    "$(printf '%s' "$out" | jq -r '.status_decisions[] | "\(.id)|\(.key)|\(.summary)"')" \
    "a worker needs-decision must be listed"
  assert_equals "$(cat "$home/data/run-a/topic")" "$(printf '%s' "$out" | jq -r '.topics["run-a"]')" \
    "topics must carry each tag file verbatim"
  assert_equals '{"live-hold":"2026-07-03T00:00:00Z Route choices"}' "$(printf '%s' "$out" | jq -c '.topic_asks')" \
    "topic_asks must carry each topic question verbatim, and only those"
  assert_equals '[]' "$(printf '%s' "$out" | jq -c '.secondmates')" "a main home with no registry has no secondmates"
  pass "the first read reports tasks, captain holds, worker questions, tags, and versions"
}

test_ledger_delta_and_continuity() {
  local home ledger out offset sha
  home=$(tb_make_home read-ledger)
  ledger="$home/state/fleet-ledger.jsonl"
  : > "$home/config/fleet-ledger"
  printf '%s\n' '{"v":1,"ts":"t1","event":"task.dispatched","task":"a"}' \
    '{"v":1,"ts":"t2","event":"task.status","task":"a"}' > "$ledger"
  printf '%s' '{"v":1,"ts":"t3","event":"task.sta' >> "$ledger"
  out=$(read_board "$home" 0 -) || fail "ledger read failed"
  assert_equals true "$(printf '%s' "$out" | jq -r '.ledger_enabled')" "ledger must be reported open"
  assert_equals 'delta|2|false' \
    "$(printf '%s' "$out" | jq -r '.ledger | "\(.status)|\(.lines | length)|\(.more)"')" \
    "only complete lines may be returned, and a half line is not more data"
  assert_equals '{"v":1,"ts":"t2","event":"task.status","task":"a"}' \
    "$(printf '%s' "$out" | jq -r '.ledger.lines[1]')" "lines must be returned verbatim"
  offset=$(printf '%s' "$out" | jq -r '.ledger.to_offset')
  sha=$(printf '%s' "$out" | jq -r '.ledger.to_prefix_sha256')
  assert_equals "$(head -n 2 "$ledger" | wc -c | tr -d ' ')" "$offset" "to_offset must stop after the last complete line"
  assert_equals "$(head -n 2 "$ledger" | sha_of)" "$sha" "to_prefix_sha256 must hash the consumed prefix"

  printf '%s\n' 'tus","task":"a"}' '{"v":1,"ts":"t4","event":"task.merged","task":"a"}' >> "$ledger"
  out=$(read_board "$home" "$offset" "$sha") || fail "delta read failed"
  assert_equals 'delta|2' "$(printf '%s' "$out" | jq -r '.ledger | "\(.status)|\(.lines | length)"')" \
    "the next read must return only the new complete lines"
  assert_equals '{"v":1,"ts":"t3","event":"task.status","task":"a"}' \
    "$(printf '%s' "$out" | jq -r '.ledger.lines[0]')" "the completed half line must come back whole"
  assert_equals "$(wc -c < "$ledger" | tr -d ' ')" "$(printf '%s' "$out" | jq -r '.ledger.to_offset')" \
    "to_offset must reach the end of the file"

  out=$(read_board "$home" "$offset" "$(printf 'x' | sha_of)") || fail "mismatched-prefix read failed"
  assert_equals continuity-broken "$(printf '%s' "$out" | jq -r '.ledger.status')" \
    "a prefix hash mismatch must break continuity"
  printf '%s\n' '{"v":1,"ts":"n1","event":"task.dispatched","task":"b"}' > "$ledger"
  out=$(read_board "$home" "$offset" "$sha") || fail "truncated-ledger read failed"
  assert_equals 'continuity-broken|0' \
    "$(printf '%s' "$out" | jq -r '.ledger | "\(.status)|\(.lines | length)"')" \
    "a ledger shorter than the offset must break continuity and return nothing"
  out=$(read_board "$home" 5 -) || fail "offset-without-hash read failed"
  assert_equals continuity-broken "$(printf '%s' "$out" | jq -r '.ledger.status')" \
    "a non-zero offset without a prefix hash must break continuity"
  pass "ledger reads are incremental, verbatim, and detect a rewritten ledger"
}

# A ledger far larger than one read: whatever feeds the first piece is cut off
# mid-write when the piece is full, and that must not fail the read.
test_a_very_large_ledger_can_be_read() {
  local home ledger out
  home=$(tb_make_home read-huge)
  ledger="$home/state/fleet-ledger.jsonl"
  awk 'BEGIN { for (i = 0; i < 60000; i++) printf "{\"v\":1,\"ts\":\"t\",\"event\":\"task.status\",\"task\":\"t%d\",\"pad\":\"%0100d\"}\n", i, 0 }' > "$ledger"
  out=$(read_board "$home" 0 -) || fail "the first read of a very large ledger failed"
  assert_equals 'delta|true' "$(printf '%s' "$out" | jq -r '.ledger | "\(.status)|\(.more)"')" \
    "the first read must return a piece and say there is more"
  awk 'BEGIN { printf "{\"pad\":\"%0400000d\"}\n", 0; for (i = 0; i < 60000; i++) printf "{\"pad\":\"%0100d\"}\n", 0 }' > "$ledger"
  out=$(read_board "$home" 0 -) || fail "reading a line longer than one piece, with much more after it, failed"
  assert_equals 1 "$(printf '%s' "$out" | jq -r '.ledger.lines | length')" "the over-long line must come back whole, by itself"
  pass "a ledger many times the size of one read is still read"
}

test_large_ledger_is_read_in_bounded_pieces() {
  local home ledger out offset sha total=0 rounds=0 lines
  home=$(tb_make_home read-large)
  ledger="$home/state/fleet-ledger.jsonl"
  awk 'BEGIN { for (i = 0; i < 4000; i++) printf "{\"v\":1,\"ts\":\"t\",\"event\":\"task.status\",\"task\":\"t%d\",\"pad\":\"%0100d\"}\n", i, 0 }' > "$ledger"
  offset=0
  sha=-
  while :; do
    out=$(read_board "$home" "$offset" "$sha") || fail "large read failed"
    lines=$(printf '%s' "$out" | jq -r '.ledger.lines | length')
    [ "$(printf '%s' "$out" | jq -r '.ledger.lines | map(length + 1) | add // 0')" -le 262144 ] ||
      fail "one read returned more than 256 KiB of ledger"
    total=$((total + lines))
    rounds=$((rounds + 1))
    offset=$(printf '%s' "$out" | jq -r '.ledger.to_offset')
    sha=$(printf '%s' "$out" | jq -r '.ledger.to_prefix_sha256')
    [ "$(printf '%s' "$out" | jq -r '.ledger.more')" = true ] || break
    [ "$rounds" -lt 20 ] || fail "more never became false"
  done
  assert_equals 4000 "$total" "following more must return every line exactly once"
  [ "$rounds" -gt 1 ] || fail "a ledger over 256 KiB must take more than one read"
  pass "a large ledger is returned in pieces of at most 256 KiB"
}

test_secondmates_and_in_home() {
  local home sm out
  home=$(tb_make_home read-main)
  sm=$(tb_make_secondmate_home read-sm sm1)
  tb_write_registry "$home" "$sm"
  write_fleet "$sm"
  out=$(read_board "$home" 0 -) || fail "main read failed"
  assert_equals "sm1|false|$sm far1|true|/srv/fm-home" \
    "$(printf '%s' "$out" | jq -r '[.secondmates[] | "\(.id)|\(.remote)|\(.home)"] | join(" ")')" \
    "the main home must list every registered secondmate"
  assert_equals 0 "$(printf '%s' "$out" | jq -r '.holds | length')" "the main home must not report another home's holds"
  out=$(read_board "$home" --in-home sm1 0 -) || fail "--in-home read failed"
  assert_equals 2 "$(printf '%s' "$out" | jq -r '.holds | length')" "--in-home must read the secondmate home"
  assert_equals false "$(printf '%s' "$out" | jq -r 'has("secondmates")')" "a secondmate home must not output secondmates"
  expect_code 1 "$(tb_code "$home" "$BOARD_READ" --in-home far1 0 -)" "--in-home with a remote secondmate"
  expect_code 1 "$(tb_code "$home" "$BOARD_READ" --in-home nobody 0 -)" "--in-home with an unknown secondmate"
  fm_git_init_commit "$sm"
  assert_equals "$(git -C "$sm" rev-parse HEAD)" "$(read_board "$home" --in-home sm1 0 - | jq -r '.code_commit')" \
    "a home that is its own checkout must report its own commit, not the reading home's"
  pass "the main home lists secondmates and --in-home reads a local secondmate home"
}

test_usage_and_failure() {
  local home root out rc=0
  home=$(tb_make_home read-usage)
  expect_code 2 "$(tb_code "$home" "$BOARD_READ")" "no arguments"
  expect_code 2 "$(tb_code "$home" "$BOARD_READ" -1 -)" "a negative offset"
  expect_code 2 "$(tb_code "$home" "$BOARD_READ" 0 nothex)" "a malformed prefix hash"
  expect_code 2 "$(tb_code "$home" "$BOARD_READ" 0 - extra)" "an extra argument"
  root="$TMP_ROOT/read-root"
  read_root "$root"
  # The stand-in has the archived-blocker fix's marker, so it is the snapshot that fails.
  printf '#!/usr/bin/env bash\n# fm_backlog_archived_done_ids\necho partial\nexit 1\n' > "$root/bin/fm-fleet-snapshot.sh"
  chmod +x "$root/bin/fm-fleet-snapshot.sh"
  out=$(FM_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-topic-board-read.sh" 0 - 2>/dev/null) || rc=$?
  expect_code 1 "$rc" "a failed snapshot must fail the read"
  assert_equals "" "$out" "a failed read must not print partial JSON"
  pass "bad arguments are usage errors and a failed snapshot prints nothing"
}

# read_root <dir>: a code root with this checkout's reader and the libraries it
# sources, and no fm-fleet-snapshot.sh yet.
read_root() {
  mkdir -p "$1/bin"
  cp "$ROOT"/bin/fm-topic-board-read.sh "$ROOT"/bin/myshape-lib.sh "$ROOT"/bin/fm-board-lib.sh \
    "$ROOT"/bin/fm-primary-scope-lib.sh "$ROOT"/bin/fm-secondmate-registry-lib.sh "$ROOT"/bin/fm-tasks-axi-lib.sh "$1/bin/"
}

# A Firstmate whose fm-fleet-snapshot.sh lacks the fork's archived-blocker fix
# (upstream's main) counts a blocker moved to the Done archive as unresolved.
# The reader refuses to report on it: exit 4 and one line naming the gap, found
# from the script's text alone, without running it or writing anything.
test_a_snapshot_without_the_archive_fix_is_exit_4() {
  local home root out rc=0 ran="$TMP_ROOT/gap-snapshot-ran" line
  home=$(tb_make_home read-gap)
  write_fleet "$home"
  root="$TMP_ROOT/read-gap-root"
  read_root "$root"
  printf '#!/usr/bin/env bash\n: > %q\nexec %q "$@"\n' "$ran" "$ROOT/bin/fm-fleet-snapshot.sh" \
    > "$root/bin/fm-fleet-snapshot.sh"
  chmod +x "$root/bin/fm-fleet-snapshot.sh"
  line="這個 home 的 first mate 缺少封存 blocker 的修正：$(cd "$root/bin" && pwd)/fm-fleet-snapshot.sh 會把已搬進 Done 封存的 blocker 當成沒完成，項目會看起來卡住，所以先不回報。把 fork 的這個修正（bin/fm-fleet-snapshot.sh 呼叫 bin/fm-backlog-archive-lib.sh 的 fm_backlog_archived_done_ids）移植到那個 code root，再更新。"
  ls -A "$home" > "$TMP_ROOT/gap-home-before"
  out=$(FM_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-topic-board-read.sh" 0 - 2>"$TMP_ROOT/gap-err") || rc=$?
  expect_code 4 "$rc" "a read on a snapshot without the archived-blocker fix"
  assert_equals "$line" "$(cat "$TMP_ROOT/gap-err")" "stderr must be exactly the one line naming the gap"
  assert_equals "" "$out" "a read that cannot report must print no report"
  assert_absent "$ran" "the check must not run the snapshot"
  assert_equals "$(cat "$TMP_ROOT/gap-home-before")" "$(ls -A "$home")" "the check must write nothing in the home"
  expect_code 2 "$(tb_code "$home" "$root/bin/fm-topic-board-read.sh" 0 nothex)" \
    "a malformed cursor is still a usage error on a home that cannot report"
  printf '#!/usr/bin/env bash\n# fm_backlog_archived_done_ids\nexec %q "$@"\n' "$ROOT/bin/fm-fleet-snapshot.sh" \
    > "$root/bin/fm-fleet-snapshot.sh"
  out=$(FM_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-topic-board-read.sh" 0 -) ||
    fail "a read on a snapshot with the fix must succeed"
  assert_equals '1' "$(jq -r .schema <<< "$out")" "with the fix in place the reader reports again"
  pass "a snapshot without the archived-blocker fix is exit 4 with one line, found without running it"
}

test_a_spawn_seeded_worker_is_unstarted() {
  local home root
  home=$(tb_make_home read-unstarted)
  write_fleet "$home"
  root="$TMP_ROOT/read-unstarted-root"
  read_root "$root"
  tb_seed_unstarted "$root" run-a
  assert_equals 'run-a|working|true' \
    "$(FM_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-topic-board-read.sh" 0 - |
      jq -r '.tasks[] | "\(.id)|\(.state)|\(.unstarted)"')" \
    "a worker still on fm-spawn's busy seed has not started"
  pass "a worker whose harness never took its first turn is reported as unstarted"
}

# A captain-deferred hold with no date is the board's "deferred" bucket, not a
# dated hold missing its date, which the board cannot read. Only newer snapshots
# say "deferred", so a stand-in marks one hold that way in this one's output.
test_a_deferred_hold_reaches_the_board_as_deferred() {
  local home root out
  home=$(tb_make_home read-deferred)
  write_fleet "$home"
  root="$TMP_ROOT/read-deferred-root"
  read_root "$root"
  # The stand-in has the archived-blocker fix's marker, so the reader runs it.
  {
    printf '#!/usr/bin/env bash\n# fm_backlog_archived_done_ids\nset -o pipefail\n'
    printf '%q "$@" | jq %q\n' "$ROOT/bin/fm-fleet-snapshot.sh" \
      'walk(if type == "object" and .id? == "live-hold" and has("hold_bucket") then .hold_bucket = "deferred" else . end)'
  } > "$root/bin/fm-fleet-snapshot.sh"
  chmod +x "$root/bin/fm-fleet-snapshot.sh"
  out=$(FM_ROOT_OVERRIDE="$root" BOARD_READ="$root/bin/fm-topic-board-read.sh" read_board "$home" 0 -) ||
    fail "read with a deferred hold failed"
  assert_equals 'deferred|null' \
    "$(printf '%s' "$out" | jq -r '.holds[] | select(.id == "live-hold") | "\(.hold_bucket)|\(.hold_until)"')" \
    "a captain-deferred hold with no date must reach the board as deferred"
  pass "a deferred hold reaches the board as deferred"
}

# A Done archive that is there but cannot be read, with a snapshot that stops
# on it (the patched copy): the report still comes, the same as from a snapshot
# that treats such an archive as empty. An item or a captain hold that waits on
# an archived id is reported as waiting on it, and the closed decisions are left
# out. The home's own tags, questions and secondmates are read as ever.
test_an_unreadable_archive_does_not_stop_the_report() {
  local home root kind out reports="$TMP_ROOT/locked"
  home=$(tb_make_home read-locked)
  write_fleet "$home"
  tb_write_registry "$home" "$(tb_make_secondmate_home read-locked-sm sm1)"
  printf '# Report\n' > "$home/data/run-a/report.md"
  sed 's/^- \[ \] queued - Plain queued /&blocked-by: fin1 /; s/^- \[ \] live-hold - Live call /&blocked-by: fin1 /' \
    "$home/data/backlog.md" > "$home/data/backlog.new"
  mv "$home/data/backlog.new" "$home/data/backlog.md"
  printf 'backend = "markdown"\n[markdown]\narchive = "data/old-done.md"\n' > "$home/.tasks.toml"
  printf -- '- [x] fin1 - Finished (repo: sample) (kind: ship)\n' > "$home/data/old-done.md"
  root="$TMP_ROOT/read-locked-root"
  mkdir -p "$root/bin" "$reports/tmp"
  for kind in "$ROOT"/bin/*; do ln -s "$kind" "$root/bin/${kind##*/}"; done
  "$ROOT/fm-board/test/stopping-snapshot.sh" "$ROOT/bin/fm-fleet-snapshot.sh" > "$reports/snapshot" ||
    fail "the stopping snapshot could not be made"
  chmod +x "$reports/snapshot"
  mv -f "$reports/snapshot" "$root/bin/fm-fleet-snapshot.sh"

  chmod 000 "$home/data/old-done.md"
  if head -c 1 "$home/data/old-done.md" >/dev/null 2>&1; then
    pass "skip: this user (root) reads a file of mode 000, so no archive is unreadable here"
    return 0
  fi
  expect_code 1 "$(tb_code "$home" "$root/bin/fm-fleet-snapshot.sh" --json)" "the patched snapshot on this home"
  for kind in empty stops; do
    BOARD_READ="$ROOT/bin/fm-topic-board-read.sh"
    [ "$kind" = empty ] || BOARD_READ="$root/bin/fm-topic-board-read.sh"
    TMPDIR="$reports/tmp" read_board "$home" --closed-since 0 - 0 - > "$reports/$kind" 2> "$reports/$kind.err" ||
      fail "the read failed on an unreadable archive ($kind): $(cat "$reports/$kind.err")"
    assert_equals "" "$(cat "$reports/$kind.err")" "an unreadable archive must not write to stderr ($kind)"
    out=$(cat "$reports/$kind")
    assert_equals 'live-hold=fin1 dated-hold= plain-hold= queued=fin1 handed= ' \
      "$(jq -r '.queued[] | "\(.id)=\(.blockers | join(","))"' <<< "$out" | tr '\n' ' ')" \
      "queued[] must name the archived id an item waits on, as not done ($kind)"
    assert_equals 'live-hold=blocked:fin1 dated-hold=dated:' \
      "$(jq -r '[.holds[] | "\(.id)=\(.hold_bucket):\(.unresolved_blocker_ids | join(","))"] | join(" ")' <<< "$out")" \
      "a captain hold that waits on an archived id must be blocked ($kind)"
    assert_equals 'false false' "$(jq -r '"\(has("closed_holds")) \(has("closed_cursor"))"' <<< "$out")" \
      "closed decisions must be left out, never reported as none ($kind)"
    assert_equals 'run-a|["run-a"]|["live-hold"]|sm1 far1|default' \
      "$(jq -r '"\([.tasks[].id] | join(" "))|\(.topics | keys | tojson)|\(.topic_asks | keys | tojson)|\([.secondmates[].id] | join(" "))|\([.status_decisions[].key] | join(" "))"' <<< "$out")" \
      "everything else the home has must be reported ($kind)"
    assert_equals "" "$(ls -A "$reports/tmp")" "the read must leave no temporary file ($kind)"
  done
  BOARD_READ="$ROOT/bin/fm-topic-board-read.sh"
  chmod 600 "$home/data/old-done.md"
  assert_equals "$(jq -S . "$reports/empty")" "$(jq -S . "$reports/stops")" "both kinds must give the same report"
  out=$(read_board "$home" --closed-since 0 - 0 -) || fail "the read failed on a readable archive"
  assert_equals '0 live delta' \
    "$(jq -r '"\([.queued[].blockers[]] | length) \(.holds[0].hold_bucket) \(.closed_cursor.status)"' <<< "$out")" \
    "a readable archive must resolve its ids and give its cursor as before"
  # What waits on the archive is set aside; the rest must not differ in anything.
  assert_equals "$(jq -S 'del(.closed_holds, .closed_cursor, .queued[].blockers, .holds[].unresolved_blocker_ids, .holds[].hold_bucket)' <<< "$out")" \
    "$(jq -S 'del(.queued[].blockers, .holds[].unresolved_blocker_ids, .holds[].hold_bucket)' "$reports/stops")" \
    "only the blockers, the bucket and the closed decisions may differ from the report with a readable archive"
  pass "an unreadable Done archive leaves out the closed decisions and nothing else"
}

# bash 3.2 (the /bin/bash of macOS) reads the bytes of a non-ASCII character
# that directly follows "$name" as part of the name, and then fails on an
# unbound variable. Linux cannot show that failure, so the shape is checked.
# The board's own two scripts have the same check in myshape/test/stage-1-topic.sh.
test_variables_are_braced_before_wide_characters() {
  local hits file
  for file in fm-topic-board-read.sh fm-board-lib.sh; do
    hits=$(LC_ALL=C grep -nE '\$[A-Za-z_][A-Za-z0-9_]*[^ -~]' "$ROOT/bin/$file" || true)
    assert_equals "" "$hits" "$file: write \${name} when a non-ASCII character follows the variable"
  done
  pass "no variable is directly followed by a non-ASCII character"
}

fm_test_run test_first_read_reports_the_whole_home test_ledger_delta_and_continuity \
  test_a_very_large_ledger_can_be_read test_large_ledger_is_read_in_bounded_pieces \
  test_secondmates_and_in_home test_usage_and_failure \
  test_a_snapshot_without_the_archive_fix_is_exit_4 \
  test_a_spawn_seeded_worker_is_unstarted \
  test_a_deferred_hold_reaches_the_board_as_deferred test_an_unreadable_archive_does_not_stop_the_report \
  test_variables_are_braced_before_wide_characters
