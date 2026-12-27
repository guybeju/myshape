# claude-agg state files

claude-agg keeps its state in one directory, `$MYSHAPE_HOME/agg/`, beside the
board's own `data/`, `state/` and `config/` (which it never writes). Two
programs touch it:

- **the supervisor** (`src/supervisor/`), the only writer of `tasks.json`,
  `holds.json`, `queued.json`, `ledger.jsonl` and `machine.json`, and the only
  one that moves files into `inbox/handled/` and `answers/handled/`. It also
  writes the user's answers into `watches.json`, whose watches only
  `bin/agg-state.mjs watch` adds and retires;
- **`bin/agg-board.mjs`**, the program the board runs. Its `feed` and
  `topics` only read. Of the supervisor's five files its `deliver` reads
  `tasks.json` and `holds.json`. It makes exactly three kinds of write: a new
  file in `inbox/`, a new file in `answers/`, and one appended line in
  `tags/<task-id>`.

So no file is rewritten by both programs. When no supervisor runs, whoever
plays it by hand takes its place everywhere below that says "supervisor":
`bin/agg-state.mjs` makes the directories, writes those files (all but
`machine.json`, which nobody writes then) and the tag lines, and moves an
answer into `answers/handled/` when it closes a hold; that person moves files
into `inbox/handled/`. Neither runs while the
supervisor does (README, "Running without the supervisor"). Each
`agg-state.mjs` run that rewrites a whole file holds `agg/.agg-state.lock`
(made with `wx`) while it reads and writes, so runs started together take
turns, and takes a stale lock over while it holds
`agg/.agg-state.lock.break`; both names start with `.`, so readers skip
them. The TypeScript
types for every format below are in `src/state-files.ts`; `machine.json` has its
own page, [`machine.markdown`](machine.markdown), and its types are in
`src/supervisor/machine.ts`.

## Layout and permissions

| Path | Mode | Written by | Content |
| --- | --- | --- | --- |
| `agg/` | 0700 | supervisor (setup) | this directory |
| `agg/tasks.json` | 0600 | supervisor, whole file | the tasks it runs |
| `agg/holds.json` | 0600 | supervisor, whole file | decisions it waits on from the user |
| `agg/queued.json` | 0600 | supervisor, whole file | planned tasks not started yet |
| `agg/watches.json` | 0600 | supervisor (answers) and `agg-state.mjs watch` (while no supervisor runs), whole file | the standing watches; there is none until the first is added |
| `agg/ledger.jsonl` | 0600 | supervisor, append only | worker lifecycle events |
| `agg/machine.json` | 0600 | supervisor, whole file, as it starts and once a minute | the computer it runs on, for the page's 機器 tab ([`machine.markdown`](machine.markdown)) |
| `agg/inbox/` | 0700 | supervisor (setup) | one file per action the board delivered |
| `agg/inbox/handled/` | 0700 | supervisor | inbox files the supervisor has handled |
| `agg/answers/` | 0700 | supervisor (setup) | the user's answer to an open hold, one per task |
| `agg/answers/handled/` | 0700 | supervisor | answers the supervisor has handed on |
| `agg/tags/` | 0700 | supervisor (setup) | one topic-tag file per task |
| `agg/tags/<task-id>` | 0600 | both, append only | the task's topic tags |
| `agg/.agg-state.lock` | 0600 | `agg-state.mjs` only, while it rewrites a whole file | `<pid> <host>/<platform> <nonce>`, on Linux with `/<PID namespace>` after the platform; readers skip it (it starts with `.`) |
| `agg/.agg-state.lock.break` | 0600 | `agg-state.mjs` only, while it takes over a stale lock | the same form; readers skip it |

The supervisor creates the directories when it sets a home up. `deliver`
creates no directory: when one is missing it answers `retry`, and `feed` exits
4 with a one-line banner when `agg/` itself is missing.

Whole-file writes by the supervisor use a temporary file in the same
directory and a rename. `deliver` writes a new file as a temporary file named
`.tmp-<name>-<pid>` in the target directory, then links it to its final name,
which fails when that name exists (so nothing is ever overwritten), then
removes the temporary file. Ids never start with `.`, so a reader skips every
name that does.

## Names

- A **task id** is `[A-Za-z0-9_][A-Za-z0-9._-]*`, at most 128 characters: the
  board's task grammar, and safe as a file name.
- A **write id** (the `id` of an action record) has the same grammar, at most
  200 characters.
- The only **home** is `main`.

## `tasks.json`

```json
{"v": 1, "tasks": {
  "billing-1": {"kind": "ship", "state": "working", "detail": "running the tests", "unstarted": false,
                "title": "Move billing", "repo": "owner/name", "session_id": "…", "worktree": "/…/billing-1",
                "branch": "agg/billing-1", "pr_url": null, "model": "…", "cost_usd_estimate": 0.42}
}}
```

- The key is the task id. `kind` is a non-empty word other than `secondmate`
  (the board reserves it); `ship` for a task that opens a pull request, so
  the board's rule for a cleaned-up `ship` task applies. `state` is one of
  `working`, `paused`, `blocked`, `failed`, `done` (the board shows any other
  word as unknown). `detail` (default `""`) and `unstarted` (default `false`)
  go to the board as they are.
