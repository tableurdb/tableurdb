import {
  cn,
  Loading,
  sectionHeading,
  Skeleton,
  SkeletonRows,
  SkeletonText,
} from "@tableurdb/ui";
import type { LucideIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode } from "react";
import { usePageTab } from "../../lib/page-tab";
import { DrawnTogether } from "./drawn-together";

/**
 * The column every notebook page shares, so a title never moves: one width
 * and one left edge for all of them. A `page` keeps its lines to a reading
 * measure from that edge; a `wide` one fills the column. (Two columns of
 * their own widths, each centred, put a title at two places a window wider
 * than 1,140 px apart: 128 px at 1,440.)
 */
export function notebookFrame(
  width: "page" | "wide" = "page",
  className?: string,
) {
  return cn(
    "mx-auto flex w-full max-w-6xl flex-col px-4 py-8 md:px-8 md:py-10",
    width === "page" && "*:max-w-208",
    className,
  );
}

/**
 * A page of the notebook (`docs/brand.md`): the desk around one column
 * and a large title. Every page shares the same column, so a title never
 * moves from one page to the next; `wide` lets the page's content fill it,
 * for the pages that hold a table of many columns (administration, the API
 * page), where the others keep a reading measure.
 */
export function NotebookPage({
  title,
  description,
  action,
  back,
  children,
  className,
  width = "page",
  together = false,
  tab,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** The link back to where the page belongs, over its title. */
  back?: ReactNode;
  children: ReactNode;
  className?: string;
  width?: "page" | "wide";
  /**
   * The page is made of sections that each read on their own: they are
   * shown together once they came (`DrawnTogether`).
   */
  together?: boolean;
  /**
   * What the browser's tab names, most precise first: the title by
   * default, when it is written; a title drawn otherwise, or a page shown
   * inside another, says it here.
   */
  tab?: readonly (string | undefined)[];
}) {
  usePageTab(...(tab ?? [typeof title === "string" ? title : undefined]));
  return (
    <div className={notebookFrame(width, className)}>
      {back ? <div className="mb-4">{back}</div> : null}
      {/* A title keeps the room of a few words: what is done from the page
          goes under it rather than leave it one word a line. */}
      <header className="flex flex-wrap items-end gap-4">
        <div className="min-w-[min(100%,16rem)] flex-1">
          {/* A title may be a name someone typed, one long word: it breaks
              rather than push the page sideways. */}
          <h1 className="text-display leading-tight font-semibold break-words">
            {title}
          </h1>
          {description ? (
            <p className="mt-2 text-sm wrap-anywhere text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {/* The actions keep their width beside the title, and wrap on a
            line of their own when the window is narrower than they are. */}
        {action ? <div className="max-w-full min-w-0">{action}</div> : null}
      </header>
      <div className="mt-3 flex flex-col">
        {together ? <DrawnTogether>{children}</DrawnTogether> : children}
      </div>
    </div>
  );
}

/**
 * The shape of a notebook page while it loads: the same column, so the
 * title does not jump when the page arrives.
 */
export function NotebookWait() {
  return (
    <Loading className="flex-1 overflow-hidden">
      <div className={notebookFrame()}>
        <Skeleton className="h-8 w-56" />
        <SkeletonText lines={2} className="mt-2 max-w-xl" />
        <div className="mt-10">
          <SkeletonRows rows={4} columns={3} />
        </div>
      </div>
    </Loading>
  );
}

/** The views of a notebook page, as tabs underlined on the page's rule. */
export function PageTabs<T extends string>({
  tabs,
  value,
  onChange,
  panelId,
}: {
  tabs: ReadonlyArray<{ value: T; label: string; icon?: LucideIcon }>;
  value: T;
  onChange: (value: T) => void;
  /** The panel the tabs open, named by the tab in use. */
  panelId: string;
}) {
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const at = tabs.findIndex((tab) => tab.value === value);
    if (at < 0) return;
    let next: number;
    if (event.key === "ArrowRight") next = (at + 1) % tabs.length;
    else if (event.key === "ArrowLeft") {
      next = (at - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    const chosen = tabs[next];
    if (!chosen) return;
    event.preventDefault();
    onChange(chosen.value);
    const list = event.currentTarget.parentElement;
    list?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div
      role="tablist"
      className="mt-4 flex gap-1 overflow-x-auto border-b border-rule"
    >
      {tabs.map(({ value: id, label, icon: Icon }) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`${panelId}-tab-${id}`}
          aria-controls={panelId}
          aria-selected={value === id}
          tabIndex={value === id ? 0 : -1}
          onClick={() => onChange(id)}
          onKeyDown={move}
          className={cn(
            "-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm",
            value === id
              ? "border-primary font-medium"
              : "border-unseen text-muted-foreground hover:text-foreground",
          )}
        >
          {Icon ? <Icon className="h-4 w-4" aria-hidden /> : null}
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * A ruled section: label and description on the left, controls on the
 * right, or under them where the section itself is narrow: what it has
 * beside the navigation, not the window's width. Used on account, base,
 * and admin settings.
 */
export function RuledSection({
  id,
  title,
  description,
  status,
  children,
  className,
}: {
  /** Where a link to the section lands. */
  id?: string;
  title: string;
  description?: string;
  /** How the section's last change went (`SavedHere`), under its title. */
  status?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      className={cn("@container border-b border-rule py-7", className)}
    >
      <div className="grid gap-x-10 gap-y-3 @xl:grid-cols-[12rem_minmax(0,1fr)]">
        {/* Twelve rem, and words of some languages longer than that: they
            break as their language does. */}
        <div className="hyphens-auto wrap-break-word">
          <h2 className={sectionHeading()}>{title}</h2>
          {description ? (
            <p className="mt-1 text-sm text-muted-foreground">{description}</p>
          ) : null}
          {status ? <div className="mt-2">{status}</div> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-3">{children}</div>
      </div>
    </section>
  );
}

/**
 * Empty end of a page: one short line and at most one primary action.
 */
export function EmptyState({
  title,
  description,
  action,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-start gap-3 border-b border-rule py-10",
        className,
      )}
    >
      <p className="text-sm font-medium">{title}</p>
      {description ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          {description}
        </p>
      ) : null}
      {action}
    </div>
  );
}
