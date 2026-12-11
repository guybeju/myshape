import { getJson, postJson, tokenInHash } from "./api.js";
import { NO_FILTER, filterHash, parseFilterHash, parseTab, viewFilter } from "./filter.js";
import { ORDER_KEY, parseOrder } from "./sort.js";
import { QUEUES, agentName, currentTopic, setAgentLabel } from "./state.js";
import { boundShown } from "./bound.js";
import { withAgentTopic, withMove, withSnooze } from "./optimistic.js";
const NOTIFY_SECONDS = 30;
const FAILURES_BEFORE_DOWN = 3;
/** The page's own card order; a browser that will not lend its storage lists by priority. */
function storedOrder() {
    try {
        return parseOrder(localStorage.getItem(ORDER_KEY));
    }
    catch (error) {
        console.warn("myshape: localStorage cannot be read, so the cards are listed by priority", error);
        return "priority";
    }
}
function currentTopicHash() {
    return location.hash.startsWith("#/topic/") ? location.hash : null;
}
/** The page's state and its actions, for the board at `token`, drawn on `screen`. */
export function createController(token, screen) {
    const page = {
        view: null,
        down: false,
        tokenBad: token === "",
        drafts: new Map(),
        pending: new Map(),
        editing: new Set(),
        panel: null,
        notice: null,
        filter: parseFilterHash(location.hash) ?? NO_FILTER,
        tab: parseTab(location.hash),
        segment: "high",
        order: storedOrder(),
        tagPanel: null,
        schedulePanel: null,
        open: new Set(),
        updatesOf: null,
        sending: 0,
    };
    /** Whether the page has applied a filter yet: the URL's, or the default view once the board names it. */
    let filterChosen = parseFilterHash(location.hash) !== null;
    let failures = 0;
    /** The code the board ran when this page first heard from it. */
    let loadedCommit = null;
    /**
     * The changes sent that the page draws over the board's view (optimistic.ts),
     * oldest first, each with how many state requests the page had sent when the
     * board took it (null until then). A reply to a state request sent after that
     * holds the change and takes its place; an earlier one does not, so the
     * change stays drawn over it.
     */
    const showing = new Map();
    /** The board's last view, without the changes drawn over it. */
    let boardView = null;
    /** How many state requests the page has sent: the number of each one orders their replies. */
    let stateAsks = 0;
    /**
     * The first state request whose reply is newer than the page's view. Two
     * requests can be on their way at once (the 5-second poll and the one
     * hashChanged starts); a reply to an earlier one is older, and leaves the
     * view as it is.
     */
    let newerFrom = 1;
    /** `view` with every change in `showing` drawn over it. */
    function withShowing(view) {
        let shown = view;
        for (const shows of showing.keys())
            shown = shows(shown);
        return shown;
    }
    /** Takes in the board's view, the reply to the `asked`th state request. */
    function accept(view, asked) {
        loadedCommit ??= view.code_commit;
        // The board now runs other code: this page's scripts may not understand its data.
        if (view.code_commit !== loadedCommit) {
            location.reload();
            return;
        }
        setAgentLabel(view.aggregator.label);
        if (page.view !== null && page.view.boot_id !== view.boot_id && page.pending.size > 0) {
            page.pending.clear();
            page.notice = "看板服務重啟過，進行到一半的確認已作廢，請重做一次。";
        }
        for (const [shows, takenAt] of showing)
            if (takenAt !== null && asked > takenAt)
                showing.delete(shows);
        newerFrom = asked + 1;
        boardView = view;
        page.view = withShowing(view);
        if (!filterChosen) {
            // The board's default view applies once, when the page opens without a filter of its own.
            filterChosen = true;
            const { views, settings } = view.hashtags;
            const saved = views.find((entry) => entry.id === settings.default_view);
            if (saved !== undefined)
                keepFilter(viewFilter(saved));
        }
    }
    /**
     * One failed poll; after a few in a row the page says the board is not
     * answering. Returns whether it redrew the page.
     */
    function pollFailed() {
        failures += 1;
        if (failures < FAILURES_BEFORE_DOWN || page.down)
            return false;
        page.down = true;
        screen.draw();
        return true;
    }
    /**
     * Takes in the reply to the `asked`th state request, which holds `topic`'s
     * updates, unless the page's view is newer; returns whether it redrew the page.
     */
    function pollAnswered(reply, topic, asked) {
        failures = 0;
        const changed = reply.data["changed"] === true && asked >= newerFrom;
        const drawn = changed || page.down || reply.status === 401;
        page.down = false;
        page.tokenBad = reply.status === 401;
        if (changed) {
            accept(reply.data, asked);
            page.updatesOf = topic;
        }
        if (drawn)
            screen.draw();
        return drawn;
    }
    /**
     * Asks the board for what changed and takes it in. Returns whether the page
     * was redrawn, or null when the board could not be reached.
     */
    async function readState() {
        const topic = currentTopic() ?? "";
        const version = page.view === null || page.updatesOf !== topic
            ? ""
            : `${page.view.boot_id}:${page.view.version}`;
        const query = `v=${encodeURIComponent(version)}&topic=${encodeURIComponent(topic)}`;
        stateAsks += 1;
        const asked = stateAsks;
        let reply;
        try {
            reply = await getJson(token, `state?${query}`);
        }
        catch {
            return null;
        }
        return pollAnswered(reply, topic, asked);
    }
    /** Asks the board for what changed; returns whether the page was redrawn. */
    async function poll() {
        if (page.tokenBad || document.hidden)
            return false;
        return (await readState()) ?? pollFailed();
    }
    /** Whether the open topic page needs updates the page does not hold yet. */
    function lacksTopicUpdates() {
        const topic = currentTopic();
        return topic !== null && page.view !== null && page.updatesOf !== topic;
    }
    /**
     * The routes whose second step shows what the board answered with the code
     * (the topics a whole-hashtag change touches): their step shows once the
     * code is here.
     */
    const SHOWS_REPLY = new Set(["hashtags/rename", "hashtags/merge", "hashtags/delete"]);
    /** Each step's code from the board, null when the board refused it. */
    const codes = new WeakMap();
    /** The step last asked for at each key, until cancelled: only its code shows a step that waits for it. */
    const asking = new Map();
    /**
     * Asks the board for the code that confirms `asked`, and puts it in the step.
     * A refusal takes the step off the page and says why, as a refused request
     * does (post); asking for a code changes nothing on the board, so no poll.
     */
    async function askForCode(key, asked) {
        let reply;
        try {
            reply = await postJson(token, asked.path, asked.body);
        }
        catch {
            reply = { status: 0, data: { message: "連不上看板服務，這次沒有送出。" } };
        }
        page.tokenBad = reply.status === 401;
        const confirm = reply.data["confirm"];
        const noticeBefore = page.notice;
        page.notice =
            reply.status === 200 ? null : String(reply.data["message"] ?? "看板拒絕了這個操作。");
        if (reply.status !== 200 || typeof confirm !== "string") {
            if (page.pending.get(key) === asked)
                page.pending.delete(key);
            screen.draw();
            return null;
        }
        asked.confirm = confirm;
        asked.expiresAt = Number(reply.data["expires_at"]);
        asked.data = reply.data;
        const shows = SHOWS_REPLY.has(asked.path);
        if (shows && asking.get(key) === asked)
            page.pending.set(key, asked);
        if (shows || noticeBefore !== null)
            screen.draw();
        return confirm;
    }
    /**
     * Whether the board, read now that the code is here, still shows what the
     * step showed when the captain confirmed it (`shown`, bound.ts): the page
     * drew the step from its own view, which can be older than the code, and
     * the code binds the board as it was when issued. Says why when not.
     */
    async function stillShows(step, shown) {
        if (shown === null)
            return true;
        if ((await readState()) === null) {
            page.notice = "連不上看板服務，這次沒有送出。";
            return false;
        }
        if (boundShown(page.view, step) === shown)
            return true;
        page.notice = "確認之後，看板上的這一項變了，這次沒有送出；請看過之後再確認一次。";
        return false;
    }
    /**
     * Sends the second step of `step`, confirmed at `key` while the page showed
     * `shown`, once its code is here and the board still shows the same.
     */
    async function redeem(key, step, shown) {
        let confirm;
        try {
            confirm = step.confirm ?? (await codes.get(step)) ?? null;
            if (confirm !== null && !(await stillShows(step, shown)))
                confirm = null;
        }
        finally {
            page.sending -= 1;
        }
        if (confirm === null) {
            screen.draw();
            return;
        }
        const data = await post(step.path, { ...step.body, confirm });
        if (data !== null && key.startsWith("answer:"))
            page.drafts.delete(key.replace("answer:", "answer-text:"));
        screen.draw();
    }
    /** The board's reply to a change, or null when it could not be reached. */
    async function send(path, body) {
        page.sending += 1;
        try {
            return await postJson(token, path, body);
        }
        catch {
            return null;
        }
        finally {
            page.sending -= 1;
        }
    }
    /** Draws the change `shows` over the board's view until the board answers it. */
    function show(shows) {
        if (page.view === null)
            return;
        if (showing.size === 0)
            boardView = page.view;
        showing.set(shows, null);
        page.view = withShowing(boardView ?? page.view);
    }
    /**
     * The board answered the change `shows`. Taken, it stays drawn until the
     * reply to a state request sent from now on; not taken, it comes off the page.
     */
    function answered(shows, taken) {
        if (!showing.has(shows))
            return;
        if (taken) {
            showing.set(shows, stateAsks);
            return;
        }
        showing.delete(shows);
        if (boardView !== null)
            page.view = withShowing(boardView);
    }
    /**
     * Sends a change to the board. The page answers the click at once: the
     * change as `shows` draws it over the board's view (optimistic.ts) and
     * 送出中… show in one redraw. A reply the board sent before it took the
     * change keeps it drawn; the board's view once it took it takes its place;
     * a change the board did not take comes off the page. Returns the reply's
     * data when the board accepted it.
     */
    async function post(path, body, shows) {
        if (page.down) {
            screen.toast("看板服務沒有回應，這次沒有送出。");
            return null;
        }
        if (shows !== undefined)
            show(shows);
        const sent = send(path, body);
        screen.draw();
        const reply = await sent;
        if (shows !== undefined)
            answered(shows, reply?.status === 200);
        if (reply === null) {
            screen.toast("連不上看板服務，這次沒有送出。");
            if (!(await poll()))
                screen.draw();
            return null;
        }
        page.tokenBad = reply.status === 401;
        page.notice =
            reply.status === 200 ? null : String(reply.data["message"] ?? "看板拒絕了這個操作。");
        // The poll redraws when the board changed; otherwise the notice still needs a redraw.
        if (!(await poll()))
            screen.draw();
        return reply.status === 200 ? reply.data : null;
    }
    /** Puts the filter and the tab in the home page's URL fragment, without a scroll or a history entry. */
    function keepHash() {
        if (currentTopicHash() === null)
            history.replaceState(null, "", `${location.pathname}${filterHash(page.filter, page.tab)}`);
    }
    function keepFilter(filter) {
        page.filter = filter;
        keepHash();
    }
    function setFilter(filter) {
        keepFilter(filter);
        screen.draw();
    }
    /** Like the filter, a tab adds no history entry: the browser's back still leaves the page. */
    function setTab(tab) {
        page.tab = tab;
        keepHash();
        screen.draw();
        window.scrollTo(0, 0);
    }
    function queueOf(topic) {
        return QUEUES.find((queue) => page.view?.queues[queue].includes(topic)) ?? null;
    }
    /** Says what a move will and will not do, so nobody expects work to start or stop at once. */
    function moveFeedback(from, to) {
        if (from === "later" && to !== "later") {
            screen.toast(`會通知 ${agentName()}；拖回「暫緩」就不通知。`, Date.now() + NOTIFY_SECONDS * 1000);
        }
        else if (to === "later") {
            screen.toast(`已移到「暫緩」。已經在跑的 worker 不會停；還在排隊的項目要等 ${agentName()} 下次重新評估才會被停住。`);
        }
        else {
            screen.toast(`順序已更新。${agentName()} 下次重新評估派工時才會照新順序，不會馬上開工。`);
        }
    }
    /** Sends the draft at `key`; its box empties at once, and gets the text back if the board refuses it. */
    async function sendDraft(path, body, key) {
        const text = page.drafts.get(key) ?? "";
        if (text.trim() === "")
            return;
        page.drafts.delete(key);
        if ((await post(path, { ...body, text })) === null && !page.drafts.has(key)) {
            page.drafts.set(key, text);
            screen.draw();
        }
    }
    const actions = {
        open: (topic) => {
            location.hash =
                topic === null ? filterHash(page.filter, page.tab) : `#/topic/${encodeURIComponent(topic)}`;
        },
        refresh: () => void post("refresh", {}),
        draft: (key, value) => {
            page.drafts.set(key, value);
        },
        setPanel: (panel) => {
            page.panel = panel;
            screen.draw();
        },
        edit: (key, on) => {
            const [field, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
            const topic = page.view?.topics[id];
            if (on) {
                page.editing.add(key);
                page.drafts.set(key, (field === "name" ? topic?.name : topic?.goal) ?? "");
            }
            else {
                page.editing.delete(key);
                page.drafts.delete(key);
            }
            screen.draw();
        },
        topic: (op, body) => {
            void post(`topics/${op}`, body).then((data) => {
                if (data !== null && op === "reopen")
                    moveFeedback("later", "normal");
            });
        },
        move: (topic, queue, anchor) => {
            const from = queueOf(topic);
            const where = "last" in anchor ? {} : anchor;
            const shows = (view) => withMove(view, topic, queue, anchor);
            void post("topics/move", { id: topic, queue, ...where }, shows).then((data) => {
                if (data !== null)
                    moveFeedback(from, queue);
            });
        },
        ask: (key, path, body) => {
            if (page.down) {
                screen.toast("看板服務沒有回應，這次沒有送出。");
                return;
            }
            const asked = { path, body, confirm: null, expiresAt: Infinity, data: {} };
            asking.set(key, asked);
            codes.set(asked, askForCode(key, asked));
            // The second step shows at once; the board's code comes while the captain reads it.
            if (SHOWS_REPLY.has(path))
                return;
            page.pending.set(key, asked);
            screen.draw();
        },
        confirm: (key) => {
            const pending = page.pending.get(key);
            if (pending === undefined)
                return;
            const shown = boundShown(page.view, pending);
            page.pending.delete(key);
            page.panel = null;
            // The step leaves the page at once, with 送出中… until the board answers.
            page.sending += 1;
            screen.draw();
            void redeem(key, pending, shown);
        },
        cancel: (key) => {
            if (key === "notice")
                page.notice = null;
            page.pending.delete(key);
            asking.delete(key);
            screen.draw();
        },
        claim: (task) => void post("todos/claim", { task }),
        message: (topic, key) => void sendDraft("messages", { topic }, key),
        direct: (home, task, key) => void sendDraft("direct", { home, task }, key),
        tag: (home, task, topic) => {
            const shows = (view) => withAgentTopic(view, home, task, topic);
            void post("agents/tag", { home, task, topic }, shows);
        },
        resend: (write) => {
            if (write.state === "unknown")
                actions.ask(`resend:${write.id}`, "writes/resend", { write_id: write.id });
            else
                void post("writes/resend", { write_id: write.id });
        },
        ignore: (write) => void post("writes/ignore", { write_id: write.id }),
        send: (path, body) => {
            const now = Date.now();
            const shows = (view) => withSnooze(view, body, now);
            void post(path, body, path === "cards/snooze" ? shows : undefined);
        },
        setFilter,
        setTab,
        setSegment: (segment) => {
            page.segment = segment;
            screen.draw();
        },
        setOrder: (order) => {
            // A chosen saved view keeps its own order; otherwise this page does (spec/card-sort.markdown).
            const saved = page.view?.hashtags.views.find((entry) => entry.id === page.filter.view);
            if (saved !== undefined) {
                const { id, name, any, none, text, untagged } = saved;
                void post("views/save", { id, name, any, none, text, untagged, order });
                return;
            }
            page.order = order;
            screen.draw();
            localStorage.setItem(ORDER_KEY, order);
        },
        setTagPanel: (panel) => {
            page.tagPanel = panel;
            screen.draw();
        },
        setSchedulePanel: (panel) => {
            page.schedulePanel = panel;
            screen.draw();
        },
        toggle: (key) => {
            if (!page.open.delete(key))
                page.open.add(key);
            screen.draw();
        },
    };
    function hashChanged() {
        // A link from `open` pasted into this tab changes only the fragment; loading
        // the page again takes its token the way the first load does.
        if (tokenInHash(location.hash) !== null) {
            location.reload();
            return;
        }
        page.panel = null;
        if (currentTopicHash() === null) {
            page.filter = parseFilterHash(location.hash) ?? NO_FILTER;
            page.tab = parseTab(location.hash);
        }
        // The page opens at once; a topic page whose updates are not here yet
        // says so in its 更新 until the board's reply brings them.
        screen.draw();
        window.scrollTo(0, 0);
        if (lacksTopicUpdates())
            void poll();
    }
    function expirePending() {
        if (page.pending.size === 0)
            return;
        for (const [key, pending] of page.pending) {
            if (pending.expiresAt <= Date.now())
                page.pending.delete(key);
        }
        screen.draw();
    }
    return { page, actions, poll, hashChanged, expirePending };
}
