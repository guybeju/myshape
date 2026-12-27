# first mate 這一側：看板的轉接指令

看板（`myshape/` 與 `bin/myshape*.sh`）是使用者派工的方式和 agent 之間的轉接層，不綁 first mate。
凡是讀寫 first mate 自己的檔、用 first mate 函式庫的事，都放在這一側；看板的程式不 source 這一側的任何檔。
依賴只有一個方向：這一側可以讀看板的檔、跑看板的指令，看板不讀這一側。

看板的契約在 [contracts](../../myshape/spec/contracts.markdown)；這一頁只寫 first mate 這一側。

## 1. 檔案

| 路徑 | 內容 |
| --- | --- |
| `bin/fm-board.sh` | 轉接指令：看板執行的 `feed` 與 `deliver`（第 3 節），寫看板設定檔的 `bind`（第 3 節），`tag`、`setup`、帶 task 的 `split`、`--in-home`、`install-rules`、`rules` |
| `bin/fm-board-io-lib.sh` | `feed` 與 `deliver` 的程式；只有 `fm-board.sh` source 它 |
| `bin/fm-board-lib.sh` | 找同機 secondmate 的 home、在那個 home 執行指令，彙整腳本讀之前的能力檢查 `tb_capability_gap`，封存檔讀不到時怎麼讀 backlog（`tb_unreadable_archive`、`tb_backlog_without_archive`）（第 3.1 節）；`fm-board.sh`、`fm-topic-board-read.sh` 與 `fm-dispatch-plan.sh` source 它 |
| `bin/fm-board-vendor.sh` | 把看板與這一側從 guybeju/myshape 的一個 commit 複製進 fork（`vendor <commit>`），或檢查 fork 裡的副本與 `myshape.lock` 記的 commit 相同（`--check`）；不 source 任何檔，用法寫在檔頭 |
| `bin/fm-queue-source-lib.sh` | second mate 的 home 去哪裡讀主 home 的議題清單、副本能不能用；`fm-dispatch-plan.sh` 與 `fm-board.sh tag`（只在 subshell 裡）source 它 |
| `bin/fm-dispatch-plan.sh` | `order`：照看板的佇列排出該派、該 hold、該解除的 backlog 項目，其餘的列在「先不派」並附原因，在每個 home；`order --hashtag <名稱>` 只列議題貼著那個 hashtag 的行，只在主 home；`queues-in`、`queues-push`：把佇列副本送到遠端的 second mate（[dispatch-plan](../../dispatch-plan/spec/dispatch-plan.markdown)） |
| `bin/fm-fleet-capacity.sh` | 這個 home 與每台機器的容量讀數（`--json` 是 `fm-fleet-capacity.v1`）；`fm-board.sh machines-refresh` 用 `--json --timeout 20` 讀它，做主 home 回報裡的 `machines` 區塊（第 3.1 節）。它經 `fm-on.sh` 讀遠端的 secondmate，經 `ssh -o BatchMode=yes` 讀選用、不進 git 的 `config/fleet-capacity-routes` 列的機器，並讀每台自己的 `~/.local/state/fm-host-facts/host-facts.json`（手機清單）；只寫自己的暫存目錄。它讀的 `fm-capacity.sh`、`fm-on.sh`、`fm-tasks-axi.sh`、`fm-timeout-lib.sh`、`fm-secondmate-registry-lib.sh` 是 fork 自己的檔，vendor 不會帶來 |
| `bin/fm-backlog-archive-lib.sh` | tasks-axi 的 Done 保留把完成的項目搬去的封存檔在哪裡、裡面有哪些完成的 id；上游的 `fm-fleet-snapshot.sh` source 它（見下面），`fm-board-lib.sh` 的 `tb_unreadable_archive` 也用它找封存檔。它是 fork 自己的檔，不在這個 repo、不在 `fm-board/vendor-files`，vendor 不會帶來 |
| `fm-board/rules/` | 三個規則範本，副檔名 `.md.tmpl`（fork 不能新增追蹤的 `.md`） |
| `fm-board/vendor-files` | fork 要 vendor 的這一側的檔，一行一個 fork 裡的路徑，來源是 myshape 的 `adapters/firstmate/<那一行>`；看板的檔列在 `myshape/vendor-files` |
| `fm-board/test/` | `run.sh` 與這一側的測試：`feed`（`stage-1-feed.sh`），「機器」分頁上工作的狀態（`stage-1-agents.sh`），沒有 `state/` 的 home 的容量讀數（`stage-1-capacity.sh`），`deliver`（`stage-2-deliver.sh`），`tag`、`setup`、`bind`、`--in-home`（`stage-1-tag.sh`），帶 task 的 `split`（`stage-3-split.sh`），看板存項目之前的要你動手，與舊版搬上來的項目換到新程式之後（`stage-3-handson-holds.sh`，第 3.3 節），設定檔、session start 與群組能寫的 checkout（`stage-4-binding.sh`），規則（`stage-6-rules.sh`），vendor 腳本（`stage-8-vendor.sh`）；彙整腳本（`stage-1-read.sh`），session start 的檢查（`stage-2-startup.sh`），看板改過的議題接上 `tag`（`stage-2-topics-tag.sh`），看板接上真的 `fm-board.sh` 的第三到五段（`stage-3-data.sh`、`stage-4-writes.sh`、`stage-5-http.sh`、`stage-5-page.sh`），跨 fork 歷史的升級（`stage-7-upgrade.sh`）；建 first mate 的 home 與替身的 `helpers.sh`，它先載入看板的測試套件 `myshape/test/kit/helpers.sh` |
| `dispatch-plan/test/` | `run.sh` 與 `fm-dispatch-plan.sh` 的測試（`stage-1` 到 `stage-4`） |
| `dispatch-plan/spec/` | `fm-dispatch-plan.sh` 的說明 |
| `fm-board/spec/` | 這一頁、[rollout](rollout.markdown)（上線）、[handover](handover.markdown)（這一側的測試與交接之後的分工） |

`bin/` 底下的七支和看板的指令一樣，要通過 `bin/fm-lint.sh <檔>` 與 bash 3.2 的語法檢查。
`fm-board.sh` 與 `fm-dispatch-plan.sh` 要在 git 裡是可執行的：遠端 home 的 `tag`、`setup`、`order` 與 `queues-in` 經 `fm-on.sh` 跑，它只執行追蹤、可執行的 `bin/fm-*.sh`。
上游的 `bin/fm-backlog-handoff.sh` 在 fork 上多一行：把 backlog 項目交給遠端 second mate 之前跑 `fm-dispatch-plan.sh queues-push --to <id>`（[dispatch-plan](../../dispatch-plan/spec/dispatch-plan.markdown) 第 5 節）。
上游的 `bin/fm-fleet-snapshot.sh` 在 fork 上多讀封存檔：source `bin/fm-backlog-archive-lib.sh`，`unresolved_blocker_ids` 把 backlog 裡沒有、但在封存檔裡是完成的 id 算成已解決（dispatch-plan 第 2 節），檔頭說明那一句跟著改；它的測試是上游既有的 `tests/fm-fleet-snapshot-view.test.sh` 多的 `test_archived_done_blockers_resolve`。
彙整腳本讀之前檢查這個修正在不在（第 3.1 節「能力檢查」），不在就不回報。
合併上游時保留這兩處；衝突時先保留上游的改動，再把這幾行加回去。

## 2. 舊的寫法

這些子命令在改名（[open-issues](../../myshape/spec/open-issues.markdown) C57）之前的看板指令 `fm-topic.sh` 裡，下表是它們現在在哪裡。
那個名字留下的提示 `bin/fm-topic.sh` 在每個 home 都搬完之後拿掉了；看板的 `myshape.sh` 也不再替帶 task 的 `split` 指路，它照一般的用法錯回 2，其餘六種在那裡是不認得的子命令。

| 舊的 | 新的 |
| --- | --- |
| `fm-topic.sh tag …` | `fm-board.sh tag <task-id> <議題 id>`、`tag <新 id> --from <舊 id>` |
| `fm-topic.sh --in-home <id> …` | `fm-board.sh --in-home <id> tag\|answers\|setup` |
| `fm-topic.sh setup` | `fm-board.sh setup` |
| `fm-topic.sh split … <task>…` | `fm-board.sh split <議題 id> <新名稱> --goal <一行> <task>…`；不帶 task 的 `split` 還是看板的 |
| `fm-topic.sh install-rules` | `fm-board.sh install-rules` |
| `fm-topic.sh status` 的「規則：」那一行 | `fm-board.sh rules` |
| `fm-topic.sh order` | `fm-dispatch-plan.sh order` |
| 其他的 `fm-topic.sh …` | `myshape.sh`，參數相同 |

## 3. 看板怎麼用到這一側

看板服務執行 home 的 `config/myshape-aggregator.json` 寫的兩支程式（contracts 第 7 節）。
first mate 的設定檔是 `{"v":1,"name":"firstmate","feed":"bin/fm-board.sh","deliver":"bin/fm-board.sh"}`：兩支都是 `bin/fm-board.sh`，看板加上 `feed`、`topics` 或 `deliver`；`topics` 讀主 home 或同機 secondmate 的 `data/<task>/topic`，遠端的 secondmate 回 exit 2，看板改讀整個 home；它們的程式在 `bin/fm-board-io-lib.sh`，檔頭寫明每一種跑什麼。
寫這個設定檔的只有 `fm-board.sh` 裡一個函式：`setup` 與 `bind` 用它；session start（`bin/fm-topic-session-start.sh`）在用看板的主 home 少了它時經 `bind` 寫，然後跑 `myshape.sh open`，把沒有設定檔就啟動的看板換掉；`tag`、`split` 在用看板的 home（不是 secondmate 的 home，而且有 `state/myshape/token`）少了它時先寫好，在 stderr 印一行「看板的 aggregator 設定原本不在，已寫好：firstmate（config/myshape-aggregator.json）」。
session start 只要 `bind` 寫了設定檔，就印一次 `看板服務：已接上 firstmate，換上新的看板`：看板原本在跑時只印這一行，原本沒在跑或沒有回應時接在啟動的那一行後面，啟動失敗時排在 `看板服務：無法啟動：<原因>` 前面。
看板自己跑的 `feed` 與 `deliver`（包括 `deliver` 為歸併跑的 `tag`，看板給它們 `MYSHAPE_HOME`）、`bin/myshape.sh` 與看板服務都不寫。
它只寫上面那一行內容、不收參數，路徑上已經有的檔或連結不管寫什麼都不換掉；secondmate 的 home 不跑看板，不寫。
所以只刪掉設定檔不會讓看板一直不接：下一次 session start 或下一個這些指令會寫回來；要一直不接，在那個路徑放一個別的內容的檔（例如空檔），看板把它當成沒有程式。
`bin/fm-board.sh` 是 git 追蹤、和 HEAD 相同的 `bin/` 底下的檔，所以看板不用在頁面上確認就執行它，群組能寫也一樣；在 checkout 裡改了它、還沒提交，下一次看板啟動時就要確認，而在群組能寫的 checkout 上（例如這台 PC）要確認的程式會被拒絕，看板就接不上，直到改動提交或還原。
看板只給程式五個環境變數：`MYSHAPE_HOME`（它的 home）、`PATH`、`HOME`、`LANG`、`TMPDIR`。
這三個子命令把 `MYSHAPE_HOME` 當成 `FM_HOME`；它們跑的框架指令要的其他設定都從 `HOME` 底下的檔或預設值來：遠端 home 經 `fm-on.sh` 用 `~/.ssh` 的設定與金鑰檔連，不經 `SSH_AUTH_SOCK`，終端機 backend 用預設的 socket。

