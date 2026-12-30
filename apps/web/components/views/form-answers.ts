/**
 * A form's answers, read as its fields write them, every one: each answer
 * missing or refused is said beside its field, not the first one alone at
 * the foot of the form. The public form, the form view, and the dialog of a
 * new row read theirs here.
 */
import {
  answerMissing,
  isBlankCell,
  readCellValue,
  saysSomething,
  type CellRefusal,
  ownValue,
} from "@tableurdb/core";
import { readingGiven, type Reading } from "../../lib/cell-reading";
import { dateFormatOf, editZone, formInstant } from "../../lib/dates";
import type { CatalogColumn } from "../../lib/types";
import { isLinkField } from "../fields/field-meta";

/** What a field of a form holds while it is filled. */
export type FormAnswer = string | string[] | boolean;

/** What is wrong with one answer, by its field. */
export type AnswerProblem = {
  column: string;
  fieldType: string;
  label: string;
} & (
  { kind: "required" } | { kind: "refused"; refused: CellRefusal | undefined }
);

type ReadWith = {
  /** What the person typed is read with this. */
  reading: Reading;
  /** Answers a link or the page gave: not in the reader's language. */
  given?: Readonly<Record<string, unknown>>;
};

/** What a field sends of its answer, or why it is refused. */
function readAnswer(
  column: CatalogColumn,
  raw: FormAnswer,
  options: ReadWith,
): { value: unknown } | { refused: CellRefusal | undefined } {
  // The rows chosen, by their ids as they are.
  if (isLinkField(column.fieldType)) {
    return { value: Array.isArray(raw) ? raw : [raw] };
  }
  if (column.fieldType === "datetime" && typeof raw === "string") {
    const instant = formInstant(raw, editZone(dateFormatOf(column)));
    if (instant === undefined) return { refused: undefined };
    const held = readCellValue(
      { fieldType: column.fieldType, config: column.config },
      instant,
      readingGiven(),
    );
    return "refused" in held && held.refused.code === "value_out_of_range"
      ? { refused: held.refused }
      : { value: instant };
  }
  return readCellValue(
    { fieldType: column.fieldType, config: column.config },
    raw,
    raw === ownValue(options.given, column.name)
      ? readingGiven()
      : options.reading,
  );
}

/**
 * The answers as the conditions of a form read them: as their fields would
 * send them, which is all the server ever reads. "12,000" typed in English is
 * twelve thousand there; what cannot be read is not sent, and reads as empty.
 */
export function answersToSend(
  columns: readonly CatalogColumn[],
  values: Readonly<Record<string, FormAnswer | undefined>>,
  options: ReadWith,
): Record<string, unknown> {
  return Object.fromEntries(
    columns.flatMap((column) => {
      const raw = ownValue(values, column.name);
      if (raw === undefined || isBlankCell(raw)) return [];
      const read = readAnswer(column, raw, options);
      return "refused" in read ? [] : [[column.name, read.value] as const];
    }),
  );
}

export function readFormAnswers(
  fields: ReadonlyArray<{
    column: CatalogColumn;
    label: string;
    required: boolean;
  }>,
  values: Readonly<Record<string, FormAnswer | undefined>>,
  options: ReadWith,
): { values: Record<string, unknown>; problems: AnswerProblem[] } {
  const out: Record<string, unknown> = {};
  const problems: AnswerProblem[] = [];
  for (const { column, label, required } of fields) {
    const raw = ownValue(values, column.name);
    const about = { column: column.name, fieldType: column.fieldType, label };
    if (required && answerMissing(column, raw)) {
      problems.push({ ...about, kind: "required" });
      continue;
    }
    if (raw === undefined || isBlankCell(raw)) continue;
    const read = readAnswer(column, raw, options);
    if ("refused" in read) {
      problems.push({ ...about, kind: "refused", refused: read.refused });
      continue;
    }
    out[column.name] = read.value;
  }
  return { values: out, problems };
}

/**
 * The field answered on the page that the form no longer asks for, as its
 * conditions stand when it is sent: one of them may count minutes from now.
 */
export function answerLeftOut<Asked extends { column: { name: string } }>(
  drawn: readonly Asked[],
  asked: readonly Asked[],
  values: Readonly<Record<string, FormAnswer | undefined>>,
): Asked | undefined {
  const still = new Set(asked.map(({ column }) => column.name));
  return drawn.find(
    ({ column: { name } }) =>
      !still.has(name) && saysSomething(ownValue(values, name)),
  );
}

/** An answer nobody gave: nothing typed, nothing picked, nothing ticked. */
const blank = (answer: FormAnswer | undefined): FormAnswer | null =>
  answer === undefined ||
  answer === "" ||
  answer === false ||
  (Array.isArray(answer) && answer.length === 0)
    ? null
    : answer;

/**
 * What a form opened on a row changes of it: each field whose answer is no
 * longer the one it opened on, as its field writes it, null for one emptied
 * and false for a box no longer ticked. A field left as it was says nothing.
 */
export function valuesChanged(
  asked: readonly { name: string }[],
  opened: Readonly<Record<string, FormAnswer>>,
  answered: Readonly<Record<string, FormAnswer>>,
  written: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    asked.flatMap(({ name }) => {
      const answer = ownValue(answered, name);
      const before = blank(ownValue(opened, name));
      const after = blank(answer);
      if (JSON.stringify(before) === JSON.stringify(after)) return [];
      if (after !== null) return [[name, ownValue(written, name) ?? null]];
      return [[name, answer === false ? false : null]];
    }),
  );
}

/** The browser's time zone: conditions on relative dates read in it. */
export const FORM_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The attachment fields whose files are on their way, once `name` starts
 * or stops sending. A form is sent only once none is left: a field whose
 * files arrived does not let it go while another's are still on the way.
 */
export function fieldsSending(
  current: ReadonlySet<string>,
  name: string,
  sending: boolean,
): ReadonlySet<string> {
  if (current.has(name) === sending) return current;
  const next = new Set(current);
  if (sending) next.add(name);
  else next.delete(name);
  return next;
}
