# 矛盾與漏接

改名（[open-issues](open-issues.markdown) C57）之前，看板的名字是 `topic-board` 與 `fm-topic`；這一頁照寫下時的名字留著，新舊名字的對照在 C57。

彙整時發現各票互相矛盾、和實測或上游原始碼對不上、或沒有任何一張票接住的地方。每一條都附建議；spec 的其他檔先照建議寫，並在該處標「（採建議 Cn）」。使用者不同意哪一條，改那一條引用到的段落即可。

前六條會改變做法，請先看。

## 會改變做法的

### C1　`FM_SNAPSHOT_SECONDMATES=0` 不是「跳過遠端」

- **票怎麼說**：資料來源那張第 2 點、派工順序那張第 2 點，都要彙整腳本與 `order` 設 `FM_SNAPSHOT_SECONDMATES=0`，理由是「主 home 不在每輪抓遠端摘要」。
- **實際**：上游寫明 0 是「取消數量上限」（`bin/fm-fleet-snapshot.sh:260`、`:1773`）。照票做，主 home 每 10 秒會去抓**所有**遠端的 `home-summary.json`。收集那一段（`:1396-1500`）對每個抽到的遠端都開一個 `fm-on.sh <id> fm-remote-file.sh get state/home-summary.json`，沒有略過的分支；`FM_SNAPSHOT_REGISTRY_*` 那幾個變數只限制讀 `data/secondmates.md` 的大小與筆數，設小了會讓 registry 被判成不完整，不是乾淨的關法。
- **建議**：設 `FM_SNAPSHOT_SECONDMATES=1` 與 `FM_SNAPSHOT_BUDGET=1`：最多抽一個遠端、最多等 1 秒。看板不用那份摘要（`secondmate_current`），所以抽到誰、有沒有成功都無所謂。
- **這個建議還沒站穩**：第一段的 1-1 要在真機量。如果這個每 10 秒一次的遠端 job 會搶佔遠端的 reply listener 或讓 lane 排隊，目前沒有退路，要回頭開一個決定。到時的候選：主 home 的彙整腳本不經 snapshot、改成自己組 `tasks` 與 `holds`（違反上游「人看的畫面要用 snapshot 的輸出」的契約）；或接受主 home 的輪詢降到每分鐘一次；或只在主 home 有遠端 secondmate 時才降頻。
- **副作用要知道**：這表示主 home 每輪的 snapshot 內部仍會經 `fm-on.sh` 開一個遠端 job。那是上游腳本自己做的，不是看板執行的指令，白名單不受影響；但遠端 lane 會多這個流量。

### C2　socket 路徑太長時 Node 不會報錯

- **票怎麼說**：服務生命週期那張第 5 點：路徑超過上限時啟動失敗。
- **實際**：實測 Node 默默截斷路徑，把 socket 建在別的地方，並回報成功。
- **建議**：服務在 `listen` 之前自己算路徑的位元組長度，超過就啟動失敗。已寫進第二段。

### C3　由誰啟動服務

- **票怎麼說**：服務生命週期那張第 2 點：Bash 議題指令用 `nohup` 加獨立 process group 啟動 `node`，形狀參考上游的 `docs/verification/supervision.md`。
- **實際**：那份文件沒有指令的形狀。上游實際用的是 `set -m; nohup … &`。實測三種形狀都活得過工具呼叫；其中由 node 自己 `spawn({detached: true})` 最乾淨（自己的 session、沒有殘留的包裝程序），而且不依賴 macOS 沒有的 `setsid`。
- **建議**：由 node client 啟動服務。連 socket 本來就要先跑 client，沒有多一個相依。已寫進第二段。

### C4　TypeScript 怎麼跑（問過使用者）

- **實際**：這台的 `node` 沒有 TypeScript 支援，type stripping 不能用。
- **定案**：提交 `tsc` 的編譯結果。連帶的改動：啟動失敗的類別裡「`node` 低於 22」照舊（任何 22.x 都行），另加一類「編譯結果不見了」；多一個 `check-dist.sh` 防止 `dist/` 過期。

### C5　fork 裡不能有新的 `.md`

- **票怎麼說**：偏好檔那張把範本定成三個 `.md`，「實作時原樣搬進 fork」。
- **實際**：上游的文件稽核要求每個追蹤的 `*.md`、`*.txt` 都登記在既有的清單檔。加了就失敗，而改清單檔違反「只新增」。
- **建議**：範本改用 `.md.tmpl`，spec 用 `.markdown`（使用者已選），新目錄不放 `README.md`。內容一個字都不用改。

### C6　fork 的測試不能放在 `tests/`

- **票怎麼說**：誰來實作那張：照上游的測試慣例。
- **實際**：上游的 `fm-test-run.sh --check-coverage` 目前剛好在 15% 的上限，多一個 `tests/*.test.sh` 就失敗；時間量測表寫在上游的 `bin/fm-test-run.sh` 裡。
- **建議**：fork 的測試全放 `topic-board/test/`，用自己的 `run.sh`，只借用上游的 `tests/lib.sh`。代價：在開發用的 clone 裡跑上游的 `fm-test-run.sh --changed` 會因為找不到對應的測試而中止（`no changed-test mapping`）。fork 的 PR 不用 `--changed`，改跑各段驗收列的指令。上游的 CI 本來就不在 `carry` 上跑，所以沒有東西會因此變紅。

## 票與票之間對不上的

### C7　`status` 的規則狀態用詞

偏好檔那張第 7 點寫「未裝、和範本相同、和範本不同」，比的是內容；指令介面那張的補記寫「未裝、已裝 vN、或比範本舊」。**建議**：照前者，並附上版本號給人看：`和範本相同（vN）`、`和範本不同（vN）`。「比範本舊」判斷不出來（使用者手改也會不同）。

### C8　主 home 的歸併沒有列在最終的 argv 清單

安全防護那張第 8 點有「議題指令的 `tag`（本機直接跑）」，但後來幾則補記列 argv 時只列了遠端與同機 secondmate 的形狀。**建議**：最終的表補上 `fm-topic.sh tag <task-id> <議題 id>`（W7）。

### C9　經 secondmate 轉達的訊息，同一個 argv 有兩種分類

重送那張第 2、10 點：遠端的 secondmate 算可去重，同機的算不可去重，但 argv 完全一樣。**建議**：分類的依據寫明是 `secondmates[]` 的 `remote` 欄位，在 `sending` 那一行記下來，重啟後照它判斷。

### C10　`summary --home <id>` 在服務剛啟動時無從檢查

里程碑那張要求 `--home` 的值在 `secondmates[]` 裡，但服務只在有人看頁面時輪詢，剛被 `summary` 帶起來時可能一次都沒讀過主 home。**建議**：服務手上沒有主 home 的彙整結果時，先同步跑一次主 home 的讀取（白名單的 R1）再檢查，最多等 10 秒。

### C11　`failed` 的摘要在首頁沒有位置

版面那張的「最近的結果」只列就緒、報告、落地。**建議**：四種都列，`failed` 用卡住的顏色。失敗正是一陣子沒看的人最需要看到的。

### C12　哪些選項算「不可逆」、確認碼綁什麼

- **票怎麼說**：brief 第 18 項與安全防護那張第 6 點：合併、捨棄等不可逆動作兩步確認，確認碼綁 PR 網址與 head commit。
- **對不上的地方**：選項只是 hold 最後一行的散文，沒有任何一張票定怎麼認出哪個選項是「合併」。`holds[]` 裡也沒有 PR 網址與 head commit；每輪又設了 `FM_CREW_STATE_NO_FORGE=1`，不查 forge。
- **建議**：不猜。**所有**作答都走兩步，確認碼綁 (home, task id, 問題全文的雜湊, 答案)。理由：送出答案就會關掉那個 hold，本身就收不回來；看板又不執行合併，真正合併的是 first mate，上游在那一側自己有防護。代價是每次作答多按一下。
- 連帶補定：答案是單行，不能含 tab 或換行（上游的輸入格式用 tab 分欄、一行一筆）。

### C13　「600 字」的單位

里程碑那張說約 300 字、拒收超過 600 字。**建議**：算 Unicode 碼位。

### C14　`t<流水號>` 的計數存哪

格式那張說轉不出 slug 時用 `t<流水號>`，id 永不重用，但沒說號碼記在哪。**建議**：`topics.json` 加 `next_seq`，只增不減。

### C15　同機的 secondmate 怎麼跑 `setup`

改用 fork 那張說「同機的 secondmate 在它自己的 home 跑」，沒說誰、怎麼跑。**建議**：`fm-topic.sh --in-home <id> setup`，由使用者或主 first mate 從主 home 跑。不進看板的白名單。

### C16　完全沒有 `node` 時的 `status` 與 `stop`

指令介面那張把它們歸在「需要 `node`（服務沒跑時只讀檔）」，沒說連 `node` 都沒有時怎樣。**建議**：`status` 退成只讀檔並註明原因，回 0；`stop` 回 69。

### C17　名詞表的「議題標記」還寫「派工前」

派工順序那張已經把時機提前到「建立 backlog 項目時」。**建議**：照後者；這份 spec 的名詞已改，規劃目錄的 `GLOSSARY.md` 也一併改了。

## 沒有任何一張票接住的

### C18　彙整腳本沒有 `decisions_open`

brief 與帳本研究都說待決事項從 snapshot 的 `decisions_open` 讀。實測 `fm-fleet-snapshot.sh --json` 的頂層沒有這個欄位；資料來源那張第 1 點改從 `backlog.records[]` 取，是對的。這裡只是記一筆，免得實作時照 brief 找不到。

### C19　作答時用 `done` 還是 `release`

- **問題**：`fm-captain-hold.sh answers` 每行的第四欄決定作答之後怎麼處理被 hold 的項目：空或 `done` 是把它標成完成，`release` 是解除 hold 讓它繼續。上游的守則：純粹的決定用 close，還有沒做完的工作用 release，合併的同意也用 release（`.agents/skills/captain-hold-lifecycle/SKILL.md:34-42`）。看板分不出一個 hold 是哪一種，沒有任何一張票定這件事。
- **選錯的後果**：該 release 的用了 done，一件還沒做的工作會被標成完成，而且不會有人發現。該 done 的用了 release，一個純決定的項目會留在 backlog，first mate 收到通知後自己關掉。
- **定案（使用者 2026-11-18 改定）**：由開 hold 的人在開的時候決定，看板照著送。`fm-captain-hold.sh hold --on-answer close|release` 把它記在 hold 的內文，規則（共用區塊 v2）要 first mate 開 hold 時帶上。卡片只有一個送出鈕，並寫明送出之後這一項會怎樣。原本的定案是兩個送出鈕、沒有預設，使用者每次都要判斷一個 first mate 開 hold 時就知道的結果，所以改掉；做法寫在 [contracts](contracts.markdown) 第 8 節。
- **沒有記的 hold**：送 `release`。`release` 之後項目回到排隊中，純決定的項目由 first mate 收到通知後自己關掉，最壞是多一個要關的項目；改送 `done` 的話，擋著沒做完工作的項目（例如同意合併）會被默默標成完成，工作就不見了。主 home 的要你動手的項目例外，送 `done`：它只裝使用者自己要做的事，「不做了」「好，撤下」本來就是結束它（C46）。
- **答的不是定案**（例如「先給我更多資訊」）：`close` 的項目照樣關掉並記下那句話，first mate 收到通知，要再問就另開一個 hold（關掉的 task 不能再 hold）；`release` 的項目回到排隊中，first mate 補完資訊後再 hold 一次。
- 已知上游在 away 狀態下拒絕 `release`（回 `refused:`），那時那筆寫入顯示「失敗」並附原因；沒有記的 hold 照預設送 `release`，所以 away 時一樣會失敗。兩種之後項目的狀態在第四段 4-4 驗過（[handover](handover.markdown) 第 3 節）。
- 規則的共用區塊升到 v2，只多 `--on-answer` 那半句；三個範本合計約 1445 token，測試的上限 1450 不變。真的 home 要由使用者明講之後重跑 `install-rules`，而且要等每個 home 都更新到有 `--on-answer` 的程式（[FORK-SETUP](../../FORK-SETUP.markdown) 第 7 節）。

### C20　各段怎麼分

誰來實作那張的六段草稿沒有安置下面這些，這份 spec 的分法是：

| 項目 | 放在 | 理由 |
| --- | --- | --- |
| `--in-home` 的 `tag`、`answers`、`setup` | 第一段 | 純 Bash、不碰 socket |
| `open`、`reset-token`、token 檔 | 第二段 | 服務一啟動就要有 token 與埠 |
| `summary`、`which` | 第三段 | 要靠彙整結果查議題 |
| 各 home 的版本狀態與 `status` 裡的那幾行 | 第三段 | 資料來自輪詢 |
| 議題變成可派的 30 秒通知 | 第四段 | 它是一筆寫入 |
| `status` 的規則狀態 | 第六段 | 和範本一起 |
| 頁面上的改名、改目標、封存、議題併議題 | 第五段 | 這次補定，見該段 |

### C21　`fm-inbox.sh note` 回 3 時上游建議的修法

上游的檔頭說「已存但沒叫醒」時呼叫端應該用 `announce <id>` 修復。重送那張定的是用同一個 request-id 重放，並已確認重放會補叫醒。兩者效果相同；**建議**照票（重放），白名單不用多一個形狀。

## 實作時才發現、已經改掉的

這幾條在規劃時沒有人看到，是寫程式與跑測試時冒出來的。都已經照下面的做法實作並有測試。

### C22　兩個指令同時啟動服務

三個指令同時啟動時，輸的那個在贏家還沒綁好 socket 之前去探 socket，會把贏家誤判成「埠被別的程式佔用」，連贏家的 client 也跟著失敗。**做法**：同一個 home 一次只有一個 client 能啟動、殺掉或換掉服務（`state/topic-board/start.lock`）；服務一綁到埠就先寫 `pid` 檔。

### C23　一筆在等重試的寫入擋住同一個 home 的其他寫入

原本「同一個 home 的寫入依序執行」做成整筆排隊，一則卡在重試的 note 會讓後面所有寫入等最久 15 分鐘。**做法**：只有執行指令那一段互斥，等重試時不佔位置。

### C24　選項行不一定在行首

上游把 hold reason 存在 backlog 項目的標題行，是單行的；規則寫的「最後一行寫 `選項：A | B | C`」到看板時可能已經接在問題後面。**做法**：取最後一行裡最後一個 `選項：` 之後的文字。真的 `tasks-axi` 怎麼存多行的 reason 還沒驗。

### C25　提議沒有辦法拒絕

票只定了確認與歸併，使用者不要某個提議時沒有路。
C52 之後沒有提議了：議題一建立就排進佇列，不要的議題和其他議題一樣封存，頁面上的「不採用」拿掉了。

### C26　每一輪輪詢都讓頁面整頁重畫

讀完一個 home 就把版本加一，頁面每 5 到 10 秒重畫一次，開著的下拉選單會被關掉。**做法**：只有看得到的東西變了才算變；home 過期另外算進版本。

### C27　同機 secondmate 的版本永遠顯示「相同」

`--in-home` 是用主 home 的腳本去讀，回報的是主 home 的 commit。**做法**：回報那個 home 自己 checkout 的 `HEAD`。

### C29　op 名稱是 `constructor` 時服務會當掉

上線後用亂送的要求測 socket 時發現：op 的對照表是一般物件，`constructor`、`toString` 這類每個物件都繼承的名字查得到東西，服務把它當成處理函式呼叫後整個行程結束。**做法**：只認對照表自己有的名字，其他一律回「不認得的 op」。議題 id 也不收這類名字。

### C30　沒有人開著頁面時，`which` 與 `summary` 回的是舊的議題

服務只有在有人看頁面時才定期讀取。task 重新標記之後，如果沒有頁面開著，`which` 會一直回原本的議題。**做法**：這兩個指令每次都先重讀那個 home；讀不到時，之前看過的標記仍然算數，連標記都沒看過才回「議題待查」（原本寫「議題不明」，容易被讀成查詢失敗）。