### 3.1 `feed <home> <offset> <sha> [<closed-offset> <closed-sha>]`

| `<home>` | 跑 |
| --- | --- |
| `main` | `fm-topic-board-read.sh <offset> <sha>` |
| 登記的同機 secondmate | `fm-topic-board-read.sh --in-home <id> <offset> <sha>` |
| 登記的遠端 secondmate | `fm-on.sh <id> fm-topic-board-read.sh <offset> <sha>`；`fm-on.sh` 說那邊沒有這支追蹤的程式時，exit 4，stderr 一行「還沒換到 fork：…再回主 home 跑 /updatefirstmate。它的 agent 不會顯示。」 |
| 其他 | exit 2，什麼都不跑 |

看板給了已關的待決事項的游標（contracts 第 4 節）時，三種都在 `<offset>` 前面加 `--closed-since <closed-offset> <closed-sha>`；沒給時參數和以前一樣，所以舊版的遠端照樣讀得到。
彙整腳本自己的 exit code 原樣交回：0 是回報，4 是下面的能力檢查，其他是讀取失敗。主 home 與同機的 secondmate 連 stderr 也原樣交回。
遠端的 stderr 可能有 ssh 或那邊的 login shell 印的字，裡面會有登入名稱與主機名稱，而看板把它顯示在頁面上，所以只交回一行：

- exit 4：最後一個不是空白的行，就是那邊的彙整腳本說缺什麼的那一行；一行都沒有時是下面那個固定的句子。
- 其他非 0 的 exit code（上表的「還沒換到 fork」除外）：「讀取這個遠端的 home 失敗（exit <code>）；通常下一次會恢復，一直這樣請告訴 firstmate。」

要看原來的錯誤，在主 home 的終端機手動再讀一次：`bin/fm-on.sh <id> fm-topic-board-read.sh 0 -`，它直接印在終端機。`feed` 只在讀取時用一個暫存檔放它，結束前刪掉，也不寫 log。

**能力檢查。** 彙整腳本檢查完參數、讀任何東西之前，先看它要跑的框架指令有沒有這一側要的、上游 `main` 沒有的能力（`bin/fm-board-lib.sh` 的 `tb_capability_gap`）。
它只讀那些腳本的文字，不執行任何框架指令、不寫任何檔，也不讀事件紀錄的內容，所以看板每次讀都可以跑。
看的是彙整腳本自己旁邊的 `bin/`：主 home 與同機的 secondmate 是主 home 的 code root（同機的 secondmate 用主 home 的彙整腳本與 snapshot 讀），遠端的 secondmate 是那台自己的 code root。
缺了一項就不讀，stderr 一行說缺什麼、exit 4；看板把那個 home 標成 `無法回報`，那一行當成它的橫幅（contracts C11，頁面上是 `home <id>：<那一行>`），不採用它的資料。
參數錯照舊是 exit 2，所以看板照舊在那時忘掉已關的待決事項的游標。

| 上游 `main` 沒有的能力 | 檢查 | 缺了時 |
| --- | --- | --- |
| `bin/fm-fleet-snapshot.sh` 的封存 blocker 修正（第 1 節） | 有：它的文字裡有 `fm_backlog_archived_done_ids`（那個修正呼叫 `bin/fm-backlog-archive-lib.sh` 的這個函式）；檔案不在或讀不了不算缺，讀取照舊失敗 | exit 4。Done 的保留搬進封存檔的 blocker 被當成沒完成：`holds[].unresolved_blocker_ids`、`hold_bucket` 的 `blocked`、`queued[].blockers` 會說項目在等已經做完的事，這是錯的資料 |
| `fm-captain-hold.sh hold --on-answer` 寫的 `Captain hold on answer:` 那一行 | 不檢查 | 照常回報：`holds[].on_answer` 是 `null`，contracts 第 4 節允許的值，完整的 fork 上沒帶這個旗標開的 hold 也是 `null`；頁面當成沒有記下，照預設處理 |
| `fm-captain-hold.sh hold --option` 寫的 `Captain hold option results:` 那一行，與 `answers` 的 `defer` 加日期與看板的寫入 id（第五、六欄） | 不檢查 | 照常回報：`holds[].option_results` 是 `null`，每個選項照 `on_answer` 處理，看板不會送 `defer`。只有前一半、`answers` 不認得第六欄的 fork：每一次「延後」都被拒絕，作答記成失敗、頁面寫出原因，不會自己重試 |
| `answers` 的第七欄，使用者看到的問題的 SHA-256（guybeju/firstmate#141） | 不檢查 | 和讀取無關。不認得第七欄的 `answers` 拒絕看板送去的**每一個**作答，`done`、`release` 也是：什麼都沒寫入，作答記成失敗、頁面寫出原因（[port-to-a-fork](port-to-a-fork.markdown) 第 2.6 節） |
| `fm-captain-hold.sh` 寫的 `state/captain-hold-events.jsonl` | 不檢查 | 照常回報：`closed_holds[]` 照樣取自 backlog 與封存檔的 Resolution 紀錄，只有 `opened_at`、`closed_at` 是 `null`（C13 的「不知道」）；看板用讀到的時間，兩次讀取之間開了又關的待決事項不補記開啟 |
| `bin/fm-session-start.sh` 裡的呼叫點（第 9 節） | 不檢查 | 和讀取無關：開 session 時不啟動看板；看板在跑、在讀時，回報不受影響 |

缺封存 blocker 修正時的那一行（`<path>` 是那個 code root 的 `bin/fm-fleet-snapshot.sh` 的絕對路徑）：

```
這個 home 的 first mate 缺少封存 blocker 的修正：<path> 會把已搬進 Done 封存的 blocker 當成沒完成，項目會看起來卡住，所以先不回報。把 fork 的這個修正（bin/fm-fleet-snapshot.sh 呼叫 bin/fm-backlog-archive-lib.sh 的 fm_backlog_archived_done_ids）移植到那個 code root，再更新。
```

fork 補上的方法：把 `carry` 的這個修正移植過去，也就是 `bin/fm-backlog-archive-lib.sh` 整支（fork 自己的檔，不在 `fm-board/vendor-files`，vendor 不會帶來）與 `bin/fm-fleet-snapshot.sh` 裡 source 它、呼叫 `fm_backlog_archived_done_ids` 的那幾行（第 1 節），提交後更新那個 home；下一次讀取就照常回報。
不跟 `carry` 的 fork 照 [port kit](port-to-a-fork.markdown) 第 2.2 節移植這個修正與其他 hook 點。
這個修正以別的寫法進到上游或 fork 時（例如函式改名），檢查找的字要在 guybeju/myshape 的 `tb_capability_gap` 跟著改，否則有修正的 home 也會顯示缺少。

讀到的回報原樣交給看板，另外加上：

- 主 home 的回報加 `aggregator`：`{"name":"firstmate","label":"first mate","update_hint":"請在主 home 跑 /updatefirstmate。"}`。
  看板把每一個要使用者回答的決定都同時顯示（contracts C10）；只有 captain hold（`holds[]`）是決定，等別人的 hold（`parked`、`external` 等）不是，不進 `holds[]`。要等另一個先答的決定什麼時候開成 captain hold，是 first mate 的事；看板沒有先後。
- `ledger_enabled` 是 `false` 的 home 加 `ledger_hint`，一行「home <id> 的帳本未開，它的 task 不會有更新。在主 home 的終端機跑 <指令>」；指令是 `bin/fm-board.sh setup`（主 home）、`bin/fm-board.sh --in-home <id> setup`（同機）或 `bin/fm-on.sh <id> fm-board.sh setup`（遠端）。
- `secondmates[]` 裡遠端的 secondmate 加 `read_every_s: 60`、`read_timeout_s: 400`，所以遠端的 home 讀得和以前一樣慢；`remote` 與 `home` 兩個欄位照舊留著，給還在直接讀彙整腳本的舊版看板。
- 主 home 的回報加 `metrics`（[contracts](../../myshape/spec/contracts.markdown) 第 4.1 節）：這台機器的 Claude 用量，彙整腳本成功之後才讀，`bin/fm-board-io-lib.sh` 的 `fmb_usage_metrics`。
  quota-axi 是唯一的來源，跑一次 `quota-axi --provider claude --json --no-credential-refresh --max-age 300`，stdin 是 `/dev/null`，最多 10 秒（`fm_run_timed`）；從不加 `--allow-keychain-prompt`、`--allow-claude-inference` 或 `--full`，這一側也不讀任何憑證或 token。
  quota-axi 回報的每個 Claude lane 一組：`id` 是 `claude:<accountKey>`，名稱是「Claude」（`default`）或「Claude · <accountKey>」，只有新鮮的讀數是 `ok`，quota-axi 說 `stale` 的是 `stale`，其他是 `unavailable`，說明是「quota-axi：<status>（<error>）」。
  `ok` 的組裡每個有 `percentRemaining` 的時段一筆：`id` 是 `<組的 id>.<時段 id>`，名稱是「5 小時」「7 天」或 quota-axi 的名稱，值是用了的百分比（100 減 `percentRemaining`，到小數一位），`resets_at` 是它的 `resetsAt`，`measured_at` 是 lane 的 `state.refreshedAt`（沒有時是報告的 `generatedAt`），用了 80% 起是 `warn`、95% 起是 `critical`；`stale_after_s` 是 600。
  quota-axi 的其他輸出（例如 `remedyCommand`，裡面有路徑）不交出去。
  沒有 quota-axi、10 秒內沒回答、exit 不是 0 或 1（1 是每個 provider 都讀不到，報告照印）、輸出讀不懂時，`metrics` 只有一個 `unavailable` 的組 `claude`，說明寫原因；回報的其他部分照樣交出，exit code 不變。
  secondmate 的 home 不帶，也不跑 quota-axi：同機的和主 home 是同一組帳號，遠端的這一版不推。看板只給程式五個環境變數，所以 `QUOTA_AXI_CLAUDE_PROFILES` 到不了 quota-axi，看板上只有這台機器預設的那一個 Claude 帳號（[狀態數字](../../myshape/spec/status-metrics.markdown)「已知的限制」）。
