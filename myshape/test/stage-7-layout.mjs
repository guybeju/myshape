// The page at a phone's width and in each colour scheme, run by browser.mjs in
// a headless Firefox for stage-7-page.sh: at 390 px nothing reaches past the
// window's edge on any of the home page's tabs, with the schedule settings
// open under 排程 and the deadline and hashtag settings under 更多, and on the
// topic page, a schedule's long note scrolls in its own place below the
// schedule's lines, and the 佇列 tab shows one lane as wide as the page; at 1300 px
// it shows its three lanes side by side, none scrolling on its own. 佇列 is a
// tab of its own at both widths. The 用量 line is on screen on every tab: in
// the header at 1300 px, just above the tabs, two lines at most, at 390 px.
// With TB_COLOR_SCHEME=dark the page must be dark at both widths and keep no
// white background. With TB_SHOTS set to a directory, each width is saved
// there as <scheme>-<width>-<page>.png for a person to look at.
import path from "node:path";

const has = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const scheme = process.env.TB_COLOR_SCHEME ?? "light";
const NARROW = [390, 844];
const WIDE = [1300, 950];

async function resize(page, [width, height]) {
  await page.setViewport(width, height);
  await page.waitFor(`the window at ${width} px`, `innerWidth === ${width}`);
  await sleep(300);
}

async function shot(page, name) {
  const dir = process.env.TB_SHOTS;
  if (dir) await page.screenshot(path.join(dir, `${scheme}-${name}.png`));
}

/** Fails when the page scrolls sideways or any element reaches past the window's right edge. */
async function fitsTheWidth(page, where) {
  const report = JSON.parse(await page.evaluate(`(() => {
    const width = document.documentElement.clientWidth;
    const over = [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > width + 0.5)
      .map((el) => el.tagName.toLowerCase() + (typeof el.className === "string" && el.className !== "" ? "." + el.className.split(" ").join(".") : ""));
    return JSON.stringify({ width, scroll: document.documentElement.scrollWidth, over: over.slice(0, 5) });
  })()`));
  if (report.scroll > report.width || report.over.length > 0) {
    throw new Error(`${where} must fit ${report.width} px: scrollWidth ${report.scroll}, past the edge: ${report.over.join(", ")}`);
  }
}

/**
 * Where 佇列's lanes are on screen: hidden (another tab is shown), one lane as
 * wide as the page, or the three side by side, left to right in one row.
 */
const lanePlace = `(() => {
  const shown = [...document.querySelectorAll(".lanes > .lane")].map((lane) => lane.getBoundingClientRect()).filter((box) => box.width > 0);
  if (shown.length === 0) return "hidden";
  if (shown.length === 1) return shown[0].width > document.documentElement.clientWidth - 40 ? "one" : "one, narrower than the page";
  const row = shown.every((box, at) => at === 0 || (Math.abs(box.top - shown[0].top) < 1 && box.left >= shown[at - 1].right));
  return shown.length === 3 && row ? "three" : \`\${shown.length} not in one row\`;
})()`;

/** How many queue lists scroll on their own; the page scrolls as a whole instead. */
const listsThatScroll = `[...document.querySelectorAll(".queue .list")].filter((list) => ["auto", "scroll"].includes(getComputedStyle(list).overflowY)).length`;

/**
 * Fails unless the one note on screen is text with its line breaks, low enough
 * to scroll in its own place, and below the schedule's time inside `around`.
 */
async function noteKeepsItsPlace(page, around, where) {
  const found = JSON.parse(await page.evaluate(`(() => {
    const notes = [...document.querySelectorAll(".series-note")].filter((note) => note.getClientRects().length > 0);
    const note = notes[0], box = note?.getBoundingClientRect();
    const time = [...(note?.closest(${JSON.stringify(around)})?.querySelectorAll("*") ?? [])]
      .find((el) => el.children.length === 0 && el.textContent.includes("09:00"))?.getBoundingClientRect();
    return JSON.stringify({ notes: notes.length, lines: note?.innerText.split("\\n").length, markup: note?.children.length,
      low: box?.height <= 200 && note?.scrollHeight > note?.clientHeight, below: time?.bottom <= box?.top });
  })()`));
  const wanted = { notes: 1, lines: 42, markup: 0, low: true, below: true };
  if (JSON.stringify(found) !== JSON.stringify(wanted))
    throw new Error(`${where}: the note must be ${JSON.stringify(wanted)}, got ${JSON.stringify(found)}`);
}

