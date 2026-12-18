// Building blocks shared by the home page and the topic page.
import type {
  AgentView,
  ClosedTodoView,
  HoldView,
  QueuedView,
  QuestionView,
  SummaryView,
  TodoView,
  UpdateView,
} from "#board/view.js";
import type { RecentChange } from "#board/oversight.js";
import type { OptionResult } from "#board/report.js";
import { h, reuse } from "./dom.js";
import type { Child } from "./dom.js";
import { linked } from "./links.js";
import { cardTools } from "./card-menu.js";
import { draftInput, topicName, writePill } from "./fields.js";
import { BAD_WRITES, LIGHT_LABEL, QUEUES, agentName } from "./state.js";
import type { Actions, Page, View, WriteView } from "./state.js";

const SUMMARY_LABEL: Record<string, string> = {
  ready: "就緒",
  report: "報告",
  failed: "失敗",
  landed: "落地",
};
const EVENT_LABEL: Record<string, string> = {
  "task.dispatched": "已派工",
  "task.status": "",
  "task.pr_ready": "PR 就緒",
  "task.merged": "已合併",
  "task.cleaned_up": "已清理",
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function when(epochSeconds: number): string {
  const date = new Date(epochSeconds * 1000);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A time the board stored, as the page shows it: a date alone as MM-DD; null when unreadable. */
function stampWords(stamp: string | null): string | null {
  if (stamp === null) return null;
  const date = /^\d{4}-(\d{2})-(\d{2})$/.exec(stamp);
  if (date !== null) return `${date[1]}-${date[2]}`;
  const ms = Date.parse(stamp);
  return Number.isNaN(ms) ? null : when(ms / 1000);
}

/** A card's 建立 time, then its 最後更新 time only when that shows differently. */
function cardTimes(created: string | null, updated: string | null): Child {
  const made = stampWords(created);
  const changed = stampWords(updated);
  return [
    made === null ? null : h("span", { class: "note" }, `建立 ${made}`),
    changed === null || changed === made
      ? null
      : h("span", { class: "note" }, `最後更新 ${changed}`),
  ];
}

/** A PR link, only for http(s) URLs (links.ts): the text comes from a ledger and must not become a script link. */
export function prLink(url: string | null): Child {
  return url === null ? null : linked(url);
}

export function topicLink(view: View, topic: string | null, actions: Actions): Child {
  if (topic === null) return h("span", { class: "pill" }, "未分類");
  return h("button", { class: "link", onclick: () => actions.open(topic) }, topicName(view, topic));
}

function writeRow(page: Page, actions: Actions, write: WriteView): Child {
  const bad = BAD_WRITES.includes(write.state);
  const key = `resend:${write.id}`;
  const asking = page.pending.has(key);
  return h(
    "div",
    { class: bad ? "wr bad" : "wr" },
    writePill(write),
    " ",
    write.text,
    write.state === "retrying"
      ? h("span", { class: "note" }, `（第 ${write.attempt} 次重試）`)
      : null,
    write.error === null ? null : h("div", { class: "note" }, write.error),
    bad && !asking
      ? h(
          "span",
          { class: "btns" },
          h("button", { onclick: () => actions.resend(write) }, "重送"),
          h("button", { onclick: () => actions.ignore(write) }, "忽略"),
        )
      : null,
    asking
      ? h(
          "div",
          { class: "confirm" },
          "這筆不知道有沒有送到，重送可能會重複送出。",
          h(
            "span",
            { class: "btns" },
            h("button", { class: "danger", onclick: () => actions.confirm(key) }, "還是重送"),
            h("button", { onclick: () => actions.cancel(key) }, "取消"),
          ),
        )
      : null,
  );
}

/** The status lines of the writes that match, newest first, shown where they were sent from. */
export function writeRows(
  page: Page,
  actions: Actions,
  matches: (write: WriteView) => boolean,
  limit = 5,
): Child {
  const writes = (page.view?.writes ?? []).filter(
    (write) => matches(write) && write.state !== "ignored",
  );
  return writes
    .toSorted((a, b) => b.created_at - a.created_at)
    .slice(0, limit)
    .map((write) => writeRow(page, actions, write));
}

/** What the hold records for the option labelled `label`, or undefined when it records nothing for it. */
function optionResult(hold: HoldView, label: string): OptionResult | undefined {
  return hold.option_results?.find((outcome) => outcome.option === label)?.result;
}

/**
 * What sending the option labelled `label` will do to the item, naming the
 * option. A "later" names `until`, the UTC day the board bound the step's code
 * to and will send (api.ts returnDay), or says the day is not here yet.
 */
function optionOutcomeText(label: string, result: OptionResult, until: string | null): string {
  const picked = `選「${label}」：`;
  if (result.kind === "close") return `${picked}送出後這一項就結束，標成完成。`;
  if (result.kind === "release")
    return `${picked}送出後解除等待，這一項回到排隊中，由 ${agentName()} 接著做。`;
  const day = until ?? "日期等看板回覆";
  return `${picked}送出後這一項不結束，先放著；${String(result.days)} 天後（${day}）這個決定再回到你面前。`;
}

/** What sending any answer will do to the item, in the words the card shows. */
function answerOutcomeText(hold: HoldView): string {
  const outcome =
    hold.on_answer === "close"
      ? "送出後這一項就結束，標成完成。"
      : `送出後解除等待，這一項回到排隊中，由 ${agentName()} 接著做。`;
  return hold.on_answer_recorded
    ? outcome
    : `${outcome}（開這個決定時沒有註明答了之後怎麼處理，所以照預設不結束它。）`;
}

function answerConfirm(page: Page, actions: Actions, key: string, hold: HoldView): Child {
  const pending = page.pending.get(key);
  if (pending === undefined) return null;
  // The step shows before the board's code comes (two-step.ts ask); how long it holds comes with the code.
  const seconds = Math.max(0, Math.round((pending.expiresAt - Date.now()) / 1000));
  const holds = Number.isFinite(pending.expiresAt) ? `這次確認還有 ${seconds} 秒有效。` : "";
  const label = String(pending.body["label"] ?? "");
  const result = optionResult(hold, label);
  const until = typeof pending.data["until"] === "string" ? pending.data["until"] : null;
  return h(
    "div",
    { class: "confirm" },
    h("div", {}, `你的答覆：「${String(pending.body["answer"])}」`),
    h(
      "div",
      { class: "note" },
      `會記成你的答覆並通知 ${agentName()}。看板自己不會合併或捨棄。${holds}`,
    ),
    h(
      "div",
      { class: "note outcome" },
      result === undefined ? answerOutcomeText(hold) : optionOutcomeText(label, result, until),
    ),
    h(
      "div",
      { class: "btns" },
      h(
        "button",
        {
          class: "danger",
          disabled: result?.kind === "later" && until === null,
          onclick: () => actions.confirm(key),
        },
        "送出",
      ),
      h("button", { onclick: () => actions.cancel(key) }, "取消"),
    ),
  );
}

/**
 * What a card with no topic shows in its topic's place: 未分類, or, for work the
 * aggregator asks the captain to open as a topic, that question as its own kind.
 */
export function noTopicPill(topicAsk: string | undefined): Child {
  if (topicAsk === undefined) return h("span", { class: "pill" }, "未分類");
  return h("span", { class: "pill ask" }, `問你要不要開議題：${topicAsk}`);
}

/** A decision's topic, or for one with none, what it is and the menu that files it under a topic. */
function holdTopic(view: View, actions: Actions, hold: HoldView): Child {
  if (hold.topic !== null) return topicLink(view, hold.topic, actions);
  return [noTopicPill(hold.topic_ask), fileMenu(view, actions, hold, "歸到…")];
}

function holdMeta(view: View, actions: Actions, hold: HoldView, showTopic: boolean): Child {
  return h(
    "div",
    { class: "meta" },
    showTopic ? holdTopic(view, actions, hold) : null,
    h("span", { class: "pill" }, hold.home),
    cardTimes(hold.hold_set, null),
    hold.live
      ? null
      : h("span", { class: "pill warn" }, linked(`暫緩：${hold.deferred_reason ?? ""}`)),
    hold.stale ? h("span", { class: "pill warn" }, "可能已過時") : null,
  );
}

/** What choosing a topic in each file menu does, as of the render that last placed it. */
const menuChoices = new WeakMap<HTMLElement, (topic: string) => void>();

/** A file menu's prompt and topics, by the menu's data-menu key (sizeMenus builds a full one from it). */
const menuShapes = new Map<string, { words: string; ids: string[]; names: string[] }>();
/** The data-menu key of each prompt and topics, as fileMenu's reuse inputs spell them. */
const menuKeys = new Map<string, string>();
/** How many prompts and topics the page remembers; the topics change a few times a day. */
const MENU_SHAPES_KEPT = 64;
let menuCount = 0;

/** The data-menu key of a menu with this prompt and these topics. */
function menuKeyOf(shape: string, words: string, ids: string[], names: string[]): string {
  const known = menuKeys.get(shape);
  if (known !== undefined) return known;
  menuCount += 1;
  const key = `m${menuCount}`;
  menuKeys.set(shape, key);
  menuShapes.set(key, { words, ids, names });
  if (menuKeys.size > MENU_SHAPES_KEPT) {
    const [oldShape, oldKey] = menuKeys.entries().next().value as [string, string];
    menuKeys.delete(oldShape);
    menuShapes.delete(oldKey);
    menuWidths.delete(oldKey);
  }
  return key;
}
/** The width a full file menu of each data-menu key takes on this page, in px. */
const menuWidths = new Map<string, number>();

function topicOptions(ids: string[], names: string[]): HTMLElement[] {
  return ids.map((id, index) => h("option", { value: id }, names[index]));
}

/**
 * A menu that files one task of one home under the chosen topic, by a tag
 * write. Its topics go in when the captain opens it (a page holds a hundred
 * such menus of sixty topics each, and laying them out cost most of a tab
 * switch); sizeMenus gives it the width the full menu has. It is kept
 * between renders while the topics and their names stay the same (dom.ts
 * reuse).
 */
export function fileMenu(
  view: View,
  actions: Actions,
  target: { home: string; task: string },
  words: string,
): Child {
  const ids = QUEUES.flatMap((queue) => view.queues[queue]);
  const names = ids.map((id) => topicName(view, id));
  const shape = JSON.stringify([words, ids, names]);
  const menuKey = menuKeyOf(shape, words, ids, names);
  const build = (): HTMLElement => {
    const fill = (): void => {
      if (select.childNodes.length !== 1) return;
      for (const option of topicOptions(ids, names)) select.appendChild(option);
    };
    const select = h(
      "select",
      {
        class: "auto",
        "data-menu": menuKey,
        onchange: (event) => {
          const topic = (event.target as HTMLSelectElement).value;
          if (topic !== "") menuChoices.get(select)?.(topic);
        },
        onfocus: fill,
        onpointerdown: fill,
        onmousedown: fill,
        onkeydown: fill,
      },
      h("option", { value: "" }, words),
    );
    return select;
  };
  const refresh = (menu: HTMLElement): void => {
    menuChoices.set(menu, (topic) => actions.tag(target.home, target.task, topic));
    // A kept menu shows its prompt again, as a new one does.
    (menu as HTMLSelectElement).value = "";
  };
  return reuse(`file-menu:${target.home}\t${target.task}`, shape, build, refresh);
}

/**
 * Gives each shown file menu under `root` the width its full menu takes,
 * measured once per prompt and topics with a full menu put next to the
 * first one; a menu not laid out (in a hidden tab) waits for its tab.
 */
export function sizeMenus(root: Element): void {
  for (const select of root.querySelectorAll<HTMLSelectElement>("select[data-menu]")) {
    if (select.style.width !== "") continue;
    const key = select.dataset["menu"] ?? "";
    let width = menuWidths.get(key);
    if (width === undefined) {
      const shape = menuShapes.get(key);
      if (shape === undefined || select.offsetParent === null) continue;
      const full = h(
        "select",
        { class: "auto" },
        h("option", { value: "" }, shape.words),
        topicOptions(shape.ids, shape.names),
      );
      select.after(full);
      width = full.offsetWidth;
      full.remove();
      menuWidths.set(key, width);
    }
    select.style.width = `${width}px`;
  }
}

/** Forgets the measured widths (the page's width or fonts changed) and measures again. */
export function resizeMenus(root: Element): void {
  menuWidths.clear();
  for (const select of root.querySelectorAll<HTMLSelectElement>("select[data-menu]"))
    select.style.width = "";
  sizeMenus(root);
}

/** One backlog item that no worker has been dispatched for. */
export function queuedRow(item: QueuedView): Child {
  return h(
    "div",
    { class: "meta" },
    h("b", {}, item.task),
    h("span", {}, linked(item.title)),
    h("span", { class: "pill" }, item.home),
    h("span", { class: "note" }, item.waiting === null ? "可以派" : item.waiting),
  );
}

/**
 * Queued work that has no topic and no card of its own. A captain hold is a
 * queued item too, but it already shows as a card wherever holds are listed.
 */
export function untaggedQueued(view: View): QueuedView[] {
  const held = new Set(view.holds.map((hold) => `${hold.home}/${hold.task}`));
  return view.queued.filter(
    (item) => item.topic === null && !held.has(`${item.home}/${item.task}`),
  );
}

/** True for a hands-on item the captain still has to act on. */
export function needsCaptain(todo: TodoView): boolean {
  return todo.state !== "claimed";
}

/** The hands-on items, every one on the home page or a topic's own, the ones waiting on the captain first. */
export function liveTodos(view: Pick<View, "todos">, topic?: string): TodoView[] {
  const todos = view.todos.filter((todo) => topic === undefined || todo.topic === topic);
  return [...todos.filter(needsCaptain), ...todos.filter((todo) => !needsCaptain(todo))];
}

/** Copies one command; a browser that refuses gets that block selected, ready for the copy key. */
function copyCommand(command: string, block: HTMLElement, button: HTMLElement): void {
  navigator.clipboard.writeText(command).then(
    () => {
      button.textContent = "已複製";
    },
    () => {
      getSelection()?.selectAllChildren(block);
      button.textContent = "已選取，請按 Ctrl+C（Mac 是 ⌘C）";
    },
  );
}

/**
 * One command in its own block, with a button that copies exactly that
 * command. The button finds the block on the page itself: a render keeps the
 * page's own block and drops the one it built.
 */
function commandBlock(command: string): Child {
  const copy = (event: Event): void => {
    const button = event.currentTarget as HTMLElement;
    copyCommand(command, button.previousElementSibling as HTMLElement, button);
  };
  return h(
    "div",
    { class: "cmd-row" },
    h("pre", { class: "cmd" }, command),
    h("button", { onclick: copy }, "複製指令"),
  );
}

/** One step of a card: its instruction, then the commands to copy for it. */
function todoStep(step: NonNullable<TodoView["steps"]>[number]): Child {
  return h("li", {}, h("div", {}, linked(step.text)), step.commands.map(commandBlock));
}

const TODO_NOTE: Record<TodoView["state"], (reason: string) => Child> = {
  open: () => null,
  claimed: () => h("div", { class: "wr" }, `你已按做完了，等 ${agentName()} 驗證`),
  rejected: (reason) => h("div", { class: "wr bad" }, linked(`${agentName()} 驗證沒過：${reason}`)),
  obsolete: (reason) => h("div", { class: "wr" }, linked(`${agentName()}：不再需要了。${reason}`)),
  unknown: (word) => h("div", { class: "wr bad" }, `看板不認得這個項目的狀態：${word}`),
};

/** Where an item stands, with the word todos.json holds for a state the board does not know. */
function todoNote(todo: TodoView): Child {
  return TODO_NOTE[todo.state](
    todo.state === "unknown" ? (todo.unknown_state ?? "") : (todo.reason ?? ""),
  );
}

function todoButtons(actions: Actions, todo: TodoView, key: string): Child {
  const close = (route: string, answer: string): void =>
    actions.ask(key, route, { task: todo.task, answer });
  if (todo.state === "claimed") return null;
  if (todo.state === "unknown")
    return h(
      "div",
      { class: "btns" },
      h("button", { onclick: () => close("todos/drop", "不做了") }, "不做了"),
    );
  if (todo.state === "obsolete")
    return h(
      "div",
      { class: "btns" },
      h("button", { onclick: () => close("todos/takedown", "撤下") }, "好，撤下"),
    );
  return h(
    "div",
    { class: "btns" },
    h("button", { onclick: () => actions.claim(todo.task) }, "做完了"),
    h("button", { onclick: () => close("todos/drop", "不做了") }, "不做了"),
  );
}

function todoConfirm(page: Page, actions: Actions, key: string): Child {
  const pending = page.pending.get(key);
  if (pending === undefined) return null;
  return h(
    "div",
    { class: "confirm" },
    `會記成你的答覆「${String(pending.body["answer"])}」，這一項就從看板拿掉，並通知 ${agentName()}。`,
    h(
      "div",
      { class: "btns" },
      h("button", { class: "danger", onclick: () => actions.confirm(key) }, "確定"),
      h("button", { onclick: () => actions.cancel(key) }, "取消"),
    ),
  );
}

/**
 * Something the captain has to do by hand: what, any guidance, each command to
 * copy, then each step with its own commands, and where it stands.
 */
export function todoCard(
  page: Page,
  view: View,
  actions: Actions,
  todo: TodoView,
  showTopic: boolean,
): Child {
  const key = `todo:${todo.task}`;
  const subject = {
    kind: "要你動手",
    title: todo.title,
    topic: todo.topic,
    ids: [`項目 ${todo.task}`],
  };
  const tools = cardTools(page, view, actions, subject, true);
  return h(
    "div",
    { class: "card todo", "data-todo": todo.task, "data-key": `card:${key}` },
    tools.buttons,
    h(
      "div",
      { class: "meta" },
      showTopic ? topicLink(view, todo.topic, actions) : null,
      cardTimes(todo.created_at, todo.updated_at),
    ),
    h("b", {}, linked(todo.title)),
    todoNote(todo),
    h("div", {}, linked(todo.what)),
    todo.guidance === "" ? null : h("div", { class: "guide" }, linked(todo.guidance)),
    todo.commands.map(commandBlock),
    todo.steps === undefined ? null : h("ol", { class: "steps" }, todo.steps.map(todoStep)),
    todoButtons(actions, todo, key),
    todoConfirm(page, actions, key),
    tools.panel,
  );
}

export function holdCard(
  page: Page,
  view: View,
  actions: Actions,
  hold: HoldView,
  showTopic: boolean,
): Child {
  const key = `answer:${hold.home}/${hold.task}`;
  const draftKey = `answer-text:${hold.home}/${hold.task}`;
  const ask = (answer: string, label: string): void => {
    if (answer.trim() !== "")
      actions.ask(key, "holds/answer", {
        home: hold.home,
        task: hold.task,
        answer: answer.trim(),
        label,
      });
  };
  const askTyped = (): void => ask(page.drafts.get(draftKey) ?? "", "文字作答");
  const ids = [`home ${hold.home}`, `task ${hold.task}`];
  const subject = { kind: "決定", title: hold.title, topic: hold.topic, ids };
  const tools = cardTools(page, view, actions, subject, false);
  return h(
    "div",
    { class: "card", "data-key": `card:${key}`, "data-hold": `${hold.home}/${hold.task}` },
    tools.buttons,
    holdMeta(view, actions, hold, showTopic),
    h("b", {}, linked(hold.title)),
    h("pre", { class: "q" }, linked(hold.question)),
    h(
      "div",
      { class: "btns" },
      hold.options.map((option) => h("button", { onclick: () => ask(option, option) }, option)),
    ),
    h(
      "div",
      { class: "btns" },
      draftInput(page, actions, draftKey, "用文字回答", askTyped),
      h("button", { onclick: askTyped }, "送出"),
    ),
    answerConfirm(page, actions, key, hold),
    writeRows(
      page,
      actions,
      (write) => write.kind === "answer" && write.home === hold.home && write.task === hold.task,
    ),
    tools.panel,
  );
}

export function questionRow(
  view: View,
  actions: Actions,
  question: QuestionView,
  showTopic: boolean,
): Child {
  return h(
    "div",
    { class: "row" },
    h("span", { class: "pill" }, `${agentName()} 處理中`),
    h("span", { class: "grow" }, linked(`${question.home}/${question.task}：${question.summary}`)),
    showTopic ? topicLink(view, question.topic, actions) : null,
  );
}

export function light(agent: AgentView): Child {
  return [h("span", { class: `dot l-${agent.light}` }), LIGHT_LABEL[agent.light] ?? agent.light];
}

/** What to say about a worker whose harness has not taken its first turn. */
function unstartedNote(agent: AgentView): string {
  const since = agent.updated_at === null ? "" : `${when(agent.updated_at)} 派出後`;
  return `${since}還沒開始第一輪，停太久就是卡在啟動畫面`;
}

/** A worker's row; one with a topic has its card tools, their panels on a line of their own. */
export function agentRow(page: Page, view: View, actions: Actions, agent: AgentView): Child {
  const subject = {
    kind: "工作",
    title: null,
    topic: agent.topic,
    ids: [`home ${agent.home}`, `task ${agent.task}`],
  };
  const tools = cardTools(page, view, actions, subject, true);
  return h(
    "div",
    { class: agent.topic === null ? "row" : "row tooled" },
    h("span", {}, light(agent)),
    h(
      "span",
      { class: "grow" },
      h("b", {}, agent.task),
      " ",
      h("span", { class: "note" }, linked(`${agent.state} ${agent.detail}`)),
      agent.unstarted ? [" ", h("span", { class: "pill warn" }, unstartedNote(agent))] : null,
    ),
    h("span", { class: "pill" }, agent.home),
    agent.stale ? h("span", { class: "pill warn" }, "資料過期") : null,
    topicLink(view, agent.topic, actions),
    tools.buttons,
    tools.panel,
  );
}

export function summaryRow(
  page: Page,
  view: View,
  actions: Actions,
  summary: SummaryView,
  showTopic: boolean,
): Child {
  const subject = {
    kind: "結果",
    title: summary.text,
    topic: summary.topic,
    ids: [`home ${summary.home}`, `task ${summary.task}`],
  };
  const tools = cardTools(page, view, actions, subject, true);
  return h(
    "div",
    { class: summary.kind === "failed" ? "upd summary failed" : "upd summary" },
    tools.buttons,
    h("span", { class: "t" }, when(summary.ts)),
    h("span", { class: "pill" }, SUMMARY_LABEL[summary.kind] ?? summary.kind),
    " ",
    showTopic ? [topicLink(view, summary.topic, actions), " "] : null,
    h("span", { class: "note" }, `${summary.home}/${summary.task}`),
    h("div", {}, linked(summary.text)),
    prLink(summary.pr),
    tools.panel,
  );
}

/** What a ledger line is, with 「（還沒有摘要）」 while its summary has not come; "" for other lines. */
export function ledgerLabel(update: UpdateView): string {
  if (update.source !== "ledger") return "";
  const label = EVENT_LABEL[update.event] ?? update.event;
  return update.no_summary === true ? `${label}（還沒有摘要）` : label;
}

export function updateRow(update: UpdateView): Child {
  const ledger = update.source === "ledger";
  const label = ledgerLabel(update);
  return h(
    "div",
    { class: ledger ? "upd" : "upd system" },
    h("span", { class: "t" }, when(update.ts)),
    update.task === null
      ? null
      : h("span", { class: "note" }, `${update.home ?? ""}/${update.task} `),
    linked([label, update.text].filter((part) => part !== "").join(" ")),
    update.pr === null ? null : [" ", prLink(update.pr)],
  );
}

/** Something that closed: when, its closing line, whose (a decision's home and task), its records. */
export interface ClosedEntry {
  key: string;
  ts: number;
  home: string | null;
  task: string | null;
  text: string;
  records: UpdateView[];
}

/** One closed thing: its closing line, opening to every record of its life on the board. */
function closedRow(entry: ClosedEntry): Child {
  return h(
    "details",
    { class: "closed", "data-key": entry.key },
    h(
      "summary",
      {},
      h("span", { class: "t" }, when(entry.ts)),
      entry.task === null
        ? null
        : h("span", { class: "note" }, `${entry.home ?? ""}/${entry.task} `),
      linked(entry.text),
    ),
    entry.records.map(updateRow),
  );
}

/** 已關 N: what closed, folded by default, newest first; nothing when nothing closed. */
export function closedFold(key: string, entries: ClosedEntry[]): Child {
  if (entries.length === 0) return null;
  return h(
    "details",
    { "data-key": key },
    h("summary", {}, `已關 ${entries.length}`),
    entries.map(closedRow),
  );
}

/** The closed hands-on items as fold rows, each row's key starting with `prefix`. */
export function closedTodoEntries(prefix: string, closed: ClosedTodoView[]): ClosedEntry[] {
  return closed.map((entry) => ({
    key: `${prefix}:${entry.item}:${entry.ts}`,
    ts: entry.ts,
    home: null,
    task: null,
    text: entry.text,
    records: entry.records,
  }));
}

/** What a list of the agent's recent changes to one feature shows, and where its buttons go. */
export interface RecentList {
  title: string;
  changes: RecentChange[];
  /** The routes of 撤回 (with the change's rid) and of 看過了. */
  revert: string;
  seen: string;
}

/** The agent's recent changes, each with 撤回 (or 已撤回), and one 看過了 for them all. */
export function recentCard(view: View, actions: Actions, list: RecentList): Child {
  return h(
    "div",
    { class: "card" },
    h("h3", {}, list.title),
    list.changes.map((change) =>
      h(
        "div",
        { class: "row" },
        h("span", { class: "t note" }, when(change.ts)),
        h("span", { class: "grow" }, change.text),
        change.topic === null ? null : topicLink(view, change.topic, actions),
        change.reverted
          ? h("span", { class: "note" }, "已撤回")
          : h("button", { onclick: () => actions.send(list.revert, { rid: change.rid }) }, "撤回"),
      ),
    ),
    h(
      "div",
      { class: "btns" },
      h("button", { onclick: () => actions.send(list.seen, {}) }, "看過了"),
    ),
  );
}

/** One row of a settings table. */
export interface SettingRow {
  label: string;
  current: string;
  fallback: string;
  control: Child;
}

/** Each setting with its current value, its default and the control that changes it. */
export function settingsTable(rows: SettingRow[]): Child {
  return h(
    "table",
    { class: "settings" },
    h("tr", {}, h("th", {}, "設定"), h("th", {}, "現在"), h("th", {}, "預設"), h("th", {}, "")),
    rows.map((row) =>
      h(
        "tr",
        {},
        h("td", {}, row.label),
        h("td", { "data-label": "現在" }, row.current),
        h("td", { "data-label": "預設" }, row.fallback),
        h("td", {}, row.control),
      ),
    ),
  );
}
