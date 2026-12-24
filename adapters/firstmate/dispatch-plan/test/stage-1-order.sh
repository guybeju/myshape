#!/usr/bin/env bash
# Behavior of fm-dispatch-plan.sh order against the real fm-fleet-snapshot.sh and a
# fixture backlog.
set -u

# shellcheck source=tests/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tests/lib.sh"
# shellcheck source=myshape/test/kit/helpers.sh
. "$ROOT/myshape/test/kit/helpers.sh"

command -v jq >/dev/null 2>&1 || { echo "skip: jq not found"; exit 0; }
TMP_ROOT=$(fm_test_tmproot dispatch-plan-stage-1-order)
# shellcheck source=dispatch-plan/test/helpers.sh
. "$ROOT/dispatch-plan/test/helpers.sh"

# Queued items, in backlog order:
#   n1 (t2/normal)  h1 (billing/high)  h2 (billing/high)  u1 (untagged)
#   p1 (idea, a leftover proposal in no queue yet, so ranked as untagged)
#   l1 (parked/later, not held)
#   l2 (parked/later, held by the board)  r1 (billing/high, held by the board)
#   a1 (gone/archived, not held)       o1 (billing/high, held by something else)
#   b1 (billing/high, blocked by n1)   c1 (billing/high, a captain hold)
#   d1 (untagged, a captain decision that was answered and released)
write_backlog() {
  local home=$1
  cat > "$home/data/backlog.md" <<'EOF'
## In flight
- [ ] running - Already running (repo: sample) (kind: ship) (since 2026-07-07)

## Queued
- [ ] n1 - Normal one (repo: sample) (kind: ship)
- [ ] h1 - High one (repo: sample) (kind: ship)
- [ ] h2 - High two (repo: sample) (kind: ship)
- [ ] u1 - Untagged (repo: sample) (kind: ship)
- [ ] p1 - Proposed topic item (repo: sample) (kind: ship)
- [ ] l1 - Later not held (repo: sample) (kind: ship)
- [ ] l2 - Later held (repo: sample) (kind: ship) (hold: 看板佇列：議題 parked 在暫緩)
- [ ] r1 - Release me (repo: sample) (kind: ship) (hold: 看板佇列：議題 billing 在待辦)
- [ ] a1 - Archived not held (repo: sample) (kind: ship)
- [ ] o1 - Other hold (repo: sample) (kind: ship) (hold: waiting for a vendor)
- [ ] b1 - Blocked blocked-by: n1 (repo: sample) (kind: ship)
- [ ] c1 - Captain call (repo: sample) (kind: captain) (hold: choose a route) (hold-kind: captain)
  Captain hold set: 2026-07-20T00:00:00Z
- [ ] d1 - Decided call (repo: sample) (kind: captain)

## Done
EOF
}

write_tags() {
  local home=$1 pair
  for pair in n1:t2 h1:billing h2:old-billing l1:parked l2:parked r1:billing a1:gone \
    o1:billing b1:billing c1:billing running:parked; do
    mkdir -p "$home/data/${pair%%:*}"
    printf '%s 2026-07-01T00:00:00Z\n' "${pair##*:}" > "$home/data/${pair%%:*}/topic"
  done
  # A task tagged with a leftover proposal, not yet in any queue, ranks as untagged.
  mkdir -p "$home/data/p1"
  printf 'idea 2026-07-01T00:00:00Z\n' > "$home/data/p1/topic"
}

test_sections() {
  local home out
  home=$(tb_make_home order)
  tb_write_topics "$home"
  write_backlog "$home"
  write_tags "$home"
  out=$(tb_run "$home" "$PLAN" order)
  assert_equals "h1 h2 r1 n1 u1 p1 d1 " "$(section "$out" "可派：")" \
    "dispatch order must be high, normal, then untagged, in backlog order within a topic"
  assert_equals "l1 a1 " "$(section "$out" "該 hold：")" "items of parked or archived topics must be listed to hold"
  assert_equals "r1 " "$(section "$out" "該解除：")" "a board hold on a non-parked topic must be listed to release"
  assert_equals "l2 " "$(section "$out" "停著：")" "a board hold on a parked topic must be listed as parked"
  assert_contains "$out" 'bin/fm-tasks-axi.sh hold l1 --reason "看板佇列：議題 parked 在暫緩"' \
    "the hold line must carry the command to run"
  assert_contains "$out" 'bin/fm-tasks-axi.sh hold a1 --reason "看板佇列：議題 gone 在封存"' \
    "an archived topic must say so in the hold reason"
  assert_contains "$out" "bin/fm-tasks-axi.sh unhold r1" "the release line must carry the command to run"
  printf '%s\n' "$out" | awk '/^可派：/ { on = 1; next } /^[^ ]/ { on = 0 } on' | grep '^  r1	' | grep -q '先照「該解除」解除' ||
    fail "a dispatchable item still under the board's hold must say so"
  printf '%s\n' "$out" | awk '/^可派：/ { on = 1; next } /^[^ ]/ { on = 0 } on' | grep '^  h1	' | grep -q '解除' &&
    fail "an item that is not held must not be marked as held"
  printf '%s\n' "$out" | grep '^  d1	' | grep -q '決定事項' ||
    fail "a released captain decision must be marked as a decision, not as work to dispatch"
  printf '%s\n' "$out" | grep '^  u1	' | grep -q '決定事項' &&
    fail "ordinary work must not be marked as a decision"
  assert_contains "$out" "$(printf 'h1\t帳務重構\t高')" "lines must show the topic name and queue"
  assert_not_contains "$out" "running" "in-flight items must never be listed"
  assert_not_contains "$(section "$out" "可派：")" "o1" "an item held by something else must not be dispatchable"
  assert_not_contains "$(section "$out" "可派：")" "b1" "a blocked item must not be dispatchable"
  assert_not_contains "$(section "$out" "可派：")" "c1" "a captain hold must not be dispatchable"
  assert_equals "o1 b1 c1 " "$(section "$out" "先不派：")" \
    "every queued item in none of the four sections must be listed under 先不派, in backlog order"
  assert_contains "$out" "$(printf 'o1\t帳務重構\t高\t← 被看板以外的 hold 擋著')" "an item held by something else must say so"
  assert_contains "$out" "$(printf 'b1\t帳務重構\t高\t← 等 n1 完成')" "a blocked item must name the unfinished item it waits on"
  assert_contains "$out" "$(printf 'c1\t帳務重構\t高\t← 等使用者決定（captain hold）')" "a captain hold must say it waits on the captain"
  assert_equals "可派： 該 hold： 該解除： 停著： 先不派： " "$(printf '%s\n' "$out" | grep -v '^  ' | tr '\n' ' ')" \
    "the four sections must keep their order, with 先不派 right after them"
  pass "order prints dispatchable, to-hold, to-release, parked, and not-dispatched sections"
}

