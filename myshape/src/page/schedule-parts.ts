// The schedules on the page: the home page's 排程 tab (the line with the
// agent's recent schedule changes and the schedule settings panel, the 現在
// strip and every schedule's card), and a topic page's schedule section with
// its record strip.
// The board orders the strip and gives every local time (schedule-view.ts).
// None of these cards is a .topic in a .queue, so none can be dragged.
import type { NowEntry, ScheduleCard, StripCell } from "#board/schedule-view.js";
import type { Weekday } from "#board/schedule-time.js";
import { h } from "./dom.js";
import type { Child } from "./dom.js";
import { cardTools } from "./card-menu.js";
import { draftInput } from "./fields.js";
import { recentCard, settingsTable, topicLink } from "./parts.js";
import type { SettingRow } from "./parts.js";
import {
  FORM_DAYS,
  STATE_LABEL,
  askedLabel,
  awaitingEnableCount,
  enableLabel,
  flipDay,
  formBody,
  formDays,
  formHints,
  lastMissed,
  lockLabel,
  listedMarked,
  listedSeries,
  liveNow,
  nextLine,
  untilLine,
  outcomeLabel,
  rtHint,
  runnerLine,
  scheduleOn,
  settingWords,
  silentReason,
  stripHeading,
} from "./schedules.js";
import { linked } from "./links.js";
import { hasResult, resultLines, standsOut } from "./schedule-results.js";
import { agentName } from "./state.js";
import type { Actions, Page, View } from "./state.js";

type Settings = View["schedules"]["settings"];
type Rt = NowEntry["rt"];

function rtPill(rt: Rt): Child {
  return rt === "none" ? null : h("span", { class: `pill rt ${rt}` }, rt);
}

function rtNote(rt: Rt): Child {
  const hint = rtHint(rt, agentName());
  return hint === null ? null : h("div", { class: "note" }, hint);
}

/**
 * The note for the agent that runs the schedule next, as it was written. It
 * comes after the schedule's own lines, and a long one scrolls in its place.
 */
function seriesNote(card: ScheduleCard): Child {
  if (card.note === null) return null;
  return [
    h("div", { class: "note" }, "給接手的 agent 的備註："),
    h("div", { class: "series-note" }, linked(card.note)),
  ];
}

/** The captain's 這一場結束: asked once on the page, then done or skipped. */
function closeButtons(page: Page, actions: Actions, key: string): Child {
  const ask = `close:${key}`;
  if (!page.open.has(ask))
    return h(
      "div",
      { class: "btns" },
      h("button", { onclick: () => actions.toggle(ask) }, "這一場結束…"),
    );
  const close = (outcome: "done" | "skipped"): void => {
    actions.toggle(ask);
    actions.send("schedules/close", { key, outcome });
  };
  return h(
    "div",
    { class: "confirm" },
    `結束之後這一場離開「現在」，不能再開；已經送過通知的，看板會告訴 ${agentName()} 不用準備了。`,
    h(
      "div",
      { class: "btns" },
      h("button", { class: "danger", onclick: () => close("done") }, "標成做完"),
      h("button", { class: "danger", onclick: () => close("skipped") }, "標成跳過"),
      h("button", { onclick: () => actions.toggle(ask) }, "取消"),
    ),
  );
}

function takenLine(entry: NowEntry): Child {
  if (entry.taken_local === null) return null;
  const note = entry.note === null ? "" : `：${entry.note}`;
  return h("div", {}, `${agentName()} ${entry.taken_local} 接了${note}`);
}

function nowCard(page: Page, view: View, actions: Actions, entry: NowEntry): Child {
  const subject = {
    kind: "排程",
    title: entry.title,
    topic: entry.topic,
    ids: [`這一場 ${entry.key}`],
  };
  const tools = cardTools(page, view, actions, subject, true);
  return h(
    "div",
    { class: `card occ ${entry.rt}`, "data-occurrence": entry.key },
    tools.buttons,
    h(
      "div",
      { class: "meta" },
      topicLink(view, entry.topic, actions),
      h("span", {}, entry.local),
      h("span", { class: `pill ${entry.state}` }, STATE_LABEL[entry.state]),
      rtPill(entry.rt),
    ),
    rtNote(entry.rt),
    takenLine(entry),
    h("div", { class: "note" }, `最晚 ${entry.closes_local} 結束`),
    closeButtons(page, actions, entry.key),
    tools.panel,
  );
}