- 主 home 的回報加 `machines`（[contracts](../../myshape/spec/contracts.markdown) 第 4.2 節）：每台機器的資源與這一側放在那台上的工作，`bin/fm-board-io-lib.sh` 的 `fmb_machines_block`；做法、時間與限制在該檔 `FMB_MACHINES_*` 那一段的註解。
  來源是存在主 home `state/fm-board/machines.json`（這一側自己的目錄，`0700`；檔案 `0600`）的上一次讀數；feed 從不等它，看板自己的 `state/myshape/` 不碰。
  讀數超過 60 秒、又沒有正在跑的一次時，feed 用 `nice -n 19 fm-board.sh machines-refresh` 在背景讀一次 `fm-fleet-capacity.sh --json --timeout 20`（輸出接 `/dev/null`，整次最多 120 秒）。一次只跑一個：鎖是用 `mkdir` 建的目錄 `state/fm-board/machines.lock`，所以不需要 `setsid` 或 `flock`；超過 150 秒的鎖是死掉的那一次留下的，下一次接手。每一次都寫一份讀數，讀取或合併失敗也寫，所以失敗不會讓每次 feed 都再起一個。`stale_after_s` 是 240：讀數最舊是 60 + 10 + 120 秒時下一份存好，頁面再晚 10 + 5 秒看到，205 秒還不到 240。這是有頁面開著時；沒有人看時看板每 900 秒才讀一次主 home，所以頁面剛打開時交出的讀數可能比 240 秒舊，卡片顯示不是最新，等這次 feed 起的那一次讀完（路線都通時幾秒，最多 120 秒）。
  `bin/myshape.sh stop` 不會結束正在跑的這一次：它自己讀完、存好讀數並放掉鎖，整次讀取最多 120 秒（那時還在等的一個呼叫最多再 20 秒）；看板停了之後不會再起下一次。
  每台機器一筆，不帶 home：`id` 是容量文件的 `machine`（換成 id 的字元、最長 128），名稱是「本 PC」（本機路線）、`config/fleet-capacity-routes` 的路線名稱，或 `machine`。
  卡上的工作（`work.items`）是 task id：這台機器上每個本機 home（主 home 與每個同機的 secondmate，照 `fm-capacity.sh` 的算法數 `state/*.meta`）的 lane，帶它的議題標記最後一行的議題 id；其他機器是那條路線的容量文件的 `lanes.ids`，沒有議題。每一件的狀態見下面「工作的狀態」。`work.count` 是列的件數，容量文件有 `lanes.machine`（或 auto 模式的 `budget.machine_lanes`）而且比較大時用它。手機的 `used_by` 是 In flight 備註寫著那支手機的 task id。
  `wsl` 取容量文件的 `wsl`，沒有時取 auto 模式的 `vitals.wsl`；`memory.windows` 取 auto 模式的 `vitals.host`；`threads` 與 `usable_threads` 都是容量文件的 `threads`。容量文件沒有的欄位是 `null` 或不帶。
  一條路線讀不到時，那台機器留著上一次的數字，`state` 是 `unreachable`，`note` 寫白話的原因與要怎麼辦（逾時、ssh 連線失敗，或只寫 exit code；路線自己的錯誤文字不交出去）；從沒讀到的遠端 secondmate 用登記檔的 ssh host 當名稱，去掉 `user@`（最後一個 `@` 以前的部分）；`id` 與 `note` 也用這個名稱，所以同一個 host 的兩個登入名是同一台、一張卡，有讀數的那一張優先。整次失敗（沒有 `fm-fleet-capacity.sh`、120 秒內沒讀完、exit 大於 1、讀不懂）時每台都是 `unreachable`，區塊的 `note` 寫原因；沒有讀數時區塊沒有機器、`note` 說明第一次讀取已經開始。
  每個欄位照第 10 節的上限截斷（16 台、16 個磁碟、128 筆工作、32 支手機、每支 8 件占用、名稱 80 或 128 碼位、說明 300 碼位），字串去掉控制字元與改變方向的字元，數字超出 0 到 10<sup>9</sup> 的不帶，所以看板不會因為一個欄位丟掉整台。
  手機：那台沒有手機清單檔就沒有 `phones`；清單過舊或讀不到是 `fault`，留著上一次的清單。
  另一場的全隊回報（`fm-host-fleet.sh`）做好之後，來源換成它；區塊的形狀不變。
- **工作的狀態**（`work.items` 的 `status`、`since`、`also_running`；`bin/fm-board-io-lib.sh` 的 `FMB_AGENTS_*`）：每個 home 的回報都經過主 home 的 `feed`，所以狀態在這裡對上工作，不另外跑 `fm-crew-state.sh` 或 `fm-fleet-snapshot.sh`。
  彙整腳本在每個 home（遠端也是）給 `tasks[]` 加 `agent`：`exists`（snapshot 的 `endpoint.exists`）、`turn` 與 `turn_epoch`（在不在一輪裡、從什麼時候）、`declared` 與 `declared_epoch`（狀態檔最後一行的字與時間）。`feed` 用完就拿掉，不交給看板；舊版的 home 沒有它。
  每次 `feed` 把那個 home 每個 task 的狀態存成主 home 的 `state/fm-board/agents/<home>.json`（目錄 `0700`、檔案 `0600`、暫存檔加 rename）：`{schema, home, report_epoch, tasks: {<task id>: {status, since, also_running}}}`，沒有標題、說明文字或路徑。一個 home 一個檔，所以兩個同時跑的 `feed` 不會寫同一個。存不了時 stderr 一行，回報照樣交出。已經不在登記檔的 home 留下的檔沒有人讀，可以刪。
  做區塊時用（home、task id）對：存著的 `machines.json` 每件工作記著它的 home（本機的 lane 是它自己的 home，從這裡登記的遠端 secondmate 是它的 id），放進區塊之前拿掉，換成狀態。`config/fleet-capacity-routes` 的路線與經另一台機器轉讀的路線不記 home，不管容量文件自己寫哪個 home，所以是 `unknown`。同一個 home 兩種路線都有時，`fm-fleet-capacity.sh` 留下直接讀的那一筆，它的工作也是 `unknown`。
  `report_epoch` 是主 home 讀完那份回報的時間；超過 180 秒的回報不算，工作是 `unknown`。這和看板判斷一個 home 過時的算法相同（contracts 第 5 節）。遠端的 home 讀完 60 秒後再讀，所以一次讀取要超過 120 秒才會掉成 `unknown`，那時看板也把那個 home 當成過時。

  由上往下，第一條符合的算：

  | # | 條件 | `status` | `since` |
  | --- | --- | --- | --- |
  | 1 | 有 `hold_bucket` 是 `live` 的 captain hold；同時符合第 2 條的加 `also_running` | `needs_you` | `hold_set`；只寫日期的沒有 |
  | 2 | 現在的狀態是 `working`、來源是 `pane`；或 busy 紀錄可信而且是 `busy`，現在的狀態又沒有說 agent 不在 | `running` | 那一輪開始 |
  | 3 | `blocked`、`failed` | `stuck` | 那一次宣告 |
  | 4 | `parked`、`paused`；或 `working` 來自驗證（`run-step`）而 agent 自己停著 | `waiting` | 那一次宣告，沒有時是上一輪結束 |
  | 5 | `done` | `finished` | 那一次宣告 |
  | 6 | busy 紀錄可信而且是 `idle`、endpoint 在，也沒有上面的宣告（最後一行只是 `working` 或 `resolved` 的、驗證被取消的，都不算在等） | `idle` | 上一輪結束 |
  | 7 | 其他：沒有可信的紀錄、agent 或 endpoint 不在或不回答、狀態讀到一半逾時、驗證的狀態核對不了、回報太舊、沒有這些欄位的 home | `unknown` | 沒有 |

  「那一次宣告」只在狀態檔最後一行就是現在狀態的那個宣告時才有（`blocked` 也收 `done`：`fm-crew-state.sh` 會把還沒推上去的 `done` 讀成 `blocked`）；後面又寫了別的，就沒有時間。
  「說 agent 不在」是 `fm-crew-state.sh` 印的這些字：`backend target gone`、`backend unreachable`、`worktree gone`、`no backend target`、`worker endpoint … closed` 或 `not answering`、`parked on review`；它說 `harness state unavailable`（例如還停在啟動提示）時，紀錄也不算。
  busy 紀錄只經 `bin/fm-busy-lib.sh` 的 `fm_busy_record_read` 讀、用它的 `fm_busy_source_trusted` 判斷可不可信；t3code 的 task 由它的伺服器回答，紀錄不算，和那個 lib 一樣：在一輪裡的是 `running`、沒有時間，停著又沒有宣告的是 `unknown`。
  剛派出、還沒開始第一輪的 task（`harness busy (fm-spawn)`）也是 `running`，從派出的時間算；它一直沒開始時，議題頁上「還沒開始第一輪」的提醒照舊。
  **那一輪的時間是這一側自己的規則，不是那個 lib 的承諾**：lib 檢查紀錄裡的 `ts`，但沒有函式把它交出來，所以用 `fm_busy_record_path` 指的那個檔的修改時間。成立的理由是紀錄只有一個寫的人（`fm-busy-event.sh`），每一個事件都用暫存檔加 rename 換掉整個檔，所以檔案改變的時間就是那個事件的時間；同一輪裡又收到指示也會換一次，所以 `running` 從最近一次指示算。
  時間在兩次讀取之間拿；兩次讀到的不一樣、或時間在未來，就只有狀態、沒有時間。整個 home 的紀錄只跑一次 `stat`。遠端的 home 的時間是它自己的時鐘，和這一台差多少，頁面上就差多少。框架改成就地改寫這個檔、或另外有人碰它，這個時間就不對，狀態還是對的。

