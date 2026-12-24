# dispatch-plan：照看板的佇列派工，到每個 home

`bin/fm-dispatch-plan.sh` 是 first mate 這一側的派工計畫，不是看板的程式。
它讀看板公開的檔（`data/topics.json`、`data/topics-archive.json`，`order --hashtag` 另讀 `data/myshape/hashtags.json`），從不改看板的檔，也從不改 backlog。
哪一台機器跑哪個工作是 aggregator 的事，看板只給優先順序與紀錄（captain，2026-11-18）：所以機器的紀錄、規則與檢視都在這裡，看板（`myshape/`）不知道機器。
確切的用法、參數、輸出的字與 exit code 寫在那支指令開頭的說明（`bin/fm-dispatch-plan.sh --help`），這裡寫的是行為、檔案與理由。
看板這一側與 first mate 這一側的分界在 [adapter](../../fm-board/spec/adapter.markdown)。

## 0. 機器那一部分和設計的對照（build 2）

設計是 architect home 的 `data/machine-signals-design/report.md` 第 6 到 9 節，量得到的能力照 `overflow-plan.md` 修訂 2；它們照 `board-decoupling-recheck` 第 5.2 節與 `board-interface-design` 第 7.2 節搬到 first mate 這一側。
這一版對照的是 guybeju/myshape 的 `main`（`5ff6245`，生命週期、排序、用量面板合併之後）。

仍然適用：

- 每台一份紀錄，問了才做、哪裡都不存；它的成長規則（不認得的鍵不管、`null` 與沒有這個鍵都是不知道、`0` 是真的讀數、單位寫在鍵名、改意思才換版本、和讀的那一台的時鐘差 600 秒以上就是不知道）。
- `rule-v1` 與上游自己的門檻；每個 home 的 `order` 照它把工作放進「等機器」，不知道時放行（`machines-view-decide` 答 A）。
- `machines` 的每台區塊、「該轉告」「該通知」，以及量得到的能力與「環境差異」；缺的工具、clone、登入或設定都寫成要補的差異，從不寫成那台不能跑（captain，2026-11-18）。

搬了或改名的：

- `bin/fm-topic.sh machines` 成了 `bin/fm-dispatch-plan.sh machines`（主 home）與 `machine`（每一台，遠端的那一半）；遠端的呼叫是 `fm-on.sh <id> fm-dispatch-plan.sh machine --json`。
  設計的 `--here` 不要了：`machine` 本來就只講它跑的那一台。
- 紀錄的 schema 從 `fm-topic-machine.v1` 改叫 `fm-dispatch-machine.v1`：`fm-topic` 是看板的字頭，同一側的佇列副本叫 `fm-dispatch-queues.v1`。
- role 記在每個 home（`homes[].role`），因為 role 是每個 home 各自解析的（`bin/fm-role.sh report`）。
- 規則範本在 `fm-board/rules/`，主 home 那段從 v14 到 v15，不是設計寫的 v7 到下一版；共用的那段不變（v5）。
- `held` 照上游的 `fm_project_capacity_occupants` 算（同一個 origin 的 clone 都算），不照原型的「同名、沒有 `pr=`」。

已經有的東西蓋掉的：

- design E（build 1）已經在：`order` 的三種來源與 `queues-push`。`machines` 直接用每個 home 的 `order --tsv` 排，不另外排一次。
- 看板讀取契約的 `turn`（hold kind `load`）講的是等容量、自己 hold 住的項目；「等機器」的項目沒有 hold，看板照一般排隊中的項目顯示，看板不用改。

決定 3 答了 B，所以設計裡「PC 等而 Mac 有空時告訴 captain 一次」那一行不做，留給 build 3 的 placement。
負載降下來時叫醒 home 的檢查也不做，和設計一樣（第 9 節）。

### 0.1 placement 和設計的對照（build 3）

設計是 `overflow-plan.md` 修訂 2 的第 1 到 6 節（第 5 節第 3 項是這一版），照 `board-decoupling-recheck` 第 3.3 與 5.3 節搬到 first mate 這一側。
這一版對照的是 guybeju/myshape 的 `main`（`bfc4379`，build 2 合併之後）。

仍然適用：

- 每個項目在每台機器上三種答案：可以、補齊後可以（每個差距寫出是什麼、誰補、大概的代價）、不行；不行只來自項目宣告的作業系統或機器（第 10 節）。
- `place` 是 `rule-v1` 旁邊另一個不記狀態的函式，輸出另外放在 `placements[]`；`rule-v1` 的 `room`／`wait`／`unknown` 和讀它的 `order`、「等機器」、該轉告、該通知都不變。
- 項目內文的 `needs:` 那幾行，沒有就是哪裡都可以；什麼都不存，每次從這一次的紀錄算。
- 登入量不到，寫成待查，不寫成缺。

build 2 已經有的：

- 紀錄的 `platform`、`tools`、`homes[].code`、`projects_cloned`、`homes[].role`，和「環境差異」那一段（每台和共用清單比、和主 home 比）；`place` 直接讀它們，不另外量。
- 共用工具清單 `dispatch-plan/common-tools.tsv`；這一版加它和 FORK-SETUP 第 1 節對不對得上的檢查（`stage-8-common-list.sh`）。

搬了或改了的：

