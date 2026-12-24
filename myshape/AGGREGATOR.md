# How an aggregator works with the board

If your framework installs its own board rules (Firstmate does, with
`fm-board.sh install-rules`), follow those and not this file. This guide is for
an aggregator without them, such as a Claude Code session acting as the
aggregator.

The contract the board holds an aggregator to is in
[`spec/contracts.markdown`](spec/contracts.markdown) (sections 4 and 7); this
file is how to behave on top of it. `myshape.sh` below is
`<checkout>/bin/myshape.sh`, run with `MYSHAPE_HOME` set to the board home's
absolute path; `bin/myshape.sh --help` prints every form. How to record tasks,
holds, tags and ledger lines depends on your own state;
[With claude-agg by hand](#with-claude-agg-by-hand) lists the commands for
claude-agg.

## Anything waiting on the user goes on the board

- Never leave something the user has to do or decide only in chat. The chat
  gets one line that points at the board.
- A hands-on step (a sudo command, a login) is a 要你動手 item:
  `myshape.sh todo add <task> <title> --topic <topic> --do <one line>`. Give
  each command the user must run its own `--cmd` (a command of several lines
  is still one `--cmd`), put guidance in `--note`, and split the work with one
  `--step <one line>` per step, followed by that step's `--cmd`s, if any.
  `--ref <text>` comes back in the board's notices about the item.
- A question is a hold that your feed reports in `holds[]`, on a task it
  reports in `tasks[]`. Record how the answer ends it: `close` when the answer
  is the whole matter, `release` when unfinished work waits on it, such as
  approval to merge.
- A task has one hold at a time; ask that task nothing else until the open
  question is answered. When one decision has to wait for another, open only
  the first.
- Put a question's options on its last line as `選項：A | B` (two or more);
  the page turns them into buttons.
- The chat line for a question starts with what
  `myshape.sh which [--home <id>] <task>` prints, then
  `等你決定：<question and options>`.

## Watch for the user's actions

- Whatever your deliver program writes must wake you. An aggregator that only
  looks when someone asks misses answers, 做完了 presses and notices.
- A notice's `text` says what happened, not what to run, and is never itself
  the user's question: do not open a hold just to relay one. Open a hold only
  when work truly waits on the user.

## When the user presses 做完了

- The board does not close the item; it sends `todo.claimed`. Check that the
  step really took effect, then run `myshape.sh todo done <task>`, or
  `myshape.sh todo failed <task> --reason <one line>` to put it back in front
  of the user.
- When an item is no longer needed, run
  `myshape.sh todo obsolete <task> --reason <one line>`.

## Topics

- Before new work, find its topic with `myshape.sh list`. When none fits, run
  `myshape.sh create <name> --goal <one line>`. Keep topics narrow: one
  concrete thing each. Tag the work to it, so your feed reports it in
  `topics{}`.
- Choose a queue (`create --queue`, `myshape.sh move`) only when the user
  names one, or to put a topic in 暫緩 for a schedule you add.
- You may put hashtags on and take them off
  (`myshape.sh hashtag <topic> +<name>`, `--remove <name>`) and tell the user
  afterwards. Add `--new` only for a name that means something the board's
  hashtags do not, and point new hashtags out.
- When a topic's goal is met, or the board reminds you a topic has no open
  work and it is done, run
  `myshape.sh close-propose <topic> --reason <one line>`. The user decides
  whether it closes. Never propose closing a topic that has a schedule or a
  recurring mark (`list --json` shows both).
- When another recurring job of yours runs a topic's work (for example a
  daily job that writes a weekly report on Mondays), mark the topic:
  `myshape.sh recurring <topic> --run-by <id> [--cadence <one line>]`, where
  `<id>` is the topic or schedule id of the job that runs it, never a name.
  The board then keeps the topic in 暫緩, lists it on its 排程 tab and does
  not remind you that it has no work. When that job stops running it, run
  `myshape.sh recurring <topic> --clear`; the topic goes back to 一般 and
  the ordinary reminders.
- When the user asks what became of a topic or task, or the board refuses or
  cannot find a topic id, run `myshape.sh find <keyword>` and answer from what
  it prints.

## Summaries