彙整腳本 `fm-topic-board-read.sh` 的輸出（contracts 第 4 節的形狀）：

- `tasks[]`、`holds[]` 取自 `fm-fleet-snapshot.sh`：它的參數解析有 `--board-input` 這個 case 標籤時（某一行以 `--board-input)` 或 `--json|--board-input)` 這樣的標籤開頭；只出現在註解或 usage 文字裡不算）用 `--board-input`，沒有時用 `--json`（`fm-board-lib.sh` 的 `tb_snapshot_mode`）；`tasks` 與 `backlog.records[]`。`holds[]` 只收 `hold_kind` 是 captain 的紀錄，原因以 `動手：` 開頭的也收（第 3.3 節）。`origin` 從 hold 內文的 `Captain hold origin:` 那一行取出，取不到就是空字串。`on_answer` 取自 `Captain hold on answer:` 那一行（`fm-captain-hold.sh hold --on-answer` 寫的），沒有那一行或值不是 `close`、`release` 就是 `null`。`option_results` 取自 `Captain hold option results:` 那一行的 JSON 陣列（`fm-captain-hold.sh hold --option` 寫的），原樣交出，每一筆由看板檢查；沒有那一行或不是 JSON 陣列就是 `null`。
- `holds[].hold_set` 取自 snapshot 的 `hold_set`（`Captain hold set:` 那一行）。
- `queued[]` 是 snapshot 的每一筆排隊中的 backlog 項目：`hold` 是 hold 的原因原文，`captain` 是 hold kind 是不是 `captain`，`blockers` 是 `unresolved_blocker_ids`，`topic_hint` 取自內文的 `topic:` 那一行；`hold_until` 是 hold 的日期（`tasks-axi hold --until`，沒有是 `null`），`turn` 只在 hold kind 是 `load` 時是 `true`：等容量的項目，有空位 first mate 照 `order` 派，看板把它當成排到就做（contracts C14）。其他 kind（`external`、`parked`、`future`）與派工計畫的 `看板佇列：` hold 都是 `false`。
- `closed_holds[]` 是每一筆最新的 Resolution 紀錄（`Resolution recorded by fm-captain-hold.`，或已經退役的 `fm-decision-hold` 寫的），來自 snapshot 的每一筆 backlog 項目（放行的還在佇列裡，也算），加上 `--closed-since` 的游標之後 Done 的保留搬進封存檔的。
  封存檔是 backlog 根目錄的 `.tasks.toml` 的 `[markdown] archive`，沒寫就是 backlog 旁的 `done-archive.md`；backend 不是 markdown 時沒有封存（`absent`）。
  `mode`、`digest` 取自 `Resolution mode:`、`Decision digest:`；`Captain decision:` 下第一行是 `Captain answered this call through <來源>.` 時，`source`、`answer`、`label` 取自那一行與 `Answer:`、`Answer as shown to the captain:`，其他的 `source` 是空字串，`answer` 是第一行（最多 300 字）。`occurrence` 是那一筆的 Resolution 紀錄數。
  `opened_at`、`closed_at` 取自 `state/captain-hold-events.jsonl`（第 5 節）裡同一個 task、同一個 `occurrence` 最早的 `held`、`resolved` 那一行；還在舊程式上、沒有這個檔的 home 是 `null`。
  主 home 原因以 `動手：` 開頭的不收（第 3.3 節）。
- `closed_cursor` 是封存檔的游標，和帳本一樣是位元組與前綴雜湊；沒給游標時是 `start`，停在封存檔的尾端；每次最多讀 256 KiB，切在兩筆之間，還有就 `more: true`。這一段讀不到（檔案讀不了、不是一般檔）時兩個欄位都不出現，整個回報照樣交出，不會被當成沒有已關的待決事項。
  封存檔在、但讀不到時，有的 `fm-fleet-snapshot.sh` 會整個停下，所以彙整腳本先試讀一次，讀不到就讓 snapshot 改讀自己暫存目錄裡的 backlog 副本，那份副本沒有封存檔（和 `order` 同一份程式，[dispatch-plan](../../dispatch-plan/spec/dispatch-plan.markdown) 第 2 節）。
  等封存檔裡的 id 的項目，`queued[].blockers`、`holds[].unresolved_blocker_ids` 會列著那個 id，待決事項的 `hold_bucket` 是 `blocked`，和等一個沒有人認得的 id 一樣；回報沒有欄位說封存檔讀不到。測試：`stage-1-read.sh` 的 `test_an_unreadable_archive_does_not_stop_the_report`。
- `ledger.lines` 從 offset 起、每次最多 256 KiB 的完整行；還有沒讀完的就 `more: true`。offset 超過檔案長度、或前綴雜湊對不上，回 `continuity-broken`。沒有帳本檔回 `absent`。`fm-on.sh` 每個 job 的輸出上限是 1 MiB。
- `secondmates[]` 只在主 home 的輸出裡有，資料取自上游的 `fm-secondmate-registry-lib.sh` 逐行解析 `data/secondmates.md`。
- 腳本自己設 `FM_CREW_STATE_NO_FORGE=1`。

測試：`fm-board/test/stage-1-agents.sh`（工作的狀態：上表的每一條、不可信的紀錄、同名的工作在幾個 home、舊版的 home、太舊的回報、存的檔、真的 snapshot 印的字）；`fm-board/test/stage-1-feed.sh`（每個欄位、和 `myshape/test/contract/report-main.json` 一樣的欄位結構、三種 home、exit 4、`test_a_missing_capability_is_exit_4` 的三種 home 缺封存 blocker 修正、`test_closed_decisions` 的游標與封存，`test_the_main_report_carries_this_machines_claude_usage` 等四個測 `metrics`，`test_the_main_report_carries_the_saved_machines_reading` 等十五個測 `machines`：它們跑真的 `fm-fleet-capacity.sh`，遠端經假的 `ssh` 與假的 `fm-on.sh`）；彙整腳本的能力檢查不執行 snapshot、不寫 home：`stage-1-read.sh` 的 `test_a_snapshot_without_the_archive_fix_is_exit_4`。

### 3.2 `deliver`

從 stdin 讀一行動作紀錄（contracts 7.1），跑下面的指令，在 stdout 印一行結果，印了結果就以 0 結束。

| `kind` | home | 跑 | 結果 |
| --- | --- | --- | --- |
| `message` | — | `fm-inbox.sh note --request-id tb-<id> -`，stdin「［議題：<名稱>（<id>）］」換行後接文字 | exit 0 已送達；3 重試（存了但沒叫醒 first mate，同一個 id 重放會補叫醒）；其他失敗 |
| `notice` | — | 同上，stdin 是 `text` | 同上 |
| `notice`，`event` 是 `stall.nudge` | — | 照 `notice`：一則筆記，stdin 是 `text`（「看板提醒：這些卡沒有人接手…」），request id 是 `tb-w-n-<16 位十六進位>` | 照 `notice` |
| `notice`，`event` 是 `summary.missing` | — | 照 `notice`：一則筆記，stdin 是 `text`（「看板沒有收到一則摘要：…」），request id 是 `tb-w-g-<16 位十六進位>` | 照 `notice` |
| `notice`，`event` 是 `todo.closed` | — | 使用者按的照 `notice`；aggregator 自己關的什麼都不跑；不看 `item.ref` | 使用者按的照 `notice`；aggregator 自己關的已送達；`item.id` 格式不對是失敗 |
| `direct` | `main` | `fm-send.sh <task> <文字>` | 0 已送達；輸出有 `is not resolvable` 是失敗「這個 worker 已經結束或找不到，訊息沒有送出。」；其他失敗 |
| `direct` | secondmate | `fm-send.sh <id> --fire-and-forget <id 的 SHA-256 前 16 位> 轉給 <task>：<文字>` | 0 已送達；3 而且是遠端的是重試；其他失敗 |
| `answer` | `main` | `fm-captain-hold.sh answers --source myshape`，stdin `<task>\t<answer>\t<label>\t<mode>\t<until>\t<寫入 id>\t<問題的 SHA-256>`，`until` 與寫入 id 只有 `defer` 帶，其他的留空 | 見下 |
| `answer` | 同機 | `fm-board.sh --in-home <id> answers` | 見下 |
| `answer` | 遠端 | `fm-on.sh --stdin <id> fm-captain-hold.sh answers --source myshape` | 見下；exit 255 是重試 |
| `tag` | `main`／同機／遠端 | `fm-board.sh tag`／`fm-board.sh --in-home <id> tag`／`fm-on.sh <id> fm-board.sh tag`，參數 `<task> <議題 id>`；遠端的先跑 `fm-dispatch-plan.sh queues-push --to <id>`，不看它的結果 | 0 已送達；遠端 255 重試；其他失敗 |

- 遠端的 home 沒有確認送達時（`answer` 與 `tag` 是 `fm-on.sh` 的 exit 255，`answer` 還要沒有這個 task 的判定行；`direct` 是 `fm-send.sh` 的 exit 3）是重試，頁面寫一個固定的句子：「連不到這個遠端的 home，沒有確認送達（exit <code>）；一直這樣請告訴 firstmate。」ssh 印的字可能有登入名稱與主機名稱，所以不交給看板。
  要看原來的錯誤，在主 home 的終端機手動讀一次那個 home：`bin/fm-on.sh <id> fm-topic-board-read.sh 0 -`（第 3.1 節），它直接印在終端機。
  其他的失敗照舊把指令的 stderr（空的時候是 stdout）前 600 個字元寫在頁面上，因為那邊拒絕的原因要讓使用者讀到；主 home 與同機的 secondmate 的 255 與 3 也是。