### C31　議題名稱與目標可以夾帶控制字元

名稱只擋換行。tab 會打亂 `list` 的欄位，終端機的跳脫序列會在 first mate 的終端機裡生效，雙向文字的控制字元會讓名稱看起來不是它實際的內容。**做法**：名稱、目標、關閉原因不收控制字元與雙向文字的控制字元。

### C32　卡在啟動畫面的 worker 顯示成「進行中」

第一次實測時兩個 worker 停在 harness 的確認畫面，從沒開始工作。上游的 crew-state 對這種 pane 回的是 `working`，看板照著顯示「進行中」；watcher 有發現，但它的訊號不在 snapshot 裡。**做法**：上游在派出時會先寫一筆 busy 紀錄（來源 `fm-spawn`），harness 的 hook 第一次觸發後才換成別的來源（`bin/fm-busy-lib.sh` 的檔頭）。crew-state 的 detail 還是 `harness busy (fm-spawn)`，就表示 harness 連第一輪都還沒開始。彙整腳本把這個判斷帶成欄位 `unstarted`，頁面在那一列加警示：「<派出時間> 派出後還沒開始第一輪，停太久就是卡在啟動畫面」。燈號不變。剛派出的幾秒內正常的 worker 也會短暫出現這個警示。還沒換到這一版的 home 沒有這個欄位，當成已經開始。

第一版用的是「從沒寫過 status」，實測發現正常的 worker 在第一個里程碑之前也沒有 status，會誤報好幾分鐘，已經換掉。

沒有做的：讀 watcher 的 wake 紀錄（格式是上游內部的，會變），以及「開始之後很久沒動」的情況。crew-state 把等人的 pane 報成 `working` 是上游的行為，要不要向上游反映由使用者決定。

### C33　第一次實測找到的其他幾條

- 直送訊息開頭是空白加 `/`，或是 `!`，原本會送出去。現在前面有空白也算，`!` 也擋。
- 看板與終端機同時回答同一個 hold、終端機先到時，看板那一筆顯示「失敗」加一段上游的英文。現在算「已在別處處理」。
- 回答後選「讓工作繼續」的決定事項會出現在 `order` 的「可派」。現在那一行會註明它是決定事項、沒有工作要派。
- 程式更新後、服務還沒換版之前，`status` 看不出來。現在會多一行說目前的程式是哪個 commit。

### C34　寫錯的摘要沒辦法收回

實測時 first mate 把一個其實沒落地的 task 寫成了 `landed`，摘要檔只能加、不能改，錯的里程碑就一直留在看板上。**做法**：`fm-topic.sh retract [--home <id>] <task-id> <kind> -`，stdin 是原因。它把那個 task 最新一則該種類的摘要從看板拿掉，並印出拿掉的是哪一則。檔案仍然只加不改：原本那一行留著，後面多一行撤回紀錄（含原因）。撤回之後同樣的文字可以再寫一次。規則範本還沒有提到這個指令；要加的話得改範本、重跑 `install-rules`。 主 home 的規則範本從 v2 起有一句叫 first mate 寫錯時用 `retract`；範本更新後要由使用者重跑 `install-rules`。

另外，直送給已經結束的 worker 時，原本顯示上游一長串英文錯誤，現在顯示「這個 worker 已經結束或找不到，訊息沒有送出。」

### C35　被捨棄的 task 顯示成「完成」

實測時兩個 task 的分支被捨棄（`fm-teardown.sh --force`），上游把 backlog 那一列收成 Done，帳本記的也是和正常收尾一樣的 `task.cleaned_up`，看板就顯示「完成」，和真的落地的分不出來。**做法**：`ship` 類的 task 被清理時，如果從最近一次派出之後帳本裡沒有 `task.merged`，不顯示「完成」，改顯示「未知」並註明「已收掉，帳本裡沒有落地紀錄」。其他種類（例如 scout）本來就不會合併，照舊顯示完成。它們留下的「就緒」摘要不會自動消失，要用 `retract` 撤回。重做的 task 與原本那個之間沒有連結。

### C36　先在終端機解除的 hold，看板顯示成失敗

實測時先在終端機用 `release` 回答一個 hold，再在看板送出同一個 hold 的回答，上游回 `skipped: <id> (not held for the captain)`，看板把它當成失敗並顯示那一行英文。看板只對它顯示成等使用者決定的 hold 送回答，所以這個回覆代表別處已經解除。**做法**：這一行和「已經關掉」「記了另一個決定」一樣算「已由別處處理」。

### C37　規則區塊的標記行被改過形狀就認不出來

標記行原本要整行一字不差才算。試了整理偏好檔時可能發生的幾種情況：標記行被縮排時 `status` 顯示「未裝」，`install-rules` 會在檔尾再貼一份，規則變成兩份；行尾多了空白、換成 CRLF、結尾標記後面被加上別的註記時，回報「標記不成對」而且說找不到結尾標記。**做法**：標記行前面的空白與標記後面的文字都容許，這幾種情況都算「和範本不同」，重跑 `install-rules` 會在原位換成乾淨的一份。標記真的少一個或重複時照舊拒絕。6-4（上游的 stow 跑過之後標記還在不在）仍然沒有實測，因為 stow 是 first mate 自己判斷的整理動作；這裡驗的是它改壞之後的各種結果。

### C38　排隊中的工作在看板上看不到

看板原本只顯示有 worker 的 task。已經標了議題但還沒派出去的 backlog 項目哪裡都看不到；實測時轉交給 secondmate 的 task 在它派出之前消失了約兩分鐘。**做法**（使用者 2026-11-16 同意）：彙整腳本多回 `queued[]`（每個排隊中的 backlog 項目的 id、kind、標題、hold 原因、是不是等使用者決定、還在等哪些項目），view 多一個 `queued[]`，議題頁多一區預設收合的「排隊中 N」，首頁的議題卡片顯示「排隊 N」。還沒更新的 home 不回這個欄位，當成沒有排隊的項目。沒有標議題的排隊項目不顯示在未分類區。

### C39　合併、改名過的議題查不到來龍去脈

合併只留下「舊 id → 新 id」和一行系統紀錄，被併掉的議題的名稱與目標都丟了；改名完全沒有紀錄；也沒有查詢的指令。使用者的用法是一切透過 first mate，又不希望 first mate 把這些記在 context 裡。**做法**（使用者 2026-11-16 同意，分兩步；這是第一步）：

- 議題檔多一個 `history`，合併、改名、封存、重開各記一筆，和議題的變動同一次存檔。
- `fm-topic.sh find <關鍵字>`：比對議題的 id、名稱、目標，包含已經併掉或改掉的 id 與名字，把符合的議題列在它現在的 id 底下並附上來歷；關鍵字剛好是 task id 時，另外列出那個 task 歷來標過的議題。輸出有上限：最多五個議題、每個議題最多八筆來歷，超過時說還有幾筆。
- 有 `history` 之前做的合併只有 `merged` 表，`find` 照樣列出來，註明沒有當時的紀錄。

第二步是正式的 `split` 指令與規則 v3，規則到那時才改，免得規則提到還不存在的指令。

### C40　拆分議題沒有正式的做法

要把一個議題拆開，first mate 只能提議一個新議題、等確認、再把 task 一個一個改標，新舊議題之間沒有任何連結。**做法**（C39 的第二步）：

- `fm-topic.sh split <來源議題> <新名稱> --goal <一行> [--id <id>] [<task>|<secondmate-id>/<task>]…`。服務建立一個已確認的新議題，排在來源議題的正後面、同一個佇列（搬過去的工作優先順序不變，看板自己下的 hold 也不會失效），並在 `history` 記一筆 `split`。
- 指令先向服務問「會建立哪個 id」（`--dry`，不寫入），檢查每個 task 現在都標在來源議題（或已經標在新議題），有一個不符就整個不做。檢查過了才建立議題，接著逐一改標。
- 改標不是和建立議題同一次寫入，所以中途失敗時原樣再跑一次：同一個來源、同一個名稱的拆分會沿用已經建立的議題，把剩下的 task 搬完。
- 遠端 secondmate 的 task 搬不了，指令會拒絕並說明，由那個 secondmate 自己跑 `tag`。
- `find` 在來源與新議題底下都會列出這筆拆分；task 的標記路徑裡，標在已併掉的 id 上的那一步會註明原本的 id。
- 規則範本升到 v3：多一句 `find`、一句 `split`，`split` 也列進「只在使用者明講時才跑」。真的 home 要由使用者明講之後重跑 `install-rules`。

看板頁面上沒有拆分的按鈕；使用者說這類操作都透過 first mate。

### C41　`find`、`split` 補的檢查

合併之後補跑品質關卡與極端輸入，結果：

- mutation testing 在 `lineage.ts` 找到七個沒被測到的邊界（剛好五個議題、剛好八筆來歷、不相干的合併紀錄會不會混進來等），在 `split` 找到一個（拆出來的議題被封存後再做同樣的拆分）。都補了測試；`placeOf` 裡一個永遠不會成立的防呆分支拿掉了。現在這兩個模組沒有存活的突變。
- `find` 的關鍵字原本只擋空字串與長度，控制字元會原樣印回來。現在和議題名稱用同一個檢查，有控制字元或換行就拒絕。
- 試過沒有問題的：六個相同的 `split` 同時跑（只建立一個議題，六個 task 都搬到）、同一個 task 列兩次、`../etc`、`a/b/c`、`-x` 之類的 task 寫法（全部在寫入前拒絕）、名稱含換行或跳脫字元、id 用 `constructor` 或已用過的 id、五千筆來歷時 `find` 與存檔都在 0.2 秒左右。
- 已知的限制：一個議題的來歷超過八筆時只印最近八筆，關鍵字如果只符合更早的舊名字，找得到議題但看不到那一筆。`split` 不帶任何 task 也能跑，會建立一個空的議題。新議題可以和來源同名，和 `create` 一樣不擋。

### C42　窄視窗下首頁的兩欄擠在一起

首頁固定是「260px 的優先順序欄加上其餘」兩欄，沒有任何 `@media` 規則。視窗寬度 390 px 時右欄剩一百多 px，「排定的」每列的字變成一個字一行。議題頁沒有這個問題。**做法**：視窗寬度 640 px 以下改成單欄，內容欄（等你決定、最近的結果…）排在前面，優先順序欄排在後面。用無頭 Firefox 在 390 px 寬截圖確認；沒有為它寫自動測試，因為現有的瀏覽器測試固定在 1300 px 寬。這台機器沒有裝 Chrome，Chrome 與真的滑鼠拖曳仍然沒有測過。

**後續**（2026-11-28）：`stage-7-page.sh` 多了 `stage-7-layout.mjs`，`browser.mjs` 可以在測試中途改視窗大小。它在 390 px 下檢查首頁是單欄、側欄在後面，打開期限、hashtag 與排程設定時首頁和議題頁都沒有橫向捲動、沒有元素超出視窗；1300 px 下側欄在左邊。淺色、深色各走一次。同一次也修了 390 px 下期限設定每列 564 px 寬、撐寬整頁的問題（[第五段](stage-5-browser.markdown)「深色、觸控與窄螢幕」）。

### C43　獨立審查找到的問題（`split`、`find`）

請另一個 agent 不帶結論重看 C38 到 C42 的變更，它實際跑出來的問題與處理：

- **`split` 會把標記檔寫壞卻回報成功。** `cmd_split` 把建立議題與改標寫成 `( 函式 ) || failed=1`，函式在 `||` 後面執行時 `set -e` 不作用，中途失敗會繼續往下跑：標記寫不進去照樣印 `ok`；議題 id 解不出來時會把一行只有時間的內容加進標記檔，那個 task 就從議題上掉下來，而且再跑一次會被擋。**做法**：每一步改成把這支腳本當成獨立的程序再跑一次（內部子命令 `split-topic` 是不含 task 處理的那一半），失敗就是失敗。
- **改標用的是預先問到的 id。** 檢查與建立之間如果有別人用掉那個 id，服務會另外取一個，task 卻被標到原本那個。**做法**：改標用的 id 取自真正建立時服務回的那一行，看不懂就不搬。
- **來源議題後來被併到別處，再跑同一個拆分會多建一個議題。** 比對時沒有沿著 `merged` 表走。已修。
- **來源議題不在任何佇列時 `split` 會丟例外。** 只有手改過的議題檔會這樣。改成拒絕並說明。
- **`find constructor` 之類的關鍵字會讓服務回錯誤。** 查 task 標記時用了物件繼承來的屬性。改用 `Object.hasOwn`。
- **標記檔的時間讀不懂時 `find` 印 1970-01-01。** 改印「時間不明」。日期一律是 UTC 的日期。
- 沒有改的：結尾標記後面如果有人手寫了別的字，`install-rules` 會連那些字一起換掉（有備份）；檔案別處有一行縮排後以標記開頭的文字時，會被當成多出來的標記而拒絕安裝。
- 審查沒找到問題的：task 與 secondmate id 的路徑穿越、`history` 的讀寫與當機順序、排隊項目從彙整腳本到頁面的整條路、`--dry` 不會改到狀態。
- 仍然沒驗的：bash 3.2。`cmd_split` 取 task 清單的寫法已經改成不依賴空陣列的展開。

### C44　使用者在看板上確認議題，first mate 不知道

實際使用時發現：first mate 提議議題之後照規則等使用者確認，使用者在看板頁面上按了確認，first mate 沒有收到任何通知，直到被問才去跑 `list`。看板原本只在議題變成可派工時通知 first mate。**做法**：從頁面來的議題操作，如果是 first mate 在等或需要跟著動作的決定，就送一則 note 到主 home 的收件匣（和可派工通知同一條路，同樣在白名單內）：

- 合併、封存：內容是系統紀錄的那一句加上議題 id，例如「使用者在看板上：議題「X」已封存（id：x）」。
  確認議題原本也在這裡；C52 之後頁面上沒有確認，這一項跟著拿掉。
- 對關閉提議按「先不關」：「議題「X」先不關（id：x）」。
- 不通知的：改名、改目標、拖曳排序（變成可派工時原本就有通知）、重開（同上）、合併還在等第二步確認的時候，以及 first mate 自己從終端機下的指令。

### C45　first mate 開了太寬的議題

真的 home 上 first mate 提議了「Firstmate 框架維護」這種什麼工作都能裝的議題，使用者要的是一件具體的事一個議題（2026-11-17 對 first mate 說的，之後用 `split` 拆成四個）。**修正**：主 home 規則範本升到 v4，在「提議議題」那一句後面加「議題要窄：一件具體的事一個議題，不開什麼都能裝的大議題。」。三個範本合計約 1218 token，測試的上限從 1200 調到 1250。真的 home 要由使用者明講之後重跑 `install-rules`。

### C46　要使用者親手做的事沒有地方放

使用者要自己跑的 sudo 指令、要自己做的登入只出現在聊天裡，往上捲就不見了。first mate 先用一般的待決事項頂著（選項「已完成 | 不做了」），但頁面把它們和真正的決定混在「等你決定」，指令不好複製，first mate 撤下時只能冒充使用者作答，使用者按了已完成之後也沒有人驗證（使用者 2026-11-17 要求，同意下面的做法）。**做法**：

