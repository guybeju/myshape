#!/usr/bin/env bash
# fm-fleet-capacity.sh - one read-only capacity board for this home and every
# remote route it has registered, read live before choosing where to dispatch.
#
# Usage:
#   fm-fleet-capacity.sh [--timeout <seconds>]          the text board
#   fm-fleet-capacity.sh --json [--timeout <seconds>]   the fm-fleet-capacity.v1 document
#
# Routes. The first route is this home, read with bin/fm-capacity.sh --json.
# Then each remote record in this home's data/secondmates.md (an absent
# registry means no remote routes) is read through bin/fm-on.sh: first
# `fm-fleet-capacity.sh --json` there, so a remote home that has remote routes
# of its own reports them too, flattened into this board with `via` naming the
# route they were read through. When that remote call fails with any status
# other than a timeout or ssh's 255, the route falls back to fm-capacity.sh
# --json there, and its own routes and phone claims are reported unknown (a
# remote Firstmate older than this script lands here). Every call is bounded by --timeout (default 30 s;
# a remote board call gets half, and below 4 s no remote board is asked).
# A route whose read times out, loses its transport, or returns no capacity
# document is shown as unknown with its reason. Nothing is written anywhere,
# nothing is dispatched, and no route is steered or changed.
#
# Board-only routes. The optional, gitignored config/fleet-capacity-routes adds
# routes this board reads and nothing else uses, one per line, `#` starting a
# comment:
#   <name> host=<ssh alias> home=<remote FM_HOME> root=<remote Firstmate root>
# For each, with the same bound and unknown handling, it runs plain
#   ssh -o BatchMode=yes <host> FM_HOME=<home> <root>/bin/fm-capacity.sh --json
# and reads that host's facts file (Phones, below) with a read-only ssh cat;
# their phone claims are not read. These routes never touch data/secondmates.md and are
# never used to dispatch, steer, update, or relaunch. A malformed line shows as
# an unknown route naming the line, and the board then exits 1. When a
# board-only route and another route report the same machine and home, the
# board-only (direct) reading is kept and takes the other's phone claims.
# FM_SSH_BIN overrides the ssh binary, as for bin/fm-on.sh.
#
# Phones. Each host may hold ~/.local/state/fm-host-facts/host-facts.json,
# written by a per-host producer outside Firstmate and outside every home:
#   {"schema": "fm-host-facts.v1", "generated_epoch": <epoch on that host>,
#    "machine": "<host name>",
#    "devices": [{"serial": "<adb serial>", "state": "<adb state>",
#                 "source": "<how it is attached, e.g. usb or network adb>"}]}
# The board reads this machine's file directly and each board-only route
# host's with one read-only `ssh -o BatchMode=yes <host>` command that cats
# that path (exiting 3 when it does not exist), never through
# fm-on.sh, fm-remote-file.sh, a registered route, or a home's state/; a
# registered route's phones are not read (status none). Its age is judged
# against the capacity document read on the same host, so clocks on different
# hosts never mix. A host with no facts file shows phones status absent (it has
# no phone list at all); a foreign, unreadable, or older than 300 s file, or a
# failed read, shows unknown with the reason. Serials outside [A-Za-z0-9._:-] are dropped.
#
# Phone claims. A backlog item In flight whose note carries `device=<serial>`
# claims that phone for changing work (push, remount, restart audioserver).
# Claims are read through each local home's bin/fm-tasks-axi.sh (list, then
# show --full per In flight item), read-only; a remote route reports its own
# homes' claims in its own board document. The board lists each phone once
# with every route that sees it and every task that claims it.
#
# --json prints one object (needs jq):
#   schema "fm-fleet-capacity.v1", generated_epoch, elapsed_s,
#   routes[{route, via (null, or the route path it was read through),
#     source local|registered|config, status ok|unknown, reason,
#     capacity (the fm-lane-capacity.v1 document, null when unknown),
#     nested {status ok|unknown|none, reason} (whether that home's own routes
#       were read; none for this home's own route),
#     phones {status ok|absent|unknown|none, reason, age_s, devices[{serial, state, source}]},
#     claims {status ok|unknown, reason, items[{home, task, device}]}}].
# The text board prints the route table (lanes in that home over lanes on its
# machine, 1-minute load and load per core, available over total memory,
# disk rows, pressure level), then the phones, then one note per unknown
# reading.
#
# Environment: FM_HOME, FM_STATE_OVERRIDE, FM_DATA_OVERRIDE, and
# FM_CONFIG_OVERRIDE resolve this home as the other bin/ scripts do.
#
# Exit status: 0 on a board (unknown routes included), 1 on a board whose
# config/fleet-capacity-routes has a malformed line, 2 on a usage error or
# without jq.
set -u
export LC_ALL=C

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FM_ROOT="${FM_ROOT_OVERRIDE:-$(cd "$SCRIPT_DIR/.." && pwd)}"
FM_HOME="${FM_HOME:-${FM_ROOT_OVERRIDE:-$FM_ROOT}}"
STATE="${FM_STATE_OVERRIDE:-$FM_HOME/state}"
DATA="${FM_DATA_OVERRIDE:-$FM_HOME/data}"
CONFIG="${FM_CONFIG_OVERRIDE:-$FM_HOME/config}"
REG="$DATA/secondmates.md"
ROUTES_CONFIG="$CONFIG/fleet-capacity-routes"