- 作答逐行讀 stdout：`closed: <task>` 之後接著送通知 `fm-inbox.sh note --request-id tb-<id>-note -`，內容「［議題：<名稱>］已在看板回答 <home>/<task>：<答案>」（沒有議題是「未分類」），結果照 `message`；`skipped: <task> (already closed)`、`(… records a different captain decision …)`、`(not held for the captain)` 是已由別處處理；`skipped: <task> (the question changed since this answer)` 是失敗，頁面寫「問題在你回答之後改過，這個答案沒有用在新的問題上。請看卡上現在的問題再回答。」；其他的 `skipped:`、`refused:` 是失敗，原因原樣寫在頁面上。同樣的答案重放一次，`answers` 回 `closed:`、什麼都不改，所以作答到一半重來是安全的。
- 第七欄是作答紀錄的 `question_sha256`：使用者按下時看到的問題全文的 SHA-256（`myshape/src/actions.ts` 的 `answer`）。`answers` 拿著那個 task 的鎖，和現在的問題比，不同就不套用、什麼都不寫，回上一條的那一行。所以問題在使用者回答之後才改過時，答案不會用在新的問題上；看板記成失敗，不送通知，也不記成已由別處處理（那會讓還開著的待決事項列進「已關」），卡照樣等回答。紀錄裡沒有這一欄、不是字串、或不是剛好 64 個小寫十六進位字元時不送，是失敗「作答紀錄沒有問題的 SHA-256（64 個小寫十六進位字元）」。
- `defer` 的作答照上一條，另外多兩種：`recorded: <task>`（待決事項留著，已延到那天）和 `closed:` 一樣接著送通知；`skipped: <task> (changed since this answer)`（這個答覆記過，之後待決事項又被改過或重新回答）是已由別處處理。兩條都沒列的 `skipped:`、`refused:` 是失敗，原因原樣寫在頁面上，不重試。第六欄是看板的寫入 id（`w-…`）：同一次按下的每次重試與手動重送都相同，再按一次就是新的，`answers` 靠它分辨重送與新的答覆。寫入 id 不是 `w-` 加小寫英數與 `-` 時不送，是失敗。
- `home` 不是 `main` 也不是登記的 secondmate、紀錄不是合法的 JSON、`kind` 不認得、欄位不完整：結果都是失敗。
- 給 worker 的文字以 `/`、`$`、`!` 或 `-` 開頭也是失敗；看板本來就擋，這裡再擋一次，因為 `fm-send.sh` 不收 `--` 終止符。

舊版看板留在寫入紀錄裡、還沒送完的 `decision.front`（contracts 第 7.1 節）照不認得的 `event` 送：一則筆記，內容是 `text`。
`stall.nudge` 是看板的提醒：有卡過了提醒期限還沒有人接手（lifecycle 第 1 節）；使用者在「沒人接」卡上按的〔請 first mate 處理〕是一則 `message`，request id 是 `tb-w-a-<16 位十六進位>`。兩者這一側都不另外處理，是一則筆記；first mate 怎麼處置寫在規則範本（第 6 節）。
排程時鐘的 `schedule.untaken`、`schedule.timed_out`（一場到時間被看板結束：沒有人接，或接了沒有回報結束）與 `schedule.ended`（排程過了結束日期，不再響）這一側也不另外處理，照不認得的 `event` 是一則筆記，內容是 `text`，request id 是 `tb-<固定 id>`（`stage-2-deliver.sh` 驗）；規則範本沒有改。
`schedule.upcoming`、`schedule.due` 與 `schedule.missed` 的排程有備註時，`text` 在固定的句子後面另有幾行備註（contracts 第 7.1 節）；這一側照樣把整個 `text` 放進同一則筆記，不另外處理。主 home 的規則範本從 v21 起寫備註由 first mate 自己維護，也寫 first mate 可以自己加排程（議題要先在暫緩），事後告訴使用者一行。
`summary.missing` 是看板等了 15 分鐘還沒有收到一個 task 的 `ready` 或 `landed` 摘要（contracts 第 7.1 節「缺摘要」），這一側也只是一則筆記，內容逐位元組是 `text`；句子自己說明這不是要使用者決定的事。規則範本從 v17 起把它列為寫摘要的時機之一（照它填 `summary` 的參數，不是使用者的決定）；還沒裝 v17 的 home 會把看不懂的看板通知當成「其他」處理，所以句子不依賴規則也看得懂。
claude-agg 把 `summary.missing` 和其他它不認得的通知一樣放進 inbox 後直接收掉，記一行 `notice summary.missing is not handled in this version`（`adapters/claude-agg/src/supervisor/inbox.ts`）；它寫 `task.pr_ready`、`task.merged` 之後通常緊接著寫對應的摘要，所以缺口多半只在那則摘要寫失敗時出現，頁面上的標記照樣出現。
這些通知的內容和改版前一樣（contracts 第 7 節改版前是看板自己跑這些指令）；差別只有「議題變成可派」的通知改成說發生了什麼（「議題「X」離開「暫緩」，排在「一般」第 3，現在可派」，規則第 5 行「看板通知議題可派時也重新評估」照樣適用），不再寫「請跑 order 重新評估」，和每一個頁面上的決定各送一則。

測試：`fm-board/test/stage-2-deliver.sh`（每一種紀錄對三種 home 跑的指令、參數、stdin 與 `FM_HOME`，每一種結果，通知的內容逐位元組，`summary.missing` 是 `test_missing_summary_notice_is_a_note`；裝了 `tasks-axi` 時用真的 `fm-captain-hold.sh` 作答一次）；第三到五段的看板測試經 `tb_make_fake_root` 跑真的 `fm-board.sh`。

### 3.3 看板存項目之前的要你動手

看板自己存項目（contracts 第 3.6 節）之前，first mate 的要你動手是主 home 原因以 `動手：` 開頭的 captain hold。
舊版的這一側把還開著的這種 hold 搬上看板，成為 `ref` 是 `hold` 的項目，項目關掉時也關掉它的 hold；這兩件事都拿掉了。
現在沒有程式開這種 hold：要你動手是 `myshape.sh todo add` 直接放上看板的項目，規則範本也這樣寫。

- 還開著的這種 hold 和其他 captain hold 一樣，在 `holds[]` 與 `queued[]` 裡，看板把它顯示成待決事項。
- 舊版搬上來、還在看板上的項目照舊顯示、照舊關。關掉時 `deliver` 只照第 3.2 節處理，不碰它的 hold，所以那個 hold 還開著、在看板上是一個待決事項，要另外回答或關掉。
- `closed_holds[]` 仍然不收主 home 原因以 `動手：` 開頭的：這種 hold 是舊版跟著項目關掉的，看板已經把那一次關閉記成項目自己的紀錄，再收一次會在更新裡多出一筆重複的「待決事項…已回答」。

### 3.4 `tag` 檢查議題 id

`tag <task> <議題 id>` 寫入之前先確認那個 id 是看板上還開著的議題：合併過的 id 記成它現在指到的議題，封存的與不認得的拒絕（exit 1），stderr 列出能用的議題，什麼都不寫。
主 home 查自己的 `data/topics.json`；`--in-home` 先在主 home 查過再到 second mate 的 home 寫。
second mate 的 home 查 `fm-dispatch-plan.sh order` 排的那一份（`bin/fm-queue-source-lib.sh`）：同機的是主 home 的 `data/topics.json`，現讀；遠端的是主 home 推來的副本，拒絕時多說副本的時間，並說議題如果是之後才建的，等下一份副本再跑一次。
second mate 的 home 讀不到那一份時（沒有檔或副本、讀不懂、副本 60 分鐘以上沒更新、沒有 `jq`）不擋：照給的 id 寫入，stderr 一行說沒有檢查和原因。
`order` 照一小時以上的副本仍然排，`tag` 卻不再拿它擋，因為這段時間裡新建的議題不在副本裡。
`tag <新 id> --from <舊 id>` 取舊 task 現在的議題，在跑的那個 home 照上面同一套檢查：合併過的記成它指到的議題；封存的、不認得的拒絕（exit 1），訊息與直接 `tag` 一樣，再多一行說新 task 沒有標記、改用 `tag <新 id> <議題 id>` 標一個還開著的；讀不到清單時照寫並說沒有檢查。
舊 task 沒有標記（或沒有這個 task）照舊 exit 1。
確切的字在 `fm-board.sh --help`；測試在 `stage-1-tag.sh`。

## 4. `fm-board.sh` 的 exit code

| 碼 | 意思 |
| --- | --- |
| 0 | 成功，含原樣重做 |
| 1 | 被拒絕或失敗，確定沒寫入 |
| 2 | 用法錯 |

例外：`feed` 與 `deliver` 照第 3 節；`--in-home <id> answers` 原樣傳回 `fm-captain-hold.sh` 的 exit code 與輸出；`split` 在看板拒絕或連不上時傳回 `myshape.sh` 的 exit code（3、69 的意思見 contracts 第 9 節）。

## 5. 寫的檔

| 路徑 | 權限 | 誰寫 |
| --- | --- | --- |
| `data/<task-id>/topic` | 0644 | `tag`；每個 home 各自一份，看板經彙整腳本讀 |
| `state/dispatch-plan/` | 0700 | `fm-dispatch-plan.sh`：遠端 second mate 的 `queues.json`（`queues-in`），主 home 的 `pushed/`（`queues-push`） |
| `config/fleet-ledger` | — | `setup`；上游的帳本旗標 |
| `state/captain-hold-events.jsonl` | — | 上游的 `bin/fm-captain-hold.sh`（fork 加的 `record_hold_line`，第 8 節）：每次 hold 一行 `held`、每次作答、放行、對帳、PR 結算一行 `resolved`，`{"v":1,"ts":<epoch>,"task":…,"occurrence":<n>,"event":…}`，只追加；重做時再寫一行，讀的一方取最早的。寫不進去時那支指令照常完成，stderr 多一行 `actionable:` |
| `data/captain.md`、`data/captain-shared.md` 裡的標記區塊 | — | `install-rules` |
| `state/fm-board/rules-backup/` | 0700 | `install-rules` 寫入前的備份 |

