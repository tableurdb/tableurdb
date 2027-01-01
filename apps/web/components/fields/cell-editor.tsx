import {
  cellText,
  coerceCellValue,
  linksOneRow,
  readCellValue,
  offeredFiles,
  parseColor,
} from "@tableurdb/core";
import {
  Avatar,
  Button,
  Checkbox,
  cn,
  DatePicker,
  type DateValue,
  getLocalTimeZone,
  keepKeyboard,
  ListPicker,
  Loading,
  OptionBadge,
  type PickerOption,
  SkeletonText,
  Spinner,
  Tooltip,
} from "@tableurdb/ui";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Paperclip, Plus, X } from "lucide-react";
import {
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import {
  dateFormatOf,
  dateOrderOf,
  editZone,
  fromDateValue,
  sameDate,
  startingPoint,
  toDateValue,
} from "../../lib/dates";
import {
  readingGiven,
  readingIn,
  useRefusedText,
} from "../../lib/cell-reading";
import { Additions } from "../../lib/additions";
import { caretAfter } from "../../lib/caret-place";
import { composing } from "../../lib/composing";
import { attachmentList, cellDisplay, isLinkArray } from "../../lib/format";
import { useGiveBack } from "../../lib/give-back";
import { useLocale } from "../../lib/i18n";
import { useFileDrop } from "../../lib/file-drop";
import { useFilesTaken } from "../../lib/file-kinds";
import { useFormatBytes } from "../../lib/format-bytes";
import { filesPasted } from "../../lib/pasted-files";
import { readTypedDate, shownDate } from "../../lib/typed-date";
import { trpc, useTRPC } from "../../lib/trpc";
import { holdUntilSent } from "../../lib/unsent-changes";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { LinkedRowDialog } from "../table/linked-row-dialog";
import { type HeldValue, sentValues } from "../table/row-writes";
import { useTable, type CellValue } from "../table/table-context";
import { optionsOf } from "./cell-value";
import { lackingOptions } from "./new-options";
import {
  multiSelectAppearance,
  ratingVisual,
  singleSelectAppearance,
} from "./field-appearance";
import { RatingControl } from "./rating-control";
import { editableText, editingOf, type Typing } from "./field-editing";
import { AttachmentPreview } from "./attachment-preview";
import { InPopover } from "./in-popover";
import {
  asksMore,
  linkChoices,
  linkDetailText,
  linkedRowDraft,
  type LinkItem,
  linkTarget,
} from "./link-actions";
import {
  NOTE_GAP,
  notePlacement,
  panelPlacement,
  visibleBox,
  type Placement,
} from "./panel-placement";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { LIST_PANEL_ATTRIBUTE } from "../../lib/keyboard-undo";
import { sayAndReport } from "../../lib/act";
import { leavesWidget } from "../../lib/tab-out";
import { offered } from "../../lib/people";

/** Where the keyboard goes from an edit that is kept. */
export type Move = "down" | "right" | "left";

type EditorProps = {
  column: CatalogColumn;
  row: RowItem;
  /** Text typed to start editing; replaces the current value. */
  initialText?: string | undefined;
  /** What the value drew before the point clicked to edit it (`drawnBefore`). */
  clickedAfter?: string | undefined;
  /**
   * Told how to read what was typed in the editor, should it go away with
   * its row: nothing when it holds what it opened on.
   */
  onDraft?: (read: () => string) => void;
  onDone: (move?: Move) => void;
};

/**
 * What the cell held when its editor opened: what the person saw, and what
 * their change is compared with, whatever the page read since (ADR 0103).
 */
function useSeenAtOpen(
  row: RowItem,
  column: CatalogColumn,
): Record<string, CellValue> {
  const [seen] = useState(() => ({
    [column.name]: (row[column.name as keyof RowItem] ?? null) as CellValue,
  }));
  return seen;
}

function toCellColumn(column: CatalogColumn) {
  return {
    fieldType: column.fieldType,
    config: column.config,
    ...(column.instantDigits ? { instantDigits: column.instantDigits } : {}),
  };
}

/**
 * The keys that end an edit, read before the field sees them: Escape
 * leaves the value as it was, Enter keeps it and goes down, Tab keeps it
 * and goes sideways. A key an input method takes ends nothing.
 */
function endingKey(
  event: KeyboardEvent,
  end: (move: Move | undefined, keep: boolean) => void,
): void {
  if (composing(event)) return;
  const move: Move | undefined =
    event.key === "Enter"
      ? "down"
      : event.key === "Tab"
        ? event.shiftKey
          ? "left"
          : "right"
        : undefined;
  if (event.key !== "Escape" && move === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  end(move, event.key !== "Escape");
}

/**
 * Why what was typed in a field is refused, said beside the field, where
 * the person is looking: a notice at the foot of the screen goes under a
 * phone's keyboard. It goes under the field, or over it where there is no
 * room under; `field` is the editor it speaks of, in the same box. Each
 * refusal draws it anew, so that it is read out again.
 */
function RefusalNote({
  id,
  field,
  text,
}: {
  id: string;
  field: RefObject<HTMLElement | null>;
  text: string;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    const note = ref.current;
    const anchor = field.current;
    if (!note || !anchor) return;
    const placement = notePlacement(
      anchor.getBoundingClientRect(),
      { width: note.offsetWidth, height: note.offsetHeight },
      visibleBox(note),
    );
    setPlace({
      top:
        placement.y === "above"
          ? anchor.offsetTop - note.offsetHeight - NOTE_GAP
          : anchor.offsetTop + anchor.offsetHeight + NOTE_GAP,
      left:
        placement.x === "end"
          ? anchor.offsetLeft + anchor.offsetWidth - note.offsetWidth
          : anchor.offsetLeft,
    });
  }, [field, text]);
  return (
    <p
      ref={ref}
      id={id}
      role="alert"
      style={place}
      className="pointer-events-none absolute top-full left-0 z-menu w-max max-w-72 rounded-sm border border-danger bg-card px-2 py-1 text-xs font-normal text-danger shadow-lg"
    >
      {text}
    </p>
  );
}

const INLINE_EDITOR_CLASS =
  "absolute inset-0 z-handle w-full min-w-full rounded-none border-2 border-primary bg-card px-2 text-sm text-foreground shadow-lg outline-none";

function InlineEditor({
  column,
  row,
  typing,
  initialText,
  clickedAfter,
  onDraft,
  onDone,
}: EditorProps & { typing: Typing }) {
  const { t } = useLingui();
  const giveBack = useGiveBack();
  const { locale } = useLocale();
  const refusedText = useRefusedText();
  const { updateCells } = useTable();
  const seen = useSeenAtOpen(row, column);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const current = row[column.name as keyof RowItem];
  // What the editor opened on, whatever is written in the cell meanwhile:
  // left as it was, it has nothing to save.
  const [held] = useState(() =>
    editableText(current, column.fieldType, locale),
  );
  const [text, setText] = useState(initialText ?? held);
  const committed = useRef(false);
  // How many times what was typed was refused: from the first, the field
  // says why beside it, for as long as what it holds is refused.
  const [refusals, setRefusals] = useState(0);
  const noteId = useId();
  // A value typed and not yet sent is lost with the page (a tab closed
  // ends no edit): leaving it asks first, until the value goes or the
  // edit is cancelled.
  const typed = text !== held;
  useEffect(() => (typed ? holdUntilSent() : undefined), [typed]);
  const multiline = typing.lines === "many";
  const invalid =
    text.trim() !== "" &&
    coerceCellValue(toCellColumn(column), text, readingIn(locale)) ===
      undefined;
  const reading =
    refusals > 0
      ? readCellValue(toCellColumn(column), text, readingIn(locale))
      : undefined;
  const refusal =
    reading && "refused" in reading
      ? refusedText(column.label, reading.refused, column.fieldType)
      : undefined;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    onDraft?.(() => (element.value === held ? "" : element.value));
  }, [onDraft, held]);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // A value of one line is typed over, or kept: all of it is chosen. A long
    // text is corrected: the caret goes where it was clicked, or to its end,
    // as it does after the key that opened the editor.
    if (!multiline) {
      element.focus();
      if (initialText === undefined) element.select();
      return;
    }
    const clicked = initialText === undefined ? clickedAfter : undefined;
    const caret =
      clicked === undefined
        ? element.value.length
        : caretAfter(element.value, clicked);
    // Before the focus, which brings the caret into view, and moves nothing
    // where it is already.
    element.setSelectionRange(caret, caret);
    element.focus();
  }, [initialText, clickedAfter, multiline]);

  async function commit(move?: Move) {
    if (committed.current) return;
    committed.current = true;
    if (!typed || text === editableText(current, column.fieldType, locale)) {
      onDone(move);
      return;
    }
    const reading = readCellValue(
      toCellColumn(column),
      text,
      readingIn(locale),
    );
    if ("refused" in reading) {
      setRefusals((count) => count + 1);
      committed.current = false;
      return;
    }
    onDone(move);
    await updateCells([
      { rowId: row.id, values: { [column.name]: reading.value }, seen },
    ]);
  }

  function onKeyDown(event: KeyboardEvent) {
    event.stopPropagation();
    // A long text and a document take Enter as a new line; Ctrl+Enter
    // ends them.
    if (
      event.key === "Enter" &&
      multiline &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      return;
    }
    endingKey(event, (move, keep) => {
      if (keep) {
        void commit(move);
        return;
      }
      committed.current = true;
      // Minutes of writing may end on a key meant for something else.
      if (multiline && typed) giveBack(text);
      onDone();
    });
  }

  const shared = {
    value: text,
    "aria-label": column.label,
    "aria-invalid": invalid || undefined,
    "aria-describedby": refusal === undefined ? undefined : noteId,
    onChange: (event: { target: { value: string } }) =>
      setText(event.target.value),
    onKeyDown,
    onBlur: () => void commit(),
    // A click in the field moves the caret, not the grid's selection.
    onPointerDown: (event: { stopPropagation: () => void }) =>
      event.stopPropagation(),
  };
  const note =
    refusal === undefined ? null : (
      <RefusalNote key={refusals} id={noteId} field={ref} text={refusal} />
    );
  if (multiline) {
    return (
      <>
        <textarea
          ref={ref}
          {...shared}
          // A browser that does not size a field to its text shows these.
          rows={8}
          // Scrolled, to a caret past what it shows or by the person, a longer
          // text's editor comes whole into view.
          onScroll={(event) =>
            event.currentTarget.scrollIntoView({ block: "nearest" })
          }
          className={cn(
            INLINE_EDITOR_CLASS,
            "bottom-auto block field-sizing-content max-h-80 min-h-20 py-1.5",
            typing.code && "font-mono text-xs",
          )}
          spellCheck={typing.code ? false : undefined}
        />
        {note}
      </>
    );
  }
  if (typing.swatch) {
    // A colour is typed, or picked: the picker writes what is typed, and
    // going from one to the other does not end the edit.
    return (
      <>
        <input
          ref={ref}
          {...shared}
          onBlur={(event) => {
            if (event.relatedTarget !== pickerRef.current) void commit();
          }}
          className={cn(
            INLINE_EDITOR_CLASS,
            "pr-10 font-mono",
            invalid && "border-danger",
          )}
          type="text"
          placeholder="#1f3fae"
        />
        <input
          ref={pickerRef}
          type="color"
          aria-label={t`Pick a colour`}
          className="absolute top-1/2 right-1.5 z-panel h-5 w-7 -translate-y-1/2 cursor-pointer rounded-sm border border-border bg-card p-0"
          value={parseColor(text) ?? "#000000"}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={(event) => {
            if (event.relatedTarget !== ref.current) void commit();
          }}
          onPointerDown={(event) => event.stopPropagation()}
        />
        {note}
      </>
    );
  }
  return (
    <>
      <input
        ref={ref}
        {...shared}
        className={cn(INLINE_EDITOR_CLASS, invalid && "border-danger")}
        type={typing.input}
        inputMode={typing.digits ? "decimal" : undefined}
      />
      {note}
    </>
  );
}

