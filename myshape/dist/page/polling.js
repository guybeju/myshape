// The page's reads of the board's state (the 5-second poll, and the reads a
// change, a confirmation or a topic link starts), and the only writer of the
// page's view: each reply's view, with the changes the page sent drawn over
// it (drawn-changes.ts).
import { getJson } from "./api.js";
import { DrawnChanges } from "./drawn-changes.js";
import { currentTopic, setAgentLabel } from "./state.js";
const FAILURES_BEFORE_DOWN = 3;
export class Polls {
    context;
    firstView;
    failures;
    /** The code the board ran when this page first heard from it. */
    loadedCommit = null;
    drawn = new DrawnChanges();
    /** How many state requests the page has sent: the number of each one orders their replies. */
    stateAsks;
    /**
     * The first state request whose reply is newer than the page's view. Two
     * requests can be on their way at once (the 5-second poll and the one
     * hashChanged starts); a reply to an earlier one is older, and leaves the
     * view as it is.
     */
    newerFrom;
    constructor(context, firstView) {
        this.context = context;
        this.firstView = firstView;
        this.failures = 0;
        this.stateAsks = 0;
        this.newerFrom = 1;
    }
    /** Asks the board for what changed; returns whether the page was redrawn. */
    async poll() {
        if (this.context.page.tokenBad || document.hidden)
            return false;
        return (await this.readState()) ?? this.pollFailed();
    }
    /**
     * Asks the board for what changed and takes it in. Returns whether the page
     * was redrawn, or null when the board could not be reached.
     */
    async readState() {
        const { page, token } = this.context;
        const open = currentTopic();
        const topic = open === null ? "" : open;
        const version = page.view === null || page.updatesOf !== topic
            ? ""
            : `${page.view.boot_id}:${page.view.version}`;
        const query = `v=${encodeURIComponent(version)}&topic=${encodeURIComponent(topic)}`;
        this.stateAsks += 1;
        const asked = this.stateAsks;
        let reply;
        try {
            reply = await getJson(token, `state?${query}`);
        }
        catch {
            return null;
        }
        return this.pollAnswered(reply, topic, asked);
    }
    /** Draws the change `shows` over the board's view until the board answers it. */
    show(shows) {
        const { page } = this.context;
        if (page.view === null)
            return;
        page.view = this.drawn.show(page.view, shows);
    }
    /**
     * The board answered the change `shows`. Taken, it stays drawn until the
     * reply to a state request sent from now on; not taken, it comes off the page.
     */
    answered(shows, taken) {
        const view = this.drawn.answered(shows, taken, this.stateAsks);
        if (view !== null)
            this.context.page.view = view;
    }
    /**
     * One failed poll; after a few in a row the page says the board is not
     * answering. Returns whether it redrew the page.
     */
    pollFailed() {
        const { page, screen } = this.context;
        this.failures += 1;
        if (this.failures < FAILURES_BEFORE_DOWN || page.down)
            return false;
        page.down = true;
        screen.draw();
        return true;
    }
    /**
     * Takes in the reply to the `asked`th state request, which holds `topic`'s
     * updates, unless the page's view is newer; returns whether it redrew the page.
     */
    pollAnswered(reply, topic, asked) {
        const { page, screen } = this.context;
        this.failures = 0;
        const changed = reply.data["changed"] === true && asked >= this.newerFrom;
        const drawn = changed || page.down || reply.status === 401;
        page.down = false;
        page.tokenBad = reply.status === 401;
        if (changed) {
            this.accept(reply.data, asked);
            page.updatesOf = topic;
        }
        if (drawn)
            screen.draw();
        return drawn;
    }
    /** Takes in the board's view, the reply to the `asked`th state request. */
    accept(view, asked) {
        const { page } = this.context;
        this.loadedCommit ??= view.code_commit;
        // The board now runs other code: this page's scripts may not understand its data.
        if (view.code_commit !== this.loadedCommit) {
            location.reload();
            return;
        }
        setAgentLabel(view.aggregator.label);
        if (page.view !== null && page.view.boot_id !== view.boot_id && page.pending.size > 0) {
            page.pending.clear();
            page.notice = "看板服務重啟過，進行到一半的確認已作廢，請重做一次。";
        }
        this.newerFrom = asked + 1;
        page.view = this.drawn.over(view, asked);
        this.firstView(view);
    }
}
