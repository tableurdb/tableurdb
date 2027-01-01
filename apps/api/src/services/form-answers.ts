/**
 * What a public form's visitor sends: checked against what the form asks,
 * then written as a new row or, by a link that completes one, on that row
 * (ADR 0266).
 */
import {
  aboutField,
  ANSWER_ID_KEY,
  answerMissing,
  AppError,
  cellText,
  type CellValue,
  coerceCellValue,
  describeColumns,
  type EngineColumn,
  fieldsHolding,
  filterFields,
  formEnding,
  formFields,
  isBlankCell,
  isWritableType,
  MAX_LINKS_WRITTEN,
  ownValue,
  replyKeys,
  type ReplyTexts,
  rowIdSchema,
  sameAsSeen,
  saysSomething,
  visibleFormFields,
} from "@tableurdb/core";
import { z } from "zod";
import { loadAttachmentMeta } from "../attachments.js";
import { answerKey } from "../data/form-corrections.js";
import { assertOffered } from "../data/form-links.js";
import { assertTaking, noteAnswer } from "../data/form-places.js";
import type { AnsweredForm, OpenedShare } from "../data/open-share.js";
import { readPage, type RowRecord, safeTimeZone } from "../data/rows.js";
import { noteAnswered } from "../data/sharing.js";
import { onceByKey } from "../public-api/creation-key.js";
import {
  createRows,
  holdsOneKey,
  linkIds,
  type RowScope,
  type RowServiceDeps,
  type RowUpdate,
  updateRows,
  type WriteMeta,
} from "./rows.js";

type Values = Readonly<Record<string, unknown>>;

/** An answer, as its page sends it. */
export type FormAnswerSent = {
  /** Of a row being completed, the fields its visitor changed. */
  values: Values;
  /** What those fields held on their page (ADR 0103). */
  seen?: Readonly<Record<string, CellValue>> | undefined;
  timeZone?: string | undefined;
  /**
   * What its page names it by, until it hears that it was taken: sent again
   * because the first reply was lost, it is not written twice.
   */
  key?: string | undefined;
};

/** What its page says of an answer once it is written. */
type FormAnswered = {
  /** What the instance alone can put in the texts said. */
  given: Record<string, string>;
  /** Those the form says instead of its own, by what was answered. */
  ending: ReplyTexts | null;
};

/** What an answer writes, once it is checked. */
type Written = {
  values: Record<string, CellValue>;
  links: NonNullable<RowUpdate["links"]>[number][];
};

/** The rows an answer names for one of its form's links. */
function rowsNamed(column: EngineColumn, raw: unknown): string[] {
  const ids = z
    .array(rowIdSchema)
    .max(MAX_LINKS_WRITTEN)
    .safeParse(Array.isArray(raw) ? raw : [raw]);
  if (!ids.success) throw new AppError("invalid_relation");
  const targetIds = [...new Set(ids.data)];
  if (targetIds.length > 1 && holdsOneKey(column)) {
    throw new AppError("invalid_link_count");
  }
  return targetIds;
}

/** The keys of the files a row holds in a field. */
function filesIn(row: RowRecord, name: string): string[] {
  const value = ownValue(row, name);
  return Array.isArray(value)
    ? value.filter((key): key is string => typeof key === "string")
    : [];
}

/** The fields an opened form asks, which its answer may write. */
function askedColumns(opened: AnsweredForm): EngineColumn[] {
  return opened.engine.table.columns.filter(
    (column) =>
      opened.fields.includes(column.name) &&
      // A stranger is not shown the base's people: a person is never asked
      // of this answer, even one the form or the table requires.
      column.fieldType !== "user" &&
      (isWritableType(column.fieldType) || column.relation) &&
      !opened.engine.access?.readOnly(opened.engine.table.id, column.name),
  );
}

/**
 * What a row holds in the fields its link asks, for its page: the values, the
 * rows it is linked to by their names, and its files by theirs. A file is
 * not opened there: a link has no route to it.
 */