- 不另開資料來源。項目就是主 home 的 captain hold，原因以 `動手：` 開頭（定義在 [contracts](contracts.markdown) 第 1 節）；看板只多記它的狀態（`topics.json` 的 `todos`）。
- `fm-topic.sh todo add <task-id> <標題> --topic <議題 id> --do <一行> [--note <說明>] [--cmd <指令>]…`（C54 改的；原本是 stdin 第一行是說明，其餘是指令）。先檢查議題，再用上游的 `fm-captain-hold.sh hold` 建立或更新，最後標上議題。已經是一般待決事項的 task 不能改成這種項目。重跑同一個指令是安全的，文字會更新，看板上舊的狀態會清掉。已經是一件工作的 task 也不能改成這種項目。
- 頁面多一區「要你動手」（首頁與議題頁），不和「等你決定」混在一起；議題卡上另外計數。每個指令用等寬字原樣顯示，各有一個「複製指令」按鈕；瀏覽器不讓複製時改成把那一個指令選取起來（C54）。
- 「做完了」不關 hold：看板記成 `claimed`、發一則通知給主 first mate（附兩個指令），卡片留著並顯示「等 first mate 驗證」。通知萬一沒送到，`fm-topic.sh order` 的「等你驗證」也會列出來。
- first mate 驗證後跑 `fm-topic.sh todo done <task-id>`：經上游唯一的作答入口關掉 hold，紀錄是「做完了」，附註「first mate 已驗證」。只關開著的這種項目。沒成功就跑 `todo failed <task-id> --reason <一行>`：卡片回到要使用者動手，顯示原因。
- first mate 不再需要時跑 `todo obsolete <task-id> --reason <一行>`：卡片顯示原因與一個「好，撤下」按鈕，由使用者按下才關。**這一點和當初對使用者說的「first mate 直接撤下」不同**：上游把每一次作答都記成「Captain answered」，沒有讓 first mate 自己關掉 captain hold 而不冒充使用者的入口（`reconcile close` 要先有使用者的選擇），所以關閉的那一下留給使用者。
- 「不做了」與「好，撤下」走原本作答的兩步確認，照 hold 記下的處理方式送出：`todo add` 記的是 `close`，更早建立、沒有記的也送 `done`（C19）。
- 規則範本升到 v5，多一句說明這四個指令。三個範本合計約 1355 token，測試的上限調到 1400。真的 home 要由使用者明講之後重跑 `install-rules`。
- 看板服務沒有多跑任何指令：通知走原本的 `fm-inbox.sh`，作答走原本的 `fm-captain-hold.sh answers`；`todo add` 與 `todo done` 是 first mate 在終端機跑的。

合併前的獨立審查找到並修掉的：`todo done` 原本會把「不在開著的 hold 清單裡」的 id 也送進作答入口，可能關掉別的決定，現在只送開著的這種項目，所以對已關的項目重跑會被拒絕並說明；重複按「做完了」時若同時清掉了別的舊紀錄，會多發一則通知；`todo add` 改寫內容後舊的狀態沒有清掉；task id `__proto__` 存不進去；已經是工作的 task 會被改成這種項目；放超過 14 天的項目會掉到「暫緩」（現在留在「要你動手」）；first mate 標成不再需要的項目不能再按「做完了」；CRLF 會留在指令裡；`topics.json` 的 `todos` 型別不對時 `order` 會整個失敗。

已知限制：只支援主 home 的項目；`claimed` 之後使用者不能自己收回（first mate 驗證沒過就會退回）；`todo done` 不要求使用者先按過「做完了」，使用者在聊天說做完了也可以用，規則要求 first mate 先驗證。

### C47　帳本大到一次讀不完時，讀取整個失敗

彙整腳本用 `tail … | head -c` 取帳本的一段。`head` 拿夠了就關掉管線，`tail` 還在寫就被 SIGPIPE 結束，`pipefail` 把這當成失敗，整次讀取沒有輸出。Linux 上要帳本比一段大很多（實測 40 MB）才碰得到，macOS 的 `tail` 在 600 KB 就碰到：first mate 在 Mac 上跑第一段的測試時發現（2026-11-17）。**修正**：取那一段的 `tail` 被中途關掉不算失敗。新增一個 8 MB 帳本的測試，在 Linux 上也會重現原本的失敗。

### C48　bash 3.2 把變數後面的中文字當成變數名稱

macOS 內建的 `/bin/bash` 是 3.2。在雙引號裡寫 `"$name：新增"` 這種「變數後面直接接非 ASCII 字元」的字串時，3.2 會把後面那個字的位元組讀成變數名稱的一部分，在 `set -u` 之下以 unbound variable 結束。`bin/fm-topic.sh` 有 18 處，多半是錯誤訊息與 `install-rules` 的輸出，所以每一段測試都早早失敗。主 first mate 第一次真的用 3.2 跑測試時發現（2026-11-17）；之前在 Mac 上的結果其實是 `PATH` 上的 bash 5.3 跑的。**修正**：這些地方一律寫成 `${name}`。Linux 上重現不了這個失敗，所以第一段多一個測試檢查三支指令裡沒有這種寫法。修正之後在 3.2 上的結果見 [handover](handover.markdown) 第 3 節。

### C49　沒標議題的排隊項目在看板上看不到

排隊中的工作只列在它的議題頁（C38）。first mate 把工作放進 backlog 卻忘了標議題時，這件事在排隊，看板上卻哪裡都找不到。使用者 2026-11-17 決定要顯示。**做法**：首頁「未分類」區的最後多一個預設摺起來的清單「沒標議題的排隊項目 N」，每一列和議題頁的排隊清單相同（task、標題、home、在等什麼）。沒有議題的 captain hold 也是排隊中的項目，但它已經有自己的卡片，不重複列。只顯示，不能在頁面上標議題。

### C50　來歷紀錄查不出原因，也看不出是誰做的

議題看起來不對勁時，使用者會請一個 agent 查發生過什麼事（使用者 2026-11-17：這個功能主要是除錯用，不是每天看的）。原本的來歷只有「什麼時候、發生什麼」：為什麼合併或拆分沒有記；是使用者在頁面上做的還是 first mate 下指令做的，要交叉比對議題檔、事件檔與稽核紀錄才看得出來；`find` 每個議題只印最近八筆。**做法**：

- `merge` 與 `split` 可以帶 `--reason <一行>`，記進那一筆來歷。不強制：還在用舊規則的 home 不帶也能跑。
- 封存的那一筆自動帶上它之前的關閉提議的原因（有的話）。
- 每一筆來歷記 `by`：`page`（看板頁面）或 `command`（socket，也就是 `fm-topic.sh`）。
- `find` 的每一行在句尾用括號寫出這兩件事，例如「（用指令；原因：太寬）」；沒有記的舊紀錄沒有括號。
- `find --all <關鍵字>`：不限議題數與筆數，時間印到秒。平常的 `find` 維持原本的上限，並提示可以加 `--all`。
- 重複的拆分（同一個來源與名稱）不管帶不帶原因都不再記一筆。
- 不記拖曳排序之類頻繁的操作：議題檔每次存檔都整個重寫。
- 規則範本升到 v6：`find` 那句提到 `--all`，`split` 那句要求 `split` 與 `merge` 都寫 `--reason`。三個範本合計約 1396 token，測試的上限調到 1450。

沒有做的：`find <議題>` 列出搬過的 task（使用者同意不做）。

### C51　轉交給 secondmate 的項目在派工前顯示成沒標議題

first mate 把項目轉交給 secondmate 時，議題標記留在主 home；secondmate 的 home 要到它派工、照共用規則標上議題之後才有標記。中間這段，看板把這個排隊中的項目當成沒有議題，C49 的清單會誤報。主 first mate 在真的 home 與遠端 home 上實測時發現（2026-11-17）。主 home 的規則本來就要求轉交的項目內文帶一行 `topic: <議題 id>`。**修正**：彙整腳本的 `queued[]` 多一個 `topic_hint`，取內文裡那一行的 id；排隊中的項目沒有標記時，用它決定議題（一樣走合併表，議題要是已確認或已封存）。有標記時以標記為準。只用在排隊中的項目，已經派工的照舊只看標記。

### C52　新議題等使用者確認才進佇列

first mate 用 `propose` 開的議題停在提議中，要等使用者在頁面上或用 `confirm` 確認才進佇列，規則也叫 first mate 等確認之後才 `tag`。
使用者 2026-11-18 決定：新議題不等決定，直接接在優先順序佇列的最後；佇列預設是中間的「一般」，只有使用者說了或明顯指出別的佇列時才放別處；而且要由看板的設計保證，不能靠 first mate 記得規則。
**做法**：

- `propose` 與 `confirm` 換成 `create <名稱> --goal <一行> [--id <id>] [--queue high|normal|later]`：服務建立一個已確認的議題，排在佇列最後。
  沒有 `--queue` 就是 `normal`；看板不從名稱或目標推斷佇列。
  沒封存的議題裡已有名稱與目標都相同的就是同一個議題，重做只印它的 id 與所在的佇列，不建第二個、不搬位置，帶了別的 `--queue` 也一樣。
- 提議中的狀態整個拿掉：socket 的 `propose`、`confirm`，瀏覽器的 `POST /api/topics/confirm`，頁面未分類區的提議卡（確認、改選佇列、「不採用」），議題頁的「提議中」與「不採用」，`topics.json` 的 `suggested_queue` 與 `proposed_by`，以及頁面確認議題時給 first mate 的通知（C44）。
  `split` 與 `reopen` 本來就直接放進佇列，不受影響；頁面不能建立議題，所以沒有別的地方會產生提議。
  `status` 欄位留著、一律寫 `confirmed`，退回舊版時舊程式照樣讀得懂。
- 還在跑的看板裡可能已經有提議中的議題。新版的服務啟動時把它們照建立時間排到提議時的佇列（`suggested_queue`，沒有就是一般）最後，立刻寫回 `topics.json`，每一個記一筆 `topic.confirmed` 系統紀錄，並送一則 note 給主 first mate（它可能還在等確認）。
  封存檔裡被「不採用」的提議只把狀態改成 `confirmed`，仍然留在封存。
  不用手動做什麼：看板在下一個議題指令發現程式的 commit 變了就換成新版（contracts 第 11.3 節），換的那一次就完成；之後的啟動什麼都不改。
  議題、`merged` 表、來歷與各 home 的標記檔都不動，標到提議的 task 之後就歸在那個議題底下。
- `fm-topic.sh` 不經服務的指令（`tag`、`list`、`order`）把 `topics` 裡的每一個議題都當成看板上的議題，所以還沒換到新版服務之前，舊的提議也可以 `tag`；`list` 把它列成不在佇列裡的議題。
- `propose`、`confirm` 回用法錯（exit 2），訊息指向 `create`：真的 home 在重跑 `install-rules` 之前，規則還是 v6，會叫 first mate 跑 `propose`。
- 主 home 規則範本升到 v7：那一句改成「沒有合適的就跑 `create` 建一個再 `tag`；我指定佇列才加 `--queue`」，只在我明講時才跑的清單拿掉 `confirm`。
  三個範本合計仍是約 1445 token，上限 1450 不變。
  真的 home 要由使用者明講之後重跑 `install-rules`。

### C53　未分類區列出不是工作的紀錄與已經結束的工作

使用者 2026-11-18 看到未分類區有六項，問這些是什麼、為什麼還在等歸併。
四項是已經結束的工作，標記寫的是自己的 task id，看板上沒有那個議題：是 secondmate 在自己的 home 裡 `tag` 的，那裡當時只檢查 id 的格式（後來也檢查了，見這一條做法的最後一點）。
另外兩項根本不是工作：一個退役的 secondmate（主 home 帳本裡 task 是 mate 自己的 id、派工的 `kind` 是 secondmate），和遠端 secondmate 的回報通道 `parent-replies`（上游把遠端 home 的 `state/parent-replies.status` 當成回報通道，帳本照樣把它記成狀態行）。
看板原本把 home 已經沒有、帳本裡有事件的每一個 (home, task) 都列成已結束的 agent，所以兩種都進了未分類區。
還在跑的 secondmate 自己的 `needs-decision` 行也會被當成 worker 提問。
**做法**（已結束的部分由主 first mate 2026-11-18 依這裡的證據定為選項 B，隨 PR 一起審）：

- 什麼算 agent 寫在 [contracts](contracts.markdown) 第 1 節：home 已經沒有的 task，帳本要記過它的 worker 生命週期，而且最近一次派工不是 secondmate。
  判斷用的是帳本事件的種類與派工的 `kind`，不是名單。
  它只會漏掉有確切證據不是工作的紀錄：home 還有紀錄的 task 照舊列出，排隊中的項目來自 backlog，都不受影響。
  剩下的缺口：帳本關著時派出、之後沒有經過收掉就從 home 消失的 task，只有狀態行，會被當成不是工作；它的事件仍在更新裡。
  反過來，帳本開之前派出的 secondmate 退役後只有收掉那一筆，會被當成工作而顯示出來。
- 不是工作的紀錄不列為 agent，哪裡都不列（未分類區、議題頁的關聯 agent、議題卡的計數）。
  它們的帳本事件、標記檔、看板的事件檔都不動；事件仍在 `/api/state` 的更新裡，有標記的照標記顯示在那個議題的更新區。
- `kind` 是 secondmate 的 task 的 `needs-decision` 行不算 worker 提問；它轉達的 captain hold 本來就以那個 home 的待決事項出現。
- 未分類區只放還需要一個議題的東西；已經結束、沒有有效標記的 agent 與它們的摘要，摺在最後的「已結束、沒標議題 N」，預設收合，仍可「歸併到…」（[stage-5-browser](stage-5-browser.markdown)）。
  沒有選「整個拿掉」：沒有議題的更新在頁面上哪裡都看不到，歸併是唯一把來歷放回議題的地方；而且標記寫錯的工作一結束就看不到，這次的四項就是那個樣子。
- 已經在跑的看板：不用手動做什麼。
  看板在下一個議題指令發現程式的 commit 變了就換成新版（contracts 第 11.3 節）；看板狀態每次都從事件檔與各 home 的標記重算，所以換上之後立刻照新規則顯示，沒有要搬的資料。
  標在不是工作的紀錄上的標記留在檔裡，只影響那些事件歸在哪個議題的更新區。
- 標記寫了不存在的議題：主 home 的 `tag` 本來就擋；`--in-home <id> tag` 改成先在主 home 檢查，再寫進 secondmate 的 home。
  secondmate 自己跑的 `tag` 與經 `fm-on.sh` 跑的 `tag` 讀不到主 home 的議題檔，仍只檢查格式；這種項目在頁面上寫「標記的議題不存在」，與「沒有標記」分開。
  要在那裡也擋下，需要讓 secondmate 讀得到主 home 的議題清單，另案處理。
  後來已修：secondmate 的 `tag` 照 `fm-dispatch-plan.sh order` 讀的那一份主 home 議題清單檢查，讀不到時照寫並說沒有檢查；`tag <新 id> --from <舊 id>` 沿用的議題也照同一套檢查（[fm-board adapter](../../fm-board/spec/adapter.markdown) 第 3.4 節）。

### C54　「要你動手」的卡片把說明當成指令，沒有指令時也分不出來

使用者 2026-11-18 看到卡片有時根本沒有要複製的字，卻還是有「複製指令」按鈕，要一個更通用的設計。
`todo add` 原本把 stdin 第一行之後的全部當成一個指令：真的 home 上 `nas-2fa` 的第二行是一句說明（只在你人在電腦前時做。），卡片把它當成指令讓人複製；`router-port-check` 根本沒有指令要跑，格式卻沒辦法說「沒有指令」或「這是說明」。
**做法**：

- 一個項目有要做什麼（一行，必填）、說明（可不填）與零到多個指令。
  每個指令自己一塊、自己一個「複製指令」按鈕，只複製那一個指令；說明是一般文字，沒有按鈕；沒有指令的項目沒有指令框，也沒有按鈕。
