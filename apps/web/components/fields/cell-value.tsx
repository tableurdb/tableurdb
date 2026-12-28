import {
  cellText,
  isColor,
  isEmail,
  isHttpUrl,
  isPlace,
  prettyJson,
  type Locale,
} from "@tableurdb/core";

import { Avatar, cn, OptionBadge } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Check, MapPin, Paperclip } from "lucide-react";
import { lazy, type ReactElement, type ReactNode, Suspense } from "react";
import {
  attachmentList,
  cellDisplay,
  isLinkArray,
  peopleNames,
} from "../../lib/format";
import { isFormatted, shownText } from "../../lib/formatted-text";
import { telephoneHref } from "../../lib/telephone";
import type { CatalogColumn, Collaborator } from "../../lib/types";
import { CodeImage } from "./code-image";
import {
  booleanAppearance,
  multiSelectAppearance,
  singleSelectAppearance,
  textAppearance,
} from "./field-appearance";
import { drawingOf } from "./field-drawing";
import { RatingControl } from "./rating-control";
import { RowStateBadge } from "./row-state-badge";

/** Loaded with the first text it draws. Without it, the text is as typed. */
const FormattedText = lazy(() =>
  import("./formatted-text").catch(() => ({ default: AsTyped })),
);

function AsTyped({ text }: { text: string }) {
  return <span className="break-words whitespace-pre-wrap">{text}</span>;
}

type Option = { name: string; color: string };

/**
 * The same chips with a space between them in the page's text. A cell
 * that holds several things draws each as a chip, and nothing between
 * them: read as text, "Red" and "Green" ran together as "RedGreen",
 * which the cell's name ("Tags: Red, Green") does not hold. Someone who
 * speaks to the page says what they see (WCAG 2.5.3). The space draws
 * nothing in a row of chips.
 */
function spaced(chips: readonly ReactElement[]): ReactNode[] {
  return chips.flatMap((chip, index) => (index === 0 ? [chip] : [" ", chip]));
}

export function optionsOf(column: CatalogColumn): Option[] {
  const config = column.config as { options?: Option[] };
  return config.options ?? [];
}

function highlight(text: string, search: string): ReactNode {
  if (!search || !text) return text;
  const index = text.toLowerCase().indexOf(search.toLowerCase());
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + search.length)}</mark>
      {text.slice(index + search.length)}
    </>
  );
}

/** A ticked checkbox, drawn: nothing here changes it. */
export function TickedBox() {
  const { t } = useLingui();
  return (
    <span
      role="img"
      aria-label={t`checked`}
      className="inline-flex h-4 w-4 items-center justify-center rounded bg-primary text-primary-foreground"
    >
      <Check className="h-3.5 w-3.5" aria-hidden />
    </span>
  );
}

/**
 * A checkbox drawn as a box, and not ticked: where a field is named
 * beside its value, so that a place left empty would say nothing.
 */
export function UntickedBox() {
  const { t } = useLingui();
  return (
    <span
      role="img"
      aria-label={t`unchecked`}
      className="inline-flex h-4 w-4 shrink-0 rounded border border-muted-foreground bg-card"
    />
  );
}

