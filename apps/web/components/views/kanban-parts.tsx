import { MAX_KANBAN_COLUMNS } from "@tableurdb/core";
import { cn, OptionBadge } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useRef,
} from "react";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useNear } from "../../lib/near";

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

/**
 * What a lane's name is drawn in, at the top while its stacks go under it.
 * What goes under it is kept clear of it by the board (`LANES`), which would
 * leave its place for the name itself.
 */
export const LANE_HEAD =
  "sticky top-0 z-sticky -scroll-mt-12 border-b border-border bg-background py-1.5";

/** A board of lanes, which scrolls: what comes into view is clear of a name. */
export const LANES = "overflow-auto scroll-pt-12 [overflow-anchor:none]";

/** A lane's name and its count, in sight across the board: pressed, they fold it. */
export function LaneName({
  name,
  color,
  count,
  folded,
  onToggle,
  children,
}: {
  name: string;
  color?: string | undefined;
  /** Its rows, as the database counts them. */
  count: number;
  folded: boolean;
  onToggle: () => void;
  /** What else is done with it. */
  children?: ReactNode;
}) {
  const { locale } = useLocale();
  const Chevron = folded ? ChevronRight : ChevronDown;
  return (
    <div className="sticky left-4 inline-flex max-w-[80vw] items-center gap-1">
      <button
        type="button"
        aria-expanded={!folded}
        onClick={onToggle}
        className="inline-flex min-w-0 -scroll-mt-12 items-center gap-2 rounded-md px-1 py-0.5 text-sm hover:bg-muted"
      >
        <Chevron
          className="h-4 w-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        {color ? (
          <OptionBadge color={color}>{name}</OptionBadge>
        ) : (
          <span className="truncate font-medium">{name}</span>
        )}{" "}
        <span className="text-xs text-muted-foreground">
          {formatNumber(count, locale)}
        </span>
      </button>
      {children}
    </div>
  );
}

/**
 * What a lane takes before it is drawn, in pixels: its longest stack, from its
 * head and its cards, up to where they scroll, and its own name and margins.
 */
const HEAD = 84;
const CARD = 54;
const SHORTEST = 48;
const TALLEST = 416;
const REST = 67;
const FIGURES = 22;

function heightOf(cards: number, figures: boolean): number {
  const list = Math.max(SHORTEST, cards * CARD);
  return REST + (figures ? FIGURES : 0) + Math.min(TALLEST, HEAD + list);
}

/**
 * A lane of a board: its head, its figures, and its stacks, drawn while it is
 * near the screen: a board has as many lanes as its field has values. Its
 * figures stay when it is folded, and go under its name as its stacks do.
 */
export function LaneFrame({
  id,
  name,
  tallest,
  folded,
  head,
  figures,
  board,
  wanted,
  children,
}: {
  id: string;
  name: string;
  /** The rows of its longest stack. */
  tallest: number;
  folded: boolean;
  /** Its name, and whether the lane is drawn under it. */
  head: (drawn: boolean) => ReactNode;
  /** Told of all its rows; none where its view asks for none. */
  figures?: ReactNode;
  board: RefObject<HTMLElement | null>;
  /** Drawn wherever it is, for what is to be found in it. */
  wanted?: boolean;
  children: () => ReactNode;
}) {
  const section = useRef<HTMLElement>(null);
  const { near, height } = useNear(section, board);
  const drawn = near || Boolean(wanted);
  return (
    <section
      ref={section}
      data-lane={id}
      aria-label={name}
      // Out of sight, it takes the place it had, or will have.
      style={
        folded || drawn
          ? undefined
          : { height: height ?? heightOf(tallest, Boolean(figures)) }
      }
    >
      {head(drawn)}
      {figures && (folded || drawn) ? (
        <div
          className={cn(
            "sticky left-4 w-fit max-w-[80vw] px-5 pt-1.5",
            folded && "pb-2",
          )}
        >
          {figures}
        </div>
      ) : null}
      {!folded && drawn ? (
        <div className="flex gap-3 px-4 pt-3 pb-4">{children()}</div>
      ) : null}
    </section>
  );
}

/** Says that a board leaves lanes out, and how to see them. */
export function LanesLeftOut({ searched }: { searched?: boolean }) {
  const { t } = useLingui();
  return (
    <p className="px-1 text-xs text-muted-foreground">
      {searched
        ? t`This board has more lanes than are drawn: search to see the others.`
        : t`This board has more lanes than are drawn: filter the view to see the others.`}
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
