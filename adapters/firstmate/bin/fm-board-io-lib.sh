#!/usr/bin/env bash
# Firstmate's side of the board's two contracts (myshape/spec/contracts.markdown
# section 7): the feed, which prints one home's report or some tasks' tags,
# and the deliverer, which carries out one action record from the page.
# Sourced by bin/fm-board.sh only; defines functions and has no side effects
# on source.
#
# The caller must already have sourced fm-secondmate-registry-lib.sh,
# myshape-lib.sh and fm-timeout-lib.sh, and set SCRIPT_DIR, SELF, DATA and
# FM_HOME (exported).
#
# feed <home> <offset> <prefix-sha256> [<closed-offset> <closed-sha256>] runs
# this home's reader for <home>:
#   main                      fm-topic-board-read.sh <offset> <sha>
#   a local secondmate        fm-topic-board-read.sh --in-home <id> <offset> <sha>
#   a remote secondmate       fm-on.sh <id> fm-topic-board-read.sh <offset> <sha>
# with "--closed-since <closed-offset> <closed-sha256>" before <offset> when the
# board passed that cursor, which it does only for a home whose last report
# carried closed_cursor, so a home on older code never gets the extra arguments.
# and adds what the board asks of an aggregator: the aggregator block (main
# only), a ledger_hint for a home whose ledger is off, and read hints of 60 s
# and 400 s for remote secondmates. The main home's report also carries the
# metrics block with this machine's Claude usage (fmb_usage_metrics) and the
# machines block of every machine's resources (fmb_machines_block). Exit 0
# prints the report; 4 says the home cannot report, with one line on stderr:
# the remote checkout has no reader, or
# the reader found the Firstmate it runs on missing a capability it needs (the
# reader's own exit 4 and line, passed on unchanged; for a remote home its own
# code root's); 2 an unknown home; any other code is the reader's own failure.
#
# topics <home> <task-id>... prints {"topics": {"<task-id>": "<tag file>"}}, the
# tag files the full report's topics would carry for those tasks, read from
# data/<task-id>/topic in <home>: main, or a local secondmate's home. A task
# without a tag file is left out. A remote secondmate is exit 2, as is an
# unknown home or a malformed task id, so the board reads the whole home.
#
# deliver reads one action record on stdin and prints one outcome line,
# {"outcome":"delivered|handled_elsewhere|retry|failed"[,"error":…]}, always
# exiting 0 once it has an outcome. Each kind runs:
#   message, notice  fm-inbox.sh note --request-id tb-<id> -, except that a
#                    todo.closed the aggregator caused itself is delivered
#                    without a note.
#   direct           fm-send.sh <task> <text> (main) or
#                    fm-send.sh <id> --fire-and-forget <16 hex> 轉給 <task>：<text>
#   answer           fm-captain-hold.sh answers --source myshape (main),
#                    fm-board.sh --in-home <id> answers (local),
#                    fm-on.sh --stdin <id> fm-captain-hold.sh answers --source myshape
#                    (remote); then the note tb-<id>-note
#   tag              fm-board.sh tag, --in-home <id> tag, or fm-on.sh <id> fm-board.sh tag
#                    after fm-dispatch-plan.sh queues-push --to <id> (remote; its result is ignored)
# A repeat of the same id is safe for every kind but direct: notes are keyed
# by request id, an identical answer is answered "closed:" again, and a tag
# already in place is rewritten to the same topic.
#
# machines-refresh takes one fleet reading for the machines block; a feed of
# main starts it (fmb_machines_kick), and nothing else needs to.

FMB_NOT_ON_FORK=(
  "command is not tracked by the configured remote root"
  "command is not a genuine executable in the configured remote root"
)
FMB_NOT_ON_FORK_LINE="還沒換到 fork：在那台的 code root 加上 fork remote、寫 config/self-update-source 為「fork carry」，再回主 home 跑 /updatefirstmate。它的 agent 不會顯示。"
FMB_AGGREGATOR='{"name":"firstmate","label":"first mate","update_hint":"請在主 home 跑 /updatefirstmate。"}'
FMB_ERROR_MAX=600