- 輸入改成 `todo add <task-id> <標題> --topic <議題 id> --do <一行> [--note <說明>] [--cmd <指令>]…`，每一部分是自己的參數，不從行的樣子猜。
  多行的指令（here-document、行尾的 `\`）整段放進同一個 `--cmd`，例如 `--cmd "$(cat <<'EOF' … EOF)"`。
  沒有選 stdin 加標籤行的寫法：標籤寫在內容裡，here-document 裡剛好以標籤開頭的一行會被讀成新的一段，沒辦法拒絕。
- 拒絕、印出正確用法的（exit 2）：舊的 `-`（stdin）寫法；沒有 `--do`、兩個 `--do`、`--do` 有好幾行；兩個 `--note`；空的 `--do`、`--note`、`--cmd`；不認得的參數。
  舊的寫法沒辦法照原意保留：第一行之後哪些是說明、哪些是指令，只有寫的人知道，所以一律拒絕，不重新解讀。
  還沒重跑 `install-rules` 的 home 照 v7 的規則跑 `-`，會看到新的用法。
- hold 的原因第一行之後每一行都帶標籤（`說明：`、`指令：`、`續：`，[contracts](contracts.markdown) 第 1 節）。
  分辨新舊紀錄靠的就是這一點：有任何一行沒有標籤，就是之前寫的，照以前顯示（第一行之後全部當成一個指令）。
  所以 `router-port-check` 這種只有一行的舊紀錄沒有指令框，`nas-2fa` 那句說明仍是一個指令框；要分開就照新的寫法重跑 `todo add`。
  舊紀錄不用手動處理，也不改寫。
  做不到的：舊紀錄第一行之後的每一行剛好都以這三個標籤之一開頭時，會被當成新紀錄讀；標籤寫在內容裡，這是分不出來的。
  舊的 `todo add` 從來不寫標籤，只有手寫的原因才可能這樣。
- 已經在跑的看板：`todo add` 寫入之前先確定服務跑的是現在的程式（和 `open` 一樣，程式版本不同就換掉），所以舊程式不會把帶標籤的文字當成一個指令顯示。
  因此 `todo add` 需要看板服務；服務起不來時什麼都不寫（exit 69）。
  在換版之前就開著的分頁跑的是舊的頁面程式，它讀不到新的欄位，每一張「要你動手」卡片都會多一個空的指令框和一個沒有東西可複製的按鈕，連只有一行的項目也是；重新整理一次就好。
  沒有為舊分頁多送舊的欄位：那是只為了過渡而留的第二條路。
- 項目上的狀態（做完了、驗證沒過、不再需要）記在 `topics.json` 的 `todos`，鍵是 task id，這次沒有改；舊紀錄與新紀錄都照原樣保留。
- 主 home 規則範本升到 v8：`todo add` 那一句改成新的參數，「（看板會通知你）」拿掉（通知本身會說要跑什麼）。
  三個範本合計約 1442 token，上限 1450 不變。
  真的 home 要由使用者明講之後重跑 `install-rules`。

### C55　議題卡上的「移到…」選單

使用者 2026-11-18：佇列裡的議題卡不需要移到別的佇列的下拉選單，用拖的就好。
這個選單是 5-1 定下的鍵盤可用的後備（[stage-5-browser](stage-5-browser.markdown)），可以把卡片放到三個佇列任一個的最前或最後。
**做法**：

- 卡片上的選單整個拿掉，連同它的處理函式與頁面上只有它用到的回饋分支。
  樣式 `select.auto` 留著，「歸併到…」與「併入其他議題…」的選單還在用。
- 選單的每一種移法都有對應的拖法，`stage-5-page.sh` 逐一用拖的驗過。
  拖到一張卡的上半部放在它前面，所以拖到第一張卡的上半部就是最前；拖到最後一張卡的下半部或放在佇列上卡片以外的地方就是最後；空的佇列放在佇列上。
  三個佇列都驗了最前與最後，包括拖進與拖出「待辦」、拖進空的佇列、同一個佇列裡換位置。
- 服務端不動：`POST /api/topics/move` 仍然收 `first: true`，和 `fm-topic.sh move --first` 走同一個函式；頁面不再送它。
- 拿掉之後頁面上沒有鍵盤可用的移法，原生拖放不能用的瀏覽器也沒有後備（Chrome 還沒驗，[handover](handover.markdown) 第 3 節）。
  這兩種情況改用 `bin/fm-topic.sh move <id> <佇列> [--before <id> | --first]`。

### C56　看板的指令不再用 first mate 的函式庫（B1）

使用者對看板與 first mate 要分開到什麼程度選了 B：看板是使用者派工的方式和 agent 之間的轉接層，另一頭可以是任何 agent，看板的後端也不能依賴 first mate。
這是分成四個 PR 做的第一個：指令分開、轉接指令、規則搬家；餵資料與頁面動作的契約、看板自己存「要你動手」的項目、以 aggregator 自己的名字接上，是之後的三個。
**做法**：

- `bin/fm-topic.sh` 只留看板自己的子命令，只 source `fm-topic-lib.sh`；它不 source 任何 first mate 的函式庫。
- 讀寫 first mate 檔的子命令搬到 first mate 這一側：`tag`、`setup`、帶 task 的 `split`、`--in-home`、`install-rules` 與 `status` 的規則那一行到 `bin/fm-board.sh`（`rules`），`order` 原樣搬到 `bin/fm-dispatch-plan.sh`；規則範本與它們的測試到 `fm-board/`（[adapter](../../fm-board/spec/adapter.markdown)）。
- 舊的寫法回 2，一行指出新的指令；不轉送，也沒有第二條路。
- 原本擋 secondmate home 的檢查讀的是 first mate 的標記檔，換成看板自己的：除了 `open`，沒有 `state/topic-board/token` 的 home 一律拒絕。
  全新的 home 要先 `open` 才能 `create`；`open` 在 secondmate 的 home 不再被拒絕，這一點留作已知限制（handover 第 4 節）。
- 看板服務的白名單 W5、W7、W8、W9 改跑 `fm-board.sh`；帳本未開的提示也改成 `fm-board.sh setup`。
  缺編譯結果時的錯誤不再叫人跑 `/updatefirstmate`。
- `todo add` 與 `todo done` 在看板自己存這些項目之前（B3）仍執行四個 first mate 的指令，只執行、不 source。
- 主 home 規則範本升到 v9、共用的升到 v3：指令名稱換成新的，`order` 那一句多一句「看板通知議題可派時也重新評估」。
  為了留在 1450 token 的上限內（約 1445），拿掉了 `split` 那一句的「中途失敗就原樣再跑一次」（指令失敗時自己會這樣說）、第一行的「fork 裡的」，與兩處 `bin/`。
  真的 home 要由使用者明講之後在主 home 重跑 `bin/fm-board.sh install-rules`。
- 新的第七段從只有看板自己的檔的副本跑看板：乾淨的環境、只有系統目錄的 `PATH`、每支其他 first mate 腳本的絆線，以及升級時跑著的看板不需要任何手動步驟。

### C57　看板的執行期名稱改成 myshape

使用者對看板的執行期名稱選了 C：看板自己擁有的名字一律改成 `myshape`，之後看板搬到自己的 repository（`guybeju/myshape`）時就是最後的名字。
這一條在 B1 之後、B2 之前，單獨一個 PR。
**做法**：

- 改名的規則：看板自己的名字改成 `myshape`；first mate 自己的名字不改（`fm-board.sh`、`fm-board-lib.sh`、`fm-board/`、`fm-dispatch-plan.sh`、`dispatch-plan/`、`state/fm-board/`、讀取腳本 `fm-topic-board-read.sh`、開 session 的 `fm-topic-session-start.sh`）；領域的詞（議題、待辦、`data/topics.json`、`data/<task>/topic`、`topic:` 那一行、`--topic`、`topic.*` 事件、頁面標題「議題看板」）與內部的識別字（`tb_`、`tb-`）不改；已經寫進紀錄的字串照原樣留著，除非程式還會比對它。
- 對照表（左邊是改名前）：

  | 改名前 | 改名後 |
  | --- | --- |
  | `topic-board/` | `myshape/` |
  | `bin/fm-topic.sh`、`bin/fm-topic-lib.sh` | `bin/myshape.sh`、`bin/myshape-lib.sh` |
  | 套件 `firstmate-topic-board` | `myshape` |
  | `state/topic-board/`、`data/topic-board/` | `state/myshape/`、`data/myshape/` |
  | `config/topic-board-port` | `config/myshape-port` |
  | `FM_TOPIC_BOARD_TEST`、`FM_TOPIC_BOARD_<X>_MS` | `MYSHAPE_TEST`、`MYSHAPE_<X>_MS` |
  | 頁面的 sessionStorage `topic-board-token` | `myshape-token` |
  | `--source topic-board`（「Captain answered this call through topic-board.」） | `--source myshape`；舊紀錄照原樣留著 |
  | 規則標記 `<!-- topic-board:begin` 與 `<!-- topic-board:end -->`（主 v9、共用 v3） | `<!-- myshape:begin` 與 `<!-- myshape:end -->`（主 v10、共用 v4） |
  | 看板自己下的 hold 的開頭 `topic-board：` | `看板佇列：`（沒有產品名稱，之後再改名也不用動） |
  | `state/topic-board/rules-backup/` | `state/fm-board/rules-backup/`（B1 起新的備份已經放這裡） |

- 舊的名字不讀：有看板資料的 home 更新到這一版之後，只要還有改名前的路徑而新名字不在，看板的每個子命令都回 69，指向 `bin/fm-board.sh migrate-myshape`，排在「先跑 open」那一層檢查之前。
  `migrate-myshape` 是 first mate 這一側的一次性指令，停掉舊服務、搬目錄、核對校驗碼、換規則、改 hold 的開頭、清 checkout、重新打開看板；`--check` 只看不寫，`--undo` 照紀錄還原。
- 搬家期間的過渡：開 session 的那一行、留在 `bin/fm-topic.sh` 的提示（舊的六種寫法指向 `fm-board.sh` 或 `fm-dispatch-plan.sh`，其他指向 `bin/myshape.sh`）、`order` 對舊開頭的警告、安裝規則與 `rules` 認得舊標記、根目錄 `.gitignore` 的 `/topic-board/`。
  每個 home 都搬完之後，這些過渡的東西在拆分 repository 前的準備 PR 裡一起拿掉。

### C58　看板的改動可以不留紀錄

使用者 2026-11-20：`archer-openwrt` 議題頁看不到任何一張卡被開、被回答的痕跡；可追蹤是這個設計重要的指標，要看板的設計強制存下紀錄。
查到的（設計報告 `todo-history-trace-design` 第 1 節，在 B3 之後重新盤點）：一個改動可以不帶紀錄就回來（「先不關」、`todo adopt-done` 清掉的舊狀態、啟動時確認的封存提議、第一次啟動帶過來的狀態都沒有紀錄）；改動先存檔、紀錄後寫，中間當掉或寫不進去就只有改動；存下的紀錄在整個 fleet 寫滿 2000 筆更新之後從頁面上掉出去。
使用者選了分兩步：B3 先把「要你動手」每一步記下來（guybeju/firstmate#61），這一條是第二步，在 B4 之前。
**做法**：

- 型別：改動的結果一定帶至少一筆紀錄（`records.ts`、`topics.ts`、`todos.ts`），不帶就編譯不過；說「沒有改」的結果交回的狀態要和原本一樣，不然看板直接報錯。
- 只有一個寫狀態檔的地方：`store.ts` 的 `commitChange`。每個改動經一個檔存（議題是 `topics.json`，要你動手是 `todos.json`），紀錄和改動放在那個檔的 `outbox`、同一次改名存下，再追加到 `events.jsonl` 並 fsync；之前沒寫進去的紀錄先補寫，補不進去就拒絕這次改動；啟動時補寫 `events.jsonl` 還沒有的。紀錄帶 `rid` 去重，帶 `by`（`captain`、`aggregator`、`board`）與 `label`（[contracts](contracts.markdown) 第 3.3 節）。
- 改動看板的操作都在 `ops.ts` 的一張表裡，socket 與頁面都只經它；頁面寫入送到之後的紀錄由一張涵蓋每一種寫入的對照表決定，作答時待決事項已在別處結束寫 `hold.closed`。
- 頁面：看板保留每一筆系統紀錄，帳本事件每個議題留最新 500 筆；議題頁的「要你動手」下有摺起來的「已關 N」，每一個關掉的項目一行，打開是它的每一步；帳本與摘要超過 200 筆的摺進「更早的更新 N」；用指令做的歸併從標記檔算出一行「歸到「X」（first mate 用指令）」。
- 防呆：`ops.test.ts` 把表裡每個操作跑一次、沒有紀錄就失敗，新操作沒有測試資料就編譯不過；`storage.test.ts` 逐列測當掉的各種時間點；`check-state-writers.sh` 檢查只有 `commitChange` 寫狀態檔；`stage-1-topic.sh` 檢查 `myshape.sh` 的每個寫入都交給看板；`stage-5-http.sh` 把每個 socket 操作與頁面路由各送一次，核對紀錄。
- 不在這一條：待決事項從讀取資料記下的開與關（`hold.opened`、`closed_holds`）、`fm-captain-hold.sh` 與讀取契約的修改、補記修好之前已經關掉的項目（使用者選了不補），各是之後的工作。
- 回不去的：舊版程式存檔時丟掉 `outbox`，只有最後一次改動的紀錄剛好也沒寫進 `events.jsonl` 時才會少一筆；已經寫進去的紀錄舊版照樣當文字顯示。

### C59　在頁面之外開、關的待決事項沒有留下紀錄

使用者 2026-11-21：`archer-openwrt` 議題頁還是看不到任何一張卡被開、被回答的痕跡；可追蹤是重要的指標，要看板的設計強制存下紀錄。
C58 之後看板只記得在頁面上答的；在聊天裡答、first mate 自己開或收的待決事項，看板只在讀到的 `holds[]` 裡看到它出現或不見。
使用者在三個做法裡選了 C（設計報告 `todo-history-trace-design` 第 2.7 節，A、B、C 一個疊一個），並接受多一個要跟上游合併的例外；修好之前已經關掉的不補記（選了 B）。
**做法**：

- 讀取腳本多報 `holds[].hold_set`、`closed_holds[]` 與 `closed_cursor`（[contracts](contracts.markdown) 第 4 節的 C12、C13）；`closed_holds[]` 讀 backlog 裡每一筆的 Resolution 紀錄，加上游標之後搬進封存的。
- `bin/fm-captain-hold.sh` 每次 hold、作答、放行在 `state/captain-hold-events.jsonl` 寫一行確切的時間（contracts 第 2 節的第三個例外）。
- 看板讀到新的 hold 寫 `hold.opened`、讀到新的已關待決事項寫 `hold.closed`，經 `commitChange` 存，帶 `key` 只寫一次；`data/myshape/decisions.json` 記每個 home 上一次看到的，第一次讀到一個 home 時什麼都不記（第 3.3、3.7 節）。
- 一個待決事項一筆開啟、一筆關閉：在看板作答的，關閉是看板送到時寫的 `hold.answered`，讀取資料裡 `source` 是 `myshape` 的那一筆不另寫；那個作答還在送出時先等，看板沒有它的紀錄時照一般的關閉寫。
- 防呆：`decisions.test.ts`、`stage-1-feed.sh` 的 `test_closed_decisions`、`stage-5-http.sh` 的 `test_decisions_open_and_close_once`、`stage-7-upgrade.sh` 的從前一版升上來與退回去、`check-state-writers.sh` 檢查 `decisions.json` 只有 `decisions.ts` 寫、紀錄只經 `saveRecords`。
- 還看不到的列在 [handover](handover.markdown) 第 4 節。

### C60　aggregator 用自己的名字接上看板（B4）

看板執行的程式寫死成 `bin/fm-board.sh`，別的 aggregator 只能冒用這個名字；設計報告 `board-interface-design` 的 B4。
使用者在兩個決定裡選了：B，看板執行設定檔登記的程式並在頁面上確認，照 security 的五個條件做；`carry` 留一份釘住版本的看板程式在現在的路徑（拆 repository 之後）。
**做法**（[contracts](contracts.markdown) 第 3、7、8 節）：

- 設定檔 `config/myshape-aggregator.json` 只寫名稱與兩個路徑，`feed`、`deliver` 由看板加上；陣列、參數、多的鍵都不能用。
- 不用確認的只有 code root 的 `bin/` 底下、git 追蹤而且和 HEAD 相同的程式，由 `bin/myshape.sh` 每次啟動或換掉服務時用 git 查好交給服務；這是和今天一樣的門檻，不是「審過」。
- 其他程式要在頁面上兩步確認，確認綁程式與設定檔內容的 SHA-256，每次執行前重算；確認紀錄 `data/myshape/confirmations.json` 只由頁面的確認寫，經 `commitChange`，帶 `program.confirmed`。
- 每支程式都要是一般檔、可執行、不是符號連結、擁有者是執行看板的帳號、別的帳號不能寫；群組能寫只有不用確認的可以，要確認的一律拒絕並寫出檔名與權限。
- 程式只拿到 `MYSHAPE_HOME`、`PATH`（只留絕對路徑）、`HOME`、`LANG`、`TMPDIR`；名稱固定，值是啟動看板的人給的。
- 寫入在 deliver 的程式不能執行時等著，在啟動、確認 deliver 的程式、每次讀好根 home 之後、與任何新寫入之前依序放行，每次放行存一筆 `writes.released`。
- 看板改版之前（B2）的稽核紀錄不再換算：讀到就略過，不接著送、不顯示。
- first mate 這一側：一個函式寫設定檔，`fm-board.sh setup`、新的 `bind`、`tag`、`split`、`adopt` 與 session start 都經它；後四個只在用看板的 home 少了它時寫並印一行，session start 另換掉沒有設定檔就啟動的看板（使用者在更新的空檔上選了 D）。看板自己跑的 `feed`、`deliver` 不寫；路徑上已經有的檔不換掉，所以放一個空檔就是一直不接的做法。
- 防呆：`binding.test.ts`、`commands.test.ts`、`sending.test.ts`、`ops.test.ts` 的 `program-confirm`、`check-state-writers.sh` 的 `confirmations.json`、`stage-5-http.sh` 的確認路由、`stage-7-aggregator.sh` 的 AT9、`stage-7-upgrade.sh` 的 B3 到 B4、`fm-board/test/stage-4-binding.sh`。
- `FM_ROOT_OVERRIDE` 的實體路徑不是 `bin/myshape.sh` 自己的位置，或進不去、解析不出來時，沒有程式不用確認（B4 之後補上，security 的建議）；防呆是 `stage-7-aggregator.sh` 的 `test_bind_an_override_keeps_the_exemption_only_for_the_own_location`。
- session start 每次替 home 寫了設定檔都印 `看板服務：已接上 firstmate，換上新的看板`，看板原本沒在跑、沒有回應或啟動失敗時也印（B4 之後補上，D 的第三個條件）；防呆是 `fm-board/test/stage-4-binding.sh`。
- 不在這一條：拆 repository。

### C61　已關的待決事項、沒有議題的已關項目、更新空檔的開啟

C58、C59 合併時留下的三個後續（guybeju/firstmate#63、guybeju/firstmate#64 的 PR 說明），使用者 2026-11-22 各選了 A：

- 議題頁：已關的待決事項摺進「待決」最後的「已關 N」，和「要你動手」的一樣；紀錄不變，照樣也在「更新」裡（[stage-5-browser](stage-5-browser.markdown)）。關了的是有 `hold.answered` 或 `hold.closed` 紀錄的；同一個待決事項的兩筆關閉（頁面的「已在別處結束」與讀取資料的真正關閉）算一個，關閉之後的新 `hold.opened` 是下一輪。
- 首頁：沒有議題、已關的要你動手項目放在「要你動手」下面的「沒有議題」，摺成「已關 N」，沒有時整段不顯示。放的位置使用者選了 C（一段叫「沒有議題」的），沒有選放進「要你動手」或「未分類」。
- 讀取程式的 `code_commit` 換了不再重新開始：看板接著上一次成功讀取時記下的比，開著的 hold 這一次只以 task 認，而且只有 `hold_set` 不早於 `decisions.json` 記下的 `seen_at` 的才寫開啟，所以更新前後的空檔裡開的待決事項有開啟，之前就開著的、只是新的讀取程式才報出來的（guybeju/firstmate#68 之後主 home 的 `動手：` hold）都不寫（[contracts](contracts.markdown) 第 3.3、3.7 節）。照舊不寫開啟的：同一個 task 在空檔裡關掉又重新 hold 的新的一輪；`hold_set` 不是確切時間的；換上這一版的那一次（較舊的看板沒記下 `seen_at`）。
- 都只改顯示與讀取的比對：沒有新的操作、不改存的資料與 `commitChange`。
- 防呆：`view.test.ts` 的 closed decisions、`decisions.test.ts` 的 across a change of the reader's code、`poller.test.ts`（換程式時失敗的讀取不交出去）、`stage-5-page.mjs`（兩個摺疊）、`stage-7-upgrade.sh` 從 `cbe6e42a` 升上來的那一步。

### C62　卡停在沒有人負責的狀態，只靠 agent 發現

使用者 2026-11-27：「每一張卡要有正式的狀態機，不要讓 agent 的能力決定這件事」。議題、排隊中停著的項目、待決事項可以停在沒有人負責的狀態：沒有工作的議題沒有任何狀態、停著沒有日期的項目沒有期限、`aged` 的待決事項掉出一次一個的佇列再也輪不到、不認得的 `hold_bucket` 讓待決事項整張不見、狀態不認得的要你動手被略過；之前的修補（wait relay、規則）都要 agent 那一側先發現。
使用者在設計報告 `board-card-state-machine-design` 的五個決定都選了：1 A（混合：看板存的卡用存下來的狀態機，讀來的卡從資料推導，期限到了放到使用者的一次一個佇列）、2 A（期限照逐種的表，而且要能在設定裡調）、3 A（「高」「一般」裡沒有工作的議題有期限，待辦的不計時）、4 A（一條佇列：待決事項、提議關閉、沒人處理的議題、沒人接）、5 B（按了做完了沒驗證的項目，使用者不能自己關，逾期併進沒人接）。另外使用者定了看板從不提議關閉：沒有工作的議題逾期是一張「沒人處理的議題」，不是提議關閉。
**做法**（[lifecycle](lifecycle.markdown)）：

- 每種卡的狀態是一張規則表（`lifecycle.ts` 的 `LIFECYCLE`），每個狀態有負責人，aggregator 負責的有期限，少一個編譯不過；讀來的卡每次從資料推導，讀不懂的有自己的狀態，不消失。
- 期限是使用者的設定，存在 `data/myshape/lifecycle.json`，頁面的「期限設定」調；第一次看到卡在計時的狀態時記下時間，重啟不歸零；讀不好的 home 的卡不交給使用者。
- 逾期的卡只放到使用者面前，按鈕都是看板既有的操作（封存、移動）或只改看板自己的檔（先不關、延到）；看板不派工、不答、不關、不提議關閉。
- 要你動手的每個操作只能從表上的狀態出發；不在任何佇列的議題啟動時放回「一般」。
- 防呆：`lifecycle.test.ts`（每種卡的規則、計時、交給使用者、一條佇列、轉移、設定，與固定種子的不變式性質測試）、`stalls.test.ts`、`ops.test.ts`、`storage.test.ts`、`view.test.ts`、`decisions.test.ts` 的 `hold.vanished`、`check-state-writers.sh` 認得 `lifecycle.json`、`stage-5-http.sh` 的新路由。
- 第二步：提醒期限一到看板提醒 aggregator 一次（`stall.nudge`，同一次判斷到期的合成一則、固定的 id、提醒過了記在計時上）；「沒人接」卡上的〔請 <aggregator> 處理〕（N3，一張卡一次，期限設定的 N3 之後退回，預設 1 天，沒有提醒）與沒有議題成員的歸併選單（送 `tag`）；讀取契約的 `queued[].hold_until` 與 `turn`（Q6 延到某天、Q1 排到就做、Q9 讀不懂，[contracts](contracts.markdown) C14），first mate 的 `turn` 是 hold kind `load`，claude-agg 的是「等空位」；沒有人看頁面時每 15 分鐘（遠端 60 分鐘）讀一次，過期門檻是間隔的兩倍；規則範本 v14 一句「收到看板的提醒時」。
- D8 改成送達之後才開始的一次好讀取仍看到待決事項才算：送達時在途的讀取（或送達時併進的那一次）可能早於答案，提醒又是立刻的，第一步的寫法會誤報。
- 防呆（第二步）：`report.test.ts` 的新欄位、`lifecycle.test.ts` 的 Q6／Q9／`turn` 與提醒、`stalls.test.ts` 的 N3 與兩種固定句子、`ops.test.ts` 的〔請 <aggregator> 處理〕、`poller.test.ts` 的慢讀（假時間）與過期門檻、`writes.test.ts` 的送達時間；`stage-7-aggregator.sh` 的 `test_plain_lifecycle_fields`、`stage-2-deliver.sh` 的 `test_lifecycle_notices_are_notes`、`stage-1-feed.sh` 的新欄位。
- 不在這一條（下一個 PR）：同步進 `carry`。

### C63　要使用者決定的卡全部同時顯示

使用者 2026-11-28：「一次只問一件」只管聊天，不管看板上的卡：卡要全部顯示。之前 first mate 宣告 `decisions_at_once` 1，一次提議關閉七個議題時「等你」只顯示其中一張，七張議題卡卻都標「提議關閉」，看起來像卡不見了。使用者另外說明：排列與 hashtag 篩選本來就是用來少看幾張卡的，看板不用挑；一個決定要等另一個先答時，由 aggregator 先問前一個再開下一個。
**做法**（[lifecycle](lifecycle.markdown) 第 4 節、[contracts](contracts.markdown) C10）：

- 拿掉上限：回報的 `aggregator.decisions_at_once`、看板自己的上限 1（`BOARD_CAP`）、`waits_turn`、D2「決定排隊」、頁面的「還有 N 個決定排隊，輪到時才顯示」與「決定排隊」的標記，與輪到時送的 `decision.front`。佇列的順序（`TURN_ORDER`）與卡片排列不變。
- 舊資料照讀：回報或看板存的 `aggregator.json` 裡的 `decisions_at_once` 略過；`lifecycle.json` 不曾存過 D2；寫入紀錄裡還沒送完的 `decision.front` 照存下的樣子送完。
- 防呆：`view.test.ts`（七個提議關閉與一個待決事項同時在佇列裡）、`wait.test.ts`、`cards.test.ts`、`filter.test.ts`、`lifecycle.test.ts` 的一條佇列、`report.test.ts` 與 `writes.test.ts` 的舊資料、`storage.test.ts` 的 D2 計時，與 first mate 這一側的 `stage-3-data.sh`、`stage-5-http.sh`、`stage-5-page.mjs`。

### C64　缺的摘要由看板找出來

2026-11-29 查到（`summary-step-stopped-diagnose` 的報告）：2026-11-20T15:35 之後議題頁上就沒有新的 `ready`、`landed` 摘要。寫摘要只靠 aggregator 記得：沒有事件叫它寫，缺了也沒有地方看得出來，頁面只是少了幾筆，看板也不記被拒絕的要求。架構師定的做法是讓看板自己找出缺口。
**做法**（[contracts](contracts.markdown) 第 7.1 節「缺摘要」與第 10 節、[stage-3](stage-3-data.markdown)、[stage-5](stage-5-browser.markdown) 議題頁第 4 項）：

- `task.pr_ready` 或 `task.merged` 之後 15 分鐘還沒有對應的摘要，看板交給 aggregator 一則 `summary.missing`，每個缺口一次，重啟之後也一樣；句子只說哪個 home、哪個 task、少了哪一種摘要與 PR 網址，不放指令。議題頁那一列寫「已合併（還沒有摘要）」或「PR 就緒（還沒有摘要）」，摘要來了就拿掉。
- 上線的那一刻存在 `data/myshape/summary-gaps.json`，之前的列不通知也不標；要不要補寫之前缺的摘要不由看板決定。
- 被拒絕的每一個 `summary`、`retract` 在 `service.log` 寫一行操作、home、task、kind 與原因，不放本文。
- 規則範本這一次不改：轉給 aggregator 怎麼處理這則通知的那一行，跟另一個規則範本的改動一起寫。
- 之後主 home 規則範本升到 v17 寫了那一行：寫摘要那一行的時機多了「看板說缺摘要時（照它填參數；不是我的決定）」，同一版也改了提議關閉那一行（`topic-close-propose-diagnose` 的報告）。三個範本合計 1598，上限 1600 不變，靠刪幾個多餘的字。真的 home 要由使用者明講之後重跑 `install-rules`。
- 防呆：`summary-gaps.test.ts`（等待前後、上線、home／task／種類的配對、PR 就緒後合併、同一個 PR 重新登記與換 PR、撤回、帳本欄位的檢查、通知的句子與固定 id、上線檔、拒絕的那一行）、`writes.test.ts`（重啟之後同一個 id 不再交出）、`view.test.ts` 與 `page/parts.test.ts`（頁面的標記）、`storage.test.ts`（撤回的時刻），與 first mate 這一側的 `stage-2-deliver.sh`。

### C65　讀取一下有、一下沒有的狀態重複提醒

2026-11-29 查到：從 04:30Z 起使用者的收件匣收到同一則「看板提醒」35 次，後來大約每分鐘一次，提醒的是兩個停著的 agent「狀態讀不懂」。home 的讀取給這兩個 agent 的狀態在 `paused` 與 `unknown`（source `none`）之間來回；每次回到 A6（提醒是立刻）計時重新開始，提醒的 id 雜湊了開始計時的時間，所以每次都是一則新的提醒。為什麼讀到 `unknown` 是 first mate 那一側的事，另外處理。
**做法**（[lifecycle](lifecycle.markdown) 第 1、5、6、7 節，[contracts](contracts.markdown) 第 7.1 節）：

- 每張卡的計時記下它提醒過之後離開的狀態與離開的時刻（`left`）；離開不到 2 小時（`REMIND_AGAIN_MINUTES`）又回到同一個狀態，到期只記下提醒過了，不再交出。提醒的句子、種類與 id 的算法都不變，計時與交給使用者的期限也不變。
- 沒有改 A6 的預設：`lifecycle.json` 存了完整的期限設定，改預設碰不到已經在跑的看板。
- 還留著的：中間經過不計時狀態的卡（D9 與 D1、Q9 與 Q2 等）每次回來仍會再提醒（lifecycle 第 7 節）。
- 防呆：`lifecycle.test.ts` 的「an agent read that comes and goes」（來回的重現、sig 變了照舊、留下的狀態只提醒一次、2 小時的邊界、另一個狀態照常提醒）與 `storage.test.ts`（`left` 讀回來欄位順序不變、不合法的略過）。

### C66　「要你動手」的指令全部擠在卡片最下面

使用者 2026-11-30 要求：卡片先是 `--do` 與 `--note` 的文字，再把每一個 `--cmd` 一起排在最下面；真的 home 上議題 `home-checks-on-mac` 的三張卡（`home-checks-mac-router-keys`、`home-checks-mac-start-router`、`home-checks-mac-nas-keys`）在很長的說明裡寫「第幾行是做什麼的」，下面最多九個指令。說明和它的指令要交錯排。
**做法**（[contracts](contracts.markdown) 第 1 節與第 3.6 節）：

- `todo add` 多一個 `--step <一行>`：每個 `--step` 開始一步，它後面、下一個 `--step` 之前的每個 `--cmd` 是這一步的指令；第一個 `--step` 之前的 `--cmd` 照舊是卡片本身的指令。頁面在說明與卡片本身的指令之後列出編號的步驟，每一步的說明下面緊接著它自己的指令。
- 選這個是因為它是讓一張卡有依序的步驟最小的改法：不加新的指令，舊的 `--do`、`--note`、`--cmd` 意思不變，沒有 `--step` 的 `todo add` 存的與顯示的都和以前一模一樣；順序就是命令列上的順序，不從文字的樣子猜。沒有選「`--note` 裡用記號標出指令的位置」：說明裡剛好有那個記號就分不出來，和 C54 不用標籤行的理由一樣。也沒有選「每個 `--cmd` 帶自己的說明」：沒辦法有沒有指令的一步（例如「到路由器的網頁上看一下」）。
- 限制：每一步的說明和 `--do` 一樣是一行、最多 1000 字，不能有控制字元或改變文字方向的字元；最多 50 步；整張卡的指令合計仍最多 50 個；空的 `--step` 與沒有值的 `--step` 是用法錯（exit 2）。每個指令照舊原樣保存、自己一塊、自己一個複製鈕。
- `todos.json` 只在有步驟的項目寫 `steps`，所以沒有步驟的項目存的位元組不變，舊檔照讀。重跑同一個 `todo add`（步驟的說明只差前後空白也算同一個）什麼都不改；步驟的說明、順序或指令不同就是改寫，照舊回到還沒做。
- 看板交給 aggregator 的不變：`todo.claimed`、`todo.closed` 的通知、`ref`、系統紀錄的文字都和以前一樣，不帶步驟。
- 主 home 規則範本升到 v18（使用者 2026-11-30 選的寫法）：要你動手那一行的「其他說明放 `--note`。」改成「說明放 `--note`；分步驟就每步一個 `--step <一行>`，接著它的 `--cmd`。」。三個範本合計從 1598 變成 1618，`stage-6-rules.sh` 的上限由使用者決定從 1600 放寬到 1620。真的 home 要由使用者明講之後重跑 `install-rules`；之前照 v17 寫的卡片照舊顯示。
- 防呆：`todos.test.ts`（步驟與它的指令照順序存、卡片本身的指令在前、沒有步驟的項目不寫欄位、重跑不變、不同就改寫、每一個限制、讀請求與讀檔的形狀、存了讀回來、沒有步驟的舊項目讀回來不變）、`ops.test.ts`（`todo-add` 帶 `steps`、不合格的 `steps` 是用法錯）、`view.test.ts`（步驟原樣交給頁面）、`page/parts.test.ts`（沒有步驟的卡片和以前同一棵樹、有步驟的每一步說明後面接著它自己的指令）。

### C67　首頁的佇列太擠、每個佇列自己捲動

使用者 2026-12-01 要求：「佇列」太擠、不好看，搬進一個分頁，拿掉每個佇列自己的捲軸；分頁裡三條直欄；每張卡加一個副標題；排列屬於「等你」分頁；「等你」改名「待辦」。之後決定第三個佇列在頁面上改叫「暫緩」，頁面上就不會有兩個「待辦」。

**做法**（[stage-5](stage-5-browser.markdown) 首頁的分頁、「佇列」分頁與議題卡，[卡片排列](card-sort.markdown)第 2、12 條）：

- 「佇列」在每一種寬度都是分頁（待辦、佇列、動態、更多），寬的畫面不再有左欄，分頁佔滿頁面寬度。分頁裡高、一般、暫緩是並排的三欄，一樣高，整頁一起捲動，欄裡不另外捲動；「排程」在暫緩那一欄下面，「用量」「現在」「已封存」照舊在這個分頁。
- 窄的畫面三欄疊成一欄，分段鈕照舊一次顯示一欄：分段鈕是手指拖曳換佇列的落點（[篩選中拖曳](drag-under-filter.markdown)第 8 條），三欄全部疊著時手指要拖過一整頁才換得了佇列。
- 議題卡的副標題是議題的目標（封存清單本來就顯示的那一行）：最多兩行，超過的以「…」截斷，全文在滑鼠停留的提示裡；目標是空的就沒有這一行。
- 排列的按鈕只畫一次，在「待辦」最上面，每一種寬度都一樣；選的排列照舊同時管三個佇列與「待辦」的卡。「佇列」分頁看不到按鈕，所以照建立時間排時那裡多一行說明現在的排列與要去哪裡換（firstmate 2026-12-01 定：留著，它接下以前佇列欄在按鈕旁的那一行說明）。
- 改名只改頁面與描述頁面的規格：分頁「等你」→「待辦」，第三個佇列「待辦」→「暫緩」（標題「暫緩（不自動開工）」、分段鈕、頁面上的按鈕與提示，以及只回給頁面的兩句拒絕：先不關沒選天數、同一張「沒人接」卡再按一次請處理）。存的佇列 id 還是 `later`，網址的 `tab` 值不變。看板的指令輸出、給 aggregator 的通知、紀錄的文字（例如「議題「X」移到「待辦」第 3」「離開「待辦」」）、契約與 dispatch-plan 的 hold 原因仍叫「待辦」，要另外一起改；這些紀錄與拒絕訊息顯示在議題頁的更新與頁面的提示時仍寫「待辦」（C68 把它們也改成「暫緩」）。
- 「暫緩」也是頁面上暫緩的待決事項（議題頁的「暫緩 N」、卡上的「暫緩：<原因>」）的名字，兩者現在同名。
- 防呆：`page/queues.test.ts`（三欄的順序與內容、排程只在暫緩那一欄、分段鈕與張數、沒有排列按鈕、照建立時間排時的說明、副標題有、有提示全文、空的目標沒有、提議關閉的標記）、`page/home.test.ts`（分頁的順序與名稱、「待辦」最上面是排列的按鈕與它的說明）；瀏覽器的 `stage-7-layout.mjs`、`stage-7-page.mjs` 與 `fm-board/test/stage-5-page.mjs` 改成到「佇列」分頁看三欄與拖曳、在「待辦」換排列。

### C68　頁面以外的文字仍把第三個佇列叫「待辦」

C67 之後，頁面上「待辦」是首頁第一個分頁、第三個佇列叫「暫緩」，但看板的指令輸出、通知、紀錄與 hold 原因仍把那個佇列叫「待辦」，顯示在議題頁的更新裡就和分頁同名。使用者 2026-12-01 定：全部改成「暫緩」。

**做法**：

- 看板寫的文字都從 `topics.ts` 的 `QUEUE_LABEL.later` 來（`ops.ts`、`schedules.ts`、`board-server.ts` 的「離開「暫緩」」，`lineage.ts` 不再另存一份表）；頁面不能載入 `dist/page` 以外的模組，所以 `page/state.ts` 照舊自己一份，兩份現在一樣。
- `fm-dispatch-plan.sh` 的佇列名稱與它印的 hold 原因（「看板佇列：議題 X 在暫緩」），claude-agg 的「議題在暫緩，不開新工作」，以及 README、技能說明、規格與註解。
- 不改的：佇列 id `later`、網址的 `tab` 值、存的欄位、指令名稱與旗標；首頁「待辦」分頁的文字；已經寫進紀錄與 backlog 的舊文字不改寫。`fm-dispatch-plan.sh` 只比對 hold 原因的前綴 `看板佇列：`，所以舊的「在待辦」照舊會被解除（`stage-1-order.sh` 的 `r1` 留著舊文字）。
- 規則範本「議題進待辦或封存」改成「議題進暫緩或封存」：主 home v18 → v19、共用 v5 → v6，位元組數不變，三個範本合計仍是 1618 token（上限 1620）。真的 home 要由使用者明講之後重跑 `install-rules`。
- 防呆：`ops.test.ts`、`schedules.test.ts`、`lineage.test.ts` 與 claude-agg 的測試照新的文字；Bash 的 `stage-2-topics.sh`、`stage-7-aggregator.sh`、契約 `action-notice.json`、`fm-board` 的 `stage-2-deliver.sh`、`stage-4-writes.sh`、`stage-6-rules.sh` 與 dispatch-plan 的 `stage-1-order.sh`、`stage-2-sources.sh`。

### C69　「佇列」分頁把整個左欄搬了進去

C67 把左欄搬進「佇列」分頁時，左欄的東西全部跟著進去：用量、現在、排程、已封存都在佇列旁邊，「用量」在窄的畫面上又在「更多」。使用者 2026-12-01：「佇列」分頁沒做對，把整個側欄搬進了分頁；用量要放在一直看得到的地方；排程可以是另一個分頁。

**做法**（[stage-5](stage-5-browser.markdown) 首頁的分頁、「佇列」分頁、「排程」分頁）：

- 「佇列」分頁只放三個佇列：「優先順序」、並排的三欄，與只為三欄服務的排列說明與窄的畫面上的分段鈕「高」「一般」「暫緩」（沒有「排程」鈕）。拖曳、手指長按、落點提示都不變。有排程的議題照舊存在「暫緩」，「暫緩」的標題下面寫有幾個、在「排程」分頁，按了換過去。
- 新的「排程」分頁，順序是待辦、佇列、排程、動態、更多（排程緊接著佇列，因為它的議題是「暫緩」的一部分）；fragment 是 `tab=schedules`。放排程那一行（從「更多」搬過來，不是複製）、「現在」、每一筆排程的卡。
- 「用量」只畫一次，在首頁的頁首：一行寫每一個數字與它的標記（嚴重程度的顏色、不是現在的變淡並寫「（舊）」、讀不到或舊的一組、看板沒用或略過的資料），按一下打開原本的面板。寬的畫面在「篩選」左邊；窄的畫面固定在底部分頁的正上方、最多兩行。議題頁沒有。
- 「已封存」搬到「更多」最下面，行為不變（重開放回「一般」）。「更多」放等確認的程式、hashtag 那一行、期限設定與已封存。
- 不改的：指令、程式的環境、引數、確認與 SHA-256 的綁定、存的資料；只改頁面的版面。
- 防呆：`page/queues.test.ts`（佇列分頁沒有用量、現在、排程與已封存，分段鈕只有三個，暫緩的那一行與它的按鈕、跟著篩選的筆數）、`page/frame.test.ts`（每一個分頁都只有一份用量、在頁首；議題頁沒有；排程分頁的內容只在那裡；更多的內容與重開）、`page/usage.test.ts`（那一行的每一種標記）、`page/schedules.test.ts`（排程分頁列哪些）、`page/filter.test.ts`（`tab=schedules`）、`page/home.test.ts`（五個分頁）、`page/drop.test.ts`（分段鈕只有三個佇列）；瀏覽器的 `stage-7-page.mjs`（用量在每一個分頁、打開面板、五個分頁排成一列）、`stage-7-layout.mjs`（排程設定在「排程」、用量那一行在兩種寬度的位置，`stage-7-page.sh` 給這一輪接上 stub-plain 與用量數字）與 `fm-board/test/stage-5-page.mjs`（用量在頁首、已封存在更多、現在與排程在「排程」分頁）。

### C70　延後的決定藏在「動態」

使用者 2026-12-02，附「動態」分頁「排定的」的截圖，兩個「暫緩：延到 2026-12-31」的待決事項：「這些要我決定，卻藏在『動態』分頁。給一個更好的做法。」

**做法**（[stage-5](stage-5-browser.markdown) 首頁的第 3、6、7 項與「待辦」的數字，[卡片排列](card-sort.markdown)第 13 條，[lifecycle](lifecycle.markdown) 第 2.2 節）：

- 還沒到期的決定從「動態」搬到「待辦」最下面、「沒送到」之下的「之後再決定（N）」，預設收合，開著或收著在每 5 秒重畫之後留著（`<details data-key="later-decisions">`，和其他摺疊一樣只在頁面裡）。N 是通過篩選的筆數，篩選時沒有議題的不列。沒有時整段不顯示。
- 算進去的：頁面原本就分出來的非 live 待決事項（`HoldView.live` 是 false），也就是 `dated` 而且日期還沒到（卡上「暫緩：延到 <日期>」，日期是讀來的 `hold_until`，現在也放進 `/api/state` 的每一筆 hold）；`dated` 沒有日期、`blocked`、讀不懂的分類也在這裡，因為「動態」不再有決定的卡，而它們照樣要能作答。沒有新的讀取欄位。
- 每一筆用「等你決定」同一種卡：日期在「暫緩：延到 …」、議題名稱、問題與同樣的選項按鈕；提早作答是一般的作答，送的寫入一樣。
- 照日期排，早的在上，不論排列；沒有日期的在最後。
- 日期到了（只寫日期的是那一天 00:00 UTC，帶時區的是那一刻；沒有改成看板那台機器的當地時間，另案）就是「等你決定」裡一般的卡，照那裡的排列、算進「待辦」的數字與「這個篩選之外還有」，沒有另外的標記。這兩個數字原本就只算 live 的，沒有改，加了測試釘住。
- 「動態」的「排定的」只列「暫緩」裡沒有排程的議題，最後一行寫延後的決定有幾個、在「待辦」的「之後再決定」，按了換過去；未分類區也不再畫沒有議題的延後決定。「動態」沒有任何決定的卡。
- 議題頁的「暫緩 N」照舊（那個議題自己的延後決定，摺起來），沒有改。
- 不改的：指令、程式的環境、引數、確認與 SHA-256 的綁定、存的資料、看板什麼時候交什麼給 aggregator 或船長；只改頁面的版面，`/api/state` 的 hold 多一個 `hold_until`。
- 防呆：`view.test.ts`（日期前、當天 00:00 UTC 的前一毫秒與那一刻、之後、帶時區的那一刻；不到期不算進決定佇列）、`page/wait.test.ts`（只取不到期的、照時刻排、沒有日期的在後、篩選、每一種排列都一樣）、`page/home.test.ts`（在「沒送到」之下、收合、數字、篩選、沒有時不顯示、提早作答送的和 live 的卡一樣、「待辦」的數字不算、「動態」沒有決定的卡、「排定的」那一行與按鈕）、`page/filter.test.ts`（「這個篩選之外還有」不算）；`fm-board/test/stage-5-page.mjs` 走一次：延後的決定不在「動態」、在「待辦」的「之後再決定」、打開後可以作答。

### C71　「待辦」的卡先延後

使用者 2026-12-02：「每張卡加一個延後的按鈕，1 天或 3 天。用在我現在不想回、但這件事還是要保持高優先的卡。有時同一件事開了很多張卡，只有一張要緊，我沒時間每張都回，就把它們延後。這是只有我的狀態，aggregator 不用看到。」

**做法**（[stage-5](stage-5-browser.markdown) 首頁的第 3 項「延後」與「待辦」的數字，[卡片排列](card-sort.markdown)第 14 條，[lifecycle](lifecycle.markdown) 第 4 節，[contracts](contracts.markdown) 第 3.10、6.1 節）：

- 哪些卡：「待辦」裡等船長的每一張：還沒按「做完了」的要你動手、等你決定的決定、提議關閉、看板的「沒人處理的議題」與「沒人接」。「沒送到」的寫入與「之後再決定」裡的卡沒有。
- 按鈕：卡底右邊「延後 1 天」「延後 3 天」，不顯眼，按一下就好，不用確認。正好是按下起 24 或 72 小時。
- 延後的卡列在「待辦」裡「之後再決定」正上方的「已延後（N）」：預設收合，開或收在 5 秒的重畫之後留著、不存；每一張和原來一樣可以作答，寫「<日期 時間> 回來」與「取消延後」；沒有就不顯示。
- 數字：延後中的卡不算進「待辦」的數字，也不算進「這個篩選之外還有」。時間到了自己回到原來的位置，照那裡的排列，沒有標記；頁面自己重畫，不等看板有新東西。
- 卡的身分：決定是 home、task 加問題的雜湊；要你動手是 id；提議關閉與看板的兩種卡是種類加議題。問題換了，延後就不算了；卡離開了「待辦」，下一次寫檔時拿掉。只在寫的時候丟，所以卡離開之後、下一次寫之前又以同一個身分回來（做完了被退回、提議關閉又提一次），到期之前還在「已延後」。
- 存在 `data/myshape/snoozes.json`（0600），只有 `myshape/src/snoozes.ts` 經頁面才有的 `POST /api/cards/snooze` 寫；socket 的 `card-snooze` 和 `lifecycle-settings` 一樣拒絕，token、`Host` 與 `Origin` 的檢查照舊，body 上限 64 KiB。還沒回來的卡放進頁面的 `GET /api/state`；不進 `events.jsonl`、`outbox`、讀取或寫入，從不交給 aggregator；aggregator 讀的檔（`topics.json`、`topics-archive.json`、`hashtags.json`、`schedules.json`、`todos.json`、`summaries.jsonl`、`events.jsonl`）一個都沒改。每次寫之前丟掉到期的。檔不在或讀不懂就是沒有延後，不是錯誤。
- 生命週期不變：延後中的卡照樣計時、照樣提醒、照樣交給船長。
- 議題頁不變：它的待決佇列用的是另一組卡（`queueCards`），沒有延後的按鈕。
- 不改的：指令表、程式的環境變數、引數的形狀、確認與 SHA-256 的綁定、看板什麼時候交什麼給 aggregator；規則範本不用寫延後（延後從不交給 aggregator）。
- 防呆：`snoozes.test.ts`（24、72 小時的前一毫秒、那一刻與之後；取消；再延一次；問題換了、卡不在了、到期的都丟掉；已做完的與不在的卡拒絕；body 的檢查與 512、513 字；檔不在、讀不懂、部分讀得懂；0600；沒改就不寫；寫失敗；其他檔一個位元組都沒變、`events.jsonl` 沒有多一行）、`ops.test.ts`（socket 拒絕，什麼都不改）、`api.test.ts`（路由只交給延後，400、409，GET 是 404）、`page/snooze.test.ts`、`page/wait.test.ts`、`page/filter.test.ts`、`page/cards.test.ts`、`page/home.test.ts`（每種卡都有按鈕、做完了的與「之後再決定」沒有；按下送的內容；段落的順序、收合；「回來」的時間與「取消延後」；延後的卡照樣作答；到期回來；篩選；數字）；`fm-board/test/stage-5-http.sh` 打一次路由並看 `snoozes.json`；`myshape/test/state-writers.mjs` 釘住只有 `snoozes.ts` 寫它。

### C72　確認程式藏在「更多」，等你啟用的排程只在議題頁有鈕

每一個分頁上方都寫「沒有接上 aggregator（…要先在頁面上確認才會執行）」，卻沒說在哪裡確認：確認的那段說明只在「更多」最上面，線索只有「更多」分頁鈕上的一個紅點。使用者 2026-12-02 覺得「更多」裡的確認 super confusing。
同一類的還有排程：aggregator 建的、等你按啟用的排程，在「排程」分頁的卡上標「等你按啟用」，「啟用」鈕卻只在議題頁，「排程」的分頁鈕也沒有任何標記。

**做法**（[stage-5](stage-5-browser.markdown) 首頁的分頁、「排程」分頁）：

- 確認的那段說明（兩步、遠端名稱下的「只能在 PC 上確認」）緊接在「沒有接上 aggregator」那一行下面，在頁面最上面：首頁的每一個分頁與議題頁都看得到。兩者都是說明，不是警告，沒有改成 `.banner`（[contracts](contracts.markdown) 第 7 節「頁面只顯示一行說明，不是警告」）。「更多」裡不再有它，「更多」的分頁鈕也不再有紅點。
- 「排程」的分頁鈕在有排程等你按啟用時帶一個紅色的數字（和「待辦」的同一種樣子），是沒有篩選時這個分頁列出、等你按啟用的筆數，和「待辦」的數字一樣不受篩選影響；沒有時不帶。篩選藏起來的那幾筆，「這個篩選之外還有」那一行寫「等你按啟用 K」（和它說被篩掉的要你決定、要你動手的一樣），所以數字裡的每一筆不是分頁上的卡，就在那一行裡，按那一行回到「全部」就看得到。已封存議題的排程這個分頁不列，所以也不算：封存只把排程暫停，不標成看過，算進去的話數字一直是紅的，分頁上卻沒有卡、沒有鈕可以按，和這一條要修的是同一個問題。「啟用」鈕寫的筆數照樣算它們（按一次全部一起啟用，看板的 `schedules/seen` 不分議題），所以兩個數字只在這時不同。
- 「排程」分頁上等你按啟用的卡，加上和議題頁同一個「啟用」鈕：同樣的字（多筆時寫明會一起啟用）、同樣送 `/api/schedules/seen`。
- 不改的：兩步確認、第二步的 SHA-256 與設定檔的文字、遠端名稱下拒絕確認、確認綁定的內容；「啟用」的動作與文字；看板交給 aggregator 的東西；只改頁面的版面。
- 防呆：`page/frame.test.ts`（每一個分頁與議題頁上，確認的說明緊接在「沒有接上」那一行之後、在 `main` 之前，不在任何分頁裡、沒有 `.banner`；第一步送的、第二步在同一個位置與它的全文；遠端名稱下的文字、沒有「確認…」；接上之後兩個都沒有）、`frame.test.ts` 的「排程」分頁（卡上的「啟用」、送的內容、多筆時的字，不等的卡沒有；已封存議題的排程沒有卡，「啟用」的字照樣算它；篩選中分頁鈕的數字不變、分頁只列篩選看得到的卡、其他的寫在「這個篩選之外還有」）、`page/home.test.ts`（「排程」的數字與它的提示、零時沒有、已封存議題的排程不算、「更多」沒有標記；篩選中數字不變，「這個篩選之外還有」寫被篩掉的「等你按啟用」筆數、不算已封存議題的、有時是紅的）、`page/schedules.test.ts`（等你按啟用的筆數；篩選藏起來的筆數，加上篩選中列出的，等於沒有篩選時的數字）；瀏覽器的 `stage-7-page.mjs`（接上之前，每一個分頁與議題頁上確認的說明都緊接在「沒有接上」那一行之後；遠端名稱下每一個分頁上也是；分頁裡沒有，「更多」沒有標記；`stage-7-page.sh` 的訊息照新的位置）。「排程」的數字與卡上的「啟用」只有單元測試，瀏覽器沒有跑過（見 [handover](handover.markdown) 第 3 節）。
- 2026-12-10 補：版本擁有者合併 guybeju/myshape#69 時的審查指出，有篩選時「排程」的數字可能指著篩選藏起來的卡（篩選藏起所有等你按啟用的排程時，數字是紅的，分頁上卻沒有一張卡、哪裡都沒寫它們在哪）。照「待辦」的做法改：數字照樣不受篩選影響，被篩掉的寫進「這個篩選之外還有」。

### C73　看板在原生 Windows 上起不來

2026-12-02，在 Windows 11 的 Git Bash 上跑 `bin/myshape.sh open`：Node 不能把 socket 綁在檔案路徑上（`listen EACCES … board.sock`）；過了這一關，aggregator 的程式也過不了設定檔與程式的檔案檢查（Windows 回報每個檔都是 0666、uid 0），也啟動不了（Windows 不看 shebang）。guybeju/myshape#68。

**做法**（[contracts](contracts.markdown) 第 3、6.1、7、8 節，[第二段](stage-2-service.markdown)的 client 流程、啟動的方式與服務啟動的順序）：

- `myshape.sh` 與服務之間在 Windows 上是 named pipe `\\.\pipe\myshape-board-<雜湊>`。名稱來自 `state/myshape/pipe-key`（32 位元組亂數，0600），不從 home 的路徑算；服務每次成為看板時寫一把新的、聽它命名的那一個名稱，停止時刪掉（只在檔裡還是它寫的那一把時），所以一個名稱在一次執行時被別人看到，之後也不會再被用。沒有 key 時 client 用一個沒人聽的亂數名稱。不刪 pipe、不查路徑長度。
- `health` 在 Windows 上要證明 key（`pipe-proof.ts`）：client 每次送一個新的 32 位元組亂數 `nonce`，服務在回答裡帶 `proof` = HMAC-SHA256（key 的 32 個位元組，`nonce`），client 用它算 pipe 名稱時讀的同一把 key 驗，固定時間比較，在看回答之前驗：回了任何位元組卻沒有對得上的證明（`ok:false`、不是 JSON、`{}`、`ok` 不是布林值）都不是這個 home 的看板，只有一個位元組都沒回的算沒有回應（算的是讀到的位元組，不是解出的文字）。client 與埠被佔時的新服務用同一個判定（`health-probe.ts`）與同一個傳送（`ipc.ts`）。Windows 上 `stop` 的回答不印也不當成停了，送出之後 `health` 說 pipe 上沒有人了，才印自己的「ok stop 看板服務已停止」；pipe 的 key 與名稱在 `pipe.ts`，`layout.ts` 只剩不變的路徑。名稱可以被列出、key 在看板沒經 `stop` 就結束時（登出、重開機、工作管理員）會留著，所以名稱本身不算證明。驗不過（沒有 `proof`、不是 64 個十六進位字、用別的 key 算的、答的是上一次的 `nonce`）就不是這個 home 的看板。對它和 Windows 上什麼都不回的 pipe，client 除了 `health` 什麼都不送，不印 token 與它的回答（版本擁有者定的做法 D）：`status` 只問 `health`、回報狀態；`stop` 不送，說明沒有送（驗不過的回 0，什麼都不回的回 1，叫使用者這個 home 的看板卡住的話結束那個 node 程序）；要看板的指令（`open`、`restart` 與其他會啟動看板的）照常啟動新的看板，新的 `pipe-key` 命名新的 pipe，佔著舊名稱的被留在那裡。啟動前 client 試綁設定的埠，被佔著（多半是這個 home 卡住的看板）就以 69 結束，叫使用者在工作管理員結束 pid 記在 `state/myshape/pid` 的 node 程序之後再跑一次；`pid` 檔裡的程序還活著、它記在 `port` 檔的埠和設定的不同而且還被佔著時也以 69 結束、什麼都不啟動，免得兩個看板寫同一份資料（`board-client.ts` 的 `startPastPipe`）。Windows 上對驗過的看板送 `stop` 之後，回答的變成驗不過的，印「ok stop 看板服務不再回答；…」回 0。啟動新服務之後，client 只把驗過的回答當成就緒；埠被佔時新服務的 `health` 探測也要驗過才讓位，否則寫「埠被別的程式佔用」。`open` 印的網址用設定的埠（`config.port`），不用回答裡的。Linux 與 macOS 沒有 key，不送 `nonce`、不驗（0700 目錄裡的 socket 就是證明）。
- 服務給每個連線 `REQUEST_TIMEOUT_MS`（12 秒）送完一行要求，送不完就關掉（`request-line.ts`），所以能開 pipe 的別的帳號不能一直佔著連線；每個平台都一樣，收到一行之後不再計時。
- 設定檔與程式的擁有者、權限位元檢查在 Windows 上不做（NTFS 的權限在 ACL 裡）。換成更嚴的：沒有程式不用確認，`bin/` 底下等於 HEAD 的也要在頁面上確認；程式只能是 `.exe`、`.js`、`.mjs`、`.cjs`，JavaScript 由看板自己的 `node` 執行。兩件事共用一個副檔名的定義（`binding.ts` 的 `NODE_PROGRAM`）。
- 程式的完整路徑在 Windows 上只認磁碟機代號、冒號與斜線開頭、之後沒有別的 `:` 的（`C:/…` 或 `C:\…`，`binding.ts` 的 `WINDOWS_PATH`；`:` 在那之後是 NTFS 的替代資料流，拒絕）。相對路徑接到 code root 之後也要合這個規則：code root 在網路路徑上時拒絕，不提供確認。Windows 自己的規則（`path.win32.isAbsolute`）還認 UNC（`\\host\share\…`）與目前磁碟機的根（`\agg\…`、`/opt/…`），看板都拒絕，不提供確認，原因寫「<路徑> 在 Windows 上要寫成以磁碟機代號開頭的完整路徑（例如 C:/agg/feed.mjs），或 code root 裡的相對路徑」；`C:feed.exe` 也拒絕。檢查程式、頁面確認與讀回 `confirmations.json`（`confirmations.ts` 的 `isProgramPath`）用同一個樣式，頁面說明的 `confirmReason`（`page/frame.ts`）也是。Linux 與 macOS 照舊只認 `/` 開頭。`PATH` 在 Windows 上也只留合這個規則的項目（`commands.ts` 的 `absolutePath`）。
- `PATH` 照平台的分隔字元切（Windows 是 `;`，原本一律切 `:`，把 Windows 的 `PATH` 切空了）。Windows 上 Node 另外補上 Windows 程序需要的環境變數，看板擋不掉也不擋（contracts 第 7 節「固定的環境」）。
- 服務與它執行的程式都帶 `windowsHide`，不閃主控台視窗。
- `.gitattributes` 讓每個文字檔都以 LF 取出，`check-dist.sh` 與頁面確認的 SHA-256 在 Windows 的 clone 上和 repository 的位元組相同。這之前的 clone 要重新取出一次（README）。
- 頁面與指令在 Windows 上說對的話：確認程式的第一步寫「Windows 上看板執行的每一支程式都要你確認一次才會執行。」；卡死時 client 在 Windows 上不跑 `ps`（Git Bash 的 `ps` 不支援 `-o args=`，而且 Windows 先在目前目錄找它），不回答的 pipe 照上面繞過去，這個 home 卡住的看板佔著埠時叫使用者在工作管理員結束那個 node 程序，不叫他刪 pipe 或 `pipe-key`；綁不起來寫「named pipe 綁不起來」。
- 在 Windows 上改了的（安全審查要看的就是這幾項）：
  - 執行的檔與 argv：`.js`、`.mjs`、`.cjs` 執行的是執行看板的那個 `node`（`process.execPath`），argv 是 `<程式> <參數…>`；`.exe` 照舊直接執行，argv 是 `<參數…>`；其他副檔名拒絕。頁面確認的 SHA-256 是程式那一個檔的，不是 `node` 的。
  - 不用確認的規則：沒有不用確認的程式。`myshape.sh` 照樣把查到的 `--exempt` 交給服務，Windows 上服務不用它；`bin/` 底下追蹤、等於 HEAD 的也要確認。
  - 擁有者與權限位元：設定檔與程式的「擁有者是執行看板的帳號」「別的帳號不能寫」，程式的「可執行」「群組能寫的要確認的程式拒絕」，都不查；「一般檔」「不是符號連結」、設定檔的大小上限照查。取代它們的是每一支都要確認、只收 `.exe` 與 JavaScript，與 home、checkout、程式都放在 `C:\Users\<你>\` 底下（README）。
  - 完整路徑：只認磁碟機代號開頭、沒有替代資料流的，接上 code root 之後也一樣（上面）；`PATH` 的項目同一個規則。
- 每個平台都改了的，Linux 與 macOS 也是（正常使用看不出差別）：
  - 連線 12 秒沒送完一行要求會被關掉。
  - `open` 印設定的埠，不是回答裡的埠。
  - 不是正常格式的回答（例如 `{}`）算沒有回應。
  - 埠被佔時，新服務要收到完整的回答才讓位；以前收到任何資料就讓位。
- 沒改的：Linux 與 macOS 的其他行為（`board.sock`、所有檢查、不用確認的程式、只認 `/` 開頭的完整路徑、`PATH` 的 `:`，`health` 不帶 `nonce`）；交給程式的參數（contracts 第 7 節 F、T、D 三種的參數部分與它們的檢查）、確認的兩步、確認綁程式與設定檔的 SHA-256；存的資料的格式。
- 2026-12-03 版本擁有者的審查（guybeju/myshape#68）定這幾件合併前要改：`health` 的挑戰與回應、編號從 C72 改成 C73（#69 先用了 C72）、這裡寫清楚 Windows 上改了什麼；建議的四件也一起做：README 寫明放在使用者資料夾底下、只認磁碟機代號開頭的路徑、Windows 上不跑 `ps`、連線的期限，加上 CI 的 Windows job。同一天在這個 head 上的安全審查找到：回 `ok:false` 的假 pipe 被當成卡死的看板而跳過證明（改成先驗證明），以及 code root 在網路路徑上、`PATH` 的規則、只刪自己的 key、替代資料流、測試的缺口，都在這一條裡改了。遇到證明不了的 pipe 時怎麼做，等版本擁有者定（現在 `stop` 只問 `health`、以 69 結束；`restart`、`open` 與其他指令送一次 `stop`，等約 5 秒，以 69 結束；`status` 只問 `health`，回 0）。第三輪審查又找到：回的不是 JSON、`{}` 或 `ok` 不是布林值的假 pipe 被當成沒有回應而跳過證明，`stop` 接著印了它的話並以 0 結束；改成任何位元組都要證明，Windows 上 `stop` 的回答不印也不信，只信之後的 `health`。也把只刪自己的 key 搬進 `pipe.ts`（`removeOwnPipeKey`）、`isWindows` 搬進 `files.ts`、`exchange` 與 `probeHealth` 共用 `ipc.ts`。對什麼都不回的 pipe 要不要送 `stop`，同樣等版本擁有者定（現在 `stop` 送一次、以 1 結束；`restart`、`open` 與其他指令不送，以 69 結束）。之後版本擁有者對這兩件定了做法 D：證明不了 key 與什麼都不回的 pipe，除了 `health` 什麼都不送；要看板的指令啟動新的看板，繞過它；埠被佔才以 69 結束，叫使用者結束 node 程序；`stop` 不送、說明沒有送；不再叫使用者刪 `pipe-key`（上面的做法）。
- 防呆：`pipe-proof.test.ts`（對的回答、別的 key 算的、沒有或格式不對的回答、上一次 `nonce` 的回答都不過；只對 64 個十六進位字的 `nonce` 而且有 key 時才回）、`health-probe.test.ts`（每個平台都跑：證明對的才算回答，`ok` 或 `ok:false` 沒有證明都不算，有 key 時不是 JSON、沒有換行、`{}`、`{"hello":1}`、`{"ok":"yes"}`、JSON 字串與陣列都不算，只有空的或不回的算沒有回應；沒有 key 時不是回應的算沒有回應，別的 key、別的 `nonce` 的不算，每次送新的 `nonce`、沒有 key 時不送也不驗，沒人聽、不回答、回的不是回應）、`request-line.test.ts`（什麼都不送或送不完一行的連線在期限後被關掉、收到一行之後回答可以晚於期限、太大的要求）、`binding.test.ts`（Windows 上不查擁有者與權限位元、不用確認的也要確認、只收 `.exe` 與 JavaScript、設定檔任何權限都讀、UNC 與目前磁碟機的根與 `C:feed.mjs` 拒絕、code root 在網路路徑上與替代資料流（含 `:x.exe`、`1:x.exe`）拒絕、`\\?\C:\…` 與 `\\host\share\a:b` 拿的是根路徑的原因、相對路徑接到磁碟機上的 code root 在每個平台都測；碰真的檔的幾項只在 Windows 上跑）、`confirmations.test.ts` 與 `storage.test.ts`（兩種平台的完整路徑，UNC 與根路徑不算，確認與讀回 `confirmations.json`）、`commands.test.ts`（`launchFor`、兩種平台的 `PATH`（Windows 去掉 UNC 與根路徑）、`programOptions`，與 `commandRunner` 真的跑一支 `.mjs`：Linux 經 shebang、Windows 經 `node`）、`pipe.test.ts`（pipe 的名稱、key 的輪替、刪除與暫存檔名、讀回 key、`removeOwnPipeKey` 只刪自己的那一把、`endpointOf` 的名稱與 key 同一把、Linux 上沒有 key）、`page/frame.test.ts`（確認的說明，Windows 的路徑寫 Windows 的原因，而且正好是 `WINDOWS_PATH` 認的那些）、`checkout.test.ts`（工作目錄裡的檔是 LF）；只在 Windows 跑的 `pipe.win32.test.ts`：真的服務啟動兩次、用 key 回 `nonce` 的 HMAC 而 client 的 `open` 印出設定的埠與 token；一個不知道 key 的假 pipe 在留下的 key 的名稱上，對 `health` 回 `ok`、`ok:false`、不是 JSON 的一行、`{}`、`{"ok":"yes"}` 或什麼都不回，`status` 寫「不是這個 home 的看板」（什麼都不回的寫「沒有回應」），`stop` 不送、以 0（什麼都不回的以 1）結束，`restart` 與 `open` 都啟動新的看板、以 0 結束、新的 key 與 pipe 名稱和舊的不同，都不印它的話、也不叫使用者刪 `pipe-key`，它只收到 `health`；埠被佔而舊名稱上是假 pipe 時，新服務以 1 結束、寫「埠被別的程式佔用」，`open` 與 `restart` 以 69 結束、叫使用者在工作管理員結束 pid 記在 `state/myshape/pid` 的 node 程序，不印 token，它也只收到 `health`；一個連上之後一直不回答（不關連線）的 pipe：埠空著時 `stop` 以 1 結束、`open` 與 `restart` 啟動新的看板，埠被佔著時 `open` 叫使用者結束 node 程序，它都只收到 `health`；設定的埠空著、`pid` 檔裡的程序活著而它記在 `port` 檔的另一個埠被佔著時，`open` 與 `restart` 以 69 結束、寫出那個埠、沒有新的 `pipe-key`；帶議題文字的 `create` 經過證明不了 key 的與一直不回答的 pipe 時，埠被佔著以 69 結束、不寫議題，埠空著時新的看板存下議題，舊名稱上的只收到 `health`；驗過的看板收到 `stop` 之後回答變成驗不過的，`stop` 印「看板服務不再回答」、以 0 結束。CI 的「Board on Windows」job（windows-latest）跑 `check-dist.sh`、`pipe.win32.test.ts` 與上面這些測試裡 Windows 的部分；其他單元測試與 Bash 整合測試只在 Linux 跑（第 4 節）。
- 已知、在這之前就有的缺口（每個平台都有，guybeju/myshape#75 的第二輪審查提出，不在這一條裡改）：跑著的、驗過的看板和設定不符（例如 `config/myshape-port` 改了）時，client 送 `stop`、最多等約 8 秒，它還在回答或不再回答卻沒結束也照樣啟動新的看板；新的看板綁在新的埠上，和還沒結束的舊看板寫同一份資料，舊看板之後結束時還會刪掉新看板的 `pid` 檔。之後可以改成那時以 69 結束、叫使用者結束那個 node 程序。
- 已知限制在 [handover](handover.markdown) 第 4 節與 README 的「Running the board on Windows」。

### C76　由別的週期工作跑的議題被當成沒有工作

guybeju/myshape#80（使用者 2026-12-11）：一個議題由另一個週期工作跑（例如每天的工作在週一跑每週的報告），看板把它當成待辦或暫緩。它在「高」或「一般」、沒有工作時是 T2，一小時後提醒 aggregator，之後交給船長成「沒人處理的議題」，aggregator 的規則就提議關閉它或為它派工；放在「暫緩」又看起來像不動它就不會跑。

**做法**（[contracts](contracts.markdown) 第 3.1、3.3 節，[lifecycle](lifecycle.markdown) T7，[stage-5](stage-5-browser.markdown) 的「佇列」「排程」分頁與議題頁，`bin/myshape.sh` 的 `recurring`，[AGGREGATOR](../AGGREGATOR.md) 的 Topics）：

- 議題多一個選填的 `recurring`：`run_by` 是跑它的議題或排程（`kind` 與 `id`），`cadence_text` 是選填的一行頻率，`by`、`at` 是誰、什麼時候設的。`run_by` 只收 id、看板驗證它存在，不收自由文字，所以不會寫成某個 agent 的名字。
- `myshape.sh recurring <議題> --run-by <id> [--cadence <一行>]` 設定，`--clear [--queue]` 清掉，只有 socket（aggregator）能做，頁面只顯示。每次設定、清掉與合併時搬過去各寫一筆系統紀錄（`topic.recurring_set`、`topic.recurring_cleared`、`topic.recurring_merged`）。
- 生命週期：T7 的條件從「在暫緩、有排程」改成「在暫緩、有排程或週期標記」，所以有標記的議題不計時、不提醒、不交給船長，有沒有工作都一樣。清掉之後議題放回 `--queue`（預設「一般」），照平常的規則，沒有工作就從那一刻起算 T2。
- 放的位置照排程的做法（C69）：存在「暫緩」，「暫緩」欄不畫它，列在「排程」分頁的「由別的週期工作跑」與議題頁的一行。`move` 不讓它離開暫緩、`reopen` 放回暫緩、封存時標記留著；合併時標記留在留下來的議題，會變成由自己跑的合併拒絕。
- 看板不追蹤那個工作有沒有真的跑、也不因為標記送通知（那是 guybeju/myshape#30）。跑它的議題封存了或排程刪掉了，標記照舊，頁面標出來。
- `list --json` 每一列多 `recurring`；claude-agg 不提議關閉有標記的議題；first mate 的規則範本 v20 寫了接下與結束排程、用 `recurring` 標記、不提議關閉有排程或標記的議題。
- 不改的：指令表、程式的環境變數、引數的形狀、確認與 SHA-256 的綁定。
- 防呆：`topics.test.ts`（設定、移進暫緩、同樣的標記不改、頻率的上限、清掉回到佇列與可派、封存與重開、合併的三種情況）、`ops.test.ts`（議題先於排程、照 `merged` 走、不存在、已封存、自己、用法錯誤、頁面不能送、`move` 拒絕、清掉時有排程留在暫緩、重開、合併後由自己跑的拒絕、刪掉的排程）、`storage.test.ts`（存讀、讀不懂的略過）、`view.test.ts`、`lifecycle.test.ts`（有沒有工作都是 T7、不在暫緩時照舊、清掉後 T2 從那一刻起算）、`page/queues.test.ts`、`page/schedules.test.ts`、`page/schedule-parts.test.ts`、`page/card-menu.test.ts`、`myshape/test/stage-2-topics.sh`（指令與 `list --json`）、claude-agg 的 `board-files.test.ts` 與 `intervention.test.ts`。

### C77　沒定日期的延後在卡上是「讀不懂」

aggregator 可以回報 `hold_bucket: deferred`（船長延後、沒定日期；Firstmate 的 snapshot 就用這個字），看板不認得，卡一直是「讀不懂的分類」（D9），一天後提醒並交給船長。

**做法**（[contracts](contracts.markdown) C2、[lifecycle](lifecycle.markdown) D11）：

- 看板認得 `deferred`：卡寫「暫緩：沒有定日期」，列在「之後再決定」，照常可以作答，不算在等船長，不計時。
- 它帶的 `hold_until` 不看。`dated` 沒有日期或日期讀不懂的照舊是「讀不懂」。
- 舊看板把這個字當「讀不懂」（D9），照樣可以作答。
- 防呆：`report.test.ts`、`view.test.ts`、`lifecycle.test.ts`、`fm-board/test/stage-1-read.sh`。

### C78　沒有議題的待決事項沒有人看得出來

排隊項目與 agent 沒有議題時掛「沒有議題」，待決事項沒有；它的卡也沒有地方可以歸到議題。aggregator 刻意先問船長要不要開議題時，看板也分不出來，會把它當成漏標。

**做法**（[contracts](contracts.markdown) 第 4 節、[lifecycle](lifecycle.markdown) NT、[stage-5](stage-5-browser.markdown)）：

- 沒有議題的待決事項也掛「沒有議題」，延後的（D11）也一樣。同一個 task 又是排隊項目或 agent、已經掛了的，待決事項不再掛一次。
- 回報可以多給選用的 `topic_asks{}`。有議題提問的不掛「沒有議題」，頁面在議題的位置寫「問你要不要開議題：<提議的議題>」；有議題標記時以標記為準。
- 沒有議題的待決事項卡與未分類區沒標議題的排隊項目附「歸到…」。
- 舊看板略過 `topic_asks{}`，沒有議題關卡的 fork 不給或給空的，其他照常。
- 防呆：`report.test.ts`、`view.test.ts`、`lifecycle.test.ts`、`page/home.test.ts`、`fm-board/test/stage-1-read.sh`、`stage-6-rules.sh`。

### C79　按「先不要」也會放行工作

作答之後怎麼處理只有整張卡一個設定（`on_answer`，C19）。開來放行工作的卡（`release`），按「先不要」和按「派」一樣把工作放行。

**做法**（[contracts](contracts.markdown) C79、第 7.1、8 節，[lifecycle](lifecycle.markdown) D8）：

- 回報可以替每個選項給結果（`holds[].option_results`）：`close`、`release` 或 `later:<天數>d`。按哪個選項就送哪個結果；沒有這個紀錄、對不上選項或用文字作答的，照 `on_answer`。
- `later` 送 `mode: defer` 與回來的日期 `until`。日期由服務在發確認碼時算一次，確認碼綁著它，頁面顯示的就是送出的；綁定的格式、兩步確認都不變，「答了之後的處理方式」那一欄多了天數與日期。
- 延後的作答送達後寫 `hold.deferred`，不是 `hold.answered`：待決事項還開著，不能列進「已關」。送達後讀到日期就是 D3，到期是 D1，不是 D8；沒定日期的（D11，C77）作答延後後照讀到的走。
- Firstmate adapter 在 `defer` 那一行多送看板的寫入 id（第六欄），並把 `skipped: … (changed since this answer)` 當成別處已處理。fork 的 `fm-captain-hold.sh` 要先有對應的那一半（[port-to-a-fork](../../fm-board/spec/port-to-a-fork.markdown) 第 2.5 節）；沒有時延後被拒絕，頁面寫出原因。
- claude-agg 不記每個選項的結果，一律回報 `null`。
- 不改的：指令表、程式的環境變數、引數的形狀。
- 防呆：`report.test.ts`、`view.test.ts`、`lifecycle.test.ts`、`api.test.ts`（跨過 UTC 午夜、別的日期、天數改了）、`sending.test.ts`、`page/parts.test.ts`、`page/controller.test.ts`、`fm-board/test/stage-1-read.sh`、`stage-1-feed.sh`、`stage-2-deliver.sh`、`stage-4-writes.sh`。

### C80　agent 短暫讀不懂也馬上提醒

看板第一次讀到 agent「狀態讀不懂」（A6）就提醒 aggregator。agent 在啟動與收掉的那一下本來就會短暫讀不懂，所以提醒常常是假的：下一次讀取它已經讀得懂，或已經不在了。

**做法**（使用者 2026-12-25 定的，[lifecycle](lifecycle.markdown) 第 1、5 節）：

- A6 的提醒預設從立刻改成 10 分鐘，而且要一次在期限之後才開始的好的讀取仍然讀不懂才提醒。只改期限不夠：看板每 30 秒重新判斷一次，沒有新的讀取也會，沒有頁面時同一次舊的讀取放到 10 分鐘就會提醒。
- A6 的計時不看說明：不見的 agent 說明每次讀都不同時，計時會一直重來，永遠不提醒。最後一筆帳本事件照看：它是事件自己的時間，不是讀取的時間，只有帳本多了那個 task 的一行才變。
- 真的不見的 agent 照樣提醒，只是晚：頁面開著約 10 分鐘，沒有頁面約 15 分鐘，遠端 home 沒有頁面約 1 小時。頁面上的卡照樣馬上顯示「狀態讀不懂」，1 天後照樣交給使用者。
- 已經在跑的看板存了自己的期限設定，新的預設碰不到它：使用者要在「期限設定」把這一項改成 10 分鐘一次。改之前存的是 0，也要等計時開始之後才開始的一次好的讀取。
- 防呆：`lifecycle.test.ts` 的「the reminder of an agent whose state cannot be read」。

### C28　使用者的 ub-mode 與全域規範裡沒有做到的

- 測試不是每一步都先寫：第一段與之後的修正是測試先行；第二段起多半是程式與測試一起寫，再用測試把問題找出來（找到的都記在上面）。單元測試是全部寫完之後才補的。
- CRAP 的關卡只有函式庫模組過。進入點 `board-server.ts`、`board-client.ts` 與 `src/page/` 沒有單元測試（它們由 Bash 與瀏覽器的整合測試覆蓋，那些測試跑的是編譯後的檔，覆蓋率工具看不到），共 92 個函式在關卡之外。
- mutation testing 涵蓋 15 個函式庫模組，剩一個存活的突變：輪詢器裡「到期時間等於現在」的邊界（`<=` 換成 `<`），差別是晚一個 250 毫秒的 tick，沒有為它寫測試。
- 超過 100 字元的行還有幾十行，都是格式化工具不會折的字串（多半是中文訊息）。
- Bash 腳本的函式長度與複雜度沒有用工具量。