/** Shows a part of the home page by its tab, as the captain does. */
async function showTab(page, label) {
  await page.click(".tabs button", label);
  await page.waitFor(`the ${label} tab`, `document.querySelector(".tabs button.on")?.textContent.startsWith(${JSON.stringify(label)}) === true`);
}

/** In dark: the scheme is seen, the body is dark, and nothing keeps a white background. */
async function checkScheme(page, where) {
  const report = JSON.parse(await page.evaluate(`(() => {
    const rgb = (css) => (css.match(/[0-9.]+/g) ?? []).map(Number);
    const [r, g, b] = rgb(getComputedStyle(document.body).backgroundColor);
    const white = [...document.querySelectorAll("body *")]
      .filter((el) => { const [r, g, b, a = 1] = rgb(getComputedStyle(el).backgroundColor); return r === 255 && g === 255 && b === 255 && a > 0; })
      .map((el) => el.tagName.toLowerCase() + "." + el.className);
    return JSON.stringify({ dark: matchMedia("(prefers-color-scheme: dark)").matches, light: (r + g + b) / 3, white: white.slice(0, 5) });
  })()`));
  if (scheme === "dark") {
    if (!report.dark) throw new Error(`${where}: the page must see prefers-color-scheme: dark`);
    if (report.light > 60) throw new Error(`${where}: the dark page's background must be dark, its mean channel is ${report.light}`);
    if (report.white.length > 0) throw new Error(`${where}: nothing may keep a white background in dark: ${report.white.join(", ")}`);
  } else if (report.dark) {
    throw new Error(`${where}: the page must not see prefers-color-scheme: dark`);
  }
}

/**
 * Opens the schedule settings panel under 排程 and checks that tab fits, then
 * the deadline settings and the hashtag settings panel under 更多. Ends on 更多.
 */
async function openTheSettings(page) {
  await showTab(page, "排程");
  await page.click('.pane[data-pane="schedules"] button.link', "排程設定");
  await page.waitFor("the schedule settings table", `document.querySelectorAll('.pane[data-pane="schedules"] table.settings').length === 1`);
  await fitsTheWidth(page, "the 排程 tab with its settings open");
  await checkScheme(page, "the 排程 tab with its settings open at 390 px");
  await showTab(page, "更多");
  await page.evaluate(`document.querySelector('details[data-key="lifecycle-settings"]').open = true`);
  await page.click('.pane[data-pane="more"] button.link', "hashtag 設定");
  await page.waitFor("the settings tables", `document.querySelectorAll("table.settings").length === 2`);
  const rows = await page.evaluate(`document.querySelectorAll('details[data-key="lifecycle-settings"] .row input.days').length`);
  if (rows === 0) throw new Error("the deadline settings must show their inputs");
}

/**
 * Where the 用量 line is: "header" when on screen in the header's row, "above
 * the tabs" when on screen, at most two lines high, with its bottom on the top
 * of the tabs at the foot of the window, or what is wrong.
 */
const usagePlace = `(() => {
  const line = document.querySelector(".usage-spot > summary");
  if (line === null || line.getClientRects().length === 0) return "not on screen";
  const box = document.querySelector(".usage-spot").getBoundingClientRect();
  const header = document.querySelector("header").getBoundingClientRect();
  if (box.top >= header.top && box.bottom <= header.bottom) return "header";
  const tabs = document.querySelector(".tabs").getBoundingClientRect();
  const lines = Math.round(document.querySelector(".usage-spot .line").getBoundingClientRect().height / parseFloat(getComputedStyle(line).lineHeight));
  if (Math.abs(box.bottom - tabs.top) > 2) return \`\${box.bottom} px is not the tabs' top \${tabs.top}\`;
  return lines <= 2 ? "above the tabs" : \`\${lines} lines\`;
})()`;

/** The 用量 line is at `place` on every tab of the home page. Ends on 待辦. */
async function usageOnEveryTab(page, place, width) {
  for (const label of ["待辦", "佇列", "排程", "動態", "更多"]) {
    await showTab(page, label);
    const found = await page.evaluate(usagePlace);
    if (found !== place) throw new Error(`at ${width} px on ${label} the 用量 line must be ${place}, got ${found}`);
  }
  await showTab(page, "待辦");
}

/** Every set of order buttons: the tab it is in, and whether it is on screen. */
const orderSeen = `JSON.stringify([...document.querySelectorAll(".order")].map((box) => [box.closest(".pane")?.dataset.pane ?? "none", box.getClientRects().length > 0]))`;

