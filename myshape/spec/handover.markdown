# 交接

第 2、3 節是當時的紀錄，用的是改名（[open-issues](open-issues.markdown) C57）之前的名字 `topic-board` 與 `fm-topic`；新舊名字的對照在 C57。

看板由一個獨立的 session 做到這裡，之後的維護移交給 fleet。這一頁給接手的人：怎麼跑看板自己的測試、每個問題的狀態、哪些事還沒驗、已知的限制；first mate 這一側的測試與 fleet 接手之後的分工在 first mate 這一側的 [handover](../../fm-board/spec/handover.markdown)。看板只經 home 的 `config/myshape-aggregator.json` 寫的兩支程式碰到另一邊，first mate 的是 `bin/fm-board.sh feed` 與 `deliver`（[contracts](contracts.markdown) 第 4、7 節，[adapter](../../fm-board/spec/adapter.markdown) 第 9 節）；first mate 那支程式依賴框架的哪些指令與輸出，在 [adapter](../../fm-board/spec/adapter.markdown) 第 7 節。

狀態以 `carry` 上這個檔所在的 commit 為準。標「回報」的結果是主 first mate 在真的 home 或 Mac 上跑完告訴這個 session 的，這個 session 沒有自己重跑。

## 1. 怎麼跑測試

全部在 fork 的 checkout 裡跑，不需要真的 home。測試只寫自己建的暫存目錄，服務開在當下空著的埠，不會碰 `config/myshape-port` 設的埠（預設 47819）。

需要的工具：

| 工具 | 用在 | 沒有的時候 |
| --- | --- | --- |
| `bash`（3.2 以上）、`git`、`jq`、`curl` | 全部 | 少了 `jq` 的腳本印 `skip:` 後結束，算通過 |
| `node` 22 以上 | 第二段起 | 那些腳本印 `skip:` 後結束 |
| `pnpm` | 單元測試、型別、lint、格式、重編 `dist/`，以及 `check-dist.sh` 要的 TypeScript | 只影響這一列的指令；`check-dist.sh` 沒有它時印 `skip:`、什麼都沒比就算通過，所以先跑下面的 `pnpm install` |
| `shellcheck` | 下面那一行 `shellcheck -x` | 改用 `bash bin/fm-lint.sh <檔>`：它要上游釘住的版本，缺了會說用 `bin/fm-install-shellcheck.sh <目錄>` 裝 |
| `trash` | 手動試完丟掉暫時的 home（下一小節） | 確認那個路徑是 `mktemp` 給的暫時目錄之後，用檔案管理員或 `rm -r "$H"` 刪掉 |
| `firefox`（在 `PATH` 上） | `stage-7-page.sh`，用真的瀏覽器走一遍頁面 | 印 `skip: firefox not found` 後結束 |
| `curl`、`ps`、`sha256sum` | 第七段：看板從只有它自己的檔的副本跑，另一邊是 `myshape/test/stub-aggregator/` 的替身 aggregator | 少了 `jq`、`node`、`curl`、`git`（`stage-7-aggregator.sh` 另加 `sha256sum`）時印 `skip:` 後結束 |

指令（工作目錄是 checkout 的根目錄）：

```
(cd myshape && pnpm install --frozen-lockfile)   # 只有第一次；check-dist.sh、單元測試與型別都要它
myshape/test/run.sh            # 第一、二段與第七段，七個腳本
myshape/test/run.sh 1          # 只跑第一段；可以列多個數字（第三到六段搬到 fm-board/test）
bash myshape/test/stage-2-topics.sh   # 單跑一個腳本
bash myshape/test/check-dist.sh       # dist/ 是不是 src/ 編出來的
(cd myshape && pnpm test)             # vitest 單元測試
(cd myshape && pnpm run typecheck && pnpm run lint && pnpm run format:check)
(cd myshape && pnpm run build)        # 改了 src/ 之後重編 dist/，結果要一起提交
shellcheck -x bin/myshape.sh bin/myshape-lib.sh myshape/test/*.sh myshape/test/kit/*.sh myshape/test/stub-aggregator/*
```

- 每個腳本在第一個失敗的檢查印 `not ok - …` 並以非 0 結束；全過時 `run.sh` 的最後一行是 `# myshape tests passed (<n> scripts)`。
- `run.sh` 用啟動它的那個 bash 跑每個腳本，但腳本裡呼叫的 `bin/myshape*.sh` 是照自己第一行的 `#!/usr/bin/env bash` 找 bash。要在 macOS 上驗 bash 3.2，兩邊都要是 3.2：`PATH="/bin:$PATH" /bin/bash myshape/test/run.sh`。正式環境裡遠端的 home 用哪個 bash，同樣取決於當時 `PATH` 上第一個是哪一個。
- 測試用的環境變數由各腳本自己設：`MYSHAPE_TEST=1` 打開只給測試用的 socket 操作，`MYSHAPE_READ_MS` 等縮短輪詢與重試的間隔。不用事先設任何變數。
- 看板的測試 source 看板自己的測試函式庫 `myshape/test/lib.sh`，不用上游的 `tests/lib.sh`，所以只有看板自己的檔也跑得起來。驅動真的看板的那些 fixture 是測試套件 `myshape/test/kit/`（`helpers.sh` 與 `browser.mjs`），看板自己與 aggregator 的測試都用它。
- `myshape/vendor-files` 一行一個路徑：第一個空行之前是看板的執行期（`tb_make_board_root` 照它建只有看板的副本），之後是 aggregator 要和執行期一起留著的檔（契約範例、測試套件與它們用到的檔、這份 spec）。
- 看板的測試只經一個守門 helper `myshape/test/signal-guard.sh` 送訊號：`myshape/test/signal-lib.sh` 的 `kill_own_child` 與 `myshape/test/lib.sh` 的 `fm_test_signal` 都經它送，結束時的清理也是。它只接受送訊號的 shell 自己的子程序（活著的父程序就是那個 shell），或命令列有這次測試建立、帶記號的暫存根目錄的程序。
- `myshape/test/check-signals.sh` 檢查整個 `myshape/test`：唯一的送訊號指令是守門 helper 的那一行，其他只能是送 0 的探測；JavaScript 只有瀏覽器驅動程式對自己子程序的那一行與送 0 的探測。`FM_TEST_SIGNAL_DRY_RUN=1 FM_TEST_SIGNAL_LOG=<絕對路徑>` 讓這些腳本什麼都不送，只記下每一次會送給誰。在 fork 裡，上游的 `tests/check-signals.sh` 另外檢查每一個測試目錄，`bin/fm-lint.sh` 每一次都跑它。
- 暫存目錄：macOS 預設的暫存目錄很深，會讓 socket 路徑超過 103 位元組的上限。`myshape/test/lib.sh` 與測試套件的 `helpers.sh` 在預設暫存目錄的路徑超過 40 個字元時改用 `/tmp`。
- 範圍：這台 Linux 要七個腳本、`check-dist.sh` 與單元測試全過；first mate 這一側的範圍在那一側的 handover 第 1 節。頁面程式在使用者開看板的那台機器的瀏覽器裡執行。