- `done` and `failed` mean the worker has ended: `direct` refuses them. Every
  other state, and `unstarted`, takes a `direct` message for the supervisor
  to pass on.
- `title`, `repo`, `session_id`, `worktree`, `branch`, `pr_url`, `model`
  (the model the worker's session named in its start message) and
  `cost_usd_estimate` are the supervisor's; the board program never reads
  them and never reports them. They record the supervisor's own runs, and
  it acts on `repo`, `session_id`, `worktree`, `branch` and `pr_url` when it
  starts, so `agg-state.mjs` sets only `title` of them.

## `holds.json`

```json
{"v": 1, "holds": {
  "billing-1": {"state": "open", "title": "Which cache?", "question": "Keep the old cache?\n選項：A | B",
                "on_answer": "release", "hold_set": "2026-11-27T01:00:00Z", "origin": "",
                "hold_bucket": "live", "hold_until": null, "unresolved_blocker_ids": []}
}}
```

- The key is the id of the task the hold stops, so the board shows that
  task's light as waiting for the user. One task has at most one hold at a
  time.
- `state` is `open` or `closed`. `question` is the full text; its last line is
  `選項：A | B` when there are options. `on_answer` is `close` (a question
  only) or `release` (it stops work). `hold_set` is the UTC ISO time it opened.
  `origin` (default `""`), `hold_bucket` (default `live`), `hold_until`
  (default `null`) and `unresolved_blocker_ids` (default `[]`) go to the board
  as they are.
- `watch` is the supervisor's own and stands only on its question about a
  watched change (`watches.json`, below): `head`, the full id of the commit,
  and `hits`, one entry for each watch it touches, with the watch's `id`, the
  numbers `k` of the triggers that matched, the first five changed `files`
  (as quoted ASCII, cut after 200 characters) and how many `more` there are.
  The answer is recorded from this field, never from the text, so a hold
  without it records nothing. `feed` does not send it.
- The board shows an open hold until an answer to that very question is in
  `answers/`.

## `queued.json`

```json
{"v": 1, "queued": [
  {"id": "billing-2", "kind": "ship", "title": "Second step", "hold": "等空位（2/2）",
   "captain": false, "blockers": [], "topic_hint": "billing", "turn": true}
], "unplanned": {
  "w-12.json": {"tries": 1, "next": "2026-11-27T02:10:00Z"},
  "w-13.json": {"planned": true}
}}
```

The array order is the dispatch order. Each entry goes to the board's
`queued[]` with exactly these nine fields; `hold` (default `null`), `captain`
(default `false`), `blockers` (default `[]`), `topic_hint` (default `null`),
`hold_until` (default `null`) and `turn` (default `false`) may be left out.
`hold_until` is the date (or UTC time) a dated wait ends; `turn: true` says
the supervisor starts the entry by itself once its turn or a free place
comes, and the supervisor writes it for an entry that waits only for a free
place (`等空位`), so the board times it as ready to run rather than stopped
(the board's contracts C14). Other fields are the supervisor's.

Each watch in `watches.json` has one entry here as long as it is there, with
the id `<watch id>.watch` and the `kind` `watch`: its `topic_hint` is the
watch's topic, its `hold_until` the watch's review date, and its `hold` says
that it is no work. The supervisor makes these entries from `watches.json` at
its start, after the others, never starts one, and does not propose closing a
topic that has one. While `watches.json` cannot be used it keeps the entries
of its last run.

`unplanned` is the supervisor's own and may be left out; `feed` does not read
it. It holds, by file name, the `inbox/` files a planner was given and that
are still there:

- `tries` is how many planner sessions the file has started (3 at most) and
  `next` the UTC time from which the next may start, or `null` when there is
  none: a message then waits for the topic's next message. The supervisor
  writes it before the session starts.
- `"running": true` beside them says the last of those sessions has started
  and its end is not written down. It is left out once the session has
  failed. One the supervisor finds at its start is of a session the last
  supervisor was killed under: it tells the topic, then leaves the field out.
  An entry without it, as an earlier version wrote them, says nothing of a
  kill.
- `{"planned": true}` says the file's plan is in `queued`, or that it was
  given up, so it only has to be moved to `inbox/handled/`. It is written in
  the same rename as the tasks, so a file is never planned twice.

At its start the supervisor drops the entries of files no longer in `inbox/`.
One that does not know the field drops it all, and plans each file left in
`inbox/` once more.

## `watches.json`

```json
{"v": 1, "next_k": 2, "watches": [
  {"id": "login-look", "title": "Changes to the login", "then": "Read the whole change",
   "topic": "billing", "hold_until": "2027-01-31",
   "triggers": [{"k": 1, "kind": "paths", "repo": "github.com/owner/app", "branch": "main",
                 "paths": ["src/login.ts", "src/auth/"]}],
   "clears": [{"head": "<full commit id>", "k": [1], "at": "2026-12-27T04:00:00Z"}],
   "refusals": []}
]}
```

A watch says that a change to certain files must be looked at before a
worker's branch that makes it is pushed (README, "Watches: 把關"). The board
does not read this file.

- `id` is `[a-z0-9][a-z0-9-]*`, at most 60 characters, and no two watches have
  the same. `title` and `then` (what to do on a hit) are one line of at most
  200 characters, without control, format or line separator characters.
  `topic` is a topic id of the board, at most 64 characters. `hold_until` is
  the date to look at the watch itself again.
- A trigger is hit when the commit to push changes a file under one of `paths`
  and would go into `branch` of `repo`. `kind` is always `paths`. `repo` is
  `github.com/<owner>/<repo>`; owner and name are compared with those at the
  end of the `origin` URL, without regard to capitals or to the host, so an ssh
  alias for GitHub matches too.
- A path is an exact file name from the top of the repository; one that ends
  in `/` is a folder with all in it, and also covers an entry of the folder's
  own name (a submodule or a link in its place); one `*` stands for any text,
  `/` included. A path is one line as above, has no empty, `.` or `..` part,
  and a folder has no `*`.
- The files are those of `git diff --no-renames --ignore-submodules=none`
  from the merge base of the default branch's tip and the commit; with several
  merge bases, the files of all of them. A moved file counts under both names.
- `k` is a trigger's number. `next_k`, above every number in the file, is the
  next one to give, and never goes back, so an answer given for a watch that
  was retired never counts for one added later under the same `id`.
- `clears` are the commits the user let through and `refusals` the ones not to
  push: the full id `head`, the triggers `k` the user was asked about, and the
  UTC ISO time `at`. An answer counts for that commit and those triggers only.
  The newest 40 of each stay.

The file holds at most 1 MiB, 100 watches, and 500 paths for one repository.
It must be a regular file with mode 0600 and one name (no link). A file that
breaks any rule here, has a field not listed, another `kind`, or another `v`
is not used at all: every push is refused until it is right. No file is no
watches.

## `ledger.jsonl`

One JSON object per line, each line ending in `\n`, appended in one write:
`{"v":1,"ts":<epoch seconds>,"event":"task.dispatched","task":"billing-1",…}`
with the events the board knows (`task.dispatched`, `task.status` with
`state` and `text`, `task.pr_ready`, `task.merged` with `pr`,
`task.cleaned_up`). `feed` hands the lines to the board unchanged, from a
byte offset with the SHA-256 of every byte before it as the cursor, at most
256 KiB of whole lines per call (`more: true` when there is more). A line
still being written (no `\n` yet) waits for the next call.

## `inbox/<write-id>.json`

```json
{"v": 1, "received_ms": 1795710460123, "record": {"v": 1, "id": "w-…", "attempt": 0, "kind": "message", …}}
```

One file per action the board delivered (`message`, `notice`, `direct`,
`answer`, `tag`), named by its write id: `record` is the action record as
the board sent it and `received_ms` is when `deliver` landed it, so the
supervisor handles the files in `received_ms` order. A write id already in
`inbox/` or `inbox/handled/` has landed: delivering it again changes nothing.
The supervisor moves a file into `inbox/handled/` under the same name once it
has handled it. A file whose planner gave no plan stays (`unplanned` in
`queued.json`).

## `answers/<task-id>.json`

The same shape as an inbox file, with an `answer` record. It is the user's
answer to the task's open hold whose question has the SHA-256
`record.question_sha256`. When the supervisor has passed the answer on, it
marks the hold `closed` in `holds.json` and moves the file into
`answers/handled/` (under `<task-id>.<write-id>.json`), so the task can be
held again. While an answer to an older question is still in `answers/`,
`deliver` answers `retry` to an answer for the new one.

## `tags/<task-id>`

Append only. Each line is `<topic id> <UTC ISO time>` and ends in `\n`; the
last line is the task's topic now (the board's topic-tag format). The
supervisor writes the first line when it makes the task; `deliver` appends a
line when the user files the task under another topic on the page. `feed`
reports every file here, so ended tasks keep their topic.

`tags/` may also hold a summary-only id: one with no `tasks.json` entry and
no ledger line, whose tag exists only so the board files that id's summary
under the topic. The supervisor uses one for the report of a missed schedule
occurrence (`<schedule id>-at-<UTC>-missed`, at most 64 characters) and one
for what a topic's planner did not plan (`<topic id>-unplanned`). The line
format is the same. Restart reconciliation and cleanup read `tasks.json`, so
they ignore such ids; the board shows no agent for one, since it has no task
and no ledger line.

## Stability

These formats hold while `v` is 1. A reader ignores fields it does not know.
Changing what a listed field means, or removing one, is a new `v`.
`watches.json` is the exception: a field its reader does not know may be a
condition that reader would miss, so it refuses the file.

## Status metrics

The board's feed contract lets a report carry an optional `metrics` block:
named numbers the board shows in its 用量 panel and never acts on
(`myshape/spec/contracts.markdown` section 4.1). `agg-board.mjs feed`
pushes none today. It may later push some, for example the supervisor's
`cost_usd_estimate` totals, read from these files like the rest of its
report.
