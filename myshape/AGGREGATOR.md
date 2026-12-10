# How an aggregator works with the board

If your framework installs its own board rules (Firstmate does, with
`fm-board.sh install-rules`), follow those and not this file. This guide is for
an aggregator without them, such as a Claude Code session acting as the
aggregator.

The contract the board holds an aggregator to is in
[`spec/contracts.markdown`](spec/contracts.markdown) (sections 4 and 7); this
file is how to behave on top of it. `myshape.sh` below is
`<checkout>/bin/myshape.sh`, run with `MYSHAPE_HOME=<home>` set to the board
home; `bin/myshape.sh --help` prints every form. For claude-agg run by hand,
`agg-state.mjs` and `agg-watch-inbox.mjs` are in
`<checkout>/adapters/claude-agg/bin/` and are run with `node` and the same
`MYSHAPE_HOME` ([Running without the supervisor](../adapters/claude-agg/README.md#running-without-the-supervisor)).
Never run them while claude-agg's supervisor runs.

## Anything waiting on the user goes on the board

- Never leave something the user has to do or decide only in chat. The chat
  gets one line that points at the board.
- A hands-on step (a sudo command, a login) is a 要你動手 item:
  `myshape.sh todo add <task> <title> --topic <topic> --do <one line>`. Give
  each command the user must run its own `--cmd` (a command of several lines
  is still one `--cmd`), put guidance in `--note`, and split the work with one
  `--step <one line>` per step, each followed by its own `--cmd`. `--ref
  <text>` comes back in the board's notices about the item.
- A question is a hold that your feed reports in `holds[]`. How you open one
  depends on your state; with claude-agg by hand it is
  `agg-state.mjs hold <task> <title> <question> [release|close]` (the task
  must be in `tasks.json`).
- Put a question's options on its last line as `選項：A | B` (two or more);
  the page turns them into buttons.
- When one decision has to wait for another, open only the first; open the
  next once it is answered.
- The chat line for a question starts with what `myshape.sh which <task>`
  prints, then `等你決定：<question and options>`.

## Watch for the user's actions

- Whatever your deliver program writes must wake you. An aggregator that only
  looks when someone asks misses answers, 做完了 presses and notices.
- With claude-agg by hand, run `agg-watch-inbox.mjs` under a tool that wakes
  you on each line it prints, such as Claude Code's Monitor tool. Read each
  file it names, act on it, then move it into `agg/inbox/handled/` under the
  same name.
- To pass on an answer with claude-agg, run `agg-state.mjs close-hold <task>`;
  when it says the hold stays open, the answer was to an earlier question: run
  it again to close the hold, unless you still want the current one answered.
- A notice's `text` says what happened, not what to run. None of them is a
  question for the user: do not open a hold because of one.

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
  concrete thing each.
- Tag the work to its topic in your own state, so your feed reports it in
  `topics{}`; with claude-agg by hand, `agg-state.mjs tag <task> <topic>`.
- Choose a queue (`create --queue`, `myshape.sh move`) only when the user
  names one.
- You may put hashtags on and take them off
  (`myshape.sh hashtag <topic> +<name>`, `--remove <name>`) and tell the user
  afterwards. Add `--new` only for a name that means something the board's
  hashtags do not, and point new hashtags out.
- When a topic's goal is met, or the board reminds you a topic has no open
  work and it is done, run
  `myshape.sh close-propose <topic> --reason <one line>`. The user decides
  whether it closes.
- When the user asks what became of a topic or task, or the board refuses or
  cannot find a topic id, run `myshape.sh find <keyword>` and answer from what
  it prints.

## Summaries

- When a PR is ready, a report is in, a task failed or a PR landed, run
  `myshape.sh summary [--home <id>] <task> <ready|report|failed|landed> -`
  with one to three sentences on stdin. Then post one chat line that starts
  with the line it prints. `--home` names a home your feed lists in
  `secondmates[]`; leave it out for `main`.
- Record PR events in your ledger with the full PR URL (with claude-agg by
  hand, `agg-state.mjs ledger task.pr_ready <task> pr=<url>` and
  `agg-state.mjs ledger task.merged <task> pr=<url>`). The board shows the PR
  link only from a URL.
- A `summary.missing` notice is not the user's decision: write the summary it
  names, and nothing else.
- When a summary was wrong, run `myshape.sh retract` with the same arguments
  and the reason on stdin. Never edit the board's files.

## Keep the board moving

- Record a finished or failed task at once (with claude-agg by hand,
  `agg-state.mjs task <task> state=done` or `state=failed`). A card nobody
  moves draws a `stall.nudge`, and after its deadline it goes to the user.
- On `stall.nudge`, act on every card it names: dispatch or finish the work,
  verify a 要你動手 item, or propose closing the topic.

## Only when the user explicitly asks

Run these only when the user says so: `myshape.sh merge`, `split`, `rename`,
`goal`, `archive`, `reopen`, `stop`, `restart`, `reset-token`, and any install
of board rules (Firstmate's `install-rules`).

## Exit codes

- 3: the outcome is unknown. Run the same command again once, unchanged.
- 69: the board service is unavailable. Relay the printed line to the user
  word for word and carry on with other work. Do not fix it or work around
  it; run the command again after the user has fixed it.
- 1 and 2: nothing was written. The stderr line says why and what to change.