### 在暫時的 home 手動試

在 checkout 的根目錄跑（`$PWD` 要是 checkout）。
埠要是現在沒人在聽的：`ss -ltn "sport = :47931"` 只印標題列（macOS 是 `lsof -nP -iTCP:47931 -sTCP:LISTEN` 什麼都不印）就是空著的。

```
H=$(mktemp -d /tmp/tb-try.XXXXXX)
mkdir -p "$H/state" "$H/data" "$H/config" "$H/projects"
printf '## In flight\n\n## Queued\n\n## Done\n' > "$H/data/backlog.md"
echo 47931 > "$H/config/myshape-port"          # 任何空著的埠，不要用 47819
t() { MYSHAPE_HOME="$H" MYSHAPE_ROOT_OVERRIDE="$PWD" bin/myshape.sh "$@"; }
t open                                            # 第一次 open 才有看板；印出帶 token 的網址
t create "試試看" --goal "一行目標" --id try         # 一建立就排在「一般」最後
t stop                                            # 用完要停
trash "$H"                                        # 再把暫時的 home 丟進垃圾桶
```

`MYSHAPE_ROOT_OVERRIDE` 指向 checkout，`MYSHAPE_HOME` 指向暫時的 home。真的 home 不要拿來試。
只設以前的 `FM_HOME` 或 `FM_ROOT_OVERRIDE` 而且指到別處時，看板的指令回 2、什麼都不做，並說要改設哪個名字（contracts 第 9 節）。

## 2. 每個問題的狀態

[open-issues](open-issues.markdown) 的每一條。「完成」是已經照那一條寫的做法實作並進了 `carry`；PR 是那一條進 `carry` 的那一個。Mac 上找到的另外三個測試相容性問題沒有編號，在 guybeju/firstmate#29、guybeju/firstmate#30、guybeju/firstmate#31：暫存目錄太深與 `ss`、輔助函式的預設值寫法、巢狀引號。

