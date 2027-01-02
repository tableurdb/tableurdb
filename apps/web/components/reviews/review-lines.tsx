import { Button, Spinner, Textarea, Label } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Check, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useWhen } from "../../lib/i18n";
import type { RouterOutputs } from "../../lib/trpc";
import { RoleEndText } from "../settings/role-end";
import { useRoleLabel } from "../settings/role-label";
import { ConfirmDialog } from "../shell/dialogs";

/** One line of a review of who has access (ADR 0150). */
export type ReviewLine =
  RouterOutputs["admin"]["reviews"]["lines"]["lines"][number];

/** Which lines a page shows. */
export type ReviewShow = "to_answer" | "answered" | "all";
/** In Administration, also those no manager of a base may answer. */
export type AllReviewShow = ReviewShow | "administrators";

/** A role of Administration by its name. */
function useInstanceRoleLabel() {
  const { t } = useLingui();
  return (role: string | null): string =>
    role === "support"
      ? t`Support`
      : role === "auditor"
        ? t`Auditor`
        : role === "account_manager"
          ? t`Account manager`
          : role === "source_manager"
            ? t`Source manager`
            : (role ?? "—");
}

/**
 * The filters of a review's lines, as a row of buttons: `between` is what
 * a page adds after the lines to answer.
 */
export function ShowChoice<Show extends string = ReviewShow>(props: {
  show: Show | ReviewShow;
  onShow: (show: Show | ReviewShow) => void;
  between?: { value: Show; label: string } | undefined;
}) {
  const { t } = useLingui();
  const choices: { value: Show | ReviewShow; label: string }[] = [
    { value: "to_answer", label: t`To answer` },
    ...(props.between ? [props.between] : []),
    { value: "answered", label: t`Answered` },
    {
      value: "all",
      label: t({ message: "All", context: "accesses under review" }),
    },
  ];
  return (
    <div
      role="group"
      aria-label={t`Lines shown`}
      className="flex flex-wrap gap-1"
    >
      {choices.map((choice) => (
        <Button
          key={choice.value}
          reads
          size="sm"
          variant={props.show === choice.value ? "default" : "outline"}
          aria-pressed={props.show === choice.value}
          onClick={() => props.onShow(choice.value)}
        >
          {choice.label}
        </Button>
      ))}
    </div>
  );
}

/** What a line names, in words: where, whose, what. */
function useLineWords() {
  const { t } = useLingui();
  const roleLabel = useRoleLabel();
  const instanceRole = useInstanceRoleLabel();
  return (line: ReviewLine) => {
    const where =
      line.scope === "instance"
        ? t`Administration`
        : line.table
          ? `${line.base ?? "—"} › ${line.table}`
          : (line.base ?? "—");
    const whose = line.group
      ? t`The group ${{ group: line.group }}`
      : (line.person ?? t`An erased account`);
    const role =
      line.scope === "instance"
        ? instanceRole(line.instanceRole)
        : (line.madeRole ?? roleLabel(line.role));
    return { where, whose, role };
  };
}

/** Where the role stands, and what was answered of it. */
function LineState({ line, closed }: { line: ReviewLine; closed: boolean }) {
  const { t } = useLingui();
  const when = useWhen();
  const by = line.answeredBy ?? t`an erased account`;
  const day = when.day(line.answeredAt);
  const said =
    line.answer === "keep"
      ? t`Kept by ${{ by }} on ${{ day }}`
      : line.answer === "remove"
        ? t`Removed by ${{ by }} on ${{ day }}`
        : null;
  const now =
    line.answer === "remove"
      ? null
      : line.now === "changed"
        ? t`Changed since the review began`
        : line.now === "gone"
          ? t`Taken away since the review began`
          : closed && line.answer === null
            ? t`Not reviewed`
            : null;
  if (!said && !now) return null;
  return (
    <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {said ? <span>{said}</span> : null}
      {line.note ? <span className="italic">{line.note}</span> : null}
      {now ? <span className="text-warning">{now}</span> : null}
    </div>
  );
}

/**
 * A review's lines, each with its role and, when it may be answered here,
 * Keep and Remove. Removing asks first, and takes a note.
 */