- `place` 在 `bin/fm-dispatch-plan.sh`，不在 `fm-topic.sh`，也不在看板（`myshape/`）裡；`machines` 印「放到別台」。
- 項目的 `needs:` 跟著 `order --tsv` 的第九欄與紀錄的 `ready[].needs` 從那一台送到主 home，因為主 home 只看得到每台的紀錄。
- 清單和 FORK-SETUP 的檢查在 dispatcher 的測試裡，不在 `check-guide.sh`；ShellCheck 的最低版本照 `bin/fm-lint.sh` 的 pin，因為 FORK-SETUP 第 1 節沒寫它。
- 設計的 hardware 需要還沒有任何項目用到，所以 `needs:` 這一版只認 `os=` 與 `machine=` 兩種會給不行的。
- 「這台先等、需要的都有」不是第四種答案：`state` 是 `now`，`load` 寫 `wait`，文字不寫「可以」而寫「什麼都不缺，但那台先等」。
- 規則範本主 home 那段從 v15 到 v16，只在第 4 行加「放到別台」；設計寫的「約 1445／1450」是舊的算法，當時三個範本是 1598／1600，靠刪五個多餘的字讓總數不變（v18 加了 `--step` 之後是 1618／1620，見 [open-issues](../../myshape/spec/open-issues.markdown) C66）。
- 交出去的項目回到主 home 的路不需要新工具（第 12 節）。
- 第 0 節留給 build 3 的「PC 等而 Mac 有空時告訴 captain 一次」，在答案 B 之下不是給 captain 的一行，而是主 first mate 照「放到別台」決定要不要轉過去；所以「該通知」不加這一行。
- 設計第 1 節說檢視要給「是什麼佔著那台、從什麼時候起」：「放到別台」寫出那台先等的原因（`rule-v1` 的原因或專案上限），佔著的 worker 與它們的狀態在那台的區塊裡；從什麼時候起沒有寫，因為紀錄不記上一次的答案。

照設計寫的結果，先寫在這裡：每個沒有 `needs:` 的項目都需要整份共用清單，所以一台缺了清單上任何一個工具（例如這台 PC 的 PATH 上沒有 ShellCheck），它的每一個項目在那台都是「補齊後可以」，「可以」只出現在清單五個工具都裝了的那一台。
這是設計第 6 節第 2 層要的：缺的工具一裝就沒有這條差距；「放到別台」只列自己那台先等或不行的項目，所以這條差距不會讓每個項目都多一行。

## 1. 五個子命令

| 子命令 | 在哪裡跑 | 做什麼 |
| --- | --- | --- |
| `order [--hashtag <名稱>] [--tsv]` | 每個 home；`--hashtag` 只在主 home | 列出排隊中的項目該派、該 hold、該解除的順序，其餘的列在「先不派」並附原因；這台機器先等時，工作改列在「等機器」；`--hashtag` 只列議題貼著那個 hashtag 的那幾行；`--tsv` 給程式讀 |
| `machine [--json]` | 每一台 | 這台的紀錄（`--json`），或只有這台的檢視 |
| `machines [--json]` | 主 home | 每台的紀錄、`rule-v1` 的答案、該轉告、該通知、放到別台與環境差異 |
| `queues-in -` | 遠端的 second mate | 收下主 home 送來的佇列副本 |
| `queues-push [--check \| --to <id>]` | 主 home | 把佇列副本送到每個遠端的 second mate，或只送給 `<id>` |

規則範本叫主 first mate（`captain.block.md.tmpl`）與每個 second mate（`captain-shared.block.md.tmpl`）在重新評估排隊中的工作前跑 `order`，照「可派」的順序派；「等機器」不在「可派」裡，所以兩段規則都不用為它多寫一句。
看板通知某個議題可以派了的時候，主 first mate 也請手上有那個議題項目的 second mate 跑 `order`。
主 first mate 跑完 `order` 接著跑 `machines`，照「該轉告」「該通知」「放到別台」做（規則範本 v16）。

## 2. `order` 的佇列從哪裡來

| home | 佇列的來源 | 第一行 |
| --- | --- | --- |
| 主 home | 自己的 `data/topics.json` 與封存檔 | 沒有（只有檔案不能用時印原因） |
| 同機的 second mate（這台機器最上層的 home 是主 home） | 主 home 的那兩個檔，每次現讀 | `照主 home 的議題順序（直接讀 <檔>）。` |
| 遠端的 second mate，以及它在同一台機器上的 second mate | 那台機器最上層的 home 裡的 `state/dispatch-plan/queues.json`，也就是主 home 送來的副本 | `照主 home 推來的佇列副本（<時間>，<幾> 分鐘前）。` |

- 「這台機器最上層的 home」由上游的 `fm_firstmate_root_home`（`bin/fm-wake-lib.sh`）沿著同機的 `.fm-secondmate-parent` 往上找；遇到遠端的上層就停在自己。
  `order` 在 subshell 裡載入那個函式庫，所以它的變數不會影響 `order` 本身。
- 選哪個來源、副本能不能用、幾分鐘算舊，寫在 `bin/fm-queue-source-lib.sh`；second mate 的 `fm-board.sh tag` 用同一份，所以 `tag` 檢查議題 id 的清單就是 `order` 排的那一份（[adapter](../../fm-board/spec/adapter.markdown) 第 3.4 節）。
- 同機的 second mate 每次都現讀主 home 的檔，所以議題在轉交之後才換佇列、拖進暫緩或封存，下一次 `order` 就照新的排，不需要服務在跑。
- 遠端的 second mate 照最後收到的副本排；副本的時間與年紀的意思在第 4 節。
- 排隊中的項目沒有議題標記時，用它內文裡單獨一行的 `topic: <議題 id>`（first mate 轉交時寫的那一行），和看板認那一行的規則相同；有標記時標記優先。
- 合併過的 id 跟著 `merged` 走到現在的議題，封存的議題列為該 hold，副本也帶著這兩樣。
- 不在「可派」「該 hold」「該解除」「停著」任何一段的排隊中項目，照 backlog 的順序列在「停著」後面的「先不派」，每行附原因：被看板以外的 hold 擋著、等使用者決定（captain hold），或它等的項目還沒完成、找不到它等的 id。
  captain hold 以外的 hold 到了它的日期（`hold-until`，當天就算）就結束，項目照沒有 hold 的排；日期照這台機器的本地日期比，和 `tasks-axi ready` 一樣。沒有日期、日期還沒到或讀不懂的照舊擋著。
  captain hold 過了日期仍然要使用者回答，所以留在「先不派」，寫等使用者決定；`tasks-axi ready` 會列出它，`order` 不列為可派。看板自己的 hold 不看日期，照議題所在的佇列列在「該解除」或「停著」。
  `kind: captain` 的項目 hold 時沒寫 `--kind captain`，過了日期也一樣留在「先不派」：日期到了不等於使用者回答了。
  這一段只是讓每個排隊中的項目都看得到為什麼沒派，不要 first mate 做什麼；前四段的意思與順序不變。
  一個項目等的 id 算完成，照 `bin/fm-fleet-snapshot.sh` 的判斷：backlog 裡那一筆是 Done，或 backlog 裡沒有那個 id、但 Done 的保留把它搬進封存檔時是完成的（封存檔的位置照 tasks-axi 自己的設定，`bin/fm-backlog-archive-lib.sh`）。
  backlog 裡還開著的同一個 id 優先於封存檔裡舊的那一筆；兩邊都找不到的 id 不算完成，所以打錯的 id 不會被當成做完了。
