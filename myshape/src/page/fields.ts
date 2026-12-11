// Small pieces many cards share; they depend on nothing but the DOM helper and the page state.
import { h } from "./dom.js";
import type { Child } from "./dom.js";
import { WRITE_LABEL } from "./state.js";
import type { Actions, Page, View, WriteView } from "./state.js";

export function topicName(view: View, topic: string | null): string {
  return topic === null ? "未分類" : (view.topics[topic]?.name ?? topic);
}

/** A text input whose content survives re-renders. */
export function draftInput(
  page: Page,
  actions: Actions,
  key: string,
  placeholder: string,
  onEnter?: () => void,
): HTMLElement {
  return h("input", {
    type: "text",
    "data-key": key,
    placeholder,
    value: page.drafts.get(key) ?? "",
    oninput: (event) => actions.draft(key, (event.target as HTMLInputElement).value),
    onkeydown: (event) => {
      if ((event as KeyboardEvent).key === "Enter" && onEnter !== undefined) onEnter();
    },
  });
}

/** Where a write stands, as a pill; a state the page does not know shows as itself. */
export function writePill(write: WriteView): Child {
  return h("span", { class: "pill" }, WRITE_LABEL[write.state] ?? write.state);
}
