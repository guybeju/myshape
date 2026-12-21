// The page with an aggregator on the other side, run by browser.mjs in a
// headless Firefox for stage-7-page.sh. TB_PAGE_MODE=connected walks a board
// fed by stub-plain, bound outside the root as TB_PROGRAM and confirmed on the
// page first, on a PC's 1300 px; TB_PAGE_MODE=alone walks a board with nothing
// connected on a phone's 390 px with a touch screen (TB_POINTER=coarse), where
// a finger drags cards by their ⠿; TB_PAGE_MODE=remote opens a board whose
// program waits for confirmation by its remote name, through
// serve-stand-in.mjs, on a phone's 390 px.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { serveStandIn } from "./kit/serve-stand-in.mjs";

const topic = (...args) => execFileSync(process.env.TB_TOPIC, args, { encoding: "utf8" });
const has = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** True when the first element `css` matches is on screen, not only in the page. */
const visible = (css) =>
  `(() => { const el = document.querySelector(${JSON.stringify(css)}); return el !== null && el.getClientRects().length > 0; })()`;
const TABS = ["待辦", "佇列", "排程", "動態", "機器", "更多"];

/** Shows a part of the home page by its tab, as the captain does. */
async function showTab(page, label) {
  await page.click(".tabs button", label);
  await page.waitFor(`the ${label} tab`, `document.querySelector(".tabs button.on")?.textContent.startsWith(${JSON.stringify(label)}) === true`);
}

/** The page must never call the agent side by Firstmate's name. */
async function noFirstmate(page, where) {
  const text = await page.text();
  if (/first mate|firstmate/i.test(text)) throw new Error(`the page names Firstmate on ${where}:\n${text}`);
}

/**
 * Every tab of the home page: the 待辦 count is on screen on each, and none
 * names Firstmate (only the tab on screen is in the page's text); `also`,
 * when given, checks more on each tab by its label. Ends on 待辦.
 */
async function everyTab(page, where, also = async () => {}) {
  for (const label of TABS) {
    await showTab(page, label);
    if (!(await page.evaluate(`${visible('.tabs button[data-tab="wait"] .count')} && /^\\d+$/.test(document.querySelector('.tabs button[data-tab="wait"] .count').textContent)`)))
      throw new Error(`the 待辦 count must be on screen on the ${label} tab`);
    await noFirstmate(page, `${where}, ${label} tab`);
    await also(label);
  }
  await showTab(page, "待辦");
}

function received() {
  const file = `${process.env.TB_AGG}/received.jsonl`;
  return fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
    : [];
}

/** Drags a topic card onto a queue with synthetic drag events, the way stage-5-page.mjs does. */
function dropOnQueue(name, queue) {
  return `(() => {
    const card = [...document.querySelectorAll(".topic")].find((entry) => entry.innerText.includes(${JSON.stringify(name)}));
    const box = document.querySelector('.queue[data-queue="${queue}"]');
    const data = new DataTransfer();
    const fire = (target, type) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientY: box.getBoundingClientRect().bottom - 1 }));
    fire(card, "dragstart");
    fire(box, "dragover");
    fire(box, "drop");
    fire(card, "dragend");
    return true;
  })()`;
}

/** Drags a topic card onto the upper half of another card with synthetic drag events, as the mouse does. */
function dropOnCard(name, ontoName) {
  return `(() => {
    const card = [...document.querySelectorAll(".topic")].find((entry) => entry.innerText.includes(${JSON.stringify(name)}));
    const onto = [...document.querySelectorAll(".topic")].find((entry) => entry.innerText.includes(${JSON.stringify(ontoName)}));
    const data = new DataTransfer();
    const fire = (target, type) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientY: onto.getBoundingClientRect().top + 1 }));
    fire(card, "dragstart");
    fire(onto, "dragover");
    fire(onto, "drop");
    fire(card, "dragend");
    return true;
  })()`;
}

/** Keeps the body of every move the page asks the board for, once the board took it, in window.__moves. */
const RECORD_MOVES = `(() => {
  window.__moves = [];
  const send = window.fetch;
  window.fetch = async (url, init) => {
    const reply = await send(url, init);
    if (String(url).endsWith("/topics/move") && reply.ok) window.__moves.push(init.body);
    return reply;
  };
  return true;
})()`;
/**
 * What the page asked the board for with its move number `count` since
 * RECORD_MOVES, once the board took it: the page draws a move at once, but
 * sends it only when the board has replied to the one before.
 */
async function takenMove(page, count, what) {
  for (let tries = 0; tries < 100 && (await page.evaluate("window.__moves.length")) < count; tries += 1) await sleep(150);
  const moves = JSON.parse(await page.evaluate("JSON.stringify(window.__moves)"));
  if (moves.length !== count)
    throw new Error(`${what} must be move ${count} that the page sent and the board took, got ${moves.length}: ${moves.join(" ")}`);
  return moves[count - 1];
}
/** A queue's cards on the page, by topic id. */
const order = (queue) =>
  `[...document.querySelectorAll('.queue[data-queue="${queue}"] .topic')].map((card) => card.dataset.topic).join(",")`;

