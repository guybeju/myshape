#!/usr/bin/env bash
# The browser channel from the outside: the checks every request must pass, the
# two-step confirmation of actions that cannot be taken back, and the API
# routes, all exercised with curl against a running board.
set -u

# shellcheck source=tests/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/tests/lib.sh"
# shellcheck source=fm-board/test/helpers.sh
. "$ROOT/fm-board/test/helpers.sh"

for tool in jq node curl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "skip: $tool not found"; exit 0; }
done
TMP_ROOT=$(fm_test_tmproot tb-s5)
tb_contain_fleet_reads "$TMP_ROOT/fleet-reads"
trap 'tb_stop_boards; fm_test_cleanup' EXIT

export MYSHAPE_TEST=1 MYSHAPE_READ_MS=60000
export FM_SNAPSHOT_NOW=2026-07-25T00:00:00Z
export TB_LOG="$TMP_ROOT/calls.log" TB_PLAY="$TMP_ROOT/play" TB_REMOTES="$TMP_ROOT/remotes"
mkdir -p "$TB_PLAY" "$TB_REMOTES"
: > "$TB_LOG"
CODE_ROOT="$TMP_ROOT/root"
tb_make_fake_root "$CODE_ROOT"
MAIN=$(tb_make_service_home main)
tb_bind_home "$MAIN"

t() {
  MYSHAPE_HOME="$MAIN" MYSHAPE_ROOT_OVERRIDE="$CODE_ROOT" "$CODE_ROOT/bin/myshape.sh" "$@"
}

t open >/dev/null || fail "the board did not start"
t create "Billing" --goal "rework billing" --id billing >/dev/null
t create "Login" --goal "new login" --id login >/dev/null
t create "Idea" --goal "to merge" --id idea --queue later >/dev/null
cat > "$MAIN/data/backlog.md" <<'EOF'
## In flight

## Queued
- [ ] call-1 - A call (repo: sample) (kind: captain) (hold: 要合併嗎？ 選項：合併 | 先不要) (hold-kind: captain)
  Captain hold set: 2026-07-24T00:00:00Z

