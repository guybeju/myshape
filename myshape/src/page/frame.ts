// The page around the content: header, the banners that say what is wrong, and
// the choice between the home page and a topic page. The programs waiting for
// the captain's confirmation go right below the not-connected note, so every
// tab and topic page shows them; 用量 goes in the home page's header, so every
// tab shows it.
import { h, startRender } from "./dom.js";
import type { Child } from "./dom.js";
import { hasFilter } from "./filter.js";
import type { Tab } from "./filter.js";
import { home, paneContent } from "./home.js";
import { currentTopic } from "./state.js";
import type { Actions, Page, ProgramView, View } from "./state.js";
import { FILTER_PANEL } from "./tags.js";
import { topicPage } from "./topic.js";
import { usageSpot } from "./usage.js";

function staleBanner(view: View): Child {
  return view.homes
    .filter(
      (entry) =>
        entry.stale && entry.last_ok_seconds_ago !== null && entry.version !== "unreported",
    )
    .map((entry) =>
      h(
        "div",
        { class: "banner warn" },
        `home ${entry.id} 已經 ${Math.round((entry.last_ok_seconds_ago ?? 0) / 60)} 分鐘沒有更新：它的 agent 燈號顯示「未知」，待決事項可能已過時。`,
        entry.error === null ? null : h("span", { class: "note" }, ` ${entry.error}`),
      ),
    );
}

/** The board's own words for a home whose code differs; the aggregator may add its advice. */
function versionNote(view: View, entry: View["homes"][number]): string | null {
  switch (entry.version) {
    case "unreported":
      return entry.error ?? "這個 home 現在無法回報";
    case "incompatible": {
      const hint = view.aggregator.update_hint;
      return `版本不相容，它的資料沒有被使用${hint === null ? "。" : `：${hint}`}`;
    }
    case "different":
      return "版本和主 home 不同（通常只是更新還沒傳到），資料照常使用。";
    default:
      return null;
  }
}

function versionBanner(view: View): Child {
  return view.homes.map((entry) => {
    const note = versionNote(view, entry);
    return note === null ? null : h("div", { class: "banner warn" }, `home ${entry.id}：${note}`);
  });
}

/** A home whose ledger is off, only when the aggregator said what to do about it. */
function ledgerBanner(view: View): Child {
  return view.homes
    .filter((entry) => entry.ledger_enabled === false && entry.ledger_hint !== null)
    .map((entry) => h("div", { class: "banner warn" }, entry.ledger_hint));
}

/** Nothing is on the other side: a plain note, since nothing on the page is lost. */
function notConnectedNote(view: View): Child {
  if (view.aggregator.connected) return null;
  return h(
    "p",
    { class: "note not-connected" },
    `沒有接上 aggregator（${view.aggregator.unavailable ?? ""}）。頁面上的動作照常完成；要送出的會等它接上之後依序送出。`,
  );
}

const ROLE_WORD: Record<ProgramView["roles"][number], string> = { feed: "讀取", deliver: "送出" };

/** Whether the page was opened by one of the PC's own names: the board confirms programs only there. */
function onThePc(): boolean {
  return location.hostname === "127.0.0.1" || location.hostname === "localhost";
}

/** The first step's button; under the remote name the board refuses it, so the page says where to go instead. */
function confirmStart(actions: Actions, key: string, role: ProgramView["roles"][number]): Child {
  if (!onThePc()) return "只能在 PC 上確認：在 PC 的瀏覽器打開看板再按「確認…」。";
  return h("button", { onclick: () => actions.ask(key, "programs/confirm", { role }) }, "確認…");
}

/**
 * Why a program needs the captain's confirmation. A drive-letter path comes
 * only from a board on Windows, where no program is exempt, so there the
 * bin/ reason would be wrong. The pattern is binding.ts WINDOWS_PATH, the
 * only whole path a Windows board runs or confirms; the page cannot import
 * the service's modules, so it is repeated here (frame.test.ts compares them).
 */
function confirmReason(program: string): string {
  return /^[A-Za-z]:[\\/][^:]*$/.test(program)
    ? "。Windows 上看板執行的每一支程式都要你確認一次才會執行。"
    : "。這支程式不是看板程式目錄 bin/ 裡、和 commit 相同的檔，要你確認一次才會執行。";
}

/**
 * A program the board may run only once the captain confirms it, in two
 * steps that show its full path; the board checks both steps against the
 * program and binding as they are then.
 */