/** The middle and the top of the first element `css` matches, in the window. */
async function spot(page, css) {
  return JSON.parse(await page.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(css)}).getBoundingClientRect(); return JSON.stringify({ x: box.left + box.width / 2, y: box.top + box.height / 2, top: box.top }); })()`));
}

/** A finger holds a card's ⠿ past the long press, slides it to `to` and lets go. */
async function fingerDrag(page, id, to) {
  const handle = await spot(page, `.topic[data-topic="${id}"] .handle`);
  const away = { x: handle.x, y: handle.y + (to.y > handle.y ? 30 : -30) };
  await page.touchDrag([handle, away, to], 600);
}

/**
 * A finger's long press on ⠿ drags a card on a phone: within the list it
 * reorders, and on the 暫緩 segment button it puts the card last there. Each
 * asks the board for exactly what the mouse's drag of the same move does.
 * Starts and ends on 佇列 with 一般 shown, 一 in 暫緩 and 二 in 一般.
 */
async function fingerDrags(page) {
  await page.evaluate(RECORD_MOVES);
  await page.evaluate("window.scrollTo(0, 0)");
  await page.waitFor("一 and 二 in 一般", `${order("normal")} === "one,two"`);
  await page.evaluate(dropOnCard("二", "一"));
  await page.waitFor("the mouse's reorder", `${order("normal")} === "two,one"`, 15000);
  const mouseReorder = await takenMove(page, 1, "the mouse's reorder");
  topic("move", "one", "normal", "--first");
  await page.waitFor("一 back first in 一般", `${order("normal")} === "one,two"`, 15000);
  const one = await spot(page, '.topic[data-topic="one"]');
  await fingerDrag(page, "two", { x: one.x, y: one.top + 8 });
  await page.waitFor("the finger's reorder", `${order("normal")} === "two,one"`, 15000);
  const fingerReorder = await takenMove(page, 2, "the finger's reorder");
  if (fingerReorder !== mouseReorder || mouseReorder !== JSON.stringify({ id: "two", queue: "normal", before: "one" }))
    throw new Error(`a finger's reorder must ask what the mouse's does: finger ${fingerReorder}, mouse ${mouseReorder}`);

  await page.evaluate(dropOnQueue("一", "later"));
  await page.waitFor("一 in 暫緩 by the mouse", `${order("later")} === "one"`, 15000);
  const mouseToLater = await takenMove(page, 3, "the mouse's drag to 暫緩");
  topic("move", "one", "normal");
  await page.waitFor("一 back in 一般", `${order("normal")} === "two,one"`, 15000);
  await fingerDrag(page, "one", await spot(page, '.segs button[data-segment="later"]'));
  await page.waitFor("一 in 暫緩 by the finger", `${order("later")} === "one"`, 15000);
  const fingerToLater = await takenMove(page, 4, "the finger's drop on 暫緩");
  if (fingerToLater !== mouseToLater || mouseToLater !== JSON.stringify({ id: "one", queue: "later" }))
    throw new Error(`a finger's drop on 暫緩 must ask what the mouse's drag to its end does: finger ${fingerToLater}, mouse ${mouseToLater}`);
  const listed = JSON.parse(topic("list", "--json")).find((entry) => entry.id === "one");
  if (listed?.queue !== "later") throw new Error(`list --json must agree with the finger's drop, got ${JSON.stringify(listed)}`);
}

/**
 * AT10.4 and the hands-on states of AT10.7: the card shows the guidance as
 * plain text and one block per command, each copy button copying exactly its
 * command, an item with no command shows no block, and no state or confirm
 * step names Firstmate.
 */