/**
 * A date, or a date and time, in segments that follow the field's format
 * and time zone, with a calendar. A key that opened the editor goes into
 * its first segment.
 */
function DateEditor({
  column,
  row,
  withTime,
  initialText,
  onDraft,
  onDone,
}: EditorProps & { withTime: boolean }) {
  const { t } = useLingui();
  const refusedText = useRefusedText();
  const { updateCells } = useTable();
  const seen = useSeenAtOpen(row, column);
  const format = dateFormatOf(column);
  const zone = editZone(format);
  const current = row[column.name as keyof RowItem];
  const [draft, setDraft] = useState<DateValue | null>(() =>
    initialText === undefined ? toDateValue(current, withTime, zone) : null,
  );
  const latest = useRef(draft);
  const [isOpen, setIsOpen] = useState(false);
  const open = useRef(false);
  const picked = useRef(false);
  const committed = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const openedOn = useRef<string | null>(null);
  // Why the last end of the edit was refused, until the date changes, and
  // how many refusals so far (`RefusalNote`).
  const [refusal, setRefusal] = useState<{
    text: string;
    count: number;
  } | null>(null);
  const noteId = useId();
  const refuse = (text: string) =>
    setRefusal((before) => ({ text, count: (before?.count ?? 0) + 1 }));

  // A field wider than its cell grows to the right; at the grid's right
  // edge, it moves left over the cells before it instead of being cut.
  useLayoutEffect(() => {
    const element = box.current;
    const frame = element?.closest('[role="grid"]');
    if (!element || !frame) return;
    const over =
      element.getBoundingClientRect().right -
      frame.getBoundingClientRect().right;
    if (over > 0) element.style.left = `${-Math.ceil(over)}px`;
  }, []);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    if (openedOn.current === null) openedOn.current = shownDate(element);
    onDraft?.(() => {
      const shown = shownDate(element);
      return shown === openedOn.current ? "" : shown;
    });
  }, [onDraft]);

  useEffect(() => {
    if (!initialText) return;
    const segment = box.current?.querySelector<HTMLElement>(
      '[role="spinbutton"]',
    );
    if (!segment) return;
    segment.focus();
    segment.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertText",
        data: initialText,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, [initialText]);

  /**
   * Ends the edit with what the segments say, read before the field moves
   * a date that does not exist to one that does. A day picked in the
   * calendar is the field's value: its segments are not drawn yet.
   * Says whether the edit ended.
   */
  function commit(move?: Move, picking = false): boolean {
    if (committed.current) return true;
    const typed =
      picking || !box.current
        ? null
        : readTypedDate(box.current, {
            withTime,
            zone,
            held: latest.current,
            savedYear: toDateValue(current, withTime, zone)?.year,
          });
    if (typed?.state === "partial") {
      refuse(t`Invalid value for ${{ field: column.label }}`);
      return false;
    }
    if (typed?.state === "short-year") {
      refuse(
        t`${{ field: column.label }}: “${{ date: typed.text }}” needs its year in four digits. Nothing was saved.`,
      );
      return false;
    }
    if (typed?.state === "impossible") {
      refuse(
        t`${{ field: column.label }}: “${{ date: typed.text }}” does not exist. Nothing was saved.`,
      );
      return false;
    }
    // A letter that opened the editor wrote nothing: the date stays.
    if (
      typed?.state === "empty" &&
      initialText !== undefined &&
      !/^\d$/.test(initialText)
    ) {
      committed.current = true;
      onDone(move);
      return true;
    }
    const next = fromDateValue(
      typed?.state === "date"
        ? typed.value
        : typed?.state === "empty"
          ? null
          : latest.current,
      withTime,
    );
    if (typeof next === "string") {
      const reading = readCellValue(toCellColumn(column), next, readingGiven());
      if (
        "refused" in reading &&
        reading.refused.code === "value_out_of_range"
      ) {
        refuse(refusedText(column.label, reading.refused, column.fieldType));
        return false;
      }
    }
    committed.current = true;
    onDone(move);
    // Left as it was, whatever was written in the cell meanwhile.
    const left = sameDate(seen[column.name], next, withTime);
    if (!left && !sameDate(current, next, withTime)) {
      void updateCells([
        { rowId: row.id, values: { [column.name]: next }, seen },
      ]);
    }
    return true;
  }

  return (
    <>
      <div
        ref={box}
        className="absolute top-0 left-0 z-handle h-full min-w-full"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDownCapture={(event) => {
          // The calendar takes its own keys while it is open.
          if (open.current) return;
          endingKey(event, (move, keep) => {
            if (keep) {
              commit(move);
              return;
            }
            committed.current = true;
            onDone();
          });
        }}
        onBlurCapture={(event) => {
          // Focus leaving the calendar (it closes, or a day was picked) is
          // not the editor's end: only focus leaving the field itself is.
          if (open.current || !box.current?.contains(event.target)) return;
          const next = event.relatedTarget;
          if (next instanceof Node && box.current.contains(next)) return;
          // Refused: the field must not go on to correct what was typed.
          if (!commit()) event.stopPropagation();
        }}
      >
        <DatePicker
          variant="cell"
          aria-label={column.label}
          aria-describedby={refusal ? noteId : undefined}
          isInvalid={refusal !== null}
          value={draft}
          onChange={(value) => {
            latest.current = value;
            setDraft(value);
            setRefusal(null);
            if (open.current) picked.current = true;
          }}
          granularity={withTime ? "minute" : "day"}
          hourCycle={
            format.hour12 === undefined ? undefined : format.hour12 ? 12 : 24
          }
          hideTimeZone={!format.timeZone}
          placeholderValue={withTime ? startingPoint(zone) : undefined}
          order={dateOrderOf(format)}
          isOpen={isOpen}
          onOpenChange={(value) => {
            open.current = value;
            setIsOpen(value);
            // A day picked in the calendar is the answer.
            if (!value && picked.current) {
              picked.current = false;
              commit(undefined, true);
            }
          }}
          autoFocus
        />
      </div>
      {refusal ? (
        <RefusalNote
          key={refusal.count}
          id={noteId}
          field={box}
          text={refusal.text}
        />
      ) : null}
    </>
  );
}