/** 現在: the open occurrences, only while one is open. The hashtag filter never hides it. */
function nowStrip(page: Page, view: View, actions: Actions): Child {
  const open = liveNow(view.schedules, Date.now());
  if (open.length === 0) return null;
  return h(
    "div",
    { class: "now", "data-strip": "now" },
    h("h3", {}, "現在"),
    open.map((entry) => nowCard(page, view, actions, entry)),
  );
}

/** The marks a schedule's card carries: 新, why it is silent, a missed last one, its rt. */
function marks(view: View, card: ScheduleCard): Child {
  const silent = silentReason(card, view.schedules.settings.all_paused);
  return [
    card.new ? h("span", { class: "pill new" }, "新") : null,
    silent === null ? null : h("span", { class: "pill warn" }, silent),
    card.open === null ? null : h("span", { class: "pill" }, "這一場開著"),
    lastMissed(card) ? h("span", { class: "pill warn" }, "上一場錯過") : null,
    rtPill(card.rt),
  ];
}

/**
 * 排程: a card for each of `cards`, the scheduled topics. They stay in 暫緩;
 * their time, not a drag, brings them into 現在. A card waiting for 啟用 has
 * the topic page's 啟用 button too.
 */
function scheduleColumn(page: Page, view: View, actions: Actions, cards: ScheduleCard[]): Child {
  return h(
    "div",
    { class: "schedules", "data-column": "schedules" },
    h("h3", {}, "排程（照時間進「現在」）"),
    cards.length === 0 ? h("div", { class: "note" }, "沒有排程。") : null,
    cards.map((card) => scheduleCard(page, view, actions, card)),
  );
}

/** One scheduled topic's card in 排程; one waiting for 啟用 has the topic page's 啟用 button too. */
function scheduleCard(page: Page, view: View, actions: Actions, card: ScheduleCard): Child {
  const subject = { kind: "排程", title: card.title, topic: card.topic, ids: [`排程 ${card.id}`] };
  const tools = cardTools(page, view, actions, subject, true);
  return h(
    "div",
    { class: "card", "data-schedule": card.id },
    tools.buttons,
    topicLink(view, card.topic, actions),
    h("div", { class: "note" }, nextLine(card)),
    h("div", { class: "meta" }, marks(view, card)),
    // checked here too, so a card that does not wait has no empty .btns row
    card.awaiting_enable ? h("div", { class: "btns" }, enableButton(view, actions, card)) : null,
    seriesNote(card),
    tools.panel,
  );
}

/**
 * Who runs a marked topic: 由 <the runner, linked> 跑, its cadence, and a
 * warning when the runner is archived or gone. Nothing for an unmarked topic.
 */
function runsLine(view: View, actions: Actions, id: string): Child {
  const mark = view.topics[id]?.recurring;
  if (mark == null) return null;
  const { topic, words, problem } = runnerLine(view, mark);
  return h(
    "div",
    { class: "note", "data-runs": id },
    "由",
    topic === null
      ? words
      : h("button", { class: "link", onclick: () => actions.open(topic) }, words),
    "跑",
    mark.cadence_text === null ? null : `（${mark.cadence_text}）`,
    problem === null ? null : [" ", h("span", { class: "pill warn" }, problem)],
  );
}

/**
 * 由別的週期工作跑: a card for each topic another recurring job runs (its
 * recurring mark) that has no schedule of its own. They stay in 暫緩 and are
 * never dragged; the aggregator sets and clears the mark.
 */
function markedColumn(view: View, actions: Actions, ids: string[]): Child {
  if (ids.length === 0) return null;
  return h(
    "div",
    { class: "schedules", "data-column": "recurring" },
    h("h3", {}, "由別的週期工作跑"),
    ids.map((id) =>
      h(
        "div",
        { class: "card", "data-recurring": id },
        topicLink(view, id, actions),
        runsLine(view, actions, id),
      ),
    ),
  );
}

/** A topic page's line on who runs the topic when another recurring job does. */
export function topicRecurring(view: View, actions: Actions, id: string): Child {
  const line = runsLine(view, actions, id);
  return line === null ? null : h("section", { "data-section": "recurring" }, line);
}

// ---------------------------------------------------------------- the line on the home page

