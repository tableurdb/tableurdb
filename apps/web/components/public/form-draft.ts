/**
 * An answer to a public form, begun and not sent, kept in the visitor's own
 * browser (ADR 0256): in their tab for some minutes, or, when the form says
 * so, on their device for a few days. The server is told of none of it.
 */
import { ceilingOf, ownValue, sameDocument as same } from "@tableurdb/core";
import { z } from "zod";
import { UNREADABLE_DATE } from "../../lib/typed-date";
import type { CatalogColumn } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";
import { editingOf } from "../fields/field-editing";
import type { FormAnswer } from "../views/form-answers";

type FormAnswers = Readonly<Record<string, FormAnswer>>;

/** How many days after its last change an answer comes back on a device. */
export const DRAFT_DAYS = ceilingOf("retention.form_draft_days");
/** How many minutes it does in a tab, where the next person may sit down. */
export const TAB_DRAFT_MINUTES = ceilingOf("retention.form_draft_tab_minutes");

const PREFIX = "tableurdb_form_";

const answerSchema = z.union([z.string(), z.array(z.string()), z.boolean()]);
const draftSchema = z.object({
  at: z.number(),
  /** What the person typed is read in the language they typed it in. */
  locale: z.string(),
  /** What the link had filled: another link's answer is another answer. */
  given: z.record(z.string(), answerSchema),
  answers: z.record(
    z.string(),
    z.object({ type: z.string(), value: answerSchema }),
  ),
  /** Files were chosen: they are not kept, and are to be chosen again. */
  files: z.boolean(),
  /**
   * What the answer was sent under, while nobody knows whether it was taken:
   * sent again, after the page was closed too, it is the same answer.
   */
  key: z.string().optional(),
});

/** What a browser keeps texts in, for a tab or for the device. */
export type DraftStore = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;

/** An answer taken up again. */
export type FormDraft = {
  at: Date;
  answers: Record<string, FormAnswer>;
  files: boolean;
  /** What it was sent under, when it was and nothing came back. */
  key?: string;
};

/** A form as its visitor opens it. */
export type OpenedForm = {
  token: string;
  locale: string;
  given: FormAnswers;
  columns: readonly CatalogColumn[];
};

/** The key a form's draft is kept under: never the whole link. */
export const draftKey = (token: string) => `${PREFIX}${token.slice(0, 12)}`;

/** The browser's store, or none where it refuses one. */
export function draftStore(onDevice: boolean): DraftStore | undefined {
  try {
    return onDevice ? window.localStorage : window.sessionStorage;
  } catch {
    return undefined;
  }
}