DEFAULT_TIMEOUT=30
MIN_REMOTE_BOARD_TIMEOUT=4
FACTS_MAX_AGE=300
FACTS_PATH=.local/state/fm-host-facts/host-facts.json
REASON_MAX_CHARS=200

usage() { sed -n '2,/^set -u/p' "$0" | sed '$d; s/^# \{0,1\}//'; }

mode=text
timeout=$DEFAULT_TIMEOUT
while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --json) mode=json ;;
    --timeout)
      case "${2:-}" in ''|*[!0-9]*) echo "fm-fleet-capacity: --timeout needs a positive number of seconds" >&2; exit 2 ;; esac
      [ "$2" -gt 0 ] || { echo "fm-fleet-capacity: --timeout needs a positive number of seconds" >&2; exit 2; }
      timeout=$2
      shift
      ;;
    *) echo "usage: fm-fleet-capacity.sh [--json] [--timeout <seconds>]" >&2; exit 2 ;;
  esac
  shift
done
command -v jq >/dev/null 2>&1 || { echo "fm-fleet-capacity: needs jq" >&2; exit 2; }

# shellcheck source=bin/fm-timeout-lib.sh
. "$SCRIPT_DIR/fm-timeout-lib.sh"
# shellcheck source=bin/fm-secondmate-registry-lib.sh
. "$SCRIPT_DIR/fm-secondmate-registry-lib.sh"

TMP=$(mktemp -d "${TMPDIR:-/tmp}/fm-fleet-capacity.XXXXXX") || { echo "fm-fleet-capacity: cannot create a temporary directory" >&2; exit 1; }
trap 'rm -rf -- "$TMP"' EXIT
ROUTES="$TMP/routes.jsonl"
: > "$ROUTES"
started=$(date +%s)

# failure_reason <status> <stderr-file>: one line naming why a read failed.
failure_reason() {
  local last
  case "$1" in
    124) printf 'timed out after %s s\n' "$timeout"; return ;;
    255) printf 'remote transport unavailable (ssh exit 255)\n'; return ;;
  esac
  last=$(tr -d '\r' < "$2" 2>/dev/null | tr '\t' ' ' | grep -v '^ *$' | tail -1 | cut -c "1-$REASON_MAX_CHARS")
  printf 'exit %s%s\n' "$1" "${last:+: $last}"
}

is_doc() {  # <file> <schema>
  jq -e --arg s "$2" 'type == "object" and .schema == $s' "$1" >/dev/null 2>&1
}