# The Claude usage the main home's report carries (fmb_usage_metrics): how long
# quota-axi may take, how old a reading it may reuse instead of asking the
# vendor (so the board's reads do not each ask), how long the board counts a
# reading as current, and the used percentages the severity hint starts at.
FMB_USAGE_BOUND_S=10
FMB_USAGE_MAX_AGE_S=300
FMB_USAGE_STALE_S=600
FMB_USAGE_WARN=80
FMB_USAGE_CRITICAL=95
# quota-axi's --json report on stdin, slurped, to the board's metrics block:
# one group per Claude lane it reports, "ok" only for a fresh reading ("stale"
# for a stale cached one, else "unavailable"), and for
# such a lane one metric per window that reports a percentage: the used
# percentage, its reset, and when the vendor answered (the report's own time
# for a reading taken just now). A lane that is not fresh gets no number, only
# its status and error as the group's note. Nothing else of the report, such
# as a remedy command (which names paths), is passed on.
# shellcheck disable=SC2016 # jq variables, not shell ones.
FMB_USAGE_JQ='
  def plain: gsub("[[:cntrl:]\u202a-\u202e\u2066-\u2069]"; " ");
  def idpart: gsub("[^A-Za-z0-9._:-]"; "-");
  def fresh: .state.status == "fresh" and (.state.stale | not);
  def gstate: if fresh then "ok" elif .state.status == "stale" or .state.stale == true then "stale"
              else "unavailable" end;
  def lane: (.accountKey // (.accountKeys // [])[0] // "default") | tostring;
  def gid: "claude:" + (lane | idpart | .[0:96]);
  def glabel: lane | if . == "default" then "Claude"
                     else "Claude · " + (plain | if length > 60 then .[0:59] + "…" else . end) end;
  def wlabel: {"five_hour": "5 小時", "seven_day": "7 天"}[.id]
              // (.label | tostring | plain | .[0:80]);
  def used: (100 - .percentRemaining) * 10 | round / 10
            | if . < 0 then 0 elif . > 100 then 100 else . end;
  def severity: if . >= $critical then "critical" elif . >= $warn then "warn" else "normal" end;
  def note: if fresh then ""
            else "quota-axi：" + (.state.status // "?" | tostring)
                 + (if .state.error then "（" + (.state.error | tostring) + "）" else "" end)
                 | plain | .[0:200] end;
  def when: if type == "string" then . else null end;
  if length != 1 or (.[0] | type) != "object" then error("not one report") else .[0] end
  | . as $report
  | [.providers[]? | select(.provider == "claude")] as $lanes
  | {v: 1, stale_after_s: $stale,
     groups: (if ($lanes | length) == 0
              then [{id: "claude", label: "Claude", state: "unavailable",
                     note: "quota-axi 沒有回報 Claude。"}]
              else [$lanes[] | {id: gid, label: glabel, state: gstate, note: note}]
              end),
     items: [$lanes[] | select(fresh) | gid as $group
             | ((.state.refreshedAt | when) // ($report.generatedAt | when)) as $at
             | .windows[]? | select(.percentRemaining | type == "number") | used as $used
             | {id: ($group + "." + (.id | tostring | idpart) | .[0:128]),
                group: $group, label: wlabel,
                value: $used, unit: "%", severity: ($used | severity)}
               + (if $at == null then {} else {measured_at: $at} end)
               + (if (.resetsAt | when) == null then {} else {resets_at: .resetsAt} end)]}'

# fmb_registry_remote <id>: prints 1 for a remote registered secondmate, 0 for
# a local one; returns 1 when <id> is not registered.
fmb_registry_remote() {
  tb_valid_id "$1" || return 1
  secondmate_registry_field "$DATA/secondmates.md" "$1" remote 2>/dev/null
}

# fmb_ledger_hint <home> <remote>: the line the board shows when the home's ledger is off.
fmb_ledger_hint() {
  local command="bin/fm-board.sh setup"
  if [ "$1" != main ]; then
    command="bin/fm-board.sh --in-home $1 setup"
    [ "$2" != 1 ] || command="bin/fm-on.sh $1 fm-board.sh setup"
  fi
  printf '%s\n' "home $1 的帳本未開，它的 task 不會有更新。在主 home 的終端機跑 $command"
}

# fmb_decorate <home> <remote> [<metrics> [<machines>]]: the reader's report on
# stdin, with this side's additions; <metrics> and <machines> are the blocks to
# add, if any.
fmb_decorate() {
  jq -c --arg home "$1" --arg hint "$(fmb_ledger_hint "$1" "$2")" --argjson agg "$FMB_AGGREGATOR" \
    --argjson metrics "${3:-null}" --argjson machines "${4:-null}" '
    (if .ledger_enabled == false then . + {ledger_hint: $hint} else . end)
    | if $home == "main" then
        . + {aggregator: $agg}
        | .secondmates = [(.secondmates // [])[]
            | if .remote == true then . + {read_every_s: 60, read_timeout_s: 400} else . end]
      else . end
    | if $metrics == null then . else . + {metrics: $metrics} end
    | if $machines == null then . else . + {machines: $machines} end'
}

# fmb_usage_unavailable <note>: a metrics block that says the usage could not be read, and why.
fmb_usage_unavailable() {
  jq -cn --arg note "$1" --argjson stale "$FMB_USAGE_STALE_S" \
    '{v: 1, stale_after_s: $stale,
      groups: [{id: "claude", label: "Claude", state: "unavailable", note: $note}], items: []}'
}

# fmb_usage_metrics: print the metrics block of this machine's Claude usage for
# the main home's report (myshape/spec/status-metrics.markdown). quota-axi is
# the only source: it runs with --no-credential-refresh and a --max-age bound,
# never with --allow-keychain-prompt, --allow-claude-inference or --full, and
# within FMB_USAGE_BOUND_S. This side reads no credential or token itself.
# When quota-axi is missing, slow, fails or prints what this cannot read, the
# block says so instead of carrying numbers; the read of the home goes on.
# It always prints one JSON object and returns 0.
fmb_usage_metrics() {
  local out rc=0
  if ! command -v quota-axi >/dev/null 2>&1; then
    fmb_usage_unavailable "這台機器沒有 quota-axi，看不到 Claude 的用量。"
    return 0
  fi
  out=$(fm_run_timed "$FMB_USAGE_BOUND_S" quota-axi --provider claude --json \
    --no-credential-refresh --max-age "$FMB_USAGE_MAX_AGE_S" < /dev/null 2>/dev/null) || rc=$?
  if fm_timed_out "$rc"; then
    fmb_usage_unavailable "quota-axi 在 ${FMB_USAGE_BOUND_S} 秒內沒有回答，這次沒有用量。"
    return 0
  fi
  # Exit 1 means quota-axi could read no provider, and it still prints its report.
  case "$rc" in
    0 | 1) ;;
    *)
      fmb_usage_unavailable "quota-axi 讀取失敗（exit $rc），這次沒有用量。"
      return 0
      ;;
  esac
  printf '%s\n' "$out" | jq -cs --argjson stale "$FMB_USAGE_STALE_S" \
    --argjson warn "$FMB_USAGE_WARN" --argjson critical "$FMB_USAGE_CRITICAL" \
    "$FMB_USAGE_JQ" 2>/dev/null ||
    fmb_usage_unavailable "quota-axi 的輸出讀不懂，這次沒有用量。"
}

# The machines block of the main home's report (myshape/spec/contracts.markdown
# section 4.2): each machine's resources, read in the background from
# fm-fleet-capacity.sh and saved in state/myshape/machines.json, so a feed
# never waits for the fleet. A feed of main starts one refresh when the saved
# reading is older than FMB_MACHINES_REFRESH_S and none is running, and hands
# the board the saved reading as it stands. The refresh holds a lock (one run at
# a time; a second exits at once), runs under nice -n 19, is bounded by
# FMB_MACHINES_BOUND_S, and is started with setsid with its output on /dev/null,
# so the board stopping a slow feed neither stops it nor waits for it. Without
# setsid or flock the feed runs the refresh itself, still bounded.
# A machine whose route fails keeps its last reading, marked unreachable with
# a plain reason and what to do; a machine no route names any more is dropped.
FMB_MACHINES_REFRESH_S=60
FMB_MACHINES_BOUND_S=90
FMB_MACHINES_STALE_S=120
FMB_MACHINES_VERSION=1
FMB_MACHINES_LOCAL_LABEL="本 PC"
FMB_MACHINES_FILE_SCHEMA="fm-board-machines.v1"

# The saved reading (or null), this run's fleet document (or null), the reason
# the run failed as a whole, the time, this machine's label and its local homes,
# to the next saved reading: {schema, attempt_epoch, route_of {route: machine},
# machines [the block's machine entries, in card order]}.
# shellcheck disable=SC2016 # jq variables, not shell ones.
FMB_MACHINES_MERGE_JQ='
  def plain: tostring | gsub("[[:cntrl:]‪-‮⁦-⁩]"; " ") | .[0:160];
  def num: if type == "number" then . else null end;
  def unreachable($label; $why):
    $why | plain
    | if startswith("timed out") then
        "連不上 \($label)（逾時）。通常會自己恢復，不用做什麼；超過 10 分鐘還是這樣，請看 \($label) 有沒有開機。"
      elif startswith("remote transport unavailable") then
        "連不上 \($label)（ssh 連線失敗）。請看 \($label) 有沒有開機、網路通不通；恢復後這裡會自己更新。"
      else "\($label) 的容量程式出錯（\(.)）。請告訴 firstmate 檢查 \($label)。" end;
  def phones_fault($why):
    ($why | plain) as $w
    | ($w | capture("^host facts (?<s>[0-9]+) s old$")? // null) as $old
    | if $old != null then "手機清單 \(($old.s | tonumber) / 60 | floor) 分鐘沒更新"
      else "手機清單讀不到（\($w)）" end;
  ($prev | if type == "object" and .schema == $schema then . else {route_of: {}, machines: []} end) as $p
  | ([$p.machines[] | {key: .id, value: .}] | from_entries) as $old
  | ($fleet | if type == "object" and (.routes | type) == "array" then .routes else null end) as $routes
  | if $routes == null then
      {schema: $schema, attempt_epoch: $now, route_of: $p.route_of,
       machines: [$p.machines[] | . + {state: "unreachable",
         note: "這次沒有讀完各機器（\($fail | plain)）。通常下一次會恢復；一直這樣請告訴 firstmate。"}]}
    else
      ([$routes | to_entries[] | .value + {pos: (if .value.source == "local" then -1
          elif .value.source == "config" then .key else 1000 + .key end)}]) as $rs
      | ([$rs[] | select(.status == "ok") | .claims.items[]?]) as $claims
      | ([$rs[] | select(.status == "ok" and (.capacity.machine | type) == "string")
          | .capacity as $c
          | {id: $c.machine, pos, source,
             # The local route is named "local" when it fails and by its home id when it reads.
             route: (if .source == "local" then "local" else .route end),
             label: (if .source == "local" then $label else .route end),
             wsl: (if ($c.wsl | type) == "boolean" then $c.wsl else null end),
             homes: ([$c.home] + (if .source == "local" then $local_homes else [] end)),
             resources: {load1: ($c.pressure.load1 | num), threads: ($c.threads | num),
               fleet_threads: ($c.threads | num),
               memory: {linux: {avail_gb: ($c.pressure.avail_gb | num), total_gb: ($c.pressure.total_gb | num)}},
               disks: [$c.pressure.disks[]? | {label: (.label | plain), free_gb: (.free_gb | num), total_gb: (.total_gb | num)}],
               work: {count: ($c.lanes.machine | num), items: [$c.lanes.ids[]? | {home: $c.home, task: .}]}},
             phones: .phones}]) as $readings
      | ([$readings | group_by(.id)[] | sort_by(.pos)
          | . as $g | $g[0] as $first
          | ([$g[] | select(.source == "config")][0].label // $first.label) as $lab
          | ([$g[] | .phones | select(.status == "ok")][0]
             // [$g[] | .phones | select(.status == "unknown")][0] // null) as $ph
          | {id: $first.id, label: (if $first.source == "local" then $label else $lab end),
             state: "ok", note: "", measured_epoch: $now, wsl: $first.wsl, pos: $first.pos,
             homes: ([$g[].homes[]] | reduce .[] as $h ([]; if index($h) then . else . + [$h] end)),
             resources: ($first.resources + {work: {
               count: ([$g[].resources.work.count | select(. != null)] | max),
               items: [$g[].resources.work.items[]]}})}
            + (if $ph == null then {}
               elif $ph.status == "ok" then {phones: {state: "ok", note: "",
                 measured_epoch: ($now - ($ph.age_s // 0)),
                 devices: [$ph.devices[] | . as $d | $d + {claimed_by:
                   [$claims[] | select(.device == $d.serial) | {home, task}]}]}}
               else {phones: {state: "fault", note: phones_fault($ph.reason),
                 measured_epoch: ($old[$first.id].phones.measured_epoch // null),
                 devices: ($old[$first.id].phones.devices // [])}} end)]) as $ok
      | ([$ok[].id]) as $ok_ids
      | ($p.route_of + ([$readings[] | {key: .route, value: .id}] | from_entries)) as $route_of
      | ([$rs[] | select(.status != "ok")
          | . as $r
          # A registered route is named by its home id, so a reading of that
          # home through another route names its machine.
          | ($route_of[$r.route] // ([$readings[] | select(.homes[0] == $r.route) | .id][0]) // null) as $mid
          | if $mid != null and ($ok_ids | index($mid)) then empty
            elif $mid != null and $old[$mid] != null then
              $old[$mid] + {state: "unreachable", note: unreachable($old[$mid].label; $r.reason), pos: $r.pos}
            else {id: $r.route, label: $r.route, state: "unreachable", note: unreachable($r.route; $r.reason),
                  measured_epoch: null, wsl: null, homes: [], pos: $r.pos} end]
         | group_by(.id) | map(.[0])) as $lost
      | {schema: $schema, attempt_epoch: $now, route_of: $route_of,
         machines: ([$ok[], $lost[]] | sort_by(.pos) | map(del(.pos)))}
    end'

fmb_machines_dir() { printf '%s\n' "$STATE/myshape"; }

# fmb_local_home_ids: a JSON array of this machine's homes the board reads:
# main and every local registered secondmate.
fmb_local_home_ids() {
  local reg="$DATA/secondmates.md" line ids="main"
  if [ -f "$reg" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in '- '*) ;; *) continue ;; esac
      secondmate_registry_parse_line "$line" || continue
      [ "$SECONDMATE_REGISTRY_REMOTE" -eq 1 ] || ids="$ids $SECONDMATE_REGISTRY_ID"
    done < "$reg"
  fi
  # shellcheck disable=SC2086 # one word per id
  printf '%s\n' $ids | jq -Rsc 'split("\n") | map(select(. != ""))'
}

# fmb_file_age <file>: whole seconds since <file> changed; fails when it has no time.
fmb_file_age() {
  local m
  m=$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null) || return 1
  case "$m" in '' | *[!0-9]*) return 1 ;; esac
  printf '%s\n' "$(($(date +%s) - m))"
}

# cmd_machines_refresh: one fleet reading merged into the saved one. It exits 0
# at once when another run holds the lock; otherwise it always writes a saved
# reading, so the next feed waits FMB_MACHINES_REFRESH_S before trying again.
cmd_machines_refresh() {
  local dir file fleet rc=0 fail="" prev next
  [ "$#" -eq 0 ] || usage_error "machines-refresh 不收參數"
  dir=$(fmb_machines_dir)
  file="$dir/machines.json"
  mkdir -p "$dir"
  exec 9> "$dir/machines.lock"
  flock -n 9 || return 0
  fleet=$(fm_run_timed "$FMB_MACHINES_BOUND_S" "$SCRIPT_DIR/fm-fleet-capacity.sh" --json < /dev/null 2>/dev/null) || rc=$?
  # Exit 1 is a board with a malformed route line, still a document.
  if fm_timed_out "$rc"; then
    fail="${FMB_MACHINES_BOUND_S} 秒內沒有讀完"
  elif [ "$rc" -gt 1 ]; then
    fail="讀取失敗，exit $rc"
  elif ! jq -e 'type == "object"' <<< "$fleet" > /dev/null 2>&1; then
    fail="讀到的內容看不懂"
  fi
  [ -z "$fail" ] || fleet=null
  prev=$(jq -c . "$file" 2>/dev/null) || prev=null
  [ -n "$prev" ] || prev=null
  next=$(jq -cn --argjson prev "$prev" --argjson fleet "$fleet" --arg fail "$fail" \
    --argjson now "$(date +%s)" --arg label "$FMB_MACHINES_LOCAL_LABEL" \
    --argjson local_homes "$(fmb_local_home_ids)" --arg schema "$FMB_MACHINES_FILE_SCHEMA" \
    "$FMB_MACHINES_MERGE_JQ") || return 1
  printf '%s\n' "$next" > "$file.tmp.$$" && mv -f "$file.tmp.$$" "$file"
}

# fmb_machines_kick: start one background refresh when the saved reading is
# missing or older than FMB_MACHINES_REFRESH_S and no run holds the lock.
fmb_machines_kick() {
  local dir age
  dir=$(fmb_machines_dir)
  if age=$(fmb_file_age "$dir/machines.json") && [ "$age" -ge 0 ] &&
    [ "$age" -lt "$FMB_MACHINES_REFRESH_S" ]; then
    return 0
  fi
  mkdir -p "$dir" 2> /dev/null || return 0
  if command -v setsid > /dev/null 2>&1 && command -v flock > /dev/null 2>&1; then
    flock -n "$dir/machines.lock" true 2> /dev/null || return 0
    setsid nice -n 19 "$SELF" machines-refresh < /dev/null > /dev/null 2>&1 &
  else
    nice -n 19 "$SELF" machines-refresh < /dev/null > /dev/null 2>&1 || true
  fi
}

# fmb_machines_block: the machines block from the saved reading; without one,
# a block with no machines that says why.
fmb_machines_block() {
  local file
  file="$(fmb_machines_dir)/machines.json"
  if jq -ce --arg schema "$FMB_MACHINES_FILE_SCHEMA" --argjson v "$FMB_MACHINES_VERSION" \
    --argjson stale "$FMB_MACHINES_STALE_S" '
      select(type == "object" and .schema == $schema)
      | {v: $v, stale_after_s: $stale, generated_epoch: .attempt_epoch, machines: .machines}' \
    "$file" 2> /dev/null; then
    return 0
  fi
  jq -cn --argjson v "$FMB_MACHINES_VERSION" --argjson stale "$FMB_MACHINES_STALE_S" \
    '{v: $v, stale_after_s: $stale, generated_epoch: null, machines: [],
      note: "還沒讀過各機器的資源；第一次讀取已經開始，約一分鐘後會出現。"}'
}

cmd_feed() {
  local home=${1:-} offset=${2:-} sha=${3:-} remote out err rc=0
  local -a closed=()
  [ "$#" -eq 3 ] || [ "$#" -eq 5 ] ||
    usage_error "feed 的用法是 <home> <offset> <prefix-sha256> [<closed-offset> <closed-sha256>]"
  fmb_check_cursor "$offset" "$sha"
  if [ "$#" -eq 5 ]; then
    fmb_check_cursor "$4" "$5"
    closed=(--closed-since "$4" "$5")
  fi
  if [ "$home" = main ]; then
    out=$("$SCRIPT_DIR/fm-topic-board-read.sh" ${closed[@]+"${closed[@]}"} "$offset" "$sha") || exit $?
    fmb_machines_kick
    printf '%s\n' "$out" | fmb_decorate main 0 "$(fmb_usage_metrics)" "$(fmb_machines_block)"
    return
  fi
  remote=$(fmb_registry_remote "$home") || {
    printf '%s\n' "feed：$home 不是已註冊的 secondmate" >&2
    exit 2
  }
  if [ "$remote" = 0 ]; then
    out=$("$SCRIPT_DIR/fm-topic-board-read.sh" --in-home "$home" ${closed[@]+"${closed[@]}"} "$offset" "$sha") || exit $?
  else
    err=$(mktemp "${TMPDIR:-/tmp}/fm-board-feed.XXXXXX")
    out=$("$SCRIPT_DIR/fm-on.sh" "$home" fm-topic-board-read.sh ${closed[@]+"${closed[@]}"} "$offset" "$sha" 2>"$err") || rc=$?
    if [ "$rc" -ne 0 ]; then
      if grep -qF -e "${FMB_NOT_ON_FORK[0]}" -e "${FMB_NOT_ON_FORK[1]}" "$err"; then
        rm -f "$err"
        printf '%s\n' "$FMB_NOT_ON_FORK_LINE" >&2
        exit 4
      fi
      cat "$err" >&2
      rm -f "$err"
      exit "$rc"
    fi
    rm -f "$err"
  fi
  printf '%s\n' "$out" | fmb_decorate "$home" "$remote"
}

cmd_topics() {
  local home=${1:-} task dir remote
  local -a files=()
  [ "$#" -ge 2 ] || usage_error "topics 的用法是 <home> <task-id>..."
  shift
  for task in "$@"; do
    [[ "$task" =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] || usage_error "task id 格式不對：$task"
  done
  dir=$DATA
  if [ "$home" != main ]; then
    remote=$(fmb_registry_remote "$home") || usage_error "topics：$home 不是已註冊的 secondmate"
    [ "$remote" = 0 ] || usage_error "topics：$home 是遠端的 secondmate，看板改讀整個 home"
    dir=$(tb_local_secondmate_home "$DATA/secondmates.md" "$home") || exit 1
    dir=$dir/data
  fi
  for task in "$@"; do files+=("$dir/$task/topic"); done
  tb_tag_files_json "${files[@]}" | jq -c '{topics: .}'
}

# fmb_check_cursor <offset> <sha>: refuses a cursor the reader would refuse.
fmb_check_cursor() {
  case "$1" in '' | *[!0-9]*) usage_error "offset 要是非負整數：$1" ;; esac
  [ "$2" = - ] || [[ "$2" =~ ^[0-9a-f]{64}$ ]] || usage_error "prefix-sha256 要是 64 位十六進位或 -"
}

# fmb_outcome <outcome> [error]: the one outcome line.
fmb_outcome() {
  jq -cn --arg outcome "$1" --arg error "${2:-}" \
    '{outcome: $outcome} + (if $error == "" then {} else {error: $error} end)'
}

# fmb_run <stdin-text> <command...>: runs the command with exactly <stdin-text>
# (no newline added) on stdin; leaves FMB_CODE, FMB_OUT and FMB_ERR.
fmb_run() {
  local input=$1 dir
  shift
  dir=$(mktemp -d "${TMPDIR:-/tmp}/fm-board-deliver.XXXXXX")
  printf '%s' "$input" > "$dir/in"
  FMB_CODE=0
  "$@" < "$dir/in" > "$dir/out" 2> "$dir/err" || FMB_CODE=$?
  FMB_OUT=$(cat "$dir/out")
  FMB_ERR=$(cat "$dir/err")
  rm -rf "$dir"
}

# fmb_error_text: the last run's stderr, else its stdout, else its exit code.
fmb_error_text() {
  local text=$FMB_ERR
  [ -n "${text//[[:space:]]/}" ] || text=$FMB_OUT
  [ -n "${text//[[:space:]]/}" ] || text="exit $FMB_CODE"
  printf '%s' "${text:0:$FMB_ERROR_MAX}"
}

# fmb_field <record> <jq path>: one string field of the record, "" when absent.
fmb_field() {
  jq -r "($2)? // \"\" | if type == \"string\" then . else tostring end" <<< "$1" 2>/dev/null || true
}

# fmb_note <request-id> <body>: hands firstmate a note and prints the outcome.
fmb_note() {
  fmb_run "$2" "$SCRIPT_DIR/fm-inbox.sh" note --request-id "$1" -
  case "$FMB_CODE" in
    0) fmb_outcome delivered ;;
    # Saved but firstmate was not woken; replaying the same request id wakes it.
    3) fmb_outcome retry "$(fmb_error_text)" ;;
    *) fmb_outcome failed "$(fmb_error_text)" ;;
  esac
}

# fmb_request_id <record> [suffix]: the note's request id, tb-<write id>[suffix].
fmb_request_id() {
  printf 'tb-%s%s\n' "$(fmb_field "$1" .id)" "${2:-}"
}

fmb_deliver_message() {
  local body
  tb_valid_id "$(fmb_field "$1" .topic.id)" && [ -n "$(fmb_field "$1" .topic.name)" ] ||
    { fmb_outcome failed "訊息沒有議題"; return; }
  body="［議題：$(fmb_field "$1" .topic.name)（$(fmb_field "$1" .topic.id)）］"$'\n'"$(fmb_field "$1" .text)"
  fmb_note "$(fmb_request_id "$1")" "$body"
}

# fmb_hex16 <text>: the first 16 hex digits of the text's SHA-256.
fmb_hex16() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$1" | sha256sum | cut -c1-16
  else
    printf '%s' "$1" | shasum -a 256 | cut -c1-16
  fi
}

fmb_deliver_direct() {
  local home task text remote lead='^[[:space:]]*[/$!-]'
  home=$(fmb_field "$1" .home)
  task=$(fmb_field "$1" .task)
  text=$(fmb_field "$1" .text)
  tb_valid_id "$task" || { fmb_outcome failed "task id 格式不對：$task"; return; }
  [[ ! "$text" =~ $lead ]] && [ -n "${text//[[:space:]]/}" ] ||
    { fmb_outcome failed "訊息是空的，或以 /、\$、! 或 - 開頭"; return; }
  if [ "$home" = main ]; then
    fmb_run "" "$SCRIPT_DIR/fm-send.sh" "$task" "$text"
    [ "$FMB_CODE" -ne 0 ] || { fmb_outcome delivered; return; }
    case "$FMB_ERR$FMB_OUT" in
      *"is not resolvable"*) fmb_outcome failed "這個 worker 已經結束或找不到，訊息沒有送出。" ;;
      *) fmb_outcome failed "$(fmb_error_text)" ;;
    esac
    return
  fi
  remote=$(fmb_registry_remote "$home") || { fmb_outcome failed "不認得 home $home"; return; }
  fmb_run "" "$SCRIPT_DIR/fm-send.sh" "$home" --fire-and-forget \
    "$(fmb_hex16 "$(fmb_field "$1" .id)")" "轉給 $task：$text"
  if [ "$FMB_CODE" -eq 0 ]; then
    fmb_outcome delivered
  elif [ "$FMB_CODE" -eq 3 ] && [ "$remote" = 1 ]; then
    # fm-send.sh retried once and the remote delivery is still unconfirmed.
    fmb_outcome retry "$(fmb_error_text)"
  else
    fmb_outcome failed "$(fmb_error_text)"
  fi
}

# fmb_answer_verdict <task> <remote>: what the last answers run said about
# <task>: "closed", or an outcome line.
fmb_answer_verdict() {
  local task=$1 remote=$2 line verdict=""
  while IFS= read -r line; do
    line=$(printf '%s' "$line" | sed -E 's/^[[:space:]]+|[[:space:]]+$//g')
    [ "$line" != "closed: $task" ] || { printf 'closed\n'; return; }
    case "$line" in "skipped: $task "* | "refused: $task "*) [ -n "$verdict" ] || verdict=$line ;; esac
  done <<< "$FMB_OUT"
  case "$verdict" in
    *"(already closed)"* | *"records a different captain decision"* | *"(not held for the captain)"*)
      fmb_outcome handled_elsewhere ;;
    ?*) fmb_outcome failed "$verdict" ;;
    *)
      if [ "$remote" = 1 ] && [ "$FMB_CODE" -eq 255 ]; then
        fmb_outcome retry "$(fmb_error_text)"
      else
        fmb_outcome failed "$(fmb_error_text)"
      fi
      ;;
  esac
}

