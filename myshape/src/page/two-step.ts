// The page's side of a two-step change: the step the captain confirms, the
// board's code for it, and the second step, sent only while the board still
// shows what the step showed (bound.ts).
import { postJson } from "./api.js";
import type { Reply } from "./api.js";
import { boundShown } from "./bound.js";
import { refusal } from "./changes.js";
import type { Changes } from "./changes.js";
import type { PageContext } from "./context.js";
import type { Polls } from "./polling.js";
import type { Pending, WriteView } from "./state.js";

/**
 * The routes whose second step shows what the board answered with the code
 * (the topics a whole-hashtag change touches): their step shows once the
 * code is here.
 */
const SHOWS_REPLY = new Set(["hashtags/rename", "hashtags/merge", "hashtags/delete"]);

export class TwoSteps {
  /** Each step's code from the board, null when the board refused it. */
  private readonly codes = new WeakMap<Pending, Promise<string | null>>();
  /** The step last asked for at each key, until cancelled: only its code shows a step that waits for it. */
  private readonly asking = new Map<string, Pending>();

  constructor(
    private readonly context: PageContext,
    private readonly polls: Polls,
    private readonly changes: Changes,
  ) {}

  /** Asks the board for a confirmation code; the action runs when `confirm` is called with the same key. */
  ask(key: string, path: string, body: Record<string, unknown>): void {
    const { page, screen } = this.context;
    if (page.down) {
      screen.toast("看板服務沒有回應，這次沒有送出。");
      return;
    }
    const asked: Pending = { path, body, confirm: null, expiresAt: Infinity, data: {} };
    this.asking.set(key, asked);
    this.codes.set(asked, this.askForCode(key, asked));
    // The second step shows at once; the board's code comes while the captain reads it.
    if (SHOWS_REPLY.has(path)) return;
    page.pending.set(key, asked);
    screen.draw();
  }

  confirm(key: string): void {
    const { page, screen } = this.context;
    const pending = page.pending.get(key);
    if (pending === undefined) return;
    const shown = boundShown(page.view, pending);
    // The day a "later" comes back goes back as the step showed it; the code is bound to it.
    const { until } = pending.data;
    const body = until === undefined ? pending.body : { ...pending.body, until };
    page.pending.delete(key);
    page.panel = null;
    // The step leaves the page at once, with 送出中… until the board answers.
    page.sending += 1;
    screen.draw();
    void this.redeem(key, pending, body, shown);
  }

  cancel(key: string): void {
    const { page, screen } = this.context;
    if (key === "notice") page.notice = null;
    page.pending.delete(key);
    this.asking.delete(key);
    screen.draw();
  }

  resend(write: WriteView): void {
    if (write.state === "unknown")
      this.ask(`resend:${write.id}`, "writes/resend", { write_id: write.id });
    else void this.changes.post("writes/resend", { write_id: write.id });
  }

  /** Keeps the confirmation countdown current and drops confirmations that ran out. */
  expirePending(): void {
    const { page, screen } = this.context;
    if (page.pending.size === 0) return;
    for (const [key, pending] of page.pending) {
      if (pending.expiresAt <= Date.now()) page.pending.delete(key);
    }
    screen.draw();
  }

  /**
   * Asks the board for the code that confirms `asked`, and puts it in the step.
   * A refusal takes the step off the page and says why, as a refused request
   * does (changes.ts post); asking for a code changes nothing on the board, so no poll.
   */
  private async askForCode(key: string, asked: Pending): Promise<string | null> {
    const { page, screen } = this.context;
    const reply = await this.codeReply(asked);
    page.tokenBad = reply.status === 401;
    const confirm = reply.data["confirm"];
    const noticeBefore = page.notice;
    page.notice = refusal(reply);
    if (reply.status !== 200 || typeof confirm !== "string") {
      if (page.pending.get(key) === asked) page.pending.delete(key);
      screen.draw();
      return null;
    }
    asked.confirm = confirm;
    asked.expiresAt = Number(reply.data["expires_at"]);
    asked.data = reply.data;
    const shows = SHOWS_REPLY.has(asked.path);
    if (shows && this.asking.get(key) === asked) page.pending.set(key, asked);
    if (shows || noticeBefore !== null || asked.data["until"] !== undefined) screen.draw();
    return confirm;
  }

  /** The board's reply to the first step of `asked`. */
  private async codeReply(asked: Pending): Promise<Reply> {
    try {
      return await postJson(this.context.token, asked.path, asked.body);
    } catch {
      return { status: 0, data: { message: "連不上看板服務，這次沒有送出。" } };
    }
  }

  /**
   * Whether the board, read now that the code is here, still shows what the
   * step showed when the captain confirmed it (`shown`, bound.ts): the page
   * drew the step from its own view, which can be older than the code, and
   * the code binds the board as it was when issued. Says why when not.
   */
  private async stillShows(step: Pending, shown: string | null): Promise<boolean> {
    const { page } = this.context;
    if (shown === null) return true;
    if ((await this.polls.readState()) === null) {
      page.notice = "連不上看板服務，這次沒有送出。";
      return false;
    }
    if (boundShown(page.view, step) === shown) return true;
    page.notice = "確認之後，看板上的這一項變了，這次沒有送出；請看過之後再確認一次。";
    return false;
  }

  /**
   * Sends `body`, the second step of `step`, confirmed at `key` while the page
   * showed `shown`, once its code is here and the board still shows the same.
   */
  private async redeem(
    key: string,
    step: Pending,
    body: Pending["body"],
    shown: string | null,
  ): Promise<void> {
    const { page, screen } = this.context;
    let confirm: string | null;
    try {
      confirm = step.confirm ?? (await this.codes.get(step)) ?? null;
      if (confirm !== null && !(await this.stillShows(step, shown))) confirm = null;
    } finally {
      page.sending -= 1;
    }
    if (confirm === null) {
      screen.draw();
      return;
    }
    const data = await this.changes.post(step.path, { ...body, confirm });
    if (data !== null && key.startsWith("answer:"))
      page.drafts.delete(key.replace("answer:", "answer-text:"));
    screen.draw();
  }
}