export async function rowShown(
  db: RowServiceDeps["db"],
  opened: OpenedShare,
  row: RowRecord,
): Promise<{
  values: Record<string, unknown>;
  files: Record<string, string[]>;
}> {
  const holding = fieldsHolding(opened.engine, "files");
  const values: Record<string, unknown> = {};
  const keys: Record<string, string[]> = {};
  for (const { name } of askedColumns(opened)) {
    if (holding.has(name)) keys[name] = filesIn(row, name);
    else values[name] = ownValue(row, name) ?? null;
  }
  const meta = await loadAttachmentMeta(db, Object.values(keys).flat());
  return {
    values,
    files: Object.fromEntries(
      Object.entries(keys).map(([name, held]) => [
        name,
        held.flatMap((key) => meta.get(key)?.filename ?? []),
      ]),
    ),
  };
}

/** The row's own values as its form's answers would give them. */
function answersHeld(
  row: RowRecord,
  columns: readonly EngineColumn[],
): Record<string, unknown> {
  return Object.fromEntries(
    columns.map((column) => {
      const value = ownValue(row, column.name);
      return [column.name, column.relation ? linkIds(value) : value];
    }),
  );
}

/**
 * Every answer the form holds once this one is given: its own and, for a row
 * being completed, what the row says where it says nothing. Files are only
 * ever added.
 */
function answersNow(
  opened: AnsweredForm,
  columns: readonly EngineColumn[],
  sent: Values,
): Values {
  const row = opened.completes;
  if (!row) return sent;
  const now = { ...answersHeld(row, columns), ...sent };
  for (const { name, fieldType } of columns) {
    const added = ownValue(sent, name);
    if (fieldType !== "attachment" || !Array.isArray(added)) continue;
    now[name] = [...filesIn(row, name), ...(added as unknown[])];
  }
  return now;
}

/** What a form asks and shows, its answers being what they are. */
function answersRead(opened: AnsweredForm, sent: FormAnswerSent) {
  const columns = askedColumns(opened);
  const items = opened.config.form?.fields ?? [];
  const answers = answersNow(opened, columns, sent.values);
  const context = {
    // Those the link gives, as the browser knows them: a condition on any
    // other is left out there, and the field shown.
    ...filterFields(
      describeColumns(opened.engine).filter((column) =>
        opened.fields.includes(column.name),
      ),
    ),
    timeZone: safeTimeZone(sent.timeZone),
    weekStart: opened.engine.weekStart,
  };
  const shown = new Set(
    visibleFormFields(
      items.length ? items : opened.fields.map((column) => ({ column })),
      answers,
      context,
    ),
  );
  return { columns, fields: formFields(items), answers, context, shown };
}

/** What the form says of these answers instead of its own message. */
function endingOf(
  opened: AnsweredForm,
  sent: FormAnswerSent,
): ReplyTexts | undefined {
  const endings = opened.config.form?.endings;
  if (!endings?.length) return undefined;
  const { columns, answers, context, shown } = answersRead(opened, sent);
  // Its link asks no field the form leaves out.
  const asked = new Set(columns.map(({ name }) => name));
  const met = formEnding(endings, { asked, shown, answers }, context);
  return (
    met && { successMessage: met.successMessage, redirectUrl: met.redirectUrl }
  );
}

/**
 * Refuses what is sent of a row for a field that is not asked of it: locked
 * or taken off the form since its page was read, it would be lost, and told
 * as saved. Whichever it is, no more is said than its own name.
 */
function assertAsked(columns: readonly EngineColumn[], sent: Values): void {
  const asked = new Set(columns.map(({ name }) => name));
  const lost = Object.keys(sent).find((name) => !asked.has(name));
  if (lost === undefined) return;
  aboutField(lost, () => {
    throw new AppError("form_field_hidden");
  });
}

/**
 * What an answer writes: each field its form shows, given what it asks. A
 * field the answers do not show is neither required nor written, whoever
 * calls: the browser decides with the same rules. On a row being completed,
 * only what was sent is written, and what its conditions hide stays; what was
 * sent for a field that is not asked there, or no longer, is refused.
 */