`state/myshape/`、`data/myshape/` 與 `config/myshape-port` 由看板自己寫（contracts 第 3 節），這一側不寫。

## 6. 規則範本

- 標記行的開頭是 `<!-- myshape:begin`、結尾是 `<!-- myshape:end -->`：`install-rules` 以這個開頭（容許前面的空白）找區塊，所以裝過的區塊會原地換掉，不會多出第二份。
- 第一行的 `vN` 給人看，內容才決定是不是最新；改了範本就升版本號，`fm-board/test/stage-6-rules.sh` 裡的版本、`FORK-SETUP.markdown` 寫的版本跟著改（fork 自己的安裝說明檢查會檢查後者）。
- 三個範本合計的 token 上限在 `stage-6-rules.sh`（`(位元組 + 2) / 3`）。
- 真的 home 要由使用者明講之後重跑 `bin/fm-board.sh install-rules`；有 second mate 時先確認每個 home 都在同一版（[FORK-SETUP](../../FORK-SETUP.markdown) 第 8 節）。

## 7. 依賴的框架介面

框架改到下面任何一項，就可能在不碰這些檔的情況下弄壞它們。

| 框架的東西 | 誰用 | 靠的是 | 測試 |
| --- | --- | --- | --- |
| `bin/fm-primary-scope-lib.sh` 的 `fm_root_is_secondmate_home <home>` | `fm-board.sh`、`fm-dispatch-plan.sh` | 回傳值分辨 secondmate home | `fm-board/test/stage-1-tag.sh` 的 `test_mate_tag_without_a_source_tags_and_says_why`；`dispatch-plan/test/stage-2-sources.sh` 的 `test_remote_mate_falls_open_without_a_usable_copy` |
| `bin/fm-secondmate-registry-lib.sh` 的 `secondmate_registry_field`、`secondmate_registry_parse_line` | `fm-board-lib.sh`、`fm-board.sh install-rules`、`fm-dispatch-plan.sh queues-push` | `data/secondmates.md` 解析出 id、home、是不是遠端 | `stage-1-tag.sh` 的 `test_in_home_routes_to_a_local_secondmate`；`dispatch-plan/test/stage-4-queues-push.sh` 的 `test_pushes_once_per_mate_whose_copy_differs` |
| `bin/fm-wake-lib.sh` 的 `fm_firstmate_root_home <home>`，與它讀的 `.fm-secondmate-parent`（`fm-secondmate-parent.v1`） | `bin/fm-queue-source-lib.sh`，也就是 `fm-dispatch-plan.sh order` 與 second mate 的 `fm-board.sh tag`，在 subshell 裡載入 | 同機的上層一路往上找到這台機器最上層的 home；遠端的上層停在自己 | `stage-2-sources.sh` 的 `test_local_mate_reads_the_main_homes_queues`、`test_local_child_of_a_remote_mate_reads_its_copy`；`stage-1-tag.sh` 的 `test_local_mate_tag_checks_the_main_homes_file`、`test_local_child_of_a_remote_mate_checks_its_copy` |
| `bin/fm-on.sh --stdin <id> <指令> …` | `fm-dispatch-plan.sh queues-push`（含 `--to`） | 把 stdin 交給遠端的指令；遠端的 stdout 與 exit code 原樣回來，255 表示連不到 | `stage-4-queues-push.sh` 用假的 `fm-on.sh`；真的那一條沒有測 |
| `bin/fm-check-register.sh <id>` 與 watcher 的檢查（`bin/fm-watch.sh`：每 5 分鐘、最多 30 秒、印出的第一行變成通知、丟掉 exit code 與 stderr） | 主 home 的 `state/dispatch-queues.check.sh` | 登記的是位元組，所以檢查只呼叫 `fm-dispatch-plan.sh queues-push --check` | 沒有測：設定在 [FORK-SETUP](../../FORK-SETUP.markdown) 第 8 節第 6 點 |
| `bin/fm-config-inherit-lib.sh` 的 `shared_captain_header_valid <檔>` | `fm-board.sh install-rules` | 共用檔的檔頭上游收不收 | `stage-6-rules.sh` 的 `test_creates_both_files`、`test_refuses_a_shared_file_with_a_bad_header` |
| `bin/fm-startup-memory-budget.sh report` | `fm-board.sh install-rules` | 只印它的輸出；失敗時印一句替代的話 | `stage-6-rules.sh` 的 `test_creates_both_files` |
| `bin/fm-fleet-snapshot.sh --board-input`（它的參數解析有這個 case 標籤時），否則 `--json` | `fm-dispatch-plan.sh order` | 和彙整腳本相同（contracts 第 11.1 節） | `dispatch-plan/test/stage-1-order.sh` 全部 |
| `bin/fm-tasks-axi.sh hold <id> --reason <文字>`、`unhold <id>` | `order` 只印成給 first mate 照著跑的指令 | 指令的形狀 | `stage-1-order.sh` 的 `test_sections` 只檢查印出來的字串 |
| `bin/fm-captain-hold.sh answers --source myshape` | `fm-board.sh --in-home <id> answers` | 在那個 home 執行並原樣傳回 | `stage-1-tag.sh` 的 `test_in_home_answers_passes_through`（替身） |
| `bin/fm-capacity.sh` 的報告第一行（`capacity: … load1=… cores=… mem_free_pct=… disk_free_mb=…`，讀不到的是 `unknown`），與它的 `FM_PROC_ROOT_OVERRIDE` | `fm-dispatch-plan.sh order`、`machine` 的主機訊號 | 鍵名與 `key=value` 的形狀；報告模式不連網、不寫檔 | 真的：`dispatch-plan/test/stage-1-order.sh` 的 `test_waits_for_the_machine`、`stage-5-machine.sh` 的 `test_record_describes_the_machine` |
| `bin/fm-lane-vitals-lib.sh` 的 `fm_lane_vitals_probe <os> 0` 設的 `LV_LOAD5`（要先載入 `bin/fm-timeout-lib.sh`） | 同上的 `load5`，在 subshell 裡載入 | 5 分鐘負載；讀不到是空的 | 真的：`stage-1-order.sh` 的 `test_waits_for_the_machine` |
| `bin/fm-wake-lib.sh` 的 `fm_local_firstmate_state_dirs`（`FM_LOCAL_FIRSTMATE_STATES`）與 `fm_treehouse_project_lock_path`；`bin/fm-backend.sh` 的 `fm_meta_get`；`bin/fm-project-capacity-lib.sh` 的 `fm_project_capacity_config_dir`、`fm_project_capacity_lookup`、`fm_project_capacity_occupants` | `fm-dispatch-plan.sh machine`，在 subshell 裡載入 | 這台的每個 home、每筆紀錄的鍵、上限檔的格式與佔位的算法都是上游的 | 真的：`stage-5-machine.sh` 的 `test_record_describes_the_machine`、`test_record_names_what_it_could_not_read` |
| `bin/fm-role.sh report` 的 `fm-role: <role> …` | `machine` 的 `homes[].role` | 第一個字是 role；不連網 | 真的：`stage-6-machines.sh` 的 `test_names_environment_gaps` |
| 每個 home 的 `state/home-summary.json`（`fm-secondmate-home-summary.v1` 的 `generated_epoch`、`endpoints[].id`、`endpoints[].state`） | `machine` 的 worker 狀態 | 別的 schema 就當成沒有狀態 | `stage-5-machine.sh` 用測試自己寫的摘要，不是框架產生的 |
| `bin/fm-on.sh <id> <指令> …`（不帶 `--stdin`） | `fm-dispatch-plan.sh machines` | 遠端的 stdout 與 exit code 原樣回來，255 表示連不到 | `stage-6-machines.sh` 用假的 `fm-on.sh`；真的那一條沒有測 |
| `bin/fm-backlog-archive-lib.sh` 的 `fm_backlog_archive_path <data 目錄>`；沒有這個檔就不檢查 | `fm-board-lib.sh` 的 `tb_unreadable_archive`，在 subshell 裡載入 | 印封存檔的絕對路徑；backend 不是 `markdown` 時非 0 | 真的：`stage-1-order.sh` 的 `test_names_an_unreadable_archive_and_still_lists`、`stage-1-read.sh` 的 `test_an_unreadable_archive_does_not_stop_the_report` |
| `bin/fm-tasks-axi-lib.sh` 的 `fm_tasks_axi_backend <目錄>` | `fm-topic-board-read.sh` | backlog 根目錄的 backend；不是 `markdown` 就沒有封存檔 | 真的：`stage-1-feed.sh` 的 `test_closed_decisions` |

「真的」是測試執行 checkout 裡真的那支指令；「替身」是測試用自己寫的假指令取代它，只檢查送出去的參數與 stdin，並照劇本回應。替身的那幾列，框架改了輸出或 exit code，測試不會失敗，要靠人對照這兩張表。

### 7.1 `feed` 讀的

