// What the page remembers between renders, and the actions its buttons call.
import type { CardOrder, HashtagView } from "#board/hashtags.js";
import type { ScheduleView } from "#board/schedule-view.js";
import type { PageSnooze } from "#board/snoozes.js";
import type { Queue } from "#board/topics.js";
import type { BoardView } from "#board/view.js";
import type { Anchor } from "./drop.js";
import type { Filter, Tab } from "./filter.js";

export interface WriteView {
  id: string;
  kind: "message" | "direct" | "answer" | "tag" | "notice";
  home: string;
  task: string | null;
  topic: string | null;
  text: string;
  state: string;
  error: string | null;
  attempt: number;
  next_at: number | null;
  created_at: number;
}

/** A program the board runs only after the captain confirms it on the page. */
export interface ProgramView {
  path: string;
  sha256: string;
  roles: ("feed" | "deliver")[];
}

/** Who is on the other side of the board, and whether the board can reach it. */
export interface AggregatorView {
  connected: boolean;
  /** Why the board cannot reach it right now, or null. */
  unavailable: string | null;
  /** The binding file's aggregator and program paths, when it can be read. */
  binding: { name: string; feed: string; deliver: string } | null;
  /** The programs waiting for the captain's confirmation. */
  confirm: ProgramView[];
  name: string | null;
  label: string;
  update_hint: string | null;
}

export type View = BoardView & {
  boot_id: string;
  /** The API routes the board answers only on the PC (http.ts PC_ONLY_ROUTES). */
  pc_only: readonly string[];
  /** The service's code; a page loaded with other code reloads itself. */
  code_commit: string;
  aggregator: AggregatorView;
  version: string;
  polling: boolean;
  writes: WriteView[];
  hashtags: HashtagView;
  schedules: ScheduleView;
  /** The cards of 待辦 the captain put off, and when each comes back (snoozes.ts pageSnoozes). */
  snoozes: PageSnooze[];
  /** The captain's deadline settings, each with its default (board-server.ts lifecycleView). */
  lifecycle: {
    settings: {
      state: string;
      label: string;
      unit: string;
      /** Null where a reminder does not apply (N3). */
      remind: number | null;
      raise: number;
      default_remind: number | null;
      default_raise: number;
    }[];
  };
};

/** The first half of a two-step action, waiting for the captain to confirm. */
export interface Pending {
  path: string;
  body: Record<string, unknown>;
  /** The board's code for the second step; null while it is on its way. */
  confirm: string | null;
  expiresAt: number;
  /** What the board answered with the code, such as the topics a whole-hashtag change touches. */
  data: Record<string, unknown>;
}

/** A report an ended occurrence linked, once its button was pressed: asked for, shown, or refused. */
export type OpenReport =
  | { state: "asking" }
  | { state: "shown"; name: string; text: string; mtime: number }
  | { state: "refused"; why: string };

export interface Page {
  view: View | null;
  /** The board stopped answering; the view on screen is the last one received. */
  down: boolean;
  tokenBad: boolean;
  /** Text typed into inputs, by input key, so a re-render does not lose it. */
  drafts: Map<string, string>;
  pending: Map<string, Pending>;
  /** Fields being edited in place: "name:<topic>" or "goal:<topic>". */
  editing: Set<string>;
  /** Which small panel is open on the topic page: the menu, or one of its two questions. */
  panel: "menu" | "archive" | "merge" | null;
  /** What the board refused or left unanswered since the last change was made, shown until the next one. */
  notice: string | null;
  /** Which topics the home page shows; kept in the URL fragment (filter.ts). */
  filter: Filter;
  /** The home page's part on screen; kept in the URL fragment with the filter (filter.ts). */
  tab: Tab;
  /** On a narrow screen, the one queue's lane the 佇列 tab shows. */
  segment: Queue;
  /** The page's own card order, used when no saved view is chosen; kept in localStorage (sort.ts). */
  order: CardOrder;
  /** Whether the hashtag settings panel, or the list of the agent's recent hashtag changes, is open. */
  tagPanel: "settings" | "recent" | null;
  /** Whether the schedule settings panel, or the list of the agent's recent schedule changes, is open. */
  schedulePanel: "settings" | "recent" | null;
  /** Small in-page questions and forms that are open, by key, such as "close:<occurrence>". */
  open: Set<string>;
  /** The reports opened on this topic page, by report-panel.ts reportId. */
  reports: Map<string, OpenReport>;
  /**
   * The topic whose updates view.updates holds ("" for none, null before the
   * first reply): the board sends the open topic's only (api.ts stateView).
   */
  updatesOf: string | null;
  /**
   * How many changes the board has not answered yet, with the ones that wait
   * for their turn (changes.ts): the header says 送出中… meanwhile.
   */
  sending: number;
}

