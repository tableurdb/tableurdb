/**
 * The files of a comment on their way: how many, and what is said of those
 * left out. Kept by whoever keeps the comment, since the panel may show another tab
 * or another row before they arrive.
 */
export type FilesComing = { count: number; leftOut: readonly string[] };

/** What becomes of them, from what they are when it happens. */
export type FilesComingChange = (now: FilesComing) => FilesComing;

export const NO_FILES_COMING: FilesComing = { count: 0, leftOut: [] };