export default async (page) => {
  await page.waitFor("the board", has("優先順序"));
  await page.waitFor("the 用量 line", `document.querySelector(".usage-spot") !== null`, 15000);
  await usageOnEveryTab(page, "header", 1300);
  await checkScheme(page, "the home page at 1300 px");
  await shot(page, "1300-home");
  // One set of order buttons, at the top of 待辦, at every width (spec/card-sort.markdown decision 12).
  const wideOrder = await page.evaluate(orderSeen);
  if (wideOrder !== JSON.stringify([["wait", true]])) throw new Error(`at 1300 px the one set of order buttons heads 待辦, got ${wideOrder}`);
  if ((await page.evaluate(lanePlace)) !== "hidden") throw new Error("at 1300 px 佇列 is a tab of its own, not beside 待辦");
  await showTab(page, "佇列");
  const wideLanes = await page.evaluate(lanePlace);
  if (wideLanes !== "three") throw new Error(`at 1300 px the 佇列 tab shows its three lanes side by side, got ${wideLanes}`);
  if ((await page.evaluate(listsThatScroll)) !== 0) throw new Error("no lane may scroll on its own");
  if ((await page.evaluate(orderSeen)) !== JSON.stringify([["wait", false]])) throw new Error("the 佇列 tab has no order buttons");
  await fitsTheWidth(page, "the 佇列 tab at 1300 px");
  await shot(page, "1300-queue");
  await showTab(page, "待辦");

  await resize(page, NARROW);
  if ((await page.evaluate(lanePlace)) !== "hidden") throw new Error("at 390 px 佇列 is a tab of its own, not under 待辦");
  await usageOnEveryTab(page, "above the tabs", 390);
  for (const label of ["待辦", "佇列", "排程", "動態"]) {
    await showTab(page, label);
    await fitsTheWidth(page, `the ${label} tab`);
    await checkScheme(page, `the ${label} tab at 390 px`);
  }
  await showTab(page, "待辦");
  const narrowOrder = await page.evaluate(orderSeen);
  if (narrowOrder !== JSON.stringify([["wait", true]])) throw new Error(`at 390 px the one set of order buttons heads 待辦, got ${narrowOrder}`);
  await showTab(page, "佇列");
  if ((await page.evaluate(lanePlace)) !== "one") throw new Error("at 390 px the 佇列 tab must show one lane as wide as the page (C42)");
  if ((await page.evaluate(listsThatScroll)) !== 0) throw new Error("no lane may scroll on its own");
  await shot(page, "390-queue");
  await showTab(page, "排程");
  await noteKeepsItsPlace(page, ".card", "the 排程 tab at 390 px");
  await shot(page, "390-schedules");
  await page.click(".card[data-schedule] button", "排程的議題");
  await page.waitFor("the scheduled topic's page", `document.querySelector('section[data-section="schedule"]') !== null`);
  await noteKeepsItsPlace(page, "section", "the topic page at 390 px");
  await fitsTheWidth(page, "the page of a topic with a schedule");
  await checkScheme(page, "the page of a topic with a schedule at 390 px");
  await shot(page, "390-schedule-topic");
  await page.click("button.link", "回首頁");
  await page.waitFor("the home page again", `document.querySelector(".tabs") !== null`);
  await openTheSettings(page);
  await fitsTheWidth(page, "the home page with its settings open");
  await checkScheme(page, "the home page at 390 px");
  await shot(page, "390-home");

  await page.click(".topic button", "窄螢幕");
  await page.waitFor("the topic page", has("關聯 agent"));
  const labels = await page.evaluate(`[...document.querySelectorAll("button.edit")].map((b) => b.getAttribute("aria-label")).join(",")`);
  if (labels !== "編輯名稱,編輯目標") throw new Error(`the name and goal must each have a labelled edit button: ${labels}`);
  await fitsTheWidth(page, "the topic page");
  await checkScheme(page, "the topic page at 390 px");
  await shot(page, "390-topic");

  await page.click("button.link", "回首頁");
  await page.waitFor("the home page back on 更多", `${has("期限設定")} && document.querySelector(".tabs") !== null`);
  await resize(page, WIDE);
  await showTab(page, "佇列");
  if ((await page.evaluate(lanePlace)) !== "three") throw new Error("back at 1300 px the 佇列 tab shows its three lanes side by side");
};
