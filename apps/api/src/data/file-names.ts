import { cutTo } from "@tableurdb/core";
import { cleanFilename, filenameOf } from "../attachments.js";

/** The most characters of a row's name before its file's own. */
const TITLE_LENGTH = 80;

/** A name no system reads as a folder, hides, or refuses for its ends. */
function plain(name: string): string {
  const blank = (at: number) => name[at] === "." || name[at]?.trim() === "";
  let start = 0;
  let end = name.length;
  while (start < end && blank(start)) start += 1;
  while (end > start && blank(end - 1)) end -= 1;
  return name.slice(start, end);
}

/**
 * Names the files an archive holds, no two alike: `Invoice 12 - scan.pdf`,
 * in a folder when it is given one. Some systems take two names that differ
 * by their case for the same: a second one is numbered.
 */
export function fileNamer(): (
  file: { title: string; filename: string },
  folder?: string,
) => string {
  const taken = new Set<string>();
  return ({ title, filename }, folder) => {
    const named = title.trim() ? plain(filenameOf(title)) : "";
    const own = plain(cleanFilename(filename)) || "file";
    const whole = named ? `${cutTo(named, TITLE_LENGTH).trim()} - ${own}` : own;
    const within = folder ? `${plain(filenameOf(folder)) || "files"}/` : "";
    const extension = /\.[^.\s]{1,16}$/.exec(whole)?.[0] ?? "";
    const stem = whole.slice(0, whole.length - extension.length);
    let name = `${within}${whole}`;
    for (let again = 2; taken.has(name.toLowerCase()); again += 1) {
      name = `${within}${stem} (${String(again)})${extension}`;
    }
    taken.add(name.toLowerCase());
    return name;
  };
}
