/**
 * The files a paste gives a comment. A spreadsheet's cells come as
 * their text and as a picture of them: words that can be read are pasted as
 * words, and the browser does it.
 */
export function filesPasted(held: {
  types: readonly string[];
  files: Iterable<File> | ArrayLike<File>;
}): File[] {
  return held.types.includes("text/plain") ? [] : Array.from(held.files);
}

/**
 * The files of a comment on their way: how many, and why the last one refused
 * was. Kept by whoever keeps the comment, since the panel may show another tab
 * or another row before they arrive.
 */
export type FilesComing = { count: number; problem: string };

/** What becomes of them, from what they are when it happens. */
export type FilesComingChange = (now: FilesComing) => FilesComing;

export const NO_FILES_COMING: FilesComing = { count: 0, problem: "" };