function programConfirm(page: Page, view: View, actions: Actions, program: ProgramView): Child {
  const name = view.aggregator.binding?.name ?? "aggregator";
  const roles = program.roles.map((role) => ROLE_WORD[role]).join("與");
  const key = `program:${program.path}`;
  const role = program.roles[0] ?? "deliver";
  if (!page.pending.has(key)) {
    return h(
      "p",
      { class: "note program-confirm" },
      `要接上 ${name}，看板得在${roles}時執行 `,
      h("code", {}, program.path),
      confirmReason(program.path),
      confirmStart(actions, key, role),
    );
  }
  return h(
    "div",
    { class: "confirm" },
    `確定讓看板在每次${roles}時執行 `,
    h("code", {}, program.path),
    ` 嗎？確認的是它現在的內容（SHA-256 ${program.sha256}）與 config/myshape-aggregator.json 現在的內容；之後兩者有一個改了，看板就不執行，再問你一次。`,
    h(
      "span",
      { class: "btns" },
      h("button", { class: "danger", onclick: () => actions.confirm(key) }, "確定執行"),
      h("button", { onclick: () => actions.cancel(key) }, "取消"),
    ),
  );
}

/**
 * The not-connected note and, right below it, each program waiting for the
 * captain's confirmation: the note says why nothing is connected, the
 * confirmation is how to connect. Both are notes, not banners, though drawn
 * among them, first.
 */
function connectionNotes(page: Page, view: View, actions: Actions): Child {
  return [
    notConnectedNote(view),
    view.aggregator.confirm.map((program) => programConfirm(page, view, actions, program)),
  ];
}

function banners(page: Page, actions: Actions): Child {
  const view = page.view;
  return [
    page.tokenBad
      ? h(
          "div",
          { class: "banner" },
          "token 已重置或無效，請在終端機重新跑 ",
          h("code", {}, "bin/myshape.sh open"),
        )
      : null,
    page.down
      ? h(
          "div",
          { class: "banner" },
          "看板服務沒有回應。畫面是最後拿到的資料，現在送不出東西。請在終端機跑 ",
          h("code", {}, "bin/myshape.sh open"),
        )
      : null,
    view === null
      ? null
      : [
          connectionNotes(page, view, actions),
          staleBanner(view),
          versionBanner(view),
          ledgerBanner(view),
        ],
    page.notice === null
      ? null
      : h(
          "div",
          { class: "banner warn" },
          page.notice,
          " ",
          h("button", { class: "link", onclick: () => actions.cancel("notice") }, "知道了"),
        ),
  ];
}

/** The header's 篩選: it opens the filter panel and says when a filter is on. */
function filterButton(page: Page, actions: Actions): Child {
  const [look, word] = hasFilter(page.filter) ? ["primary", "篩選中"] : ["", "篩選"];
  return h(
    "button",
    { class: look, "data-open": FILTER_PANEL, onclick: () => actions.toggle(FILTER_PANEL) },
    word,
  );
}

/** Whether the home page is on screen: the filter applies only there. */
function onTheHomePage(page: Page, topic: string | null): boolean {
  return page.view !== null && topic === null;
}

/** 用量 on the home page: in the header beside 篩選 on a wide screen, above the tabs on a narrow one. */
function homeUsage(page: Page, topic: string | null): Child {
  return page.view === null || topic !== null ? null : usageSpot(page.view.metrics, Date.now());
}

function header(page: Page, actions: Actions, topic: string | null): Child {
  return h(
    "header",
    {},
    h("h1", {}, h("button", { class: "link", onclick: () => actions.open(null) }, "議題看板")),
    h("span", { class: "spacer" }),
    homeUsage(page, topic),
    h("span", { class: "note poll-note" }, page.sending > 0 ? "送出中…" : "每 5 秒自動更新"),
    onTheHomePage(page, topic) ? filterButton(page, actions) : null,
    h("button", { onclick: actions.refresh }, "立刻更新"),
  );
}

function loading(page: Page): Child {
  return h("p", { class: "note" }, page.tokenBad || page.down ? "" : "載入中…");
}

function content(page: Page, view: View, actions: Actions, topic: string | null): Child {
  return topic === null ? home(page, view, actions) : topicPage(page, view, actions, topic);
}

/** One pane of the home page as a full redraw would build it now (board.ts brings hidden panes up to date). */
export function homePane(page: Page, actions: Actions, tab: Tab): Child {
  if (page.view === null) return null;
  return paneContent(page, page.view, actions, tab);
}

export function frame(page: Page, actions: Actions): Child {
  startRender();
  const topic = currentTopic();
  return [
    header(page, actions, topic),
    banners(page, actions),
    h("main", {}, page.view === null ? loading(page) : content(page, page.view, actions, topic)),
  ];
}
