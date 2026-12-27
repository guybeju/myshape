# claude-agg

claude-agg is an aggregator for the myshape board that is not Firstmate: a
Claude agent that reports its work to the board and takes the actions made on
the board's page. It is built against the board's contract only
([`myshape/spec/contracts.markdown`](../../myshape/spec/contracts.markdown),
sections 4 and 7). It imports nothing from `myshape/` or `adapters/firstmate/`,
and the board imports nothing from it.

It holds the program the board runs, `bin/agg-board.mjs`, the formats of the
agent's state files, the supervisor in `src/supervisor/` (below), built on the
Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`, pinned in `package.json`),
its entry point `bin/claude-agg-supervisor.mjs`, which whoever runs it
starts by hand in a terminal ([Running the supervisor](#running-the-supervisor)),
and `plugin/`, the Claude Code plugin with the workers' rules and a status
skill ([The plugin](#the-plugin-plugin)). Two more scripts in `bin/` let an
agent session play the supervisor by hand when none runs
([Running without the supervisor](#running-without-the-supervisor)).
The tests pass a scripted double for the SDK's `query()`, so no test calls a
model unless the real-binary checks are switched on.

## Quick start

This takes you from nothing to a running supervisor and a first topic on the
board's page, on Linux or macOS. You need nothing but this repository: the
board (`bin/myshape.sh`) and this adapter. Each step names the section with
the details; read it before you do the step.

The placeholders below stand for absolute paths and values you choose:

- `<user>`: your login name. Home directories are `/home/<user>` on Linux and
  `/Users/<user>` on macOS.
- `<checkout>`: the clone of this repository that runs the board and the
  supervisor, such as `/home/<user>/myshape-run`.
- `<home>`: the board home, a directory of its own that holds the board's
  data and the agent's state, outside `<checkout>`, such as
  `/home/<user>/agg-home`.
- `<port>`: a TCP port from 1024 to 65535 that nothing else on the machine
  uses, such as `47900`. The page is served on it at `127.0.0.1`.
- `<work>`: the directory the tasks' git worktrees are made in, outside
  `<home>`, such as `/home/<user>/claude-agg-work`.
- `<settings>`: the supervisor's settings file, such as
  `/home/<user>/.config/claude-agg/settings.json`.

1. **Install the tools** ([Running the supervisor](#running-the-supervisor)
   lists what each is for):
   - on both: Node 22 or later (<https://nodejs.org/en/download>; check with
     `node --version`), pnpm (`npm install -g pnpm`, or
     <https://pnpm.io/installation>), git 2.32 or later, jq (<https://jqlang.github.io/jq/download/>;
     the board's command needs it to list hashtags and add 要你動手 items) and
     the GitHub CLI `gh` (<https://cli.github.com/>);
   - on Linux: bubblewrap and socat, for the workers' sandbox
     (`sudo apt-get install bubblewrap socat` on Debian and Ubuntu; your
     distribution's package manager elsewhere);
   - on macOS: nothing more for the sandbox. With Homebrew,
     `brew install node jq gh` installs three of the tools; git comes with
     the Xcode command line tools (`xcode-select --install`).

   Then log `gh` in with `gh auth login`, and check that `git push` works
   from each repository you will let workers work in.
2. **Clone this repository** to `<checkout>`:

   ```sh
   git clone https://github.com/guybeju/myshape.git <checkout>
   ```

   The supervisor refuses to start when the checkout's
   `adapters/claude-agg/plugin/` lies inside the board home, inside `<work>`
   or inside the main checkout of a repository it lets workers work in, so
   keep `<checkout>` apart from all three. To let workers work on myshape itself, clone it a second time
   somewhere else and list that clone in the settings (step 6), never
   `<checkout>`.
3. **Make the board home and give it its port.** The board listens on
   47819 when the home names no port, so write yours first:

   ```sh
   mkdir -p <home>/config
   printf '%s\n' <port> > <home>/config/myshape-port
   ```

4. **Start the board** and open its page:

   ```sh
   MYSHAPE_HOME=<home> <checkout>/bin/myshape.sh open
   ```

   The first `open` in a directory makes it a board home: it starts the
   board service, which creates `<home>/state/myshape/` and
   `<home>/data/myshape/` and writes `<home>/state/myshape/token` the first
   time it starts. Every other `myshape.sh` subcommand refuses a directory
   without that token file, so `open` always comes first. When the port is
   taken, it says so (「埠 <port> 被別的程式佔用」): write another number
   into `<home>/config/myshape-port` and run `open` again.

   `open` prints the page's address, `http://127.0.0.1:<port>/#t=<token>`.
   Open it in your browser. The address carries the board's token, so keep
   it to yourself; run `open` again whenever you need it. The board keeps
   running after the command returns.