- 封存檔在、但讀不到時（沒有封存檔是正常的，不算），最前面一行寫「封存檔讀不到：<檔>；等的項目不在 backlog 裡就無法確認做完了沒有，先不派。」（second mate 的 home 在來源那一行後面），其他照列：
  - 等的 id 不在 backlog 裡的項目寫「封存檔讀不到，無法確認它等的 <id> 做完了沒有」，不寫「找不到」：不算完成，也不列為可派；backlog 裡還開著的照舊寫「等 <id> 完成」。
  - `--tsv` 不印這一行，也不分兩種原因：在等的項目都不是 `dispatch` 或 `machine-wait`，所以 `machine` 的 `ready[]` 與「放到別台」不會有它。
  - Firstmate 的 `bin/fm-fleet-snapshot.sh` 有兩種：把這樣的封存檔當成空的，或整個停下。`order` 不靠它是哪一種，也不讀它的 stderr：先用 `bin/fm-backlog-archive-lib.sh` 的 `fm_backlog_archive_path` 找到封存檔、試讀一次，讀不到就用 `FM_DATA_OVERRIDE` 讓 snapshot 改讀一個私人暫存目錄，裡面只有 `backlog.md` 的副本與一份指到不存在的封存檔的 `.tasks.toml`。兩種印出來的一樣。
  - 結束時照名字刪掉那兩個檔，再移除空的目錄；目錄裡有別的檔時，那個檔與目錄留著。
  - 找封存檔與做副本是 `bin/fm-board-lib.sh` 的 `tb_unreadable_archive` 與 `tb_backlog_without_archive`，看板的彙整腳本用同一份（[adapter](../../fm-board/spec/adapter.markdown) 第 3.1 節）。Firstmate 沒有 `fm-backlog-archive-lib.sh` 時不檢查，和以前一樣。
- 「等你驗證」列的是看板 `data/myshape/todos.json` 裡使用者按了做完了的項目（contracts 第 3.6 節），每個附它的議題與佇列；second mate 的 home 不印這一段：那些項目是主 home 看板上的。

`order --hashtag <名稱>` 是只看一組議題的唯讀檢視，派工的順序與意思都不變：
- 第一行寫「只列議題貼著 #<名稱> 的項目。」，每一段的標題照舊，每一段只留議題貼著那個 hashtag 的行（「等你驗證」也是）；沒有議題的項目不列。
- 哪些議題貼著它，直接讀主 home 的 `data/myshape/hashtags.json`（contracts 第 3.8 節）：併掉的議題 id 的 hashtag 算在它併進去的議題上。名稱比對存下的 `key`，jq 沒有 NFKC，所以只把全形 ASCII 換成半形、ASCII 轉小寫（`bin/myshape-lib.sh` 的 `tb_hashtag_fold_jq`，和 `myshape.sh list --hashtag` 同一份）；存下的寫法本身一定比對得到。沒有這個檔或沒有這個 hashtag 時每一段都是空的。
- 只在主 home 跑：遠端的 second mate 照主 home 推來的副本排，副本裡沒有 hashtag（第 3 節），所以 second mate 的 home 一律拒絕，exit 1，stderr 一行說要在主 home 跑；同機的 second mate 雖然現讀主 home 的檔，也照同一條拒絕，兩種 second mate 才不會有不同的答案。

壞掉時放行，都 exit 0：

- 找不到可用的來源時（主 home 沒有議題檔或讀不懂，遠端沒有副本或副本讀不懂），第一行說明原因，把排隊中、沒被 hold 的項目照 backlog 順序全列為可派，不列「該 hold」與「該解除」；看板之前下的 hold 仍列在「停著」。
- 只有找不到可用的來源時才這樣：同機的 second mate 不看副本，遠端的不看主 home 的檔。
- 讀不到 backlog 時印「讀不到 backlog，照平常的方式派工。」；只是封存檔讀不到不算（上面）。

## 3. 佇列副本 `fm-dispatch-queues.v1`

主 home 的 `queues-push` 從公開的檔做出一份 JSON，遠端的 `queues-in` 原樣收下：

```
{"schema":"fm-dispatch-queues.v1","at":"2026-11-19T04:07:24Z",
 "queues":{"high":[…],"normal":[…],"later":[…]},
 "topics":{"<id>":{"name":"…"}},"merged":{"<舊 id>":"<新 id>"},
 "archived":{"<id>":{"name":"…"}}}
```

- `at` 是主 home 做出並送出這一份的時間（UTC，到秒）。
- 不帶 `todos`、目標、來歷：`order` 用不到。
- `queues-in` 只收剛好一份、每個欄位型別都對、最多 262144 位元組的副本，否則什麼都不寫並 exit 1。
- 收到的 `at` 比已經存著的舊時，留著舊的那一份並說明略過，所以晚到或順序顛倒的送出不會倒退。
- 副本存在 `state/dispatch-plan/queues.json`，目錄是 0700，先寫暫存檔再改名，只有 `queues-in` 會寫它。
- `queues-in` 會在遠端那台跑，照 bash 3.2 與 BSD 工具寫。

## 4. 副本的時間、年紀與一小時的提醒