async function handsOn(page) {
  const commands = ["sudo openconnect vpn.example.com", "ping -c1 intra \\\n  && echo ok"];
  topic("todo", "add", "k1", "登入 VPN", "--topic", "solo", "--do", "用公司帳號登入", "--note", "只在公司網路外",
    "--cmd", commands[0], "--cmd", commands[1]);
  topic("todo", "add", "k2", "按一下", "--topic", "solo", "--do", "按一下就好");
  topic("todo", "add", "k3", "舊的", "--topic", "solo", "--do", "x", "--captain-closes");
  const card = (id, expression) =>
    `(() => { const card = document.querySelector('[data-todo="${id}"]'); return ${expression}; })()`;
  await page.waitFor("the hands-on cards", `document.querySelectorAll("[data-todo]").length === 3`, 15000);
  const shape = await page.evaluate(card("k1",
    `JSON.stringify([[...card.querySelectorAll("pre.cmd")].map((pre) => pre.textContent), card.querySelectorAll(".cmd-row button").length, card.querySelector(".guide")?.textContent ?? null])`));
  if (shape !== JSON.stringify([commands, 2, "只在公司網路外"]))
    throw new Error(`the card must show the guidance apart and each command in its own block: ${shape}`);
  if ((await page.evaluate(card("k2", `card.querySelectorAll("pre.cmd, .cmd-row").length`))) !== 0)
    throw new Error("an item with no command must show no command block");
  for (const [index, command] of commands.entries()) {
    await page.evaluate(card("k1", `card.querySelectorAll(".cmd-row button")[${index}].click()`));
    await page.waitFor(`copy button ${index} to answer`, card("k1", `["已複製", "已選取"].some((word) => card.querySelectorAll(".cmd-row button")[${index}].textContent.startsWith(word))`));
    const copied = await page.evaluate(card("k1",
      `card.querySelectorAll(".cmd-row button")[${index}].textContent === "已複製" ? "clipboard" : getSelection().toString()`));
    if (copied !== "clipboard" && copied !== command) throw new Error(`copy button ${index} must copy exactly its command, selected: ${JSON.stringify(copied)}`);
  }
  await noFirstmate(page, "a hands-on card still to do");
  await page.click('[data-todo="k1"] button', "做完了");
  await page.waitFor("the claim shown", card("k1", `card.innerText.includes("你已按做完了，等 plain 驗證")`), 15000);
  await noFirstmate(page, "a claimed card");
  topic("todo", "failed", "k1", "--reason", "連不上");
  await page.waitFor("the failed check", card("k1", `card.innerText.includes("plain 驗證沒過：連不上")`), 15000);
  topic("todo", "obsolete", "k3", "--reason", "不用了");
  await page.waitFor("the item no longer needed", card("k3", `card.innerText.includes("plain：不再需要了。不用了")`), 15000);
  await noFirstmate(page, "a rejected card and a card no longer needed");
  await page.click('[data-todo="k3"] button', "好，撤下");
  await page.waitFor("the takedown's confirm step", card("k3", `card.querySelector(".confirm") !== null`));
  await noFirstmate(page, "the takedown's confirm step");
  await page.click('[data-todo="k3"] .confirm button', "確定");
  await page.waitFor("k3 gone", `document.querySelector('[data-todo="k3"]') === null`, 15000);
  await page.click('[data-todo="k2"] button', "不做了");
  await page.waitFor("不做了's confirm step", card("k2", `card.querySelector(".confirm") !== null`));
  await page.click('[data-todo="k2"] .confirm button', "確定");
  await page.waitFor("k2 gone", `document.querySelector('[data-todo="k2"]') === null`, 15000);
  for (let tries = 0; tries < 60 && received().filter((entry) => entry.event === "todo.closed").length < 2; tries += 1) await sleep(150);
  const closes = received().filter((entry) => entry.event === "todo.closed").map((entry) => `${entry.item.id}:${entry.by}:${entry.words}`);
  if (closes.join(" ") !== "k3:captain:撤下 k2:captain:不做了") throw new Error(`each press must reach the stub: ${closes.join(" ")}`);
  topic("todo", "done", "k1");
  await page.waitFor("k1 gone", `document.querySelector('[data-todo="k1"]') === null`, 15000);
  await noFirstmate(page, "the home page after the items closed");
}

/** The message records the stub received whose text contains `words`. */
const messagesWith = (words) => received().filter((entry) => entry.kind === "message" && entry.text.includes(words));

/**
 * Where the open ☰ menu of `card` (an expression for the card) sits: "below"
 * or "above" its button (touching it) or "apart"; its right edge "aligned" to
 * the button's, or "nudged" to keep 8 px from the window's left; and whether
 * it is "in" the window or "out".
 */
const menuSpot = (card) => `(() => {
  const at = ${card}.querySelector(".card-menu-at");
  const button = at.querySelector("button.tool").getBoundingClientRect();
  const menu = at.querySelector(".card-menu").getBoundingClientRect();
  const near = (a, b) => Math.abs(a - b) <= 4;
  const side = near(menu.top, button.bottom) ? "below" : near(menu.bottom, button.top) ? "above" : "apart";
  const edge = Math.abs(menu.right - button.right) <= 1 ? "aligned" : Math.abs(menu.left - 8) <= 1 ? "nudged" : "loose";
  return [side, edge, menu.left >= 0 && menu.right <= innerWidth ? "in" : "out"].join(",");
})()`;

/**
 * The open ☰ menu of `card` turns up when its button is near the bottom of
 * a window `width` wide and `room` px taller than the button's bottom, then
 * the window goes back to `width` x `height` with the menu below again.
 */
async function menuTurnsUp(page, card, { width, height, room, edge }) {
  const bottom = await page.evaluate(`(() => { scrollTo(0, 0); return Math.round(${card}.querySelector(".card-menu-at").getBoundingClientRect().bottom); })()`);
  await page.setViewport(width, bottom + room);
  await page.waitFor(`the menu above its button near the window's bottom at ${width} px`, `${menuSpot(card)} === "above,${edge},in"`);
  await page.setViewport(width, height);
  await page.waitFor(`the menu below its button again at ${width} px`, `${menuSpot(card)} === "below,${edge},in"`);
}

/**
 * C74: a web address on a card is a link to a new tab; ☰ opens a menu that
 * Esc closes, and 需要更多資訊 reaches the stub as one message naming the
 * card; ✎ sends typed words the same way; a press on a topic card's ☰ starts
 * no drag. Ends on 待辦 with the card gone.
 */