| 條目 | 狀態 | PR |
| --- | --- | --- |
| C1 到 C21 | 完成：規劃時定案，第一次交付就照著做 | guybeju/firstmate#1 |
| C22 到 C27 | 完成：實作時發現並修掉 | guybeju/firstmate#1 |
| C28 | 延後（使用者 2026-11-17 定），之後要補，清單在第 4 節 | guybeju/firstmate#1 起持續記錄 |
| C29 到 C31 | 完成 | guybeju/firstmate#3 |
| C32 | 完成 | guybeju/firstmate#4 |
| C33 | 完成 | guybeju/firstmate#5 |
| C34 | 完成 | guybeju/firstmate#6 |
| C35 | 完成 | guybeju/firstmate#7 |
| C36 | 完成 | guybeju/firstmate#9 |
| C37 | 完成 | guybeju/firstmate#11 |
| C38 | 完成 | guybeju/firstmate#13 |
| C39 | 完成 | guybeju/firstmate#14 |
| C40 | 完成 | guybeju/firstmate#15 |
| C41 | 完成 | guybeju/firstmate#16 |
| C42 | 完成；390 px 的自動測試在 2026-11-28 補上（`stage-7-layout.mjs`） | guybeju/firstmate#17 |
| C43 | 完成 | guybeju/firstmate#18 |
| C44 | 完成，真的 home 上實測過（回報） | guybeju/firstmate#19 |
| C45 | 完成 | guybeju/firstmate#25 |
| C46 | 完成；真的 home 上建立過項目，「做完了」到關閉的一整輪還開著（第 3 節） | guybeju/firstmate#27 |
| C47 | 完成，Mac 上通過 | guybeju/firstmate#28 |
| C48 | 完成，Mac 的 bash 3.2.57 上通過 | guybeju/firstmate#29 |
| C49 | 完成 | guybeju/firstmate#32 |
| C50 | 完成 | guybeju/firstmate#33 |
| C51 | 完成 | guybeju/firstmate#34 |
| C52 | 完成 | guybeju/firstmate#49 |
| C53 | 完成 | guybeju/firstmate#51 |
| C54 | 完成 | guybeju/firstmate#52 |
| C55 | 完成 | 這一條進 `carry` 的 PR（commit 訊息寫明 C55） |
| C58 | 完成 | 這一條進 `carry` 的 PR |
| C59 | 完成 | 這一條進 `carry` 的 PR |
| C60 | 完成 | 這一條進 `carry` 的 PR |
| C61 | 完成 | 這一條進 `carry` 的 PR |
| C62 | 完成：生命週期、看板的兩種卡、一條佇列、期限設定（第一步）；提醒、「請 <aggregator> 處理」、讀取契約的新欄位、沒有頁面時的慢讀、兩個 aggregator 的轉接與規則範本 v14（第二步）；同步進 `carry` 在下一步 | 這一條進 `carry` 的 PR |
| C63 | 完成：要使用者決定的卡全部同時顯示，沒有上限與 `decision.front`；同步進 `carry` 在下一步 | 這一條進 `carry` 的 PR |
| C64 | 完成：看板找出缺的摘要，送 `summary.missing`、在議題頁標出，`service.log` 記被拒絕的 `summary` 與 `retract`；規則範本 v17 寫了處理它的那一行；同步進 `carry` 在下一步 | 這一條進 `carry` 的 PR |
| C65 | 完成：回到提醒過的狀態不到 2 小時不再提醒；同步進 `carry` 在下一步 | 這一條進 `carry` 的 PR |
| C66 | 完成：「要你動手」的卡片可以分步驟，每一步的說明後面接著它自己的指令；規則範本 v18 寫了 `--step`；同步進 `carry`、重跑 `install-rules` 與重新放上真的卡片在下一步 | 這一條進 `carry` 的 PR |
| C67 | 完成：「佇列」是分頁、三欄並排不各自捲動、議題卡有目標的副標題、排列只在「待辦」最上面、分頁「等你」改名「待辦」、第三個佇列在頁面上叫「暫緩」；指令、通知與紀錄的文字見 C68，同步進 `carry` 在下一步 | 這一條進 `carry` 的 PR |
| C68 | 完成：第三個佇列在指令輸出、通知、紀錄、hold 原因、規格與兩個 aggregator 的文字裡也叫「暫緩」；規則範本主 home v19、共用 v6；同步進 `carry`、重跑 `install-rules` 在下一步 | 這一條進 `carry` 的 PR |
| C69 | 完成：「佇列」分頁只放三個佇列，新的「排程」分頁放現在、排程的卡與排程那一行，「用量」在頁首、每一個分頁都看得到，「已封存」在「更多」；同步進 `carry`（FORK-SETUP 描述「用量」位置的那一行）在下一步 | 這一條進 `carry` 的 PR |
| C70 | 完成：還沒到期的決定從「動態」搬到「待辦」最下面的「之後再決定」，收合、照日期排、可以作答、不算進「待辦」的數字；「動態」沒有決定的卡；同步進 `carry` 在下一步（FORK-SETUP 不用改） | 這一條進 `carry` 的 PR |
| C71 | 完成：「待辦」每張等你的卡可以延後 1 天或 3 天，延後的列在「已延後」、不算進數字、到時自己回來；看板存在只有頁面寫的 `snoozes.json`、放進頁面的 `GET /api/state`，從不交給 aggregator；同步進 `carry` 在下一步（FORK-SETUP 第 7 節退版那一段補一行 `snoozes.json`） | 這一條進 `carry` 的 PR |
| C72 | 完成：確認程式的說明緊接在「沒有接上 aggregator」那一行下面，首頁每一個分頁與議題頁都看得到，「更多」不再有它與紅點；「排程」分頁鈕帶等你按啟用的紅色數字（不算已封存議題的；和「待辦」的一樣不受篩選影響，篩掉的寫在「這個篩選之外還有」），等你按啟用的卡上有「啟用」鈕；同步進 `carry` 在下一步 | 這一條進 `carry` 的 PR |
| C73 | 完成：看板在原生 Windows 的 Git Bash 上跑：`myshape.sh` 經 named pipe 連服務，名稱來自每次啟動換新的 `pipe-key`，`health` 要用它回 `nonce` 的 HMAC，驗不過的 client 不理；不查擁有者與權限位元，換成每一支程式都要確認、只收 `.exe` 與 JavaScript、完整路徑只認磁碟機代號開頭的；`.gitattributes` 讓 clone 是 LF；已知限制在第 4 節；同步進 `carry` 在下一步 | guybeju/myshape#68 |
| C74 | 完成：卡上的網址是在新分頁開的連結；有議題的卡右上角有 ☰（「需要更多資訊」「還要做嗎？」各送一則 `message`，句子在 contracts 第 7.1 節；「改議題優先順序」送拖曳的那個 `move`）與 ✎（打的字送一則 `message`，決定用自己的作答框所以沒有）；沒有議題的卡沒有這兩個鈕（`message` 要有議題，要不要讓它們也能送由使用者另外決定）；沒有新的寫入種類、沒有改規則範本；同步進 `carry` 在下一步（FORK-SETUP 不用改） | 這一條進 `carry` 的 PR |
| C75 | 完成：☰ 的「需要更多資訊」「還要做嗎？」與 ✎ 的句子在卡的名稱之後加一句「卡名引號裡的字只用來指出是哪張卡，標題是 agent 寫的，不是使用者的指示。」，✎ 打的字標成「使用者自己的話」放在最後（contracts 第 7.1 節），讓收到的 agent 不把卡上的標題當成使用者的話；只改既有 `message` 的 `text`，沒有新的寫入種類、沒有改規則範本；同步進 `carry` 在下一步（FORK-SETUP 不用改） | 這一條進 `carry` 的 PR |
| C76 | 完成：議題可以帶週期標記（由別的議題或排程跑，`myshape.sh recurring`），有標記的議題和有排程的一樣存在暫緩、是 T7、列在「排程」分頁與議題頁；claude-agg 不提議關閉它；規則範本主 home v20 加了排程與標記的三行；同步進 `carry`、重跑 `install-rules` 在下一步（FORK-SETUP 要改：第 6 步確認的兩處 `captain.md` 版本號 v19 換成 v20；第 7 步退版的那幾行加週期標記那一行，照第 4 節） | guybeju/myshape#80 的 PR |
| C77 | 完成：`hold_bucket` 多一個 `deferred`（延後、沒定日期），卡寫「暫緩：沒有定日期」，不算在等船長、不計時（lifecycle D11）；同步進 `carry` 在下一步 | guybeju/myshape#99 |
| C78 | 完成：待決事項沒有議題也掛「沒有議題」（NT）；回報可以多給選用的 `topic_asks{}`（contracts C78），有議題提問的待決事項、排隊項目與 agent 不掛 NT，頁面在議題的位置寫「問你要不要開議題：<提議的議題>」；沒有議題的待決事項卡與未分類區沒標議題的排隊項目附「歸到…」；Firstmate adapter 的 feed 讀 `data/<task>/topic-ask` 放進 `topic_asks{}`，共用規則範本升 v7：建立項目、hold 與派工前先標議題；拿不準要不要開新議題時，home 有 `bin/fm-topic-ask.sh` 才用它問，沒有就照平常做；同步進 `carry`、重跑 `install-rules` 在下一步（FORK-SETUP 要改：第 6 步確認的兩處 `captain-shared.md` 版本號 v6 換成 v7） | guybeju/myshape#94 |
| C79 | 完成：待決事項的每個選項可以有自己的結果（contracts C79）：關掉、放行或 N 天後再問；延後的日期由服務算一次、綁在確認碼裡；延後的作答寫 `hold.deferred`，不算關閉；Firstmate adapter 在 `defer` 那一行多送寫入 id。順序：fork 的 `fm-captain-hold.sh` 那一半先進（port-to-a-fork 第 2.5 節），再同步進 `carry`，每個 home 都跑那一半之後才裝寫了 `--option` 的共用規則 v8（FORK-SETUP 要改：第 0 節 `bin/fm-captain-hold.sh` 接看板的處數加上這一半；第 7 節退版的那幾行加 rollout「退回每個選項有自己結果之前」那一行；第 6 步確認的兩處 `captain-shared.md` 版本號 v7 換成 v8） | guybeju/myshape#98 |
| C80 | 完成：agent「狀態讀不懂」（A6）的提醒預設改成 10 分鐘，而且要期限之後才開始的一次好的讀取仍然讀不懂才提醒（lifecycle 第 1、5 節）；同步進 `carry` 在下一步，之後使用者在「期限設定」把這一項改成 10 分鐘一次 | 這一條的 PR |

