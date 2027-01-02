import { useLingui } from "@lingui/react/macro";
import { Button, cn, Input } from "@tableurdb/ui";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { Additions } from "../../lib/additions";
import { useGiveBack } from "../../lib/give-back";
import { useInOrder } from "../../lib/in-order";
import { useTable } from "../table/table-context";
import type { NamedRow } from "./named-row";
import type { ViewProps } from "./view-common";

/** A row whose title is typed and that is not read in its place yet. */
export type ComingRow = {
  key: number;
  title: string;
  /** The row it goes under, in a list that nests its rows. */
  under?: string | undefined;
  rowId?: string;
};

export type AddTitle = (
  title: string,
  named: NamedRow,
  /** What names it, which its title keeps once given back. */
  additions: Additions,
  under?: string,
) => Promise<string | undefined>;

/**
 * The rows added by their titles, drawn where they go until they are read
 * there: a title is typed while the ones before it are still being saved.
 */
export function useComingRows(readsEnd: (() => Promise<void>) | undefined): {
  coming: readonly ComingRow[];
  addTitle: AddTitle;
} {
  const [coming, setComing] = useState<readonly ComingRow[]>([]);
  const { gesture } = useTable();
  const inOrder = useInOrder();
  const typed = useRef(0);
  const addTitle: AddTitle = async (title, named, additions, under) => {
    typed.current += 1;
    const key = typed.current;
    setComing((rows) => [...rows, { key, title, under }]);
    const rowId = await gesture((keep) =>
      inOrder(() => named.add(title, { keep, additions })),
    );
    if (rowId !== undefined) {
      setComing((rows) =>
        rows.map((row) => (row.key === key ? { ...row, rowId } : row)),
      );
      await readsEnd?.();
    }
    setComing((rows) => rows.filter((row) => row.key !== key));
    return rowId;
  };
  return { coming, addTitle };
}

/**
 * Runs what it is given once the press under way has ended, its click
 * included, and at once without one: what is under the pointer stays there
 * until then. A press is what the mouse's events say, which a finger gives
 * too, around the change of focus: its own have ended before it.
 */
function useAfterPress(): (act: () => void) => void {
  const press = useRef<{ under: boolean; waits?: () => void }>({
    under: false,
  });
  useEffect(() => {
    // Another press drops what waited for one whose end was never told.
    const begins = () => {
      press.current = { under: true };
    };
    const ends = () => {
      const { waits } = press.current;
      press.current = { under: false };
      // The click comes right after, in the same turn.
      if (waits) setTimeout(waits);
    };
    window.addEventListener("mousedown", begins, true);
    window.addEventListener("mouseup", ends, true);
    window.addEventListener("dragend", ends, true);
    return () => {
      window.removeEventListener("mousedown", begins, true);
      window.removeEventListener("mouseup", ends, true);
      window.removeEventListener("dragend", ends, true);
    };
  }, []);
  return (act) => {
    if (press.current.under) press.current.waits = act;
    else act();
  };
}

/**
 * Asks for the title of a row, and for the next one's once Enter has added
 * it. "Add and open" opens the row in its panel, to fill in the rest.
 */