- `order` 印的時間是那一份副本的 `at`，年紀是從那時到現在的分鐘數（時鐘比主 home 慢時算成 0）。
- 主 home 的佇列有變時下一輪就送；沒變時，上一次送到已經 30 分鐘（`COPY_REFRESH_MINUTES`）就再送一次同樣的內容。
- 所以主 home 一直有在送時，年紀不會超過大約 35 分鐘（30 分鐘加上一輪檢查的 5 分鐘）。
- 年紀到 60 分鐘以上，第一行後面加「副本超過一小時沒更新：主 home 可能沒有 first mate 在跑，或連不到這台；仍照副本排。」。
  這表示主 home 有一個小時以上沒送到這台：主 home 沒有 session（watcher 沒在跑），或連不到這台。
  仍照副本排，因為議題在這段時間裡通常沒有變；代價是這段時間裡被移到暫緩的議題，遠端可能還會派它的項目。
- 主 home 的 `queues-push --check` 在同一種情況下發一則通知（第 5 節），所以兩邊說的是同一件事。

## 5. `queues-push` 與主 home 的固定檢查

主 home 在 `state/dispatch-queues.check.sh` 登記一個 watcher 的固定檢查（`bin/fm-check-register.sh dispatch-queues`），內容只呼叫 `bin/fm-dispatch-plan.sh queues-push --check`。
內容只呼叫指令，所以程式更新不會改到它的位元組，登記一直有效。
設定的步驟在 [FORK-SETUP](../../FORK-SETUP.markdown) 第 8 節第 6 點。
watcher 每 5 分鐘（`CHECK_INTERVAL`）跑一次，最多 30 秒，丟掉 exit code 與 stderr，印出的第一行變成一則通知，而且同一輪排在它後面的檢查就不跑了（`bin/fm-watch.sh`）。
所以 `--check` 平常什麼都不印，也一定在 30 秒內結束：

- 送給誰：`data/secondmates.md` 裡每個遠端的 second mate，只送給缺這一份的：它上一次收到的內容不同，或上一次送到已經 30 分鐘以上。
  同機的 second mate 不送。
- 怎麼送：`bin/fm-on.sh --stdin <id> fm-dispatch-plan.sh queues-in -`；那邊回 `ok queues …` 才算送到。
- 紀錄：送到的那一份存成 `state/dispatch-plan/pushed/<id>`；連續失敗記在 `pushed/<id>.failing`（第一次失敗的時間、最後一次嘗試的時間、exit code），送到時清掉。
- 失敗時：連不到或逾時的，下一輪再試；那邊拒收的（exit 1、2 或 64，例如那台的程式還沒有 `queues-in`），離上一次嘗試一小時後才再試，不每 5 分鐘敲一次。
- 時間：開始後 18 秒就不再開始新的傳送，每一次傳送最多 9 秒（有 `timeout` 或 `gtimeout` 時），剩下的留給下一輪，下一輪先送最久沒試過的。
- 通知：一台 second mate 從上一次送到起（沒送到過的，從第一次失敗起）超過 60 分鐘還沒收到這一份時，`--check` 印一行「看板佇列副本：<id> 已經 <幾> 分鐘沒收到主 home 的副本（<原因>），…」。
  印過之後寫 `pushed/<id>.warned`，下一次送到才清掉，所以同一段時間只有一則通知。
- 不加 `--check` 時，每個遠端的 second mate 印一行現況（已送出、沒變、送不出去、還不能收、時間用完），有傳送失敗時 exit 1；這是給人或 agent 手動查的。
- 主 home 沒有 session 時 watcher 不跑，就沒有人送；遠端照最後一份副本排，並照第 4 節提醒。
  要在沒有 session 時也送，得另外加作業系統的排程，不在這個版本裡。

`queues-push --to <id>` 只對那一個遠端的 second mate 做同樣的事，馬上做：同一份副本、同樣的 9 秒、同樣的 `pushed/` 紀錄，副本沒變或那邊一小時內拒收過就不送。
主 home 在交給遠端 second mate 一件會用到議題 id 的事之前先跑它，不管結果都接著交：

- 看板上把那個 second mate 的 task 拖到一個議題（`fm-board.sh deliver` 的 `tag`，[adapter](../../fm-board/spec/adapter.markdown) 第 3.2 節）；
- 把 backlog 項目交給那個 second mate（上游的 `bin/fm-backlog-handoff.sh`，傳送之前），因為項目的 `topic:` 那一行是它接手時要標的議題。

所以看板知道的議題，在那一台被要求用它標記之前就已經在它的副本裡；送不出去時，那台照它手上的舊副本檢查。

## 6. 每個 home 各自排，不跨 home

- 每個 home 的 `order` 只排自己 backlog 裡的項目；兩個 home 各自照看板的順序派，不會比較誰的項目比較急。
- 例如主 home 有一個「一般」的項目，同機的 second mate 有一個「高」的項目，同一個專案的容量只剩一個位子時，先跑重新評估的那個 home 拿到位子。
  `machines` 會看到這種情形，在「該轉告」請低的那個 home 讓位，在「該通知」告訴 captain（第 9 節）；這是提醒，不是跨 home 的關卡（`priority-cross-home-decide` 答 A）。
- 容量本身由 `config/project-capacity` 與上游的 `fm-spawn.sh` 決定，`order` 不擋任何派工。
  「等機器」是 `order` 印給 first mate 的建議，`fm-spawn.sh` 不讀它；captain 明講要做的照派。

## 7. 機器的紀錄 `fm-dispatch-machine.v1`

`machine --json` 在它跑的那一台做出一份，印在 stdout，哪裡都不存；沒人問就什麼都不跑。

