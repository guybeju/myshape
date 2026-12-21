# The machine claude-agg runs on

The board's page has a 機器 tab with one card per machine. claude-agg fills in
one card: the computer its supervisor runs on. The card shows how busy that
computer is and which of claude-agg's tasks are on it. The board only shows
it; nothing is started, stopped or put off because of it.

There is nothing to set up. The card appears once the supervisor runs and the
board reads its report. It works on Linux, on macOS and in Linux inside
Windows (WSL).

## What the card says

| On the card | Where it comes from | In the report |
| --- | --- | --- |
| 這台電腦 | a fixed name | `id` is always `this-machine`, `label` always 「這台電腦」 |
| CPU: load and threads | Node's `os.loadavg()` (the 1-minute load) and `os.cpus()` (how many threads) | `load1`, `threads` |
| 記憶體 | in all: Node's `os.totalmem()`. Available: the `MemAvailable` line of `/proc/meminfo`, on Linux only | `memory.linux`: `avail_gb`, `total_gb` |
| 磁碟 worktree | Node's `fs.statfs()` on `worktreeRoot` of your settings file, the folder that holds the workers' worktrees | one entry in `disks` |
| 「只有 WSL 這一邊」 beside the memory | `/proc/version` names Microsoft, as it does inside WSL | `wsl: true`, left out anywhere else |
| 工作 | claude-agg's own state files in `<home>/agg/` | `work` |

Sizes are in units of 1024 × 1024 × 1024 bytes, to two decimals.

A value that cannot be read is `null` in the report and 「?」 on the card, never
a guess. The supervisor's terminal says once which value it was and why; the
other values stay.

- **On macOS the available memory is always 「?」.** Node can only read how much
  memory nothing uses at all there, which is far less than what a new program
  could get, so the card would look full on an idle Mac. The memory in all is
  shown.
- **Inside WSL** the numbers are those of the Linux side. Windows' own memory
  is not shown, because reading it means starting a Windows program.
- `memory.linux` is the board's name for the field. A Mac's memory goes there
  too: it is the one the card shows.

Not in the report, because claude-agg does not know them: a measured CPU score
(`cpu.score`), how many threads its work may use (`usable_threads`), phones
(`phones`), Windows' memory (`memory.windows`) and any other machine.

No host name, user name or folder is in it. The names of your tasks are: they
are the task ids the board already has.

## The tasks on it

A task is listed from the moment its worker is started until it has ended and
its worktree is removed. A planned task that has not started is not listed.
The first line that fits decides:

| The task | Group on the card | `status` | `since` |
| --- | --- | --- | --- |
| has an open question you have not answered; 「也在跑」 when its worker also runs | 等你 | `needs_you` | when the question was asked |
| `working` | 在跑 | `running` | when its session started |
| `blocked` or `failed` | 卡住 | `stuck` | when it became so |
| `paused` | 等背景或外部 | `waiting` | when it became so |
| `done`, its worktree still there (its pull request waits, for example) | 做完還沒收 | `finished` | when it became so |

The times come from the task's last `task.status` line in `ledger.jsonl`, or
the question's `hold_set`. When that line tells another state, the time is left
out. A card lists the newest 128 tasks and counts them all.

## `agg/machine.json`

The supervisor writes it, whole, mode 0600, as it starts and then once a
minute. `agg-board.mjs feed` reads it and puts `machines` in the report as it
is; the board program itself reads nothing of the machine.

```json
{"v": 1, "machines": {"v": 1, "stale_after_s": 120, "generated_epoch": 1796000000, "machines": [
  {"id": "this-machine", "label": "這台電腦", "state": "ok", "measured_epoch": 1796000000, "wsl": true,
   "resources": {"load1": 1.23, "threads": 8, "memory": {"linux": {"avail_gb": 10, "total_gb": 16}},
                 "disks": [{"label": "worktree", "free_gb": 120.5, "total_gb": 500}],
                 "work": {"count": 1, "items": [
                   {"name": "billing-1", "topic": "billing", "status": "running", "since": 1795999800}]}}}]}}
```

`machines` is the block of the board's contract
([`contracts.markdown`](../../../myshape/spec/contracts.markdown), section 4.2).

- **No file** (no supervisor has run in this home since claude-agg had this):
  the report's `machines` is `null` and the tab says there is no data.
- **A file that cannot be read:** the tab says so, and the rest of the report
  comes as always. The supervisor writes a new one within a minute.
- **A reading older than 120 seconds** shows as 「問不到」 with the last numbers
  dimmed. With the page open a reading is at most about 75 seconds old: 60 to
  the next one, 10 until the board reads it, 5 until the page does. So
  「問不到」 nearly always means the supervisor does not run: look at its
  terminal and start it again.
- When claude-agg is played by hand, without the supervisor, nobody writes the
  file, so there is no card, or an old one that shows as 「問不到」.

## Giving it a CPU score

The card says 「還沒測速」 until someone fills in the CPU's published benchmark.
The steps are in the board's
[`machines.markdown`](../../../myshape/spec/machines.markdown), section
「機器的算力」, and work here unchanged. The machine's id is `this-machine`:

```sh
MYSHAPE_HOME=<home> <checkout>/bin/myshape.sh machine score this-machine - <<'JSON'
{"single": 2140, "multi": 10600, "threads": 20, "cpu": "Intel Core i7-13700H",
 "source": "https://browser.geekbench.com/processors/intel-core-i7-13700h", "date": "2026-12-16"}
JSON
```

The numbers are an example; look up your own CPU's. The id does not change when
you move the home to another computer, so fill the score in again then.