const SETTING_LABEL: Record<Exclude<keyof Settings, "all_paused">, () => string> = {
  lead_min: () => "提前幾分鐘送第一則（0 表示不送「快到了」）",
  duration_min: () => "時段長度：沒人接的在 T 加這麼久結束",
  max_open_min: () => `${agentName()} 接了之後最長開多久`,
  missed: () => "看板沒在跑而錯過的場次",
  end_notice: () =>
    `沒人接或接了沒結束、時間到結束的場次（每一場告訴 ${agentName()}；連續幾場的仍照期限設定交給你）`,
  keep_runs: () => "每筆排程留幾場紀錄（「沒有人接」的期限最多算到 10 場）",
  late_after_min: () => "晚多久才標「晚了」",
  aggregator_may_create: () => `${agentName()} 可以建立排程`,
  aggregator_needs_enable: () => `${agentName()} 建的排程要你先按啟用`,
  first_bell_min_ahead: () => `${agentName()} 新建或改時間後，最快多久才響`,
  captain_locks_by_default: () => "你建的排程預設上鎖",
  max_active: () => `啟用中的排程最多幾筆（${agentName()} 建立時）`,
  aggregator_changes_per_hour: () => `${agentName()} 每小時最多改幾次排程`,
  aggregator_may_set_rt: () => `${agentName()} 可以設 rt`,
  default_rt: () => "新排程的 rt",
  default_tz: () => "新排程的時區",
};
type SettingName = keyof typeof SETTING_LABEL;

type ChoiceName = "missed" | "end_notice" | "default_rt";

/** The choices a setting offers, with their words. */
function choicesOf(view: View, name: ChoiceName): (readonly [string, string])[] {
  if (name === "missed")
    return view.schedules.missed_modes.map((mode) => [mode, settingWords(name, mode)] as const);
  if (name === "end_notice")
    return view.schedules.end_notice_modes.map((mode) => [mode, settingWords(name, mode)] as const);
  return view.schedules.rt_values.map((rt) => [rt, rt] as const);
}

function choiceControl(view: View, name: ChoiceName, apply: (value: unknown) => void): Child {
  const choices = choicesOf(view, name);
  const current = view.schedules.settings[name];
  return h(
    "select",
    { class: "auto", onchange: (event) => apply((event.target as HTMLSelectElement).value) },
    choices.map(([value, words]) =>
      h("option", { value, ...(value === current ? { selected: true } : {}) }, words),
    ),
  );
}

function typedControl(
  page: Page,
  actions: Actions,
  name: SettingName,
  hint: string,
  apply: (value: unknown) => void,
): Child {
  const key = `schedule-setting:${name}`;
  const save = (): void => {
    const typed = (page.drafts.get(key) ?? "").trim();
    if (typed === "") return;
    apply(name === "default_tz" ? typed : Number(typed));
    actions.draft(key, "");
  };
  return [draftInput(page, actions, key, hint, save), h("button", { onclick: save }, "改")];
}

function settingControl(page: Page, view: View, actions: Actions, name: SettingName): Child {
  const current = view.schedules.settings[name];
  const apply = (value: unknown): void => actions.send("schedules/settings", { [name]: value });
  if (typeof current === "boolean")
    return h("button", { onclick: () => apply(!current) }, `改成${settingWords(name, !current)}`);
  if (name === "missed" || name === "end_notice" || name === "default_rt")
    return choiceControl(view, name, apply);
  if (name === "default_tz")
    return [
      typedControl(page, actions, name, "例如 Asia/Taipei", apply),
      current === null ? null : h("button", { onclick: () => apply(null) }, "用這台機器的"),
    ];
  const range = view.schedules.ranges[name as keyof View["schedules"]["ranges"]];
  return typedControl(page, actions, name, `${range[0]} 到 ${range[1]}`, apply);
}

function settingsPanel(page: Page, view: View, actions: Actions): Child {
  const { settings, defaults } = view.schedules;
  const names = Object.keys(SETTING_LABEL) as SettingName[];
  const rows: SettingRow[] = names.map((name) => ({
    label: SETTING_LABEL[name](),
    current: settingWords(name, settings[name]),
    fallback: settingWords(name, defaults[name]),
    control: settingControl(page, view, actions, name),
  }));
  return h(
    "div",
    { class: "card" },
    h("h3", {}, "排程設定"),
    h(
      "p",
      { class: "note" },
      `排程只決定議題什麼時候顯示在「現在」、什麼時候通知 ${agentName()}，不改佇列、順序或派工。這裡的設定管 ${agentName()} 能做什麼與預設值；你在頁面上建、改的不受上限和「最快多久才響」管。`,
    ),
    h(
      "p",
      { class: "note" },
      "同一筆排程不能同時開著兩場：提前分鐘數加上時段長度與「接了之後最長開多久」較長的那個，不能超過它兩場之間最短的間隔（每天的排程是 22 小時）。改了會違反的，看板會拒絕並說是哪一筆。",
    ),
    settingsTable(rows),
  );
}