function parsed(text: string | null) {
  if (text === null) return undefined;
  try {
    return draftSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

const isPast = (at: number, onDevice: boolean, now: number) =>
  at > now ||
  now - at > (onDevice ? DRAFT_DAYS * 86_400_000 : TAB_DRAFT_MINUTES * 60_000);

const isFiles = (column: CatalogColumn) =>
  editingOf(column.fieldType).by === "files";

/** What a field still takes of an answer kept, or undefined. */
function stillTaken(
  column: CatalogColumn,
  value: FormAnswer,
): FormAnswer | undefined {
  const editing = editingOf(column.fieldType);
  if (editing.by !== "options") return value;
  const names = new Set(optionsOf(column).map((option) => option.name));
  if (Array.isArray(value)) {
    const left = value.filter((name) => names.has(name));
    return left.length > 0 || value.length === 0 ? left : undefined;
  }
  return typeof value === "string" && (value === "" || names.has(value))
    ? value
    : undefined;
}

type Held = z.infer<typeof draftSchema>;

/** What is kept for this form's link, whatever it was begun from. */
function heldFor(
  store: DraftStore | undefined,
  token: string,
): Held | undefined {
  try {
    return parsed(store?.getItem(draftKey(token)) ?? null);
  } catch {
    return undefined;
  }
}

/** Begun from the same link, less its password, and in the same language. */
const begunHere = (held: Held, form: OpenedForm) =>
  held.locale === form.locale && same(held.given, form.given);

/**
 * The answer begun on this form, if one is kept that still fits it, with
 * the fields the form still asks.
 */
export function readDraft(
  store: DraftStore | undefined,
  form: OpenedForm,
  onDevice: boolean,
  now = Date.now(),
): FormDraft | undefined {
  const held = heldFor(store, form.token);
  if (!held || isPast(held.at, onDevice, now) || !begunHere(held, form))
    return undefined;
  const answers: Record<string, FormAnswer> = {};
  for (const column of form.columns) {
    const kept = ownValue(held.answers, column.name);
    if (kept?.type !== column.fieldType || isFiles(column)) continue;
    const value = stillTaken(column, kept.value);
    if (value !== undefined) answers[column.name] = value;
  }
  return Object.keys(answers).length > 0 || held.files
    ? {
        at: new Date(held.at),
        answers,
        files: held.files,
        ...(held.key === undefined ? {} : { key: held.key }),
      }
    : undefined;
}

const isBlank = (value: FormAnswer) =>
  value === "" || (Array.isArray(value) && value.length === 0);

/** Keeps what was answered so far; an answer that says nothing is dropped. */
export function keepDraft(
  store: DraftStore | undefined,
  form: OpenedForm,
  values: FormAnswers,
  now = Date.now(),
): void {
  const held = heldFor(store, form.token);
  const ours = held !== undefined && begunHere(held, form);
  const answers: Record<string, { type: string; value: FormAnswer }> = {};
  let files = false;
  for (const column of form.columns) {
    const value = ownValue(values, column.name);
    const given = ownValue(form.given, column.name);
    if (isFiles(column)) {
      // Those of an answer taken up again are missing until chosen again.
      files ||= value === undefined ? ours && held.files : !isBlank(value);
      continue;
    }
    if (value === undefined || value === UNREADABLE_DATE) continue;
    // What the link filled and the visitor emptied is an answer too.
    if (given === undefined ? !isBlank(value) : !same(value, given))
      answers[column.name] = { type: column.fieldType, value };
  }
  if (!files && Object.keys(answers).length === 0) {
    // One begun from another link to the form waits for that link.
    if (ours) dropDraft(store, form.token);
    return;
  }
  // Read again and not changed, it is no younger.
  if (ours && files === held.files && same(answers, held.answers)) return;
  const sent = ours ? held.key : undefined;
  const draft: Held = {
    // Sent, and nobody knows whether it was taken: it waits no longer than
    // the server knows its key, or it would be written a second time.
    at: ours && sent !== undefined ? held.at : now,
    locale: form.locale,
    given: form.given,
    answers,
    files,
    ...(sent === undefined ? {} : { key: sent }),
  };
  try {
    store?.setItem(draftKey(form.token), JSON.stringify(draft));
  } catch {
    // A store that is full or refused keeps nothing: the page still does.
  }
}

/**
 * Notes what an answer begun is sent under, before it leaves; with no key,
 * that it was refused: it is no answer yet.
 */
export function keyDraft(
  store: DraftStore | undefined,
  token: string,
  key: string | undefined,
): void {
  const held = heldFor(store, token);
  if (!held) return;
  try {
    store?.setItem(draftKey(token), JSON.stringify({ ...held, key }));
  } catch {
    // Not kept: the page holds it as long as it is open.
  }
}

/**
 * Whether an answer to this form left from here and nothing came back: nobody
 * on this side knows whether it was taken.
 */
export function draftSent(
  token: string,
  onDevice: boolean,
  stores: DraftStores = draftStore,
  now = Date.now(),
): boolean {
  const held = heldFor(stores(onDevice), token);
  return held?.key !== undefined && !isPast(held.at, onDevice, now);
}

function dropDraft(store: DraftStore | undefined, token: string): void {
  try {
    store?.removeItem(draftKey(token));
  } catch {
    // Nothing was kept there.
  }
}

/** The browser's stores: the device's, or the tab's. */
type DraftStores = (onDevice: boolean) => DraftStore | undefined;

/**
 * Erases a form's draft, sent or given up, wherever it is: the form may have
 * been told to keep it elsewhere since it was opened.
 */
export function forgetDraft(
  token: string,
  stores: DraftStores = draftStore,
): void {
  dropDraft(stores(true), token);
  dropDraft(stores(false), token);
}

/** Drops the drafts nobody came back to in time, of any form. */
export function dropOldDrafts(
  stores: DraftStores = draftStore,
  now = Date.now(),
): void {
  for (const onDevice of [true, false]) {
    const store = stores(onDevice);
    if (!store) continue;
    try {
      const keys = Array.from({ length: store.length }, (_, at) =>
        store.key(at),
      );
      for (const key of keys) {
        if (!key?.startsWith(PREFIX)) continue;
        const held = parsed(store.getItem(key));
        if (!held || isPast(held.at, onDevice, now)) store.removeItem(key);
      }
    } catch {
      // A store the browser refuses holds nothing.
    }
  }
}

/**
 * The answer a visitor takes up again as they open the form. A form that
 * keeps nothing on the device takes away what it kept there before.
 */
export function openDraft(
  form: OpenedForm,
  onDevice: boolean,
  stores: DraftStores = draftStore,
): FormDraft | undefined {
  dropOldDrafts(stores);
  if (!onDevice) dropDraft(stores(true), form.token);
  return readDraft(stores(onDevice), form, onDevice);
}