# write_items <home> <json>: the board's data/myshape/todos.json with these items.
write_items() {
  mkdir -p "$1/data/myshape"
  jq -n --argjson items "$2" '{v: 1, items: $items, marks: {}}' > "$1/data/myshape/todos.json"
}

test_lists_hands_on_items_waiting_for_a_check() {
  local home out item
  home=$(tb_make_home order-todo)
  tb_write_topics "$home"
  write_backlog "$home"
  write_tags "$home"
  out=$(tb_run "$home" "$PLAN" order)
  assert_not_contains "$out" "等你驗證" "the section must be absent while nothing waits for a check"
  item='{title: "T", action: "x", guidance: "", commands: [], reason: null, at: "t", by: "firstmate", ref: "", captain_closes: false, created_at: "t"}'
  write_items "$home" "$(jq -cn "{td1: ($item + {topic: \"billing\", state: \"claimed\"}),
    td2: ($item + {topic: \"billing\", state: \"rejected\", reason: \"r\"}),
    td3: ($item + {topic: null, state: \"claimed\"}), td4: ($item + {topic: \"billing\", state: \"open\"})}")"
  # A mark topics.json still publishes is not an item: only the board's file is read.
  jq '.todos = {gone: {state: "claimed", at: "t"}}' "$home/data/topics.json" > "$home/data/topics.json.new"
  mv "$home/data/topics.json.new" "$home/data/topics.json"
  out=$(tb_run "$home" "$PLAN" order)
  assert_equals "td1 td3 " "$(section "$out" "等你驗證：")" \
    "every item the captain says is done waits for a check, and nothing else"
  assert_contains "$out" "$(printf 'td1\t帳務重構\t高\t← 使用者說做完了；驗證後跑 bin/myshape.sh todo done td1，沒成功就跑 bin/myshape.sh todo failed td1 --reason <一行>')" \
    "the line must carry the topic, its queue and both commands"
  assert_contains "$out" "$(printf 'td3\t（未分類）\t-\t')" "an item with no topic must still be listed"
  assert_not_contains "$(section "$out" "可派：")" "td" "a hands-on item is never dispatchable"
  printf 'not json' > "$home/data/myshape/todos.json"
  out=$(tb_run "$home" "$PLAN" order) || fail "order failed on an unreadable item file"
  assert_not_contains "$out" "等你驗證" "an unreadable item file lists nothing to check"
  pass "order lists the board's hands-on items the captain says are done"
}

test_falls_open_without_a_usable_topic_file() {
  local home out
  home=$(tb_make_home order-nofile)
  write_backlog "$home"
  write_tags "$home"
  out=$(tb_run "$home" "$PLAN" order) || fail "order failed without a topic file"
  assert_contains "$out" "還沒有議題檔" "order did not explain the missing topic file"
  assert_equals "n1 h1 h2 u1 p1 l1 a1 d1 " "$(section "$out" "可派：")" \
    "without a topic file every unheld, unblocked item is dispatchable in backlog order"
  assert_equals "" "$(section "$out" "該 hold：")" "without a topic file nothing may be listed to hold"
  assert_equals "" "$(section "$out" "該解除：")" "without a topic file nothing may be listed to release"
  assert_equals "l2 r1 " "$(section "$out" "停著：")" "items the board held earlier must stay visible without a topic file"
  assert_equals "o1 b1 c1 " "$(section "$out" "先不派：")" "without a topic file held and blocked items must still be listed"
  printf 'not json' > "$home/data/topics.json"
  out=$(tb_run "$home" "$PLAN" order) || fail "order failed on an unreadable topic file"
  assert_contains "$out" "讀不懂" "order did not explain the unreadable topic file"
  assert_equals "" "$(section "$out" "該 hold：")" "an unreadable topic file must not produce holds"
  pass "order lets dispatch proceed when the topic file is missing or unreadable"
}

# An untagged queued item ranks under the topic its body's bare "topic: <id>"
# line names, the line first mate writes when it routes an item; a tag wins.
test_ranks_an_untagged_item_by_its_topic_line() {
  local home out
  home=$(tb_make_home order-hint)
  tb_write_topics "$home"
  {
    printf '## In flight\n\n## Queued\n'
    printf -- '- [ ] n1 - Normal (repo: sample) (kind: ship)\n'
    printf -- '- [ ] u1 - Untagged (repo: sample) (kind: ship)\n'
    printf -- '- [ ] t1 - Routed (repo: sample) (kind: ship)\n  Some note.\n  topic: billing\n'
    printf -- '- [ ] t2 - Routed, tagged too (repo: sample) (kind: ship)\n  topic: billing\n'
    printf -- '- [ ] t3 - Routed to an alias (repo: sample) (kind: ship)\n  topic: old-billing\n'
    printf -- '- [ ] t4 - Routed to a parked topic (repo: sample) (kind: ship)\n  topic: parked\n'
    printf -- '- [ ] t5 - Not a bare line (repo: sample) (kind: ship)\n  topic: billing, later\n'
    printf '\n## Done\n'
  } > "$home/data/backlog.md"
  mkdir -p "$home/data/n1" "$home/data/t2"
  printf 't2 2026-07-01T00:00:00Z\n' > "$home/data/n1/topic"
  printf 't2 2026-07-01T00:00:00Z\n' > "$home/data/t2/topic"
  out=$(tb_run "$home" "$PLAN" order)
  assert_equals "t1 t3 n1 t2 u1 t5 " "$(section "$out" "可派：")" \
    "a topic line must rank an untagged item, follow a merged alias, and lose to a tag"
  assert_equals "t4 " "$(section "$out" "該 hold：")" "a topic line naming a parked topic must ask for a hold"
  assert_contains "$out" "$(printf 't1\t帳務重構\t高')" "the line must show the topic named by the body"
  pass "order ranks an untagged item by its topic line, and a tag wins"
}

# every_listed <output>: each task id listed under any section, one per line, sorted and unique.
every_listed() {
  printf '%s\n' "$1" | awk '/^  / { sub(/^  /, ""); split($0, cols, "\t"); print cols[1] }' | sort -u
}

# A blocker that is done counts as resolved after Done retention has moved it
# into the archive the backlog root's .tasks.toml names; a live record of the
# same id wins over an archived one, and an id found in neither stays open.
# Every queued item lands in a section, and those in none of the four are
# listed under 先不派 with why.
test_resolves_archived_blockers_and_lists_every_item() {
  local home out
  home=$(tb_make_home order-archive)
  tb_free_port > "$home/config/myshape-port"
  mkdir -p "$TMP_ROOT/user-home"
  tb_write_topics "$home"
  printf 'backend = "markdown"\n\n[markdown]\npath = "data/backlog.md"\narchive = "data/old-done.md"\n' \
    > "$home/.tasks.toml"
  cat > "$home/data/backlog.md" <<'EOF'
## In flight

## Queued
- [ ] g1 - Waits on one archived item blocked-by: fin1 (repo: sample) (kind: ship)
- [ ] g2 - Waits on two archived items blocked-by: fin1 blocked-by: fin2 (repo: sample) (kind: ship)
- [ ] w1 - Waits on queued work blocked-by: open1 (repo: sample) (kind: ship)
- [ ] open1 - Still queued (repo: sample) (kind: ship)
- [ ] z1 - Waits on a typo blocked-by: fni1 (repo: sample) (kind: ship)
- [ ] r1 - Waits on a reused id blocked-by: reused (repo: sample) (kind: ship)
- [ ] reused - Reused id, open again (repo: sample) (kind: ship) (hold: waiting for a vendor)
- [ ] q1 - Waits on an item archived unfinished blocked-by: prq (repo: sample) (kind: ship)
- [ ] d1 - Waits on an item in the unconfigured archive blocked-by: dflt (repo: sample) (kind: ship)
- [ ] c1 - Held and blocked blocked-by: open1 (repo: sample) (kind: captain) (hold: choose a route) (hold-kind: captain)

## Done
EOF
  cat > "$home/data/old-done.md" <<'EOF'

## Archived 2026-11-01T00:00:00Z
- [x] fin1 - Finished long ago (repo: sample) (kind: ship) (done 2026-10-01)
  A body line.
- [x] reused - An earlier item with this id (repo: sample) (kind: ship) (done 2026-10-01)

## Archived 2026-11-02T00:00:00Z
- [x] fin2 - Finished later (repo: sample) (kind: ship) (done 2026-10-02)
- [ ] prq - Pruned while queued (repo: sample) (kind: ship)
EOF
  printf '\n## Archived 2026-11-01T00:00:00Z\n- [x] dflt - Only in the default archive (repo: sample) (kind: ship)\n' \
    > "$home/data/done-archive.md"
  out=$(HOME="$TMP_ROOT/user-home" FM_HOME="$home" FM_ROOT_OVERRIDE="$ROOT" "$PLAN" order 2> "$TMP_ROOT/order-archive.err") ||
    fail "order failed on a home with an archive"
  assert_equals "" "$(cat "$TMP_ROOT/order-archive.err")" "order must not write to stderr"
  assert_equals "g1 g2 open1 " "$(section "$out" "可派：")" \
    "an item whose blockers are all done and archived must be dispatchable"
  assert_equals "w1 z1 r1 reused q1 d1 c1 " "$(section "$out" "先不派：")" \
    "every other queued item must be listed under 先不派"
  assert_contains "$out" "$(printf 'w1\t（未分類）\t-\t← 等 open1 完成')" "an unfinished blocker must be named"
  assert_contains "$out" "$(printf 'z1\t（未分類）\t-\t← 找不到它等的 fni1（不在 backlog，也不在封存檔）')" \
    "a blocker in neither the backlog nor the archive must be named as not found"
  assert_contains "$out" "$(printf 'r1\t（未分類）\t-\t← 等 reused 完成')" \
    "a blocker open in the backlog must stay open although an older item of its id is archived"
  assert_contains "$out" "$(printf 'q1\t（未分類）\t-\t← 找不到它等的 prq')" \
    "an item archived unfinished must not count as done"
  assert_contains "$out" "$(printf 'd1\t（未分類）\t-\t← 找不到它等的 dflt')" \
    "only the archive the backlog root configures may be read"
  assert_contains "$out" "$(printf 'c1\t（未分類）\t-\t← 等使用者決定（captain hold）；等 open1 完成')" \
    "an item held and blocked must give both reasons"
  assert_equals "$(sed -n 's/^- \[ \] \([^ ]*\) - .*/\1/p' "$home/data/backlog.md" | sort -u)" "$(every_listed "$out")" \
    "every queued item must be listed in some section"
  pass "order resolves archived blockers and lists every queued item with why"
}

# write_archive_home <name>: a home whose Done archive, data/old-done.md, holds
# the finished fin1, and whose queued items wait on it, on open work, on a typo
# and on nothing; prints it.
write_archive_home() {
  local home
  home=$(tb_make_home "$1")
  tb_write_topics "$home"
  printf 'backend = "markdown"\n\n[markdown]\npath = "data/backlog.md"\narchive = "data/old-done.md"\n' \
    > "$home/.tasks.toml"
  cat > "$home/data/backlog.md" <<'EOF'
## In flight

## Queued
- [ ] g1 - Waits on an archived item blocked-by: fin1 (repo: sample) (kind: ship)
- [ ] w1 - Waits on queued work blocked-by: open1 (repo: sample) (kind: ship)
- [ ] g2 - Waits on both blocked-by: fin1 blocked-by: open1 (repo: sample) (kind: ship)
- [ ] k1 - Waits on kept finished work blocked-by: kept (repo: sample) (kind: ship)
- [ ] c1 - Answered call that waits on an archived item blocked-by: fin1 (repo: sample) (kind: captain)
- [ ] l1 - Parked topic blocked-by: fin1 (repo: sample) (kind: ship)
  topic: parked
- [ ] open1 - Still queued (repo: sample) (kind: ship)

## Done
- [x] kept - Finished, not archived yet (repo: sample) (kind: ship) (done 2026-10-01)
EOF
  printf '\n## Archived 2026-11-01T00:00:00Z\n- [x] fin1 - Finished long ago (repo: sample) (kind: ship) (done 2026-10-01)\n' \
    > "$home/data/old-done.md"
  printf '%s\n' "$home"
}

# order_in <code-root> <home> [<arg>...]: order of <code-root> in <home> on the
# pinned host, its stderr in $TMP_ROOT/order-in.err and its temporary files in
# $TMP_ROOT/order-in-tmp.
order_in() {
  local root=$1 home=$2
  shift 2
  mkdir -p "$TMP_ROOT/order-in-tmp" "$TMP_ROOT/user-home"
  TMPDIR="$TMP_ROOT/order-in-tmp" HOME="$TMP_ROOT/user-home" FM_HOME="$home" FM_ROOT_OVERRIDE="$root" \
    dp_on_host "$root/bin/fm-dispatch-plan.sh" order "$@" 2> "$TMP_ROOT/order-in.err"
}

# lock_archive <file>: make <file> unreadable; returns 1 when this user reads
# it all the same, as root does.
lock_archive() {
  chmod 000 "$1"
  ! head -c 1 "$1" >/dev/null 2>&1
}

# A Done archive that is there but cannot be read: order names it, still lists
# every item, and says of one that waits on an id the backlog does not have
# that it cannot tell, whether the snapshot treats such an archive as empty
# (this checkout's) or stops on it (the patched copy). A readable and a
# missing archive read as before.
test_names_an_unreadable_archive_and_still_lists() {
  local home kind root out line
  dp_code_root "$TMP_ROOT/order-stops"
  "$ROOT/fm-board/test/stopping-snapshot.sh" "$ROOT/bin/fm-fleet-snapshot.sh" > "$TMP_ROOT/stopping-snapshot" ||
    fail "the stopping snapshot could not be made"
  chmod +x "$TMP_ROOT/stopping-snapshot"
  mv -f "$TMP_ROOT/stopping-snapshot" "$CODE/bin/fm-fleet-snapshot.sh"
  for kind in empty stops; do
    root=$ROOT
    [ "$kind" = empty ] || root=$CODE
    home=$(write_archive_home "order-locked-$kind")
    out=$(order_in "$root" "$home") || fail "order failed on a readable archive ($kind)"
    assert_equals "g1 k1 c1 open1 " "$(section "$out" "可派：")" "a readable archive must resolve its ids ($kind)"
    assert_not_contains "$out" "封存檔讀不到" "a readable archive must not be reported ($kind)"
    mv "$home/data/old-done.md" "$home/data/away.md"
    out=$(order_in "$root" "$home") || fail "order failed on a missing archive ($kind)"
    assert_not_contains "$out" "封存檔讀不到" "a missing archive is normal ($kind)"
    assert_contains "$out" "$(printf 'g1\t（未分類）\t-\t← 找不到它等的 fin1（不在 backlog，也不在封存檔）')" \
      "with no archive an unknown blocker is not found ($kind)"
    mv "$home/data/away.md" "$home/data/old-done.md"

    lock_archive "$home/data/old-done.md" || {
      chmod 600 "$home/data/old-done.md"
      pass "skip: this user (root) reads a file of mode 000, so no archive is unreadable here"
      return 0
    }
    if [ "$kind" = stops ]; then
      expect_code 1 "$(tb_code "$home" "$root/bin/fm-fleet-snapshot.sh" --json)" "the patched snapshot on this home"
    fi
    out=$(order_in "$root" "$home") || fail "order failed on an unreadable archive ($kind)"
    assert_equals "" "$(cat "$TMP_ROOT/order-in.err")" "an unreadable archive must not write to stderr ($kind)"
    line="封存檔讀不到：$(cd "$home" && pwd -P)/data/old-done.md；等的項目不在 backlog 裡就無法確認做完了沒有，先不派。"
    assert_equals "$line" "$(printf '%s\n' "$out" | head -n 1)" "the first line must name the archive ($kind)"
    assert_equals "$line 可派： 該 hold： 該解除： 停著： 先不派： " "$(printf '%s\n' "$out" | grep -v '^  ' | tr '\n' ' ')" \
      "the sections must stay as they are ($kind)"
    assert_equals "k1 open1 " "$(section "$out" "可派：")" \
      "only an item with no blocker the backlog leaves open or unknown may be dispatched ($kind)"
    assert_equals "l1 " "$(section "$out" "該 hold：")" "a parked topic's item must still be listed to hold ($kind)"
    assert_equals "g1 w1 g2 c1 " "$(section "$out" "先不派：")" "every other item must be listed with why ($kind)"
    assert_contains "$out" "$(printf 'g1\t（未分類）\t-\t← 封存檔讀不到，無法確認它等的 fin1 做完了沒有')" \
      "an item that waits on an id only the archive may know must say it cannot be confirmed ($kind)"
    assert_contains "$out" "$(printf 'w1\t（未分類）\t-\t← 等 open1 完成')" \
      "a blocker open in the backlog must read as before ($kind)"
    assert_contains "$out" "$(printf 'g2\t（未分類）\t-\t← 等 open1 完成；封存檔讀不到，無法確認它等的 fin1 做完了沒有')" \
      "an item with both must give both reasons ($kind)"
    assert_not_contains "$out" "找不到它等的" "nobody could look, so nothing may be called not found ($kind)"

    out=$(order_in "$root" "$home" --tsv) || fail "order --tsv failed on an unreadable archive ($kind)"
    assert_equals "dispatch:k1 dispatch:open1 hold:l1 not-yet:g1 not-yet:w1 not-yet:g2 not-yet:c1 " \
      "$(printf '%s\n' "$out" | awk -F'\t' '{ printf "%s:%s ", $1, $2 }')" \
      "--tsv must list the items and nothing else, none that waits as dispatch ($kind)"
    assert_equals "9" "$(printf '%s\n' "$out" | awk -F'\t' '{ print NF }' | sort -u)" "--tsv must keep nine columns ($kind)"
    chmod 600 "$home/data/old-done.md"
    assert_equals "" "$(ls -A "$TMP_ROOT/order-in-tmp")" "order must leave no temporary file ($kind)"
  done
  pass "order names an archive it cannot read, lists every item, and confirms nothing from it"
}

# What a snapshot is given while the archive cannot be read: a private folder
# with the backlog's text and a fixed .tasks.toml, no archive, nothing else. A
# snapshot that fails there is an unreadable backlog as ever, and the folder is
# gone either way; only a file order did not make stays, with its folder. The
# backlog may be a symlink, as it may be without this.
test_gives_the_snapshot_a_private_copy_without_the_archive() {
  local home out seen="$TMP_ROOT/order-copy-seen"
  home=$(write_archive_home order-copy)
  mv "$home/data/backlog.md" "$home/kept-elsewhere.md"
  ln -s ../kept-elsewhere.md "$home/data/backlog.md"
  mkdir -p "$home/data/g1"
  printf 'billing 2026-07-01T00:00:00Z\n' > "$home/data/g1/topic"
  dp_code_root "$TMP_ROOT/order-copy-root"
  # Replacing the link, not writing through it.
  mv "$CODE/bin/fm-fleet-snapshot.sh" "$TMP_ROOT/order-copy-snapshot-link"
  cat > "$CODE/bin/fm-fleet-snapshot.sh" <<EOF
#!/usr/bin/env bash
cd "\$FM_DATA_OVERRIDE/.." || exit 9
{ ls -ld . | cut -c1-10; find . | LC_ALL=C sort; cat .tasks.toml; } > "$seen"
[ ! -L data/backlog.md ] && cmp -s data/backlog.md "$home/data/backlog.md" && echo same >> "$seen"
[ ! -e "$seen-leave" ] || echo mine > data/not-orders
exit 1
EOF
  chmod +x "$CODE/bin/fm-fleet-snapshot.sh"
  # A directory in the archive's place is there and cannot be read, for root too.
  mv "$home/data/old-done.md" "$home/data/away.md"
  mkdir "$home/data/old-done.md"
  out=$(order_in "$CODE" "$home") || fail "order must exit 0 when the snapshot fails on the copy"
  assert_equals "讀不到 backlog，照平常的方式派工。" "$out" "a snapshot that fails for another reason must read as before"
  assert_equals 'drwx------ . ./.tasks.toml ./data ./data/backlog.md backend = "markdown"  [markdown] archive = "data/no-archive.md" same ' \
    "$(tr '\n' ' ' < "$seen")" "the snapshot must see a private folder with only the backlog's text and its own settings"
  assert_equals "" "$(ls -A "$TMP_ROOT/order-in-tmp")" "a failed snapshot must leave no temporary file"
  : > "$TMP_ROOT/no-folder"
  out=$(TMPDIR="$TMP_ROOT/no-folder" FM_HOME="$home" FM_ROOT_OVERRIDE="$CODE" \
    dp_on_host "$CODE/bin/fm-dispatch-plan.sh" order) || fail "order must exit 0 without a temporary folder"
  assert_equals "讀不到 backlog，照平常的方式派工。" "$out" "with no temporary folder a failed snapshot must read as before"
  : > "$seen-leave"
  order_in "$CODE" "$home" >/dev/null || fail "order must exit 0 when its folder holds another file"
  assert_equals ". ./data ./data/not-orders " \
    "$(cd "$TMP_ROOT/order-in-tmp"/fm-dispatch-order.* && find . | LC_ALL=C sort | tr '\n' ' ')" \
    "order must remove its own two files and leave one it did not make"
  out=$(order_in "$ROOT" "$home") || fail "order failed with a symlinked backlog"
  assert_contains "$out" "$(printf 'g1\t帳務重構\t高\t← 封存檔讀不到，無法確認它等的 fin1 做完了沒有')" \
    "a symlinked backlog must still be listed, with the home's own topic tags"
  printf '[markdown]\narchive = "data/odd\033[31m\342\200\256.md"\n' > "$home/.tasks.toml"
  mkdir "$home/data/$(printf 'odd\033[31m\342\200\256.md')"
  out=$(order_in "$ROOT" "$home") || fail "order failed on an archive with control characters in its name"
  assert_contains "$(printf '%s\n' "$out" | head -n 1)" "/data/odd [31m .md；" \
    "the archive's name must lose its control and format characters"
  pass "order gives the snapshot a private copy of the backlog, and removes it"
}

test_falls_open_when_the_snapshot_fails() {
  local home root out
  home=$(tb_make_home order-nosnap)
  tb_write_topics "$home"
  root="$TMP_ROOT/order-root"
  order_root "$root" none
  printf '#!/usr/bin/env bash\nexit 1\n' > "$root/bin/fm-fleet-snapshot.sh"
  out=$(FM_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-dispatch-plan.sh" order) ||
    fail "order must exit 0 when the snapshot fails"
  assert_equals "讀不到 backlog，照平常的方式派工。" "$out" "order did not fall open on a failed snapshot"
  pass "order tells firstmate to dispatch as usual when the backlog cannot be read"
}

# order_root <dir> <offers>: a code root of order's own files whose
# fm-fleet-snapshot.sh logs its arguments to <dir>/snapshot.log and passes the
# real snapshot's --json report through. With <offers> label its argument
# parser has a --board-input case label; with comment it names --board-input
# only in a comment; with none it names it nowhere. That is all order's check
# of the snapshot reads.
order_root() {
  local root=$1 note="Offers the full report only." parser=""
  mkdir -p "$root/bin"
  cp "$ROOT"/bin/fm-dispatch-plan.sh "$ROOT"/bin/myshape-lib.sh "$ROOT"/bin/fm-primary-scope-lib.sh \
    "$ROOT"/bin/fm-secondmate-registry-lib.sh "$ROOT"/bin/fm-queue-source-lib.sh "$ROOT"/bin/fm-board-lib.sh \
    "$root/bin/"
  [ "$2" != comment ] || note="Offers --board-input, the board's cheaper read."
  [ "$2" != label ] || parser=$'case "$1" in\n  --board-input) ;;\nesac\n'
  printf '#!/usr/bin/env bash\n# %s\n%sprintf "%%s\\n" "$*" >> %q\nexec env -u FM_ROOT_OVERRIDE %q --json\n' \
    "$note" "$parser" "$root/snapshot.log" "$ROOT/bin/fm-fleet-snapshot.sh" > "$root/bin/fm-fleet-snapshot.sh"
  chmod +x "$root/bin/fm-fleet-snapshot.sh"
}

# asks <log>: "<--board-input calls> <--json calls>" in an order_root snapshot log.
asks() {
  printf '%s %s\n' "$(grep -cx -e --board-input "$1")" "$(grep -cx -e --json "$1")"
}

test_asks_for_board_input_when_the_snapshot_offers_it() {
  local home root offers out
  home=$(tb_make_home order-mode)
  tb_write_topics "$home"
  write_backlog "$home"
  write_tags "$home"
  for offers in label comment none; do
    root="$TMP_ROOT/order-mode-$offers"
    order_root "$root" "$offers"
    out=$(FM_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-dispatch-plan.sh" order) ||
      fail "order failed with a snapshot that offers board input: $offers"
    assert_equals "h1 h2 r1 n1 u1 p1 d1 " "$(section "$out" "可派：")" \
      "order must rank the same either way (offers board input: $offers)"
  done
  assert_equals "1 0" "$(asks "$TMP_ROOT/order-mode-label/snapshot.log")" \
    "order must ask a snapshot whose parser offers --board-input for it, and not for --json"
  assert_equals "0 1" "$(asks "$TMP_ROOT/order-mode-comment/snapshot.log")" \
    "order must ask a snapshot that names --board-input only in a comment for --json"
  assert_equals "0 1" "$(asks "$TMP_ROOT/order-mode-none/snapshot.log")" \
    "order must ask a snapshot without --board-input for --json"
  pass "order reads the backlog through --board-input when the snapshot's parser offers it, else --json"
}

# order --hashtag keeps every heading and only the lines whose topic carries
# the hashtag in the board's hashtags.json; a merged topic's count for the
# topic it went into. A secondmate home, whose queues may be a copy without
# hashtags, refuses it.
test_lists_only_a_hashtag_when_asked() {
  local home out sm rc=0
  home=$(tb_make_home order-tag)
  tb_write_topics "$home"
  write_backlog "$home"
  write_tags "$home"
  mkdir -p "$home/data/myshape"
  printf '%s\n' '{"v":1,"hashtags":{"AI_INFRA":{"key":"ai_infra"},"OTHER":{"key":"other"}},
    "topics":{"old-billing":["AI_INFRA"],"parked":["AI_INFRA"],"t2":["OTHER"]},"views":{},"settings":{}}' \
    > "$home/data/myshape/hashtags.json"
  out=$(tb_run "$home" "$PLAN" order --hashtag ＡＩ_infra) || fail "order --hashtag failed"
  assert_contains "$out" "只列議題貼著 #ＡＩ_infra 的項目。" "the answer must say it is filtered"
  assert_equals "h1 h2 r1 " "$(section "$out" "可派：")" "only items of topics with the hashtag may be listed to dispatch"
  assert_equals "l1 " "$(section "$out" "該 hold：")" "a parked topic with the hashtag must still be listed to hold"
  assert_equals "l2 " "$(section "$out" "停著：")" "a held item of a topic with the hashtag must be listed as parked"
  assert_equals "o1 b1 c1 " "$(section "$out" "先不派：")" "the items not dispatched must be filtered too"
  assert_equals "" "$(printf '%s\n' "$out" | grep -E '^  (n1|u1|p1|d1|a1)	' || true)" \
    "an item of a topic without the hashtag must not be listed"
  assert_equals "只列議題貼著 #ＡＩ_infra 的項目。 可派： 該 hold： 該解除： 停著： 先不派： " \
    "$(printf '%s\n' "$out" | grep -v '^  ' | tr '\n' ' ')" "every heading must stay"
  out=$(tb_run "$home" "$PLAN" order --hashtag NONE) || fail "order --hashtag with an unknown name failed"
  assert_equals "" "$(printf '%s\n' "$out" | grep '^  ' || true)" "an unknown hashtag lists no line"
  expect_code 2 "$(tb_code "$home" "$PLAN" order --hashtag)" "order --hashtag without a name"
  expect_code 2 "$(tb_code "$home" "$PLAN" order extra)" "order with another argument"
  sm=$(tb_make_secondmate_home order-tag-sm sm1)
  out=$(tb_run "$sm" "$PLAN" order --hashtag AI_INFRA 2>&1) || rc=$?
  expect_code 1 "$rc" "order --hashtag in a secondmate home"
  assert_contains "$out" "只在主 home 用" "the refusal must say where it runs"
  pass "order --hashtag lists only the lines of topics with the hashtag, in the main home"
}

# headings <output>: every line that is not an item line, joined by spaces.
headings() {
  printf '%s\n' "$1" | grep -v '^  ' | tr '\n' ' '
}

# While rule-v1 says this machine waits, the work that would be dispatched is
# listed under 等機器 after one line naming why; an answered decision stays
# under 可派, and the other sections do not change. A machine with room adds
# nothing.
test_waits_for_the_machine() {
  local home out busy
  home=$(tb_make_home order-busy)
  tb_write_topics "$home"
  write_backlog "$home"
  write_tags "$home"
  dp_host 9.19 3.00 50 102400 4
  out=$(tb_run "$home" "$PLAN" order 2> "$TMP_ROOT/order-busy.err") || fail "order failed on a busy machine"
  assert_equals "" "$(cat "$TMP_ROOT/order-busy.err")" "order on a busy machine must not write to stderr"
  busy="這台機器先等（rule-v1：cpu: 1 分鐘負載 9.19，4 核心）；「等機器」的項目先不派，下一輪再看；captain 明講要做的照派。"
  assert_equals "$busy 可派： 等機器： 該 hold： 該解除： 停著： 先不派： " "$(headings "$out")" \
    "the line naming why must come first and 等機器 right after 可派"
  assert_equals "d1 " "$(section "$out" "可派：")" "only an answered decision may stay dispatchable while the machine waits"
  assert_equals "h1 h2 r1 n1 u1 p1 " "$(section "$out" "等機器：")" "the work must wait for the machine, in dispatch order"
  printf '%s\n' "$out" | grep '^  r1	' | grep -q '先照「該解除」解除' ||
    fail "an item waiting for the machine and still under the board's hold must say so"
  assert_equals "l1 a1 " "$(section "$out" "該 hold：")" "the holds must not change while the machine waits"
  assert_equals "o1 b1 c1 " "$(section "$out" "先不派：")" "先不派 must not change while the machine waits"
  dp_host 1.00 15.00 50 102400 20
  out=$(tb_run "$home" "$PLAN" order)
  assert_not_contains "$out" "等機器" "a 5-minute load under 0.85 x cores must not hold anything"
  dp_host 1.00 17.00 50 102400 20
  out=$(tb_run "$home" "$PLAN" order)
  assert_contains "$out" "（rule-v1：cpu: 5 分鐘負載 17 ≥ 17（核心數 × 0.85））" "a 5-minute load at 0.85 x cores must wait"
  dp_host 0.10 0.10 9 102400 4
  out=$(tb_run "$home" "$PLAN" order)
  assert_contains "$out" "（rule-v1：memory: 可用 9%）" "memory under 10% free must wait"
  dp_host 0.10 0.10 50 5119 4
  out=$(tb_run "$home" "$PLAN" order)
  assert_contains "$out" "（rule-v1：disk: 剩 5119 MB）" "disk under 5120 MB must wait"
  dp_calm_host
  out=$(tb_run "$home" "$PLAN" order)
  assert_equals "可派： 該 hold： 該解除： 停著： 先不派： " "$(headings "$out")" "a machine with room must add no line"
  assert_equals "h1 h2 r1 n1 u1 p1 d1 " "$(section "$out" "可派：")" "a machine with room must dispatch as before"
  pass "order lists the work under 等機器 while rule-v1 says this machine waits"
}

# When the machine's signals cannot be read, order says so in one line and
# dispatches as before: unknown never holds anything.
test_falls_open_when_the_machine_is_unknown() {
  local home root out
  home=$(tb_make_home order-unknown)
  tb_write_topics "$home"
  write_backlog "$home"
  write_tags "$home"
  dp_host 0.10 0.10 - 102400 4
  out=$(tb_run "$home" "$PLAN" order) || fail "order failed without a memory reading"
  dp_calm_host
  assert_equals "看不出這台機器能不能再加（rule-v1：缺少必要訊號：mem_free_pct）；照「可派」派。 可派： 該 hold： 該解除： 停著： 先不派： " \
    "$(headings "$out")" "an unreadable memory must say so in one line"
  assert_equals "h1 h2 r1 n1 u1 p1 d1 " "$(section "$out" "可派：")" "an unknown machine must dispatch as before"
  root="$TMP_ROOT/order-unknown-root"
  order_root "$root" none
  out=$(FM_HOME="$home" FM_ROOT_OVERRIDE="$root" "$root/bin/fm-dispatch-plan.sh" order) ||
    fail "order failed in a code root without fm-capacity.sh"
  assert_contains "$out" "看不出這台機器能不能再加（rule-v1：缺少必要訊號：load1、cores、mem_free_pct）；照「可派」派。" \
    "a code root without upstream's probes must say the machine is unknown"
  assert_equals "h1 h2 r1 n1 u1 p1 d1 " "$(section "$out" "可派：")" "without upstream's probes order must dispatch as before"
  pass "order dispatches as before, with one line, when the machine is unknown"
}

# order --tsv: the same items, one tab-separated line each, and no other line.
test_tsv_lists_the_items_for_a_program() {
  local home out
  home=$(tb_make_home order-tsv)
  tb_write_topics "$home"
  write_backlog "$home"
  write_tags "$home"
  out=$(tb_run "$home" "$PLAN" order --tsv) || fail "order --tsv failed"
  assert_equals "dispatch:h1 dispatch:h2 dispatch:r1 dispatch:n1 dispatch:u1 dispatch:p1 dispatch:d1 hold:l1 hold:a1 release:r1 parked:l2 not-yet:o1 not-yet:b1 not-yet:c1 " \
    "$(printf '%s\n' "$out" | awk -F'\t' '{ printf "%s:%s ", $1, $2 }')" "every section must be listed in order"
  assert_contains "$out" "$(printf 'dispatch\th1\tbilling\t帳務重構\thigh\t0\tsample\twork')" "a line must carry every column"
  assert_contains "$out" "$(printf 'dispatch\td1\t\t（未分類）\tnone\t0\tsample\tdecision')" "an answered decision must say so"
  assert_equals "9" "$(printf '%s\n' "$out" | awk -F'\t' '{ print NF }' | sort -u)" "every line must have nine columns"
  assert_equals "[]" "$(printf '%s\n' "$out" | awk -F'\t' '$2 == "h1" { print $9; exit }')" "an item with no needs line must need nothing"
  dp_host 9.19 9.19 50 102400 4
  out=$(tb_run "$home" "$PLAN" order --tsv)
  dp_calm_host
  assert_equals "dispatch:d1 machine-wait:h1 machine-wait:h2 " \
    "$(printf '%s\n' "$out" | awk -F'\t' 'NR <= 3 { printf "%s:%s ", $1, $2 }')" "a busy machine must list the work as machine-wait"
  expect_code 2 "$(tb_code "$home" "$PLAN" order --tsv extra)" "order --tsv with another argument"
  pass "order --tsv lists every item with its section for a program"
}

# order --tsv's ninth column: each "needs:" body line, one need per line, as
# labels only; a pin keeps its reason, bounded and without control or format
# characters; anything else is unreadable.
test_tsv_carries_the_needs_lines() {
  local home out long rlo zwsp
  home=$(tb_make_home order-needs)
  tb_write_topics "$home"
  long=$(printf '很長%.0s' $(seq 1 60))
  rlo=$(printf '\342\200\256')
  zwsp=$(printf '\342\200\213')
  cat > "$home/data/backlog.md" <<EOF
## In flight

## Queued
- [ ] m1 - Mac only (repo: sample) (kind: ship)
  needs: os=MacOS
  needs: tool=pnpm
  needs: project=other
  needs: login=gh
- [ ] p1 - Pinned (repo: sample) (kind: ship)
  needs: machine=pc（主 home 的看板）
- [ ] p2 - Pinned at length (repo: sample) (kind: ship)
  needs: machine=pc ($long)
- [ ] p3 - Pinned without a reason (repo: sample) (kind: ship)
  needs: machine=pc
- [ ] p4 - Pinned with format characters (repo: sample) (kind: ship)
  needs: machine=pc (主 home${rlo}的看板${zwsp}x)
- [ ] x1 - Unreadable needs (repo: sample) (kind: ship)
  needs: tool=/bin/rm
  needs: a gpu
  needs: os=linux and more

## Done
EOF
  out=$(tb_run "$home" "$PLAN" order --tsv) || fail "order --tsv failed"
  assert_equals '[{"kind":"os","value":"macos"},{"kind":"tool","value":"pnpm"},{"kind":"project","value":"other"},{"kind":"login","value":"gh"}]' \
    "$(printf '%s\n' "$out" | awk -F'\t' '$2 == "m1" { print $9 }')" "each needs line must be one need, os in lower case"
  assert_equals '[{"kind":"machine","value":"pc","reason":"主 home 的看板"}]' \
    "$(printf '%s\n' "$out" | awk -F'\t' '$2 == "p1" { print $9 }')" "a pin must keep its reason"
  assert_equals "80" "$(printf '%s\n' "$out" | awk -F'\t' '$2 == "p2" { print $9 }' | jq '.[0].reason | length')" \
    "a pin's reason must be cut at 80 characters"
  assert_equals '[{"kind":"machine","value":"pc","reason":null}]' \
    "$(printf '%s\n' "$out" | awk -F'\t' '$2 == "p3" { print $9 }')" "a pin without a reason must still pin"
  assert_equals '[{"kind":"machine","value":"pc","reason":"主 home 的看板 x"}]' \
    "$(printf '%s\n' "$out" | awk -F'\t' '$2 == "p4" { print $9 }')" \
    "a pin's reason must lose its format characters (U+202E, U+200B) like its control characters"
  assert_equals '[{"kind":"unreadable"},{"kind":"unreadable"},{"kind":"unreadable"}]' \
    "$(printf '%s\n' "$out" | awk -F'\t' '$2 == "x1" { print $9 }')" "a path, an unknown kind or extra words must be unreadable"
  assert_not_contains "$out" "/bin/rm" "no path may be carried"
  pass "order --tsv carries each item's needs lines as labels"
}

# A hold that is not a captain hold ends on its hold-until date, by this
# machine's local date as tasks-axi ready decides it; a captain hold does not.
# Nor does any hold on a row of kind captain: nobody has answered it yet.
# At any moment one of the two zones has another date than UTC: ahead of UTC,
# item today tells the local date from the UTC one; behind it, item utc does.
test_a_hold_ends_on_its_date() {
  local home out zone today utc ready held
  home=$(tb_make_home order-until)
  tb_write_topics "$home"
  mkdir -p "$home/data/later" "$home/data/board"
  printf 'parked 2026-07-01T00:00:00Z\n' | tee "$home/data/later/topic" > "$home/data/board/topic"
  for zone in UTC+12 UTC-14; do
    today=$(TZ=$zone date +%Y-%m-%d)
    utc=$(date -u +%Y-%m-%d)
    ready="past today utc" held="future"
    [[ ! "$utc" > "$today" ]] || ready="past today" held="utc future"
    cat > "$home/data/backlog.md" <<EOF
## In flight

## Queued
- [ ] past - Past (repo: sample) (kind: ship) (hold: vendor) (hold-kind: external) (hold-until: 2020-01-01)
- [ ] today - Today (repo: sample) (kind: ship) (hold: vendor) (hold-until: $today)
- [ ] utc - The UTC date (repo: sample) (kind: ship) (hold: vendor) (hold-until: $utc)
- [ ] future - Future (repo: sample) (kind: ship) (hold: vendor) (hold-until: 2999-01-01)
- [ ] undated - Undated (repo: sample) (kind: ship) (hold: vendor)
- [ ] odd - Unreadable (repo: sample) (kind: ship) (hold: vendor) (hold-until: 1 soon)
- [ ] call - Captain (repo: sample) (kind: captain) (hold: choose) (hold-kind: captain) (hold-until: 2020-01-01)
- [ ] unkeyed - Captain row held without a hold kind (repo: sample) (kind: captain) (hold: choose) (hold-until: 2020-01-01)
- [ ] later - Parked topic (repo: sample) (kind: ship) (hold: vendor) (hold-until: 2020-01-01)
- [ ] board - Board hold (repo: sample) (kind: ship) (hold: 看板佇列：議題 parked 在暫緩) (hold-until: 2020-01-01)

## Done
EOF
    out=$(TZ=$zone tb_run "$home" "$PLAN" order) || fail "order failed on dated holds"
    assert_equals "$ready " "$(section "$out" "可派：")" "a hold whose date has come must not hold ($zone)"
    assert_equals "$held undated odd call unkeyed " "$(section "$out" "先不派：")" "every other hold must still hold ($zone)"
    assert_equals "later " "$(section "$out" "該 hold：")" "an ended hold on a parked topic must be listed to hold"
    assert_equals "board " "$(section "$out" "停著：")" "the board's own hold must not end on a date"
    assert_contains "$out" "$(printf 'call\t（未分類）\t-\t← 等使用者決定（captain hold）')" \
      "a captain hold past its date must still wait on the captain"
    assert_contains "$out" "$(printf 'unkeyed\t（未分類）\t-\t← 被看板以外的 hold 擋著')" \
      "a captain row held without a hold kind must say what holds it, not that it was answered"
    out=$(TZ=$zone tb_run "$home" "$PLAN" order --tsv)
    # shellcheck disable=SC2086 # each id in the two lists is one word.
    assert_equals "$(printf 'dispatch:%s ' $ready)hold:later parked:board $(printf 'not-yet:%s ' $held)not-yet:undated not-yet:odd not-yet:call not-yet:unkeyed " \
      "$(printf '%s\n' "$out" | awk -F'\t' '{ printf "%s:%s ", $1, $2 }')" "--tsv must place them the same way ($zone)"
  done
  pass "order ends a dated hold on its local date, and never a captain hold"
}

fm_test_run test_sections test_a_hold_ends_on_its_date test_lists_hands_on_items_waiting_for_a_check test_lists_only_a_hashtag_when_asked \
  test_falls_open_without_a_usable_topic_file test_ranks_an_untagged_item_by_its_topic_line \
  test_resolves_archived_blockers_and_lists_every_item \
  test_names_an_unreadable_archive_and_still_lists test_gives_the_snapshot_a_private_copy_without_the_archive \
  test_falls_open_when_the_snapshot_fails test_asks_for_board_input_when_the_snapshot_offers_it \
  test_waits_for_the_machine test_falls_open_when_the_machine_is_unknown test_tsv_lists_the_items_for_a_program \
  test_tsv_carries_the_needs_lines
