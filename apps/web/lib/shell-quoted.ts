/** Characters no shell reads as anything but themselves. */
const PLAIN = /^[A-Za-z0-9_@%+:,./-]+$/;

/**
 * One argument of a command that is given to copy: a shell hands `text` to
 * the program as it is, and runs nothing of it, whatever it holds.
 */
export function shellQuoted(text: string): string {
  return PLAIN.test(text)
    ? text
    : `'${text.replaceAll("'", String.raw`'\''`)}'`;
}