```
{"schema":"fm-dispatch-machine.v1","collected_epoch":1795805164,"machine":"seanho-hp-envy",
 "platform":{"os":"Linux","arch":"x86_64"},
 "host":{"load1":1.8,"load5":1.89,"cores":20,"mem_free_pct":64,"disk_free_mb":11144},
 "homes":[{"home":"main","code":"3af1ccc…","role":"user"},{"home":"sm1","code":null,"role":"user"}],
 "workers":[{"home":"main","id":"w1","kind":"ship","project":"sample","age_s":3600,"pr_ready":false,
   "state":"paused","state_age_s":30,"declared":{"effort":"high","model":"opus","mode":"direct-PR"}}],
 "workers_complete":true,
 "projects":[{"name":"sample","limit":2,"held":2}],
 "projects_cloned":["main","sample","sm1"],
 "tools":[{"name":"node","found":true,"version":"22.22.1"},{"name":"shellcheck","found":false,"version":null}],
 "ready":[{"home":"sm1","section":"dispatch","id":"s1","topic":"billing","topic_name":"帳務重構",
   "queue":"high","at":0,"repo":"sample","needs":[{"kind":"os","value":"macos"}]}],
 "notes":[]}
```

| 鍵 | 從哪裡來 |
| --- | --- |
| `host.load1`、`cores`、`mem_free_pct`、`disk_free_mb` | 上游 `bin/fm-capacity.sh` 報告的第一行（最多 10 秒）；Darwin 讀 `sysctl` |
| `host.load5` | 上游 `bin/fm-lane-vitals-lib.sh` 的 `fm_lane_vitals_probe`（不量 GPU） |
| `platform` | `uname -s`、`uname -m` |
| `homes[]` | 上游 `fm_local_firstmate_state_dirs` 走到的每個 home，這個 home 排第一：`main` 或它的 secondmate id、它的 commit、`fm-role.sh report` 的 role |
| `workers[]` | 那些 home 的 `state/*.meta` 裡每一筆不是 secondmate 的紀錄；`state` 與 `state_age_s` 取自那個 home 的 `state/home-summary.json`，沒列到的是 `null`；`declared` 是派工時寫下的 |
| `workers_complete` | 那一趟沒有讀到每個 home 時是 `false` |
| `projects[]` | 最上層的 home 的 `config/project-capacity` 的每一行；`held` 照上游的 `fm_project_capacity_occupants`，用這台上叫那個名字的 clone（worker 的專案、home 本身或 `projects/<名稱>`）；沒有那個名字的 clone 時是 0，因為這台開不了它的 worker；紀錄讀不完時是 `null` |
| `projects_cloned` | 每個 home 本身與它 `projects/` 底下的目錄名 |
| `tools[]` | `dispatch-plan/common-tools.tsv` 上的每個工具，`<名稱> --version` 的第一個版本號（每個最多 5 秒）；沒有清單時整個是 `null` |
| `ready[]` | 每個 home 的 `order --tsv` 裡「可派」與「等機器」的工作（不含已經回答的決定），照那個 home 的順序；`needs` 是它的 `needs:` 那幾行（第 10 節），讀不懂時是 `null` |
| `notes[]` | 讀不到的訊號是哪個、為什麼 |

- 只有標籤與數字，沒有路徑、位址、指令或權杖，和上游的 `fm-lane-capacity.v1` 一樣。
- 讀不到的訊號是 `null` 並寫進 `notes`，從不寫成 0；這個鍵不存在表示做紀錄的那一版不收它，兩種都當成不知道。
- 加一個鍵不換版本；改了一個鍵的意思、單位或型別，或拿掉一個必要的鍵，才換 `v2`。讀的一方只認得它知道的版本。
- `logins` 先不收：還沒有不用連網就能查登入的方法，`machines` 把每台的登入寫成待查，不寫成缺。
- 上游的函式庫在 subshell 裡載入，它們的變數不會影響這支指令。
- `machine` 會在遠端那一台跑，照 bash 3.2 與 BSD 工具寫；Mac 上沒有 `timeout` 時，那幾個時間上限就不生效，整次呼叫仍由主 home 那邊的 20 秒切掉。

## 8. `rule-v1`

一個不記任何狀態的函式：輸入一份紀錄與讀的那一台的時鐘，輸出 `{decider, machine, reasons, projects}`。

1. `unknown`：版本不認得；紀錄和這台的時鐘差超過 600 秒（舊的，或那台的時鐘快很多）；或 `load1`、`cores`、`mem_free_pct` 有一個不是數字。
2. `wait`：下面任何一條成立，每一條都是上游 `fm-capacity.sh` 自己的門檻：
   - `load1 ≥ cores`（固定的 cpu 限制）；
   - 有 `load5` 時，`load5 ≥ 0.85 × cores`（cpu 關卡重新打開的那條線），所以尖峰過後的那幾分鐘還是先等；
   - `mem_free_pct < 10`；
   - 有 `disk_free_mb` 時，`disk_free_mb < 5120`。
3. 其他都是 `room`。
4. 每個專案：`free` 是上限減佔用；`free` 是 0 或機器先等時是 `wait`，機器不知道時是 `unknown`，其餘是 `room`。沒有那一行的專案不在裡面。

它不記上一次的答案，所以負載一降下來，下一次問就是 `room`，不會像上游 `auto` 的關卡那樣照一份舊的讀數一直拒絕。
代價是要有人再問一次（第 9 節）。

## 9. `order` 的「等機器」與 `--tsv`

- `order` 每次只用這台的主機訊號問 `rule-v1`，大約多花 0.1 秒；專案的位子不在這裡擋，那是 `fm-spawn.sh` 的事。
- `wait`：來源那一行之後加一行 `這台機器先等（rule-v1：<原因>）；「等機器」的項目先不派，下一輪再看；captain 明講要做的照派。`，「可派」只留已經回答的決定（它不開 worker），其他工作照原來的順序列在緊接著的「等機器」；其他各段不變。
- `unknown`：加一行 `看不出這台機器能不能再加（rule-v1：<原因>）；照「可派」派。`，「可派」照舊。code root 沒有上游的探測程式時也是這樣。
- `room`：輸出和以前一模一樣。
- 那一行放在來源那一行之後，因為 second mate 與 FORK-SETUP 都讀 `order` 的第一行。
- 讀不到 backlog 時照舊只印「讀不到 backlog，照平常的方式派工。」，不問機器。
- 等的代價：負載降下來時沒有東西叫醒 home。「等機器」的項目等那個 home 下一次重新評估：它有 worker 在跑時很快就有（拆掉或 PR 就緒），閒著的 home 要等心跳，最長 7200 秒。主 home 的 `machines` 在主 home 自己重新評估時看到那台有空，就在「該轉告」請那個 second mate 跑 `order`。
- `--tsv`：同樣的項目，每項一行、九欄，用 tab 分開：段落（`dispatch`、`machine-wait`、`hold`、`release`、`parked`、`not-yet`）、id、議題 id、議題名稱、佇列（`high`、`normal`、`later`、`archived`、`none`）、在佇列裡的位置、repo、`work` 或 `decision`、項目的 `needs:` 那幾行（一個 JSON 陣列，第 10 節）；沒有說明的那幾行，也不列「等你驗證」。讀不到 backlog 時什麼都不印。
  第九欄是 build 3 加的；只讀前八欄的程式不受影響。