# phones_from <facts-file> <reference-epoch>: the phones object for one host.
phones_from() {
  jq -c --argjson ref "$2" --argjson max "$FACTS_MAX_AGE" '
    if type == "object" and .schema == "fm-host-facts.v1"
       and (.generated_epoch | type) == "number" and (.devices | type) == "array" then
      ([$ref - .generated_epoch, 0] | max | floor) as $age
      | if $age > $max then
          {status: "unknown", reason: "host facts \($age) s old", age_s: $age, devices: []}
        else
          {status: "ok", reason: null, age_s: $age,
           devices: [.devices[] | select(type == "object" and (.serial | type) == "string"
                       and (.serial | test("^[A-Za-z0-9._:-]+$")))
                     | {serial, state: ((.state // "unknown") | tostring),
                        source: ((.source // "unknown") | tostring)}]}
        end
    else {status: "unknown", reason: "host facts are not a fm-host-facts.v1 document", age_s: null, devices: []}
    end' "$1" 2>/dev/null ||
    unknown_obj "host facts are not readable JSON" devices
}

PHONES_NONE='{"status":"none","reason":null,"age_s":null,"devices":[]}'
PHONES_ABSENT='{"status":"absent","reason":null,"age_s":null,"devices":[]}'
# The remote facts read exits with this when the host has no facts file.
FACTS_ABSENT_EXIT=3

unknown_obj() {  # <reason> <list-key>
  jq -cn --arg r "$1" --arg k "$2" '{status: "unknown", reason: $r} + (if $k == "devices" then {age_s: null} else {} end) + {($k): []}'
}

home_label() {  # <home>
  local v=
  if [ -f "$1/.fm-secondmate-home" ] && [ ! -L "$1/.fm-secondmate-home" ]; then
    IFS= read -r v < "$1/.fm-secondmate-home" 2>/dev/null || v=
    v=$(printf '%s' "$v" | tr -d '[:space:]')
  fi
  case "$v" in ''|*[!A-Za-z0-9._-]*) v=main ;; esac
  printf '%s\n' "$v"
}

# claims_of <home> <out-jsonl>: append that home's device claims; returns 1
# with CLAIMS_ERROR when its backlog cannot be read.
CLAIMS_ERROR=
claims_of() {
  local home=$1 out=$2 label ids id rc err="$TMP/claims.err"
  local -a env_args=(env -u FM_DATA_OVERRIDE -u FM_STATE_OVERRIDE -u TASKS_AXI_FILE -u TASKS_AXI_BACKEND "FM_HOME=$home")
  [ "$home" != "$FM_HOME" ] || env_args=(env "FM_HOME=$home")
  label=$(home_label "$home")
  rc=0
  ids=$(fm_run_timed "$timeout" "${env_args[@]}" "$SCRIPT_DIR/fm-tasks-axi.sh" list --state in_flight < /dev/null 2>"$err") || rc=$?
  if [ "$rc" -ne 0 ]; then
    CLAIMS_ERROR="$label backlog: $(failure_reason "$rc" "$err")"
    return 1
  fi
  ids=$(printf '%s\n' "$ids" | sed -n 's/^  \([A-Za-z0-9._-][A-Za-z0-9._-]*\),in_flight,.*/\1/p')
  for id in $ids; do
    rc=0
    fm_run_timed "$timeout" "${env_args[@]}" "$SCRIPT_DIR/fm-tasks-axi.sh" show "$id" --full < /dev/null > "$TMP/show" 2>"$err" || rc=$?
    if [ "$rc" -ne 0 ]; then
      CLAIMS_ERROR="$label task $id: $(failure_reason "$rc" "$err")"
      return 1
    fi
    grep -oE 'device=[A-Za-z0-9._:-]+' "$TMP/show" | sed 's/^device=//' | sort -u |
      while IFS= read -r serial; do
        jq -cn --arg h "$label" --arg t "$id" --arg d "$serial" '{home: $h, task: $t, device: $d}'
      done >> "$out"
  done
}

emit() {  # <json route object>
  printf '%s\n' "$1" >> "$ROUTES"
}

# --- this home ----------------------------------------------------------------
read_local() {
  local rc=0 cap="$TMP/local.json" err="$TMP/local.err" home_list home state phones claims
  local -a states
  fm_run_timed "$timeout" "$SCRIPT_DIR/fm-capacity.sh" --json > "$cap" 2>"$err" || rc=$?
  if ! is_doc "$cap" fm-lane-capacity.v1; then
    emit "$(jq -cn --arg r "$(failure_reason "$rc" "$err")" \
      --argjson ph "$(unknown_obj "capacity unknown" devices)" --argjson cl "$(unknown_obj "capacity unknown" items)" \
      '{route: "local", via: null, source: "local", status: "unknown", reason: $r, capacity: null,
        nested: {status: "none", reason: null}, phones: $ph, claims: $cl}')"
    return
  fi
  states=()
  if [ -d "$STATE" ]; then
    # shellcheck source=bin/fm-wake-lib.sh
    . "$SCRIPT_DIR/fm-wake-lib.sh"
    if fm_local_firstmate_state_dirs "$STATE"; then
      states=("${FM_LOCAL_FIRSTMATE_STATES[@]}")
    else
      echo "fm-fleet-capacity: local homes: $FM_LOCAL_FIRSTMATE_ERROR" >&2
      states=("$STATE")
    fi
  fi
  home_list=
  for state in ${states[@]+"${states[@]}"}; do
    if [ "$state" = "$STATE" ]; then home=$FM_HOME; else home=$(dirname "$state"); fi
    home_list="$home_list$home
"
  done
  [ -n "$home_list" ] || home_list="$FM_HOME
"
  : > "$TMP/claims.jsonl"
  claims=
  while IFS= read -r home; do
    [ -n "$home" ] || continue
    if ! claims_of "$home" "$TMP/claims.jsonl" && [ -z "$claims" ]; then
      claims=$(unknown_obj "$CLAIMS_ERROR" items)
    fi
  done <<EOF
$home_list
EOF
  if [ -f "${HOME:-}/$FACTS_PATH" ]; then
    phones=$(phones_from "$HOME/$FACTS_PATH" "$(jq '.generated_epoch' "$cap")")
  else
    phones=$PHONES_ABSENT
  fi
  if [ -z "$claims" ]; then
    claims=$(jq -cs '{status: "ok", reason: null, items: .}' "$TMP/claims.jsonl")
  else
    claims=$(printf '%s' "$claims" | jq -c --slurpfile i "$TMP/claims.jsonl" '.items = $i')
  fi
  emit "$(jq -c --argjson ph "$phones" --argjson cl "$claims" \
    '{route: .home, via: null, source: "local", status: "ok", reason: null, capacity: .,
      nested: {status: "none", reason: null}, phones: $ph, claims: $cl}' "$cap")"
}

# --- remote routes ------------------------------------------------------------
read_remote() {  # <route>
  local id=$1 rc=0 out="$TMP/remote.json" err="$TMP/remote.err" nested_reason half=$((timeout / 2))
  if [ "$half" -ge "$MIN_REMOTE_BOARD_TIMEOUT" ]; then
    fm_run_timed "$timeout" "$SCRIPT_DIR/fm-on.sh" "$id" fm-fleet-capacity.sh --json --timeout "$half" > "$out" 2>"$err" || rc=$?
    # A remote board exits 1 on a malformed route file but still prints it.
    if is_doc "$out" fm-fleet-capacity.v1; then
      jq -c --arg id "$id" --argjson none "$PHONES_NONE" '.routes[]? | select(type == "object")
        | (if .source == "local" then .route = $id | .via = null
           else .via = ($id + (if .via then "/" + .via else "" end)) end)
        | .source = "registered" | .phones = $none' "$out" >> "$ROUTES"
      return
    fi
    case "$rc" in
      124|255)
        emit "$(route_unknown "$id" "$(failure_reason "$rc" "$err")")"
        return
        ;;
    esac
    nested_reason="its own routes and phone claims not read: remote board unavailable ($(failure_reason "$rc" "$err"))"
  else
    nested_reason="its own routes and phone claims not read: time budget under $((MIN_REMOTE_BOARD_TIMEOUT * 2)) s"
  fi
  rc=0
  fm_run_timed "$timeout" "$SCRIPT_DIR/fm-on.sh" "$id" fm-capacity.sh --json > "$out" 2>"$err" || rc=$?
  if ! is_doc "$out" fm-lane-capacity.v1; then
    emit "$(route_unknown "$id" "$(failure_reason "$rc" "$err")")"
    return
  fi
  emit "$(jq -c --arg id "$id" --arg nr "$nested_reason" --argjson ph "$PHONES_NONE" \
    --argjson cl "$(unknown_obj "remote board unavailable" items)" \
    '{route: $id, via: null, source: "registered", status: "ok", reason: null, capacity: .,
      nested: {status: "unknown", reason: $nr}, phones: $ph, claims: $cl}' "$out")"
}

route_unknown() {  # <route> <reason> [source]
  jq -cn --arg id "$1" --arg r "$2" --arg src "${3:-registered}" \
    --argjson ph "$PHONES_NONE" --argjson cl "$(unknown_obj "route unknown" items)" \
    '{route: $id, via: null, source: $src, status: "unknown", reason: $r, capacity: null,
      nested: {status: (if $src == "config" then "none" else "unknown" end),
        reason: (if $src == "config" then null else "route unknown" end)}, phones: $ph, claims: $cl}'
}

# --- board-only routes --------------------------------------------------------
SSH_READ=("${FM_SSH_BIN:-ssh}" -o BatchMode=yes -o ForwardAgent=no -o ClearAllForwardings=yes --)

read_config_route() {  # <name> <host> <home> <root>
  local name=$1 host=$2 home=$3 root=$4 rc=0 out="$TMP/config.json" err="$TMP/config.err" phones
  fm_run_timed "$timeout" "${SSH_READ[@]}" "$host" "FM_HOME=$home $root/bin/fm-capacity.sh --json" < /dev/null > "$out" 2>"$err" || rc=$?
  if ! is_doc "$out" fm-lane-capacity.v1; then
    emit "$(route_unknown "$name" "$(failure_reason "$rc" "$err")" config)"
    return
  fi
  rc=0
  fm_run_timed "$timeout" "${SSH_READ[@]}" "$host" \
    "if [ -e ~/$FACTS_PATH ]; then cat ~/$FACTS_PATH; else exit $FACTS_ABSENT_EXIT; fi" \
    < /dev/null > "$TMP/facts.json" 2>"$err" || rc=$?
  if [ "$rc" -eq 0 ]; then
    phones=$(phones_from "$TMP/facts.json" "$(jq '.generated_epoch' "$out")")
  elif [ "$rc" -eq "$FACTS_ABSENT_EXIT" ]; then
    phones=$PHONES_ABSENT
  else
    phones=$(unknown_obj "host facts not read: $(failure_reason "$rc" "$err")" devices)
  fi
  emit "$(jq -c --arg id "$name" --argjson ph "$phones" \
    --argjson cl "$(unknown_obj "not read for a board-only route" items)" \
    '{route: $id, via: null, source: "config", status: "ok", reason: null, capacity: .,
      nested: {status: "none", reason: null}, phones: $ph, claims: $cl}' "$out")"
}

