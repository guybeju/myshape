// The page's changes to the board: each control that sends one, and how the
// page answers the click before the board does (post).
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

/** What the page says of a reply to a change: nothing when the board took it, else the board's reason. */
export function refusal(reply: Reply): string | null {
  return reply.status === 200 ? null : String(reply.data["message"] ?? "看板拒絕了這個操作。");
}

export class Changes {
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
   * data when the board accepted it.
   */
  async post(
    path: string,
    body: Record<string, unknown>,
    shows?: Shows,
  ): Promise<Record<string, unknown> | null> {
    const { page, screen } = this.context;
    if (page.down) {
      screen.toast("看板服務沒有回應，這次沒有送出。");
      return null;
    }
    if (shows !== undefined) this.polls.show(shows);
    const sent = this.request(path, body);
    screen.draw();
    const reply = await sent;
    if (shows !== undefined) this.polls.answered(shows, reply?.status === 200);
    return this.took(reply);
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

  /** The board's reply to a change, or null when it could not be reached. */
  private async request(path: string, body: Record<string, unknown>): Promise<Reply | null> {
    const { page, token } = this.context;
    page.sending += 1;
    try {
      return await postJson(token, path, body);
    } catch {
      return null;
    } finally {
      page.sending -= 1;
    }
  }

  /** Says what the board did with a change, from its `reply`; returns the reply's data when it took it. */
  private async took(reply: Reply | null): Promise<Record<string, unknown> | null> {
    const { page, screen } = this.context;
    if (reply === null) {
      screen.toast("連不上看板服務，這次沒有送出。");
      if (!(await this.polls.poll())) screen.draw();
      return null;
    }
    page.tokenBad = reply.status === 401;
    page.notice = refusal(reply);
    // The poll redraws when the board changed; otherwise the notice still needs a redraw.
    if (!(await this.polls.poll())) screen.draw();
    return reply.status === 200 ? reply.data : null;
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