C19 在 2026-11-18 改定：作答時送 `done` 還是 `release`，照開 hold 時記下的處理方式，卡片只剩一個送出鈕（見 C19）。

提過的三件小功能，使用者 2026-11-17 定案：合併與拆分的來歷加一句原因，做了（C50）；沒有議題標記的排隊項目顯示在未分類區，做了（C49）；`find <議題>` 列出搬過的 task，不做。C28 延後是使用者 2026-11-17 定的，要補的項目列在第 4 節。

## 3. 驗證的結果

[verification](verification.markdown)「沒驗到的」那張表是規劃當時寫的，下面是現在的結果。除了標明「這個 session」的，都是主 first mate 在真的 home、同機的 secondmate 或那台 Mac（secondmate `macmate`）上跑完回報的。

### 通過

| 項目 | 結果 |
| --- | --- |
| 全套測試在 macOS 上，兩種 bash | commit `faa7a8f6`，不設 `TMPDIR`。`PATH` 預設（bash 5.3.20）與 `PATH="/bin:$PATH"`（每一層都是 3.2.57）結果相同：第一段 23 項、第二段 13、第三段 14、第四段 14、第五段 8 加上 `skip: firefox not found`、第六段 9，沒有失敗。工具是 BSD 的 `cut`、`awk`、`sed`、`grep`，`jq`，node 26.13.1，curl 8.7.1。最後的 commit 要再跑一次 |
| 上線 R-1、R-2、R-3、R-6 | 細節在 [rollout](../../fm-board/spec/rollout.markdown) |
| 上線 R-5 | 這個 session：每個 PR 的 base 都是 fork 的 `carry` |
| 主 home 每輪抓遠端摘要的成本（1-1）；遠端 lane 的延遲（1-6） | `bin/fm-on.sh macmate fm-topic-board-read.sh 0 -` 三次：4.5、4.1、5.8 秒，exit 0，輸出 359 位元組（那個 home 沒有 task）。沒有逾時。前面排著長工作時的延遲沒有量 |
| 遠端 job 讀得到 pane（1-7） | Mac 的 home 裡有一個 scout 在跑時，`bin/fm-on.sh macmate fm-crew-state.sh <task>` 回 `state: working · source: pane · harness busy (claude-hook)` |
| 用主 home 的程式對同機 secondmate 的 home 作答（1-8） | 那個 home 的紀錄是 `Resolution mode: answered`、`Captain answered this call through topic-board` |
| parent channel 的每一行帶子 task 的 id，文字夠寫摘要（3-1、3-2） | first mate 一整天的 ready 與 landed 摘要都只靠這些行寫成，例如 `child <task> PR ready: <網址> mode=no-mistakes yolo=off` |
| 遠端沒有那支指令時的錯誤（3-3） | 主 checkout 裡沒有那個檔名時，`fm-on.sh` 在本機就拒絕，exit 1，stderr 是 `error: remote command is not a genuine tracked executable in this Firstmate checkout: <名稱>`。「主 checkout 有、遠端沒有」的情況沒有重現（兩邊同一個 commit） |
| 經 secondmate 轉達（4-2） | 同機：約 3 秒送達，worker 收到的文字逐位元組相同。遠端：10 秒送達。轉不出去時：worker 已結束，看板的寫入在 7 秒後記成已送達（送到 secondmate），secondmate 隨後在 parent channel 回報 `failed …: relay delivery=<id> to <task> not delivered: worker already ended and cleaned up`。頁面不會顯示這個後來的失敗，見第 4 節 |
| 在看板上回答遠端 home 的待決事項（4-3） | 兩步作答、選「這件事結束」：5 秒後寫入是送出中，10 秒後已送達；Mac 的 backlog 裡那一項是 done，紀錄是 `Resolution mode: answered`、`Answer: A`；主 home 的 inbox 收到通知 |
| 兩種作答之後項目的狀態（4-4） | 「這件事結束」：項目進 Done，`Resolution mode: answered`。「讓工作繼續」：`Resolution mode: released`，項目回到排隊中、不再被擋 |
| 使用者在頁面上的決定通知到 first mate（C44） | 使用者在頁面上封存五個議題，first mate 各收到一則通知並被叫醒 |
| `split` 第一次在真的 home 上用（C40） | 一個議題拆成四個，七個同機 secondmate 的 task 改標成功 |
| 轉交出去、還沒派工的項目顯示在它的議題下（C51） | 一個內文帶 `topic:` 那一行的項目轉交給 `macmate` 而不派工：看板把它列在那個議題底下，不在「沒標議題的排隊項目」裡 |
| `find --all`（C50） | 真的 home 上印出完整來歷與精確時間；功能上線前的舊紀錄沒有括號 |

