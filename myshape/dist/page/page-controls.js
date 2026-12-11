export class PageControls {
    context;
    constructor(context) {
        this.context = context;
    }
    /** Keeps what was typed at `key`, without a redraw: the box already shows it. */
    draft(key, value) {
        this.context.page.drafts.set(key, value);
    }
    /** Sets one of the page's own settings, such as an open panel, and redraws. */
    set(key, value) {
        this.context.page[key] = value;
        this.context.screen.draw();
    }
    /** Starts or ends editing the name or goal at `key` ("name:<topic>" or "goal:<topic>"). */
    edit(key, on) {
        const { page, screen } = this.context;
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
    }
    toggle(key) {
        const { page, screen } = this.context;
        if (!page.open.delete(key))
            page.open.add(key);
        screen.draw();
    }
}