fmb_deliver_answer() {
  local home task answer label mode name remote=0 line verdict
  home=$(fmb_field "$1" .home)
  task=$(fmb_field "$1" .task)
  answer=$(fmb_field "$1" .answer)
  label=$(fmb_field "$1" .label)
  mode=$(fmb_field "$1" .mode)
  tb_valid_id "$task" && [ -n "$answer" ] || { fmb_outcome failed "作答紀錄不完整"; return; }
  case "$mode" in done | release) ;; *) fmb_outcome failed "mode 只能是 done 或 release"; return ;; esac
  case "$answer$label" in *$'\t'* | *$'\n'*) fmb_outcome failed "答案與選項只能有一行，不能有 tab"; return ;; esac
  line="$task"$'\t'"$answer"$'\t'"$label"$'\t'"$mode"$'\n'
  if [ "$home" = main ]; then
    fmb_run "$line" "$SCRIPT_DIR/fm-captain-hold.sh" answers --source myshape
  else
    remote=$(fmb_registry_remote "$home") || { fmb_outcome failed "不認得 home $home"; return; }
    if [ "$remote" = 0 ]; then
      fmb_run "$line" "$SELF" --in-home "$home" answers
    else
      fmb_run "$line" "$SCRIPT_DIR/fm-on.sh" --stdin "$home" fm-captain-hold.sh answers --source myshape
    fi
  fi
  verdict=$(fmb_answer_verdict "$task" "$remote")
  [ "$verdict" = closed ] || { printf '%s\n' "$verdict"; return; }
  name=$(fmb_field "$1" .topic.name)
  fmb_note "$(fmb_request_id "$1" -note)" "［議題：${name:-未分類}］已在看板回答 $home/$task：$answer"
}