export function ReviewLines(props: {
  lines: readonly ReviewLine[];
  /** Whether this page answers lines: the review is open. */
  answering: boolean;
  onAnswer: (
    line: ReviewLine,
    answer: "keep" | "remove",
    note: string | undefined,
  ) => Promise<unknown>;
  empty: ReactNode;
}) {
  const { t } = useLingui();
  const words = useLineWords();
  const [removing, setRemoving] = useState<ReviewLine | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  if (props.lines.length === 0) {
    return <p className="py-3 text-sm text-muted-foreground">{props.empty}</p>;
  }
  const removed = removing ? words(removing) : null;
  return (
    <>
      <ul className="divide-y divide-border border-y border-border">
        {props.lines.map((line) => {
          const { where, whose, role } = words(line);
          const open =
            props.answering && line.now === "same" && line.answer !== "remove";
          // Nobody answers for their own role, nor a group's they are in.
          const own = line.own;
          return (
            <li
              key={line.id}
              className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 text-sm"
            >
              <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
                <p className="font-medium">
                  {whose}
                  {line.disabled ? (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      {t`Disabled`}
                    </span>
                  ) : null}
                </p>
                {line.email ? (
                  <p className="truncate text-xs text-muted-foreground">
                    {line.email}
                  </p>
                ) : null}
              </div>
              <div className="flex min-w-0 basis-56 flex-col gap-0.5">
                <p className="truncate">{where}</p>
                <p className="text-xs text-muted-foreground">
                  {role} <RoleEndText endsAt={line.endsAt} />
                </p>
              </div>
              <div className="flex min-w-0 basis-56 flex-col items-start gap-1">
                <LineState line={line} closed={!props.answering} />
                {open && own ? (
                  <span className="text-xs text-muted-foreground">
                    {t`Your own role: someone else reviews it`}
                  </span>
                ) : null}
                {open && !own ? (
                  <div className="flex gap-1">
                    {line.answer === "keep" ? null : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === line.id}
                        aria-label={t`Keep the role of ${{ whose }} on ${{ where }}`}
                        onClick={() => {
                          setBusy(line.id);
                          void props
                            .onAnswer(line, "keep", undefined)
                            .finally(() => setBusy(null));
                        }}
                      >
                        {busy === line.id ? (
                          <Spinner />
                        ) : (
                          <Check className="h-4 w-4" aria-hidden />
                        )}
                        {t`Keep`}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === line.id}
                      aria-label={t`Remove the role of ${{ whose }} on ${{ where }}`}
                      onClick={() => {
                        setNote("");
                        setRemoving(line);
                      }}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                      {t`Remove`}
                    </Button>
                  </div>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        danger
        title={
          removed
            ? t`Remove the role of ${{ whose: removed.whose }} on ${{ where: removed.where }}?`
            : ""
        }
        description={t`It is taken away at once, on the change trail under your name, with the review as its reason.`}
        confirmLabel={t`Remove the role`}
        onConfirm={async () => {
          if (!removing) return;
          await props.onAnswer(removing, "remove", note.trim() || undefined);
          setRemoving(null);
        }}
      >
        <div className="mb-3 flex flex-col gap-1">
          <Label htmlFor="review-note">{t`Note (optional)`}</Label>
          <Textarea
            id="review-note"
            maxLength={500}
            rows={2}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </ConfirmDialog>
    </>
  );
}

/** What answering a line sends: its note only when one was written. */
export function answerInput(
  line: ReviewLine,
  answer: "keep" | "remove",
  note: string | undefined,
) {
  return note ? { lineId: line.id, answer, note } : { lineId: line.id, answer };
}

/**
 * Sends an answer. A refused removal is said inside the dialog that
 * asked; a refused keep, which asked nothing, by `say`.
 */
export async function sendAnswer(
  send: () => Promise<unknown>,
  answer: "keep" | "remove",
  say: (cause: unknown) => void,
): Promise<void> {
  try {
    await send();
  } catch (cause) {
    if (answer === "remove") throw cause;
    say(cause);
  }
}

/** Pages read one after another, each from the place the last one ended. */
export function useLinePages() {
  const [starts, setStarts] = useState<(number | undefined)[]>([undefined]);
  return {
    after: starts.at(-1),
    hasPrevious: starts.length > 1,
    next: (start: number) => setStarts((current) => [...current, start]),
    previous: () =>
      setStarts((current) =>
        current.length > 1 ? current.slice(0, -1) : current,
      ),
    reset: () => setStarts([undefined]),
  };
}

/** Previous and Next under a review's lines, when there are more. */
export function LinePager(props: {
  pages: ReturnType<typeof useLinePages>;
  next: number | null;
}) {
  const { t } = useLingui();
  if (!props.pages.hasPrevious && props.next === null) return null;
  return (
    <div className="flex gap-2 pt-3">
      <Button
        reads
        size="sm"
        variant="ghost"
        disabled={!props.pages.hasPrevious}
        onClick={props.pages.previous}
      >
        {t`Previous`}
      </Button>
      <Button
        reads
        size="sm"
        variant="ghost"
        disabled={props.next === null}
        onClick={() => {
          if (props.next !== null) props.pages.next(props.next);
        }}
      >
        {t`Next`}
      </Button>
    </div>
  );
}