- When a PR is ready, a report is in, a task failed or a PR landed, run
  `myshape.sh summary [--home <id>] <task> <ready|report|failed|landed> -`
  with one to three sentences on stdin. Then post one chat line that starts
  with the line it prints; a `ready` line also carries the full PR URL and the
  risk level. `--home` names a home your feed lists in `secondmates[]`; leave
  it out for `main`.
- When `summary` or `which` still fails after the exit-code rules below, post
  the chat line anyway, starting it with the task id; write the summary later
  only when a `summary.missing` notice asks for it.
- Record PR events in your ledger with the full PR URL (`task.pr_ready` and
  `task.merged` with `pr`). The board shows the PR link only from a URL.
- A `summary.missing` notice is not the user's decision: write the summary it
  names, and nothing else.
- When a summary was wrong, run `myshape.sh retract` with the same arguments
  and the reason on stdin. Never edit the board's files.

## Schedules

- On `schedule.upcoming`, or `schedule.due` when nothing took it yet, run
  `myshape.sh schedule take <key> --note <one line>` (the key is the notice's
  `occurrence.key`), and do the topic's work at its time. When it is over, run
  `myshape.sh schedule close <key> done|skipped --note <one line>`, adding
  `--link <address or report>` for where the result is and, when the run did
  several things, `--parts '<json>'` with one
  `{"name", "outcome": "done|skipped|failed", "note"?, "link"?, "topic"?}`
  each; give `topic` when a sub-item is another topic's work (for example the
  weekly report a daily run writes on Mondays), so it shows under that topic
  too. The board works out how long the occurrence ran.
- A link, the occurrence's or a sub-item's, is one of two things. Open it
  yourself first, with the access you already have; never ask for more access
  to check one.
  - An `http` or `https` address, such as a PR, with no user name or password
    and with Chinese and spaces percent-encoded. The board does not check that
    it answers.
  - A report: a UTF-8 `.md` file of at most 512 KiB in a subdirectory of your
    home's `data/`, written `data/<dir>/<name>.md` or as its full path. Not
    directly in `data/`, not in `data/myshape/`, no part of the path starting
    with a dot, no symlink or hard link. The user opens it on the board's page
    on the PC, as it is at that moment, so leave the file in place.
  The board opens a report as the occurrence closes and refuses the whole close
  when it cannot, or when a link is neither. Then copy the report to such a
  place and link that, or close without the link and say in the note where the
  result is. Never leave the occurrence open because of a link.
- On `schedule.missed` (the board was not running through an occurrence,
  so there is nothing to take or close): when its `occurrence.rt` is
  `soft-rt`, do the topic's work once now, unless its `occurrence.expires_at`
  has passed (then do nothing); when it is `hard-rt` or `none`, write a
  `report` summary, on a task tagged to the topic, that says it was missed.
- On `schedule.untaken` or `schedule.timed_out` (the board ended an
  occurrence at its closing time: nobody took it, or it was taken and never
  closed), the occurrence is over; there is nothing to take or close. Note why,
  if you know, and do not make it up unless the user asks. After several in a
  row the board puts the schedule in front of the user itself.
- On `schedule.ended` (the schedule passed its end date and rings no more),
  do nothing; the user ends or extends it.
- Run `schedule take` and `schedule close` yourself. You may also add a schedule
  for a job that comes back, and tell the user in one line afterwards; the topic
  must be in 暫緩 first (`create --queue later`, or `move <topic> later`). Edit,
  pause, resume, skip, run now (`schedule run <topic>`), change the rt of or
  delete a schedule only when the user asks. The note is the exception: write it without being asked.
- The board is memory that outlives you. When you start fresh, read the
  recurring jobs and their notes (`myshape.sh list --json`, `schedule.note`),
  and keep the notes current (`myshape.sh schedule note <topic> -`, text on
  stdin). Put no passwords or tokens in a note: the page shows it, and
  `audit.jsonl` keeps it after `--clear`. What you put in front of the user is
  yours to decide.
- For a job a script runs, a notice means: check that the script still runs and
  that its result is right.

## The machines' speed

