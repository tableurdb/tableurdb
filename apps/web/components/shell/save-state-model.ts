/**
 * Where a settings page last saved, and how it went: said beside the
 * controls that asked (a section, a form), never in a corner of the
 * window.
 */
export type SaveMark = {
  /** The controls that asked: a section's or a form's own name. */
  key: string;
  status: "saving" | "saved" | "error";
  /** When it reached the server, once it has. */
  at: Date | null;
  /** What the server refused, in the reader's words. */
  refusal: string | null;
  /** Refused since someone else saved it since the page read it. */
  meanwhile?: boolean;
};

/** The marks of a page, each under the controls that asked. */
export type SaveMarks = ReadonlyMap<string, SaveMark>;

/**
 * The page's marks once a save begins. How the ones before went is no longer
 * said, but a save still on its way keeps its place, to say how it ends.
 */
export function begun(marks: SaveMarks, mark: SaveMark): SaveMarks {
  const underway = [...marks].filter(([, { status }]) => status === "saving");
  return new Map([...underway, [mark.key, mark]]);
}

/**
 * The page's marks once the save that began as `from` ends. A refusal is
 * always said. A success is said only where nothing was said since: it
 * would hide the refusal, or the wait, of a later save of the same controls.
 */
export function ended(
  marks: SaveMarks,
  from: SaveMark,
  end: SaveMark,
): SaveMarks {
  if (end.status !== "error" && marks.get(from.key) !== from) return marks;
  return new Map(marks).set(end.key, end);
}

/** The page's marks once what `key`'s controls were refused is dropped. */
export function dropped(marks: SaveMarks, key: string): SaveMarks {
  return new Map([...marks].filter(([of]) => of !== key));
}

/** Whether a save of the page is still on its way. */
export function saves(marks: SaveMarks): boolean {
  return [...marks.values()].some(({ status }) => status === "saving");
}