## Done
EOF
mkdir -p "$MAIN/data/call-1"
printf 'billing 2026-07-01T00:00:00Z\n' > "$MAIN/data/call-1/topic"
URL=$(t open)
PORT=$(cat "$MAIN/config/myshape-port")
TOKEN=${URL##*#t=}
BASE="http://127.0.0.1:$PORT"
ORIGIN="Origin: $BASE"
AUTH="Authorization: Bearer $TOKEN"
JSON="Content-Type: application/json"

# status <curl args...>: the HTTP status of one request.
status() {
  curl -s -o /dev/null -m 10 -w '%{http_code}' "$@"
}

# api <route> <json body>: POST as the page would; prints the response body.
api() {
  curl -s -m 20 -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d "$2" "$BASE/api/$1"
}

state() {
  curl -s -m 20 -H "$AUTH" "$BASE/api/state" | jq -r "$1"
}

# linked_report: the page's read of a report for an occurrence the board does not have.
linked_report() {
  [ "$(status -H "$AUTH" "$BASE/api/schedules/result?key=none:20260101T0000Z&part=1")" = 404 ]
}

test_request_checks() {
  local big icon
  assert_equals 200 "$(status "$BASE/")" "the page itself needs no token"
  assert_equals 200 "$(status -H "Host: localhost:$PORT" "$BASE/")" "localhost with the right port is this board"
  assert_equals 403 "$(status -H 'Host: evil.example' "$BASE/")" "a foreign Host must be refused (DNS rebinding)"
  assert_equals 403 "$(status -H 'Host: 127.0.0.1:1' "$BASE/")" "the right address with the wrong port must be refused"
  assert_equals 401 "$(status "$BASE/api/state")" "reading the board needs the token"
  assert_equals 401 "$(status -H 'Authorization: Bearer wrong' "$BASE/api/state")" "a wrong token must be refused"
  assert_equals 401 "$(status "$BASE/api/state?token=$TOKEN")" "the token is accepted only in the header"
  assert_equals 200 "$(status -H "$AUTH" "$BASE/api/state")" "the right token reads the board"
  assert_equals 403 "$(status -H "$AUTH" -H "$JSON" -d '{}' "$BASE/api/refresh")" "a change without Origin must be refused"
  assert_equals 403 "$(status -H "$AUTH" -H "$JSON" -H 'Origin: null' -d '{}' "$BASE/api/refresh")" "Origin: null must be refused"
  assert_equals 403 "$(status -H "$AUTH" -H "$JSON" -H 'Origin: http://evil.example' -d '{}' "$BASE/api/refresh")" "a foreign Origin must be refused (CSRF)"
  assert_equals 403 "$(status -H "$AUTH" -H "$JSON" -H "Origin: http://127.0.0.1:1" -d '{}' "$BASE/api/refresh")" "our address on another port is a foreign Origin"
  assert_equals 415 "$(status -H "$AUTH" -H "$ORIGIN" -H 'Content-Type: text/plain' -d '{}' "$BASE/api/refresh")" "only application/json may change anything"
  assert_equals 415 "$(status -H "$AUTH" -H "$ORIGIN" -d 'a=b' "$BASE/api/refresh")" "a form post must be refused"
  assert_equals 400 "$(status -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d '{' "$BASE/api/refresh")" "malformed JSON must be refused"
  assert_equals 400 "$(status -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d '[1]' "$BASE/api/refresh")" "a JSON body that is not an object must be refused"
  big=$(head -c 70000 /dev/zero | tr '\0' 'x')
  assert_equals 413 "$(printf '{"text":"%s"}' "$big" | status -H "$AUTH" -H "$ORIGIN" -H "$JSON" --data-binary @- "$BASE/api/messages")" \
    "a body over 64 KiB must be refused"
  assert_equals 405 "$(status -X OPTIONS -H 'Origin: http://evil.example' -H 'Access-Control-Request-Method: POST' "$BASE/api/refresh")" \
    "a preflight must not be answered"
  assert_equals 405 "$(status -X DELETE -H "$AUTH" -H "$ORIGIN" "$BASE/api/state")" "other methods must be refused"
  assert_equals 400 "$(status -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Key: x' -H 'Sec-WebSocket-Version: 13' "$BASE/")" \
    "a WebSocket upgrade must be refused"
  assert_equals 404 "$(status "$BASE/assets/..%2f..%2fstate%2fmyshape%2ftoken")" "an encoded path must not escape the assets"
  assert_equals 404 "$(status --path-as-is "$BASE/assets/../../state/myshape/token")" "a dotted path must not escape the assets"
  assert_equals 404 "$(status "$BASE/assets/board-server.js")" "server code must not be served"
  icon=$(curl -s -m 5 "$BASE/" | sed -n 's/.*<link rel="icon"[^>]* href="\([^"]*\)".*/\1/p')
  assert_equals "/assets/icon.svg" "$icon" "the page must name its own icon, so the browser does not ask for /favicon.ico"
  assert_equals "200 image/svg+xml" "$(curl -s -m 5 -o /dev/null -w '%{http_code} %{content_type}' "$BASE$icon")" \
    "the icon the page names must be served"
  assert_equals 404 "$(status -H "$AUTH" "$BASE/api/nope")" "an unknown API route is 404"
  printf 'GET / HTTP/1.1\r\nHost: \xff\xfe\x00bad\r\n\r\n' | curl -s -m 5 "telnet://127.0.0.1:$PORT" >/dev/null 2>&1 || true
  printf 'NOT HTTP AT ALL\r\n\r\n' | curl -s -m 5 "telnet://127.0.0.1:$PORT" >/dev/null 2>&1 || true
  assert_equals 200 "$(status -H "$AUTH" "$BASE/api/state")" "the board must survive garbage on the wire"
  pass "every request passes the Host, token, Origin, content-type, and size checks"
}

test_response_headers_and_exposure() {
  local headers audit="$MAIN/state/myshape/audit.jsonl"
  for path in / /assets/board.js /api/state /api/nope; do
    headers=$(curl -s -D - -o /dev/null -H "$AUTH" "$BASE$path")
    printf '%s' "$headers" | grep -qi "^content-security-policy: default-src 'self'; frame-ancestors 'none'" ||
      fail "$path must carry the content security policy"
    printf '%s' "$headers" | grep -qi '^x-frame-options: DENY' || fail "$path must forbid framing"
    printf '%s' "$headers" | grep -qi '^access-control-' && fail "$path must not send any CORS header"
  done
  assert_equals "127.0.0.1:$PORT" "$(tb_listeners "$PORT")" "the board must listen on 127.0.0.1 and nowhere else"
  curl -s "$BASE/" | grep -q "$TOKEN" && fail "the page must not embed the token"
  curl -s "$BASE/" | grep -q "Billing" && fail "the page must not embed any board data"
  grep -q '"rejected":"origin is not this board"' "$audit" || fail "a rejected request must be recorded"
  grep -q '"rejected":"missing or wrong token"' "$audit" || fail "a request with a bad token must be recorded"
  grep -q "$TOKEN" "$audit" && fail "the audit log must never contain the token"
  assert_equals "-rw-------" "$(tb_mode "$audit")" "the audit log must stay 0600"
  pass "responses carry the security headers and nothing leaks into the page or the log"
}

test_topic_routes() {
  local version
  api refresh '{}' >/dev/null
  assert_equals "billing login" "$(state '.queues.normal | join(" ")')" "the state must carry the queues"
  version=$(state '"\(.boot_id):\(.version)"')
  assert_equals false "$(curl -s -H "$AUTH" "$BASE/api/state?v=$version" | jq -r '.changed')" "an unchanged board answers changed: false"
  api topics/move '{"id":"login","queue":"high"}' >/dev/null
  assert_equals "login|billing" "$(state '"\(.queues.high | join(","))|\(.queues.normal | join(","))"')" "move must change the queue"
  assert_equals true "$(curl -s -H "$AUTH" "$BASE/api/state?v=$version" | jq -r '.changed')" "a change must show up for a poller"
  api topics/move '{"id":"billing","queue":"high","before":"login"}' >/dev/null
  assert_equals "billing login" "$(state '.queues.high | join(" ")')" "move with before must insert ahead of it"
  api topics/move '{"id":"billing","queue":"high"}' >/dev/null
  assert_equals "login billing" "$(state '.queues.high | join(" ")')" "a drop with no before lands at the end"
  api topics/rename '{"id":"billing","value":"Billing 2"}' >/dev/null
  api topics/goal '{"id":"billing","value":"a new goal"}' >/dev/null
  assert_equals "Billing 2|a new goal" "$(state '.topics.billing | "\(.name)|\(.goal)"')" "rename and goal must change the topic"
  t close-propose billing --reason "done" >/dev/null
  assert_equals "done" "$(state '.topics.billing.close_reason')" "a close proposal must reach the page"
  api topics/keep '{"id":"billing"}' >/dev/null
  assert_equals "null" "$(state '.topics.billing.close_reason')" "keep must clear the close proposal"
  api topics/archive '{"id":"login"}' >/dev/null
  assert_equals "archived" "$(state '.topics.login.status')" "archive must archive"
  api topics/reopen '{"id":"login"}' >/dev/null
  assert_equals "normal" "$(state '.topics.login.queue')" "reopen must queue the topic again"
  assert_equals "refused" "$(api topics/rename '{"id":"nope","value":"x"}' | jq -r '.error')" "a refused operation reports why"
  assert_equals 409 "$(status -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d '{"id":"nope","value":"x"}' "$BASE/api/topics/rename")" "a refused operation is 409"
  assert_equals 400 "$(status -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d '{}' "$BASE/api/topics/move")" "a malformed operation is 400"
  assert_equals 404 "$(status -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d '{"name":"x","goal":"y"}' "$BASE/api/topics/create")" \
    "creating topics is not offered to the browser"
  assert_equals 404 "$(status -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d '{"id":"billing"}' "$BASE/api/topics/confirm")" \
    "the browser has nothing to confirm: every topic is confirmed when it is made"
  pass "the topic routes do what the same myshape.sh subcommands do"
}

test_merge_takes_two_steps() {
  local code
  code=$(api topics/merge '{"from":"idea","into":"billing"}' | jq -r '.confirm')
  [ "${#code}" -eq 32 ] || fail "the first merge request must return a confirmation code"
  assert_equals "confirmed" "$(state '.topics.idea.status')" "the first request must not merge"
  got=$(api topics/merge "{\"from\":\"idea\",\"into\":\"login\",\"confirm\":\"$code\"}" | jq -r '.error')
  assert_equals "confirm" "$got" \
    "a code must not work for another target"
  got=$(api topics/merge "{\"from\":\"idea\",\"into\":\"billing\",\"confirm\":\"$code\"}" | jq -r '.error')
  assert_equals "confirm" "$got" \
    "a code is void once it has been presented, even wrongly"
  code=$(api topics/merge '{"from":"idea","into":"billing"}' | jq -r '.confirm')
  got=$(api topics/merge "{\"from\":\"idea\",\"into\":\"billing\",\"confirm\":\"$code\"}" | jq -r '.ok')
  assert_equals true "$got" \
    "the second request with the code must merge"
  assert_equals "null" "$(state '.topics.idea')" "the merged topic must be gone"
  pass "merging topics needs a code bound to exactly that merge"
}

answer_step1() {
  api holds/answer '{"home":"main","task":"call-1","answer":"合併","label":"合併"}' | jq -r '.confirm'
}

test_answer_takes_two_steps() {
  local code before
  api refresh '{}' >/dev/null
  assert_equals "合併|先不要" "$(state '.holds[] | select(.task == "call-1") | .options | join("|")')" "the hold must be on the board"
  before=$(grep -c '^cmd=fm-captain-hold.sh' "$TB_LOG" || true)
  assert_equals "release false" "$(state '.holds[] | select(.task == "call-1") | "\(.on_answer) \(.on_answer_recorded)"')" \
    "a hold that records no outcome must be shown as released, and as not recorded"
  assert_equals "confirm" "$(api holds/answer '{"home":"main","task":"call-1","answer":"合併","label":"合併","confirm":"00000000000000000000000000000000"}' | jq -r '.error')" \
    "an invented code must not answer"
  code=$(answer_step1)
  got=$(api holds/answer "{\"home\":\"main\",\"task\":\"call-1\",\"answer\":\"先不要\",\"label\":\"x\",\"confirm\":\"$code\"}" | jq -r '.error')
  assert_equals "confirm" "$got" \
    "a code must not work for another answer"
  code=$(answer_step1)
  sed -i.bak 's/要合併嗎？/要現在合併嗎？/' "$MAIN/data/backlog.md"
  api refresh '{}' >/dev/null
  got=$(api holds/answer "{\"home\":\"main\",\"task\":\"call-1\",\"answer\":\"合併\",\"label\":\"合併\",\"confirm\":\"$code\"}" | jq -r '.error')
  assert_equals "confirm" "$got" \
    "a code must not work once the question changed"
  code=$(answer_step1)
  awk '{ print } /^  Captain hold set: / && held { print "  Captain hold on answer: close" } { held = /^- \[ \] call-1 / }' \
    "$MAIN/data/backlog.md" > "$MAIN/data/backlog.md.new" && mv "$MAIN/data/backlog.md.new" "$MAIN/data/backlog.md"
  api refresh '{}' >/dev/null
  assert_equals "close true" "$(state '.holds[] | select(.task == "call-1") | "\(.on_answer) \(.on_answer_recorded)"')" \
    "a recorded close must reach the page"
  got=$(api holds/answer "{\"home\":\"main\",\"task\":\"call-1\",\"answer\":\"合併\",\"label\":\"合併\",\"confirm\":\"$code\"}" | jq -r '.error')
  assert_equals "confirm" "$got" \
    "a code must not work once what answering does changed"
  code=$(answer_step1)
  t restart >/dev/null
  api refresh '{}' >/dev/null
  got=$(api holds/answer "{\"home\":\"main\",\"task\":\"call-1\",\"answer\":\"合併\",\"label\":\"合併\",\"confirm\":\"$code\"}" | jq -r '.error')
  assert_equals "confirm" "$got" \
    "a restart must void outstanding codes"
  assert_equals "$before" "$(grep -c '^cmd=fm-captain-hold.sh' "$TB_LOG" || true)" "nothing may reach the hold before a valid second step"

  code=$(answer_step1)
  got=$(api holds/answer "{\"home\":\"main\",\"task\":\"call-1\",\"answer\":\"合併\",\"label\":\"合併\",\"confirm\":\"$code\",\"mode\":\"release\"}" | jq -r '.ok')
  assert_equals true "$got" \
    "the second step with the code must answer"
  sleep 1
  grep '^cmd=fm-captain-hold.sh' "$TB_LOG" | tail -n 1 | grep -q 'stdin=call-1	合併	合併	done' ||
    fail "the answer must close as the hold recorded, whatever mode the request names"
  assert_equals "refused" "$(api holds/answer '{"home":"main","task":"nope","answer":"x","label":"x"}' | jq -r '.error')" \
    "answering a hold that is not there is refused"
  pass "answering a hold needs a code bound to the hold, its question, and the answer"
}

test_messages_and_writes() {
  local id
  id=$(api messages '{"topic":"billing","text":"先做這個"}' | jq -r '.write_id')
  sleep 1
  got=$(state ".writes[] | select(.id == \"$id\") | .state")
  also=$(grep "\"write_id\":\"$id\"" "$MAIN/state/myshape/audit.jsonl" | head -n 1 | jq -r '.sending.channel')
  assert_equals "delivered|browser" "$got|$also" \
    "a message from the page is delivered and recorded as coming from the browser"
  assert_equals "refused" "$(api direct '{"home":"main","task":"ship-a","text":"/compact"}' | jq -r '.error')" \
    "a direct message that looks like a command is refused"
  printf '1\n' > "$TB_PLAY/fm-send.sh"
  id=$(api direct '{"home":"main","task":"ship-a","text":"看一下"}' | jq -r '.write_id')
  sleep 1
  got=$(state ".writes[] | select(.id == \"$id\") | .state")
  assert_equals "failed" "$got" "a failed direct message shows as failed"
  got=$(api writes/resend "{\"write_id\":\"$id\"}" | jq -r '.ok')
  assert_equals true "$got" "a failed write can be resent in one step"
  sleep 1
  got=$(state ".writes[] | select(.id == \"$id\") | .state")
  assert_equals "delivered" "$got" "the resend delivers it"
  printf '1\n' > "$TB_PLAY/fm-send.sh"
  id=$(api direct '{"home":"main","task":"ship-a","text":"不管了"}' | jq -r '.write_id')
  sleep 1
  got=$(api writes/ignore "{\"write_id\":\"$id\"}" | jq -r '.ok')
  assert_equals true "$got" "a failed write can be ignored"
  got=$(state ".writes[] | select(.id == \"$id\") | .state")
  assert_equals "ignored" "$got" "ignore marks the write"
  mkdir -p "$MAIN/data"
  id=$(api agents/tag '{"home":"main","task":"loose","topic":"login"}' | jq -r '.write_id')
  sleep 1
  assert_equals login "$(cut -d' ' -f1 "$MAIN/data/loose/topic")" "tagging an agent from the page writes the tag"
  pass "messages, direct messages, tags, resend, and ignore work through the API"
}

test_quiet_polling_is_not_a_change() {
  local version
  t stop >/dev/null
  # A read of main starts a machines refresh once its reading is a minute old,
  # and the refresh changes the report when it lands. Take one now, so none
  # runs or lands inside the windows this test times.
  MYSHAPE_HOME="$MAIN" "$CODE_ROOT/bin/fm-board.sh" machines-refresh || fail "the machines refresh failed"
  MYSHAPE_READ_MS=300 MYSHAPE_STALE_MS=4000 MYSHAPE_IDLE_MS=2000 t open >/dev/null
  AUTH="Authorization: Bearer $(cat "$MAIN/state/myshape/token")"
  curl -s -H "$AUTH" "$BASE/api/state" >/dev/null
  sleep 2
  version=$(state '"\(.boot_id):\(.version)"')
  sleep 1.5
  assert_equals false "$(curl -s -H "$AUTH" "$BASE/api/state?v=$version" | jq -r '.changed')" \
    "polls that find nothing new must not make the page redraw"
  : > "$MAIN/config/fleet-ledger"
  sleep 1.5
  assert_equals true "$(curl -s -H "$AUTH" "$BASE/api/state?v=$version" | jq -r '.changed')" \
    "a poll that finds something new must reach the page"
  version=$(state '"\(.boot_id):\(.version)"')
  # Nobody asks for long enough that polling stops and the home goes stale:
  # polling stops 2 s after the last request, the read then in flight ends one
  # feed later (about half a second, more on a busy machine), and the home goes
  # stale 4 s after that read ended. 7.5 s leaves a second for that feed.
  sleep 7.5
  assert_equals "true|true" "$(curl -s -H "$AUTH" "$BASE/api/state?v=$version" | jq -r '"\(.changed)|\(.homes[0].stale)"')" \
    "a home going stale must reach the page even though no read reported it"
  t stop >/dev/null
  t open >/dev/null
  pass "the page is told about changes, including staleness, and nothing else"
}

# board_files: every file the board keeps for the main home (records, notices,
# clocks), its write history (audit.jsonl) and every program the stand-ins saw
# run, as one checksum list.
board_files() {
  (cd "$MAIN/data" && find . -type f -print0 | sort -z | xargs -0 sha256sum)
  sha256sum < "$MAIN/state/myshape/audit.jsonl"
  sha256sum < "$TB_LOG"
}

# The adapter writes a new machines reading about once a minute while the board
# reads main (adapter section 3.1). A reading that changed only the machines
# must reach the page as a change and nothing else: no record, notice, write,
# program run or clock.
test_a_machines_reading_only_redraws() {
  local version files view waited machines="$MAIN/state/fm-board/machines.json"
  local rest='del(.version, .machines) | walk(if type == "object" then del(.age_s, .last_ok_seconds_ago) else . end)'
  t stop >/dev/null
  MYSHAPE_READ_MS=300 MYSHAPE_IDLE_MS=60000 t open >/dev/null
  # Earlier tests leave notices the board holds for 30 s before sending them;
  # wait them out, so the only change from here on is the machines reading.
  waited=0
  while [ -s "$MAIN/data/myshape/notify-pending.json" ] &&
    [ "$(jq '.pending | length' "$MAIN/data/myshape/notify-pending.json")" != 0 ]; do
    [ "$waited" -lt 40 ] || fail "the board still holds notices after 40 s"
    sleep 1
    waited=$((waited + 1))
  done
  # A fresh reading, so no background refresh replaces the edited one below.
  MYSHAPE_HOME="$MAIN" "$CODE_ROOT/bin/fm-board.sh" machines-refresh || fail "the machines refresh failed"
  curl -s -H "$AUTH" "$BASE/api/state" >/dev/null
  sleep 2
  version=$(state '"\(.boot_id):\(.version)"')
  files=$(board_files)
  view=$(state "$rest")
  assert_equals "" "$(state '.machines.machines[0].note')" "the first reading has no note on this machine"
  jq '.machines[0].note = "一則新的說明"' "$machines" > "$machines.new" || fail "the reading could not be edited"
  cat "$machines.new" > "$machines"
  rm -f "$machines.new"
  sleep 1.5
  assert_equals true "$(curl -s -H "$AUTH" "$BASE/api/state?v=$version" | jq -r '.changed')" \
    "a new machines reading must reach the page"
  assert_equals "一則新的說明" "$(state '.machines.machines[0].note')" "the page must get the new reading"
  assert_equals "$view" "$(state "$rest")" "nothing outside the machines may change (ages aside)"
  assert_equals "$files" "$(board_files)" "a machines reading must save, send and time nothing"
  t stop >/dev/null
  t open >/dev/null
  pass "a machines-only reading redraws the page and records, sends and times nothing"
}

# board_lines: how many system records the board has saved.
board_lines() {
  grep -c '"src":"board"' "$MAIN/data/myshape/events.jsonl" || true
}

# records_after <kinds> <what> <command...>: run the command and require that
# exactly these record kinds ("-" for none) were saved, in order, each with a
# record id and who made it. A write's record lands when it is delivered.
records_after() {
  local kinds=$1 what=$2 before want got expected waited=0
  shift 2
  before=$(board_lines)
  "$@" >/dev/null || fail "$what: the command failed"
  want=$before
  # shellcheck disable=SC2086 # the kinds are a list of words.
  [ "$kinds" = - ] || want=$((before + $(printf '%s\n' $kinds | wc -l)))
  while [ "$(board_lines)" -lt "$want" ] && [ "$waited" -lt 100 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
  sleep 0.5
  got=$(grep '"src":"board"' "$MAIN/data/myshape/events.jsonl" | tail -n +$((before + 1)) |
    jq -r 'if .rid != null and .by != null then .kind else "no-rid-or-by" end' | tr '\n' ' ')
  expected=""
  # shellcheck disable=SC2086 # the kinds are a list of words.
  [ "$kinds" = - ] || expected=$(printf '%s ' $kinds)
  assert_equals "$expected" "$got" "$what must save exactly its records"
}

# two_step <route> <json body without confirm>: both requests of a page action that takes two.
two_step() {
  local code
  code=$(api "$1" "$2" | jq -r '.confirm')
  api "$1" "${2%\}},\"confirm\":\"$code\"}" | jq -e '.ok == true' >/dev/null
}

declare_score() {
  printf '{"single":2140,"multi":10600,"threads":20,"cpu":"c","source":"https://a.example/","date":"2026-12-16"}' |
    t machine score PC-1 -
}

note_sched() {
  printf 'run digest.sh\ncheck the result\n' | t schedule note sched -
}

# open_key <schedule id>: the key of the schedule's open occurrence.
open_key() {
  jq -r --arg id "$1" '.occurrences | to_entries[] | select(.value.series == $id) | .key' \
    "$MAIN/data/myshape/schedules.json"
}

# Guard 3.5: every socket operation and every page route, sent once, saves
# the records it should, and only those; a new operation or route without a
# case here fails.
test_every_change_leaves_a_record() {
  local covered_ops covered_routes ops routes id day
  ops=$(node --input-type=module -e "import('$ROOT/myshape/dist/ops.js').then((m) => console.log(Object.entries(m.OPERATIONS).filter(([, op]) => op.channel !== 'page').map(([name]) => name).sort().join(' ')))")
  routes=$(node --input-type=module -e "import('$ROOT/myshape/dist/api.js').then((m) => console.log(Object.keys(m.ROUTES).sort().join('|')))")
  covered_ops="archive close-propose create goal hashtag-add hashtag-remove machine-score merge move recurring"
  covered_ops="$covered_ops rename reopen schedule-add schedule-close schedule-delete schedule-edit"
  covered_ops="$covered_ops schedule-note schedule-pause schedule-resume schedule-rt schedule-run schedule-skip schedule-take split"
  covered_ops="$covered_ops todo-add todo-done todo-failed todo-obsolete"
  covered_routes="GET schedules/result|GET state|POST agents/tag|POST cards/snooze|POST direct|POST hashtags/add|POST hashtags/color|POST hashtags/delete|POST hashtags/lock|POST hashtags/merge|POST hashtags/remove|POST hashtags/rename|POST hashtags/revert|POST hashtags/seen|POST hashtags/settings|POST holds/answer|POST lifecycle/answer|POST lifecycle/settings|POST messages|POST programs/confirm|POST refresh"
  covered_routes="$covered_routes|POST schedules/add|POST schedules/close|POST schedules/delete|POST schedules/edit|POST schedules/lock|POST schedules/pause|POST schedules/pause-all|POST schedules/resume|POST schedules/revert|POST schedules/rt|POST schedules/run|POST schedules/seen|POST schedules/settings|POST schedules/skip"
  covered_routes="$covered_routes|POST todos/claim|POST todos/drop|POST todos/takedown|POST topics/archive|POST topics/goal|POST topics/keep|POST topics/merge|POST topics/move|POST topics/rename|POST topics/reopen|POST views/delete|POST views/save|POST writes/ignore|POST writes/resend"
  assert_equals "$covered_ops" "$ops" "every socket operation needs a case here"
  assert_equals "$covered_routes" "$routes" "every page route needs a case here"

  records_after topic.created "create" t create "Rec" --goal "g" --id rec
  records_after topic.created "create" t create "Rec two" --goal "g" --id rec2
  records_after topic.merged "merge" t merge rec2 rec
  records_after topic.close_proposed "close-propose" t close-propose rec --reason "done"
  records_after topic.moved "move" t move rec high
  records_after topic.split "split" t split rec "Part" --goal "g" --id recpart
  records_after topic.renamed "rename" t rename recpart "Part two"
  records_after topic.goal_changed "goal" t goal recpart "g2"
  records_after topic.archived "archive" t archive recpart
  records_after topic.reopened "reopen" t reopen recpart
  records_after "topic.recurring_set topic.moved" "recurring" t recurring recpart --run-by rec --cadence "每週一"
  records_after "topic.recurring_cleared topic.moved" "recurring --clear" t recurring recpart --clear
  records_after todo.opened "todo add" t todo add it1 "買 ASUS 路由器" --topic rec --do "到店家下單 ASUS 路由器"
  records_after todo.claimed "todos/claim" api todos/claim '{"task":"it1"}'
  records_after todo.rejected "todo failed" t todo failed it1 --reason "路由器還沒送到"
  records_after todo.claimed "todos/claim" api todos/claim '{"task":"it1"}'
  records_after todo.done "todo done" t todo "done" it1
  records_after todo.opened "todo add" t todo add it2 "Item two" --topic rec --do "do it"
  records_after todo.taken_down "todo obsolete" t todo obsolete it2 --reason "not needed"
  records_after topic.created "create" t create "Sched" --goal "g" --id sched --queue later
  records_after schedule.created "schedule add" t schedule add sched --weekly mon --at 10:00
  records_after schedule.edited "schedule edit" t schedule edit sched --at 11:00
  records_after schedule.rt_changed "schedule rt" t schedule rt sched hard-rt
  records_after schedule.noted "schedule note" note_sched
  records_after schedule.noted "schedule note --clear" t schedule note sched --clear
  records_after schedule.paused "schedule pause" t schedule pause sched
  records_after schedule.resumed "schedule resume" t schedule resume sched
  records_after schedule.skipped "schedule skip" t schedule skip sched
  # The aggregator made sched just now, so only without first-ring minutes may it run it.
  records_after schedule.settings_changed "schedules/settings" api schedules/settings '{"first_bell_min_ahead":0}'
  records_after schedule.run "schedule run" t schedule run sched
  records_after occurrence.closed "schedule close" t schedule close "$(open_key sched)" "done"
  # The clock opens no occurrence here: write one in while the board is stopped, as the clock will.
  t stop >/dev/null
  jq '.occurrences["sched:20991130T0300Z"] = {series: "sched", at: "2099-11-30T03:00:00Z", state: "due",
      opened_at: "2099-11-30T02:45:00Z", closes_by: "2099-11-30T04:00:00Z"}' \
    "$MAIN/data/myshape/schedules.json" > "$TMP_ROOT/schedules.json"
  cp "$TMP_ROOT/schedules.json" "$MAIN/data/myshape/schedules.json"
  t open >/dev/null
  records_after occurrence.taken "schedule take" t schedule take sched:20991130T0300Z
  records_after occurrence.closed "schedule close" t schedule close sched:20991130T0300Z "done"
  records_after schedule.deleted "schedule delete" t schedule delete sched
  # The page's schedule routes. The aggregator's deletion above is the change undone here; the
  # done occurrence in 2099 keeps the clock from opening any of sched's occurrences meanwhile.
  id=$(jq -r 'select(.src == "board" and .kind == "schedule.deleted" and .by == "aggregator") | .rid' "$MAIN/data/myshape/events.jsonl" | tail -n 1)
  records_after schedule.reverted "schedules/revert" api schedules/revert "{\"rid\":\"$id\"}"
  records_after schedule.seen "schedules/seen" api schedules/seen '{}'
  records_after schedule.locked "schedules/lock" api schedules/lock '{"topic":"sched","lock":"rt","locked":true}'
  records_after schedule.rt_changed "schedules/rt" api schedules/rt '{"topic":"sched","rt":"soft-rt"}'
  records_after schedule.paused "schedules/pause" api schedules/pause '{"topic":"sched"}'
  records_after schedule.resumed "schedules/resume" api schedules/resume '{"topic":"sched"}'
  records_after schedule.skipped "schedules/skip" api schedules/skip '{"topic":"sched"}'
  records_after schedule.edited "schedules/edit" api schedules/edit '{"topic":"sched","at":"12:00"}'
  records_after schedule.settings_changed "schedules/settings" api schedules/settings '{"lead_min":20}'
  records_after schedule.all_paused "schedules/pause-all" api schedules/pause-all '{"paused":true}'
  records_after schedule.all_paused "schedules/pause-all" api schedules/pause-all '{"paused":false}'
  t stop >/dev/null
  jq '.occurrences["sched:20991207T0300Z"] = {series: "sched", at: "2099-12-07T03:00:00Z", state: "due",
      opened_at: "2099-12-07T02:45:00Z", closes_by: "2099-12-07T04:00:00Z"}' \
    "$MAIN/data/myshape/schedules.json" > "$TMP_ROOT/schedules-page.json"
  cp "$TMP_ROOT/schedules-page.json" "$MAIN/data/myshape/schedules.json"
  t open >/dev/null
  records_after occurrence.closed "schedules/close" api schedules/close '{"key":"sched:20991207T0300Z","outcome":"skipped"}'
  records_after topic.created "create" t create "Sched two" --goal "g" --id sched2 --queue later
  # The captain's schedule rings on time: pick a weekday three days off, so the clock stays quiet.
  day=$(printf 'sun\nmon\ntue\nwed\nthu\nfri\nsat\n' | sed -n "$((($(date -u +%w) + 3) % 7 + 1))p")
  records_after schedule.created "schedules/add" api schedules/add "{\"topic\":\"sched2\",\"weekly\":\"$day\",\"at\":\"12:00\",\"tz\":\"UTC\"}"
  records_after schedule.run "schedules/run" api schedules/run '{"topic":"sched2"}'
  records_after occurrence.closed "schedules/close" api schedules/close "{\"key\":\"$(open_key sched2)\",\"outcome\":\"done\"}"
  records_after schedule.deleted "schedules/delete" two_step schedules/delete '{"topic":"sched2"}'
  assert_equals "" "$(jq -r '.series | keys[] | select(. == "sched2")' "$MAIN/data/myshape/schedules.json")" \
    "the second step of schedules/delete must delete the schedule"
  assert_equals 409 "$(curl -s -o /dev/null -w '%{http_code}' -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d '{"topic":"sched2"}' "$BASE/api/schedules/delete")" \
    "a topic without a schedule has nothing to delete"

  records_after machine.score_declared "machine score" declare_score
  records_after machine.score_cleared "machine score --clear" t machine score PC-1 --clear

  records_after topic.moved "topics/move" api topics/move '{"id":"rec","queue":"normal"}'
  records_after topic.renamed "topics/rename" api topics/rename '{"id":"rec","value":"Rec three"}'
  records_after topic.goal_changed "topics/goal" api topics/goal '{"id":"rec","value":"g3"}'
  records_after topic.kept "topics/keep" api topics/keep '{"id":"rec"}'
  records_after topic.archived "topics/archive" api topics/archive '{"id":"recpart"}'
  records_after topic.reopened "topics/reopen" api topics/reopen '{"id":"recpart"}'
  records_after topic.merged "topics/merge" two_step topics/merge '{"from":"recpart","into":"rec"}'
  records_after hashtag.added "hashtag + --new" t hashtag rec +AI_INFRA --new
  records_after "topic.created hashtag.added" "create --hashtag --new-hashtag" t create "Tagged" --goal "g" --id tagged --hashtag AI_INFRA --new-hashtag URGENT
  records_after hashtag.removed "hashtag --remove" t hashtag tagged --remove urgent
  records_after hashtag.added "hashtags/add" api hashtags/add '{"id":"rec","name":"URGENT"}'
  records_after hashtag.removed "hashtags/remove" api hashtags/remove '{"id":"rec","name":"URGENT"}'
  id=$(jq -r 'select(.src == "board" and .kind == "hashtag.added" and .by == "aggregator") | .rid' "$MAIN/data/myshape/events.jsonl" | head -n 1)
  records_after hashtag.reverted "hashtags/revert" api hashtags/revert "{\"rid\":\"$id\"}"
  records_after hashtag.lock_changed "hashtags/lock" api hashtags/lock '{"name":"AI_INFRA","locked":true}'
  records_after hashtag.color_changed "hashtags/color" api hashtags/color '{"name":"AI_INFRA","color":"c4"}'
  records_after hashtag.settings_changed "hashtags/settings" api hashtags/settings '{"per_topic_max":7}'
  records_after lifecycle.settings_changed "lifecycle/settings" api lifecycle/settings '{"A3":{"remind":30,"raise":240}}'
  # Nothing is overdue this soon, so the board has none of its own cards to answer: refused, nothing saved.
  records_after - "lifecycle/answer" api lifecycle/answer '{"card":"idle","key":"rec","days":3}'
  assert_equals refused "$(api lifecycle/answer '{"card":"stall","key":"rec","days":3}' | jq -r '.error')" \
    "a 沒人接 answer with no card in front of the captain must be refused"
  records_after hashtag.view_saved "views/save" api views/save '{"name":"工作","none":["AI_INFRA"]}'
  records_after hashtag.view_deleted "views/delete" api views/delete '{"id":"v1"}'
  records_after hashtag.seen "hashtags/seen" api hashtags/seen '{}'
  records_after hashtag.renamed "hashtags/rename" two_step hashtags/rename '{"name":"URGENT","to":"SOON"}'
  records_after hashtag.merged "hashtags/merge" two_step hashtags/merge '{"name":"SOON","into":"AI_INFRA"}'
  records_after hashtag.deleted "hashtags/delete" two_step hashtags/delete '{"name":"AI_INFRA"}'
  t todo add it4 "Item four" --topic rec --do "do it" >/dev/null
  # The captain's 延後 is no record: it is kept in snoozes.json alone, and the card still answers.
  records_after - "cards/snooze" api cards/snooze '{"kind":"todo","key":"it4","days":1}'
  assert_equals 1 "$(jq '.snoozes | length' "$MAIN/data/myshape/snoozes.json")" \
    "cards/snooze must keep the 延後 in snoozes.json"
  records_after todo.claimed "todos/claim" api todos/claim '{"task":"it4"}'
  t todo add it5 "Item five" --topic rec --do "do it" >/dev/null
  records_after todo.dropped "todos/drop" two_step todos/drop '{"task":"it5"}'
  t todo add it6 "Item six" --topic rec --do "do it" --captain-closes >/dev/null
  t todo obsolete it6 --reason "not needed" >/dev/null
  records_after todo.taken_down "todos/takedown" two_step todos/takedown '{"task":"it6"}'
  records_after agent.tagged "agents/tag" api agents/tag '{"home":"main","task":"loose","topic":"rec"}'
  api refresh '{}' >/dev/null
  records_after hold.answered "holds/answer" two_step holds/answer '{"home":"main","task":"call-1","answer":"合併","label":"合併"}'
  records_after - "messages" api messages '{"topic":"rec","text":"hi"}'
  printf '1\n1\n' > "$TB_PLAY/fm-send.sh"
  records_after - "direct" api direct '{"home":"main","task":"ship-a","text":"look"}'
  id=$(state '[.writes[] | select(.kind == "direct" and .state == "failed")][-1].id')
  records_after - "writes/resend" api writes/resend "{\"write_id\":\"$id\"}"
  id=$(state '[.writes[] | select(.kind == "direct" and .state == "failed")][-1].id')
  records_after - "writes/ignore" api writes/ignore "{\"write_id\":\"$id\"}"
  records_after - "refresh" api refresh '{}'
  # A program the board cannot vouch for: a write waits for it, and the page's
  # confirmation saves its record and the record of the write it releases.
  printf '#!/bin/sh\nexec %s/bin/fm-board.sh "$@"\n' "$CODE_ROOT" > "$TMP_ROOT/outside-fm-board"
  chmod 755 "$TMP_ROOT/outside-fm-board"
  jq -cn --arg p "$TMP_ROOT/outside-fm-board" '{v: 1, name: "firstmate", feed: $p, deliver: $p}' \
    > "$MAIN/config/myshape-aggregator.json"
  t open >/dev/null
  records_after - "a message that waits" api messages '{"topic":"rec","text":"等確認"}'
  records_after "program.confirmed writes.released" "programs/confirm" two_step programs/confirm '{"role":"deliver"}'
  tb_bind_home "$MAIN"
  t open >/dev/null
  records_after - "GET state" state '.version'
  records_after - "GET schedules/result" linked_report
  assert_equals "todo.done todo.claimed todo.rejected todo.claimed todo.opened" \
    "$(state '.closed_todos[] | select(.item == "it1") | .records | map(.event) | join(" ")')" \
    "the closed item must list every step of its life, newest first"
  # The page's lines for that item, as the topic page prints them, when asked for.
  [ -z "${FM_TEST_RECORD_LINES:-}" ] ||
    state '.closed_todos[] | select(.item == "it1") | .records[] | "\(.ts | strflocaltime("%m-%d %H:%M"))  \(.text)"' \
      > "$FM_TEST_RECORD_LINES"
  pass "every socket operation and page route saves exactly its records, each with an id and who made it"
}

