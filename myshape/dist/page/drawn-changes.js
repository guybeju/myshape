export class DrawnChanges {
    /** Null while no change is drawn. */
    drawn = null;
    /** The board's view, the reply to the `asked`th state request, with the changes it does not hold drawn over it. */
    over(view, asked) {
        const drawn = this.drawn;
        if (drawn === null)
            return view;
        for (const [shows, takenAt] of drawn.changes)
            if (takenAt !== null && asked > takenAt)
                drawn.changes.delete(shows);
        drawn.board = view;
        return this.shown(drawn);
    }
    /** Draws `shows` over `view`, the page's view, until the board answers it. */
    show(view, shows) {
        if (this.drawn === null)
            this.drawn = { board: view, changes: new Map() };
        this.drawn.changes.set(shows, null);
        return this.shown(this.drawn);
    }
    /**
     * The board answered the change `shows`, after the page sent `asks` state
     * requests. Taken, it stays drawn until the reply to a state request sent
     * from now on; not taken, it comes off, and this returns the view without
     * it. Returns null when the page's view stays as it is.
     */
    answered(shows, taken, asks) {
        const drawn = this.drawn;
        if (drawn === null || !drawn.changes.has(shows))
            return null;
        if (taken) {
            drawn.changes.set(shows, asks);
            return null;
        }
        drawn.changes.delete(shows);
        return this.shown(drawn);
    }
    /** The board's view with every change in `drawn` drawn over it; forgets the board's view once no change is left. */
    shown(drawn) {
        if (drawn.changes.size === 0)
            this.drawn = null;
        let view = drawn.board;
        for (const shows of drawn.changes.keys())
            view = shows(view);
        return view;
    }
}