When a machine on the 機器 tab says 還沒測速, or its CPU changed, look up the
CPU's published Geekbench 6 score once and declare it with
`myshape.sh machine score <machine-id> -` (JSON on stdin; the fields are in
`myshape.sh --help`). The method is in
[`spec/machines.markdown`](spec/machines.markdown), section 「機器的算力」:
only the CPU's name goes into the search, the chip's thread count comes from
its maker's page and not from the machine, and the numbers go in as published,
also for WSL or a virtual machine, because the board works out the estimate.
When you find nothing you trust, declare nothing. If you measure the speed
yourself, put it in the report as `cpu.score` instead: it wins over a
declared one.

## Keep the board moving

- Take an ended task off the board once its last summary is written, or was
  posted only in chat because `summary` failed (for a PR, once it merged and
  its `landed` summary is in, or it was closed without a merge): record its
  end in the ledger, close its hold, and stop reporting it in `tasks[]`. A
  task still reported as `failed` draws a `stall.nudge` after an hour and goes
  to the user after a day; one still `done`, after a day and after three days.
- On `stall.nudge`, act on every card it names: dispatch or finish the work,
  take an ended task off (a PR task stays until its PR merged or closed),
  close a hold whose answer you already have, answer a worker's question or
  open a hold for it, tag a task with no topic, verify a 要你動手 item, take
  the next occurrence of a `排程 <id>` card (one paused at the user's request
  stays paused until the user resumes it or asks you to), or propose closing
  the topic. If the work truly waits on the user, open a hold.

## Only when the user explicitly asks

Run these only when the user says so: `myshape.sh merge`, `split`, `rename`,
`goal`, `archive`, `reopen`, `stop`, `restart`, `reset-token`, and any install
of board rules (Firstmate's `install-rules`).

## Exit codes of `myshape.sh`

- 3: the outcome is unknown. Run the same command again once, unchanged.
- 69: the board service is unavailable. Relay the printed line to the user
  word for word and carry on with other work. Do not fix it or work around
  it; run the command again after the user has fixed it (for `summary`, only
  when a `summary.missing` notice asks for it).
- 1 and 2: nothing was written. The stderr line says why and what to change.

## With claude-agg by hand

When no claude-agg supervisor runs, its state is written with
`node <checkout>/adapters/claude-agg/bin/agg-state.mjs` (below `agg-state.mjs`)
and the same `MYSHAPE_HOME`; never do this while the supervisor runs. Details:
[Running without the supervisor](../adapters/claude-agg/README.md#running-without-the-supervisor).
`agg-state.mjs` has its own exit codes: its 2 also means another run held the
lock for 5 seconds, so run it again.

- First: steps 1 to 5 of claude-agg's
  [Quick start](../adapters/claude-agg/README.md#quick-start), on Linux or
  macOS, install the tools (Node 22 or later and `jq` among them), start the
  board and connect its page. Then run `agg-state.mjs init` once; every other
  `agg-state.mjs` command needs the `agg/` it makes.
- Start a task: `agg-state.mjs task <task> kind=<kind> state=working
  title=<title>`, then `agg-state.mjs tag <task> <topic>` and
  `agg-state.mjs ledger task.dispatched <task>`. Keep `state=` current
  (`working`, `paused`, `blocked`, `failed`, `done`).
- Ask: `agg-state.mjs hold <task> <title> <question> [release|close]`
  (`release` when left out). A new `hold` replaces the open question.
- Watch: run `node <checkout>/adapters/claude-agg/bin/agg-watch-inbox.mjs`
  under a tool that wakes you on each line it prints, such as Claude Code's
  Monitor tool. Read each file it names, act on it, then move it into
  `agg/inbox/handled/` under the same name.
- Pass on an answer: `agg-state.mjs close-hold <task>`. When it says the hold
  stays open, the answer was to an earlier question: run it again, unless you
  still want the current one answered.
- PR events: `agg-state.mjs ledger task.pr_ready <task> pr=<url>` and
  `agg-state.mjs ledger task.merged <task> pr=<url>`.
- End a task: `agg-state.mjs task <task> state=done` (or `state=failed`);
  once nothing more will happen to it (a PR merged and its `landed` summary
  in, a PR closed without a merge, a report or failure summarized, on the
  board or, when `summary` failed, in chat),
  `agg-state.mjs ledger task.cleaned_up <task>`,
  `agg-state.mjs close-hold <task>` if it has a hold, then
  `agg-state.mjs drop-task <task>`.
