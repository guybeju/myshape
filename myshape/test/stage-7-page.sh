#!/usr/bin/env bash
# The page in a real browser with an aggregator on the other side (AT10 of the
# board-interface test plan, as it stands for B4): a headless Firefox walks
# the page of a board-only root whose other side is stub-plain, bound outside
# the root and confirmed on the page (on a PC's width), of a root with nothing
# on the other side (on a phone's width), and of a board opened by its remote
# name through a stand-in for tailscale serve (stage-7-page.mjs); then the page
# of a board fed by stub-plain with metrics at 390 and 1300 px in light and in
# dark (stage-7-layout.mjs). All run in the hardened environment of
# stage-7-standalone.sh.
# shellcheck disable=SC2016 # jq filters are literal text.
set -u

# shellcheck source=myshape/test/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"
# shellcheck source=myshape/test/kit/helpers.sh
. "$ROOT/myshape/test/kit/helpers.sh"
# shellcheck source=myshape/test/standalone-lib.sh
. "$ROOT/myshape/test/standalone-lib.sh"

for tool in jq node curl git firefox; do
  command -v "$tool" >/dev/null 2>&1 || { echo "skip: $tool not found"; exit 0; }
done
TMP_ROOT=$(fm_test_tmproot tb-s7p)
case "$TMP_ROOT" in /*) ;; *) echo "not ok - no scratch root" >&2; exit 1 ;; esac
trap 'tb_stop_boards; sig_leftovers; fm_test_cleanup' EXIT
sig_init

sa_init
mkdir -p "$TMP_ROOT/root"
BASE_ENV=(MYSHAPE_TEST=1 MYSHAPE_NOTIFY_MS=2000 MYSHAPE_READ_MS=1000 MYSHAPE_STALE_MS=5000 "MYSHAPE_RETRY_MS=100,200")

# topic_wrapper <file> <root> <home> <env words...>: a script that runs that
# root's myshape.sh for that home in the clean environment; the page script
# calls it as TB_TOPIC.
topic_wrapper() {
  local file=$1 root=$2 home=$3
  shift 3
  {
    printf '#!/bin/sh\n'
    printf 'exec env -i HOME=%q PATH=%q LANG=C.UTF-8 TMPDIR=%q MYSHAPE_HOME=%q' "$TMP_ROOT/h" "$SA_PATH" "$SA_TMPDIR" "$home"
    printf ' %q' "$@"
    printf ' %q "$@"\n' "$root/bin/myshape.sh"
  } > "$file"
  chmod +x "$file"
}

test_the_page_with_an_aggregator() {
  local home agg program out rc=0
  agg=$TMP_ROOT/agg
  SA_ROOT=$TMP_ROOT/root/board
  tb_make_board_root "$SA_ROOT" >/dev/null
  SA_ENV=("${BASE_ENV[@]}")
  program=$(sa_install_stub plain "$agg")
  home=$(sa_home main)
  sa_decoys "$home"
  sa_bind "$home" "$program" plain
  cat > "$agg/plain/main.json" <<'JSON'
{
  "tasks": [
    { "id": "j1", "kind": "job", "state": "working" },
    { "id": "j2", "kind": "job", "state": "running" },
    { "id": "j-loose", "kind": "job", "state": "working" }
  ],
  "queued": [ { "id": "j9", "title": "下一步", "hold": "等供應商", "topic_hint": "solo" }, { "id": "q-loose", "title": "沒有議題的排隊" } ],
  "holds": [
    { "id": "h1", "title": "選一個", "question": "用哪個？\n選項：A | B", "hold_bucket": "live" },
    { "id": "h-loose", "title": "沒有議題的決定", "question": "要不要？\n選項：要 | 不要", "hold_bucket": "live" }
  ],
  "status_decisions": [ { "id": "j2", "key": "k", "summary": "j2 問 agent 的事" } ],
  "topics": { "j1": "solo 2026-11-18T10:00:00Z", "j2": "solo 2026-11-18T10:00:00Z", "h1": "solo 2026-11-18T10:00:00Z" },
  "secondmates": [ { "id": "w2", "read_every_s": 1 } ]
}
JSON
  # The 用量 panel: a current reading with a reset ahead and a warn hint, a group that
  # could not be read, a metric in no group, and one entry the board leaves out.
  jq --arg now "$(jq -rn 'now | todate')" --arg later "$(jq -rn 'now + 7200 | todate')" '. + {metrics: {v: 1,
      groups: [{id: "acct-a", label: "帳號 A"}, {id: "acct-b", label: "帳號 B", state: "unavailable", note: "這個帳號讀不到"}],
      items: [{id: "a.window", group: "acct-a", label: "五小時", value: 42, unit: "%", severity: "warn",
               measured_at: $now, resets_at: $later},
              {id: "cost", label: "今天的花費", value: 3.25, unit: "USD", measured_at: $now},
              {id: "bad id", label: "x", value: 1}]}}' "$agg/plain/main.json" > "$agg/plain/main.json.tmp"
  mv "$agg/plain/main.json.tmp" "$agg/plain/main.json"
  # 機器: a machine read now, with work named by the aggregator (one with a topic,
  # one of no known status, one finished) and a phone in use, one the aggregator
  # cannot reach, and two it has not measured the speed of: one with 8 of its
  # chip's 20 threads, as WSL may have, and one with half the first one's memory.
  jq --argjson now "$(date +%s)" '. + {machines: {v: 1, stale_after_s: 3600, machines: [
      {id: "PC-1", label: "本 PC", measured_epoch: $now,
       resources: {load1: 2, threads: 8, memory: {linux: {avail_gb: 8, total_gb: 16}},
                   work: {count: 3, items: [{name: "j1", topic: "solo", status: "running", since: ($now - 7200)},
                                           {name: "nightly"}, {name: "old-job", status: "finished", since: ($now - 90000)}]}},
       cpu: {score: {single: 500, multi: 4000, measured_epoch: $now}},
       phones: {devices: [{serial: "SER-1", state: "device", source: "usb", used_by: ["j1"]}]}},
      {id: "PC-2", label: "PC-2", state: "unreachable", note: "連不上 PC-2。", measured_epoch: $now},
      {id: "PC-3", label: "PC-3", measured_epoch: $now, resources: {load1: 1, threads: 8}},
      {id: "PC-4", label: "PC-4", measured_epoch: $now,
       resources: {load1: 1, threads: 4, memory: {linux: {avail_gb: 6, total_gb: 8}}}}]}}' \
    "$agg/plain/main.json" > "$agg/plain/main.json.tmp"
  mv "$agg/plain/main.json.tmp" "$agg/plain/main.json"
  printf '%s\n' '{ "tasks": [ { "id": "w2-job", "kind": "job", "state": "working" } ] }' > "$agg/plain/w2.json"
  printf '%s\n' '{"ts":1795000000,"event":"task.pr_ready","task":"j1","pr":"https://example.invalid/pr/9"}' > "$agg/plain/main.events"
  topic_wrapper "$TMP_ROOT/topic" "$SA_ROOT" "$home" "${SA_ENV[@]}"
  cat > "$TMP_ROOT/recommit" <<SH
#!/bin/sh
printf 'changed\n' >> "$SA_ROOT/myshape/public/note.txt"
git -C "$SA_ROOT" add -A
git -C "$SA_ROOT" -c user.name=t -c user.email=t@example.invalid commit -qm "a new commit"
SH
  chmod +x "$TMP_ROOT/recommit"
  sa "$home" open >/dev/null || fail "the board did not start"
  sa "$home" create "建置" --goal "把 x 建起來" --id solo >/dev/null
  sa "$home" create "之後" --goal "g" --id later-one --queue later >/dev/null
  printf '建好了。\n' | sa "$home" summary j1 ready - >/dev/null
  printf '%s' '{"single":2140,"multi":10600,"threads":20,"cpu":"Intel Core i7-13700H",
    "source":"https://a.example/cpu","date":"2026-12-16"}' | sa "$home" machine score PC-3 - >/dev/null ||
    fail "the declared score was refused"
  out=$(TB_TOPIC="$TMP_ROOT/topic" TB_AGG="$agg" TB_PROGRAM="$program" TB_RECOMMIT="$TMP_ROOT/recommit" TB_PAGE_MODE=connected \
    node "$ROOT/myshape/test/kit/browser.mjs" "$(sa "$home" open)" "$ROOT/myshape/test/stage-7-page.mjs" 2>&1) || rc=$?
  assert_equals 0 "$rc" "the browser walk with an aggregator failed: $out"
  sa "$home" stop >/dev/null
  sa_check_decoys "$home"
  pass "the program's confirmation, drag, topic page, answer, banners, the 機器 cards and their bars, the agent's name and the reload all work with stub-plain on the other side (AT9.2, AT10.1-10.5, 10.7, 10.8)"
}

test_the_page_with_nothing_connected() {
  local home out rc=0
  SA_ROOT=$TMP_ROOT/root/alone
  tb_make_board_root "$SA_ROOT" >/dev/null
  SA_ENV=("${BASE_ENV[@]}")
  home=$(sa_home alone)
  topic_wrapper "$TMP_ROOT/topic-alone" "$SA_ROOT" "$home" "${SA_ENV[@]}"
  sa "$home" open >/dev/null || fail "the board did not start"
  sa "$home" create "一" --goal "g" --id one >/dev/null
  sa "$home" create "二" --goal "g" --id two --queue later >/dev/null
  out=$(TB_TOPIC="$TMP_ROOT/topic-alone" TB_PAGE_MODE=alone TB_POINTER=coarse \
    node "$ROOT/myshape/test/kit/browser.mjs" "$(sa "$home" open)" "$ROOT/myshape/test/stage-7-page.mjs" 2>&1) || rc=$?
  assert_equals 0 "$rc" "the browser walk with nothing connected failed: $out"
  sa "$home" stop >/dev/null
  pass "with nothing connected, on a phone's width, the tabs work, a finger's long press on ⠿ reorders and drops on a segment button as the mouse does, and the page shows one plain note and no red mark (AT10.6)"
}

test_the_page_by_its_remote_name() {
  local home agg program url out rc=0
  local name=board-pc.example-tailnet.ts.net login=captain@example.invalid
  agg=$TMP_ROOT/agg-remote
  SA_ROOT=$TMP_ROOT/root/remote
  tb_make_board_root "$SA_ROOT" >/dev/null
  SA_ENV=("${BASE_ENV[@]}")
  program=$(sa_install_stub plain "$agg")
  home=$(sa_home remote)
  sa_bind "$home" "$program" plain
  printf '{"host":"%s","login":"%s"}\n' "$name" "$login" > "$home/config/myshape-remote.json"
  printf '%s\n' '{ "tasks": [] }' > "$agg/plain/main.json"
  url=$(sa "$home" open) || fail "the board did not start"
  out=$(TB_AGG="$agg" TB_PAGE_MODE=remote TB_PROXY_PORT="$(tb_free_port)" TB_BOARD_PORT="$(cat "$home/config/myshape-port")" \
    TB_REMOTE_HOST="$name" TB_REMOTE_LOGIN="$login" TB_REMOTE_URL="http://$name/${url#http://127.0.0.1:*/}" \
    node "$ROOT/myshape/test/kit/browser.mjs" "$url" "$ROOT/myshape/test/stage-7-page.mjs" 2>&1) || rc=$?
  assert_equals 0 "$rc" "the browser walk by the remote name failed: $out"
  sa "$home" stop >/dev/null
  pass "by the remote name, on a phone's width, every tab says where to confirm the program below the not-connected note and nothing offers 確認…"
}