/** A rating: clickable glyphs (icon/colour from the field), arrows, digits. */
function RatingEditor({ column, row, initialText, onDone }: EditorProps) {
  const { updateCells } = useTable();
  const seen = useSeenAtOpen(row, column);
  const { max } = ratingVisual(column);
  const current = row[column.name as keyof RowItem];
  const stored = typeof current === "number" ? current : null;
  const [value, setValue] = useState<number | null>(() => {
    if (initialText === undefined) return stored;
    return /^\d$/.test(initialText) ? Math.min(max, Number(initialText)) : null;
  });
  const committed = useRef(false);

  async function commit(next: number | null, move?: Move) {
    if (committed.current) return;
    committed.current = true;
    onDone(move);
    // Left as it was, whatever was written in the cell meanwhile.
    if (next === seen[column.name] || next === stored) return;
    await updateCells([
      { rowId: row.id, values: { [column.name]: next }, seen },
    ]);
  }

  return (
    <div
      className={cn(INLINE_EDITOR_CLASS, "flex items-center px-1.5")}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        void commit(value);
      }}
    >
      <RatingControl
        column={column}
        value={value}
        interactive
        autoFocus
        onChange={setValue}
        onCommit={(next, move) => void commit(next, move)}
        onCancel={() => {
          if (committed.current) return;
          committed.current = true;
          onDone();
        }}
      />
    </div>
  );
}