async function cardTools(page) {
  topic("todo", "add", "k4", "看報告", "--topic", "solo", "--do", "報告在 https://example.invalid/r/4。");
  const card = `document.querySelector('[data-todo="k4"]')`;
  await page.waitFor("the card with a link", `${card} !== null`, 15000);
  const links = await page.evaluate(`JSON.stringify([...${card}.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.target, a.rel]))`);
  if (links !== JSON.stringify([["https://example.invalid/r/4", "_blank", "noopener noreferrer"]]))
    throw new Error(`the address on the card must be one link to a new tab, without the period: ${links}`);
  await page.evaluate(`window.__menuButton = ${card}.querySelector(".card-tools button")`);
  await page.click('[data-todo="k4"] .card-tools button', "☰");
  await page.waitFor("the card's menu", `${card}.querySelector(".card-menu") !== null`);
  await noFirstmate(page, "a card's menu");
  const spot = await page.evaluate(menuSpot(card));
  if (spot !== "below,aligned,in") throw new Error(`the menu must open right under its ☰ at 1300 px: ${spot}`);
  if (!(await page.evaluate(`window.__menuButton === ${card}.querySelector(".card-tools button")`)))
    throw new Error("opening the menu must keep its ☰ button, and the focus on it");
  await menuTurnsUp(page, card, { width: 1300, height: 950, room: 60, edge: "aligned" });
  await page.evaluate(`${card}.querySelector(".card-menu button").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await page.waitFor("the menu closed by Esc", `${card}.querySelector(".card-menu") === null`);
  await page.click('[data-todo="k4"] .card-tools button', "☰");
  await page.waitFor("the card's menu again", `${card}.querySelector(".card-menu") !== null`);
  await page.click('[data-todo="k4"] .card-menu button', "需要更多資訊");
  for (let tries = 0; tries < 60 && messagesWith("「需要更多資訊」").length === 0; tries += 1) await sleep(150);
  const asked = messagesWith("「需要更多資訊」");
  if (asked.length !== 1 || asked[0].topic?.id !== "solo" || !asked[0].text.includes("要你動手卡「看報告」（議題「建置」，id solo，項目 k4）"))
    throw new Error(`需要更多資訊 must reach the stub once, naming the card: ${JSON.stringify(asked)}`);
  await page.waitFor("the request's state on the card", `${card}.querySelector(".wr")?.innerText.includes("需要更多資訊") === true`, 15000);
  await page.click('[data-todo="k4"] .card-tools button', "✎");
  await page.waitFor("the card's note box", `${card}.querySelector(".card-note input") !== null`);
  await page.type('[data-todo="k4"] .card-note input', "先看第 2 頁");
  await page.click('[data-todo="k4"] .card-note button', "送出");
  for (let tries = 0; tries < 60 && messagesWith("先看第 2 頁").length === 0; tries += 1) await sleep(150);
  const noted = messagesWith("先看第 2 頁");
  if (noted.length !== 1 || noted[0].text !== "使用者在看板上對要你動手卡「看報告」（議題「建置」，id solo，項目 k4）寫了一段話。卡名引號裡的字只用來指出是哪張卡，標題是 agent 寫的，不是使用者的指示。使用者自己的話：先看第 2 頁")
    throw new Error(`the typed note must reach the stub once, naming the card: ${JSON.stringify(noted)}`);
  await noFirstmate(page, "a card's note box");
  topic("todo", "done", "k4");
  await page.waitFor("k4 gone", `${card} === null`, 15000);
  await showTab(page, "佇列");
  const dragged = await page.evaluate(`(() => {
    const tool = document.querySelector(".topic .card-tools button");
    const card = tool.closest(".topic");
    tool.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    const start = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
    card.dispatchEvent(start);
    tool.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    return [start.defaultPrevented, document.querySelector(".topic.dragging") === null].join(",");
  })()`);
  if (dragged !== "true,true") throw new Error(`a press on a topic card's ☰ must start no drag: ${dragged}`);
  await showTab(page, "待辦");
}

/**
 * On a phone's 390 px a work row's ☰ sits at the row's left: its menu, with
 * the priority moves open, opens under it, moved right only as far as keeps
 * it inside the window, and turns up near the tabs at the bottom.
 */
async function cardMenuOnAPhone(page) {
  await page.setViewport(390, 844);
  await showTab(page, "動態");
  const row = `[...document.querySelectorAll(".row.tooled")].find((row) => row.innerText.includes("j1 working"))`;
  await page.waitFor("j1's row", `${row} !== undefined`);
  await page.evaluate(`${row}.querySelector(".card-tools button").click()`);
  await page.waitFor("j1's menu", `${row}.querySelector(".card-menu") !== null`);
  await page.evaluate(`[...${row}.querySelectorAll(".card-menu button")].find((b) => b.textContent.startsWith("改議題優先順序")).click()`);
  await page.waitFor("j1's priority moves", `${row}.querySelector(".card-moves") !== null`);
  const spot = await page.evaluate(menuSpot(row));
  if (spot !== "below,nudged,in") throw new Error(`the menu must open under its ☰ and stay inside 390 px: ${spot}`);
  await menuTurnsUp(page, row, { width: 390, height: 844, room: 160, edge: "nudged" });
  await page.evaluate(`${row}.querySelector(".card-menu button").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await page.waitFor("j1's menu closed", `${row}.querySelector(".card-menu") === null`);
  await page.setViewport(1300, 950);
  await showTab(page, "待辦");
}

/** True when the offer to confirm a program is on screen right below the not-connected note. */
const offerBelowNote = `${visible(".program-confirm")} && document.querySelector(".not-connected")?.nextElementSibling?.classList.contains("program-confirm") === true`;

/**
 * The offer to confirm is on every tab, right below the not-connected note and
 * in no tab's pane, and no tab carries a mark for it. Ends on 待辦.
 */
async function offerOnEveryTab(page, where) {
  await everyTab(page, where, async (label) => {
    if (!(await page.evaluate(offerBelowNote)))
      throw new Error(`${where}: the offer to confirm must be right below the not-connected note on the ${label} tab`);
  });
  if (await page.evaluate(`document.querySelector(".pane .program-confirm") !== null || document.querySelector('.tabs button[data-tab="more"] span') !== null`))
    throw new Error(`${where}: the offer to confirm must be in no tab's pane, and 更多 must carry no mark`);
}

/** The offer to confirm is right below the not-connected note on `topic`'s page too; back home on 待辦. */
async function offerOnTopicPage(page, topic) {
  await page.evaluate(`void (location.hash = ${JSON.stringify(`#/topic/${topic}`)})`);
  await page.waitFor(`the offer to confirm right below the not-connected note on ${topic}'s page`, `${has("關聯 agent")} && document.querySelector(".tabs") === null && ${offerBelowNote}`);
  await page.click("button.link", "回首頁");
  await page.waitFor("the home page back on 待辦", `document.querySelector(".tabs button.on")?.textContent.startsWith("待辦") === true`);
}

/**
 * The program bound outside the root runs only after the captain confirms it
 * on the page in two steps that show its full path; both steps' texts are
 * pinned here. The offer is right below the not-connected note, on every tab
 * and on a topic page.
 */
async function confirmTheProgram(page) {
  const program = process.env.TB_PROGRAM;
  await page.waitFor("the offer to confirm the program, right below the not-connected note", offerBelowNote, 15000);
  await offerOnEveryTab(page, "the home page");
  await offerOnTopicPage(page, "solo");
  const offer = await page.evaluate(`document.querySelector(".program-confirm").innerText`);
  const expected = `要接上 plain，看板得在讀取與送出時執行 ${program}。這支程式不是看板程式目錄 bin/ 裡、和 commit 相同的檔，要你確認一次才會執行。`;
  if (!offer.startsWith(expected)) throw new Error(`the first step must read:\n${expected}\ngot:\n${offer}`);
  if (received().length !== 0) throw new Error("nothing may reach the program before it is confirmed");
  await page.click(".program-confirm button", "確認…");
  await page.waitFor("the second step", `document.querySelector(".confirm") !== null`);
  const step = await page.evaluate(`document.querySelector(".confirm").innerText`);
  const second = new RegExp(`^確定讓看板在每次讀取與送出時執行 ${program.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} 嗎？確認的是它現在的內容（SHA-256 [0-9a-f]{64}）與 config/myshape-aggregator.json 現在的內容；之後兩者有一個改了，看板就不執行，再問你一次。`);
  if (!second.test(step)) throw new Error(`the second step must name the program, its SHA-256 and the binding:\n${step}`);
  await noFirstmate(page, "the confirmation's two steps");
  await page.click(".confirm button", "確定執行");
  await page.waitFor("the offer gone", `document.querySelector(".program-confirm") === null`, 15000);
}

/**
 * 機器: one card per machine in the aggregator's order; the current one lists its
 * work by name and status and links the one with a topic, finished work is
 * folded until its group is opened, the one the aggregator cannot reach says
 * 問不到 in its words, and the tab carries a dot. A machine without a
 * measured score shows the published one declared for it, estimated and with a
 * link to its source, or 還沒測速 when there is none.
 */
async function machines(page) {
  const card = (id) => `(document.querySelector('.mcard[data-machine="${id}"]')?.innerText ?? "")`;
  await page.waitFor("the 機器 tab's dot", `document.querySelector('.tabs button[data-tab="machines"] .dot') !== null`);
  await showTab(page, "機器");
  await page.waitFor("the machine cards", `[...document.querySelectorAll(".mcard")].map((el) => el.dataset.machine).join() === "PC-1,PC-2,PC-3,PC-4"`);
  for (const text of ["本 PC", "算力 62", "共 3 件：在跑 1 · 做完還沒收 1 · 狀態不明 1", "j1", "建置", "做了 2 小時", "nightly", "SER-1", "被 j1 占用"]) {
    if (!(await page.evaluate(`${card("PC-1")}.includes(${JSON.stringify(text)})`))) throw new Error(`the PC-1 card must show ${text}:\n${await page.evaluate(card("PC-1"))}`);
  }
  for (const text of ["問不到", "連不上 PC-2。"]) {
    if (!(await page.evaluate(`${card("PC-2")}.includes(${JSON.stringify(text)})`))) throw new Error(`the PC-2 card must show ${text}`);
  }
  for (const text of ["（估計，最強 = 100）", "公布的跑分，不是這台量的：Intel Core i7-13700H", "估計約 6498"]) {
    if (!(await page.evaluate(`${card("PC-3")}.includes(${JSON.stringify(text)})`))) throw new Error(`the PC-3 card must show ${text}:\n${await page.evaluate(card("PC-3"))}`);
  }
  const source = await page.evaluate(`document.querySelector('.mcard[data-machine="PC-3"] a')?.getAttribute("href")`);
  if (source !== "https://a.example/cpu") throw new Error(`the declared score must link its source: ${source}`);
  if (!(await page.evaluate(`${card("PC-4")}.includes("還沒測速")`))) throw new Error("the PC-4 card must say 還沒測速");
  const links = await page.evaluate(`[...document.querySelectorAll('.mcard[data-machine="PC-1"] button')].map((el) => el.textContent).join()`);
  if (links !== "建置") throw new Error(`only the work with a topic links to it: ${links}`);
  const finished = `.mgroup[data-key="work:PC-1:finished"]`;
  if (await page.evaluate(`document.querySelector('${finished}').open`)) throw new Error("finished work starts folded");
  await page.click(`${finished} > summary`, "做完還沒收 1");
  await page.waitFor("the finished work", `${card("PC-1")}.includes("old-job · 停了 1 天")`);
  await noFirstmate(page, "the 機器 tab");
}

/** The memory bar of machine `id`: the last bar of a card without disks. */
const memoryBar = (id) => `[...document.querySelectorAll('.mcard[data-machine="${id}"] .mbar')].at(-1)`;

/** Fails unless `bar`'s two parts are drawn `base` of the track and `used` of the base wide, to a pixel. */
async function drawnBar(page, where, bar, base, used) {
  const drawn = JSON.parse(await page.evaluate(`(() => {
    const track = ${bar};
    return JSON.stringify([track, track.querySelector(".mbar-base"), track.querySelector(".mbar-used")].map((el) => el.getBoundingClientRect().width));
  })()`));
  const [track] = drawn;
  const wanted = [track, track * base, track * base * used];
  if (track < 100 || drawn.some((width, at) => Math.abs(width - wanted[at]) > 1))
    throw new Error(`${where}: the track and the bar's two parts must be ${wanted.join(", ")} px wide, drawn ${drawn.join(", ")}`);
}

/** Rewrites the free memory of machine `id` in what the stub reports. */
function reportFreeMemory(id, availGb) {
  const file = `${process.env.TB_AGG}/plain/main.json`;
  const report = JSON.parse(fs.readFileSync(file, "utf8"));
  report.machines.machines.find((machine) => machine.id === id).resources.memory.linux.avail_gb = availGb;
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(report));
  fs.renameSync(`${file}.tmp`, file);
}

/**
 * The bars on 機器 are drawn as wide as the machines' loads say, and a redraw
 * with a changed load gives the same bar its new width and leaves the others
 * theirs, with nothing the page's Content-Security-Policy blocks.
 */
async function bars(page) {
  await drawnBar(page, "PC-1 with half its memory used", memoryBar("PC-1"), 1, 0.5);
  await drawnBar(page, "PC-4 with a quarter of its memory used", memoryBar("PC-4"), 0.5, 0.25);
  await page.evaluate(`(() => {
    window.__bar = ${memoryBar("PC-1")};
    window.__blocked = [];
    document.addEventListener("securitypolicyviolation", (event) => window.__blocked.push(event.violatedDirective));
    return true;
  })()`);
  reportFreeMemory("PC-1", 2);
  await page.waitFor("PC-1's new free memory", `document.querySelector('.mcard[data-machine="PC-1"]').innerText.includes("可用 2 / 16 GB")`, 15000);
  if (!(await page.evaluate(`window.__bar === ${memoryBar("PC-1")}`))) throw new Error("the redraw must keep PC-1's bar on the page");
  await drawnBar(page, "PC-1 after the redraw", memoryBar("PC-1"), 1, 0.875);
  await drawnBar(page, "PC-4 after the redraw", memoryBar("PC-4"), 0.5, 0.25);
  const blocked = await page.evaluate("window.__blocked.join()");
  if (blocked !== "") throw new Error(`the redraw must set nothing the page's policy blocks: ${blocked}`);
}

async function connected(page) {
  await confirmTheProgram(page);
  await page.waitFor("the fed work", has("建置"));
  await page.waitFor("the two decisions", has("選一個") + " && " + has("沒有議題的決定"), 15000);
  await page.waitFor("the 待辦 count of the two decisions", `document.querySelector('.tabs button[data-tab="wait"] .count').textContent === "2"`);
  await showTab(page, "動態");
  await page.waitFor("the fed workers", has("j1 working"), 15000);
  await everyTab(page, "the home page");

  // 用量 is one line in the header, drawn once and on screen on every tab; it opens the
  // panel with what the aggregator pushed, as it pushed it, and what it left out.
  const line = `(document.querySelector("header .usage-spot > summary")?.innerText ?? "")`;
  await page.waitFor("the 用量 line", `${line}.includes("五小時 42%")`);
  for (const text of ["用量", "帳號 B 讀不到", "今天的花費 3.25 USD", "略過了一部分"]) {
    if (!(await page.evaluate(`${line}.includes(${JSON.stringify(text)})`))) throw new Error(`the 用量 line must show ${text}`);
  }
  if ((await page.evaluate(`document.querySelectorAll(".usage-spot .glance.sev-warn").length`)) !== 1)
    throw new Error("the 用量 line must mark the one current warn metric");
  if ((await page.evaluate(`document.querySelectorAll(".usage-spot, .usage").length`)) !== 2) throw new Error("用量 must be drawn once");
  for (const label of TABS) {
    await showTab(page, label);
    if (!(await page.evaluate(visible("header .usage-spot > summary")))) throw new Error(`the 用量 line must be on screen on ${label}`);
  }
  // The content of a closed <details> still has boxes, so whether it is open is read from `open`.
  const opened = `document.querySelector(".usage-spot").open`;
  const usage = `(document.querySelector(".usage-spot .usage")?.innerText ?? "")`;
  if (await page.evaluate(opened)) throw new Error("the 用量 panel starts closed");
  await page.click(".usage-spot > summary", "用量");
  await page.waitFor("the 用量 panel", `${opened} && ${usage}.includes("42%")`);
  for (const text of ["帳號 A", "五小時", "後重置", "量的", "帳號 B", "讀不到", "這個帳號讀不到", "今天的花費", "3.25 USD", "看板略過了 1 筆"]) {
    if (!(await page.evaluate(`${usage}.includes(${JSON.stringify(text)})`))) throw new Error(`the 用量 panel must show ${text}`);
  }
  const marks = await page.evaluate(`['.usage-spot .usage-item.sev-warn', '.usage-spot .usage-item.stale', '.usage-spot .usage meter'].map((css) => document.querySelectorAll(css).length).join(",")`);
  if (marks !== "1,0,1") throw new Error(`one current warn metric, none stale, one meter for the one percentage: ${marks}`);
  await page.click(".usage-spot > summary", "用量");
  await page.waitFor("the 用量 panel closed", `!${opened}`);
  await machines(page);
  await bars(page);
  // The drag below is done on the 佇列 tab.
  await showTab(page, "佇列");

  // AT10.1: a drag out of later changes the order, and the toast names plain.
  await page.evaluate(dropOnQueue("之後", "normal"));
  await page.waitFor("the toast naming plain", has("會通知 plain"));
  await noFirstmate(page, "the toast");
  const listed = JSON.parse(topic("list", "--json")).find((entry) => entry.id === "later-one");
  if (listed?.queue !== "normal") throw new Error(`list --json must agree with the drag, got ${JSON.stringify(listed)}`);

  // AT10.2: 未分類 (under 動態) offers filing for a worker, answers for a decision, nothing for a queued item.
  await showTab(page, "動態");
  await page.waitFor("the unsorted worker", has("j-loose"));
  const unsorted = await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll(".row, .card, .meta")];
    // The innermost row or card that holds the text.
    const of = (text) => rows.filter((row) => row.textContent.includes(text)).sort((a, b) => a.textContent.length - b.textContent.length)[0];
    const worker = of("j-loose"), decision = of("沒有議題的決定"), queued = of("沒有議題的排隊");
    return [worker?.querySelector("select") !== null && worker !== undefined,
            decision !== undefined && [...decision.querySelectorAll("button")].some((b) => b.textContent === "要"),
            queued !== undefined && queued.querySelector("select, button, input") === null].join(",");
  })()`);
  if (unsorted !== "true,true,true") throw new Error(`未分類 must offer filing, answers, and nothing for a queued item: ${unsorted}`);
  // Every live decision shows at once; none is folded into a queued line.
  await showTab(page, "待辦");
  if (await page.evaluate(has("個決定排隊"))) throw new Error("no decision may wait its turn");

  // AT10.2: the topic page has the timeline with the summary's PR link, the
  // worker question with no answer box, and the queued list with its waiting text.
  await page.click(".topic button", "建置");
  await page.waitFor("the topic page", has("關聯 agent"));
  await page.waitFor("the summary with its PR link", `[...document.querySelectorAll("a")].some((a) => a.href === "https://example.invalid/pr/9")`);
  await page.waitFor("the worker question", has("j2 問 agent 的事"));
  const questionHasInput = await page.evaluate(`[...document.querySelectorAll(".row")].filter((row) => row.innerText.includes("j2 問 agent 的事")).some((row) => row.querySelector("input, textarea") !== null)`);
  if (questionHasInput) throw new Error("a worker question must have no answer box");
  await page.evaluate(`(() => { const s = [...document.querySelectorAll("summary")].find((e) => e.textContent.startsWith("排隊中")); if (s) s.click(); return true; })()`);
  await page.waitFor("the queued item's waiting text", has("停著：等供應商"));
  await noFirstmate(page, "the topic page");

  // AT10.3: a hold answered by its button in two steps reaches the stub.
  await page.click("button", "A");
  await page.waitFor("the confirm step", `document.querySelector(".confirm") !== null`);
  await noFirstmate(page, "the confirm step");
  if (!(await page.evaluate(has("通知 plain")))) throw new Error("the confirm step must name plain");
  await page.click(".confirm button", "送出");
  for (let tries = 0; tries < 60 && !received().some((entry) => entry.kind === "answer"); tries += 1) await sleep(150);
  const answer = received().find((entry) => entry.kind === "answer");
  if (answer?.task !== "h1" || answer?.answer !== "A") throw new Error(`the answer must reach the stub: ${JSON.stringify(answer)}`);
  await page.click("button.link", "回首頁");
  await handsOn(page);
  await cardTools(page);
  await cardMenuOnAPhone(page);

  // AT10.5: the service stopped, then back; a home that stops answering goes stale.
  topic("stop");
  await page.waitFor("the red banner", has("看板服務沒有回應"), 25000);
  topic("open");
  await page.waitFor("the page to recover", `!${has("看板服務沒有回應")}`, 25000);
  // The restarted board must have read w2 once before w2 stops answering; its worker has no topic, so it is under 動態's 未分類.
  await showTab(page, "動態");
  await page.waitFor("w2's worker after the restart", has("w2-job"), 25000);
  fs.writeFileSync(`${process.env.TB_AGG}/control/w2`, "sleep 30\n");
  await page.waitFor("the yellow banner for w2", has("home w2 已經"), 25000);
  fs.rmSync(`${process.env.TB_AGG}/control/w2`);
  await noFirstmate(page, "the banners");

  // AT10.8: a tab open before a code change reloads itself.
  await page.evaluate("window.__beforeTheChange = true");
  execFileSync(process.env.TB_RECOMMIT);
  topic("open");
  await page.waitFor("the page to reload itself", "window.__beforeTheChange !== true", 25000);
  await page.waitFor("the reloaded page", has("建置"));
}

/**
 * On a phone the six parts are tabs at the bottom, in one row that does not
 * scroll, the 佇列 tab shows one lane at a time, and a topic page has no tabs. The tab stays in the URL
 * fragment, and the home page comes back to it.
 */
async function phoneTabs(page) {
  await page.waitFor("the tabs at the bottom", `(() => { const tabs = document.querySelector(".tabs"); return tabs !== null && Math.abs(tabs.getBoundingClientRect().bottom - innerHeight) < 2; })()`);
  const oneRow = `(() => { const tabs = document.querySelector(".tabs"); const tops = [...tabs.querySelectorAll("button")].map((button) => Math.round(button.getBoundingClientRect().top)); return tops.length === 6 && new Set(tops).size === 1 && tabs.scrollWidth <= tabs.clientWidth; })()`;
  if (!(await page.evaluate(oneRow))) throw new Error("the six tabs must fit one row at the bottom");
  if (await page.evaluate(visible(".lanes"))) throw new Error("on a phone 佇列 is a tab of its own, not shown under 待辦");
  await everyTab(page, "the home page on a phone");
  await showTab(page, "更多");
  if (!(await page.evaluate(visible('.pane[data-pane="more"] [data-bar="hashtags"]')))) throw new Error("the hashtag settings belong under 更多");
  await showTab(page, "佇列");
  if ((await page.evaluate("location.hash")) !== "#/f/tab=queue") throw new Error("the tab must be kept in the URL fragment");
  await page.click(".segs button", "暫緩");
  await page.waitFor("only 暫緩's lane", `${visible('.queue[data-queue="later"]')} && !${visible('.queue[data-queue="high"]')} && !${visible('.queue[data-queue="normal"]')}`);
  if (!(await page.evaluate(`[...document.querySelectorAll('.queue[data-queue="later"] .topic')].some((card) => card.getClientRects().length > 0 && card.innerText.includes("二"))`)))
    throw new Error("二 must be on screen in 暫緩's lane");
  await page.click(".segs button", "一般");
  await page.waitFor("only 一般's lane", `${visible('.queue[data-queue="normal"]')} && !${visible('.queue[data-queue="later"]')}`);
}

async function alone(page) {
  await page.setViewport(390, 844);
  await page.waitFor("the board", `document.querySelector('.topic[data-topic="one"]') !== null`);
  await page.waitFor("the not-connected note", `document.querySelector(".not-connected") !== null`);
  await phoneTabs(page);
  await page.evaluate(dropOnQueue("二", "normal"));
  await page.waitFor("一 on screen in 一般", visible('.queue[data-queue="normal"] .topic[data-topic="one"]'));
  await fingerDrags(page);
  await page.click(".topic button", "一");
  await page.waitFor("the topic page", has("關聯 agent"));
  if (await page.evaluate(`document.querySelector(".tabs") !== null`)) throw new Error("a topic page has no tabs");
  await page.type(`[data-key="message:one"]`, "沒人收也要留著");
  await page.click("button", "送給 aggregator");
  await page.waitFor("the waiting message", has("等 aggregator 接上"));
  await sleep(3000);
  await page.click("button.link", "回首頁");
  await page.waitFor("the home page back on 佇列", `${has("優先順序")} && location.hash === "#/f/tab=queue"`);
  const marks = await page.evaluate(`[document.querySelectorAll(".pill.red").length, [...document.querySelectorAll(".banner")].map((b) => b.innerText).join(" | ")].join(" # ")`);
  if (marks !== "0 # ") throw new Error(`nothing connected must show no red mark and no banner: ${marks}`);
  if (!(await page.evaluate(has("沒有接上 aggregator")))) throw new Error("the not-connected note must be shown");
  await noFirstmate(page, "the page with nothing connected");
}

/**
 * By the remote name the board refuses to confirm a program, so right below
 * the not-connected note, on every tab, the page says where to confirm it
 * instead, and no page offers 確認….
 */
async function remote(page) {
  const stand = await serveStandIn({
    listen: Number(process.env.TB_PROXY_PORT),
    boardPort: Number(process.env.TB_BOARD_PORT),
    host: process.env.TB_REMOTE_HOST,
    login: process.env.TB_REMOTE_LOGIN,
  });
  try {
    await page.setViewport(390, 844);
    await page.evaluate(`void location.assign(${JSON.stringify(process.env.TB_REMOTE_URL)})`);
    await page.waitFor("the page by its remote name", `location.hostname === ${JSON.stringify(process.env.TB_REMOTE_HOST)} && document.querySelector(".tabs") !== null`, 20000);
    await page.waitFor("the confirmation's note right below the not-connected note", offerBelowNote, 15000);
    await offerOnEveryTab(page, "the page by its remote name");
    const note = await page.evaluate(`document.querySelector(".program-confirm").innerText`);
    if (!note.startsWith("要接上 plain，") || !note.endsWith("只能在 PC 上確認：在 PC 的瀏覽器打開看板再按「確認…」。"))
      throw new Error(`the page must say where to confirm the program:\n${note}`);
    if (await page.evaluate(`[...document.querySelectorAll("button")].some((button) => button.textContent.startsWith("確認"))`))
      throw new Error("by the remote name the page must offer no 確認…");
    if (received().length !== 0) throw new Error("nothing may reach the program before it is confirmed");
  } finally {
    stand.close();
  }
}

export default async (page) => {
  if (process.env.TB_PAGE_MODE === "alone") await alone(page);
  else if (process.env.TB_PAGE_MODE === "remote") await remote(page);
  else await connected(page);
};
