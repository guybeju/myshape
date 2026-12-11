// The changes the page sent and draws over the board's view (optimistic.ts)
// until the board's view holds them: the page answers a click at once, and
// a reply the board sent before it took a change does not take it away.
import type { View } from "./state.js";

/** Draws one change over a view. */
export type Shows = (view: View) => View;

interface Drawn {
  /** The board's last view, without the changes drawn over it. */
  board: View;
  /**
   * The changes, oldest first, each with how many state requests the page
   * had sent when the board took it (null until then). A reply to a state
   * request sent after that holds the change and takes its place; an earlier
   * one does not, so the change stays drawn over it.
   */
  changes: Map<Shows, number | null>;
}

export class DrawnChanges {
  /** Null while no change is drawn. */
  private drawn: Drawn | null = null;

  /** The board's view, the reply to the `asked`th state request, with the changes it does not hold drawn over it. */
  over(view: View, asked: number): View {
    const drawn = this.drawn;
    if (drawn === null) return view;
    for (const [shows, takenAt] of drawn.changes)
      if (takenAt !== null && asked > takenAt) drawn.changes.delete(shows);
    drawn.board = view;
    return this.shown(drawn);
  }

  /** Draws `shows` over `view`, the page's view, until the board answers it. */
  show(view: View, shows: Shows): View {
    const drawn = this.drawn ?? { board: view, changes: new Map() };
    drawn.changes.set(shows, null);
    this.drawn = drawn;
    return this.shown(drawn);
  }

  /**
   * The board answered the change `shows`, after the page sent `asks` state
   * requests. Taken, it stays drawn until the reply to a state request sent
   * from now on; not taken, it comes off, and this returns the view without
   * it. Returns null when the page's view stays as it is.
   */
  answered(shows: Shows, taken: boolean, asks: number): View | null {
    const drawn = this.drawn;
    if (drawn === null || !drawn.changes.has(shows)) return null;
    if (taken) {
      drawn.changes.set(shows, asks);
      return null;
    }
    drawn.changes.delete(shows);
    return this.shown(drawn);
  }

  /** The board's view with every change in `drawn` drawn over it; forgets the board's view once no change is left. */
  private shown(drawn: Drawn): View {
    if (drawn.changes.size === 0) this.drawn = null;
    let view = drawn.board;
    for (const shows of drawn.changes.keys()) view = shows(view);
    return view;
  }
}