safe_remote_path() {
  case "$1" in /*) ;; *) return 1 ;; esac
  case "$1" in *[!A-Za-z0-9._/-]*|*//*) return 1 ;; esac
  case "/$1/" in */../*|*/./*) return 1 ;; esac
}

config_invalid=0
read_config_routes() {
  local line lineno=0 name word field host home root bad
  [ -f "$ROUTES_CONFIG" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    lineno=$((lineno + 1))
    line=${line%%#*}
    line=$(printf '%s' "$line" | tr '\t\r' '  ' | sed 's/^ *//; s/ *$//')
    [ -n "$line" ] || continue
    name=${line%% *}
    host='' home='' root='' bad=
    case "$name" in *[!A-Za-z0-9._-]*|-*) bad="the route name must be letters, digits, dot, dash or underscore" ;; esac
    for word in ${line#"$name"}; do
      case "$word" in
        host=*|home=*|root=*)
          field=${word%%=*}
          if [ -n "${!field}" ]; then
            bad="$field appears more than once"
          else
            printf -v "$field" '%s' "${word#*=}"
          fi
          ;;
        *) bad="unknown field '${word%%=*}'" ;;
      esac
    done
    if [ -z "$bad" ]; then
      case "$host" in ''|-*|*[!A-Za-z0-9._-]*) bad="host needs one ssh alias" ;; esac
    fi
    [ -n "$bad" ] || safe_remote_path "$home" || bad="home needs one absolute path"
    [ -n "$bad" ] || safe_remote_path "$root" || bad="root needs one absolute path"
    if [ -n "$bad" ]; then
      config_invalid=1
      echo "fm-fleet-capacity: config/fleet-capacity-routes: line $lineno: $bad" >&2
      emit "$(route_unknown "config-line-$lineno" "config/fleet-capacity-routes line $lineno: $bad" config)"
      continue
    fi
    read_config_route "$name" "$host" "$home" "$root"
  done < "$ROUTES_CONFIG"
}