function recentButton(page: Page, view: View, actions: Actions): Child {
  const count = view.schedules.recent.length;
  if (count === 0) return null;
  const toggle = (): void =>
    actions.setSchedulePanel(page.schedulePanel === "recent" ? null : "recent");
  return h("button", { class: "link", onclick: toggle }, `${agentName()} 最近改了 ${count} 筆排程`);
}

function pauseAll(view: View, actions: Actions): Child {
  const paused = view.schedules.settings.all_paused;
  return [
    paused ? h("span", { class: "pill warn" }, "所有排程暫停中：不開新時段、不送排程通知") : null,
    h(
      "button",
      { onclick: () => actions.send("schedules/pause-all", { paused: !paused }) },
      paused ? "全部恢復" : "全部暫停",
    ),
  ];
}

function barPanel(page: Page, view: View, actions: Actions): Child {
  if (page.schedulePanel === "settings") return settingsPanel(page, view, actions);
  if (page.schedulePanel !== "recent") return null;
  return recentCard(view, actions, {
    title: `${agentName()} 最近的排程改動`,
    changes: view.schedules.recent,
    revert: "schedules/revert",
    seen: "schedules/seen",
  });
}

/** The 排程 tab's first line: the agent's recent schedule changes, the settings, pausing everything. */
function scheduleBar(page: Page, view: View, actions: Actions): Child {
  const settings = (): void =>
    actions.setSchedulePanel(page.schedulePanel === "settings" ? null : "settings");
  return h(
    "section",
    { class: "filterbar", "data-bar": "schedules" },
    h(
      "div",
      { class: "btns" },
      recentButton(page, view, actions),
      h("button", { class: "link", onclick: settings }, "排程設定"),
      pauseAll(view, actions),
    ),
    barPanel(page, view, actions),
  );
}

/**
 * 排程, a tab of the home page: the line with the settings, then 現在, then a
 * card for every schedule whose topic the filter shows (`shown`, null when
 * nothing is filtered), none of an archived topic, then one for every topic
 * the filter shows that another recurring job runs.
 */
export function schedulesPart(
  page: Page,
  view: View,
  actions: Actions,
  shown: Map<string, string[]> | null,
): Child {
  return [
    scheduleBar(page, view, actions),
    nowStrip(page, view, actions),
    scheduleColumn(page, view, actions, listedSeries(view.schedules, view.topics, shown)),
    markedColumn(view, actions, listedMarked(view, shown)),
  ];
}

// ---------------------------------------------------------------- a topic's page

function dayBoxes(page: Page, actions: Actions, id: string, card: ScheduleCard | undefined): Child {
  const ticked = formDays(page.drafts, id, card);
  const flip = (day: Weekday): void =>
    actions.draft(`schedule-days:${id}`, flipDay(formDays(page.drafts, id, card), day).join(","));
  return h(
    "span",
    {},
    "星期（都不勾就是每天）：",
    FORM_DAYS.map(([day, word]) =>
      h(
        "label",
        {},
        h("input", {
          type: "checkbox",
          ...(ticked.includes(day) ? { checked: true } : {}),
          onchange: () => flip(day),
        }),
        word,
      ),
    ),
  );
}

function clearForm(page: Page, actions: Actions, id: string): void {
  for (const field of ["days", "at", "tz", "lead", "duration", "until", "rt"])
    page.drafts.delete(`schedule-${field}:${id}`);
  actions.toggle(`schedule-form:${id}`);
}

function rtChoice(
  values: readonly Rt[],
  current: Rt | null,
  choose: (rt: string) => void,
  blank: string | null,
): Child {
  return h(
    "select",
    { class: "auto", onchange: (event) => choose((event.target as HTMLSelectElement).value) },
    blank === null ? null : h("option", { value: "" }, blank),
    values.map((rt) =>
      h("option", { value: rt, ...(rt === current ? { selected: true } : {}) }, rt),
    ),
  );
}