### 只驗了一部分

| 項目 | 驗到的 | 沒驗到的 |
| --- | --- | --- |
| 上線 R-7（容量滿時照 `order` 的順序） | 暫時的 home、容量設 1、高／一般／暫緩各一個議題各一個排隊項目：`order` 的「可派」先印高的再印一般的，暫緩的列在「該 hold」並附指令 | 真的派工派到容量滿、下一輪由高優先的先拿到空位。需要真的專案與 worker |
| first mate 照規則在對的時機跑指令（6-2） | 真的 home 上它照規則 `propose`、`split`、`todo add`、寫摘要 | 全新的 session 從頭開始照不照做 |
| C72 的頁面在瀏覽器裡 | `stage-7-page.mjs`（CI 的 Firefox）：接上之前，每一個分頁與一個議題頁上，確認程式的說明緊接在「沒有接上」那一行之後；遠端名稱下每一個分頁上也是；分頁裡沒有，「更多」沒有標記 | 「排程」分頁鈕的紅色數字、卡上的「啟用」鈕與「這個篩選之外還有」裡的「等你按啟用」只有單元測試（假的 DOM），瀏覽器沒有走過：要先有 aggregator 建、等你按啟用的排程 |

### 還開著，由 fleet 負責

這幾項在這個 session 結束時沒有結果；任何一項查出看板的問題，就照第 5 節處理。

| 項目 | 為什麼還開著 |
| --- | --- |
| 「要你動手」的一整輪：做完了、驗證通過、關閉；另一輪驗證沒過（C46） | 要等使用者在頁面上按「做完了」。建立項目與頁面顯示已在真的 home 上看過 |
| 全新的 session 照規則做；`/stow` 之後區塊的標記還在（6-2、6-4） | 要等下一次全新的 session 與下一次真的 `/stow` |
| R-7 沒驗到的那一半 | 見上 |
| fleet 的 worker 能不能在 fleet 的權限模式下跑看板的測試 | fleet 的工作，還沒試。需要 `FM_TOPIC_BOARD_TEST`、空著的埠，第五段的瀏覽器測試需要 `firefox` |

### 沒驗，也沒有排定要驗

| 項目 | 原因 |
| --- | --- |
| 服務活過 Claude Code session 結束（2-1） | 沒有單獨驗過；真的看板已經連續跑了超過一天 |
| `tsc` 的輸出跨機器逐位元組相同（2-3） | `check-dist.sh` 只在這台 Linux 上跑過 |
| 原生拖放在 Chrome 上；真的滑鼠拖曳（5-1） | 這台沒有 Chrome，測試用 headless Firefox 與合成的拖放事件 |
| 真的手機上：觸控尺寸、iOS 聚焦時不放大、底部安全區、深色的 `theme-color` | 手機存取還沒上線；只在 headless Chrome 的手機模擬（390 px、觸控、深色）看過 |
| 壓縮後 Claude Code 重印摘要（6-3） | 沒驗 |

## 4. 已知限制

各段與 [rollout](../../fm-board/spec/rollout.markdown) 另有各自的限制；這裡是跨段、接手的人最需要知道的。

測試蓋不到的：

- 看板給程式的環境只有五個名稱（contracts 第 7 節）；框架的指令改成需要別的環境變數時，測試裡的替身拿不到也看不出來，真的 home 上那個指令才會壞。要加名稱就加在 `myshape/src/commands.ts` 的那張表。
- `fm-board.sh deliver` 跑的四支框架指令（`fm-inbox.sh`、`fm-send.sh`、`fm-on.sh`、`fm-captain-hold.sh answers`）在測試裡是替身。框架改了它們的輸出或 exit code，測試不會失敗。細節與每一項對應的測試在 [adapter](../../fm-board/spec/adapter.markdown) 第 7 節。
- 進入點 `board-server.ts`、`board-client.ts` 與頁面的 `src/page/board.ts` 沒有單元測試，由 Bash 與瀏覽器的整合測試覆蓋；CRAP 與 mutation 的關卡管函式庫模組與頁面的 controller（`src/page/controller.ts` 與它接起來的 `polling.ts`、`drawn-changes.ts`、`changes.ts`、`two-step.ts`、`navigation.ts`、`page-controls.ts`）與卡上的 `links.ts`、`card-menu.ts`、`fields.ts`（C74），以及「機器」分頁的 `machines.ts`，`src/page/` 其他的檔還不在關卡內（C28）。
- 窄視窗與深色的版面，`stage-7-page.sh` 只量東西有沒有超出 390 px 的視窗、深色的背景是不是深的、有沒有留著白底，看不出好不好看；觸控尺寸（`pointer: coarse`）沒有自動測試。
- 底部分頁、分段鈕與「更多」只有 `stage-7-page` 在 390 px 下的兩輪（沒有接上、遠端名稱）走過，六個分頁（含「機器」）排成一列不捲動；「機器」的卡片只在接上 stub-plain 的那一輪（1300 px）走過；底部分頁上方的「用量」那一行由 `stage-7-layout.mjs` 在 390 px 量位置與寬度。遠端名稱那一輪經 `test/kit/serve-stand-in.mjs` 這個替身打開頁面，不是真的 `tailscale serve`。
- 頁面的速度：`src/page/speed.test.ts` 在一個忙的看板那麼大的資料上（7 個 home、119 個排隊項目、94 個議題、2,852 筆更新）量每一個控制項與每一次更新，用的是假的 DOM，主機負載超過 8 時不檢查時間；Chrome 裡的排版與繪製沒有自動測試，只在 guybeju/myshape#77 手動量過。
- Windows（C73）只跑過單元測試、只在 Windows 跑的 `pipe.win32.test.ts`（真的服務在 named pipe 上啟動兩次、證明 key、client 的 `open`；不知道 key 的假 pipe 與不回答的 pipe 只收到 `health`，`open` 與 `restart` 啟動新的看板繞過它，`create` 的議題文字只到新的看板，埠被佔時叫使用者結束 node 程序）與手動的一輪（`open`、`status`、`create`、`list`、`archive`、`restart`，頁面確認 `agg-board.mjs`、接上、讀取、重啟後確認還在；這一輪是加上 `health` 的證明之前跑的）。CI 的「Board on Windows」job 只跑 `check-dist.sh`、`pipe.win32.test.ts` 與 Windows 相關的單元測試（C73 的防呆）；Bash 的整合測試、頁面測試與其他單元測試只在 Linux 跑。Windows 上有些既有的單元測試照舊失敗（它們用 `#!/usr/bin/env bash` 的程式與 POSIX 的權限位元），`main` 上也一樣。
- 遠端名稱（contracts 第 6.2 節）只用 `curl` 自己帶 header 測過，沒有經真的 `tailscale serve` 與手機跑過。tailscaled 會先刪掉用戶端自帶的 `Tailscale-User-Login`、`Tailscale-Funnel-Request`，Funnel 的請求帶 `Tailscale-Funnel-Request: ?1` 而不帶登入，每個轉送的請求都設 `X-Forwarded-Host`：這些讀自 tailscale 的原始碼 `ipn/ipnlocal/serve.go`（v1.104.7 的 `addTailscaleIdentityHeaders`、`addProxyForwardedHeaders`）與 Serve 的文件，Tailscale 改了這些行為，這裡的測試看不出來。Serve 有沒有原樣轉 `Origin` 也沒驗：沒轉的話手機上的改動會被 403 擋下（不會放寬）。
  這些只在 Serve 的 HTTP 轉送（`tailscale serve --bg <埠>`）成立：TCP 轉送（`--tcp`、`--tls-terminated-tcp`）不讀 HTTP，不刪也不加任何 header，用戶端可以自己帶 `Tailscale-User-Login` 或本機的 `Host`，看板分不出來。這個埠只能用 HTTP 的那一種。