## 10. `machine` 與 `machines`

`machines` 只在主 home 跑，唯讀，從不派工、不送訊息、不 hold：

- 這台的紀錄直接做；`data/secondmates.md` 裡每個在別台的 second mate，跑 `fm-on.sh <id> fm-dispatch-plan.sh machine --json`，最多 20 秒。
- 拿不到紀錄的那一台（連不到、逾時、那邊的程式還沒有 `machine`、回來的不是紀錄）是 `不知道`，寫出原因，`不算也不轉交`；`rule-v1` 判成 `unknown` 的紀錄也一樣。
- 每台一個區塊：答案與原因、負載、記憶體、磁碟；在跑的 worker（種類、effort、狀態，狀態超過 600 秒舊時寫出來）；每個專案的上限、佔用、還能派幾個，以及它的下一個項目（各 home 的「可派」與「等機器」合在一起，照佇列、議題在佇列裡的位置、home、home 裡的順序排）；有項目卻沒有上限那一行的專案也列出來。
- **該轉告**（主 first mate 送給 second mate 的一行）：
  - 那台有空，某個專案還有位子（或沒有上限），它的下一個項目在某個 second mate：請它跑 `order`；每個 second mate 一行；
  - 某個專案滿了，排在最前面的項目在一個 home，另一個 home 有排得比較後面的項目：請後面那個 home 把下一個位子讓給前面的。
- **該通知**（給 captain 的一行，同一件事只說一次）：上面那種讓位；以及機器有空、專案卻滿了而且有項目在等，寫出佔位的裡面幾個 paused、幾個是 scout。
- **環境差異**：每台和共用工具清單比（沒裝的、比最低版本舊的、版本讀不到的、那台的清單沒有的）；每個 home 的 commit 和 role 和主 home 比；下一個項目的 repo 在那台沒有 clone；作業系統不同時列出來；登入每台都待查。
  每一行寫出補齊的方法與誰做（那台的 second mate、要 captain 同意）。
- **放到別台**：見下面。
- `--json` 印 `{"schema":"fm-dispatch-machines.v1","at":…,"machines":[{via, record, verdict, error}],"placements":[…]}`，給 agent 讀同樣的紀錄、答案與 placements。
- 什麼都不記，每一行都來自這一次的紀錄。

`machine` 在任何一台都能跑：`--json` 印這台的紀錄（第 7 節），不加時印只有這台的檢視，和 `machines` 的那一塊相同。

共用工具清單是 `dispatch-plan/common-tools.tsv`：每行 `<名稱><tab><最低版本或 ->`，`#` 開頭的是說明。
現在是 `node 22`、`pnpm`、`firefox`、`jq`、`shellcheck 0.11.0`（FORK-SETUP 的 `node` 與 `bin/fm-lint.sh` 要的 ShellCheck）。
`stage-8-common-list.sh` 檢查它和來源對得上：清單上每個工具 FORK-SETUP 第 1 節都寫了，最低版本相同；ShellCheck 的最低版本等於 `bin/fm-lint.sh --required-version`；第 1 節寫了「`<工具>` <版本> 以上」的，清單上也是那個版本。

### 10.1 項目的需要：`needs:`

項目內文裡單獨一行，和 `topic:` 一樣，一行一個：

| 這一行 | 意思 | 沒有時 |
| --- | --- | --- |
| `needs: os=macos`（或 `linux`、`darwin`） | 要那個作業系統；和紀錄的 `platform.os`（`Darwin`、`Linux`）比 | 那台不行 |
| `needs: machine=<名稱> (<原因>)` | 釘在一台：`<名稱>` 是紀錄的 `machine`，或那台的一個 home（`main`、secondmate id）；原因寫在括號裡（全形半形都可以） | 別台都不行 |
| `needs: tool=<名稱>` | 共用清單以外的工具 | 待查（紀錄只量清單上的工具） |
| `needs: project=<名稱>` | 項目自己的 repo 以外，還要另一個 clone | 補齊：clone 它 |
| `needs: login=<名稱>` | 一個登入，例如 `gh` | 待查（登入量不到） |

- 沒有 `needs:` 的項目只需要共用清單與它自己 repo 的 clone，哪一台都可以。
- 值只收 `[A-Za-z0-9._+-]`、最多 64 個字，所以路徑、指令不會跟著紀錄送到別台；工具的名稱從不拿來執行。
  釘機器的原因把控制字元和 Unicode 的格式字元（`\p{Cf}`，例如方向字元 U+202E、零寬空格 U+200B）換成空格，再切到最多 80 個字。
  其他寫法（一行兩個、多出的字、不認得的種類）是「看不懂」，寫成待查，不算差距也不算不行。
- `order` 不讀 `needs:`：它照舊排，「可派」裡的項目在這台是不是不行，看 `machines` 的「放到別台」。

### 10.2 `place` 與「放到別台」

`place` 輸入 `machines` 的一台（紀錄、`rule-v1` 的答案、名稱）與任何一台的一個 `ready[]` 項目，輸出一筆 placement：

```
{"home":"main","id":"mac-build","from":"here","via":"macmate","machine":"mac",
 "state":"after-setup","load":"room","load_why":[],"why":[],
 "gaps":[{"kind":"tool","name":"node","what":"把 node 從 20.1.0 升到 22 以上","who":"macmate","cost":"consent"}],
 "to_check":[]}
```