/** The rt a new schedule starts with; an existing one has its own control. */
function newRt(view: View, actions: Actions, id: string): Child {
  return rtChoice(
    view.schedules.rt_values,
    null,
    (rt) => actions.draft(`schedule-rt:${id}`, rt),
    `rt（${view.schedules.settings.default_rt}）`,
  );
}

function scheduleForm(page: Page, view: View, actions: Actions, id: string): Child {
  const card = scheduleOn(view.schedules, id);
  const hints = formHints(card, view.schedules.settings);
  const input = (field: "at" | "tz" | "lead" | "duration" | "until"): HTMLElement =>
    draftInput(page, actions, `schedule-${field}:${id}`, hints[field]);
  const save = (): void => {
    actions.send(
      `schedules/${card === undefined ? "add" : "edit"}`,
      formBody(page.drafts, id, card),
    );
    clearForm(page, actions, id);
  };
  return h(
    "div",
    { class: "card" },
    h("div", { class: "btns" }, dayBoxes(page, actions, id, card)),
    h("div", { class: "btns" }, input("at"), input("tz")),
    h(
      "div",
      { class: "btns" },
      input("lead"),
      input("duration"),
      card === undefined ? newRt(view, actions, id) : null,
    ),
    h("div", { class: "btns" }, input("until"), clearUntil(actions, card)),
    h(
      "div",
      { class: "btns" },
      h("button", { class: "primary", onclick: save }, hints.save),
      h("button", { onclick: () => clearForm(page, actions, id) }, "取消"),
    ),
  );
}

/** Clears the end date of a schedule that has one: it rings for ever again, on again when it ended. */
function clearUntil(actions: Actions, card: ScheduleCard | undefined): Child {
  if (card?.until === undefined || card.until === null) return null;
  const clear = (): void => actions.send("schedules/edit", { topic: card.topic, until: null });
  return h("button", { onclick: clear }, "清除結束日期");
}

function lockButton(actions: Actions, card: ScheduleCard, lock: "schedule" | "rt"): Child {
  const locked = lock === "schedule" ? card.locked : card.rt_locked;
  const toggle = (): void =>
    actions.send("schedules/lock", { topic: card.topic, lock, locked: !locked });
  return h("button", { onclick: toggle }, lockLabel(lock, locked, agentName()));
}

/** 啟用 is the seen mark (schedule-seen), so its words say it enables every waiting schedule. */
function enableButton(view: View, actions: Actions, card: ScheduleCard): Child {
  if (!card.awaiting_enable) return null;
  return h(
    "button",
    { class: "primary", onclick: () => actions.send("schedules/seen", {}) },
    enableLabel(awaitingEnableCount(view.schedules), agentName()),
  );
}

function deleteControl(page: Page, actions: Actions, card: ScheduleCard): Child {
  const key = `schedule-delete:${card.topic}`;
  if (!page.pending.has(key))
    return h(
      "button",
      {
        class: "danger",
        onclick: () => actions.ask(key, "schedules/delete", { topic: card.topic }),
      },
      "刪掉排程…",
    );
  return h(
    "div",
    { class: "confirm" },
    "刪掉之後，你在頁面上不能撤回；開著的那一場會結束。議題變回一般的議題，留在「暫緩」，之後可以照常移動。",
    h(
      "div",
      { class: "btns" },
      h("button", { class: "danger", onclick: () => actions.confirm(key) }, "刪掉"),
      h("button", { onclick: () => actions.cancel(key) }, "取消"),
    ),
  );
}

/** Pause or resume, skip the next one, and run now; an ended schedule has none, its end date is what changes. */
function ringingControls(actions: Actions, card: ScheduleCard): Child {
  if (card.state === "ended") return null;
  const topic = card.topic;
  const paused = card.state === "paused";
  return [
    h(
      "button",
      { onclick: () => actions.send(paused ? "schedules/resume" : "schedules/pause", { topic }) },
      paused ? "恢復" : "暫停",
    ),
    h("button", { onclick: () => actions.send("schedules/skip", { topic }) }, "跳過下一場"),
    h("button", { onclick: () => actions.send("schedules/run", { topic }) }, "現在跑一次"),
  ];
}