read_local
if [ -e "$REG" ] || [ -L "$REG" ]; then
  if [ -f "$REG" ] && [ ! -L "$REG" ]; then
    remote_ids=
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in '- '*) ;; *) continue ;; esac
      if ! secondmate_registry_parse_line "$line"; then
        echo "fm-fleet-capacity: skipped a malformed registry entry in $REG" >&2
        continue
      fi
      [ "$SECONDMATE_REGISTRY_REMOTE" -eq 1 ] && remote_ids="$remote_ids$SECONDMATE_REGISTRY_ID
"
    done < "$REG"
    while IFS= read -r id; do
      [ -n "$id" ] && read_remote "$id"
    done <<EOF
$remote_ids
EOF
  else
    echo "fm-fleet-capacity: no safe secondmate registry at $REG; remote routes not read" >&2
  fi
fi

read_config_routes

# One reading per machine and home: a board-only route replaces any other route
# reporting the same pair and takes its phone claims.
doc=$(jq -cs --argjson now "$started" --argjson elapsed "$(($(date +%s) - started))" '
  def key: if .status == "ok" then "\(.capacity.machine)|\(.capacity.home)" else null end;
  . as $all
  | [$all[] | select(.source == "config") | key | select(. != null)] as $direct
  | [$all[] | select(.source != "config" and (key as $k | $k != null and ($direct | index($k))))] as $dropped
  | [$all[]
     | if .source != "config" then (key as $k | if $k != null and ($direct | index($k)) then empty else . end)
       else (key as $k | ([$dropped[] | select(key == $k) | .claims | select(.status == "ok")] | first) as $c
             | if $c then .claims = $c else . end)
       end]
  | {schema: "fm-fleet-capacity.v1", generated_epoch: $now, elapsed_s: $elapsed, routes: .}' "$ROUTES")

if [ "$mode" = json ]; then
  printf '%s\n' "$doc" | jq .
  exit "$config_invalid"
fi

# --- text board ---------------------------------------------------------------
# table: tab-separated rows on stdin, padded to their widest cell.
table() {
  awk -F '\t' '{ rows[NR] = $0; for (i = 1; i <= NF; i++) if (length($i) > w[i]) w[i] = length($i); if (NF > n) n = NF }
    END { for (r = 1; r <= NR; r++) { k = split(rows[r], c, "\t"); line = "";
      for (i = 1; i <= k; i++) line = line (i < k ? sprintf("%-" w[i] "s  ", c[i]) : c[i]); print line } }'
}

printf '%s' "$doc" | jq -r '"fleet capacity  \(.generated_epoch | strftime("%Y-%m-%d %H:%M UTC"))  (live, read in \(.elapsed_s) s)"'
echo
{
  printf 'route\tmachine\tlanes\tload1\tper core\tmem avail\tdisks free\tpressure\n'
  printf '%s' "$doc" | jq -r '
    def n: if . == null then "?" else tostring end;
    .routes[] | (.route + (if .via then " via " + .via else "" end)) as $name
    | if .status != "ok" then [$name, "unknown", "?", "?", "?", "?", "?", "?"]
      else .capacity as $c
      | [$name, ($c.machine // "?"),
         "\($c.lanes.count | n)/\($c.lanes.machine | n)",
         ($c.pressure.load1 | n), ($c.pressure.runq_per_core | n),
         "\($c.pressure.avail_gb | n)/\($c.pressure.total_gb | n) GB",
         ([$c.pressure.disks[]? | "\(.label) \(.free_gb | n)G"] | join(" ") | if . == "" then "?" else . end),
         ($c.pressure.level // "?")]
      end | @tsv'
} | table
echo
echo "phones (one changing task per phone, fleet-wide)"
phones=$(printf '%s' "$doc" | jq -r '
  [.routes[] | (.route + (if .via then " via " + .via else "" end)) as $name
   | (.phones.devices[]? | {serial, state, seen: $name, claim: null}),
     (.claims.items[]? | {serial: .device, state: null, seen: null, claim: "\(.task) (\(.home))"})]
  | group_by(.serial)[]
  | [.[0].serial,
     ([.[].state | select(. != null)] | unique | join("/") | if . == "" then "not seen" else . end),
     ([.[].seen | select(. != null)] | unique | join(", ") | if . == "" then "-" else . end),
     ([.[].claim | select(. != null)] | unique | join(", ") | if . == "" then "-" else . end)]
  | @tsv')
if [ -n "$phones" ]; then
  { printf 'serial\tstate\tseen from\tchanged by\n'; printf '%s\n' "$phones"; } | table
else
  echo "none reported"
fi
notes=$(printf '%s' "$doc" | jq -r '
  .routes[] | (.route + (if .via then " via " + .via else "" end)) as $name
  | (if .status != "ok" then "\($name): unknown - \(.reason)"
     else empty end),
    (if .status == "ok" and .nested.status == "unknown" then "\($name): \(.nested.reason)" else empty end),
    (if .status == "ok" and .phones.status == "unknown" then "\($name): phones unknown - \(.phones.reason)" else empty end),
    (if .status == "ok" and .claims.status != "ok" then "\($name): phone claims unknown - \(.claims.reason)" else empty end)')
if [ -n "$notes" ]; then
  echo
  echo "notes"
  printf '%s\n' "$notes" | sed 's/^/  /'
fi
exit "$config_invalid"