# fmb_deliver_notice <record>: a notice is a note, except that an item the
# aggregator closed itself needs no note.
fmb_deliver_notice() {
  local id
  if [ "$(fmb_field "$1" .event)" = todo.closed ]; then
    id=$(fmb_field "$1" .item.id)
    tb_valid_id "$id" || { fmb_outcome failed "項目 id 格式不對：$id"; return; }
    [ "$(fmb_field "$1" .by)" = captain ] || { fmb_outcome delivered; return; }
  fi
  fmb_note "$(fmb_request_id "$1")" "$(fmb_field "$1" .text)"
}

fmb_deliver_tag() {
  local home task topic remote=0
  home=$(fmb_field "$1" .home)
  task=$(fmb_field "$1" .task)
  topic=$(fmb_field "$1" .topic)
  if ! tb_valid_id "$task" || ! tb_valid_id "$topic"; then
    fmb_outcome failed "task 或議題 id 格式不對"
    return
  fi
  if [ "$home" = main ]; then
    fmb_run "" "$SELF" tag "$task" "$topic"
  else
    remote=$(fmb_registry_remote "$home") || { fmb_outcome failed "不認得 home $home"; return; }
    if [ "$remote" = 0 ]; then
      fmb_run "" "$SELF" --in-home "$home" tag "$task" "$topic"
    else
      # The mate checks the topic against its queue copy, so send it the board's current one first.
      "$SCRIPT_DIR/fm-dispatch-plan.sh" queues-push --to "$home" </dev/null >/dev/null 2>&1 || true
      fmb_run "" "$SCRIPT_DIR/fm-on.sh" "$home" fm-board.sh tag "$task" "$topic"
    fi
  fi
  if [ "$FMB_CODE" -eq 0 ]; then
    fmb_outcome delivered
  elif [ "$remote" = 1 ] && [ "$FMB_CODE" -eq 255 ]; then
    fmb_outcome retry "$(fmb_error_text)"
  else
    fmb_outcome failed "$(fmb_error_text)"
  fi
}

cmd_deliver() {
  local record kind
  [ "$#" -eq 0 ] || usage_error "deliver 不收參數，動作紀錄從 stdin 讀"
  IFS= read -r record || [ -n "$record" ] || { fmb_outcome failed "沒有收到動作紀錄"; return; }
  jq -e 'type == "object" and .v == 1 and (.id | type == "string") and (.kind | type == "string")' \
    <<< "$record" >/dev/null 2>&1 || { fmb_outcome failed "動作紀錄不是合法的 JSON 物件"; return; }
  kind=$(fmb_field "$record" .kind)
  case "$kind" in
    message) fmb_deliver_message "$record" ;;
    notice) fmb_deliver_notice "$record" ;;
    direct) fmb_deliver_direct "$record" ;;
    answer) fmb_deliver_answer "$record" ;;
    tag) fmb_deliver_tag "$record" ;;
    *) fmb_outcome failed "不認得的動作：$kind" ;;
  esac
}