# hold <args...>: the real fm-captain-hold.sh against the scratch main home, as
# first mate runs it there (the fake root's copy is a stand-in for the deliverer).
captain_hold() {
  env -u FM_ROOT_OVERRIDE FM_HOME="$MAIN" "$ROOT/bin/fm-captain-hold.sh" "$@"
}

# answer_both: the page's answer reaches the backlog through the real intake, as
# the deliverer runs it; an answer goes through the same intake by hand, which
# the page never sent; and first mate records an answer the captain gave in
# chat; then the board reads the home.
answer_both() {
  local shown
  shown=$(printf '%s' "NAS 要不要開兩步驗證？ 選項：要 | 不要" | sha256sum | cut -c1-64)
  printf 'dec-page\t要\t要\tdone\t\t\t%s\n' "$shown" | captain_hold answers --source myshape >/dev/null || return 1
  printf 'dec-hand\t好\t\tdone\n' | captain_hold answers --source myshape >/dev/null || return 1
  printf '不要，先不加密\n' > "$TMP_ROOT/chat-decision"
  captain_hold answer dec-chat --decision-file "$TMP_ROOT/chat-decision" >/dev/null || return 1
  api refresh '{}'
}

# The decisions of a home, opened and closed outside the page, leave one
# opening and one closing each on their topic's page: one answered on the page
# (its close is the page's own hold.answered) and one answered in chat (its
# close comes from the home's backlog, at the time fm-captain-hold.sh logged).
test_decisions_open_and_close_once() {
  local lines chat_at
  if ! command -v tasks-axi >/dev/null 2>&1; then
    pass "skip: tasks-axi not found"
    return
  fi
  api refresh '{}' >/dev/null
  # Tagged first, as first mate does: a fork may refuse to hold a card with no topic.
  mkdir -p "$MAIN/data/dec-page" "$MAIN/data/dec-chat" "$MAIN/data/dec-hand"
  printf 'billing %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" |
    tee "$MAIN/data/dec-page/topic" "$MAIN/data/dec-hand/topic" > "$MAIN/data/dec-chat/topic"
  captain_hold hold dec-page --title "NAS 兩步驗證" --reason "NAS 要不要開兩步驗證？ 選項：要 | 不要" --on-answer close \
    >/dev/null || fail "holding dec-page failed"
  captain_hold hold dec-chat --title "備份加密" --reason "備份要不要加密？ 選項：要 | 不要" --on-answer close \
    >/dev/null || fail "holding dec-chat failed"
  captain_hold hold dec-hand --title "換路由器" --reason "要換路由器嗎？ 選項：好 | 不要" --on-answer close \
    >/dev/null || fail "holding dec-hand failed"
  records_after "hold.opened hold.opened hold.opened" "three decisions opened outside the page" api refresh '{}'
  records_after - "a read that finds them again" api refresh '{}'
  records_after hold.answered "the page's answer" two_step holds/answer \
    '{"home":"main","task":"dec-page","answer":"要","label":"要"}'
  records_after "hold.closed hold.closed" "the answers reaching the backlog" answer_both
  records_after - "a read that finds nothing new" api refresh '{}'
  lines=$(state '[.updates[] | select((.task // "" | startswith("dec-")) and (.event | startswith("hold.")))] | reverse | .[]
    | "\(.task) \(.event)"' | sort | tr '\n' ' ')
  assert_equals "dec-chat hold.closed dec-chat hold.opened dec-hand hold.closed dec-hand hold.opened dec-page hold.answered dec-page hold.opened " "$lines" \
    "each decision must have exactly one opening and one closing"
  assert_equals "billing billing billing billing billing billing" \
    "$(state '[.updates[] | select((.task // "" | startswith("dec-")) and (.event | startswith("hold.")))] | map(.topic) | join(" ")')" \
    "every line of both decisions must be on their topic's page"
  chat_at=$(jq -r 'select(.task == "dec-chat" and .event == "resolved") | .ts' "$MAIN/state/captain-hold-events.jsonl" | head -n 1)
  assert_equals "$chat_at" "$(state '.updates[] | select(.task == "dec-chat" and .event == "hold.closed") | .ts')" \
    "the chat answer's close must carry the time fm-captain-hold.sh logged"
  assert_equals "待決事項「備份加密」已回答：不要，先不加密（經聊天）" \
    "$(state '.updates[] | select(.task == "dec-chat" and .event == "hold.closed") | .text')" \
    "the chat answer's close must say what was answered and through where, with no 'at the latest'"
  assert_equals "待決事項「換路由器」已回答：好（經看板）" \
    "$(state '.updates[] | select(.task == "dec-hand" and .event == "hold.closed") | .text')" \
    "an answer through the page's intake that the page never sent still closes, through the board"
  # The page's lines for the decisions, as the topic page prints them, when asked for.
  [ -z "${FM_TEST_DECISION_LINES:-}" ] ||
    state '.updates[] | select((.task // "" | startswith("dec-")) and (.event | startswith("hold.")))
      | "\(.ts | strflocaltime("%m-%d %H:%M"))  \(.home)/\(.task) \(.text)"' > "$FM_TEST_DECISION_LINES"
  pass "a decision answered on the page, one through its intake by hand and one in chat each leave one opening and one closing"
}

# A second call, under Login (after Billing in 一般), shows next to the first in
# the state the page gets, and its queued item waits on the captain's decision;
# with it gone again only the first is left.
test_a_second_decision_shows_too() {
  cp "$MAIN/data/backlog.md" "$TMP_ROOT/backlog.before"
  awk '{ print } /^## Queued$/ { print "- [ ] call-2 - Another call (repo: sample) (kind: captain) (hold: 再一個？ 選項：好 | 不要) (hold-kind: captain)"; print "  Captain hold set: 2026-07-24T00:00:00Z" }' \
    "$TMP_ROOT/backlog.before" > "$MAIN/data/backlog.md"
  mkdir -p "$MAIN/data/call-2"
  printf 'login 2026-07-01T00:00:00Z\n' > "$MAIN/data/call-2/topic"
  api refresh '{}' >/dev/null
  assert_equals "call-1 call-2" \
    "$(state '[.turns[] | select(.kind == "hold" and (.key | startswith("main\tcall-"))) | .key | sub("^main\t"; "")] | join(" ")')" \
    "both live decisions must be cards in the queue, Billing's first"
  assert_equals false "$(state '[.holds[], .turns[] | has("waits_turn")] | any')" \
    "no decision may be marked as waiting its turn"
  assert_equals "等你決定" "$(state '.queued[] | select(.task == "call-2") | .waiting')" \
    "a queued item held for a decision must say 等你決定"
  cp "$TMP_ROOT/backlog.before" "$MAIN/data/backlog.md"
  api refresh '{}' >/dev/null
  assert_equals "call-1" \
    "$(state '[.turns[] | select(.kind == "hold" and (.key | startswith("main\tcall-"))) | .key | sub("^main\t"; "")] | join(" ")')" \
    "with the second call gone only the first is left"
  pass "a second decision shows next to the first in the page's state"
}

# The one remote name for the phone (contracts 6.2), from no settings file to a
# good one, a malformed one and an empty one, restarting the board each time.
test_remote_name() {
  local name=board-pc.example-tailnet.ts.net login=captain@example.com
  local settings="$MAIN/config/myshape-remote.json" log="$MAIN/state/myshape/service.log"
  local audit="$MAIN/state/myshape/audit.jsonl" phone change
  phone=(-H "Host: $name" -H "X-Forwarded-Host: $name" -H "Tailscale-User-Login: $login")
  change=(-H "$AUTH" -H "$JSON" -H "Origin: https://$name" -d '{}')
  assert_equals 403 "$(status "${phone[@]}" "$BASE/")" "without a settings file the remote name is not this board"
  assert_equals 403 "$(status -H "$AUTH" -H "X-Forwarded-Host: 127.0.0.1:$PORT" "$BASE/api/state")" \
    "a forwarded request under a local name must be refused"
  printf '{"host":"%s","login":"%s"}\n' "$name" "$login" > "$settings"
  t restart >/dev/null
  grep -q "remote access on for $name" "$log" || fail "the service log must say the remote name is on"
  assert_equals 200 "$(status "${phone[@]}" "$BASE/")" "the remote name serves the page to the captain's login"
  assert_equals 200 "$(status "${phone[@]}" -H "$AUTH" "$BASE/api/state")" "the remote name reads the board with the token"
  assert_equals 401 "$(status "${phone[@]}" "$BASE/api/state")" "the remote name still needs the token"
  assert_equals 200 "$(status "${phone[@]}" "${change[@]}" "$BASE/api/refresh")" "the remote name changes with its https origin"
  assert_equals 403 "$(status -H "Host: $name" "$BASE/")" "a request without a Tailscale login must be refused"
  assert_equals 403 "$(status -H "Host: $name" -H 'Tailscale-User-Login: someone@example.com' "$BASE/")" \
    "another Tailscale login must be refused"
  assert_equals 403 "$(status "${phone[@]}" -H 'Tailscale-Funnel-Request: ?1' "$BASE/")" "a Funnel request must be refused"
  assert_equals 403 "$(status "${phone[@]}" -H "$AUTH" -H "$JSON" -H "Origin: http://$name" -d '{}' "$BASE/api/refresh")" \
    "the remote name takes only its https origin"
  assert_equals 403 "$(status -H "Host: $name:8443" -H "Tailscale-User-Login: $login" "$BASE/")" "the remote name with a port is not this board"
  assert_equals 403 "$(status "${phone[@]}" "${change[@]}" "$BASE/api/programs/confirm")" \
    "a program is never confirmed under the remote name"
  assert_equals 403 "$(status "${phone[@]}" -H "$AUTH" "$BASE/api/schedules/result?key=x")" \
    "a linked report is never opened under the remote name"
  assert_equals 404 "$(status -H "$AUTH" "$BASE/api/schedules/result?key=x")" "the PC's own name reaches the linked reports"
  assert_not_equals 403 "$(status -H "$AUTH" -H "$ORIGIN" -H "$JSON" -d '{"role":"feed"}' "$BASE/api/programs/confirm")" \
    "the PC's own name still reaches the program confirmation"
  grep -q '"rejected":"this route is only on the PC"' "$audit" || fail "the refused confirmation must be recorded"
  printf '{"host":"https://%s","login":"%s"}\n' "$name" "$login" > "$settings"
  t restart >/dev/null
  grep -q "remote access off: .*/config/myshape-remote.json host" "$log" || fail "the service log must say why a malformed file is off"
  assert_equals 403 "$(status "${phone[@]}" "$BASE/")" "a malformed settings file must refuse the remote name"
  : > "$settings"
  t restart >/dev/null
  assert_equals 403 "$(status "${phone[@]}" "$BASE/")" "an empty settings file must refuse the remote name"
  assert_equals 200 "$(status -H "$AUTH" "$BASE/api/state")" "the PC's own name works as before"
  grep -q "$TOKEN" "$audit" && fail "the audit log must never contain the token"
  pass "the remote name needs the settings file, the captain's login and no Funnel, and never confirms a program"
}

test_reset_token() {
  t reset-token >/dev/null
  assert_equals 401 "$(status -H "$AUTH" "$BASE/api/state")" "the old token must stop working after a reset"
  assert_equals 200 "$(status -H "Authorization: Bearer $(cat "$MAIN/state/myshape/token")" "$BASE/api/state")" "the new token must work"
  pass "reset-token invalidates the old token at once"
}

fm_test_run test_request_checks test_response_headers_and_exposure test_topic_routes test_merge_takes_two_steps \
  test_answer_takes_two_steps test_messages_and_writes test_quiet_polling_is_not_a_change \
  test_a_machines_reading_only_redraws \
  test_every_change_leaves_a_record test_decisions_open_and_close_once test_a_second_decision_shows_too \
  test_remote_name test_reset_token
t stop >/dev/null
