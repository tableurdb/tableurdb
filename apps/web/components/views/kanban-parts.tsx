import { MAX_KANBAN_COLUMNS } from "@tableurdb/core";
import { cn, OptionBadge } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";

/**
 * What a board's stack is drawn from, whoever reads it: the app's kanban,
 * where cards are carried from one to another, and a kanban's link, where
 * nothing moves. What each does with a stack (a place to drop, a list
 * read as it scrolls) it adds itself, on the element or inside it.
 */

type StackProps = Omit<
  ComponentProps<"section">,
  "children" | "color" | "aria-label"
> & {
  /** The stack's own name; none for the rows whose field holds nothing. */
  label: string;
  /** The lane it is in, which its name read aloud says too. */
  lane?: string | undefined;
  color?: string | undefined;
  /** Its rows, as the database counts them. */
  count: number;
  /** Folds the stack to a strip, or opens it again. */
  onToggle: () => void;
};

/** A stack folded to a narrow strip: its count, and its name upright. */
export function FoldedStack({
  label,
  lane,
  color,
  count,
  onToggle,
  className,
  ...section
}: StackProps) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const name = label || t`No value`;
  return (
    <section
      {...section}
      aria-label={lane === undefined ? name : `${name}, ${lane}`}
      className={cn(
        "flex w-10 shrink-0 flex-col items-center rounded-sm bg-muted/70 py-2",
        className,
      )}
    >
      {/* Named by what it shows, its count and its name: a label of its
          own would leave out the text a person sees on it. That it
          opens the stack is said by `aria-expanded`. */}
      <button
        type="button"
        className="flex flex-1 flex-col items-center gap-2 rounded-md px-1 py-1 hover:bg-card"
        aria-expanded={false}
        onClick={onToggle}
      >
        <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
        <span className="text-xs text-muted-foreground">
          {formatNumber(count, locale)}
        </span>{" "}
        <span className="text-sm font-medium [writing-mode:vertical-rl]">
          {color ? <OptionBadge color={color}>{name}</OptionBadge> : name}
        </span>
      </button>
    </section>
  );
}

/** An open stack: its name, its count and what folds it, over its cards. */
export function OpenStack({
  menu,
  figures,
  label,
  lane,
  color,
  count,
  onToggle,
  className,
  children,
  ...section
}: StackProps & {
  /** What else is done with the stack, beside what folds it. */
  menu?: ReactNode;
  figures?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const name = label || t`No value`;
  return (
    <section
      {...section}
      aria-label={lane === undefined ? name : `${name}, ${lane}`}
      className={cn(
        "flex w-72 shrink-0 flex-col rounded-sm bg-muted/70 p-2",
        className,
      )}
    >
      <header className="mb-2 flex items-center gap-2 px-1">
        {color ? (
          <OptionBadge color={color}>{label}</OptionBadge>
        ) : (
          <span className="text-sm font-medium">{name}</span>
        )}
        <span className="text-xs text-muted-foreground">
          {formatNumber(count, locale)}
        </span>
        <div className="ml-auto flex shrink-0 items-center">
          {menu}
          <button
            type="button"
            className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-card hover:text-foreground"
            aria-expanded
            aria-label={t`Collapse column ${{ name: name }}`}
            onClick={onToggle}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </header>
      {figures}
      {children}
    </section>
  );
}

/** Says that a board leaves lanes out, and how to see them. */
export function LanesLeftOut() {
  const { t } = useLingui();
  return (
    <p className="px-1 text-xs text-muted-foreground">
      {t`This board has more lanes than are drawn: filter the view to see the others.`}
    </p>
  );
}

/** Says that a board leaves stacks out, and how to see them. */
export function StacksLeftOut({ searched }: { searched?: boolean }) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const limit = formatNumber(MAX_KANBAN_COLUMNS, locale);
  return (
    <p className="w-60 shrink-0 text-xs text-muted-foreground">
      {searched
        ? t`A kanban draws ${limit} columns, those that hold cards first: search to see the others.`
        : t`A kanban draws ${limit} columns, those that hold cards first: filter the view to see the others.`}
    </p>
  );
}