async function readAnswer(
  db: RowServiceDeps["db"],
  opened: AnsweredForm,
  sent: FormAnswerSent,
): Promise<Written> {
  const { columns, fields, answers, shown } = answersRead(opened, sent);
  const required = new Set(
    fields.filter((field) => field.required).map((field) => field.column),
  );
  const labelOf = (name: string) =>
    opened.rows.columns.find((item) => item.name === name)?.label;
  const written: Written = { values: {}, links: [] };
  if (opened.completes) assertAsked(columns, sent.values);
  for (const column of columns) {
    const { name } = column;
    const given = Object.hasOwn(sent.values, name);
    const rule = fields.find((field) => field.column === name);
    if (!shown.has(name)) {
      // Its condition may have hidden it since the page read it, as the
      // clock went on: the visitor is told, or the answer would be lost.
      // One to a field taken off the form was never asked for.
      if (rule && !rule.hidden && saysSomething(ownValue(sent.values, name))) {
        aboutField(name, () => {
          throw new AppError("form_field_hidden", rule.label || labelOf(name));
        });
      }
      continue;
    }
    const raw = ownValue(answers, name);
    if (required.has(name) && answerMissing(column, raw)) {
      aboutField(name, () => {
        throw new AppError("value_required", rule?.label || labelOf(name));
      });
    }
    if (opened.completes) {
      if (given)
        await writeOn(db, opened, opened.completes, column, sent, written);
      continue;
    }
    if (isBlankCell(raw)) continue;
    if (column.relation) {
      const targetIds = aboutField(name, () => rowsNamed(column, raw));
      await assertOffered(db, opened.engine, column, opened.maker, targetIds);
      written.links.push({ column: name, targetIds });
      continue;
    }
    written.values[name] = valueOf(column, raw);
  }
  return written;
}

/** An answer's value as its field takes it; refused, its field is named. */
function valueOf(column: EngineColumn, raw: unknown): CellValue {
  return aboutField(column.name, () => {
    const value = coerceCellValue(column, raw);
    if (value === undefined) {
      throw new AppError(
        column.fieldType === "attachment"
          ? "invalid_attachment"
          : "invalid_cell",
      );
    }
    return value;
  });
}

/**
 * What one field sent for a row that is there writes in it: nothing where the
 * row holds it already, as when an answer whose reply was lost is sent again.
 */
async function writeOn(
  db: RowServiceDeps["db"],
  opened: AnsweredForm,
  row: RowRecord,
  column: EngineColumn,
  sent: FormAnswerSent,
  written: Written,
): Promise<void> {
  const { name } = column;
  const raw = ownValue(sent.values, name);
  if (column.fieldType === "attachment") {
    // Its visitor does not take away a file they cannot open.
    if (isBlankCell(raw)) return;
    const there = filesIn(row, name);
    const added = (Array.isArray(raw) ? (raw as unknown[]) : [raw]).filter(
      (key) => typeof key !== "string" || !there.includes(key),
    );
    if (added.length === 0) return;
    written.values[name] = valueOf(column, [...there, ...added]);
    return;
  }
  if (!column.relation) {
    const value = isBlankCell(raw) ? null : valueOf(column, raw);
    if (!sameAsSeen(column.fieldType, ownValue(row, name), value)) {
      written.values[name] = value;
    }
    return;
  }
  const targetIds = isBlankCell(raw)
    ? []
    : aboutField(name, () => rowsNamed(column, raw));
  const held = linkIds(ownValue(row, name));
  const read = ownValue(sent.seen ?? {}, name);
  const seen =
    read === undefined
      ? held
      : isBlankCell(read)
        ? []
        : aboutField(name, () => rowsNamed(column, read));
  const added = targetIds.filter((id) => !seen.includes(id));
  // A row the link holds already is not asked again whether it is offered.
  await assertOffered(
    db,
    opened.engine,
    column,
    opened.maker,
    added.filter((id) => !held.includes(id)),
  );
  if (holdsOneKey(column)) {
    if (held.join() === targetIds.join()) return;
    // One row at most: another put there meanwhile would be taken off.
    if (held.join() !== seen.join()) {
      throw new AppError("row_conflict", column.label);
    }
    written.links.push({ column: name, targetIds });
    return;
  }
  const add = added.filter((id) => !held.includes(id));
  const remove = seen.filter(
    (id) => !targetIds.includes(id) && held.includes(id),
  );
  if (add.length + remove.length > 0) {
    written.links.push({ column: name, add, remove });
  }
}

