import { cn } from "@tableurdb/ui";

/**
 * What opens a row drawn as a card: a button that holds the row's name
 * and covers the whole card, which must be positioned (`relative`). What
 * the card shows beside it stays what it is, so that an address among its
 * fields is still a link: inside a button a link is neither, to a screen
 * reader nor to the keyboard.
 */
export function CardOpener({
  name,
  onOpen,
  className,
  twoLines,
  current,
}: {
  name: string;
  onOpen: () => void;
  className?: string;
  /** The name goes on to a second line before it is cut: a phone's card. */
  twoLines?: boolean;
  /** Its row is the one open in the panel. */
  current?: boolean;
}) {
  return (
    <button
      type="button"
      data-opens-card=""
      onClick={onOpen}
      aria-current={current ? "true" : undefined}
      className={cn(
        "w-full cursor-pointer text-left font-medium after:absolute after:inset-0 after:rounded-sm focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring",
        twoLines ? "line-clamp-2 break-words" : "block truncate",
        className,
      )}
    >
      {name}
    </button>
  );
}