| 框架的東西 | 誰用 | 這一側靠的是 | 測試 |
| --- | --- | --- | --- |
| `bin/fm-fleet-snapshot.sh --board-input`（它的參數解析有這個 case 標籤時），否則 `--json`，環境變數 `FM_SNAPSHOT_SECONDMATES=1`、`FM_SNAPSHOT_BUDGET=1`、`FM_CREW_STATE_NO_FORGE=1`、`FM_HOME`、`FM_DATA_OVERRIDE`（平常是這個 home 的 `data/`；封存檔讀不到時是只有 `backlog.md` 副本的暫存目錄） | `fm-topic-board-read.sh`、`fm-dispatch-plan.sh order` | exit 0 並在 stdout 印一個 JSON 物件；失敗時非 0。用到的欄位見下一張表。執行之前，它的文字裡要有 `fm_backlog_archived_done_ids`（第 3.1 節「能力檢查」） | 真的：`fm-board/test/stage-1-feed.sh`、`stage-1-read.sh` 全部、`stage-3-data.sh` 全部；沒有修正的替身：`stage-1-feed.sh` 的 `test_a_missing_capability_is_exit_4`、`stage-1-read.sh` 的 `test_a_snapshot_without_the_archive_fix_is_exit_4` |
| `bin/fm-busy-lib.sh` 的 `fm_busy_record_read <state> <id>`、`fm_busy_source_trusted <harness> <source>`、`fm_busy_record_path <state> <id>`；沒有這個檔也照常回報 | `fm-topic-board-read.sh`，在 subshell 裡載入 | 可信的紀錄印 `<state> <source> <event> <seq>`、exit 0，其他非 0；紀錄檔只由 `bin/fm-busy-event.sh` 寫、每次用 rename 換掉，所以檔案的修改時間是那個事件的時間（這一點 lib 沒有承諾，第 3.1 節）。載入時不做別的事 | 真的：`stage-1-agents.sh` 全部；`test_a_code_root_without_the_busy_library`、`test_a_record_that_changes_while_it_is_read_has_no_time` |
| `bin/fm-crew-state.sh` 經 snapshot 交出的字（`current_state` 的 `state`、`source`，與 `detail` 裡說 agent 不在、沒有來源、讀取逾時、驗證取消的句子） | `fm-board-io-lib.sh` 的 `FMB_AGENTS_JQ` | 第 3.1 節「工作的狀態」列的那些字；改了字，那件工作會變成 `unknown`，或 agent 不在時還照舊的紀錄算 | 真的：`stage-1-agents.sh` 的 `test_the_real_scripts_words`（agent 不在、視窗不在、沒有來源與各種宣告）；其他的句子是測試照抄的 |
| `state/fleet-ledger.jsonl` | `fm-topic-board-read.sh` 逐位元組分段讀；服務解析每一行 | 只會從尾端增加的 JSONL。每行是物件，有字串 `event`、字串 `task`、數字 `ts`；另外用到 `kind`、`pr`、`text`、`state`。`event` 認得 `task.dispatched`、`task.status`、`task.pr_ready`、`task.merged`、`task.cleaned_up`，其他的照原樣顯示 | `stage-1-read.sh` 的 `test_ledger_delta_and_continuity`；`stage-3-data.sh` 的 `test_updates_and_topics`、`test_ledger_is_stored_once_and_survives_rewrites`（帳本是測試自己寫的固定內容，不是框架產生的） |
| `config/fleet-ledger` 存在與否 | `fm-topic-board-read.sh` | 檔案存在就是這個 home 的帳本開著（由 first mate 這一側的 `fm-board.sh setup` 建立） | `stage-3-data.sh` 的 `test_home_status` |
| `bin/fm-primary-scope-lib.sh` 的 `fm_root_is_secondmate_home <home>` | `fm-topic-board-read.sh`、`fm-topic-session-start.sh` | 回傳值分辨 secondmate home（標記檔 `.fm-secondmate-home`） | 真的：`stage-1-read.sh` 的 `test_secondmates_and_in_home`；`stage-2-startup.sh` 的 `test_secondmate_home_gets_nothing` |
| `bin/fm-secondmate-registry-lib.sh` 的 `secondmate_registry_parse_line`（設 `SECONDMATE_REGISTRY_ID`、`_HOME`、`_REMOTE`）與 `secondmate_registry_field <登記檔> <id> remote\|home` | `fm-topic-board-read.sh`，經 `fm-board-lib.sh` | `data/secondmates.md` 每個 `- ` 開頭的行解析出 id、home、是不是遠端 | 真的：`stage-1-read.sh` 的 `test_secondmates_and_in_home` |
| `bin/fm-timeout-lib.sh` 的 `fm_run_timed <秒> <指令…>` 與 `fm_timed_out <exit code>` | `fm-topic-session-start.sh`、`fm-board.sh feed main`（quota-axi） | 指令超過秒數就被停下，回 `fm_timed_out` 認得的 exit code；其他時候回指令自己的 exit code | 真的：`stage-2-startup.sh` 全部（沒有逾時的情況）；`stage-1-feed.sh` 的 `test_usage_that_cannot_be_read_shows_as_such`（替身 quota-axi 逾時） |
| `quota-axi --provider claude --json --no-credential-refresh --max-age 300`（不是框架的指令，是上游工具清單裡的工具；沒有也照常回報） | `fm-board.sh feed main` | exit 0 或 1 時 stdout 是一個 JSON 物件：`generatedAt`，`providers[]` 的 `provider`、`accountKey` 或 `accountKeys[0]`、`state.status`、`state.stale`、`state.refreshedAt`、`state.error`，`windows[]` 的 `id`、`label`、`percentRemaining`、`resetsAt`（0.1.69 的 `--json`，schema 5 與 6）；其他 exit 是失敗 | 替身：`fm-board/test/quota-axi/quota-axi`，答的是 0.1.69 照 snapshot 檔印出的輸出（`stage-1-feed.sh`、`stage-5-page.mjs`）。quota-axi 改了 `--json` 的形狀，測試不會失敗 |
| `data/backlog.md` 的項目行格式 | 經 snapshot 間接讀；看板自己不解析 | 測試的 backlog 是照這個格式手寫的；hold 的原因用 `fm-hold-v1:<base64>` 編碼時由 snapshot 解回原文 | `stage-4-writes.sh` 的 `test_hands_on_items`（編碼過的原因）；`stage-5-page.sh` |

snapshot 的 JSON 裡用到的欄位（少了哪一個，對應的東西就從看板上消失或顯示成未知，不會報錯；`fm-topic-board-read.sh` 讀它們）：

| 路徑 | 用途 |
| --- | --- |
| `generated` | 這次讀取的時間 |
| `tasks[].id`、`.kind`、`.current_state.state`、`.current_state.source`、`.current_state.detail` | agent 的燈號。`state` 是 `working` 且 `detail` 剛好是 `harness busy (fm-spawn)` 時當成「還沒開始」（C32） |
| `tasks[].hints.open_decisions[]` 的 `verb`（只取 `needs-decision`）、`key`、`summary` | worker 提問 |
| `backlog.records[]` 的 `structured`、`state`（`queued`、`done`）、`id`、`title`、`kind` | 排隊中的項目 |
| `backlog.records[]` 的 `hold_kind`（`captain`；排隊項目另看 `load`）、`hold_reason`、`hold_bucket`（`live`、`aged`、`dated`、`deferred`、`blocked`）、`hold_until`、`hold_age_days`、`unresolved_blocker_ids` | 待決事項、排隊項目在等什麼；排隊項目的 `hold_until` 與 `turn`（第 3.1 節） |
| `backlog.records[].body_lines[]` 裡 `Captain hold origin: <id>` 那一行 | 待決事項沒有自己的議題標記時，跟著來源 task 的議題 |
| `backlog.records[].body_lines[]` 裡 `Captain hold on answer: close\|release` 那一行 | 作答時送 `done` 還是 `release`（第 8 節） |
| `backlog.records[].body_lines[]` 裡 `Captain hold option results: <JSON 陣列>` 那一行 | 按某個選項作答時送 `done`、`release` 或 `defer`（contracts 第 8 節） |
| `backlog.records[].body_lines[]` 裡 `topic: <議題 id>` 那一行 | 排隊中的項目沒有議題標記時用它（C51）；first mate 轉交項目時寫的 |
| `backlog.records[].hold_set` | `holds[].hold_set` |
| `backlog.records[].body_lines[]` 裡的 Resolution 紀錄（`Resolution recorded by fm-captain-hold.`、`Decision digest:`、`Resolution mode:`、`Captain decision:` 或 `Reconciliation evidence:`，與其後的 `Captain answered this call through …`、`Answer:`、`Answer as shown to the captain:`） | `closed_holds[]`；封存檔裡的同樣格式，項目行是 `- [x] <id> - <標題> (…) (hold: <原因>)`，內文縮兩格 |

### 7.2 `deliver` 跑的

argv 的確切形狀與結果怎麼判在第 3.2 節。

| 框架的指令 | 這一側靠的是 | 測試 |
| --- | --- | --- |
| `bin/fm-inbox.sh note --request-id <id> -` | exit 0 是送到（重放同一個 id 也是 0）；exit 3 是存了但沒叫醒 first mate，用同一個 id 重放會補叫醒；其他是失敗 | 替身：`fm-board/test/stage-2-deliver.sh`；`stage-4-writes.sh` 的 `test_message_to_firstmate`、`test_answer_notice_survives_a_restart`、`test_dispatchable_notice`、`test_decisions_made_on_the_page_reach_firstmate` |
| `bin/fm-send.sh <task-id> <文字>` 與 `<sm> --fire-and-forget <16 位十六進位> <文字>` | exit 0 是送到；exit 3 是自己重試後仍未確認；不接受 `--` 終止符，所以開頭是 `/`、`$`、`!`、`-` 的文字由看板擋下 | 替身：`fm-board/test/stage-2-deliver.sh`；`stage-4-writes.sh` 的 `test_direct_message`、`test_retries_run_out` |
| `bin/fm-on.sh <sm> <指令…>` 與 `--stdin` | 在遠端 home 執行並把 stdout、exit code 傳回；exit 255 是連線層失敗，可以重試 | 替身：`fm-board/test/stage-2-deliver.sh`、`stage-3-data.sh`（遠端 home 是本機的目錄）、`stage-4-writes.sh` 的 `test_answers`、`test_tagging` |
| `bin/fm-captain-hold.sh answers --source myshape`，stdin 一行 `<task-id>\t<answer>\t<label>\t<mode>\t<until>\t<寫入 id>\t<問題的 SHA-256>`：第五欄 `<YYYY-MM-DD>` 與第六欄看板的寫入 id `w-…` 只有 `defer` 帶，其他的留空；第七欄每一行都帶，是 64 個小寫十六進位字元 | 逐行讀 stdout：`closed: <id>` 是成功，`defer` 的 `recorded: <id>`（記下答覆、延到那天）也是；`skipped: <id> (already closed)`、`(… records a different captain decision …)`、`(not held for the captain)` 是別處已處理，`defer` 的 `skipped: <id> (changed since this answer)` 也是；`skipped: <id> (the question changed since this answer)`（第七欄和現在的問題不同，什麼都沒寫）是失敗，頁面寫第 3 節那句話；其他的 `skipped:`、`refused:` 是失敗。`mode` 是 `done`、`release` 或 `defer` | 替身：`fm-board/test/stage-2-deliver.sh`（`defer` 在 `test_answer_defers_to_a_day` 與 `test_answer_deferral_not_recorded`，後者照抄兩支不認得第六欄的 `answers` 真的印出的拒絕；第七欄在 `test_answer_runs_the_hold_tool_then_a_note`、`test_answer_to_a_changed_question` 與 `test_answer_without_its_question_is_not_sent`；上游 `main` 的 `answers` 沒有 `defer`，所以沒有真的那一種）；`stage-4-writes.sh` 的 `test_answers`、`test_an_answer_to_a_changed_question` 與 `test_answers_that_put_off`、`stage-5-http.sh` 的 `test_answer_takes_two_steps`。真的：`stage-2-deliver.sh` 的 `test_answer_with_the_real_hold_tool`（`done`，問題不同時是失敗、待決事項還開著，相同時關掉）與 `stage-4-writes.sh` 的 `test_hands_on_hold_with_the_real_hold_tool`（`release`，看板那種七欄的行）、`stage-5-http.sh` 的 `test_decisions_open_and_close_once`（`done`，同樣七欄），只有裝了 `tasks-axi` 才跑 |