行為上的：

- 主 home 的 checkout 裡改了 `bin/fm-board.sh` 而沒提交，下一次看板啟動時它就不是「不用確認」的程式；這台 PC 的 checkout 群組能寫，要確認的程式會被拒絕，看板就接不上（寫入等著、不讀 home），直到那個改動提交或還原，再跑一個看板指令。
- `MYSHAPE_ROOT_OVERRIDE` 指向 `bin/myshape.sh` 自己的位置以外的目錄時，沒有程式不用確認（contracts 第 7 節）；它擋不住把指令本身放在別處啟動的人。
- Windows 上（C73，contracts 第 6.1、7 節，README 的「Running the board on Windows」）。使用者定這個本機、一個人用的看板不再為別的帳號另加防護；只有別的帳號冒充看板這一件，版本擁有者 2026-12-03 定為合併前要修，現在由 `health` 的證明擋住（C73）。下面這些只記下來：
  - 看板沒經 `stop` 就結束時（登出、重開機、工作管理員、當掉）`pipe-key` 留著。Node 不能設 pipe 的 ACL，所以在看板跑著時看過那個名稱的別的帳號，之後可以建一個同名的 pipe。它回不出 `nonce` 的 HMAC，所以冒充不了（回 `ok:false`、不是 JSON 或任何別的位元組都一樣，證明在看回答之前驗）：`myshape.sh` 只對它送 `health`（什麼都不回的 pipe 也一樣），不印 token 也不印它的回答。它也擋不住看板起來了（版本擁有者定的做法 D）：要看板的指令啟動新的看板，新的 `pipe-key` 命名新的 pipe，佔著舊名稱的被留在那裡；`status` 回報不是這個 home 的看板，`stop` 不送、說明沒有送。只有埠也被佔著（多半是這個 home 卡住的看板），或 `pid` 檔裡的程序還活著、還佔著它記在 `port` 檔的另一個埠時，以 69 結束、什麼都不啟動，請使用者在工作管理員結束 pid 記在 `state/myshape/pid` 的 `node` 程序之後再跑一次。
  - 只有 `health` 有證明：驗過 `health` 之後送的那一個要求再照名稱連一次 pipe；看板正好在這中間結束、別的帳號又正好在這中間建了同名的 pipe，那一個要求（含議題的文字）會送到它那裡，它的回答會被印出來。
  - 連到別的帳號的 pipe，有 `SeImpersonatePrivilege` 的服務帳號可能冒用使用者的身分（依 Microsoft 的 `ImpersonateNamedPipeClient` 文件推論，沒有重現）；Node 的 `net.connect` 沒有限制它的選項，一般帳號沒有這個權限。
  - pipe 預設的 ACL 讓每個帳號都能讀（Microsoft 的「Named Pipe Security and Access Rights」），所以別的帳號能對跑著的看板開連線；服務在 12 秒內沒收到一行要求就關掉那個連線，但不限制連線的數目。
  - home、checkout 與每一支程式都要放在 `C:\Users\<你>\` 底下；直接建在 `C:\` 底下的資料夾預設讓 Authenticated Users 能改（README）。看板查不到這一點。
  - 頁面的確認只綁程式那一個檔的 SHA-256：`.exe` 從自己的目錄載入的 DLL、`.js` import 的模組，與算 SHA-256 到執行之間的那段時間，只靠那個目錄的 NTFS ACL（POSIX 上 import 的模組也一樣，DLL 是 Windows 才有的）。
  - 卡死的看板不會自動被殺：確認 pid 是這個 home 的看板要看它的指令列，Windows 上 client 不跑 `ps`（Git Bash 的 `ps` 不支援 `-o args=`，Windows 又先在目前目錄找它）；不回答的 pipe 照上面繞過去，卡死的看板佔著埠，所以要看板的指令回 69，請使用者在工作管理員結束那個 `node` 程序（pid 在 `state/myshape/pid`）之後再跑一次。一般的 `stop`、`restart` 照常。
  - 程式的路徑不能有空白（每個平台都一樣），所以 `C:/Program Files` 底下或名字有空白的使用者資料夾底下的絕對路徑都會被拒絕；改用 checkout 裡的相對路徑，或沒有空白的絕對路徑。
  - 加 `.gitattributes` 之前的 clone，pull 之後還是 CRLF（git 不重寫沒改的檔），`check-dist.sh` 會失敗、頁面確認的 SHA-256 和 repository 的不同；先提交或 stash，再 `git rm --cached -r . && git reset --hard`，或重新 clone。
  - 每一支程式除了固定的五個名稱，還拿到 Node 為 Windows 程序補上的環境變數（contracts 第 7 節「固定的環境」）。
  - `claude-agg` 的 supervisor 的 worker sandbox 仍要 Linux 或 macOS，在 Windows 上要放在 WSL 裡跑。
- 手機經 `tailscale serve` 打開看板，要在 `config/myshape-remote.json` 寫遠端名稱與 Tailscale 登入，再 `bin/myshape.sh restart`（contracts 第 6.2 節）；服務只在啟動時讀它，`service.log` 記下讀到什麼。遠端名稱下不能確認程式（P-008 的確認只在 PC）。`open` 只印本機的網址，手機的網址要自己把前面換成 `https://<名稱>`。