export interface Actions {
  open: (topic: string | null) => void;
  refresh: () => void;
  draft: (key: string, value: string) => void;
  setPanel: (panel: Page["panel"]) => void;
  edit: (key: string, on: boolean) => void;
  topic: (op: string, body: Record<string, unknown>) => void;
  move: (topic: string, queue: Queue, anchor: Anchor) => void;
  /** Asks the board for a confirmation code; the action runs when `confirm` is called with the same key. */
  ask: (key: string, path: string, body: Record<string, unknown>) => void;
  confirm: (key: string) => void;
  cancel: (key: string) => void;
  /** Says a hands-on item is done; the agent checks before it is closed. */
  claim: (task: string) => void;
  /** Sends the draft at `key` to `topic`'s aggregator, as `wrap` words it when given. */
  message: (topic: string, key: string, wrap?: (text: string) => string) => void;
  direct: (home: string, task: string, key: string) => void;
  tag: (home: string, task: string, topic: string) => void;
  resend: (write: WriteView) => void;
  ignore: (write: WriteView) => void;
  /** Sends one change to any route, for the hashtag and view operations. */
  send: (path: string, body: Record<string, unknown>) => void;
  setFilter: (filter: Filter) => void;
  /** Shows another part of the home page and keeps it in the URL fragment. */
  setTab: (tab: Tab) => void;
  setSegment: (segment: Queue) => void;
  /** Lists the queues' cards in `order`, remembered in the chosen saved view or by the page. */
  setOrder: (order: CardOrder) => void;
  setTagPanel: (panel: Page["tagPanel"]) => void;
  setSchedulePanel: (panel: Page["schedulePanel"]) => void;
  /** Opens or closes the in-page question or form under `key`. */
  toggle: (key: string) => void;
  /** Opens or closes the report that ended occurrence `key` linked, or its part number `part` did. */
  report: (key: string, part: number | null) => void;
}

/** The queues in display order. Kept here because page scripts cannot load modules outside dist/page. */
export const QUEUES: readonly Queue[] = ["high", "normal", "later"];
export const QUEUE_LABEL: Record<Queue, string> = { high: "高", normal: "一般", later: "暫緩" };
export const LIGHT_LABEL: Record<string, string> = {
  decide: "待你決定",
  stuck: "卡住",
  working: "進行中",
  done: "完成",
  unknown: "未知",
};
export const WRITE_LABEL: Record<string, string> = {
  waiting: "等 aggregator 接上",
  sending: "送出中",
  retrying: "重試中",
  delivered: "已送達",
  handled_elsewhere: "已由別處處理",
  failed: "失敗",
  undelivered: "未送達",
  unknown: "結果不明",
  ignored: "已忽略",
  expired: "過期沒送",
};
export const BAD_WRITES = ["failed", "undelivered", "unknown"];

let label = "aggregator";

/** Remembers the name the board gave the agent side; called with every view. */
export function setAgentLabel(value: string): void {
  label = value;
}

/** The name the page uses for the agent on the other side. */
export function agentName(): string {
  return label;
}

/** Whether the page was opened by one of the PC's own names. */
export function onThePc(): boolean {
  return location.hostname === "127.0.0.1" || location.hostname === "localhost";
}

/** Whether the board answers the API route `route` to this page. */
export function answersHere(view: View, route: string): boolean {
  return onThePc() || !view.pc_only.includes(route);
}

export function currentTopic(): string | null {
  const match = /^#\/topic\/(.+)$/.exec(location.hash);
  return match === null ? null : decodeURIComponent(match[1] as string);
}
