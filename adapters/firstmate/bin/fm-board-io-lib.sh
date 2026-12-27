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
# machines block of every machine's resources (fmb_machines_block). Each home's
# report is also kept here as one status per task (fmb_agents_save), which the
# machines block shows; what the reader adds for it (tasks[].agent) is not
# handed to the board. Exit 0
# prints the report; 4 says the home cannot report, with one line on stderr:
# the remote checkout has no reader, or
# the reader found the Firstmate it runs on missing a capability it needs (the
# reader's own exit 4 and line, passed on unchanged; for a remote home its own
# code root's, and only that line); 2 an unknown home; any other code is the
# reader's own failure, or for a remote home fm-on.sh's. A failed remote read
# keeps its code, and stderr is one fixed sentence in place of the raw text
# (fmb_remote_read_failed).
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
# A write to a remote home that is not confirmed there (fm-on.sh's 255 with no
# verdict line, fm-send.sh's 3) is a retry whose error is one fixed sentence in
# place of the raw text (fmb_remote_unconfirmed).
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
FMB_QUESTION_CHANGED="問題在你回答之後改過，這個答案沒有用在新的問題上。請看卡上現在的問題再回答。"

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
# add, if any. The machines block reaches jq through a file, not an argument:
# at the board's limits it is larger than one argument may be.
fmb_decorate() {
  jq -c --arg home "$1" --arg hint "$(fmb_ledger_hint "$1" "$2")" --argjson agg "$FMB_AGGREGATOR" \
    --argjson metrics "${3:-null}" --slurpfile machines <(printf '%s\n' "${4:-null}") '
    ($machines | if length == 1 then .[0] else null end) as $machines
    | del(.tasks[]?.agent)
    | (if .ledger_enabled == false then . + {ledger_hint: $hint} else . end)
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

# The status of each piece of work on the machines block: every home's report
# passes through cmd_feed, which keeps one file per home,
# state/fm-board/agents/<home>.json, {schema, home, report_epoch, tasks {<task
# id>: {status[, since][, also_running]}}}: the group of each task that is not
# a secondmate (FMB_AGENTS_JQ), when it came into it, and when this side had
# read the report. No title, detail or path is kept. One file per home, so two
# feeds never write one file; each is written with a rename, 0600 in a 0700
# directory. The block joins them by home and task id (fmb_machines_block).
#
# A report older than FMB_AGENTS_STALE_S says nothing about now, and its work
# is unknown. That is the board's own limit for a home (contracts section 5),
# counted as the board counts it: from when the read came back. A remote home
# is read again 60 s after its last read came back, so its file is at most 60 s
# plus one read old, and a read may take 120 s before the status is lost, which
# is when the board itself calls the home stale too.
FMB_AGENTS_STALE_S=180
FMB_AGENTS_FILE_SCHEMA="fm-board-agents.v1"

# One home's report to its kept file. The first rule that fits a task gives its
# status (adapter section 3.1 has the table); the words matched are the ones
# fm-crew-state.sh and fm-fleet-snapshot.sh print.
# shellcheck disable=SC2016 # jq variables, not shell ones.
FMB_AGENTS_JQ='
  def obj: if type == "object" then . else {} end;
  def str: if type == "string" then . else "" end;
  def epoch: if type == "number" and . >= 0 then . else null end;
  # Whether the current state says that the agent, or its endpoint, is gone or silent.
  def is_gone:
    (.source == "none" and (.detail | test("^(backend target gone|backend unreachable|worktree gone|no backend target)")))
    or (.source == "status-log" and (.detail | test(" · worker endpoint (closed: |.* not answering )")))
    or (.source == "review-park" and (.detail | startswith("parked on review")));
  # A pane whose state fm-busy-lib.sh called unknown has no turn to trust either.
  def known_turn:
    if is_gone or .agent.exists == false or (.state == "unknown" and .source == "pane") then null
    else .agent.turn end;
  # When the declaration behind the state was made; null when the last line is another one.
  def declared($words):
    if .source == "status-log" and (.agent.declared | IN($words[])) then .agent.declared_epoch else null end;
  def nothing_declared:
    (.state == "working" and .source == "status-log")
    or (.state == "unknown"
        and ((.source == "none" and .detail == "no current-state source available")
             or (.source == "run-step" and (.detail | startswith("run cancelled")))));
  def placed($held):
    .id as $id
    | known_turn as $turn
    | (.state == "working" and .source == "pane" or $turn == "busy") as $running
    | (if $turn == "busy" then .agent.turn_epoch else null end) as $began
    | (if $turn == "idle" then .agent.turn_epoch else null end) as $ended
    | ($turn == "idle" and .agent.exists == true) as $idle
    | if $held | has($id) then
        {status: "needs_you", since: $held[$id]} + (if $running then {also_running: true} else {} end)
      elif $running then {status: "running", since: $began}
      elif .state == "blocked" then {status: "stuck", since: declared(["blocked", "done"])}
      elif .state == "failed" then {status: "stuck", since: declared(["failed"])}
      elif .state == "parked" then {status: "waiting", since: (declared(["needs-decision"]) // $ended)}
      elif .state == "paused" then {status: "waiting", since: (declared(["paused"]) // $ended)}
      elif .state == "working" and .source == "run-step" and $idle then {status: "waiting", since: $ended}
      elif .state == "done" then {status: "finished", since: declared(["done"])}
      elif $idle and nothing_declared then {status: "idle", since: $ended}
      else {status: "unknown", since: null} end
    | if (.since | epoch) == null then del(.since) else . end;
  ([.holds[]? | select(.hold_bucket == "live")
    | {key: .id, value: (.hold_set | (try fromdateiso8601 catch null))}] | from_entries) as $held
  | {schema: $schema, home: $home, report_epoch: $now,
     tasks: ([.tasks[]? | select(.kind != "secondmate")
              | {id, state: (.state | str), source: (.source | str), detail: (.detail | str), agent: (.agent | obj)}
              | {key: .id, value: placed($held)}] | from_entries)}'

# The machines block of the main home's report (myshape/spec/contracts.markdown
# section 4.2): each machine's resources and the work this side places on it,
# read in the background from fm-fleet-capacity.sh and saved in
# state/fm-board/machines.json, so a feed never waits for the fleet.
#
# A feed of main starts one refresh (fmb_machines_kick) when the saved reading
# is older than FMB_MACHINES_REFRESH_S and no refresh holds the lock, and hands
# the board the saved reading as it stands. The refresh is a plain background
# job under nice -n 19 with its output on /dev/null, so the board neither waits
# for it nor holds it through a pipe, and its lock is a directory made with
# mkdir, so it needs neither setsid nor flock. A lock older than
# FMB_MACHINES_LOCK_STALE_S was left by a run that died and is taken over.
# The fleet read is bounded by FMB_MACHINES_BOUND_S as a whole and by
# FMB_MACHINES_ROUTE_S for each call it makes (its --timeout), so a dead route
# costs one call's time, not the whole reading: a fast local route leaves room
# for about five dead routes. Every run writes a reading, even when the read
# or the merge fails, so a failure never starts a refresh on every feed. The
# files are born 0600 in a 0700 directory.
#
# Timing: when the next reading is saved, the last one is at most REFRESH (60)
# + one feed interval with a page open (10) + BOUND (120) old, and the page
# sees the new one at most one more feed interval (10) and page poll (5)
# later: 205 s, under STALE (240), so a slow refresh never turns a card to
# 問不到.
#
# The block names machines, never homes. A machine's id is the machine name its
# capacity document gives; its label is 本 PC for this machine, the route name
# for a board-only route (config/fleet-capacity-routes), else the machine name.
# The work on each card is task ids, placed by this side: every local home's
# lanes (main and each local registered secondmate, counted from state/*.meta
# as fm-capacity.sh counts them, each with the topic of its tag file) on this
# machine, and each remote route's lanes on that route's machine. The saved
# reading keeps the home of each piece of work this side knows it for: a local
# lane's own, and the registered secondmate's for a route read from here. The
# block takes that home's kept status for it and leaves the home out. A
# board-only route, and one read through another machine, has no home here,
# whatever its capacity document calls itself, so its work is unknown. A phone's
# used_by is the task ids whose In flight note claims it. A machine whose
# route fails keeps its last reading, marked unreachable with a plain reason
# and what to do; a route's own error text never reaches the page. Every field
# is cut to the board's limits (contracts section 10).
FMB_MACHINES_REFRESH_S=60
FMB_MACHINES_ROUTE_S=20
FMB_MACHINES_BOUND_S=120
FMB_MACHINES_STALE_S=240
FMB_MACHINES_LOCK_STALE_S=150
FMB_MACHINES_VERSION=1
FMB_MACHINES_LOCAL_LABEL="本 PC"
FMB_MACHINES_FILE_SCHEMA="fm-board-machines.v1"

# The board's shape of one machine (card) and of the block (block), each field
# cut to the board's limits; both the merge and the feed use them, so the saved
# reading and the block carry only these fields, except that the saved
# reading's work has its home, which the block turns into a status.
# shellcheck disable=SC2016 # jq variables, not shell ones.
FMB_MACHINES_DEFS_JQ='
  def arr: if type == "array" then . else [] end;
  def obj: if type == "object" then . else {} end;
  def text($max):
    if type == "string" then
      gsub("[\\p{Cc}\u202a-\u202e\u2066-\u2069]"; " ")
      | gsub("^[\\s\\p{Zs}\u2028\u2029\ufeff]+|[\\s\\p{Zs}\u2028\u2029\ufeff]+$"; "")
      | .[0:$max] | gsub("[\\s\\p{Zs}\u2028\u2029\ufeff]+$"; "")
    else "" end;
  def line($max): text($max) | if . == "" then "?" else . end;
  def fig: if type == "number" and . >= 0 and . <= 1e9 then . else null end;
  def epoch: if type == "number" and . >= 0 then . else null end;
  def mid: tostring | gsub("[^A-Za-z0-9._:-]"; "-")
    | if test("^[A-Za-z0-9_]") then . else "m" + . end | .[0:128];
  def isid: type == "string" and length <= 128 and test("^[A-Za-z0-9_][A-Za-z0-9._:-]*$");
  def istopic: type == "string" and length <= 128 and test("^[A-Za-z0-9_][A-Za-z0-9._-]*$");
  def memory: obj | {avail_gb: (.avail_gb | fig), total_gb: (.total_gb | fig)};
  def work: obj
    | {count: (.count | fig),
       items: ([.items | arr | .[] | obj | select(.name | type == "string")
                | {name: (.name | line(128))} + (if .topic | istopic then {topic} else {} end)
                  + (if (.home | type) == "string" then {home} else {} end)]
               | .[:128])};
  def phone: obj
    | {serial, state: (.state | text(80)), source: (.source | text(80)),
       used_by: ([.used_by | arr | .[] | select(type == "string") | line(128)] | .[:8])};
  def card:
    (.resources | obj) as $r | ($r.memory | obj) as $m
    | {id: (.id | mid), label: (.label | line(80)),
       state: (if .state == "unreachable" then "unreachable" else "ok" end),
       note: (.note | text(300)), measured_epoch: (.measured_epoch | epoch)}
      + (if (.wsl | type) == "boolean" then {wsl: .wsl} else {} end)
      + {resources: {load1: ($r.load1 | fig), threads: ($r.threads | fig),
           usable_threads: ($r.usable_threads | fig),
           memory: ({linux: ($m.linux | memory)}
             + (if $m.windows == null then {} else {windows: ($m.windows | memory)} end)),
           disks: [$r.disks | arr | .[:16][] | obj
             | {label: (.label | line(80)), free_gb: (.free_gb | fig), total_gb: (.total_gb | fig)}],
           work: ($r.work | work)}}
      + (if (.phones | type) != "object" then {} else
          (.phones | {phones: {state: (if .state == "fault" then "fault" else "ok" end),
            note: (.note | text(300)), measured_epoch: (.measured_epoch | epoch),
            devices: ([.devices | arr | .[] | obj | select(.serial | isid)] | .[:32] | map(phone))}})
        end);
  # A piece of work with its status from the homes'"'"' kept reports, and without its home.
  def placed_by($agents): ($agents[.home // ""] // {})[.name] as $agent
    | del(.home) + (if $agent == null then {status: "unknown"} else
        ($agent | {status, since, also_running} | with_entries(select(.value != null))) end);
  def block($v; $stale; $agents):
    ([.machines | arr | .[] | obj | card | .resources.work.items |= map(placed_by($agents))]
     | reduce .[] as $m ([]; if any(.[]; .id == $m.id) then . else . + [$m] end)) as $all
    | {v: $v, stale_after_s: $stale, generated_epoch: (.attempt_epoch | epoch),
       note: ([(.note | text(300)),
               (if ($all | length) > 16
                then "還有 \(($all | length) - 16) 台沒列出：看板最多顯示 16 台。" else empty end)]
              | map(select(. != "")) | join(" ") | text(300)),
       machines: $all[:16]};
'

# The saved reading (slurped, empty for none), this run's fleet document
# (slurped, empty when the run failed as a whole), the reason it failed and
# what to do, the time, this machine's label, the work on this machine and the
# remote secondmates' ssh hosts, to the next saved reading: {schema,
# attempt_epoch, note, route_of {route: machine id}, machines [cards, in card
# order]}.
# shellcheck disable=SC2016 # jq variables, not shell ones.
FMB_MACHINES_MERGE_JQ='
  def reason_note($label; $why):
    ($why | if type == "string" then . else "" end) as $w
    | if ($w | startswith("timed out")) then
        "連不上 \($label)（逾時）。通常會自己恢復，不用做什麼；超過 10 分鐘還是這樣，請看 \($label) 有沒有開機。"
      elif ($w | startswith("remote transport unavailable")) then
        "連不上 \($label)（ssh 連線失敗）。請看 \($label) 有沒有開機、網路通不通；恢復後這裡會自己更新。"
      elif ($w | startswith("config/fleet-capacity-routes")) then
        "config/fleet-capacity-routes 有一行寫錯了，這條路線沒有讀（\($w | text(120))）。請改那一行。"
      elif ($w | test("^exit [0-9]+")) then
        "\($label) 的容量程式出錯（\($w | capture("^(?<e>exit [0-9]+)").e)）。請告訴 firstmate 檢查 \($label)。"
      else "讀不到 \($label)。請告訴 firstmate 檢查 \($label)。" end;
  def phones_note($why):
    ($why | if type == "string" then . else "" end) as $w
    | ($w | capture("^host facts (?<s>[0-9]+) s old$")? // null) as $old
    | if $old != null then "手機清單 \(($old.s | tonumber) / 60 | floor) 分鐘沒更新"
      elif ($w | startswith("host facts not read: timed out")) then "手機清單讀不到（逾時）"
      elif ($w | startswith("host facts not read: remote transport")) then "手機清單讀不到（ssh 連線失敗）"
      elif ($w | startswith("host facts are not")) then "手機清單的格式不對"
      else "手機清單讀不到" end;
  def once: reduce .[] as $x ([]; if any(.[]; . == $x) then . else . + [$x] end);
  def place($i): if .source == "local" then -1 elif .source == "config" then $i else 1000 + $i end;
  ($prev | if length == 1 then .[0] | obj else {} end
   | if .schema == $schema then . else {} end) as $p
  | [$p.machines | arr | .[] | obj | select(.id | isid)] as $pm
  | ($p.route_of | obj) as $pro
  | (reduce $pm[] as $m ({}; .[$m.id] //= $m)) as $old
  | ($fleet | if length == 1 and $fail == "" then .[0] | obj | .routes else null end
     | if type == "array" then [.[] | obj] else null end) as $routes
  | if $routes == null then
      "這次沒有讀完各機器（\(if $fail == "" then "讀到的內容看不懂" else $fail end)）。\($advice)" as $why
      | {schema: $schema, attempt_epoch: $now, note: $why, route_of: $pro,
         machines: [$pm[] | . + {state: "unreachable", note: $why} | card]}
    else
      ([$routes[] | select(.status == "ok") | (.claims | obj).items | arr | .[] | obj
        | select((.device | type) == "string" and (.task | type) == "string")]) as $claims
      | ([$routes | to_entries[] | .key as $i | .value as $r
          | ($r.capacity | obj) as $c
          | select($r.status == "ok" and ($c.machine | type) == "string" and $c.machine != "")
          | ($c.pressure | obj) as $pr | ($c.lanes | obj) as $ln | ($c.vitals | obj) as $vt
          | ($r.source == "local") as $here
          | {id: ($c.machine | mid), pos: ($r | place($i)),
             # The local route is named "local" when it fails and by its home id when it reads.
             route: (if $here then "local" else ($r.route | tostring) end),
             home: (if ($c.home | type) == "string" then $c.home else null end),
             named: ($here or $r.source == "config"),
             label: (if $here then $label elif $r.source == "config" then ($r.route | tostring)
                     else $c.machine end),
             wsl: (if ($c.wsl | type) == "boolean" then $c.wsl
                   elif ($vt.wsl | type) == "boolean" then $vt.wsl else null end),
             resources: {load1: $pr.load1, threads: $c.threads, usable_threads: $c.threads,
               memory: ({linux: {avail_gb: $pr.avail_gb, total_gb: $pr.total_gb}}
                 + (if ($vt.host | type) == "object" then {windows: $vt.host} else {} end)),
               disks: ($pr.disks | arr),
               work: {count: ([$ln.machine, ($c.budget | obj).machine_lanes] | map(numbers) | max),
                 items: (if $here then $local_work
                         else [$ln.ids | arr | .[] | strings | {name: .}
                               + (if $r.source == "registered" and $r.via == null
                                  then {home: ($r.route | tostring)} else {} end)] end)}},
             phones: ($r.phones | obj)}]) as $readings
      | ([$readings | group_by(.id)[] | sort_by(.pos) | . as $g | $g[0] as $first
          | ([$g[] | .phones | select(.status == "ok")][0]
             // [$g[] | .phones | select(.status == "unknown")][0] // null) as $ph
          | ($old[$first.id] // {} | .phones | obj) as $was
          | [$g[].resources.work.items[]] as $items
          | {id: $first.id, pos: $first.pos,
             label: ([$g[] | select(.named) | .label][0] // $first.label),
             state: "ok", note: "", measured_epoch: $now, wsl: $first.wsl,
             resources: ($first.resources + {work: {
               count: ([$g[].resources.work.count, ($items | length)] | map(numbers) | max),
               items: $items}})}
            + (if $ph == null then {}
               elif $ph.status == "ok" then {phones: {state: "ok", note: "",
                 measured_epoch: ($now - (if ($ph.age_s | type) == "number" then $ph.age_s else 0 end)),
                 devices: [$ph.devices | arr | .[] | obj | . as $d
                   | {serial: $d.serial, state: $d.state, source: $d.source,
                      used_by: ([$claims[] | select(.device == $d.serial) | .task] | once)}]}}
               else {phones: {state: "fault", note: phones_note($ph.reason),
                 measured_epoch: $was.measured_epoch, devices: ($was.devices | arr)}} end)])
        as $ok
      | [$ok[].id] as $ok_ids
      | ($pro + ([$readings[] | {key: .route, value: .id}] | from_entries)) as $route_of
      | ([$routes | to_entries[] | .key as $i | .value as $r | select($r.status != "ok")
          | ($r.route | tostring) as $name
          | {pos: ($r | place($i)), state: "unreachable", measured_epoch: null} as $lost
          | ($route_of[if $r.source == "local" then "local" else $name end]
             // [$readings[] | select(.home == $name) | .id][0]) as $mid
          | if $mid != null and any($ok_ids[]; . == $mid) then empty
            elif $mid != null and $old[$mid] != null then
              $old[$mid] + {state: "unreachable", note: reason_note($old[$mid].label; $r.reason),
                            pos: $lost.pos}
            elif $r.source == "local" then
              $lost + {id: "local", label: $label, note: reason_note($label; $r.reason)}
            elif $r.source == "config" then
              $lost + {id: ($name | mid), label: $name, note: reason_note($name; $r.reason)}
            elif $r.via == null and ($hosts[$name] | type) == "string" then
              $hosts[$name] as $host
              | $lost + {id: ($host | mid), label: $host, note: reason_note($host; $r.reason)}
            else {unread: true} end]) as $lost
      | ($lost | map(select(.unread)) | length) as $unread
      | {schema: $schema, attempt_epoch: $now, route_of: $route_of,
         note: (if $unread == 0 then ""
                else "另有 \($unread) 條經其他機器的路線沒讀到，不知道是哪台機器。" end),
         machines: ([$ok[],
                     # Failed routes with one id are one machine: the card that has a reading stays.
                     ($lost | map(select(.unread | not)) | group_by(.id)
                      | map(sort_by(.measured_epoch == null) | .[0]) | .[]
                      | select(.id as $x | any($ok_ids[]; . == $x) | not))]
                    | sort_by(.pos) | map(card))}
    end'

fmb_machines_dir() { printf '%s\n' "$STATE/fm-board"; }

# fmb_tag_topic <tag-file>: the topic id on the file's last line, or nothing.
fmb_tag_topic() {
  [ -f "$1" ] || return 0
  awk 'NF { topic = $1 } END { print topic }' "$1" 2> /dev/null || true
}

# fmb_machines_context: set FMB_MACHINES_WORK to the work on this machine, a
# JSON list of {name, home, topic} with one entry per lane of each local home (main,
# then each local registered secondmate), and FMB_MACHINES_HOSTS to a JSON
# object of each remote registered secondmate's ssh host by its id, without
# any user@: it only names a machine on the page, nothing connects with it.
fmb_machines_context() {
  local reg="$DATA/secondmates.md" line home state_dir data_dir meta id lanes="" hosts=""
  local -a homes=("main	$STATE	$DATA")
  if [ -f "$reg" ] && [ ! -L "$reg" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in '- '*) ;; *) continue ;; esac
      secondmate_registry_parse_line "$line" || continue
      if [ "$SECONDMATE_REGISTRY_REMOTE" -eq 1 ]; then
        hosts="$hosts$SECONDMATE_REGISTRY_ID	${SECONDMATE_REGISTRY_HOST##*@}
"
      else
        homes+=("$SECONDMATE_REGISTRY_ID	$SECONDMATE_REGISTRY_HOME/state	$SECONDMATE_REGISTRY_HOME/data")
      fi
    done < "$reg"
  fi
  for line in "${homes[@]}"; do
    IFS=$'\t' read -r home state_dir data_dir <<< "$line"
    for meta in "$state_dir"/*.meta; do
      [ -f "$meta" ] || continue
      if grep -qx 'kind=secondmate' "$meta" 2> /dev/null; then continue; fi
      id=$(basename "$meta" .meta)
      lanes="$lanes$id	$home	$(fmb_tag_topic "$data_dir/$id/topic")
"
    done
  done
  FMB_MACHINES_WORK=$(printf '%s' "$lanes" | jq -Rnc '[inputs | split("\t")
    | {name: .[0], home: .[1]} + (if (.[2] // "") == "" then {} else {topic: .[2]} end)]')
  FMB_MACHINES_HOSTS=$(printf '%s' "$hosts" | jq -Rnc '[inputs | split("\t")
    | {key: .[0], value: .[1]}] | from_entries')
}

# fmb_file_age <file>: whole seconds since <file> changed; fails when it has no time.
fmb_file_age() {
  local m
  m=$(stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null) || return 1
  case "$m" in '' | *[!0-9]*) return 1 ;; esac
  printf '%s\n' "$(($(date +%s) - m))"
}

# fmb_fresh <file> <seconds>: true when <file> changed less than <seconds> ago.
fmb_fresh() {
  local age
  age=$(fmb_file_age "$1") && [ "$age" -ge 0 ] && [ "$age" -lt "$2" ]
}

# fmb_machines_lock <lock-dir>: take the refresh lock. A lock that is not fresh
# was left by a run that died, and is taken over. Returns 1 while another run
# holds it.
fmb_machines_lock() {
  mkdir "$1" 2> /dev/null && return 0
  ! fmb_fresh "$1" "$FMB_MACHINES_LOCK_STALE_S" || return 1
  rmdir "$1" 2> /dev/null
  mkdir "$1" 2> /dev/null
}

# fmb_machines_merge <saved-file> <fleet-file> <fail> <advice>: print the next
# saved reading (FMB_MACHINES_MERGE_JQ); fmb_machines_context must have run.
fmb_machines_merge() {
  jq -cn --slurpfile prev "$1" --slurpfile fleet "$2" --arg fail "$3" --arg advice "$4" \
    --argjson now "$(date +%s)" --arg label "$FMB_MACHINES_LOCAL_LABEL" \
    --argjson local_work "$FMB_MACHINES_WORK" --argjson hosts "$FMB_MACHINES_HOSTS" \
    --arg schema "$FMB_MACHINES_FILE_SCHEMA" "$FMB_MACHINES_DEFS_JQ$FMB_MACHINES_MERGE_JQ"
}

# cmd_machines_refresh: one fleet reading merged into the saved one. It exits 0
# at once when another run holds the lock; otherwise it always writes a saved
# reading, so the next feed waits FMB_MACHINES_REFRESH_S before trying again.
cmd_machines_refresh() {
  local dir file fleet saved rc=0 fail="" next
  local advice="通常下一次會恢復；一直這樣請告訴 firstmate。"
  [ "$#" -eq 0 ] || usage_error "machines-refresh 不收參數"
  umask 077
  dir=$(fmb_machines_dir)
  file="$dir/machines.json"
  fleet="$dir/fleet.json.$$"
  mkdir -p "$dir" || return 1
  fmb_machines_lock "$dir/machines.lock" || return 0
  FMB_MACHINES_HELD="$dir/machines.lock"
  FMB_MACHINES_FLEET=$fleet
  trap 'rm -f "$FMB_MACHINES_FLEET"; rmdir "$FMB_MACHINES_HELD" 2> /dev/null' EXIT
  if [ ! -x "$SCRIPT_DIR/fm-fleet-capacity.sh" ]; then
    fail="這台的 Firstmate 沒有 bin/fm-fleet-capacity.sh"
    advice="請把這台的 Firstmate 更新到帶著看板的版本，看板同步會帶來這支程式。"
  else
    fm_run_timed "$FMB_MACHINES_BOUND_S" "$SCRIPT_DIR/fm-fleet-capacity.sh" --json \
      --timeout "$FMB_MACHINES_ROUTE_S" < /dev/null > "$fleet" 2> /dev/null || rc=$?
    # Exit 1 is a document whose config/fleet-capacity-routes has a malformed line.
    if fm_timed_out "$rc"; then
      fail="${FMB_MACHINES_BOUND_S} 秒內沒有讀完"
    elif [ "$rc" -gt 1 ]; then
      fail="讀取失敗，exit $rc"
    elif ! jq -se 'length == 1 and (.[0] | type == "object" and (.routes | type) == "array")' \
      "$fleet" > /dev/null 2>&1; then
      fail="讀到的內容看不懂"
    fi
  fi
  [ -z "$fail" ] || : > "$fleet"
  saved=$file
  jq -se 'length == 1 and (.[0] | type == "object")' "$file" > /dev/null 2>&1 || saved=/dev/null
  fmb_machines_context
  next=$(fmb_machines_merge "$saved" "$fleet" "$fail" "$advice") ||
    next=$(fmb_machines_merge /dev/null /dev/null "讀到的內容合併不了" "$advice") || return 1
  printf '%s\n' "$next" > "$file.tmp.$$" && mv -f "$file.tmp.$$" "$file"
}

# fmb_machines_kick: start one background refresh when the saved reading is
# missing or older than FMB_MACHINES_REFRESH_S and no run holds the lock.
fmb_machines_kick() {
  local dir
  dir=$(fmb_machines_dir)
  ! fmb_fresh "$dir/machines.json" "$FMB_MACHINES_REFRESH_S" || return 0
  ! fmb_fresh "$dir/machines.lock" "$FMB_MACHINES_LOCK_STALE_S" || return 0
  nice -n 19 "$SELF" machines-refresh < /dev/null > /dev/null 2>&1 &
}

# fmb_agents_save <home>: keep the statuses of <home>'s report, on stdin
# (FMB_AGENTS_JQ). Returns 1, with the reason on stderr, when it cannot; that
# leaves the home's work unknown and must not cost the board the report.
fmb_agents_save() {
  local dir file next
  dir="$(fmb_machines_dir)/agents"
  file="$dir/$1.json"
  next=$(jq -c --arg schema "$FMB_AGENTS_FILE_SCHEMA" --arg home "$1" --argjson now "$(date +%s)" \
    "$FMB_AGENTS_JQ") || return 1
  (umask 077 && mkdir -p "$dir" && printf '%s\n' "$next" > "$file.tmp.$$" && mv -f "$file.tmp.$$" "$file")
}

# fmb_agents_current: {<home>: {<task id>: {status, …}}} of every kept report
# that still says something about now; one that cannot be read is left out.
fmb_agents_current() {
  local file
  local -a files=()
  for file in "$(fmb_machines_dir)"/agents/*.json; do
    [ ! -f "$file" ] || files+=("$file")
  done
  jq -Rnc --arg schema "$FMB_AGENTS_FILE_SCHEMA" --argjson now "$(date +%s)" \
    --argjson stale "$FMB_AGENTS_STALE_S" '[inputs | fromjson? | objects
      | select(.schema == $schema and (.home | type) == "string" and (.report_epoch | type) == "number"
               and (.tasks | type) == "object")
      | select($now - .report_epoch <= $stale and .report_epoch - $now <= $stale)
      | {key: .home, value: .tasks}] | from_entries' ${files[@]+"${files[@]}"} < /dev/null
}

# fmb_machines_block: the machines block from the saved reading, each piece of
# work with its home's current status; without a reading, a block with no
# machines that says why.
fmb_machines_block() {
  if jq -cse --arg schema "$FMB_MACHINES_FILE_SCHEMA" --argjson v "$FMB_MACHINES_VERSION" \
    --argjson stale "$FMB_MACHINES_STALE_S" --slurpfile agents <(fmb_agents_current) \
    "$FMB_MACHINES_DEFS_JQ"'
      select(length == 1) | .[0] | select(type == "object" and .schema == $schema)
      | block($v; $stale; $agents[0] // {})' "$(fmb_machines_dir)/machines.json" 2> /dev/null; then
    return 0
  fi
  jq -cn --argjson v "$FMB_MACHINES_VERSION" --argjson stale "$FMB_MACHINES_STALE_S" \
    '{v: $v, stale_after_s: $stale, generated_epoch: null, machines: [],
      note: "還沒讀過各機器的資源；第一次讀取已經開始，稍後就會出現。"}'
}

# fmb_remote_read_failed <exit-code> <stderr-file>: end a feed whose fm-on.sh
# failed, with one line on stderr. The board shows that line on its page, and
# ssh's own text can hold a login and a host name, so none of it is passed on.
# On exit 4 the reader prints its line last, after anything ssh or the login
# shell over there wrote.
fmb_remote_read_failed() {
  local code=$1 err=$2 line=""
  if grep -qF -e "${FMB_NOT_ON_FORK[0]}" -e "${FMB_NOT_ON_FORK[1]}" "$err"; then
    code=4
    line=$FMB_NOT_ON_FORK_LINE
  elif [ "$code" -eq 4 ]; then
    line=$(LC_ALL=C awk '/[^[:space:]]/ { last = $0 } END { print last }' "$err")
  fi
  rm -f "$err"
  [ -n "$line" ] ||
    line="讀取這個遠端的 home 失敗（exit ${code}）；通常下一次會恢復，一直這樣請告訴 firstmate。"
  printf '%s\n' "$line" >&2
  exit "$code"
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
    printf '%s\n' "$out" | fmb_agents_save main || true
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
    [ "$rc" -eq 0 ] || fmb_remote_read_failed "$rc" "$err"
    rm -f "$err"
  fi
  printf '%s\n' "$out" | fmb_agents_save "$home" || true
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

# fmb_remote_unconfirmed: the outcome of a last run that did not confirm its
# write in a remote home. The board shows the error on its page, and ssh's own
# text can hold a login and a host name, so none of it is passed on. The
# sentence stays on the card after the last retry, so it promises no other.
fmb_remote_unconfirmed() {
  fmb_outcome retry "連不到這個遠端的 home，沒有確認送達（exit ${FMB_CODE}）；一直這樣請告訴 firstmate。"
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
    fmb_remote_unconfirmed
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
    [ "$line" != "recorded: $task" ] || { printf 'closed\n'; return; }
    # A deferral whose call was revisited or answered again since: the newer answer stands.
    [ "$line" != "skipped: $task (changed since this answer)" ] || { fmb_outcome handled_elsewhere; return; }
    # The question changed after the person saw it: the card still waits for an answer.
    [ "$line" != "skipped: $task (the question changed since this answer)" ] ||
      { fmb_outcome failed "$FMB_QUESTION_CHANGED"; return; }
    case "$line" in "skipped: $task "* | "refused: $task "*) [ -n "$verdict" ] || verdict=$line ;; esac
  done <<< "$FMB_OUT"
  case "$verdict" in
    *"(already closed)"* | *"records a different captain decision"* | *"(not held for the captain)"*)
      fmb_outcome handled_elsewhere ;;
    ?*) fmb_outcome failed "$verdict" ;;
    *)
      if [ "$remote" = 1 ] && [ "$FMB_CODE" -eq 255 ]; then
        fmb_remote_unconfirmed
      else
        fmb_outcome failed "$(fmb_error_text)"
      fi
      ;;
  esac
}

# fmb_question_sha256 <record>: the SHA-256 of the question the person was
# shown, when it is exactly 64 lowercase hexadecimal characters; else status 1.
fmb_question_sha256() {
  local LC_ALL=C sha
  sha=$(jq -r '.question_sha256 | select(type == "string" and length == 64)' <<< "$1" 2>/dev/null) || return 1
  [ "${#sha}" -eq 64 ] || return 1
  case "$sha" in *[!0-9a-f]*) return 1 ;; esac
  printf '%s' "$sha"
}

fmb_deliver_answer() {
  local home task answer label mode until id="" question name remote=0 line verdict
  home=$(fmb_field "$1" .home)
  task=$(fmb_field "$1" .task)
  answer=$(fmb_field "$1" .answer)
  label=$(fmb_field "$1" .label)
  mode=$(fmb_field "$1" .mode)
  until=$(fmb_field "$1" .until)
  tb_valid_id "$task" && [ -n "$answer" ] || { fmb_outcome failed "作答紀錄不完整"; return; }
  case "$mode" in done | release | defer) ;; *) fmb_outcome failed "mode 只能是 done、release 或 defer"; return ;; esac
  question=$(fmb_question_sha256 "$1") || { fmb_outcome failed "作答紀錄沒有問題的 SHA-256（64 個小寫十六進位字元）"; return; }
  # Only a deferral fills the fifth and sixth fields of fm-captain-hold.sh
  # answers: the day it comes back, and the write id, the same over every try of
  # one press and new for each press, which tells a resend from a new answer.
  # Every answer sends the seventh, the question's SHA-256, so the hold tool
  # applies no answer to a question that changed since.
  if [ "$mode" = defer ]; then
    id=$(fmb_field "$1" .id)
    [[ "$until" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { fmb_outcome failed "defer 要帶 until 日期（YYYY-MM-DD）"; return; }
    [[ "$id" =~ ^w-[a-z0-9-]+$ ]] || { fmb_outcome failed "defer 要帶看板的寫入 id（w-…）"; return; }
  elif [ -n "$until" ]; then
    fmb_outcome failed "只有 defer 可以帶 until"
    return
  fi
  case "$answer$label" in *$'\t'* | *$'\n'*) fmb_outcome failed "答案與選項只能有一行，不能有 tab"; return ;; esac
  line="$task"$'\t'"$answer"$'\t'"$label"$'\t'"$mode"$'\t'"$until"$'\t'"$id"$'\t'"$question"$'\n'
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
    fmb_remote_unconfirmed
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
