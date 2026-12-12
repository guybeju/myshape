# 設計紀錄：「機器」分頁

aggregator 可以在主 home 的回報裡帶它讀到的每台機器的資源，看板在首頁的「機器」分頁每台一張卡照樣顯示。
看板只定格式與送來的路徑，不解讀內容：讀哪些機器、怎麼排、什麼算問不到的原因，都是 aggregator 的事。
格式的規範在 [contracts](contracts.markdown) 第 4.2 節，上限在第 10 節，例子在 `myshape/test/contract/machines.json`；程式在 `myshape/src/machines.ts`（解析、全部機器同一把尺、工作的議題連結）與 `myshape/src/page/machines.ts`（分頁、問不到與更新中）。
first mate 這一側的 adapter 在背景讀每台機器、自己把工作放到機器上，再把這個區塊放進主 home 的回報（[adapter](../../fm-board/spec/adapter.markdown) 第 3.1 節）。

## 決定

每一條：決定什麼、為什麼、不採用的做法。

1. **送來的路徑是主 home 回報裡選用的 `machines` 區塊。**
   理由：看板本來就定時讀主 home，不多一支程式、一次確認；機器是整個 aggregator 的事，不屬於某一個 home，所以只讀主 home 的。
   不採用：看板自己去問每台機器，因為看板會多出連線與憑證，也得知道機器在哪裡。
2. **欄位名稱說資源本身，不照哪一個 aggregator 的內部格式。**
   `resources`、`memory.linux`、`disks`、`work`、`cpu.score`、`phones` 說的是機器有什麼；任何 aggregator 都能照第 4.2 節的說明填，來源換掉時區塊的形狀不變。
   幾個欄位的意思寫清楚，讓另一個 aggregator（例如 claude-agg）知道怎麼填：`usable_threads` 是 aggregator 的工作可以用的執行緒數，不分給工作時不帶，看板就用 `threads`；`wsl` 只有 Linux 跑在 Windows 的 WSL 裡時是 `true`，其他機器不帶；手機的 `used_by` 是正在用那支手機的工作名字，和 `work.items` 的 `name` 同一套；沒有手機的機器不帶 `phones`。
   不採用：照 first mate 的機器回報取名字（`fleet_threads`、`claimed_by`），因為那是一個 aggregator 的用詞，別的 aggregator 沒有對應的東西；也不照看板的卡片版面取名字，因為來源一換就要升版本。
3. **一台不合格只丟那一台，並寫出丟了哪台、為什麼。**
   不認得的欄位略過；區塊不是物件或 `v` 不是 1 時整塊不用，分頁寫一行原因，回報的其他部分照常使用。
   測速分數沒有、是 `null` 或 0 時算還沒測速，那台照常顯示。
4. **問不到由頁面照自己的時鐘判斷。**
   aggregator 說 `unreachable`，或有頁面時讀數超過 `stale_after_s`（預設 2 分鐘），卡片頂端寫「問不到」與原因，最後的數字留著、變淡；分頁鈕帶一個點。
   剛打開頁面的 `stale_after_s` 秒內，舊的讀數寫「更新中」，不算問不到、不帶點，因為第一份新的讀數正在路上。
   不採用：服務判斷，因為頁面每 30 秒自己重畫，服務那一側不必多一個時鐘。
5. **長條全部機器同一把尺。**
   灰色底條是這台的總量對全部機器裡最大的那台，藍色是已用的部分：CPU 用測速的全部核心分數當總量、已用是 min(1, 1 分鐘負載 ÷ 執行緒數)，記憶體與磁碟用總 GB。
   一台還沒有測速分數時，它的 CPU 長條畫它自己的百分比，旁邊寫「還沒測速」，也沒有算力那一行。
   理由：兩台都空著時，強的那台空著的長條比較長，一眼看得出哪台比較有餘力。
6. **算力是相對的數字。**
   「算力 N（最強 = 100）· 單核 S × T 執行緒 · 空著約 M」，N 是這台的全部核心分數對最高的那台乘 100，M = N × (1 − min(1, 負載 ÷ T))，都取整數。
   分數超過 8 天沒更新，那一行變淡並寫多久以前量的。
7. **卡上的工作由 aggregator 放。**
   每台機器的 `work.items` 是 aggregator 說在這台上跑的工作，每一筆是名字與選用的議題 id；卡片照給的順序列名字，有議題、而且看板有這個議題的，帶議題連結（併掉的連到併進去的那個）。
   同一個名字在兩台機器上，兩張卡都列；同一台列了兩次，就列兩次：看板不去重，因為只有 aggregator 知道那是一件工作還是兩件。
   aggregator 數的件數（`work.count`）比它列的多時，寫「這台共 N 件，aggregator 列出 M 件」。
   理由：看板不知道 home 在哪台機器上（[contracts](contracts.markdown) 第 1 節、[README](README.markdown)「整體的樣子」）；只顯示用不到這個知識，aggregator 本來就知道哪件工作在哪裡。
   不採用：區塊帶每台的 `homes`、看板把自己讀到的工作照 home 放到卡上，因為那樣看板就知道 home 在哪台機器上了（AT3.5，`myshape/test/stage-7-isolation.sh`）。
8. **只顯示。**
   看板從不因為這些資料派工、hold、改順序、改議題的顏色、放卡到待辦或送通知；檢視與生命週期的判斷也不讀它們，也不存它們。

## 已知的限制

- **頁面的時鐘。** 問不到是用頁面所在裝置的時鐘比 aggregator 那台的 `measured_epoch`，沒有像狀態數字那樣讓量的時間比看板的時鐘晚一點（[contracts](contracts.markdown) 第 10 節的 60 秒）。手機經遠端名稱打開看板、而手機的時鐘比 aggregator 那台快超過 `stale_after_s`（預設 2 分鐘）時，每台都會寫問不到、分頁鈕帶點；把裝置的時間設成自動就好。
- **只有主 home 的。** 其他 home 帶的區塊略過，所以只有主 home 的 aggregator 讀得到的機器會出現。