5. **Wire the program the board runs**, `agg-board.mjs`: do steps 2 to 4 of
   [Wiring it to a board](#wiring-it-to-a-board) with this `<home>` and
   `<checkout>`, then run the `open` command of step 4 again and confirm the
   program on the page, in its two steps. Check the SHA-256 the page shows
   against the file's:

   ```sh
   sha256sum <checkout>/adapters/claude-agg/bin/agg-board.mjs     # Linux
   shasum -a 256 <checkout>/adapters/claude-agg/bin/agg-board.mjs # macOS
   ```

6. **Write the key file and the settings file**: steps 2 and 3 of
   [Running the supervisor](#running-the-supervisor). Make `<work>` first
   (`mkdir -p <work>`), and make the settings file only you can read before
   you write it:

   ```sh
   install -m 600 /dev/null <settings>
   ```

   In it, `home` is `<home>`, `worktreeRoot` is `<work>`, `boardCommand` is
   `<checkout>/bin/myshape.sh` and `credentialFile` is the key file. List in
   `repos` only repositories that pass the rule **Which repositories may be
   listed** at the end of [Running the supervisor](#running-the-supervisor).

   Workers' commits carry your name and email. The supervisor takes them
   from `git config --global` (check with `git config --global user.name`
   and `git config --global user.email`), or from `gitIdentity` in the
   settings file when you write one there. With neither, it does not start
   and says which value is missing.
7. **Start the supervisor**, from `<checkout>`, in a terminal you leave open:

   ```sh
   cd <checkout>
   pnpm --dir adapters/claude-agg install --frozen-lockfile
   pnpm --dir adapters/claude-agg run supervisor <settings>
   ```

   It logs to that terminal (step 4 of
   [Running the supervisor](#running-the-supervisor)). Within about a minute
   the page's 機器 tab has a card named 「這台電腦」: the computer the supervisor
   runs on ([below](#the-機器-tab)).
8. **Make a first topic.** The page has no button that makes a topic; the
   board's command does, in another terminal:

   ```sh
   MYSHAPE_HOME=<home> <checkout>/bin/myshape.sh create '<name>' --goal '<one line>'
   ```

   `<name>` is the topic's title and `<one line>` says what you want done
   and in which listed repository. The topic shows on the page's 佇列 tab,
   in the normal queue. Within about a minute the supervisor plans it and,
   when the plan finds work in a listed repository, starts its first task;
   the topic's page shows the task and its updates.
9. **Answer it on the page.** What waits for you is on the 待辦 tab:
   要你動手 lists the steps only you can do (a login, a `sudo` command),
   which you mark done or drop there, and 等你決定 lists the questions,
   which you answer there. Some lines the supervisor writes to the board
   still say "captain", as in 「等 captain 決定：」: that means you. A
   finished task's pull request is yours to review and merge on GitHub; the
   supervisor never merges. To ask in a Claude Code session what the
   supervisor is doing, use the status skill ([The plugin](#the-plugin-plugin)).
10. **Stop and resume.** Press Ctrl-C in the supervisor's terminal, or run
    `kill <pid>` with the pid it printed (step 5 of
    [Running the supervisor](#running-the-supervisor)); a task it cut off
    waits as `paused`. To resume, run the `pnpm --dir adapters/claude-agg run
    supervisor <settings>` command of step 7 again from `<checkout>`. To stop
    the board too, run `MYSHAPE_HOME=<home> <checkout>/bin/myshape.sh stop`;
    the next `open`, or the supervisor's next start, starts it again.

## The supervisor: `src/supervisor/`

It reads a board home's `data/topics.json`, `data/topics-archive.json`,
`data/myshape/hashtags.json` and `data/myshape/schedules.json`, computes the
order new work is handed out in (`dispatch-order.ts`), and then:

- **plans** each dispatchable topic that has no task with one read-only
  planner session (`Read`, `Grep`, `Glob`, and `StructuredOutput` to hand back
  its plan; no prompts) in an empty directory of its own, allowed to read only
  the listed repositories' main checkouts, keeping only tasks for those
  repositories; the same plan may put hashtags on the topic or take them off
  (see below);
- **dispatches** at most 2 sessions in all and 1 per topic (`scheduler.ts`);
  the rest wait in `queued.json` with the reason as `hold`. Nothing new starts
  for a topic in 暫緩 or archived, and a running worker is never stopped;
- **claims** a task in `tasks.json` and its `tags/<task-id>` first, then takes
  it out of `queued.json`, then runs `git worktree add <root>/<task-id> -b
  agg/<task-id> <base>` in the repository's main checkout, with the worktree
  root outside the board home;
- **runs** one worker session per task with the options of
  `session-options.ts`: the `default` permission mode with no prompts (with
  `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` set, which it always is, Claude Code
  starts every session in `default` whatever is asked), so only what is
  listed runs: file edits and writes inside the worktree, the two forge
  tools, and Bash commands the supervisor's own PreToolUse guard approves.
  Claude Code's sandbox auto-allow is off while the scrub is set, so the guard
  answers `allow` for a Bash call that passes all its checks, does not ask to
  leave the sandbox (`dangerouslyDisableSandbox` is denied), and is not a
  shape that auto-allow never covers (a leading `VAR=`, a here-document,
  command substitution, a background `&`, a first word `env`, `time`,
  `nohup`, `timeout`, `nice`, `stdbuf`, `command`, `builtin`, `noglob`,
  `eval` or the awk family, `rm` of anything but plain relative paths). There
  is no Bash allow rule. Everything else is denied, as are edits of the
  worktree's `.git`. A worker has only the built-in tools `Bash`, `Read`,
  `Edit`, `Write`, `Glob`, `Grep`, `Skill` and `StructuredOutput` (the SDK's
  `tools`; every other built-in tool is withheld), plus the two forge tools
  for a ship worker. A worker does not start when the main checkout's
  `.claude/settings.json` or `.claude/settings.local.json` sets anything
  under `sandbox`. Also the deny rules and the PreToolUse guard of
  `guard.ts`, the target repository's project settings from its main
  checkout, no MCP but its own, 200 turns, a structured output, and one
  plugin, `plugin/` of the checkout the supervisor runs from, whose worker
  skill holds the worker's rules (the prompt has the worker load it first).
  It stops a session whose start message is not `default` or names another
  credential source than the settings select, and a worker session whose
  start message does not list that plugin at that path and its worker skill,
  or lists a load error of it, logging what was missing. It also stops a
  session whose start message lists a tool its options do not give it,
  naming those tools, has no tools list, or has one that cannot be read
  (an entry that is not a name); fewer tools pass. What may be listed is, for
  a worker, the built-in tools above, plus the two forge tools for a ship
  worker; for the planner, `Read`, `Grep`, `Glob` and `StructuredOutput`. A
  stopped planner plans nothing: the log gives the reason, and the topic says
  so (see "keeps what was not planned" below);
- **sandboxes** each worker: its Bash commands run in the SDK's sandbox
  (bubblewrap and socat on Linux; on macOS the system's own sandbox), which
  must start or the session does not (`failIfUnavailable`), with no
  unsandboxed retry. They reach only the npm, PyPI and crates registries
  (`github.com` and `api.github.com` are denied). They read nothing in the
  home directory, the other users' and mounted directories (`/home`,
  `/Users`, `/root`, `/Volumes`, `/mnt`, `/media`) or the shared temporary
  and log directories (`/tmp`, `/var/tmp`, `/dev/shm`, `/run/user`,
  `/var/log`; on macOS also `/private/tmp`, `/private/var/folders`,
  `/private/var/log`), except the worktree, the main checkout's `.git`, the
  settings' `readPaths` and the session's own temporary directory. The gh
  login, `~/.ssh`, Claude's own credentials, the credential file and the
  board home are denied by name too. They write only the worktree, the main
  checkout's shared `.git` (not its `hooks/` or `config`: the sandbox allows
  that for a linked worktree) and the session's own temporary directory,
  which the supervisor makes for each session alone (`/tmp/cagg-…`, its
  `TMPDIR` and `CLAUDE_CODE_TMPDIR`) and removes when the session ends or
  does not start (a folder it cannot remove is logged with the error code, and
  stays; so does one of a supervisor that was killed, which nothing logs). A
  worker's commands may also read the folder of its git identity file
  (`gitIdentity`, below), which lies outside every path they may write; the
  file is named in `denyWrite` too, and its file tools have deny rules for
  it. Its
  file tools cannot write outside the worktree
  (`blockWritesOutsideWorkingDirectories`), have no read allow rule, so a
  read outside the worktree waits for an approval nobody gives, and are
  denied the credential paths by name. It has no `WebFetch` or `WebSearch`,
  and `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` takes the credential out of every
  command, hook and MCP server it starts;
- **pushes and opens PRs for the worker**: a ship worker has no forge
  credential and gets two tools, `push_branch` and `open_pr`, that the
  supervisor runs with its own login (`forge.ts`); there is no tool that
  merges. `push_branch` takes the default branch's tip from `git ls-remote`,
  fetches the worker's branch by name into a bare repository only the
  supervisor writes (`<worktree root>/.claude-agg-push/<repo>.git`), refuses
  unless the branch shares history with that tip and changes nothing under
  `.github/`, and pushes exactly the compared commit to `agg/<task>`. A refusal
  is the task's summary. A scout worker gets neither tool;
- **asks you before it pushes a watched change** (`watches.ts`): when the
  commit changes a file you put under a watch, `push_branch` does not push it,
  and once the session ends the task waits on a question for you
  ([Watches](#watches-把關));
- **writes** the ledger (`task.dispatched`, `task.status`, `task.pr_ready`,
  `task.merged`, `task.cleaned_up`) and summaries through the board's
  `bin/myshape.sh summary`; workers never write the board;
- **takes the user's actions** from `agg/inbox/` each pass, oldest first,
  and moves each file to `inbox/handled/` once it is handed on:
  - a worker's `question` opens a hold keyed by its task, its options as the
    last line 「選項：A | B」; `release` (the work waits) unless the worker
    delivered its work (`ready` or `landed`), then `close`. A page answer to a
    `release` hold resumes the worker's session with the answer; one to a
    `close` hold only closes it;
  - the planner never asks you itself: when a topic's goal needs your input
    first, it plans a task whose first step is to ask you. If it asks anyway,
    the supervisor plans one task that asks first (the planner's first task
    for a listed repository; else a ship task in the listed repository the
    topic names; else a scout task in the first listed repository). Its
    worker hands the planner's question back as its own, so it shows under
    等你決定 like any other question; after your answer the worker carries on,
    or reports that the topic needs a new plan. A topic (or an occurrence)
    gets at most one such task per run;
  - a `message` for a topic goes into the topic's running worker session, or
    else to the planner together with the topic's tasks, which may plan a new
    task; a `direct` goes into the running session, or resumes a stopped
    worker's session; one that lands after its worker ended is logged and
    dropped (`deliver` refuses one for a worker already ended). A `message` is
    handled once its plan is in the queue, or once the worker took it;
  - a worker's `todos` go on the board with `todo add` (item ids under the
    task id, the task id as `--ref`); once the user claimed or dropped
    every open item of a task, the worker's session is resumed to check, and
    the supervisor runs `todo done` for an item it no longer lists, `todo
    failed --reason` for one it lists again, and `todo obsolete` for an item
    no longer needed or left when the task ends;
  - a `stall.nudge` resumes the recorded session of each `main/<task>` it
    names that is `paused` with no open hold, with a fixed note that the
    board found it stalled (until the task's state next changes, its detail
    reads 「worker 在做（看板提醒後接著做；模型：…）」), and hands each topic it
    names as having no open work to the planner when the topic is
    dispatchable, nothing plans or works it, and no worker of it could not
    start (see below); any other card (a task in another state, a 要你動手 item, a
    schedule) is only logged. Only the card keys are read from its text, each
    a plain name, and none of the text is passed on; the file stays in the
    inbox until every card it names is settled;
  - a `summary.missing` has the named `ready` or `landed` summary written
    once more, with the text written this run or one built from the PR in
    `tasks.json`, or logs why it cannot;
  - a topic whose tasks have all landed gets `close-propose`;
  - every resume goes through the same scheduler (2 sessions, 1 per topic),
    and the user's text reaches a session only inside a data frame;
- **cleans up** a worktree with `git worktree remove` once its task ended
  (after the PR merged or closed, for a PR), never with `--force`, and records
  `blocked` with 「worktree 還有沒推的提交」 instead when it holds commits no remote
  has;
- **ends a task whose worker could not start** (`not-started.ts`). When
  something fails on the way to the session (the disk is full, a folder may
  not be written, `git` cannot be run), the task is `failed` at once and the
  topic gets a `failed` summary: why, that nothing was done this time, and
  what to do. The error itself is in the log only.
  - It is not tried again by itself, not after a restart and not when the
    board's `stall.nudge` names the topic. Once the cause is gone, write a
    message to the topic that says what you want done; it is planned like any
    other message. Take the topic out of 暫緩 first if it is there.
  - A worker that was to go on with an earlier session ends the same way.
    When that session left commits no remote has, or changes, the worktree
    stays and the task is `blocked`, as for any other failure.
  - When the board home itself cannot be written (its disk is full), neither
    can the state or the summary: the log is then all there is, until the
    next write works;
- **keeps what was not planned** (`unplanned.ts`, `plan-word.ts`). When a
  planner is stopped at its start, ends in an error or at its turn limit,
  gives no plan that can be read, or does not start at all, the messages it
  was given stay in `agg/inbox/` and are planned again: at most 3 sessions,
  the second 10 minutes after the first failed, the third an hour after the
  second. A restart neither starts the count again nor shortens the wait. A
  session is counted before it starts; one that ends on the quota, or because
  the supervisor stops, is not. After the third, the messages wait for the
  user's next one to the topic, which is planned at once with those kept, for
  3 new sessions. The make-up of a missed occurrence has the same 3 sessions;
  it is given up after the third, or when its notice expires before the next.
  - The topic says what was not planned, why, and what to do, as a `failed`
    summary of the id `<topic>-unplanned`. What the SDK said is in the log
    only. A plan that is valid but queues no task gets a `report` there
    instead, and its message is handled. A topic has one such summary at
    most: the next one, a later plan, or a worker that takes the message
    takes it off with `retract`.
  - When the supervisor is killed while a planner runs (a crash, a power
    cut), that session counts too. The next start puts right what the topic
    says, once (`lost-tries.ts`): that the planner was interrupted, and
    whether and when it is tried again. When it was the third, the messages
    wait for your next one, and a make-up is given up and its notice moved to
    `inbox/handled/`. Until the supervisor is started again, the topic says
    what it said before. A supervisor from before this was added left no note
    of it for a message: what that topic says stays as it is, and a new
    message to it has all of them planned.
  - To have it tried at once, write another message to the topic on the page.
    To take the summary off by hand, on Linux and macOS alike:
    `echo '<why>' | MYSHAPE_HOME=<home> <checkout>/bin/myshape.sh retract <topic>-unplanned failed -`;
- **stops dispatching** when a session ends on the quota or rate limit,
  leaves running workers alone, opens a hold on that task, and resumes its
  session when the time the limit gave has passed (at least 10 minutes later,
  also when that time is past already) or the user answers 「現在恢復」;
- **follows the board's schedules** (plan section 3.8, `occurrences.ts` and
  `schedule-step.ts`), reading each occurrence from `schedules.json` every
  pass and never working one out itself:
  - on `schedule.upcoming` it runs `schedule take <key> --note <line>` (on
    `schedule.due` too, when nothing took it yet), and from then on keeps one
    of the 2 places free for the occurrence: other work starts only while the
    sessions running plus the places kept stay under 2. Nothing running is
    stopped;
  - at the occurrence's time (its `at` in the file, since a taken occurrence
    gets no `schedule.due`) the planner plans from the topic's goal and the
    schedule's note (read from `schedules.json`, given as data), and its
    tasks are dispatched though the topic stays in 暫緩. Nothing starts for an
    occurrence before its time, nor for one whose schedule does not ring
    (paused, all paused, or waiting for the user's enable);
  - once every task of the occurrence has ended it runs `schedule close <key>
    done --note <line> --parts <json>`: one part per task, `done` or `failed`,
    with the PR it opened as the part's link, and `--link <PR URL>` when
    exactly one of them opened a PR; parts past the board's limits (20, 8192
    bytes) are left out rather than have the close refused. A planner that
    finds nothing to do closes it with only the note. Queued work of an occurrence that ended before it started leaves the
    queue;
  - on `schedule.missed`, a `soft-rt` occurrence is made up once (unless the
    notice has expired); a `hard-rt` or `none` one gets a `report` summary
    saying it was missed, filed under the topic;
  - `schedule.untaken`, `schedule.timed_out` (the board ended an occurrence at
    its closing time) and `schedule.ended` (a schedule passed its end date)
    are logged and retired: nothing is made up or started for them;
  - an occurrence whose planner gives no plan is not planned again until the
    supervisor is started again, and the topic says so. The occurrence stays
    taken and open; after a restart it is planned again, unless it has closed.
    A make-up is tried again without a restart (see "keeps what was not
    planned" above);
  - an occurrence's tasks are named after it (`<schedule>-at-<UTC>-<n>`, a
    make-up `<schedule>-at-<UTC>-makeup-<n>`, the missed report's carrier
    `<schedule>-at-<UTC>-missed`, at most 64 characters, with a long schedule
    id cut and a SHA-256 prefix added), so a restart finds which task works for
    which occurrence. The carrier is a summary-only id: it has a tag so the
    board files the report under the topic, but no task and no ledger line, and
    a repeated missed notice writes no second tag line or summary. A restart never takes an occurrence the file already says is
    taken, and starts and closes one it took before;
  - a topic with a schedule is never proposed closed;
- **reconciles** at start: a worker of the last run that was still working is
  `paused`, a task listed in both `tasks.json` and `queued.json` stays in
  `tasks.json` only, worktrees git no longer lists are dropped from
  `tasks.json`, and a lock in the worktree root keeps a second supervisor
  away.

`src/supervisor/hashtags.ts` keeps topics tagged. Each time the planner
plans a topic (its first plan, a plan after the user writes to the topic,
and each scheduled occurrence's plan) it is shown the board's hashtags, as
`bin/myshape.sh hashtags` lists them: most used first, at most 200, each with
how many topics carry it, whether it is locked, and up to three live topics'
names as examples, each cut to one plain line of at most 40 characters. It
may ask for at most three changes to that topic: `listed` puts on one the
board has, `new` opens one, `remove` takes off one the topic has. The
supervisor sends them for the topic it planned, never one the model names:

- a name is trimmed, loses one leading `#`, is NFKC-normalized, and has runs
  of spaces, `-`, `.` and `/` turned into `_` when that makes it a hashtag
  name; one that still is not is dropped;
- a name put on matches the board's list by key, then by key without
  underscores (exactly one), and is sent in the board's spelling; `listed`
  that matches nothing is dropped, never opened, and only `new` sends
  `--new`;
- a name taken off must be on the topic (hashtags left on topics merged into
  it count) with the same key, and the topic's own spelling is sent;
- locked hashtags, a key asked both ways in one plan, and a change the
  user reverted on the page (same topic, hashtag and kind of change, read
  from `events.jsonl`) are dropped.

Each change left then goes through the guarded hashtag operation: through
`bin/myshape.sh hashtag`, one at a time, only when the name is a hashtag name
and the user's `aggregator_may_tag`, `aggregator_may_create`, lock,
per-topic, board-wide and hourly limits (read from `hashtags.json` and
`events.jsonl`) allow it; nothing is sent once the supervisor is stopping.
The board records each change `by: aggregator` and lists it on the page,
where the user can take it back. A change that is dropped or refused is
logged, never retried or spelled another way, and every name and board reply
in a log line is written as a JSON string with control and direction
characters escaped. A topic in 暫緩 with no schedule is not planned, so its
hashtags are not changed.

The agent creates no topic, and creates, edits, pauses, resumes, skips or
deletes no schedule: its only schedule commands are `take` and `close … done`.

The model is the user's setting, passed to every session unchanged; with no
setting, sessions get no model option.

This adapter uses an API key; the author uses a subscription token for own
use. The credential is read from a file only its owner can read
(`credential.ts`), goes only into the sessions' environment, as exactly one
name, and is taken out of every text the supervisor writes.

## What the board runs: `bin/agg-board.mjs`

One self-contained file, run by the board as both its feed and its deliver:

| Call | What it does |
| --- | --- |
| `agg-board.mjs feed main <offset> <sha> [<closed-offset> <closed-sha>]` | Prints the home's report (contract section 4): tasks, queued tasks, open holds, topic tags, the ledger from the board's cursor and `machines`, the computer the supervisor runs on ([below](#the-機器-tab)), built from the state files |
| `agg-board.mjs topics main <task>...` | Prints `{"topics": {...}}`, the topic tags of those tasks |
| `agg-board.mjs deliver` | Reads one action record on stdin and prints one outcome line (contract section 7.1) |

What `deliver` does with each kind:

| `kind` | It | Outcome |
| --- | --- | --- |
| `message`, `notice` (any `event`, known or not) | lands the record in `agg/inbox/<id>.json` | `delivered` |
| `direct` | lands it when `tasks.json` has the worker in any state but `done` or `failed` | `delivered`; `failed` with 「這個 worker 已經結束，訊息沒有送出。」 for an ended worker, and for an unknown worker or text that starts with `/`, `$`, `!` or `-` |
| `answer` | writes `agg/answers/<task>.json` when the task's hold is open and its question's SHA-256 is the record's `question_sha256`, then lands it in the inbox | `delivered` (the same answer again too); `handled_elsewhere` when the hold is closed, gone, asks another question or already has another answer; `retry` while the answer to an older question is still waiting for the supervisor |
| `tag` | appends `<topic> <time>` to `agg/tags/<task>` when its last line is still the one the board saw, then lands it in the inbox | `delivered` (also when the task is already under that topic); `handled_elsewhere` when it was filed elsewhere since |

Every kind is safe to deliver twice: a write id already in `inbox/` or
`inbox/handled/` is `delivered` with nothing written. A record whose shape is
wrong (not one line of JSON, `v` not 1, an unknown kind, a missing field, an
id, home, task or topic that is not a plain name) exits 2 and writes nothing;
so do `feed` and `topics` for an argument of the wrong shape or a home other
than `main`. While `agg/`, `agg/inbox/`, `agg/answers/` or `agg/tags/` is
missing, `deliver` answers `retry` and `feed` exits 4 with a one-line banner.

What it does not do:

- It reads only `$MYSHAPE_HOME/agg/` and its own file (to name its version as
  `code_commit`: the start of its own SHA-256). It writes only the three kinds
  above, under `$MYSHAPE_HOME/agg/`. It never touches the board's `data/`,
  `state/` or `config/`.
- It reads one environment name, `MYSHAPE_HOME`, of the five the board hands
  its programs.
- It starts no process, opens no network connection, calls no model and
  loads nothing but Node's built-in `fs`, `path` and `crypto`. The page's
  confirmation binds this one file's SHA-256, so the confirmation covers all
  of what the board runs.

The state files and who writes each are in
[`spec/state-files.markdown`](spec/state-files.markdown); their TypeScript
types are in `src/state-files.ts`.

### The 機器 tab

The page's 機器 tab has a card, 「這台電腦」, for the computer the supervisor runs
on: how busy its CPU is, its memory, the free space on the disk that holds the
workers' worktrees, and which tasks are on it. There is nothing to set up, on
Linux or on macOS. The card is only for you to look at: claude-agg starts and
stops nothing because of it.

- **On macOS** the available memory always shows as 「?」, because Node cannot
  tell it there. The rest is the same as on Linux.
- **「問不到」 on the card** nearly always means the supervisor does not run.
  Look at its terminal and start it again.
- **Only this computer** is on it, not your others and not your phone.

The supervisor reads the computer once a minute and writes `agg/machine.json`;
`feed` passes that on, so the program the board runs asks the computer nothing
itself. What each number is and how to fill in the CPU's score:
[`spec/machine.markdown`](spec/machine.markdown).

## Wiring it to a board

The board runs the program only after you confirm it on the page,
and asks again whenever its content changes (contract section 7).

1. Use a board home of its own, with its own port in `config/myshape-port`.
2. Make sure the program's group cannot write it; the board refuses a
   group-writable program that needs a confirmation, even a confirmed one:

   ```sh
   chmod g-w <checkout>/adapters/claude-agg/bin/agg-board.mjs
   ```

3. Create the agent's state directories in that home:

   ```sh
   mkdir -m 700 <home>/agg <home>/agg/inbox <home>/agg/inbox/handled \
     <home>/agg/answers <home>/agg/answers/handled <home>/agg/tags
   ```

4. Write `<home>/config/myshape-aggregator.json`, mode 0644, naming the
   program by its absolute path in the checkout the board runs from, as both
   feed and deliver:

   ```json
   {"v":1,"name":"claude-agg","feed":"<checkout>/adapters/claude-agg/bin/agg-board.mjs","deliver":"<checkout>/adapters/claude-agg/bin/agg-board.mjs"}
   ```

5. Open the board (`MYSHAPE_HOME=<home> <checkout>/bin/myshape.sh open`) and
   confirm the program on the page, in its two steps. The second step shows
   the full path and the program's SHA-256; check it against
   `sha256sum <checkout>/adapters/claude-agg/bin/agg-board.mjs`. One
   confirmation covers both roles.

Only you confirm it, on the page. The agent never reads the board's
token, never calls the page's API and never writes the board's confirmation
record. After a `git pull` that changes `agg-board.mjs`, the board stops
running it and holds its writes until you confirm the new content.

`agg-board.mjs` must never be moved or copied into the repository's top-level
`bin/`: a tracked file there that matches HEAD runs without any confirmation.
CI fails when the top-level `bin/` holds anything but the board's own files.

Neither vendor list (`myshape/vendor-files`,
`adapters/firstmate/fm-board/vendor-files`) names this directory, so a
Firstmate fork that vendors this repository does not receive it. CI checks that
too.

## Running the supervisor

It runs on Linux or macOS, from a checkout of this repository. You need:

- Node 22 or later, and pnpm (`npm install -g pnpm`, or see
  <https://pnpm.io/installation>);
- on Linux, bubblewrap and socat for the workers' sandbox
  (`sudo apt-get install bubblewrap socat` on Debian and Ubuntu; without
  them no worker session starts). macOS needs nothing more: the sandbox is
  the system's own;
- git 2.32 or later that can push to each listed repository's `origin`, and
  whose global configuration names you (`user.name` and `user.email`)
  unless the settings give `gitIdentity`; and the GitHub
  CLI `gh`, logged in (`gh auth login`): the supervisor pushes the workers'
  branches and opens their pull requests with them, and workers never see
  either login;
- a credential file (step 2).

Run it from a checkout that no worker works in: the supervisor refuses to
start when its `plugin/` lies inside the board home, the worktree root or the
main checkout of any repository listed in `repos`, so a clone you also list
as a repository cannot run it. Clone this repository once more for that.

1. Wire the program to a board home of its own (above).
2. Make an API key for the adapter and put it in a file only you can read,
   holding the one line `ANTHROPIC_API_KEY=<key>`:

   ```sh
   mkdir -m 700 -p ~/.config/claude-agg
   install -m 600 /dev/null ~/.config/claude-agg/key
   ```

   then write the line into it with an editor.
3. Write the settings file, mode 0600 (the supervisor refuses one that is a
   link or that anyone else can read or write):

   ```json
   {
     "v": 1,
     "home": "/home/<user>/agg-home",
     "worktreeRoot": "/home/<user>/claude-agg-work",
     "boardCommand": "<checkout>/bin/myshape.sh",
     "repos": {
       "app": {"path": "/home/<user>/src/app", "base": "origin/main", "defaultBranch": "main"}
     },
     "auth": "api-key",
     "credentialFile": "/home/<user>/.config/claude-agg/key",
     "gitIdentity": {"name": "Your Name", "email": "you@example.com"}
   }
   ```

   - `repos` are the only repositories workers work in (see the rule below).
     A worktree is added from `path` (the main checkout) at `base`; no worker
     may push `defaultBranch`.
   - `worktreeRoot` must exist and lie outside the board home.
   - `model` is optional: the model every session uses, passed as written.
     With none, sessions use the SDK's own default.
   - `readPaths` (optional) are absolute paths a worker's commands may read
     besides its worktree, such as a toolchain installed under the home
     directory. The supervisor refuses an entry that is your home directory
     or one above it, or that holds the credential file, the board home,
     `~/.config/gh`, `~/.ssh` or `~/.claude/.credentials.json`. Workers'
     commits do not need `~/.gitconfig` listed here: their git reads only the
     identity file of `gitIdentity` in place of `~/.gitconfig`, listed or
     not.
   - `gitIdentity` (optional) is the name and email on workers' commits.
     Without it the supervisor runs `git config --global user.name` and
     `git config --global user.email` once, when it starts, and takes those
     two values and nothing else of your git configuration (no included
     file, no repository's own configuration). Each must be one line with no
     control characters and nothing at either end that git strips (a space,
     `,`, `:`, `;`, `<`, `>`, `"`, `'` or `\`): a name of at most 128
     characters without `<` or `>`, and an email shaped like
     `you@example.com` of at most 254. When
     one is missing or does not fit, the supervisor does not start; it says
     which value and from where, and the two ways to set it: `gitIdentity`
     here, or `git config --global user.name "Your Name"` (or `user.email`).
     Each worker session gets its own git configuration file holding only
     that `[user]` name and email, mode 0400, named by `GIT_CONFIG_GLOBAL`
     (with `GIT_CONFIG_NOSYSTEM=1`), in a folder of its own, mode 0700, under
     `.claude-agg-identity` in `worktreeRoot`, beside the worktrees and
     outside every path a worker may write. The folder is removed when the
     session ends or does not start; one that cannot be removed is logged and
     stays, one of a supervisor that was killed stays too, and nothing removes
     either later. The worker cannot change, remove or replace it. Claude
     Code leaves `GIT_CONFIG_GLOBAL` out of the environment of a worker's
     commands, so the worker's settings also hold a SessionStart hook that
     writes the two `export` lines to the file Claude Code runs ahead of
     each command (`CLAUDE_ENV_FILE`): at the start, and again on a resume,
     clear or compact. The hook names the file's path in a shell command, so
     a session does not start when that path, under `worktreeRoot`, holds a
     character other than `A`–`Z`, `a`–`z`, `0`–`9`, `/`, `.`, `_` or `-`. Workers' git reads it in
     place of your global configuration and reads no system configuration,
     so a credential helper, `commit.gpgsign` or any other setting of your
     global or system git configuration does not apply to their commits. A
     repository's own configuration (its `.git/config`) still applies, as
     it does for any git: a `user.email` set there wins over this one. A
     shell profile that sets `GIT_CONFIG_GLOBAL` or `GIT_CONFIG_NOSYSTEM`,
     or puts a different `git` first on `PATH`, can change which
     configuration or which `git` a worker's commands use; if commits must
     carry `gitIdentity`, leave those out of the profile a worker's shell
     loads, or check the author of a worker's commit. The
     supervisor's own git, which pushes the workers' branches, keeps your
     configuration.
   - `credentialFile` is the absolute path of the credential file: a regular
     file (not a symbolic link), owned by you, mode 0600 or stricter, holding
     exactly one line `ANTHROPIC_API_KEY=<key>`, with nothing else in the file
     (a final newline is fine; no spaces around `=`, no quotes, no `export`).
     Anything else and the supervisor does not start, saying which line it
     wanted.
   - `auth` is `api-key`. The other mode the settings take,
     `subscription-token`, is the author's own use and is not described here.
4. Start it, from the repository root:

   ```sh
   pnpm --dir adapters/claude-agg install --frozen-lockfile
   pnpm --dir adapters/claude-agg run supervisor <path to the settings file>
   ```

   The `supervisor` script builds `src/` into `dist/` and runs
   `bin/claude-agg-supervisor.mjs`, which starts the board service if it is
   not running, takes the lock `<worktree root>/.claude-agg-supervisor.lock`
   (a second supervisor on the same root does not start), and runs a pass
   whenever the board's files or the agent's inbox change and at least once a
   minute. Once a minute it also reads the computer it runs on, for
   [the 機器 tab](#the-機器-tab). It logs to the terminal.
5. Stop it with Ctrl-C, or `kill <pid>` with the pid it printed (also in the
   lock file). It starts nothing more, aborts the sessions that run, gives
   the lock back and exits 0. A task whose worker was cut off is `paused` at
   the next start, its worktree and session kept. A second Ctrl-C while it
   stops ends it at once.

There is no service unit: it runs while its terminal does.

### The plugin: `plugin/`

`plugin/` is a Claude Code plugin named `claude-agg` with two skills and
nothing else: no hooks, MCP servers, agents, commands or settings.

- `skills/claude-agg-worker/SKILL.md` is the workers' rules: stay in the
  worktree, the Bash command forms that are always refused and what to write
  instead, hand work over only through `push_branch` and `open_pr`, leave the
  board alone, and the JSON a worker hands back. Every worker session loads
  the plugin through the SDK's `plugins` option. What the workers must not
  do is enforced by the supervisor's own code (the sandbox, the permission
  rules, the guard and the forge tools), not by this text.
  - A worker may use only the worker skill: its options set the SDK's
    `skills` to `["claude-agg:claude-agg-worker"]`, so the Skill tool
    refuses every other skill (the status skill, Claude Code's own, the
    target repository's), and the SDK adds the allow rule
    `Skill(claude-agg:claude-agg-worker)`.
  - With this Claude Code version a skill that carries only safe properties
    needs no allow rule; the worker skill carries only a name and a
    description. A skill with `allowed-tools` or `hooks` would wait for an
    approval nobody gives.
  - A skill brings text only, and every tool it leads to is held to the
    same rules as the rest of the session.
- `skills/claude-agg-status/SKILL.md` is for you: in your own Claude Code
  session it reads the supervisor's state files and tells you what it is
  doing, what waits for you on the board, and how to pause and resume it.
  It changes nothing.

At start the supervisor resolves the plugin once and refuses to start when
it is a symbolic link or holds one, holds any file but its manifest and the
two `SKILL.md` files, when the manifest declares anything but its name and
description, when a skill's frontmatter declares anything but its name and
description, or when a skill holds a command that would run when it loads.

To use the status skill you need Claude Code itself installed (the
supervisor uses the copy bundled with its SDK, which is not on your `PATH`;
see <https://code.claude.com/docs/en/overview>). Start it with the plugin
directory of the same checkout:

```sh
claude --plugin-dir <checkout>/adapters/claude-agg/plugin
```

and ask for it with the settings file the supervisor runs with:

```text
/claude-agg:claude-agg-status <path to the settings file>
```

It tells you whether the supervisor runs, the questions waiting for you,
tasks that are stuck and why, what runs and what waits, and the pull
requests ready for you. You answer questions and do the steps it lists on
the board's page. To pause, stop the supervisor (Ctrl-C, or `kill <pid>`);
to resume, start it again with the same command.

**Which repositories may be listed.** A worker session runs the hooks and
permission rules committed in its repository's main checkout
(`.claude/settings.json`, outside the sandbox, with your access), and GitHub
runs that repository's workflows on every branch the supervisor pushes for a
worker, on code the worker wrote. So list a repository only if:

- it is yours;
- you have read its main checkout's `.claude/`;
- every workflow that a push or a pull request triggers in it is read-only
  (its token's permissions are read) and uses no secrets;
- its main checkout's `.git/config` holds no credential (no token in a remote
  URL, no `http.extraheader`): a worker's commands can read that `.git`.

## Watches: 把關

A watch is a note you leave for the supervisor: "when a worker changes one of
these files, let me look first." It names a repository, the branch the work
goes into, and the files. When a worker wants to push a commit that changes
one of them, the supervisor does not push it. The task stops and a question
shows on the page's 待辦 tab, under 等你決定. You read the change on your own
computer and answer; only then does the commit go to GitHub, or not.

With no watch, nothing here applies and pushes work as before.

### Add, list and retire a watch

Do this while the supervisor is stopped: press Ctrl-C in its terminal, and
start it again afterwards (step 7 of the [Quick start](#quick-start)). The
commands are the same on Linux and macOS, in a terminal in `<checkout>`. They
need Node 22 or later, and `agg/` in your board home, which the supervisor
makes at its first start.

```sh
export MYSHAPE_HOME=<home>

# Once after each update of the checkout: the watch commands run the built program.
pnpm --dir adapters/claude-agg install --frozen-lockfile
pnpm --dir adapters/claude-agg run build

# The ids of your topics.
bin/myshape.sh list

# Add a watch.
node adapters/claude-agg/bin/agg-state.mjs watch add login-look \
  --title 'Changes to the login' \
  --then 'Read the whole change to the login code' \
  --topic billing \
  --review 2027-01-31 \
  --repo github.com/owner/app \
  --branch main \
  --path src/login.ts \
  --path 'src/auth/'

# See all watches, with the commits you answered about.
node adapters/claude-agg/bin/agg-state.mjs watch list

# Take a watch away.
node adapters/claude-agg/bin/agg-state.mjs watch retire login-look
```

| Part | What to write |
| --- | --- |
| `login-look` | A short name of your choice: small letters, digits and `-`, at most 60 characters |
| `--title` | One line that says what the watch is about; it is in the question |
| `--then` | One line that says what you want to do when it is hit; it is in the question too |
| `--topic` | The id of the topic the watch belongs to. While the watch is there, the supervisor does not propose closing that topic |
| `--review` | The day to think again about whether you still need the watch, as year-month-day |
| `--repo` | `github.com/<owner>/<repo>`, as `git -C <repo's main checkout> remote get-url origin` shows it, without `https://` and `.git` |
| `--branch` | The branch pull requests of that repository go into: its `defaultBranch` in the settings file |
| `--path` | A file, from the top of the repository. End it with `/` for a folder and all in it. One `*` stands for any text, also across folders: `'src/*.sql'`. Capitals count. Give `--path` once for each |

To change a watch, retire it and add it again. That also forgets your answers
under it. One `watch add` names one repository; use a second watch for
another. There may be at most 100 watches, and 500 paths in one repository.

The page shows each watch as a waiting item of its topic, 「把關：<title>」,
until its review date. It is not work, and the supervisor never starts it. A
day after the review date the page counts it as an item nobody takes care of
and in time asks you about it: retire the watch, or add it again with a later
date.

### The question

The question on the task reads 「這個分支在版本 <commit> 改了 <file>，看過了嗎？」.
Below it are the watch's name and your `--then` line, the first five changed
files under the watch, and one `git` command (up to three when the branch has
more than one starting point, and then how to list the others). When more than
five watches are hit, the others are named only. Run the command in a terminal on the computer the
supervisor runs on: it shows the change, which is not on GitHub yet. File
names come from the worker, so letters outside plain ASCII show as `\uXXXX`
and a long name is cut.

| Your answer | What happens |
| --- | --- |
| 「看過了，推送」 | That one commit may be pushed. The worker goes on, pushes it and carries on with the task |
| 「不要推送」 | That commit is not pushed, and you are not asked about it again. The worker goes on knowing your answer. When it changes the work, the new commit gets a new question; when it tries the same commit again, the push is refused |
| Anything you type yourself | The worker gets your words, for example what to change. Nothing is let through: when it pushes a watched change, you are asked again |

A new commit always gets a new question when the branch still changes a
watched file, also when you let the commit before it through. Only the
question the supervisor asks counts: when a worker asks you something that
looks the same, your answer lets nothing through, and you are asked again. A
commit that changes anything under `.github/` is still refused, whatever you
answered.

An open question and your answers are kept when the supervisor restarts. The
last 40 answers of each kind are kept for each watch.

When `<home>/agg/watches.json` cannot be read (it was changed by hand, made by
a newer version, or other people may read it), no worker's push goes through
until it is right again; the task's summary and the log say what is wrong.
Only you, or a program running as you, can change that file: what a worker
writes never adds, changes or retires a watch.

### What a watch does not stop

- A push you make yourself, or a merge you make on GitHub or by hand. The
  supervisor looks only at what a worker pushes through it.
- A commit that was pushed before the watch was there.
- A worker's branch that goes into another branch than the watch names: the
  watch counts only where `--branch` is the repository's `defaultBranch`.
- A change to a file under its new address when a repository was renamed on
  GitHub: the watch goes by the owner and name in the main checkout's
  `origin`. Add the watch again under the new name.
- A worker that writes the same thing in another file. A watch knows file
  names, not what is in them.

## Running without the supervisor

When no supervisor runs, an agent session (or a person) can play the
supervisor by hand with two scripts in `bin/`: it writes the state files with
`agg-state.mjs` and watches the inbox with `agg-watch-inbox.mjs`. Both run
with Node 22 or later. `agg-state.mjs` needs `MYSHAPE_HOME` set to the board
home's absolute path; so does the watcher, unless it is given the inbox
directory. The board runs neither, so neither needs a confirmation on the
page.

Do steps 1 to 5 of [Quick start](#quick-start) first, so the board runs and its
page is connected. A **hold** is a question a task waits on until you answer it
on the board's page. This example puts one task on the board under a topic, asks
a question about it and finishes it:

```sh
export MYSHAPE_HOME=<home>
bin=<checkout>/adapters/claude-agg/bin

# A topic with the id "billing", and one task under it.
<checkout>/bin/myshape.sh create 'Billing page' --goal 'Fix the totals' --id billing
node "$bin/agg-state.mjs" init
node "$bin/agg-state.mjs" task fix-totals kind=ship state=working title='Fix the totals'
node "$bin/agg-state.mjs" tag fix-totals billing
node "$bin/agg-state.mjs" ledger task.dispatched fix-totals

# Ask a question. It shows on the page's 待辦 tab, under 等你決定.
node "$bin/agg-state.mjs" hold fix-totals 'Rounding' 'How should totals round? 選項：Up | Down'

# Wait for the answer: this prints a line for each action taken on the page.
# Press Ctrl-C when the answer's line is there.
node "$bin/agg-watch-inbox.mjs"

# Take the answer, put its inbox file away and end the task.
node "$bin/agg-state.mjs" close-hold fix-totals
mv "$MYSHAPE_HOME/agg/inbox/<file>" "$MYSHAPE_HOME/agg/inbox/handled/"
node "$bin/agg-state.mjs" task fix-totals state=done
```

`<file>` is the file name the watcher printed on the answer's line.

| Command | What it does |
| --- | --- |
| `agg-state.mjs init` | Makes `agg/`, its directories and empty `tasks.json`, `holds.json` and `queued.json`; leaves files that exist alone. Every other command needs `agg/` |
| `agg-state.mjs task <task> <field>=<value>...` | Makes or updates the task in `tasks.json`, with `detail` `""` and `unstarted` `false` unless given. Refuses, and writes nothing, an entry the board could not show as given: `kind` non-empty text other than `secondmate`, `state` one of `working`, `paused`, `blocked`, `failed`, `done`, `unstarted` `true` or `false`. Also refuses the fields only the supervisor sets: `repo`, `session_id`, `worktree`, `branch`, `pr_url`, `model`, `cost_usd_estimate` |
| `agg-state.mjs drop-task <task>` | Takes the task out of `tasks.json`; refuses a task that is not there, and one whose hold is open or whose answer is still in `answers/` (`close-hold` first) |
| `agg-state.mjs tag <task> <topic>` | Appends `<topic> <UTC time>` to `tags/<task>` |
| `agg-state.mjs ledger <event> <task> [<field>=<value>...]` | Appends one line to `ledger.jsonl`, with `v`, `ts`, `event` and `task` set by the script (a field of those names is refused). `<event>` is one the board knows: `task.dispatched`, `task.status`, `task.pr_ready`, `task.merged` or `task.cleaned_up`; `task.status` needs `state=`, `task.pr_ready` needs `pr=https://github.com/<owner>/<repo>/pull/<number>`, a `state` must be one of the five task states, and `kind` cannot be `secondmate` |
| `agg-state.mjs hold <task> <title> <question> [release\|close]` | Opens the task's hold in `holds.json`, replacing an earlier one, and prints `question_sha256 <hex>`. The task must be in `tasks.json`, and the title and question must not be blank. Options go on the question's last line as 「選項：A \| B」 (two or more), as the board reads them; other options are refused. Refused while `answers/<task>.json` is there: `close-hold` first |
| `agg-state.mjs close-hold <task>` | Does what the supervisor does with the task's answer: when there is none, or it answers the question the hold asks now, marks the hold `closed` and moves the answer from `answers/<task>.json` to `answers/handled/<task>.<write-id>.json`; when it answers an earlier question, only moves it there, leaves the hold as it is, and says so. Refuses a task with no hold |
| `agg-state.mjs show` | Prints `tasks.json`, `holds.json` and `queued.json` |
| `agg-state.mjs watch add\|list\|retire` | Keeps the watches in `watches.json`: the forms, the values and what they do are in [Watches](#watches-把關). Refuses what the supervisor would refuse. Needs the package built, and says so when it is not |
| `agg-watch-inbox.mjs [--for <ms>] [--every <ms>] [<inbox>]` | Prints `inbox <file> -> <one-line summary>` for each record file in `agg/inbox/`: those there first, in `received_ms` order, then each new one, checking every 2 seconds; says on stderr while the directory is missing |

In `<field>=<value>`, a field the formats type as text keeps its value as text
(for `task`: `kind`, `state`, `detail`, `title`; for `ledger`: `kind`, `state`,
`text`, `pr`), so `detail=42` stores `"42"`. Any other value is read as JSON
when it parses (`unstarted=true`) and kept as text otherwise. Give
`task.merged`'s `pr` the pull request's URL too: the board shows the PR link
only from a URL. Each command takes the arguments its form above shows (`...`
is one or more, `[...]` may be left out); more or fewer are refused.

`agg-state.mjs` writes the formats of
[`spec/state-files.markdown`](spec/state-files.markdown), each whole file the
way the supervisor does (a new temporary file, synced, then renamed over the
old one), checks each file it reads as the supervisor does (a `v` 1 object of
the right shape), and refuses a task or topic id outside the board's grammar.
`init`, `task`, `drop-task`, `hold`, `close-hold` and `watch` read and rewrite
whole files, so each holds the lock file `agg/.agg-state.lock` (made with `wx`,
holding `<pid> <host>/<platform> <nonce>`, and on Linux the PID namespace after
the platform) while it does and removes it after: runs started together, as an
agent session's parallel tool calls are, take turns instead of losing each
other's writes. A run waits for the lock at most 5 seconds by a monotonic clock
(plus one last pass), whatever it finds: then it exits 2 when another run holds
the lock (run the command again), or 1 when the lock cannot be made and nothing
holds it (check `agg/`'s permissions). A lock is stale when it names this host,
platform and PID namespace and its pid no longer runs (its run was killed), or
when its time is more than 60 seconds ago; a lock dated ahead is judged by its
pid, and the 5 seconds bound the wait for it. A lock that names another host,
platform or PID namespace is judged by its time only, because its pid cannot be
looked up from here: a WSL run and a Windows run share a host name, and each
sandbox or container can have a PID namespace of its own. So a lock left by a
run killed in another sandbox is taken over only once it is 60 seconds old;
until then a run exits 2, and running it again later works. Using one board
home from two WSL distros has not been tried, so do not. A run takes a stale
lock over while it holds `agg/.agg-state.lock.break`, made and judged stale the
same way: it checks that the lock still is the one it judged stale (same text
and time) and removes it. Two runs can still both get in, in two cases: a run
that holds the lock (or the guard) more than 60 seconds by the reader's clock
(paused, or its file times more than 60 seconds behind) is taken over while it
still runs; and when the guard is stale too, two runs can both hold it, and
both get in if one of them also pauses between checking the stale lock and
removing it while the other removes it and makes its own. `tag` and `ledger`
append one line in one write and take no lock; `show` only reads. Readers skip
both files, as they skip every name that starts with `.`.

Its exit codes are its own, not `agg-board.mjs`'s (which exits 1, not 2,
without an absolute `MYSHAPE_HOME`): 0 done; 1 a state file could not be read
or written, or is not the spec's format (stderr names the file), or the lock
could not be made though nothing holds it; 2 a bad argument (too many or too
few included), an unknown command or id, a step the state does not allow yet
(stderr says what to run first), the lock still held by another run after 5
seconds, or no absolute `MYSHAPE_HOME`. Nothing is written on 2. The watcher
exits 2 on a bad argument.

Whoever plays the supervisor reads each file the watcher prints, acts on it,
and moves it into `inbox/handled/` under the same name; what is still in the
inbox is unhandled, so a watcher started again misses nothing. To pass an
answer on, it runs `close-hold`, which moves the answer out of `answers/` so
the task can be held again; until then the board's answer to a new hold for
that task gets `retry`. When `close-hold` says the hold stays open, the answer
it moved was to an earlier question: run it again to close the hold, unless you
still want the question answered. An agent session runs the watcher under a
tool that wakes it on each line a command prints.

Never do this while the supervisor runs: the supervisor must stay the only
writer of `tasks.json`, `holds.json`, `queued.json`, `ledger.jsonl`,
`machine.json` and `watches.json`, and the only one that moves files into `handled/`. Stop the supervisor first, and stop
playing it before you start the supervisor again. The supervisor did not start
the tasks made by hand, and `task` refuses the fields that record its own runs
(`repo`, `session_id`, `worktree`, `branch`, `pr_url`, `model`,
`cost_usd_estimate`), so such a task has no worktree for it to clean up and no
session for it to resume. On start it sets a `working` one to `paused` and
leaves the others as they are; when anything would resume one (an answer, a
direct message, a stall nudge, a 要你動手 item it waited on, or the end of a quota
stop), it ends it as `failed` (no session). A task the supervisor made keeps
its own fields when you change it by hand: setting one to `state=failed`, or to
`state=done` with no `pr_url`, lets the supervisor remove its worktree on
start, as it does for its own ended tasks (when the branch is pushed and the
worktree clean). So before you start the supervisor again, handle or move what
is in `inbox/`, `close-hold` each hold you opened (again when it says the hold
stays open), and `drop-task` each task you made by hand, or set it to
`state=done` to keep it on the board as ended. Its tag file and ledger lines
stay.

## Running the checks

Node 22 or later and pnpm (CI uses the version locked in
`ci-tools/board-tests/`). From the repository root:

```sh
pnpm --dir adapters/claude-agg install --frozen-lockfile
pnpm --dir adapters/claude-agg run typecheck
pnpm --dir adapters/claude-agg run lint
pnpm --dir adapters/claude-agg run format:check
pnpm --dir adapters/claude-agg test
```

`typecheck` checks the scripts in `bin/` too, from their JSDoc types
(`checkJs`); lint and format cover `src/` and `bin/`. The tests run the
program, `agg-state.mjs` and `agg-watch-inbox.mjs` as child processes against
scratch homes, and the supervisor with a
scripted `query()` and fake commands; `worktrees.sandbox.test.ts` runs real
git in sandbox repositories under its own temporary directory. The tests in
`src/board.integration.test.ts` and `src/worker-loop.integration.test.ts`
start a real board service in a scratch root and home on a free port, so they
run only when `CI` is set (GitHub's runner sets it) and are skipped otherwise.
The schedule test in `worker-loop.integration.test.ts` waits for the board's
real clock (about three minutes): the user's schedule is made through the
page's API, a few minutes ahead.

`src/supervisor/real-claude.test.ts` runs the bundled `claude` binary itself
(the sandbox starting, what a worker can and cannot reach, resume not loading
a worktree's `.claude/`, a worker loading the plugin and its skill), so it
runs only when `AGG_REAL_CLAUDE=1` is set and skips otherwise; see that file
for what it needs. Its plugin cases alone run with `-t "plugin skill"`, and
the cases for a worker's tools and skills (exactly the listed tools, the
forge tools called directly, the status skill refused) with
`-t "explicit tools"`, the planner's case (exactly its listed tools, reads
only in the listed main checkout) with `-t "planner tools"`, and the cases
for a worker's commit author and its identity file (the author it gives, at
the start and after a resume, and that neither sandboxed commands nor the
file tools can change or replace it, its folders or the session's env file)
with `-t "git identity"`. After the Agent SDK version in `package.json`
changes, run the `planner tools` and `explicit tools` cases again before
merging it: a tool the new version adds by itself would make the supervisor
stop every planner or every worker at its start.

The `Claude aggregator` job in `.github/workflows/tests.yml` runs the same
checks, plus the guards on the top-level `bin/`, the vendor lists and imports.