- `state`：
  - `cannot`（不行）：宣告的 `os=` 和量到的作業系統不同，或 `machine=` 不是這台；`why` 每一條都寫「項目宣告 needs: …，<這台> 量到的是 …」，說的是宣告，不是這台的能力。
  - `after-setup`（補齊後可以）：有差距。
  - `now`：什麼都不缺。
- `gaps[]`，每一個有 `what`、`who`、`cost`：
  - 共用清單上沒裝的（`裝 <工具>`）或比最低版本舊的（`把 <工具> 從 <版本> 升到 <最低版本> 以上`）：那台的第一個 home，`consent`（要 captain 同意）；
  - 項目的 repo 或宣告的 `project=` 在那台沒有同名的 clone：那台的第一個 home，`minutes`（幾分鐘，不用人）；那台的 home 本身就是它的 clone 時（例如 Mac 上 firstmate fork 的工作，設計第 7 節）不用補，所以這一條寫出來；
  - 那一台的紀錄沒有 `needs`（程式比這一版舊）：更新那個 home 的程式，`minutes`；所以舊的那一台送來的項目在哪一台都不會讀成可以。
  - `captain`（要 captain 在場）只出現在登入的待查裡，因為登入量不到。
- `to_check[]`：量不到的，從不算差距或不行：登入、清單以外的工具、看不懂的 `os=` 或 `needs:` 行、讀不到的作業系統、版本或 clone、那台的清單沒有的工具。
- `load`：那台的 `rule-v1`；機器是 `room` 而項目的專案上限都佔了時是 `wait`；`load_why` 寫原因。
- 什麼都不存：每次 `machines` 都從這一次的紀錄算。

「放到別台」每行一個項目，只列它自己那台（送來 `ready[]` 的那一台）先等（`load` 是 `wait`）而別台至少一台不是不行的，或它自己那台不行的：

```
放到別台（補不補齊、轉不轉過去，由主 first mate 判斷）：
  main/mac-build（一般，看板）在 seanho-hp-envy 不行（項目宣告 needs: os=macos，seanho-hp-envy 量到的是 Linux）：mac 補齊後可以（把 node 從 20.1.0 升到 22 以上：macmate，要 captain 同意）。要轉過去：bin/fm-backlog-handoff.sh macmate mac-build。
```

- 每一台寫「可以」（`now` 而且 `load` 是 `room`）、「什麼都不缺，但那台先等（原因）」、「補齊後可以（每個差距）」或「不行（宣告）」，後面加待查。
- 最後一句是怎麼轉：主 home 的項目用 `bin/fm-backlog-handoff.sh <那台的 second mate> <id>`；在 second mate 手上的項目先請它交回（第 12 節）。
  那一行是可以照打的指令，所以只在項目來自這台（`from` 是 `here`）的主 home、而且 id 合 task id 的文法（`bin/myshape-lib.sh` 的 `tb_valid_id`：`[A-Za-z0-9._-]`、最多 128 個字、不以 `.` 或 `-` 開頭）時才印。
  遠端的紀錄整份照收，主 home 不再檢查，所以別台送來、說自己在主 home 的項目（主 home 只在這台）印「<那台的 second mate> 的紀錄說它在主 home，但主 home 在這台：不印轉過去的指令，由主 first mate 查。」；這台的項目 id 不合文法時印「它的 id 不合 task id 的格式：不印轉過去的指令，由主 first mate 查。」。
  兩者都不帶指令；那台 second mate 的名稱是這台的設定，可信，不可信的只有 id。
- 補齊值不值得、要不要轉，由主 first mate 判斷：「幾分鐘，不用人」通常比在滿的那台等好；「要 captain 同意」的，短的項目可能不值得（設計第 1 節）。
  補齊照它的主人：裝工具要 captain 同意，登入是 captain 的，權限照那個 home 或艦隊管權限的人或規則決定；被拒絕的指令仍然停下回報，不換別的路做。
- 連不到或沒有紀錄的那一台不放，和「不算也不轉交」一樣；`rule-v1` 判成 `unknown` 的那一台照放，`load` 寫 `unknown`。

## 11. 測試

`dispatch-plan/test/run.sh` 跑全部，每一段都只用暫時的 home：

| 檔 | 測什麼 |
| --- | --- |
| `stage-1-order.sh` | 主 home 的各段與「先不派」的原因、hold 的日期（過去、當天、未來、沒有、讀不懂，兩個時區；captain hold、`kind: captain` 的項目與看板的 hold 不看日期）、`--tsv` 第九欄的 `needs:`（每一種、原因的長度與去掉的格式字元、看不懂的）、封存檔裡已完成的依賴、讀不到的封存檔（兩種 snapshot、沒有封存檔、`--tsv`、暫存目錄的內容、權限與清理）、`topic:` 那一行、壞掉時放行、`--hashtag` 只列那幾行而 second mate 的 home 拒絕、機器先等時的「等機器」（`load1`、`load5` 剛好 0.85 × cores、記憶體、磁碟）與決定留在「可派」、不知道時放行（讀不到記憶體、code root 沒有探測程式）、`--tsv` |
| `stage-2-sources.sh` | 同機與遠端的 second mate 的來源、第一行、一小時的提醒、等你驗證不出現 |
| `stage-3-queues-in.sh` | 收下、略過較舊的、拒收壞的與太大的、只在 second mate 的 home 跑 |
| `stage-4-queues-push.sh` | 第一次送時 stderr 沒有 shell 的錯誤、每台只送一次、沒變不送、30 分鐘再送、失敗下一輪再試、拒收的每小時一次、18 秒、通知只一則、`--to` 只送一台、交給遠端之前先送 |
| `stage-5-machine.sh` | 紀錄的每個鍵（含 `ready[].needs`）、跨 home 數佔位而 PR 就緒的不佔、secondmate 的紀錄不是 worker、讀不到的訊號是 `null` 並寫原因、沒讀到每個 home、讀不懂的上限檔、沒有路徑、工具清單（找到、比較舊、沒裝、沒有清單）、只有這台的檢視 |
| `stage-6-machines.sh` | 只在主 home、每台遠端只問一次、連不到、舊版、不是紀錄、`rule-v1` 的每一種情形（設計的 run I）從讀的一方判、該轉告、該通知、機器先等時不請人派、環境差異的每一種、`--json` |
| `stage-7-placements.sh` | 每個項目放到每一台：沒有 `needs:`、沒裝與比較舊的工具、沒有 clone、宣告的 `project=`、舊程式送來沒有 `needs` 的項目、`os=` 與 `machine=` 的不行、讀不到作業系統時的 `os=` 只是待查、登入與清單以外的工具與看不懂的行只是待查、每個差距的 what／who／cost、`rule-v1` 的答案不變；「放到別台」的每一種行與交回的那一句、轉過去的指令只印給這台主 home 而 id 合文法的項目（別台說在主 home 的、id 不合文法的都不印） |
| `stage-8-common-list.sh` | 共用清單和 FORK-SETUP 第 1 節、`bin/fm-lint.sh` 的 ShellCheck pin 兩個方向都對得上 |