## 8. fork 裡新增的檔案與限制

這一節原本是 [contracts](../../myshape/spec/contracts.markdown) 第 2 節。


看板只新增檔案，不改上游既有的檔案；例外有四處：`bin/fm-session-start.sh` 裡的呼叫點（第 9 節）；[open-issues](../../myshape/spec/open-issues.markdown) C19 的 `bin/fm-captain-hold.sh` `hold --on-answer` 與它在既有的 `tests/fm-captain-hold-lifecycle.test.sh` 裡的測試；以及 C59 的 `bin/fm-captain-hold.sh` `record_hold_line`，每次 hold、作答、放行在 `state/captain-hold-events.jsonl` 寫一行確切的時間（contracts 第 4 節，這一頁第 5 節）；以及 C79 的 `bin/fm-captain-hold.sh` `hold --option` 與 `answers` 的 `defer`（第五欄日期、第六欄寫入 id），[port-to-a-fork](port-to-a-fork.markdown) 第 2.5 節寫出它要做到什麼；以及 `answers` 的第七欄，問題的 SHA-256（guybeju/firstmate#141），同一頁第 2.6 節。
上游合併進 `carry` 時這些檔可能衝突，衝突時保留這幾行。

| 路徑 | 內容 | 哪一段加入 |
| --- | --- | --- |
| `bin/myshape.sh` | 看板的指令，Bash；只 source `myshape-lib.sh` | 一（之後各段加子命令） |
| `bin/fm-topic-board-read.sh` | 唯讀彙整腳本，Bash | 一 |
| `bin/myshape-lib.sh` | 看板自己的函式（id 檢查、錯誤、議題 id 解析），只被 source，自己不 source 任何檔 | 一 |
| `bin/fm-topic-session-start.sh` | 開 session 時檢查看板服務、沒在跑就啟動，印啟動摘要裡的那一行，Bash | 上線後 |
| `myshape/src/` | TypeScript 原始碼：服務、node client、頁面腳本 | 二起 |
| `myshape/dist/` | `tsc` 的編譯結果，提交進 git；執行期只跑這裡的 `.js` | 二起 |
| `myshape/public/` | 靜態頁面：`index.html`、`board.css`、`icon.svg` | 五 |
| `myshape/spec/` | 這份 spec，副檔名 `.markdown` | 一 |
| `myshape/test/` | 看板自己的測試與 `run.sh`，看板的測試函式庫 `lib.sh`、守門 helper `signal-guard.sh` 與測試套件 `kit/`（看板與 aggregator 的測試都用） | 一起；函式庫、守門 helper 與測試套件是拆 repo 的準備 |
| `myshape/package.json`、`pnpm-lock.yaml`、`tsconfig.json`、`.gitignore` | 只有開發期相依；`.gitignore` 忽略 `node_modules/` 與 `.metrics/` | 二 |
| `FORK-SETUP.markdown`（根目錄） | 新機器從零安裝 fork 與看板的說明；fork 自己的一支檢查腳本檢查它引用的名稱 | 上線後 |

first mate 這一側的檔（`bin/fm-board*.sh`、`bin/fm-dispatch-plan.sh`、規則範本 `fm-board/rules/`、它們的測試與說明）不是看板的，列在這一頁第 1 節；這一側改到的上游檔案（`bin/fm-backlog-handoff.sh`、`bin/fm-fleet-snapshot.sh`）也列在那裡。

硬性限制（都實測過，見 [verification](../../myshape/spec/verification.markdown)）：

- fork 裡不能新增任何追蹤的 `*.md`、`*.mdx`、`*.rst`、`*.txt`，也不能在 `docs/examples/` 加檔。上游的 `bin/fm-doc-audience-check.sh` 要求這些檔全部登記在既有的 `docs/documentation-audiences.json`。所以新目錄裡不放 `README.md`。
- 不能追蹤 `data/`、`state/`、`config/`、`projects/`、`.no-mistakes/` 底下的檔（上游 `.gitignore` 與 CI 的 invariants 都擋）。
- 不在 `tests/` 新增任何檔。上游的 `fm-test-run.sh --check-coverage` 限制沒有時間量測的 serial 測試不超過 15%，目前是 44/297，多一個 `tests/*.test.sh` 就超標；量測表在上游的 `bin/fm-test-run.sh` 裡，不能改（採建議 C6）。
- `bin/myshape.sh`、`bin/myshape-lib.sh` 與 `bin/fm-topic-board-read.sh` 要通過上游釘住版本的 ShellCheck（`bin/fm-lint.sh <檔>`）與 bash 3.2 的語法檢查（`/bin/bash -n`，macOS 內建版本），不直接呼叫 `bd`。
- `fm-on.sh` 只執行遠端 code root 裡 git 追蹤、可執行、非 symlink 的 `bin/fm-*.sh`，所以遠端要用到的 `fm-topic-board-read.sh` 與 `fm-board.sh` 都在 `bin/`、都要 `chmod +x` 後提交。

## 9. 看板與框架之間的其他接點

這一節原本是 [contracts](../../myshape/spec/contracts.markdown) 第 11 節。

看板服務只經 [contracts](../../myshape/spec/contracts.markdown) 第 7 節設定檔寫的兩支程式碰到另一邊；first mate 的設定檔讓兩支都是 `bin/fm-board.sh`，它讀寫框架的哪些東西、測試在哪裡，在這一頁第 3 節與第 7 節。
看板自己的測試（`myshape/test/stage-7-*.sh`）用照 contracts 第 4 節與 7.1 寫的替身 aggregator（`myshape/test/stub-aggregator/`），放在看板的 code root 外面、用它自己的名字，經設定檔接上並在頁面上確認，不跑任何框架的程式；比較升級的那些步驟（`fm-board/test/stage-7-upgrade.sh`，它要 fork 的完整歷史）另把替身放在舊版看板唯一會跑的 `bin/fm-board.sh`。兩邊共用的範例在 `myshape/test/contract/`，由看板維護，first mate 這一側的測試讀它們。
first mate 這一側的第三到五段（`fm-board/test/stage-3-data.sh`、`stage-4-writes.sh`、`stage-5-http.sh`、`stage-5-page.sh`）用 `fm-board/test/helpers.sh` 的 `tb_make_fake_root` 跑真的 `fm-board.sh` 與框架的替身：那個 code root 的 `bin/fm-board.sh` 是提交過的一個小包裝，從 `tb-fake.env` 讀替身要的設定再交給真的 `fm-board.sh`，因為看板不再把自己的環境傳給程式；看的是兩邊接起來之後頁面與通知和以前一樣。

- `bin/fm-session-start.sh`：fleet state 那一段的最後，只在拿到 session 鎖、不是 `--reemit` 時，呼叫 `bin/fm-topic-session-start.sh`，它的輸出原樣印進啟動摘要。這是看板在上游檔案裡唯一的呼叫點；合併上游時要留著這幾行。看板的測試靠真的 `fm-session-start.sh` 與 `fm-lock.sh`：拿得到鎖時跑、鎖被一個活著的 harness 程序拿著時是唯讀。測試：真的，`fm-board/test/stage-2-startup.sh` 全部。
- `tests/lib.sh`：first mate 這一側的測試（`fm-board/test`、`dispatch-plan/test`）source 它，用 `fm_test_tmproot`、`fm_test_run`、`fm_test_cleanup`、`fm_git_init_commit`、`fm_write_meta`、`fm_fakebin`、`pass`、`fail`、`assert_equals`、`assert_contains`、`assert_not_contains`、`assert_grep`、`assert_present`、`assert_absent`、`expect_code` 與變數 `ROOT`。改到這些，這一側的每個測試腳本都受影響。看板自己的測試不用它，改 source 看板的 `myshape/test/lib.sh`，名稱與輸出相同。
- 環境變數：看板的指令只讀它自己的名字（`MYSHAPE_HOME` 與三個目錄、一個 code root 的 `MYSHAPE_*_OVERRIDE`，contracts 第 7 節），以前讀的 `FM_HOME`、`FM_ROOT_OVERRIDE` 指到別處時拒絕（contracts 第 9 節）。
  這一側執行 `bin/myshape.sh` 一律經過 `bin/fm-board-lib.sh` 的 `tb_board_env`：先拿掉環境裡已經有的看板名字，再把 `FM_HOME` 當成 `MYSHAPE_HOME`、有設的 `FM_ROOT_OVERRIDE`、`FM_DATA_OVERRIDE`、`FM_CONFIG_OVERRIDE`、`FM_STATE_OVERRIDE` 照原值換成對應的 `MYSHAPE_*` 交給它；今天的呼叫端是 session start（`bin/fm-topic-session-start.sh`）與 `fm-board.sh split`，之後新增的也一樣。
  看板多讀一個名字時，那個函式要清掉的名字跟著加。
  agent 照規則直接打的 `bin/myshape.sh` 不經這個函式：主 home 就是 clone 時，它自己的位置就是那個 home。
- 自我更新：主 home 的 `config/self-update-source` 指向 `carry`。看板的服務在下一個議題指令發現程式的 commit 變了，就換掉自己；開著的頁面看到 `/api/state` 的 `code_commit` 和它載入時不同，就自己重新載入。
- first mate 這一側的指令（`fm-board.sh`、`fm-dispatch-plan.sh`）依賴的框架介面，包括 `install-rules` 在 `data/captain.md`、`data/captain-shared.md` 裡維護的標記區塊，列在這一頁第 7 節。