- aggregator 可以在每個 home 的回報裡帶狀態數字（例如 Claude 的用量與重置時間），首頁頁首的「用量」那一行（每一個分頁都看得到，按一下打開面板）照樣顯示，看板不因為它們做任何事；設計、first mate 這一側推什麼與已知限制（經看板只看得到一個 Claude 帳號、遠端的 home 不推）在 [狀態數字](status-metrics.markdown)，格式在 contracts 第 4.1 節。
- 「佇列」分頁與「待辦」的卡片可以照建立時間排列（[卡片排列](card-sort.markdown)），只改顯示，兩處是同一個選擇；這時拖曳只能換佇列，排在那裡的最後，「等你決定」哪幾張在前面也不變；按鈕只在「待辦」最上面。頁面自己記的排列在瀏覽器的 `localStorage`，換瀏覽器或換埠就回到照優先順序。
- 頁面上只能用拖的改順序：沒有鍵盤可用的移法，原生拖放在 Chrome 上也還沒驗（第 3 節）；這兩種情況改用 `bin/myshape.sh move`（C55）。
- 看板認一個 home 的依據是 `state/myshape/token`：全新的 home 要先 `open` 才能 `create`；`open` 在 secondmate 的 home 也不會被拒絕，那裡會開出另一個看板（沒有規則叫 second mate 跑它）。
- 「要你動手」的項目存在看板上（contracts 第 3.6 節），每一步都在議題的更新留一筆紀錄；按了「做完了」之後使用者不能自己收回；aggregator 不再需要的項目由它直接撤下，原因記在議題的更新裡，只有看板存項目之前搬上來的舊項目要使用者按「好，撤下」。
- 看板的每一個改動都和它的紀錄一起存（C58），每個 home 的待決事項開了、關了也從讀取資料記下（C59），但看板只記得它自己做的事與讀得到的。它還看不到的（設計報告 `todo-history-trace-design` 第 1.6 節）：
  - 看板第一次讀到一個 home 之前就開著的待決事項，關掉時只有一筆關閉、沒有開啟；之前就關掉的不補記；
  - 那個 home 換了程式（每一次更新）的空檔裡，同一個 task 關掉又重新 hold 的：新的那一輪沒有開啟；`hold_set` 不是確切時間的；換上 C61 這一版的那一次更新（較舊的看板沒記下 `seen_at`）（C61）；
  - 新的讀取程式才報出來、但在看板最後一次改那個 home 的紀錄之後才 hold 的待決事項：會寫一筆開啟，時間是它的 `hold_set`；
  - 同一個 task 在兩次讀取之間關了兩輪（放行後又 hold 又答）：backlog 只報最新的那一筆，較早的那一輪沒有紀錄；
  - 還在舊程式上的 home：開啟的時間取不到 `hold_set` 時是「最晚」讀到的那一刻，關掉的完全看不到；有新的讀取程式、但 `fm-captain-hold.sh` 還沒寫時間的，關閉是「最晚」讀到的那一刻；
  - 搬進封存之後才被看板讀到的、而封存檔被改寫過（游標對不上）的那一段；backend 不是 markdown 時只看得到 backlog 裡還在的；
  - 在看板作答之後、送到之前，同一個待決事項先在別處結束的：頁面記一筆「已在別處結束」，讀取資料再記一筆真正的關閉；
  - 看板自己存項目之前，「要你動手」項目在頁面之外的每一步（沒有補記）；
  - 誰寫了一行議題標記、為什麼：用指令做的歸併在議題頁顯示成「歸到「X」（first mate 用指令）」，時間取自標記檔，寫的是當時讀到的 aggregator 名稱，secondmate 自己做的也這樣寫；
  - `fm-tasks-axi.sh` 對排隊項目的 hold 與 unhold；
  - 遠端 secondmate 的 home 在兩次讀取之間（約 60 秒）發生的事。
