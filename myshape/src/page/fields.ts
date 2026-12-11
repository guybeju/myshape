// Small pieces many cards share; they depend on nothing but the DOM helper and the page state.
import { h } from "./dom.js";
import type { Child } from "./dom.js";
import { WRITE_LABEL } from "./state.js";
import type { Actions, Page, View, WriteView } from "./state.js";

/** A topic's name; its id when the view does not hold it, 未分類 for no topic. */
export function topicName(view: View, topic: string | null): string {
  if (topic === null) return "未分類";
  const known = view.topics[topic];
  return known === undefined ? topic : known.name;
}

/** A text input whose content survives re-renders. */
export function draftInput(
  page: Page,
  actions: Actions,
  key: string,
  placeholder: string,
  onEnter?: () => void,
): HTMLElement {
  const typed = page.drafts.get(key);
  return h("input", {
    type: "text",
    "data-key": key,
    placeholder,
    value: typed === undefined ? "" : typed,
    oninput: (event) => actions.draft(key, (event.target as HTMLInputElement).value),
    onkeydown: (event) => {
      if ((event as KeyboardEvent).key === "Enter" && onEnter !== undefined) onEnter();
    },
  });
}

/** Where a write stands, as a pill; a state the page does not know shows as itself. */
export function writePill(write: WriteView): Child {
  const label = WRITE_LABEL[write.state];
  return h("span", { class: "pill" }, label === undefined ? write.state : label);
}