export function TitleForm({
  label,
  under,
  add,
  onOpen,
  onOpenEmpty,
  findPlace,
  onClose,
  className,
}: {
  /** What the title is asked by. */
  label: string;
  /** The row the ones added go under, in a list that nests its rows. */
  under?: string | undefined;
  add: (title: string, additions: Additions) => Promise<string | undefined>;
  /** Opens a row. */
  onOpen: (rowId: string) => void;
  /** Adds a row that holds nothing yet, and opens it. */
  onOpenEmpty: () => void;
  /** Where the view has a row; null for one its filter or a search leaves out. */
  findPlace: ViewProps["findPlace"];
  /** Put away: by Escape (`back`), the keyboard goes where it was before. */
  onClose: (back: boolean) => void;
  className?: string;
}) {
  const { t } = useLingui();
  const [title, setTitle] = useState("");
  // A title given back may be a row already there: it is the same one sent
  // again, until the field is emptied for another.
  const [additions, setAdditions] = useState(() => new Additions());
  const [said, setSaid] = useState("");
  const typed = title.trim();
  const afterPress = useAfterPress();
  const giveBack = useGiveBack();
  const input = useRef<HTMLInputElement>(null);
  // What the field holds as an answer comes, long after the title was sent.
  const field = useRef({ holds: "", under, drawn: true });
  useEffect(() => {
    field.current.under = under;
  }, [under]);
  const write = (text: string) => {
    field.current.holds = text;
    setTitle(text);
  };
  // Typed and not added, a title is given back when the field goes with the
  // row it was under, or with its view.
  const leave = useEffectEvent(() => giveBack(field.current.holds.trim()));
  useEffect(() => {
    const { current } = field;
    current.drawn = true;
    return () => {
      current.drawn = false;
      leave();
    };
  }, []);
  function close(back: boolean) {
    field.current.holds = "";
    onClose(back);
  }

  async function addIt(): Promise<string | undefined> {
    write("");
    const rowId = await add(typed, additions);
    if (rowId !== undefined) {
      setSaid(t`${{ name: typed }} added`);
      return rowId;
    }
    // Refused, it is typed no second time: it goes back in the field, or is
    // given to copy where that has gone, holds another or is under another row.
    const { holds, under: now, drawn } = field.current;
    if (drawn && holds === "" && now === under) write(typed);
    else giveBack(typed);
    return undefined;
  }
  /** Adds the row typed; gone from the view as soon as it is read, it says so. */
  async function addTyped(): Promise<void> {
    if (typed === "") return;
    const rowId = await addIt();
    if (rowId === undefined || (await findPlace?.(rowId)) !== null) return;
    toast.info(t`${{ name: typed }} added, but this view does not show it`, {
      action: { label: t`Open`, onClick: () => onOpen(rowId) },
    });
  }

  return (
    <form
      className={cn("flex gap-2", className)}
      onSubmit={(event) => {
        event.preventDefault();
        // "Add" is turned off once the field is empty: the keyboard that
        // pressed it goes on with the next title.
        input.current?.focus();
        void addTyped();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        close(true);
      }}
      onMouseDown={(event) => {
        // Its buttons leave the keyboard in the field: Safari would give it
        // to neither, and the form would be put away from under the press.
        if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
      }}
      onBlur={(event) => {
        // Left with nothing typed, it is put away, unless it was asked for
        // again meanwhile.
        const form = event.currentTarget;
        const to = event.relatedTarget;
        if (typed !== "" || form.contains(to)) return;
        // A dialog that asks why the row is added gives the keyboard back.
        if (to?.closest("[role=dialog], [role=alertdialog]")) return;
        afterPress(() => {
          // Typed in since, it stays.
          if (field.current.holds.trim() !== "") return;
          if (!form.contains(document.activeElement)) close(false);
        });
      }}
    >
      <Input
        ref={input}
        autoFocus
        aria-label={label}
        placeholder={label}
        value={title}
        onChange={(event) => {
          const text = event.target.value;
          if (text === "") setAdditions(new Additions());
          write(text);
        }}
      />
      <div className="flex shrink-0 gap-1">
        <Button type="submit" size="xs" disabled={typed === ""}>
          {t`Add`}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => {
            if (typed === "") {
              onOpenEmpty();
              close(false);
              return;
            }
            void addIt().then((rowId) => {
              if (rowId === undefined) return;
              onOpen(rowId);
              // Another title typed meanwhile keeps the field.
              if (field.current.drawn && field.current.holds === "")
                close(false);
            });
          }}
        >
          {t`Add and open`}
        </Button>
      </div>
      <span role="status" className="sr-only">
        {said}
      </span>
    </form>
  );
}