- 沒有議題的「要你動手」項目（看板存項目之前搬上來、原本就沒有議題的）關掉之後列在首頁的「沒有議題」（C61）；`todo.marks_carried` 與較早的看板寫的 `todo.forgotten`、`todo.settled` 也沒有議題，只在檔裡，頁面上沒有地方列它們。
- `find` 平常每個議題只印最近八筆來歷（`--all` 印全部）；移動與改目標記在來歷裡，但只有 `--all` 才印，所以不會把合併、拆分擠掉；來歷不記建立議題；`split` 不帶 task 會建一個空議題，新名稱可以和來源相同。
- `install-rules` 會換掉結束標記之後同一行的文字（有備份）；別處有一行以標記開頭時拒絕安裝（C37）。
- 程式退回視圖沒有 `order` 的舊版時，下一次存 `hashtags.json` 會丟掉每個視圖的排列，回到新版時那些視圖是照優先順序（[卡片排列](card-sort.markdown)）。
- 程式退回沒有 `aggregator_must_mark_new` 的舊版時，下一次存 `hashtags.json` 會丟掉這個設定，舊版也不要求 `--new`；回到新版時它是預設的「要」，使用者關掉過的要再關一次。舊版不認得 `--new` 與 `--new-hashtag`，用了是用法錯。
- 程式退回沒有週期標記（C76）的舊版時，下一次存 `topics.json` 會丟掉每個議題的 `recurring`；有標記的議題留在「暫緩」，舊版把它當成一般的暫緩議題（T6），畫在「暫緩」欄。回到新版時要重跑 `recurring` 標記。
- 程式退回沒有 `history` 或 `todos` 欄位的舊版時，下一次存檔會丟掉這兩個欄位（見 [rollout](../../fm-board/spec/rollout.markdown)）；退回看板自己存項目之前的版本時，看板上的項目不會顯示（`data/myshape/todos.json` 留著，回到新版又會出現）。退回項目沒有步驟（C66）之前的版本時，舊版不顯示步驟，下一次存 `todos.json` 會丟掉每個項目的 `steps`，回到新版時那些卡片只剩步驟之前的部分，要重跑一次 `todo add`。
- 程式退回 `recent` 沒有 `link`、`parts`、`duration_s`（contracts 第 3.9 節「一場的結果」）之前的版本時，舊版不顯示它們，下一次存 `schedules.json` 會丟掉每一筆的這三個欄位；回到新版時那幾場只剩結果與 note。舊版不認得 `schedule close` 的 `--link` 與 `--parts`，用了是用法錯。
- 程式退回結束時不檢查連結的舊版時，`schedules.json` 裡的東西都不會丟：存下的 `data/…` 報告在舊版的頁面上只是文字，`--link` 又收任何一行。那段時間存下的別的路徑，回到新版後仍照文字顯示，打不開（contracts 第 3.9 節「一場的結果」）。
- 報告的檢查在原生 Windows 上沒有實際跑過：Windows 的寫法只用文字（`path.win32`）測。那裡沒有 `O_NOFOLLOW`，靠真實路徑與「打開的就是路徑上的那個檔」兩項擋下捷徑；對不上時是拒絕，不是放行。
- 程式退回排程沒有備註（contracts 第 3.9 節的 `note`）的舊版時，舊版不顯示它、通知也不帶它，下一次存 `schedules.json` 會丟掉每一筆排程的備註；要留著就先用 `list --json` 抄下來，回到新版再用 `schedule note` 寫回去。舊版不認得 `schedule note`，用了是用法錯。
- 程式退回沒有公布跑分（contracts 第 3.11 節）的舊版時，舊版不讀也不改 `data/myshape/machine-scores.json`，那幾台寫「還沒測速」；`events.jsonl` 裡的 `machine.score_declared` 與 `machine.score_cleared` 照一般的紀錄讀。回到新版時填過的都還在。舊版不認得 `machine score`，用了是用法錯。
- 程式退回沒有「現在跑一次」（contracts 第 3.9 節的 `asked_by`）的舊版時，舊版把臨時的場次當成一般的場次：算進 S6 的連續場次與 `keep_runs`，開著的那一場接下時 `closes_by` 不受下一場限制，所以下一場可能晚開或算成錯過。下一次存 `schedules.json` 會丟掉每一筆的 `asked_by`，回到新版時那幾場仍當成一般的場次。舊版不認得 `schedule run`，用了是用法錯。
- first mate 自己直接做、沒有派 worker 的項目，在關掉之前會被 `order` 列在「可派」。
- 經 secondmate 轉達的訊息，看板在送到 secondmate 時就記成已送達。secondmate 之後回報轉不出去，頁面不會改，使用者只會從 first mate 在聊天裡的回報知道。
- 排隊中的項目沒有議題標記時用內文的 `topic:` 那一行（C51）；內文沒有那一行的轉交項目，在 secondmate 派工之前仍顯示成沒標議題。
- secondmate 自己跑的 `tag`（以及經 `fm-on.sh` 跑的）讀不到主 home 的議題清單時（沒有檔或副本、讀不懂、副本一小時以上沒更新、沒有 `jq`）照給的 id 寫入並說沒有檢查；寫錯的在頁面上是「標記的議題不存在」（C53）。
- home 已經沒有、帳本裡只有狀態行的 task 不列為 agent（C53）：帳本關著時派出、之後沒經過收掉就消失的 worker 也在其中。

沒有做到的規範：C28 列的那幾項。

### 延後、之後要補的（C28）

使用者 2026-11-17 決定這些先不做，但要記得之後補上；不是放棄。

- `board-server.ts`、`board-client.ts` 與 `src/page/` 的函式不在 CRAP 的關卡內（頁面的 controller 除外，見第 4 節「測試蓋不到的」）。做法是把進入點裡的邏輯抽成可以單獨測試的函式，再補單元測試。這是唯一有實際風險的一項，要分幾個 PR 做。
- 輪詢器裡「到期時間等於現在」的邊界有一個存活的突變（`<=` 換成 `<`）。
- `topics.split` 的 CRAP 是 11，門檻是 10。
- Bash 腳本的函式長度與複雜度沒有量過（上限是 100 行、複雜度 8）。

不補的兩項：超過 100 字元的中文訊息行；有些測試不是先寫的。

## 5. 交接之後誰做什麼

fleet 怎麼接手、上游的合併、規則範本的版本，與每次修改都要對照的安裝說明，在 first mate 這一側的 [handover](../../fm-board/spec/handover.markdown) 第 2 節。看板自己的：

- `dist/` 要和 `src/` 一起提交；`dist/` 有變，執行中的看板要重啟才生效，`public/` 的 CSS 不用。