/** Read-only rendering of a cell, shared by the grid, cards, and the record panel. */
export function CellValueView({
  value,
  column,
  locale,
  people,
  search = "",
  wrap = false,
  inColumn = true,
  oneLine = false,
  codes = false,
  formatted = false,
  unticked = false,
  error = null,
  onOpenLink,
  onOpenFile,
}: {
  value: unknown;
  column: CatalogColumn;
  locale: Locale;
  people: ReadonlyMap<string, Collaborator>;
  search?: string;
  wrap?: boolean;
  /**
   * In a column of values (a grid), numbers line up on the right; under a
   * label (a card), they start where the label does.
   */
  inColumn?: boolean;
  /**
   * Keeps a text to one line where `inColumn` is not set: a line of a list,
   * a small table. Under a field's name on a card, it runs to three.
   */
  oneLine?: boolean;
  /**
   * Draws the code of a field shown as one, above its text: where there is
   * room for a scanner to read it (a row's panel), not in a grid's line.
   */
  codes?: boolean;
  /**
   * Draws a formatted text with its titles, lists and links: where it has
   * the room of a page (a row's panel), and is not itself a title. Anywhere
   * else it is read without its marks.
   */
  formatted?: boolean;
  /**
   * Draws a checkbox that is not ticked as an empty box: under the
   * field's name (a card, a line of a list), where an empty place says
   * nothing. A column of ticks reads without it.
   */
  unticked?: boolean;
  /** The error the value is (ERROR in a formula, ADR 0036), with its message. */
  error?: string | null;
  /** Opens a linked row: links become buttons when given. */
  onOpenLink?: (link: { id: string; label: string }) => void;
  /** Opens the preview of the file at `index`: files become buttons. */
  onOpenFile?: (index: number) => void;
}) {
  const { t } = useLingui();
  // A column keeps one line, and so does a line of a list or a small table
  // (`oneLine`). Under a field's name, chips go on to the next one, and a
  // text to its third before it is cut. (A colour allowed to break in a
  // small table gave its column the width of one character.)
  const laidOut = wrap || (!inColumn && !oneLine);
  const lines = wrap
    ? "break-words whitespace-pre-wrap"
    : inColumn || oneLine
      ? "truncate"
      : "line-clamp-3 break-words";
  if (column.error) {
    return <span className="text-xs text-danger">#{column.error}</span>;
  }
  if (error !== null) {
    return (
      <span className="text-xs text-danger" title={t`Formula error`}>
        #{error || t`ERROR`}
      </span>
    );
  }
  if (
    value === null ||
    value === undefined ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return null;
  }
  const type = column.fieldType;
  const drawing = drawingOf(column, value);
  if (drawing === "checkbox") {
    const appearance = booleanAppearance(column);
    if (appearance === "yes_no") {
      return (
        <span className="text-sm">
          {value === true ? t`Yes` : value === false ? t`No` : null}
        </span>
      );
    }
    if (appearance === "switch") {
      const on = value === true;
      return (
        <span
          role="img"
          aria-label={on ? t`checked` : t`unchecked`}
          className={cn(
            "contrast-edge inline-flex h-4 w-7 shrink-0 items-center rounded-full px-0.5 transition-colors",
            on ? "bg-primary" : "bg-muted",
          )}
        >
          <span
            className={cn(
              "h-3 w-3 rounded-full bg-card shadow-sm transition-transform",
              on
                ? "translate-x-3"
                : "translate-x-0 forced-colors:bg-[CanvasText]",
            )}
            aria-hidden
          />
        </span>
      );
    }
    return value === true ? <TickedBox /> : unticked ? <UntickedBox /> : null;
  }
  if (drawing === "options") {
    const options = optionsOf(column);
    const names = Array.isArray(value)
      ? value.map((entry) => cellText(entry))
      : [cellText(value)];
    const appearance =
      type === "single_select"
        ? singleSelectAppearance(column)
        : multiSelectAppearance(column);
    // radio / checklist only change the editor; read stays badge (or text).
    const plain = appearance === "text";
    return (
      <span
        className={cn("flex gap-1", laidOut ? "flex-wrap" : "overflow-hidden")}
      >
        {spaced(
          names.map((name) =>
            plain ? (
              <span key={name} className="truncate text-sm">
                {name}
              </span>
            ) : (
              <OptionBadge
                key={name}
                color={options.find((option) => option.name === name)?.color}
              >
                {name}
              </OptionBadge>
            ),
          ),
        )}
      </span>
    );
  }
  if (drawing === "state" && typeof value === "string") {
    return <RowStateBadge stateKey={value} states={column.states} />;
  }
  if (drawing === "stars" && typeof value === "number") {
    return <RatingControl column={column} value={value} />;
  }
  if (drawing === "people") {
    return (
      <span
        className={cn(
          "flex gap-1.5",
          laidOut ? "flex-wrap" : "overflow-hidden",
        )}
      >
        {spaced(
          peopleNames(value, people).map((name, index) => {
            return (
              <span
                // A lookup brings a person once for each row that names them.
                key={index}
                className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted contrast-edge py-0.5 pr-2 pl-0.5 text-xs"
              >
                <Avatar name={name} className="h-5 w-5" />
                <span className="truncate">{name}</span>
              </span>
            );
          }),
        )}
      </span>
    );
  }
  if (drawing === "files") {
    const files = attachmentList(value);
    return (
      <span
        className={cn("flex gap-1", laidOut ? "flex-wrap" : "overflow-hidden")}
      >
        {files.map((file, index) => {
          // In a narrow cell a name is cut; a picture keeps its size.
          const whole = file.thumb ? "shrink-0" : undefined;
          const item = file.thumb ? (
            <img
              src={`/api/attachments/${file.key}/thumb`}
              alt={file.filename}
              title={file.filename}
              loading="lazy"
              className={cn(
                "rounded border border-border object-cover",
                wrap ? "h-16 w-16" : "h-6 w-6",
              )}
            />
          ) : (
            <span
              title={file.filename}
              className="inline-flex max-w-40 items-center gap-1 rounded border border-border bg-muted px-1.5 text-xs leading-5"
            >
              <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="truncate">{file.filename}</span>
            </span>
          );
          return onOpenFile ? (
            <button
              // A lookup brings a file once for each row that holds it.
              key={index}
              type="button"
              className={cn(
                "rounded hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring",
                whole,
              )}
              aria-label={t`Preview: ${{ name: file.filename }}`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenFile(index);
              }}
            >
              {item}
            </button>
          ) : (
            <span key={index} className={whole}>
              {item}
            </span>
          );
        })}
      </span>
    );
  }
  if (drawing === "links" && isLinkArray(value)) {
    return (
      <span
        className={cn("flex gap-1", laidOut ? "flex-wrap" : "overflow-hidden")}
      >
        {spaced(
          value.map((link) =>
            onOpenLink ? (
              <button
                key={link.id}
                type="button"
                className="max-w-full truncate rounded border border-border bg-muted px-1.5 text-xs leading-5 text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                title={t`Open linked row`}
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenLink(link);
                }}
              >
                {highlight(link.label || "—", search)}
              </button>
            ) : (
              <span
                key={link.id}
                className="max-w-full truncate rounded border border-border bg-muted px-1.5 text-xs leading-5"
              >
                {highlight(link.label || "—", search)}
              </span>
            ),
          ),
        )}
      </span>
    );
  }
  if (formatted && isFormatted(column)) {
    const typed = cellDisplay(value, column, locale, people);
    return (
      <Suspense fallback={<AsTyped text={typed} />}>
        <FormattedText text={typed} />
      </Suspense>
    );
  }
  const text = shownText(value, column, locale, people);
  // The code holds the value itself, not the way a number is written here.
  const appearance = codes ? textAppearance(column) : "text";
  const code =
    appearance !== "text" &&
    (typeof value === "string" || typeof value === "number") ? (
      <CodeImage kind={appearance} text={String(value)} />
    ) : null;
  const withCode = (shown: ReactNode) =>
    code ? (
      <span className="flex min-w-0 flex-col items-start gap-1.5">
        {code}
        {shown}
      </span>
    ) : (
      shown
    );
  if (drawing === "address" && typeof value === "string") {
    if (!isHttpUrl(value)) {
      return withCode(<span className={lines}>{highlight(text, search)}</span>);
    }
    return withCode(
      <a
        href={value}
        target="_blank"
        rel="noopener noreferrer"
        className={cn("text-primary underline", lines)}
        onClick={(event) => event.stopPropagation()}
      >
        {highlight(text, search)}
      </a>,
    );
  }
  if (drawing === "mail" && typeof value === "string") {
    if (!isEmail(value)) {
      return <span className={lines}>{highlight(text, search)}</span>;
    }
    return (
      <a
        href={`mailto:${value}`}
        className={cn("text-primary underline", lines)}
        onClick={(event) => event.stopPropagation()}
      >
        {highlight(text, search)}
      </a>
    );
  }
  if (drawing === "telephone" && typeof value === "string") {
    const calls = telephoneHref(value);
    if (!calls) {
      return <span className={lines}>{highlight(text, search)}</span>;
    }
    return (
      <a
        href={calls}
        className={cn("text-primary underline", lines)}
        onClick={(event) => event.stopPropagation()}
      >
        {highlight(text, search)}
      </a>
    );
  }
  if (drawing === "swatch" && typeof value === "string" && isColor(value)) {
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className="h-3.5 w-3.5 shrink-0 rounded-sm border border-border contrast-own"
          style={{ backgroundColor: value }}
        />
        <span
          className={cn(
            "font-mono text-xs",
            laidOut ? "break-all" : "truncate",
          )}
        >
          {highlight(text, search)}
        </span>
      </span>
    );
  }
  if (drawing === "place" && typeof value === "string" && isPlace(value)) {
    return (
      <span className="flex min-w-0 items-center gap-1 tabular-nums">
        <MapPin
          aria-hidden
          className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
        />
        <span className={lines}>{highlight(text, search)}</span>
      </span>
    );
  }
  if (drawing === "document" && typeof value === "string") {
    // Folded on a grid's line; laid out, a member a line, where it wraps.
    return (
      <span className={cn("font-mono text-xs", lines)}>
        {highlight(wrap ? prettyJson(value) : value, search)}
      </span>
    );
  }
  const numeric = column.kind === "number" && !Array.isArray(value);
  return withCode(
    <span
      className={cn(
        lines,
        numeric && "tabular-nums",
        numeric && inColumn && !code && "ml-auto",
        // An id is read character by character, and copied whole.
        drawing === "id" && "font-mono text-xs",
      )}
    >
      {highlight(text, search)}
    </span>,
  );
}
