import { useLingui } from "@lingui/react/macro";
import { Plus } from "lucide-react";
import {
  type ComponentProps,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { NamedRow } from "./named-row";
import { TitleForm } from "./title-form";
import type { ViewProps } from "./view-common";

/** A card as it is typed, until the row it makes is read. */
export function ComingCards({ titles }: { titles: readonly string[] }) {
  return titles.map((title, at) => (
    <div
      key={at}
      className="mt-2 rounded-sm border border-border bg-card p-2.5 text-sm font-medium opacity-60"
    >
      <span className="line-clamp-2">{title}</span>
    </div>
  ));
}

/**
 * What adds a card under those of a stack. By its title where that is enough
 * for a row: Enter adds it and leaves the field ready for the next one.
 * Elsewhere, and by "Add and open", the row opens in its panel.
 */
export function NewCard({
  named,
  add,
  onOpen,
  onOpenEmpty,
  findPlace,
  listRef,
  drawn,
}: {
  named: NamedRow | undefined;
  add: ComponentProps<typeof TitleForm>["add"];
  /** Opens the row of a card. */
  onOpen: (rowId: string) => void;
  /** Adds a card that holds nothing yet, and opens it. */
  onOpenEmpty: () => void;
  findPlace: ViewProps["findPlace"];
  /** The cards of the stack, which the ones added go under. */
  listRef: RefObject<HTMLElement | null>;
  /** How many of them are drawn. */
  drawn: number;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // The card just added is seen: it goes last.
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    list?.scrollTo({ top: list.scrollHeight });
  }, [open, drawn, listRef]);

  if (!open || !named) {
    return (
      <button
        ref={button}
        type="button"
        onClick={() => (named ? setOpen(true) : onOpenEmpty())}
        className="mt-2 flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-card"
      >
        <Plus className="h-4 w-4" aria-hidden />
        {t`Add a card`}
      </button>
    );
  }
  return (
    <TitleForm
      className="mt-2 flex-col"
      label={named.label}
      add={add}
      onOpen={onOpen}
      onOpenEmpty={onOpenEmpty}
      findPlace={findPlace}
      onClose={(back) => {
        setOpen(false);
        // Drawn again once this is closed.
        if (back) requestAnimationFrame(() => button.current?.focus());
      }}
    />
  );
}
