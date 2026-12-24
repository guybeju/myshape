// The reads of the reports that ended occurrences linked: one read for each
// press of a report's button. The request names the occurrence and the part's
// number, never a file; the board looks its own stored link up (api.ts).
import { getJson } from "./api.js";
import { refusal } from "./changes.js";
import { REPORT_ROUTE, reportId } from "./report-panel.js";
/** What the board's reply shows in the button's place or under it. */
function answered(reply) {
    const why = refusal(reply);
    if (why !== null)
        return { state: "refused", why };
    const { name, text, mtime } = reply.data["report"];
    return { state: "shown", name, text, mtime };
}
export class Reports {
    context;
    constructor(context) {
        this.context = context;
    }
    /** Closes the report when it is open or asked for; else asks the board for it. */
    toggle(key, part) {
        const { page, screen } = this.context;
        const id = reportId(key, part);
        if (!page.reports.delete(id)) {
            const asked = { state: "asking" };
            page.reports.set(id, asked);
            void this.ask(id, asked, key, part);
        }
        screen.draw();
    }
    async ask(id, asked, key, part) {
        const { page, screen, token } = this.context;
        const number = part === null ? "" : `&part=${part}`;
        const reply = await getJson(token, `${REPORT_ROUTE}?key=${encodeURIComponent(key)}${number}`).catch(() => null);
        // Closed, or the page moved on, before the board answered.
        if (page.reports.get(id) !== asked)
            return;
        if (reply === null || reply.status === 401)
            page.reports.delete(id);
        else
            page.reports.set(id, answered(reply));
        if (reply === null)
            screen.toast("連不上看板服務，沒有讀到檔案。");
        else
            page.tokenBad = reply.status === 401;
        screen.draw();
    }
}
