import { plural } from "@lingui/core/macro";
import { toast } from "sonner";

/** Says that some links did not come back with the rows just restored. */
export function sayLinksLeft(count: number): void {
  if (count === 0) return;
  toast.warning(
    plural(count, {
      one: "# link was not put back: the row on its other side is locked or signed.",
      other:
        "# links were not put back: the rows on their other side are locked or signed.",
    }),
  );
}

/** Says that some values no longer fit a field converted since the delete. */
export function sayValuesCleared(count: number): void {
  if (count === 0) return;
  toast.warning(
    plural(count, {
      one: "# value no longer fits its field, converted since: it came back empty, and stays in the row's history.",
      other:
        "# values no longer fit their fields, converted since: they came back empty, and stay in the rows' history.",
    }),
  );
}

/** Says that rows an undo was to delete stay, and which: `names`. */
export function sayRowsKept(count: number, names: string | undefined): void {
  if (count === 0) return;
  toast.warning(
    plural(count, {
      one: "# row stays: someone else has worked on it since.",
      other: "# rows stay: someone else has worked on them since.",
    }),
    { description: names },
  );
}
