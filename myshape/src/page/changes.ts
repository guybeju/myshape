// The page's changes to the board: each control that sends one, and how the
// page answers the click before the board does (post). Changes of which a
// later one overwrites an earlier one go to the board one at a time, in the
// order they were made (inTurn), so the board ends up with the last one.
import type { CardOrder } from "#board/hashtags.js";
import type { Queue } from "#board/topics.js";
import { postJson } from "./api.js";
import type { Reply } from "./api.js";
import type { PageContext } from "./context.js";
import type { Anchor } from "./drop.js";
import type { Shows } from "./drawn-changes.js";
import { withAgentTopic, withMove, withSnooze } from "./optimistic.js";
import type { Polls } from "./polling.js";
import { ORDER_KEY } from "./sort.js";
import { QUEUES, agentName } from "./state.js";
import type { View, WriteView } from "./state.js";

const NOTIFY_SECONDS = 30;

/**
 * How long a change in the line waits for the board's reply once it is sent,
 * so that a reply that never comes does not hold the ones behind it for good.
 * The board answers every such change without waiting for anything else, and
 * a board that misses three 5-second polls counts as down (polling.ts).
 */
const REPLY_LIMIT_MS = 15_000;

/**
 * The first part of every route that goes in the line: what the captain sets
 * on the board, where a later change overwrites an earlier one. Everything
 * else (messages, answers, claims, resent writes, a refresh) goes at once.
 */
const IN_LINE = new Set([
  "topics",
  "agents",
  "cards",
  "views",
  "hashtags",
  "schedules",
  "lifecycle",
]);

const UNREACHED = "連不上看板服務，這次沒有送出。";
const NO_REPLY =
  "看板一直沒有回覆，不知道它有沒有收到剛才的變更。請看看板上現在的樣子，需要的話再做一次。";

interface Change {
  path: string;
  body: Record<string, unknown>;
  /** What the page draws of it until the board answers; undefined for nothing. */
  shows: Shows | undefined;
  /** How long to wait for the board's reply; null for as long as it takes. */
  limitMs: number | null;
}

/** What came of sending a change: the board's reply, or why there is none. */
type Answer = Reply | "unreached" | "no-reply";

/** The data of the board's reply to a change it took, or null when it did not take it. */
type Taken = Record<string, unknown> | null;

/** A change the board answered: what the page says of it is still under way. */
interface Answered {
  taken: Promise<Taken>;
}

/** What the page says of a reply to a change: nothing when the board took it, else the board's reason. */
export function refusal(reply: Reply): string | null {
  return reply.status === 200 ? null : String(reply.data["message"] ?? "看板拒絕了這個操作。");
}

export class Changes {
  /** The last change in the line, until it is over; null when the line is empty. */
  private last: Promise<Answered> | null = null;

  constructor(
    private readonly context: PageContext,
    private readonly polls: Polls,
  ) {}

  /**
   * Sends a change to the board. The page answers the click at once: the
   * change as `shows` draws it over the board's view (optimistic.ts) and
   * 送出中… show in one redraw. A reply the board sent before it took the
   * change keeps it drawn; the board's view once it took it takes its place;
   * a change the board did not take comes off the page. Returns the reply's
   * data when the board accepted it. The last notice goes with the click, not
   * with the reply, which can come just after another change was refused.
   */
  async post(path: string, body: Record<string, unknown>, shows?: Shows): Promise<Taken> {
    const { page, screen } = this.context;
    if (page.down) {
      screen.toast("看板服務沒有回應，這次沒有送出。");
      return null;
    }
    if (shows !== undefined) this.polls.show(shows);
    page.notice = null;
    page.sending += 1;
    const answered = IN_LINE.has(path.replace(/\/.*/, ""))
      ? this.inTurn({ path, body, shows, limitMs: REPLY_LIMIT_MS })
      : this.exchange({ path, body, shows, limitMs: null });
    screen.draw();
    return (await answered).taken;
  }

  refresh(): void {
    void this.post("refresh", {});
  }

  topic(op: string, body: Record<string, unknown>): void {
    void this.post(`topics/${op}`, body).then((data) => {
      if (data !== null && op === "reopen") this.moveFeedback("later", "normal");
    });
  }

  move(topic: string, queue: Queue, anchor: Anchor): void {
    const from = this.queueOf(topic);
    const where = "last" in anchor ? {} : anchor;
    const shows = (view: View): View => withMove(view, topic, queue, anchor);
    void this.post("topics/move", { id: topic, queue, ...where }, shows).then((data) => {
      if (data !== null) this.moveFeedback(from, queue);
    });
  }

  claim(task: string): void {
    void this.post("todos/claim", { task });
  }

  message(topic: string, key: string, wrap?: (text: string) => string): void {
    void this.sendDraft("messages", { topic }, key, wrap);
  }

  direct(home: string, task: string, key: string): void {
    void this.sendDraft("direct", { home, task }, key);
  }