`dispatch-plan/test/helpers.sh` 讓每一次 `order` 與 `machine` 讀一台固定的主機：上游的探測程式在 Linux 上讀 `FM_PROC_ROOT_OVERRIDE` 代替 `/proc`，`DP_HOST/bin` 裡的 `getconf` 與 `df` 回答核心數與磁碟，其他呼叫交給真的那一支；所以斷言不看 runner 真的負載。
只有 planner 的呼叫拿到這些（`PLAN` 是包著它的小腳本，其他用 `dp_on_host`），因為上游其他讀 `/proc` 的程式遇到假的 `/proc` 時沒有退路；`stage-4` 跑的 `fm-backlog-handoff.sh` 不在固定的主機上。
`stage-5` 與 `stage-6` 的工具清單只有 `jq`（工具那一個測試除外），所以不會在 runner 上反覆跑每個工具的 `--version`。
`stage-4` 到 `stage-6` 從一個暫時的 code root 跑，那裡的 `bin/fm-on.sh` 是假的：它把副本交給暫時的「遠端」home 裡真的 `queues-in` 或 `machine`、印一份固定的紀錄，或照設定失敗，所以測試不會連到任何別的機器。

沒有測到的：

- 傳送超過 9 秒、遠端紀錄超過 20 秒被切掉的那兩條路：要測就得讓 `timeout` 對子程序送信號，測試刻意不送任何信號。
- 在 Mac 的 bash 3.2 上跑這些測試；macOS 讀 `sysctl`，固定主機的那幾個測試在那裡會讀到真的主機。
- 離開模式的 daemon 與 supervision host 實際跑這個檢查。
- 真的 Mac 上的 `machine`（工具、role、clone 的名字）：要等 macmate 那一台的程式更新到這一版。
- Mac 上的 home 本身算不算 firstmate 的 clone：紀錄只有目錄名，所以「clone firstmate」那一條在 Mac 上會出現，寫著那台的 home 本身就是它的 clone 時不用（設計第 7 節第 3 項的檢查會確認）。

## 12. 交出去的項目怎麼回來

上游的 `bin/fm-backlog-handoff.sh` 只往一個方向搬：主 home 到 second mate；目的地一定是 secondmate home，所以 second mate 不能用它交回主 home，遠端的那一台也不能直接搬另一台的檔。
「放到別台」說一個 second mate 手上的項目可以到別台時，用現有的工具交回，不需要新工具：

1. 主 first mate 送一則訊息給那個 second mate，請它交回 `<id>`：項目還在 `## Queued`、沒有 `blocked-by` 連到別的項目（也沒有別的項目等它）時，跑 `bin/fm-tasks-axi.sh show <id>`，把它印的 `title`、`kind`、`repo` 與 `body`（內文，`\n` 是換行，包括 `topic:` 與 `needs:`）原樣回給主 first mate，然後 `bin/fm-tasks-axi.sh hold <id> --reason "交回主 home"`；已經在跑、有連結的，回一行原因，不交。
   這個 hold 不帶 `--kind`，所以 `fm-wait-relay.sh` 不把它當成等主 home 的事轉上來；那個 home 的 `order` 把它列在「先不派」。
2. 主 first mate 把內文一行一行寫進一個暫存檔，在自己的 backlog 加回同一個 id（`bin/fm-tasks-axi.sh add <id> "<標題>" --kind <種類> --repo <repo> --body-file <內文檔>`），再照「放到別台」交給要去的那台：`bin/fm-backlog-handoff.sh <那台的 second mate> <id>`，或主 home 自己那台時照 `order` 派。
3. 主 first mate 加好之後，請原來那個 second mate `bin/fm-tasks-axi.sh rm <id>`；所以中間不會有一刻兩邊都沒有這個項目，同一段時間裡原來那邊是 hold 住的，不會被兩邊派。

- 項目的 `topic:` 那一行跟著內文回來，所以 `order` 照原來的議題排；看板上那個 second mate 的 task 標記（`data/<id>/topic`）不搬，主 home 照 `topic:` 那一行排就夠了。
- 第 1 步的 hold 是 second mate 自己的 backlog 操作，不是新的 second mate 規則：訊息本身寫出要跑什麼，所以共用的規則範本不用改。
- 在暫時的檔上走過一次（`tasks-axi show`、`hold`、`add --body-file`、`rm`）：加回的項目內文一行不差，主 home 的 `order --tsv` 照 `topic:` 排、第九欄有它的 `needs:`。
- 缺點：交回靠兩則訊息，不是一次搬完；內文經過訊息，主 first mate 加回時要照原樣；加回的項目多一個 `(since <日期>)`。
  要一次、原樣、可重試地交回，得在上游的 `fm-backlog-handoff.sh` 加一個往回的方向（或讓 `fm-backlog-receive.sh` 收主 home 的 outbox）；那是 Firstmate 自己的工具，不在這個 repo，列為後續。
