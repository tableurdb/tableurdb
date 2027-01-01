/** What a paste event holds (`DataTransfer`), of its words and its files. */
export type PastedData = {
  types: readonly string[];
  files: Iterable<File> | ArrayLike<File>;
  getData: (type: string) => string;
};

/**
 * The files a paste gives: a picture of the screen, files copied. A
 * spreadsheet's cells come as their text and as a picture of them: words that
 * can be read are pasted as words. A folder gives its files with their names
 * beside them, which are no words of the person's.
 */
export function filesPasted(held: PastedData): File[] {
  const files = Array.from(held.files);
  const words = held.getData("text/plain");
  return words === "" ||
    (!held.types.includes("text/html") && namesOf(words, files))
    ? files
    : [];
}

/** Whether these lines are the files' own names, or where they are kept. */
function namesOf(words: string, files: readonly File[]): boolean {
  const lines = words.split(/\r\n|\r|\n/).filter((line) => line !== "");
  const names = new Set(files.map(({ name }) => name));
  return (
    lines.length === files.length &&
    lines.every((line) => names.has(line.slice(line.lastIndexOf("/") + 1)))
  );
}
