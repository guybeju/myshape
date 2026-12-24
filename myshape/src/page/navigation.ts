// Where the page is: the filter and the tab the URL fragment keeps on the
// home page, a topic page, and the board's default view the first time the
// board names it.
import { tokenInHash } from "./api.js";
import type { PageContext } from "./context.js";
import { NO_FILTER, filterHash, parseFilterHash, parseTab, viewFilter } from "./filter.js";
import type { Filter, Tab } from "./filter.js";
import { currentTopic } from "./state.js";
import type { View } from "./state.js";

/** The filter the URL fragment names, or none. */
export function urlFilter(): Filter {
  const named = parseFilterHash(location.hash);
  return named === null ? NO_FILTER : named;
}

function currentTopicHash(): string | null {
  return location.hash.startsWith("#/topic/") ? location.hash : null;
}

export class Navigation {
  /** Whether the page has applied a filter yet: the URL's, or the default view once the board names it. */
  private filterChosen: boolean;

  /** `readTopic` asks the board for the open topic's updates. */
  constructor(
    private readonly context: PageContext,
    private readonly readTopic: () => void,
  ) {
    this.filterChosen = parseFilterHash(location.hash) !== null;
  }

  /** The board's default view applies once, when the page opens without a filter of its own. */
  firstView(view: View): void {
    if (this.filterChosen) return;
    this.filterChosen = true;
    const { views, settings } = view.hashtags;
    const saved = views.find((entry) => entry.id === settings.default_view);
    if (saved !== undefined) this.keepFilter(viewFilter(saved));
  }

  open(topic: string | null): void {
    const { page } = this.context;
    location.hash =
      topic === null ? filterHash(page.filter, page.tab) : `#/topic/${encodeURIComponent(topic)}`;
  }

  setFilter(filter: Filter): void {
    this.keepFilter(filter);
    this.context.screen.draw();
  }

  /** Like the filter, a tab adds no history entry: the browser's back still leaves the page. */
  setTab(tab: Tab): void {
    this.context.page.tab = tab;
    this.keepHash();
    this.context.screen.draw();
    window.scrollTo(0, 0);
  }

  /** Follows the URL fragment the captain changed (a topic link, back, a pasted filter). */
  hashChanged(): void {
    const { page, screen } = this.context;
    // A link from `open` pasted into this tab changes only the fragment; loading
    // the page again takes its token the way the first load does.
    if (tokenInHash(location.hash) !== null) {
      location.reload();
      return;
    }
    page.panel = null;
    page.reports.clear();
    if (currentTopicHash() === null) {
      page.filter = urlFilter();
      page.tab = parseTab(location.hash);
    }
    // The page opens at once; a topic page whose updates are not here yet
    // says so in its 更新 until the board's reply brings them.
    screen.draw();
    window.scrollTo(0, 0);
    if (this.lacksTopicUpdates()) this.readTopic();
  }

  /** Puts the filter and the tab in the home page's URL fragment, without a scroll or a history entry. */
  private keepHash(): void {
    const { page } = this.context;
    if (currentTopicHash() === null)
      history.replaceState(null, "", `${location.pathname}${filterHash(page.filter, page.tab)}`);
  }

  private keepFilter(filter: Filter): void {
    this.context.page.filter = filter;
    this.keepHash();
  }

  /** Whether the open topic page needs updates the page does not hold yet. */
  private lacksTopicUpdates(): boolean {
    const { page } = this.context;
    const topic = currentTopic();
    return topic !== null && page.view !== null && page.updatesOf !== topic;
  }
}