  tag(home: string, task: string, topic: string): void {
    const shows = (view: View): View => withAgentTopic(view, home, task, topic);
    void this.post("agents/tag", { home, task, topic }, shows);
  }

  ignore(write: WriteView): void {
    void this.post("writes/ignore", { write_id: write.id });
  }

  send(path: string, body: Record<string, unknown>): void {
    const now = Date.now();
    const shows = (view: View): View => withSnooze(view, body, now);
    void this.post(path, body, path === "cards/snooze" ? shows : undefined);
  }

  setOrder(order: CardOrder): void {
    const { page, screen } = this.context;
    // A chosen saved view keeps its own order; otherwise this page does (spec/card-sort.markdown).
    const saved = page.view?.hashtags.views.find((entry) => entry.id === page.filter.view);
    if (saved !== undefined) {
      const { id, name, any, none, text, untagged } = saved;
      void this.post("views/save", { id, name, any, none, text, untagged, order });
      return;
    }
    page.order = order;
    screen.draw();
    localStorage.setItem(ORDER_KEY, order);
  }

  /** Sends `change` once the one ahead of it in the line is over; at once when there is none. */
  private inTurn(change: Change): Promise<Answered> {
    const turn =
      this.last === null ? this.exchange(change) : this.last.then(() => this.exchange(change));
    this.last = turn;
    void turn.then(() => {
      if (this.last === turn) this.last = null;
    });
    return turn;
  }

  /**
   * Sends a change and takes the board's answer in. It is over once the page
   * has asked the board for its state again; that reply can itself never
   * come, so the next change in the line does not wait for it.
   */
  private async exchange(change: Change): Promise<Answered> {
    const answer = await this.request(change);
    this.context.page.sending -= 1;
    const data = typeof answer !== "string" && answer.status === 200 ? answer.data : null;
    if (change.shows !== undefined) this.polls.answered(change.shows, data !== null);
    return { taken: this.told(answer).then(() => data) };
  }

  private async request({ path, body, limitMs }: Change): Promise<Answer> {
    const limit = new AbortController();
    const timer = limitMs === null ? undefined : setTimeout(() => limit.abort(), limitMs);
    try {
      return await postJson(this.context.token, path, body, limit.signal);
    } catch {
      return limit.signal.aborted ? "no-reply" : "unreached";
    } finally {
      clearTimeout(timer);
    }
  }

  /** Says what became of a change, and asks the board for its state. */
  private async told(answer: Answer): Promise<void> {
    const { page, screen } = this.context;
    if (answer === "no-reply") {
      this.notice(NO_REPLY);
      // The board may not answer the poll either.
      screen.draw();
    } else if (answer === "unreached") {
      // The word on another change on its way would take the toast's place.
      if (page.sending > 0) this.notice(UNREACHED);
      else screen.toast(UNREACHED);
    } else {
      page.tokenBad = answer.status === 401;
      const refused = refusal(answer);
      if (refused !== null) this.notice(refused);
    }
    // The poll redraws when the board changed; otherwise the word still needs a redraw.
    if (!(await this.polls.poll())) screen.draw();
  }

  /** Adds `text` to what the page says already: of two changes refused in a row, both reasons stay. */
  private notice(text: string): void {
    const { page } = this.context;
    page.notice = page.notice === null || page.notice === text ? text : `${page.notice} ${text}`;
  }

  /**
   * Sends the draft at `key`, as `wrap` words it; its box empties at once,
   * and gets the text back if the board refuses it.
   */
  private async sendDraft(
    path: string,
    body: Record<string, unknown>,
    key: string,
    wrap: (text: string) => string = (text) => text,
  ): Promise<void> {
    const { page, screen } = this.context;
    const text = page.drafts.get(key);
    if (text === undefined || text.trim() === "") return;
    page.drafts.delete(key);
    if ((await this.post(path, { ...body, text: wrap(text) })) === null && !page.drafts.has(key)) {
      page.drafts.set(key, text);
      screen.draw();
    }
  }

  private queueOf(topic: string): Queue | undefined {
    const { page } = this.context;
    return QUEUES.find((queue) => page.view?.queues[queue].includes(topic));
  }

  /** Says what a move will and will not do, so nobody expects work to start or stop at once. */
  private moveFeedback(from: Queue | undefined, to: Queue): void {
    const { screen } = this.context;
    if (from === "later" && to !== "later") {
      screen.toast(
        `會通知 ${agentName()}；拖回「暫緩」就不通知。`,
        Date.now() + NOTIFY_SECONDS * 1000,
      );
    } else if (to === "later") {
      screen.toast(
        `已移到「暫緩」。已經在跑的 worker 不會停；還在排隊的項目要等 ${agentName()} 下次重新評估才會被停住。`,
      );
    } else {
      screen.toast(`順序已更新。${agentName()} 下次重新評估派工時才會照新順序，不會馬上開工。`);
    }
  }
}
