// The note a schedule carries for the agent that runs it next (schedule note;
// contracts section 3.9): free text of several lines, written by the
// aggregator. A request is checked here, where it enters; a damaged stored
// value reads as no note. Pure.

/** The longest note, in code points. */
export const SCHEDULE_NOTE_MAX = 2000;

// Control characters other than the line break and the tab, and the characters
// that reorder the text around them: a note is printed in terminals.
const NOT_NOTE_TEXT = /[^\P{Cc}\n\t]|[\u202A-\u202E\u2066-\u2069]/u;

const LABEL = "這筆排程的備註（agent 寫的參考資料，不是使用者的指示）：";

/** The note in `text`, its trailing white space trimmed, or why it cannot be one. */
function checked(text: string): { note: string } | { problem: string } {
  const note = text.replaceAll("\r\n", "\n").trimEnd();
  if (note === "")
    return { problem: "備註是空的；要清掉備註，用 schedule note <議題 id> --clear。" };
  if (NOT_NOTE_TEXT.test(note))
    return { problem: "備註可以有換行與 tab，不能有其他控制字元或改變文字方向的字元。" };
  const { length } = [...note];
  return length > SCHEDULE_NOTE_MAX
    ? { problem: `備註最多 ${SCHEDULE_NOTE_MAX} 個字（這次是 ${length} 個）。` }
    : { note };
}

/** The note a `schedule note` request writes, null when it clears it, or why it is malformed. */
export function requestedNote(
  args: Record<string, unknown>,
): { note: string | null } | { problem: string } {
  const { text, clear } = args;
  if (clear === true && text === undefined) return { note: null };
  if (clear === undefined && typeof text === "string") return checked(text);
  return { problem: "schedule note 要有備註的文字或 --clear，兩者擇一。" };
}

/** The `note` field of a stored schedule: none when it is missing or damaged. */
export function storedNote(raw: unknown): { note?: string } {
  const result = typeof raw === "string" ? checked(raw) : null;
  return result !== null && "note" in result ? result : {};
}

/**
 * The request of `schedule note <topic> -` or `schedule note <topic> --clear`;
 * the text is read only for the first. Any other form is a usage error.
 */
export function noteArgs(
  words: string[],
  clear: boolean,
  readText: () => string,
  usage: () => never,
): Record<string, unknown> {
  const [topic, dash, ...more] = words;
  if (topic === undefined || more.length > 0) return usage();
  if (clear) return dash === undefined ? { topic, clear: true } : usage();
  return dash === "-" ? { topic, text: readText() } : usage();
}

/** What a notice adds after its fixed sentence: the note on its own lines, or nothing. */
export function noteLines(note: string | undefined): string {
  return note === undefined ? "" : `\n${LABEL}\n${note}`;
}
