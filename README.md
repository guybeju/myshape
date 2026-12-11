# myshape

myshape is a local web board that groups ongoing agent work into topics. It
runs as a small Node service on `127.0.0.1`, keeps its own topic data, and shows
three priority queues, per-topic updates, the agents attached to each topic
and the decisions waiting for an answer. `bin/myshape.sh` is its command; the
page in the browser talks to the same service.

The board does not know how the work is run. The tasks, updates and decisions
it shows come from an *aggregator*: the agent on the other side that reports
the work and receives the actions taken on the page.

## The aggregator contract

An aggregator connects to the board through two programs named in the home's
`config/myshape-aggregator.json`:

```json
{"v": 1, "name": "<name>", "feed": "<path>", "deliver": "<path>"}
```

- **Binding v1** (`"v": 1`): the file names the aggregator and the paths of its
  two programs, and nothing else. The board adds the words `feed` and
  `deliver` itself and never passes arguments from the file.
- **Feed, schema 1**: `<feed> feed <home> <offset> <sha> ...` prints one report
  for a home as JSON with `"schema": 1`, or exits 4 with a one-line reason
  when that home cannot report.
- **Deliver**: `<deliver> deliver` reads one action record on stdin and answers
  with one result line.

The full contract, including which programs run without a confirmation on the
page, is in [`myshape/spec/contracts.markdown`](myshape/spec/contracts.markdown)
(sections 4 and 7). `myshape/test/stub-aggregator/` is a stand-in aggregator
written only from that contract.

Aggregators without board rules of their own read
[`myshape/AGGREGATOR.md`](myshape/AGGREGATOR.md): how to behave on the board,
with the exact commands.

## Layout

| Path | What it is |
| --- | --- |
| `bin/myshape.sh`, `bin/myshape-lib.sh` | The board's command |
| `myshape/` | The service, the page, the specs (`myshape/spec/`) and the tests |
| `ci-tools/board-tests/` | The locked versions of `pnpm` and `tasks-axi` that CI installs |
| `adapters/firstmate/` | One aggregator's adapter: the Firstmate side of the board |
| `adapters/claude-agg/` | An aggregator that is not Firstmate, built from the contract only ([its README](adapters/claude-agg/README.md)) |

`adapters/firstmate/` is the adapter for [Firstmate](https://github.com/guybeju/firstmate).
Its files keep their paths relative to a Firstmate checkout's root
(`adapters/firstmate/bin/fm-board.sh` is `bin/fm-board.sh` there), and its
specs are in `adapters/firstmate/fm-board/spec/` and
`adapters/firstmate/dispatch-plan/spec/`. It is not part of the board: the
board runs and is tested without it.

## Where to run the board

Run the board only on a machine where nobody else has an account. While the
board is stopped, a page left open sends its token to whatever listens on the
board's port. If the board reports that another program holds its port and you
do not recognise that program, close the board's pages, stop that program,
start the board and run `bin/myshape.sh reset-token`.

## Running the board on Windows

The board runs on Windows too, from Git Bash (which brings `bash`, `git` and
`curl`; add Node 22 or later and `jq`).

Keep the checkout, the home and every program the binding names under your
own user folder, `C:\Users\<you>\`. Do not put them in a folder made directly
under `C:\`: its default ACL lets every signed-in account (Authenticated
Users) modify what is in it, and on Windows the board relies on the folders'
ACLs where Linux and macOS rely on owners and permission bits.

These things differ there:

- `bin/myshape.sh` talks to the service over a named pipe, not a Unix socket.
  Its name comes from `state/myshape/pipe-key`, a secret the board makes anew
  each time it starts. Every `health` request carries a fresh random nonce and
  the board must answer with the HMAC-SHA256 of it under that key, so
  `bin/myshape.sh` talks only to the board that holds the key, and keeps the
  key unreadable to other accounts by keeping the home under your user folder.
- The owner and permission checks on the binding file and the aggregator's
  programs do not run (NTFS keeps access in ACLs). In their place every
  program needs the page's confirmation, even one under `bin/`, and a program
  must be an `.exe`, or a `.js`, `.mjs` or `.cjs` file that the board runs
  with its own node (`node <program> <arguments...>`; Windows ignores the
  `#!` line).
- A program's path is either relative to the checkout or starts with a drive
  letter, a colon and a slash (`C:/agg/feed.mjs` or `C:\agg\feed.mjs`). A UNC
  path (`\\host\share\...`), one rooted on the current drive (`\agg\...`,
  `/opt/...`) and one with another `:` after the drive letter (an NTFS
  alternate data stream, which Explorer does not show) are refused, and the
  page confirms only drive-letter paths. A relative path must also come out
  as a drive-letter path, so the checkout cannot be opened from a
  `\\host\share` path. `PATH` entries for the programs follow the same rule.
- Write the programs' paths without spaces. The board refuses a path with
  whitespace on every platform, which on Windows rules out an absolute path
  under `C:/Program Files` or under a user folder whose name has a space; use
  a path relative to the checkout, or an absolute one without spaces.
- A program gets the board's fixed environment plus the variables Node adds
  for every Windows process (`SYSTEMROOT`, `WINDIR`, `TEMP`, `USERPROFILE`
  and the like), taken from the board's own environment.
- `.gitattributes` checks every file out with LF line endings, so a Windows
  clone keeps the bytes the page's SHA-256 confirmation and `check-dist.sh`
  compare. A clone made before `.gitattributes` came in keeps its CRLF files
  after a pull; commit or stash your changes, then run
  `git rm --cached -r . && git reset --hard` (or clone again).

Known limits on Windows:

- A board that ends without its `stop` (logoff, reboot, Task Manager) leaves
  its last `pipe-key` behind. Node cannot set the pipe's ACL, so another
  account that saw the pipe's name while the board ran can create that pipe
  afterwards. It cannot answer `health` with the key's HMAC (whatever else
  its answer says: `ok:false`, a line that is not JSON or any other bytes), so
  `bin/myshape.sh` sends it nothing but `health` and prints no token or
  answer of its; a pipe that takes the connection and sends nothing back is
  treated the same way. It cannot keep the board from starting either: a
  command that needs the board (`open`, `restart` and every command that
  starts it) starts a fresh one, whose new `pipe-key` names a new pipe, and
  leaves the other pipe behind. `status` reports that what answers is not
  this home's board, and `stop` sends nothing and says so (exit 0 when the
  pipe cannot prove the key, 1 when it sends nothing back). If the port is
  taken as well, most likely by this home's hung board, the command exits
  69: end the `node` process whose pid is in `state/myshape/pid` (Task
  Manager) and run the command again. It also exits 69, and starts nothing,
  while that process is alive and still holds the port it recorded at its
  start (`state/myshape/port`), even after `config/myshape-port` names
  another: two boards of one home would write the same data. If that pid is
  not a `node` process running `board-server.js` (Windows reused it after the
  board ended without its `stop`), delete `state/myshape/pid` and run the
  command again.