/** Who answers a form, and the table as whoever made its link sees it. */
function scopeOf(opened: AnsweredForm): RowScope {
  return {
    actorId: opened.visitor?.id ?? opened.maker.userId,
    bindings: [],
    form: {
      by: opened.visitor ? "signed_in" : "anyone",
      maker: opened.maker,
    },
    table: opened.table,
    engine: opened.engine,
    catalog: {
      ...opened.rows,
      columns: opened.rows.columns.map((column) =>
        column.fieldType === "user" ? { ...column, required: false } : column,
      ),
    },
  };
}

/** What a row held in the fields an answer writes, as its visitor saw it. */
function expectedOf(
  opened: OpenedShare,
  row: RowRecord,
  written: Written,
  seen: FormAnswerSent["seen"],
): Record<string, CellValue> {
  const expected: Record<string, CellValue> = {};
  for (const { name, fieldType } of opened.engine.table.columns) {
    if (!Object.hasOwn(written.values, name)) continue;
    // The files were read here: the page knows them by their names alone.
    const held = fieldType === "attachment" ? filesIn(row, name) : undefined;
    const value = held ?? (seen ? ownValue(seen, name) : undefined);
    if (value !== undefined) expected[name] = value;
  }
  // A link of one row was found as its visitor saw it, before the row was
  // held: an answer that met this one may have put another there since.
  for (const link of written.links) {
    if ("targetIds" in link) {
      expected[link.column] = linkIds(ownValue(row, link.column))[0] ?? null;
    }
  }
  return expected;
}

/** What a form's texts name that only a row has: its identifier, its numbers. */
function keptByRow(opened: AnsweredForm, texts: ReplyTexts | undefined) {
  const named = new Set(replyKeys(texts));
  return {
    id: named.has(ANSWER_ID_KEY),
    numbers: opened.engine.table.columns.flatMap(({ name, fieldType }) =>
      fieldType === "autonumber" && named.has(name) ? [name] : [],
    ),
  };
}

/**
 * What the instance alone can say of an answer, where the form's texts name
 * it: its row's identifier, and the numbers the table gave it, as whoever
 * made the link reads them. The answer is written: failing to read it back
 * leaves a text with less in it, never the visitor told to begin again.
 */
async function answerGiven(
  deps: RowServiceDeps,
  opened: OpenedShare,
  texts: ReplyTexts | undefined,
  rowId: string,
): Promise<Record<string, string>> {
  const { id, numbers } = keptByRow(opened, texts);
  const given: Record<string, string> = id ? { [ANSWER_ID_KEY]: rowId } : {};
  if (numbers.length === 0) return given;
  try {
    const { rows } = await readPage(
      deps.db,
      opened.engine,
      { rowIds: [rowId], fields: numbers, limit: 1 },
      { total: false },
    );
    // A number hidden from whoever made the link reads as empty.
    for (const name of numbers) {
      const number = cellText(rows[0] && ownValue(rows[0], name));
      if (number !== "") given[name] = number;
    }
    return given;
  } catch (error) {
    deps.log(error, "a form's answer could not be read back for its reply");
    return given;
  }
}

/** What the rows an answer writes carry of how it came. */
function metaOf(opened: OpenedShare, sent: FormAnswerSent) {
  return {
    source: `form:${opened.share.id}`,
    // Its files are the ones this link sent, claimed with the row (ADR 0062).
    stagedShareId: opened.share.id,
    timeZone: sent.timeZone,
  };
}