function controls(page: Page, view: View, actions: Actions, card: ScheduleCard): Child {
  const topic = card.topic;
  return h(
    "div",
    { class: "btns" },
    enableButton(view, actions, card),
    ringingControls(actions, card),
    rtChoice(
      view.schedules.rt_values,
      card.rt,
      (rt) => actions.send("schedules/rt", { topic, rt }),
      null,
    ),
    lockButton(actions, card, "schedule"),
    lockButton(actions, card, "rt"),
    h("button", { onclick: () => actions.toggle(`schedule-form:${topic}`) }, "改時間或結束日期…"),
    deleteControl(page, actions, card),
  );
}

/** The coming occurrences, and the end date that stops them. */
function upcomingLine(card: ScheduleCard): string {
  const coming = card.next.map((entry) => entry.local).join("、");
  const until = untilLine(card);
  if (coming === "") return `接下來：沒有了（${until}）`;
  return until === "" ? `接下來：${coming}` : `接下來：${coming}（${until}）`;
}

function whose(value: number | null): string {
  return value === null ? "（用設定的值）" : "（這筆自己的）";
}

function minutesLine(card: ScheduleCard): string {
  return `提前 ${card.lead} 分送「快到了」${whose(card.lead_min)}，時段 ${card.duration} 分${whose(card.duration_min)}`;
}

/** One ended occurrence: when, how it ended (marked when it ended by time), its note and result. */
function stripCell(page: Page, view: View, actions: Actions, cell: StripCell): Child {
  const flag = standsOut(cell);
  const asked = askedLabel(cell, agentName());
  const classes = ["cell", cell.outcome, flag ? "alert" : "", hasResult(cell) ? "has-result" : ""];
  return h(
    "div",
    { class: classes.filter((name) => name !== "").join(" "), title: cell.key },
    h("div", { class: "t" }, cell.local),
    asked === null ? null : h("div", { class: "note" }, asked),
    h("div", {}, `${flag ? "⚠ " : ""}${outcomeLabel(cell)}`),
    cell.note === null ? null : h("div", { class: "note" }, cell.note),
    resultLines(page, view, actions, cell),
  );
}

/** The last `keep_runs`, one cell each, newest first. */
function recordStrip(page: Page, view: View, actions: Actions, card: ScheduleCard): Child {
  if (card.strip.length === 0) return h("p", { class: "note" }, "還沒有結束過的場次。");
  return h(
    "div",
    { class: "strip" },
    card.strip.map((cell) => stripCell(page, view, actions, cell)),
  );
}

function scheduleDetails(page: Page, view: View, actions: Actions, card: ScheduleCard): Child {
  const open = view.schedules.now.find((entry) => entry.key === card.open);
  return [
    h(
      "div",
      { class: "meta" },
      h("b", {}, card.rule_text),
      h("span", {}, card.tz),
      marks(view, card),
      card.by === "aggregator" ? h("span", { class: "note" }, `${agentName()} 建的`) : null,
    ),
    rtNote(card.rt),
    h("div", { class: "note" }, upcomingLine(card)),
    h("div", { class: "note" }, minutesLine(card)),
    seriesNote(card),
    open === undefined ? null : nowCard(page, view, actions, open),
    controls(page, view, actions, card),
    page.open.has(`schedule-form:${card.topic}`)
      ? scheduleForm(page, view, actions, card.topic)
      : null,
    h("h3", {}, stripHeading(card, view.schedules.settings.keep_runs)),
    recordStrip(page, view, actions, card),
  ];
}

/** A topic's schedule section: its schedule, or the way to add one to a topic in 暫緩. */
export function topicSchedule(page: Page, view: View, actions: Actions, id: string): Child {
  const topic = view.topics[id];
  if (topic === undefined) return null;
  const card = scheduleOn(view.schedules, id);
  if (card !== undefined)
    return h(
      "section",
      { "data-section": "schedule" },
      h("h2", {}, "排程"),
      scheduleDetails(page, view, actions, card),
    );
  if (topic.status === "archived") return null;
  if (topic.queue !== "later")
    return h(
      "p",
      { class: "note" },
      "要加排程，先把議題移到「暫緩」：有排程的議題留在暫緩，到時間時顯示在「現在」。",
    );
  const form = `schedule-form:${id}`;
  return h(
    "section",
    { "data-section": "schedule" },
    h("h2", {}, "排程"),
    page.open.has(form)
      ? scheduleForm(page, view, actions, id)
      : h("button", { onclick: () => actions.toggle(form) }, "加排程…"),
  );
}