test_the_page_narrow_and_dark() {
  local home scheme out rc agg program
  agg=$TMP_ROOT/agg-layout
  SA_ROOT=$TMP_ROOT/root/layout
  tb_make_board_root "$SA_ROOT" >/dev/null
  SA_ENV=("${BASE_ENV[@]}")
  program=$(sa_install_stub plain "$agg")
  home=$(sa_home layout)
  sa_bind "$home" "$program" plain
  # 用量 with long names, a stale value and a group not read, so its line wraps at 390 px.
  jq -n --arg now "$(jq -rn 'now | todate')" --arg later "$(jq -rn 'now + 7200 | todate')" '{tasks: [], metrics: {v: 1,
      groups: [{id: "acct", label: "一個名字很長的帳號"}, {id: "off", label: "讀不到的帳號", state: "unavailable", note: "這個帳號讀不到"}],
      items: [{id: "a.window", group: "acct", label: "五小時的用量", value: 42, unit: "%", severity: "warn",
               measured_at: $now, resets_at: $later},
              {id: "a.week", group: "acct", label: "七天的用量", value: 12, unit: "%", measured_at: "2026-01-01T00:00:00Z"},
              {id: "cost", label: "今天的花費", value: 3.25, unit: "USD", measured_at: $now}]}}' > "$agg/plain/main.json"
  sa "$home" open >/dev/null || fail "the board did not start"
  sa_confirm "$home"
  sa "$home" create "窄螢幕" --goal "在 390 px 寬的視窗裡也要放得下的目標，寫長一點才看得出會不會換行" --id narrow --new-hashtag 版面 >/dev/null
  sa "$home" create "排程的議題" --goal "g" --id timed --queue later >/dev/null
  sa "$home" schedule add timed --daily --at 09:00 --tz UTC >/dev/null
  # A note at its cap: short lines, markup, then one long word with nowhere to break.
  node -e '
    const text = Array.from({ length: 40 }, (_, at) => `第 ${at + 1} 行\n`).join("") + "<img src=x onerror=alert(1)>\n";
    process.stdout.write(text + "x".repeat(2000 - [...text].length));' |
    sa "$home" schedule note timed - >/dev/null || fail "schedule note failed"
  sa "$home" todo add k1 "登入 VPN" --topic narrow --do "用公司帳號登入" \
    --cmd "sudo openconnect --protocol=anyconnect --user=someone-with-a-long-name vpn.example.com" >/dev/null
  for scheme in light dark; do
    rc=0
    out=$(TB_COLOR_SCHEME=$scheme node "$ROOT/myshape/test/kit/browser.mjs" "$(sa "$home" open)" "$ROOT/myshape/test/stage-7-layout.mjs" 2>&1) || rc=$?
    assert_equals 0 "$rc" "the $scheme walk at 390 and 1300 px failed: $out"
  done
  sa "$home" stop >/dev/null
  pass "at 390 px the page fits the window with every settings panel open and on the topic page, one lane at a time below 640 px and three side by side at 1300, the 用量 line on every tab; in dark nothing stays white (C42, G5)"
}

test_nothing_is_left() {
  sa_assert_no_boards
  sa_assert_no_trips
  pass "no board is left running and no Firstmate file was reached"
}

fm_test_run test_the_page_with_an_aggregator test_the_page_with_nothing_connected test_the_page_by_its_remote_name \
  test_the_page_narrow_and_dark test_nothing_is_left