- Only `health` is proven. A request sent right after a proven `health`
  goes to the pipe's name again; if the board ended in that moment and another
  account created the pipe in between, that one request (topic text included)
  reaches it and its reply is printed. `stop` is the exception: on Windows
  its reply is never printed, and it reports success only when `health`
  then finds nothing on the pipe (the board stopped) or something that
  cannot prove the key (the board no longer answers; it says so).
- Connecting to another account's pipe may let a service account that holds
  `SeImpersonatePrivilege` act as you, because Node has no setting that limits
  it; ordinary accounts do not hold that privilege.
- A pipe's default ACL gives every account read access (Microsoft's "Named
  Pipe Security and Access Rights"), so other accounts can open connections
  to the running board; the board closes any connection that sends no whole
  request line within 12 seconds, but does not limit how many are opened.
- The page's confirmation hashes the program file only. The DLLs an `.exe`
  loads from its own folder and the modules a `.js` file imports are guarded
  only by that folder's NTFS ACL, and so is the time between hashing a
  program and starting it.
- A hung board is not killed automatically: telling whether the pid is this
  home's board needs its command line, and on Windows `bin/myshape.sh` does
  not run `ps` for it. A command that needs the board then finds the port
  taken and asks you to end the `node` process whose pid is in
  `state/myshape/pid` (Task Manager) and run the command again. A normal
  `stop` or `restart` works.
- The `claude-agg` supervisor's worker sandbox needs Linux or macOS; run it in
  WSL if you need it on a Windows machine.

## Running the board's checks

The tools are Node 22 or later, `bash`, `git`, `jq` and `curl`; the page test
also needs `firefox` on `PATH`. From the repository root:

```sh
npm ci --ignore-scripts --prefix ci-tools/board-tests
export PATH="$PWD/ci-tools/board-tests/node_modules/.bin:$PATH"
(cd myshape && pnpm install --frozen-lockfile)

bash myshape/test/check-dist.sh    # dist/ is what src/ compiles to
pnpm --dir myshape test            # unit tests
pnpm --dir myshape run typecheck
pnpm --dir myshape run lint
pnpm --dir myshape run format:check
myshape/test/run.sh                # the board's suites
```

A suite prints `skip:` and exits 0 when a tool it needs is missing; CI treats
any `skip:` line as a failure. The adapter's suites
(`fm-board/test/run.sh`, `dispatch-plan/test/run.sh`) run inside a Firstmate
checkout with this repository's files laid over its root; the workflow in
`.github/workflows/tests.yml` shows how.

## Provenance

This repository starts from
[guybeju/firstmate@763b758b](https://github.com/guybeju/firstmate/tree/763b758ba65ccf0d5d766690c7195c8b39602a29):
the import commit takes the board and its adapter from that commit without
changing a byte. Their history before the import is in the fork's
[commit history](https://github.com/guybeju/firstmate/commits/763b758ba65ccf0d5d766690c7195c8b39602a29).
References such as `guybeju/firstmate#29` in the specs point at that
repository's issues and pull requests.

## Licence

MIT; see [`LICENSE`](LICENSE).