/**
 * A panel under the cell, turned toward the inside of the grid near its
 * right or bottom edge. Escape closes it, and so does Tab, moving to the next
 * cell, as it leaves the last of its controls; with `tabCloses`, from any of
 * them, since the panel's list takes the arrows.
 */
function ListPanel({
  children,
  onClose,
  footer,
  onFiles,
  paused = false,
  tabCloses = false,
}: {
  children: ReactNode;
  onClose: (move?: Move) => void;
  /** Takes the files dropped or pasted on it, where its field holds some. */
  onFiles?: (files: File[]) => void;
  footer?: ReactNode;
  /** While a dialog opened from the panel is up, its clicks and its keys are its own. */
  paused?: boolean;
  tabCloses?: boolean;
}) {
  const inPopover = use(InPopover);
  const takesFiles = paused ? undefined : onFiles;
  const { over, dropProps } = useFileDrop(takesFiles);
  const ref = useRef<HTMLDivElement>(null);
  // A panel with no search of its own takes the keyboard on its first
  // control, or on the one chosen: the keys went to the grid behind it.
  useEffect(() => {
    const panel = ref.current;
    if (!panel || panel.contains(document.activeElement)) return;
    const first =
      panel.querySelector<HTMLElement>("input:checked") ??
      panel.querySelector<HTMLElement>("input:not([type=file]), button");
    first?.focus({ preventScroll: true });
  }, []);
  useEffect(() => (ref.current ? keepKeyboard(ref.current) : undefined), []);
  const [placement, setPlacement] = useState<Placement>({
    x: "start",
    y: "below",
  });
  useLayoutEffect(() => {
    const panel = ref.current;
    const cell = panel?.parentElement;
    if (!panel || !cell) return;
    // Measured at its tallest: a list that fills in later stays on screen.
    const style = getComputedStyle(panel);
    setPlacement(
      panelPlacement(
        cell.getBoundingClientRect(),
        {
          width: panel.offsetWidth,
          height: Number.parseFloat(style.maxHeight) || panel.offsetHeight,
        },
        visibleBox(panel),
      ),
    );
  }, []);
  useEffect(() => {
    // A popover sees by itself that a press falls outside it.
    if (paused || inPopover) return;
    const onPointer = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", onPointer, true);
    return () => window.removeEventListener("pointerdown", onPointer, true);
  }, [onClose, paused, inPopover]);
  return (
    <div // NOSONAR: a popup around its list; the list and its search take the keys
      ref={ref}
      {...{ [LIST_PANEL_ATTRIBUTE]: "" }}
      className={cn(
        "flex max-h-80 w-72 max-w-full flex-col",
        inPopover
          ? // It keeps to the height the popover has, and its list scrolls.
            "min-h-0"
          : cn(
              "absolute z-menu max-w-none rounded-sm border border-border bg-card shadow-lg",
              placement.x === "end" ? "right-0" : "left-0",
              placement.y === "above" ? "bottom-0" : "top-0",
            ),
        over && "outline-2 outline-primary outline-dashed",
      )}
      {...dropProps}
      onPaste={(event) => {
        const files = takesFiles ? filesPasted(event.clipboardData) : [];
        if (files.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        takesFiles?.(files);
      }}
      // Clicks in the panel stay in it: the grid keeps its editor open.
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDownCapture={(event) => {
        if (paused || composing(event)) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        } else if (
          event.key === "Tab" &&
          (tabCloses ||
            leavesWidget(event.currentTarget, event.target, event.shiftKey))
        ) {
          event.preventDefault();
          event.stopPropagation();
          onClose(event.shiftKey ? "left" : "right");
        }
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {children}
      {footer ? (
        <div className="border-t border-border p-2">{footer}</div>
      ) : null}
    </div>
  );
}

/** The choice that makes a row, or an option, of what was typed. */
const CREATE = "\u0000create";

/** What a picker lists last when what was typed can be made. */
function creation(label: string, busy: boolean): PickerOption {
  return {
    id: CREATE,
    textValue: label,
    children: (
      <>
        {busy ? <Spinner /> : <Plus className="h-4 w-4" aria-hidden />}
        <span className="truncate">{label}</span>
      </>
    ),
  };
}

function SelectEditor({
  column,
  row,
  multiple,
  initialText,
  onDone,
}: EditorProps & { multiple: boolean }) {
  const { t } = useLingui();
  const { updateCells, addOptions } = useTable();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const current = row[column.name as keyof RowItem];
  const pickedOf = (value: typeof current) =>
    Array.isArray(value) ? value.map(String) : value ? [cellText(value)] : [];
  const [picked, setPicked] = useState<string[]>(pickedOf(current));
  // An undo, or another person, changes the cell under the open panel. The
  // same choices read again are not a change: they leave the picks alone.
  const held = JSON.stringify(pickedOf(current));
  /** Whether the last key pressed on the radios was an arrow. */
  const arrowed = useRef(false);
  const [shown, setShown] = useState(held);
  if (shown !== held) {
    setShown(held);
    setPicked(pickedOf(current));
  }
  const selectAppearance = multiple
    ? multiSelectAppearance(column)
    : singleSelectAppearance(column);
  const options: PickerOption[] = optionsOf(column).map((option) => ({
    id: option.name,
    textValue: option.name,
    children: <OptionBadge color={option.color}>{option.name}</OptionBadge>,
  }));
  const typed = query.trim();
  if (addOptions && lackingOptions(column, [typed]).length > 0) {
    options.push(creation(t`Create “${{ text: typed }}”`, creating));
  }
  async function toggle(name: string) {
    if (multiple) {
      const next = picked.includes(name)
        ? picked.filter((item) => item !== name)
        : [...picked, name];
      setPicked(next);
      await updateCells([{ rowId: row.id, values: { [column.name]: next } }]);
      return;
    }
    onDone("down");
    const kept = picked[0] === name;
    // Searched for and picked, the option held is the answer: it is let go
    // of only when picked again from the whole list.
    if (kept && query.trim() !== "") return;
    await updateCells([
      { rowId: row.id, values: { [column.name]: kept ? null : name } },
    ]);
  }
  /** Makes an option of what was typed, and picks it. */
  async function create() {
    if (!addOptions) return;
    setCreating(true);
    const grown = await addOptions(column, [typed]);
    setCreating(false);
    // Another may have added it first, in another case.
    const made = grown?.config.options?.find(
      ({ name }) => name.toLowerCase() === typed.toLowerCase(),
    );
    if (!made) return;
    setQuery("");
    await toggle(made.name);
  }
  /** Ends on the option the arrows stopped at. */
  async function keepArrowed(move: Move | undefined) {
    onDone(move);
    const name = picked[0];
    if (name === undefined || JSON.stringify([name]) === held) return;
    await updateCells([{ rowId: row.id, values: { [column.name]: name } }]);
  }
  if (!multiple && selectAppearance === "radio") {
    return (
      <ListPanel
        // Tab keeps what the arrows chose, as Enter does; Escape does not.
        onClose={(move) => {
          if (move) void keepArrowed(move);
          else onDone();
        }}
        tabCloses
      >
        <div // NOSONAR: the radios hold the focus; their keys are read here
          role="radiogroup"
          aria-label={column.label}
          className="flex max-h-72 flex-col gap-1 overflow-auto p-2"
          onKeyDown={(event) => {
            // The arrows of a group of radios choose as they go: the panel
            // stays open until Enter, or the second option is out of reach.
            arrowed.current = event.key.startsWith("Arrow");
            if (event.key !== "Enter") return;
            event.preventDefault();
            void keepArrowed("down");
          }}
        >
          {optionsOf(column).map((option) => {
            const checked = picked[0] === option.name;
            return (
              <label
                key={option.name}
                className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1.5 text-sm hover:bg-muted"
              >
                <input
                  type="radio"
                  name={`select-${column.name}`}
                  checked={checked}
                  className="accent-primary"
                  onChange={() => {
                    if (arrowed.current) setPicked([option.name]);
                    else void toggle(option.name);
                    arrowed.current = false;
                  }}
                />
                <OptionBadge color={option.color}>{option.name}</OptionBadge>
              </label>
            );
          })}
        </div>
      </ListPanel>
    );
  }
  if (multiple && selectAppearance === "checklist") {
    return (
      <ListPanel onClose={onDone} tabCloses>
        <div
          role="group"
          aria-label={column.label}
          className="flex max-h-72 flex-col gap-1 overflow-auto p-2"
        >
          {optionsOf(column).map((option) => {
            const checked = picked.includes(option.name);
            return (
              <label
                key={option.name}
                className="flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1.5 text-sm hover:bg-muted"
              >
                <Checkbox
                  checked={checked}
                  onChange={() => void toggle(option.name)}
                />
                <OptionBadge color={option.color}>{option.name}</OptionBadge>
              </label>
            );
          })}
        </div>
      </ListPanel>
    );
  }
  return (
    <ListPanel onClose={onDone} tabCloses>
      <ListPicker
        label={t`Search an option`}
        listLabel={column.label}
        inputValue={query}
        onInputChange={setQuery}
        typed={initialText}
        filter
        options={options}
        selectionMode={multiple ? "multiple" : "single"}
        selected={picked}
        onToggle={(name) => {
          // What is picked meanwhile would be written over.
          if (creating) return;
          void (name === CREATE ? create() : toggle(name));
        }}
        empty={t`No options`}
      />
    </ListPanel>
  );
}

function UserEditor({ column, row, initialText, onDone }: EditorProps) {
  const { t } = useLingui();
  const { updateCells, people, peopleFailed } = useTable();
  const [query, setQuery] = useState("");
  const multiple = (column.config as { multiple?: boolean }).multiple === true;
  const current = row[column.name as keyof RowItem];
  const [picked, setPicked] = useState<string[]>(
    Array.isArray(current) ? current.map(String) : [],
  );
  // An undo, or another person, changes the cell under the open panel.
  const [shown, setShown] = useState(current);
  if (shown !== current) {
    setShown(current);
    setPicked(Array.isArray(current) ? current.map(String) : []);
  }
  const options: PickerOption[] = offered(people, picked).map((person) => ({
    id: person.id,
    textValue: person.displayName,
    children: (
      <>
        <Avatar name={person.displayName} />
        <span className="truncate">{person.displayName}</span>
      </>
    ),
  }));
  async function toggle(id: string) {
    const kept = picked.includes(id);
    if (!multiple) onDone("down");
    if (kept && !multiple && query.trim() !== "") return;
    const next = kept
      ? picked.filter((item) => item !== id)
      : multiple
        ? [...picked, id]
        : [id];
    setPicked(next);
    await updateCells([{ rowId: row.id, values: { [column.name]: next } }]);
  }
  return (
    <ListPanel onClose={onDone} tabCloses>
      <ListPicker
        label={t`Search a person`}
        listLabel={column.label}
        inputValue={query}
        onInputChange={setQuery}
        typed={initialText}
        filter
        options={options}
        selectionMode={multiple ? "multiple" : "single"}
        selected={picked}
        onToggle={(id) => void toggle(id)}
        empty={
          peopleFailed
            ? t`The people of this base could not be read.`
            : t`No one found`
        }
      />
    </ListPanel>
  );
}

function LinkEditor({ column, row, initialText, onDone }: EditorProps) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  const { setLinks, table, tables, people } = useTable();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [additions] = useState(() => new Additions());
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const current = row[column.name as keyof RowItem];
  const picked = isLinkArray(current) ? current : [];
  const single = linksOneRow(column);
  const candidates = useQuery({
    ...api.rows.linkCandidates.queryOptions({
      tableId: table.id,
      column: column.name,
      search: debounced || undefined,
      limit: 30,
    }),
    placeholderData: keepPreviousData,
  });
  const answered =
    candidates.isSuccess &&
    !candidates.isPlaceholderData &&
    debounced === query.trim();
  async function toggle(item: { id: string; label: string }) {
    const has = picked.some((link) => link.id === item.id);
    if (single) onDone("down");
    if (has && single && query.trim() !== "") return;
    await setLinks(
      { rowId: row.id, column },
      has
        ? { add: [], remove: [item] }
        : { add: [item], remove: single ? picked : [] },
    );
  }
  // What was typed and matched no row becomes a row of the other table.
  const draft = linkedRowDraft(column, tables, query, readingIn(locale));
  const found = candidates.data?.rows ?? [];
  const { named, others, isNew } = linkChoices({
    picked,
    found,
    typed: query,
    answered,
  });
  const target = linkTarget(column, tables);
  // Being filled, where the other table requires more than what was typed.
  const [filling, setFilling] = useState<typeof draft>();
  /** Adds a row to the other table, for it to be linked; none once refused. */
  async function addLinked({
    tableId,
    values,
  }: NonNullable<typeof draft>): Promise<LinkItem | undefined> {
    try {
      const asked = {
        tableId,
        rows: [values],
        timeZone: getLocalTimeZone(),
      };
      const { ids } = await additions.add(asked, (attempt) =>
        trpc.rows.insertMany.mutate({ ...asked, attempt }),
      );
      setQuery("");
      await queryClient.invalidateQueries({
        queryKey: api.rows.linkCandidates.pathKey(),
      });
      const [id] = ids;
      if (id === undefined) return undefined;
      const primary = target?.columns.find((item) => item.isPrimary);
      return {
        id,
        label: primary
          ? cellDisplay(values[primary.name], primary, locale, people)
          : "",
      };
    } catch (cause) {
      sayAndReport(cause, errorText);
      return undefined;
    }
  }
  async function createLinked() {
    if (!draft || !target || creating) return;
    if (asksMore(target, draft.values)) {
      setFilling(draft);
      return;
    }
    setCreating(true);
    const item = await addLinked(draft);
    setCreating(false);
    if (item) await toggle(item);
  }
  const labels = new Map(
    [...picked, ...found].map((item) => [item.id, item.label]),
  );
  const optionOf = (item: LinkItem): PickerOption => {
    const details = linkDetailText(item.details, target, { locale, people });
    return {
      id: item.id,
      textValue: item.label || "—",
      children: <span className="truncate">{item.label || "—"}</span>,
      ...(details === "" ? {} : { description: details }),
    };
  };
  const options = named.map(optionOf);
  if (draft && isNew) {
    options.push(creation(t`Create “${{ text: query.trim() }}”`, creating));
  }
  options.push(...others.map(optionOf));
  return (
    <ListPanel onClose={onDone} tabCloses paused={filling !== undefined}>
      {filling && target ? (
        <LinkedRowDialog
          target={target}
          // This very link, seen from the other table, is what follows.
          columns={target.columns.filter(
            ({ id }) => id !== column.config.inverseOf,
          )}
          initial={filling.values}
          onClose={() => setFilling(undefined)}
          onCreate={async (values) => {
            const item = await addLinked({
              ...filling,
              values: sentValues(values as Record<string, HeldValue>),
            });
            if (!item) return undefined;
            // The form goes first: the link may end the edit, and the form
            // would take with it the keyboard given back to the grid.
            flushSync(() => setFilling(undefined));
            void toggle(item);
            return item.id;
          }}
        />
      ) : null}
      <ListPicker
        label={t`Search a linked row`}
        listLabel={column.label}
        inputValue={query}
        onInputChange={setQuery}
        typed={initialText}
        options={options}
        selectionMode={single ? "single" : "multiple"}
        selected={picked.map((link) => link.id)}
        onToggle={(id) => {
          if (id === CREATE) {
            void createLinked();
            return;
          }
          void toggle({ id, label: labels.get(id) ?? "" });
        }}
        empty={
          candidates.isError ? (
            errorText(candidates.error)
          ) : answered ? (
            t`No matching row`
          ) : (
            <Loading>
              <SkeletonText lines={2} />
            </Loading>
          )
        }
      />
    </ListPanel>
  );
}
function AttachmentEditor({ column, row, onDone }: EditorProps) {
  const { t } = useLingui();
  const formatBytes = useFormatBytes();
  const { accepts } = column.config;
  const taken = useFilesTaken(accepts);
  const { updateCells, addFiles } = useTable();
  const files = attachmentList(row[column.name as keyof RowItem]);
  const [sending, setSending] = useState(0);
  const busy = sending > 0;
  const [preview, setPreview] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  async function add(chosen: readonly File[]) {
    setSending((count) => count + 1);
    await addFiles(row, column, chosen);
    setSending((count) => count - 1);
  }
  return (
    <ListPanel
      onClose={onDone}
      onFiles={(given) => void add(given)}
      paused={preview !== null}
      footer={
        <>
          {preview !== null ? (
            <AttachmentPreview
              files={files}
              index={Math.min(preview, files.length - 1)}
              onIndex={setPreview}
              onClose={() => setPreview(null)}
            />
          ) : null}
          <input
            ref={input}
            type="file"
            multiple
            accept={offeredFiles(accepts)}
            className="hidden"
            onChange={(event) => {
              if (event.target.files?.length) void add([...event.target.files]);
              event.target.value = "";
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            {busy ? <Spinner /> : <Plus className="h-4 w-4" aria-hidden />}
            {t`Add a file`}
          </Button>
          {taken ? (
            <p className="mt-2 text-xs text-muted-foreground">{taken}</p>
          ) : null}
        </>
      }
    >
      <ul className="overflow-y-auto p-2 text-sm">
        {files.length === 0 ? (
          <li className="py-2 text-muted-foreground">{t`Drop files here`}</li>
        ) : null}
        {files.map((file, index) => (
          <li key={file.key} className="flex items-center gap-2 py-1">
            {file.thumb ? (
              <img
                src={`/api/attachments/${file.key}/thumb`}
                alt=""
                className="h-8 w-8 rounded object-cover"
              />
            ) : (
              <Paperclip className="h-4 w-4 opacity-60" aria-hidden />
            )}
            <Tooltip content={t`Preview: ${{ name: file.filename }}`}>
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left hover:underline"
                onClick={() => setPreview(index)}
              >
                {file.filename}
              </button>
            </Tooltip>
            <span className="text-xs text-muted-foreground">
              {file.size > 0 ? formatBytes(file.size) : ""}
            </span>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              aria-label={t`Remove ${{ name: file.filename }}`}
              onClick={() =>
                void updateCells([
                  {
                    rowId: row.id,
                    values: {
                      [column.name]: files
                        .filter((item) => item.key !== file.key)
                        .map((item) => item.key),
                    },
                  },
                ])
              }
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
    </ListPanel>
  );
}

/**
 * The editor of a field, by how its type is edited (`editingOf`). A
 * checkbox is ticked where it is drawn; a button, a computed field and a
 * field kept by the system have none.
 */
export function CellEditor(props: EditorProps) {
  const editing = editingOf(props.column.fieldType);
  switch (editing.by) {
    case "typing":
      return <InlineEditor {...props} typing={editing} />;
    case "options":
      return <SelectEditor {...props} multiple={editing.multiple === true} />;
    case "people":
      return <UserEditor {...props} />;
    case "links":
      return <LinkEditor {...props} />;
    case "files":
      return <AttachmentEditor {...props} />;
    case "date":
      return <DateEditor {...props} withTime={editing.time === true} />;
    case "rating":
      return <RatingEditor {...props} />;
    case "checkbox":
    case "button":
    case "none":
      return null;
  }
}
