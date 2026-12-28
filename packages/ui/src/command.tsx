import { Command as CommandPrimitive, useCommandState } from "cmdk";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";

/** Marks an option found elsewhere than in its own text (`found`). */
const FOUND = "tdb:found";

/** Marks the keyword that holds an option's description (`about`). */
const ABOUT = "tdb:about:";

/** Case and accents set aside, so "ines" finds "Inès". */
function folded(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("en");
}

/** The score of a word that starts with what was typed. */
const WORD_START = 0.8;

/**
 * How well `hay` holds `needle`, once both are folded: a whole match, a
 * start, a word that starts with it, or the letters in a row. Letters
 * scattered through the text are not a match: they would keep a page
 * whose keywords happen to hold them.
 */
function hold(hay: string, needle: string): number {
  const text = folded(hay);
  if (text === needle) return 1;
  if (text.startsWith(needle)) return 0.9;
  if (text.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(needle))) {
    return WORD_START;
  }
  return text.includes(needle) ? 0.6 : 0;
}

/** Where each word typed starts one of the text, or nothing if one does not. */
function wordsIn(text: string, needle: string): number[] | undefined {
  const starts = [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)].map((word) => ({
    word: folded(word[0]),
    at: word.index,
  }));
  const found: number[] = [];
  for (const word of needle.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const start = starts.find((one) => one.word.startsWith(word));
    if (!start) return undefined;
    found.push(start.at);
  }
  return found.length > 0 ? found : undefined;
}

/** A word found this far in a description is seen without cutting it. */
const IN_SIGHT = 40;

/** What a cut one keeps before the first word found, so that it reads. */
const BEFORE = 24;

/**
 * The part of a description that says why an option is there: whole, or from
 * a little before the first word found, cut between words. Undefined when the
 * option's own text already holds what was typed, or its description does not.
 */
export function foundInAbout(
  value: string,
  about: string,
  search: string,
): string | undefined {
  const needle = folded(search.trim());
  if (needle.length === 0 || commandScore(value, search) > 0) return undefined;
  const at = wordsIn(about, needle);
  if (!at) return undefined;
  const line = (text: string) => text.replace(/\s+/g, " ").trim();
  const first = Math.min(...at);
  if (first <= IN_SIGHT) return line(about);
  const from = about.slice(first - BEFORE, first).search(/\s/);
  const start = from < 0 ? first : first - BEFORE + from;
  return `… ${line(about.slice(start))}`;
}

/**
 * An option is kept when its text, or a keyword, holds what was typed as
 * letters in a row, best match first; then, of several words, when each
 * starts one of its own ("sales cont" finds "Sales CRM Contacts"). After all
 * of these comes one whose description holds a start of each word. One found
 * elsewhere (a row the server found by any of its fields) is kept whatever its
 * text, and last: Enter takes what the person named.
 */
export function commandScore(
  value: string,
  search: string,
  keywords?: string[],
): number {
  if (keywords?.includes(FOUND)) return Number.MIN_VALUE;
  const needle = folded(search.trim());
  if (needle.length === 0) return 1;
  const about = keywords?.find((word) => word.startsWith(ABOUT));
  const texts = [value, ...(keywords ?? []).filter((word) => word !== about)];
  const best = Math.max(...texts.map((text) => hold(text, needle)));
  const words = needle.split(/\s+/);
  if (best > 0) return best;
  if (
    words.length > 1 &&
    words.every((word) => texts.some((text) => hold(text, word) >= WORD_START))
  ) {
    return 0.4;
  }
  return about && wordsIn(about.slice(ABOUT.length), needle) ? 0.2 : 0;
}

export function Command({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      className={cn("flex flex-col overflow-hidden", className)}
      filter={commandScore}
      {...props}
    />
  );
}

/** What is typed in the command's input. */
export function useCommandSearch(): string {
  return useCommandState((state) => state.search);
}

export function CommandInput({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <CommandPrimitive.Input
      className={cn(
        "h-10 w-full border-b border-border bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** The options. With none left it is hidden: a listbox holds options. */
export function CommandList({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.List>) {
  const empty = useCommandState((state) => state.filtered.count === 0);
  return (
    <CommandPrimitive.List
      hidden={empty}
      className={cn("max-h-80 overflow-y-auto p-1", className)}
      {...props}
    />
  );
}

/**
 * What the command says beside its list: `empty` when what is typed leaves
 * no option, `note` otherwise (a search still going, what it left out). One
 * region, beside `CommandList` and not in it, there before what it says so
 * that it is announced.
 */
export function CommandStatus(props: { empty: ReactNode; note?: ReactNode }) {
  const none = useCommandState((state) => state.filtered.count === 0);
  return (
    <div role="status">
      {none ? (
        <div className="px-3 py-6 text-center text-sm text-muted-foreground">
          {props.empty}
        </div>
      ) : props.note ? (
        <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
          {props.note}
        </p>
      ) : null}
    </div>
  );
}

export function CommandGroup({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      className={cn(
        "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

type ItemProps = ComponentProps<typeof CommandPrimitive.Item> & {
  /** Found elsewhere than in its text: kept, and after the others. */
  found?: boolean;
};

export function CommandItem({
  about,
  ...props
}: ItemProps & {
  /** Its description: found by it after the names, and then shown. */
  about?: string;
}) {
  return about ? (
    <DescribedItem about={about} {...props} />
  ) : (
    <PlainItem {...props} />
  );
}

/** Reads what is typed, which a plain option leaves to the list. */
function DescribedItem({
  about,
  keywords,
  className,
  children,
  ...props
}: ItemProps & { about: string }) {
  const why = foundInAbout(props.value ?? "", about, useCommandSearch());
  return (
    <PlainItem
      keywords={[...(keywords ?? []), `${ABOUT}${about}`]}
      className={cn(why && "flex-wrap gap-y-0", className)}
      {...props}
    >
      {children}
      {why ? (
        <span className="basis-full truncate pl-6 text-xs text-muted-foreground">
          {why}
        </span>
      ) : null}
    </PlainItem>
  );
}

function PlainItem({
  className,
  found = false,
  keywords,
  ...props
}: ItemProps) {
  return (
    <CommandPrimitive.Item
      keywords={found ? [...(keywords ?? []), FOUND] : keywords}
      className={cn(
        "flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-sm data-[selected=true]:bg-marked",
        className,
      )}
      {...props}
    />
  );
}