/** Writes an answer as a new row, once however often its page sends it. */
async function writeNew(
  deps: RowServiceDeps,
  opened: OpenedShare,
  sent: FormAnswerSent,
): Promise<string> {
  const scope = scopeOf(opened);
  const taken = {
    viewId: opened.view.id,
    table: opened.engine.table,
    form: opened.config.form,
    personId: opened.visitor?.id ?? null,
  };
  const write = async (made?: WriteMeta["made"]) => {
    assertTaking(opened.standing);
    const { values, links } = await readAnswer(deps.db, opened, sent);
    return createRows(
      deps,
      scope,
      [{ values, ...(links.length > 0 ? { links } : {}) }],
      // A public form cannot ask for a reason.
      {
        ...metaOf(opened, sent),
        fixedReason: null,
        // Its key first: the same answer sent twice at once waits there for
        // the other's row, and asks for no place of its own.
        made: async (executor, rows) => {
          await made?.(executor, rows);
          await noteAnswer(executor, taken, rows);
        },
      },
    );
  };
  if (sent.key === undefined) return (await write())[0] ?? "";
  const { rowIds } = await onceByKey(
    deps.db,
    {
      ...answerKey(
        { shareId: opened.share.id, actorId: scope.actorId },
        sent.key,
      ),
      request: sent.values,
    },
    write,
  );
  return rowIds[0] ?? "";
}

/**
 * Writes an answer: a new row or, where one is completed or corrected, the
 * fields its visitor changed on that row, refused where the row changed since they
 * read it. Sent with nothing changed, it says that the row is right.
 */
export async function writeAnswer(
  deps: RowServiceDeps,
  opened: OpenedShare,
  sent: FormAnswerSent,
): Promise<FormAnswered> {
  const ending = endingOf(opened, sent);
  const said = async (rowId: string) => ({
    given: await answerGiven(deps, opened, ending ?? opened.config.form, rowId),
    ending: ending ?? null,
  });
  const row = opened.completes;
  if (!row) return said(await writeNew(deps, opened, sent));
  assertTaking(opened.standing);
  const { values, links } = await readAnswer(deps.db, opened, sent);
  const native = opened.table.storage !== "external";
  const changes = Object.keys(values).length + links.length > 0;
  // Said on the row, beside its own link; a form's is no row's.
  const ofRow = opened.share.recordId !== null;
  if (changes) {
    await updateRows(
      deps,
      scopeOf(opened),
      [
        {
          rowId: row.id,
          values,
          expected: expectedOf(opened, row, { values, links }, sent.seen),
          ...(links.length > 0 ? { links } : {}),
        },
      ],
      {
        ...metaOf(opened, sent),
        // A field that wants a reason for each change is given the form's
        // name, as an automation gives its own.
        fixedReason: opened.view.name,
        ...(ofRow ? { also: (tx) => noteAnswered(tx, opened.share.id) } : {}),
      },
    );
  }
  // A client's table is written in its own database.
  if (ofRow && (!changes || !native)) {
    await noteAnswered(deps.db, opened.share.id);
  }
  return said(row.id);
}

/**
 * What would become of an answer, for whoever sets the form: it is checked
 * and written as any other, then taken back. Nothing of it stays, no
 * automation hears of it, and it counts for none of the form's places. What
 * only a row has is said by its key.
 */
export async function tryAnswer(
  deps: RowServiceDeps,
  form: AnsweredForm,
  sent: Pick<FormAnswerSent, "values" | "timeZone">,
): Promise<FormAnswered> {
  const ending = endingOf(form, sent);
  const { values, links } = await readAnswer(deps.db, form, sent);
  await createRows(
    deps,
    scopeOf(form),
    [{ values, ...(links.length > 0 ? { links } : {}) }],
    {
      source: "web",
      fixedReason: null,
      timeZone: sent.timeZone,
      trial: true,
    },
  );
  const { id, numbers } = keptByRow(form, ending ?? form.config.form);
  return {
    given: Object.fromEntries(
      [...(id ? [ANSWER_ID_KEY] : []), ...numbers].map((key) => [
        key,
        `{{${key}}}`,
      ]),
    ),
    ending: ending ?? null,
  };
}
