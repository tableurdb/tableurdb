import {
  answerMissing,
  formFields,
  type FormItem,
  formWindowNeverOpens,
  isFormSection,
  isLinkArray,
  type Locale,
  NEVER_SHOWN,
  ownValue,
  type ReplyTexts,
  sameDocument,
  shownOfForm,
} from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState, type SubmitEvent } from "react";
import {
  reasonOf,
  refusedAs,
  useErrorText,
  worthAsking,
} from "../../lib/errors";
import { cellDisplay, intlLocale, type LinkValue } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { NO_PEOPLE } from "../../lib/people";
import { formFileUrl, type SentFile, sendFile } from "../../lib/send-file";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc, useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { useWeekStart } from "../../lib/week";
import { editingOf } from "../fields/field-editing";
import { isLinkField } from "../fields/field-meta";
import { fieldsRead } from "../table/filter-values";
import { answersHolding } from "../table/new-row-fields";
import { linkedIds, valuesSeen } from "../table/row-writes";
import type { CellValue } from "../table/table-context";
import { AnswerSaved, AnswerSteps } from "../views/answer-fields";
import {
  answerLeftOut,
  FORM_TIME_ZONE,
  type FormAnswer,
  valuesChanged,
} from "../views/form-answers";
import { focusFormField } from "../views/form-field";
import { formPrefill } from "../views/form-prefill";
import { formRedirectAfterSubmit } from "../views/form-redirect";
import { replyFor } from "../views/form-reply";
import type { FormConfig } from "../views/form-view";
import { FormStepButtons, formSteps, useFormPlace } from "../views/form-steps";
import type { LinkSource } from "../views/link-answer";
import { type AskedField, useAnswers } from "../views/use-answers";
import { DraftNote } from "./draft-note";
import {
  draftStore,
  draftSent,
  dropOldDrafts,
  forgetDraft,
  keepDraft,
  keyDraft,
  openDraft,
} from "./form-draft";
import { shutSince } from "./share-access";

/** What the row a link completes holds, in the fields its form asks. */
export type RowHeld = {
  values: Record<string, unknown>;
  /** The names of its files, by field: they are not opened here. */
  files: Record<string, string[]>;
};

type Answered = Readonly<Record<string, FormAnswer>>;

/** What an answer sends of itself. */
type AnswerOut = {
  values: Record<string, unknown>;
  /** What the row being completed held on the page, in those fields. */
  seen?: Record<string, CellValue>;
  /** What a new one is called until it is taken. */
  key?: string;
};

/**
 * What a form is opened by: a link, or whoever sets it, who tries it. It says
 * where its answers go, and where its files and its linked rows are.
 */
export type FormDoor = {
  /** The answer it corrects, by its key; undefined for one that adds a row. */
  corrects?: string | undefined;
  /** What its drafts are kept by in the browser; a trial keeps none. */
  drafts: string | null;
  submit: (answer: AnswerOut) => Promise<{
    given: Record<string, string>;
    ending: ReplyTexts | null;
    /** Whether it may be corrected; a trial leaves nothing to correct. */
    correctable?: boolean;
  }>;
  send: (column: CatalogColumn, file: File) => Promise<SentFile>;
  links: LinkSource;
  /** Reads the form again: its fields, or the time it takes answers. */
  refresh: () => void;
  /** The row it completes or corrects, as it is now. */
  row: () => Promise<RowHeld | null>;
  /** Goes to the answer sent under `key`, to be corrected (ADR 0308). */
  correct: (key: string) => Promise<void>;
};

function useLinkDoor(
  token: string,
  access: string | undefined,
  answer: string | undefined,
): FormDoor {
  const api = useTRPC();
  const client = useQueryClient();
  const navigate = useNavigate();
  return {
    corrects: answer,
    // A correction begun is not the answer begun on the blank form.
    drafts: answer ?? token,
    submit: ({ values, ...of }) =>
      trpc.share.submit.mutate({
        token,
        access,
        answer,
        values: values as never,
        ...of,
        timeZone: FORM_TIME_ZONE,
      }),
    send: (column, file) =>
      sendFile(
        formFileUrl(token, column.name, answer),
        file,
        access ? { "x-share-access": access } : undefined,
      ),
    links: {
      key: ["form-links", token],
      read: async (column, asked) => {
        const { rows } = await trpc.share.linkRows.query({
          token,
          access,
          answer,
          column: column.name,
          ...asked,
        });
        return rows;
      },
    },
    refresh: () =>
      void client.invalidateQueries(api.share.open.queryFilter({ token })),
    row: async () =>
      (await trpc.share.open.query({ token, access, answer })).row,
    correct: async (key) => {
      // Read first: one that may no longer be is said here, beside the thanks.
      await client.query(
        api.share.open.queryOptions({ token, access, answer: key }),
      );
      // An address of its own, which may be kept, with what the link hid.
      await navigate({
        to: "/s/$token",
        params: { token },
        search: (asked) => ({ ...asked, correct: key }),
      });
    },
  };
}

/** Where a trial keeps what is begun: nowhere. */
const NO_STORE = () => undefined;

/** A row read again under an answer already begun. */
type Reading = {
  /** How many times it was read: the form then opens anew. */
  time: number;
  row: RowHeld | null;
  /** What was answered and not taken, with the files and rows it names. */
  begun?: Answered;
  files?: Readonly<Record<string, SentFile[]>>;
  linked?: Readonly<Record<string, readonly LinkValue[]>>;
  /** What the form says of it at its foot. */
  said?: string;
};

type VisitorFormProps = {
  door: FormDoor;
  columns: CatalogColumn[];
  form: FormConfig;
  /** Who is signed in, for a link kept to those who are. */
  visitor: string | null;
  /** What the row this link completes holds: null for one that adds rows. */
  row: RowHeld | null;
};

const NOTHING: Answered = {};

/** The rows a row's links lead to, by their field, with their names. */
function rowsLinked(row: RowHeld | null): Record<string, readonly LinkValue[]> {
  return Object.fromEntries(
    Object.entries(row?.values ?? {}).filter(
      (entry): entry is [string, LinkValue[]] => isLinkArray(entry[1]),
    ),
  );
}

/** What these fields held when the row was read, as a write says it. */
export function heldAsSeen(
  row: RowHeld,
  names: readonly string[],
  columns: readonly CatalogColumn[],
): Record<string, CellValue> {
  const values = Object.fromEntries(
    names.map((name) => [name, ownValue(row.values, name) ?? null]),
  );
  const [seen] = valuesSeen(
    [{ rowId: "", values: {}, seen: values as Record<string, CellValue> }],
    [],
    columns,
  );
  return seen ?? {};
}

/** A form as its link opens it. */
export function PublicForm({
  token,
  access,
  answer,
  ...form
}: Omit<VisitorFormProps, "door"> & {
  token: string;
  access: string | undefined;
  /** The answer being corrected, by its key. */
  answer: string | undefined;
}) {
  return <VisitorForm {...form} door={useLinkDoor(token, access, answer)} />;
}

/**
 * A form as its visitors fill it: one that adds a row at each answer or, by a
 * link to a row, one opened on what that row holds, whose answer changes it
 * (ADR 0266). A row changed by someone else meanwhile is read again, and what
 * was answered is put back over it.
 */
export function VisitorForm(props: VisitorFormProps) {
  const { door } = props;
  const [reading, setReading] = useState<Reading>({ time: 0, row: props.row });
  const readAgain = async (next: (row: RowHeld) => Partial<Reading>) => {
    const row = await door.row();
    // Its fields, or the time it takes answers, may have changed with it.
    door.refresh();
    if (row) {
      setReading(({ time }) => ({ ...next(row), time: time + 1, row }));
    }
  };
  return (
    <FormFilled
      key={reading.time}
      {...props}
      row={reading.row}
      reading={reading}
      readAgain={readAgain}
    />
  );
}

/** When a form opens or closes, in its reader's own words for a date. */
function momentSaid(
  instant: string | undefined,
  locale: Locale,
): string | undefined {
  return instant === undefined
    ? undefined
    : new Date(instant).toLocaleString(intlLocale(locale), {
        dateStyle: "long",
        timeStyle: "short",
      });
}

/**
 * What a form says in place of its fields while it takes no answer: when it
 * opens, that it has closed, in the reader's own words for a date, that it
 * has all it takes, or theirs already. An answer begun is forgotten where
 * none will be taken.
 */
export function FormClosed({
  token,
  window,
  form,
}: {
  token: string;
  window: "not_yet" | "ended" | "full" | "answered";
  form: FormConfig;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  // One sent from here that got no reply: the last place may be its own.
  const [unsure] = useState(
    () =>
      (window === "full" || window === "ended") &&
      draftSent(token, form.keepOnDevice === true),
  );
  useEffect(() => {
    dropOldDrafts();
    if (window === "ended" || window === "answered") forgetDraft(token);
  }, [token, window]);
  const said = (instant: string | undefined) => momentSaid(instant, locale);
  const mayBeIn = unsure
    ? ` ${t`The answer you sent from here got no reply: it may have been taken. Ask whoever gave you this form.`}`
    : "";
  if (window === "full" || window === "answered") {
    return (
      <FormNotice>
        {window === "full"
          ? t`This form has all the answers it takes.`
          : t`You have already answered this form. It takes one answer from each person.`}
        {mayBeIn}
      </FormNotice>
    );
  }
  const opens = said(form.openFrom);
  // A window that never opens has no day it closed on.
  const closed = formWindowNeverOpens(form) ? undefined : said(form.openUntil);
  return (
    <FormNotice>
      {window === "not_yet"
        ? opens
          ? t`This form takes answers from ${{ when: opens }}.`
          : t`This form does not take answers yet.`
        : closed
          ? t`This form took answers until ${{ when: closed }}. It is closed.`
          : t`This form is closed.`}
      {mayBeIn}
    </FormNotice>
  );
}

/** What stands where the fields of a form would be. */
function FormNotice({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="mt-6 rounded-sm border border-border bg-muted/40 p-4 text-sm"
    >
      {children}
    </p>
  );
}

/** An address as a person reads it. */
function addressSaid(address: string): string {
  try {
    return decodeURI(address);
  } catch {
    return address;
  }
}

/** The files just sent in a field, by what names them. */
const filesSent = (values: Answered, name: string): readonly string[] => {
  const sent = ownValue(values, name);
  return Array.isArray(sent) ? sent : [];
};

function FormFilled({
  door,
  columns,
  form,
  visitor,
  row,
  reading,
  readAgain,
}: VisitorFormProps & {
  reading: Reading;
  readAgain: (next: (row: RowHeld) => Partial<Reading>) => Promise<void>;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const errorText = useErrorText();
  const trial = door.drafts === null;
  const corrects = door.corrects !== undefined;
  const token = door.drafts ?? "";
  const stores = trial ? NO_STORE : draftStore;
  // A link may fill fields of the form, and hide the ones it fills; the
  // server checks the answer as if it had been typed. One that completes a
  // row is filled by that row, and a correction hides what the answer did.
  const [prefill] = useState(() => {
    const asked = formPrefill(
      row && !corrects ? "" : window.location.search,
      columns.filter(
        (column) =>
          !form.fields?.length ||
          formFields(form.fields).some((field) => field.column === column.name),
      ),
    );
    return row ? { ...asked, values: NOTHING } : asked;
  });
  const [held] = useState(() =>
    row ? answersHolding(columns, row.values, locale) : NOTHING,
  );
  const given = row ? held : prefill.values;
  // What the form says of the answer it just took, until another is begun.
  const [done, setDone] = useState<
    ReturnType<typeof replyFor> & {
      /** What it was sent under, where it may be corrected. */
      correct: string | undefined;
    }
  >();
  const [error, setError] = useState(reading.said ?? "");
  const sending = useSubmitGuard();
  const weekStart = useWeekStart();
  // When the conditions are read, as one may count minutes from now, and the
  // fields the server hides by its own clock: both until the next answer.
  const [now, setNow] = useState(() => new Date());
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const items: readonly FormItem[] = form.fields?.length
    ? form.fields
    : columns.map((column) => ({ column: column.name }));
  const listed = formFields(items);
  const fieldOf = (name: string) =>
    listed.find((field) => field.column === name);
  const places = useFormPlace();
  const filesThere = row?.files;
  const thereIn = (name: string) => ownValue(filesThere ?? {}, name) ?? [];
  // What a row holds is not left on a device for days.
  const onDevice = form.keepOnDevice === true && row === null;
  const [draft, setDraft] = useState(() =>
    openDraft({ token, locale, given, columns }, onDevice, stores),
  );
  const answers = useAnswers({
    given: prefill.values,
    opens: held,
    begun: reading.begun ?? draft?.answers,
    sent: reading.files,
    linked: { ...rowsLinked(row), ...reading.linked },
    hidden: prefill.hidden,
    locale,
    seek: places.seek,
    // What the last try said is old.
    onAnswer: () => {
      setError("");
      setNow(new Date());
      setHidden([]);
    },
  });
  const { values } = answers;
  useEffect(() => {
    keepDraft(stores(onDevice), { token, locale, given, columns }, values);
  }, [values, onDevice, token, locale, given, columns, stores]);
  // What this answer is sent under until the server says that it was taken:
  // sent again because nothing came back, it is not written twice.
  const [key, setKey] = useState(() => draft?.key ?? crypto.randomUUID());
  // Whether it left before, and nothing came back: only its own reply says
  // what became of that one, and not the refusal of another try, which may
  // come before the server looks for it.
  const [unanswered, setUnanswered] = useState(draft?.key !== undefined);
  const another = () => {
    setKey(crypto.randomUUID());
    setUnanswered(false);
  };
  /** Whether it was taken is known: it was not. */
  const settled = () => keyDraft(stores(onDevice), token, undefined);
  const forget = () => {
    forgetDraft(token, stores);
    setDraft(undefined);
    another();
  };
  /**
   * What the form's conditions read, as the server will: what would be sent
   * and, of a row that is there, what it says itself where it is not changed.
   */
  const conditionsRead = (): Record<string, unknown> => {
    const sent = answers.toSend(columns);
    if (!row) return sent;
    const kept = columns.filter(({ name }) =>
      sameDocument(
        ownValue(answers.values, name),
        ownValue(answers.opened, name),
      ),
    );
    return {
      ...sent,
      ...Object.fromEntries(
        kept.map(({ name, fieldType }) => {
          const value = ownValue(row.values, name);
          return [name, isLinkField(fieldType) ? linkedIds(value) : value];
        }),
      ),
    };
  };
  // Fields hidden by their condition are not shown, required, or sent;
  // the server decides the same way.
  const shownAt = (moment: Date) =>
    shownOfForm(
      items.map((item) =>
        !isFormSection(item) && hidden.includes(item.column)
          ? { ...item, showIf: NEVER_SHOWN }
          : item,
      ),
      {
        ...conditionsRead(),
        // A row's files answer too, beside those just sent.
        ...Object.fromEntries(
          Object.entries(filesThere ?? {}).flatMap(([name, there]) =>
            there.length > 0
              ? [[name, [...there, ...filesSent(answers.values, name)]]]
              : [],
          ),
        ),
      },
      {
        ...fieldsRead(columns),
        weekStart,
        timeZone: FORM_TIME_ZONE,
        now: moment,
      },
    );
  const usableAt = (moment: Date) => {
    const visible = shownAt(moment).fields;
    // Nobody's people are shown to a stranger: a link asks for none.
    return columns
      .filter(
        (column) =>
          editingOf(column.fieldType).by !== "people" &&
          visible.has(column.name),
      )
      .map((column) => {
        const field = fieldOf(column.name);
        return {
          column,
          label: field?.label || column.label,
          description: field?.description || column.description,
          required:
            field?.required === true && thereIn(column.name).length === 0,
        };
      });
  };
  const usable = usableAt(now);
  /** Reads the row again, and says what changed of what was answered. */
  const meet = async (cause: unknown, changed: readonly string[]) => {
    const before = row;
    const begun = Object.fromEntries(
      changed.flatMap((name) => {
        const answer = ownValue(answers.values, name);
        return answer === undefined ? [] : [[name, answer] as const];
      }),
    );
    await readAgain((after) => {
      const moved = columns.filter(
        ({ name }) =>
          changed.includes(name) &&
          !sameDocument(
            ownValue(before?.values ?? {}, name),
            ownValue(after.values, name),
          ),
      );
      const now = moved
        .map((column) => {
          const value = cellDisplay(
            ownValue(after.values, column.name),
            column,
            locale,
            NO_PEOPLE,
          );
          const label = fieldOf(column.name)?.label || column.label;
          return value === ""
            ? t`${{ field: label }} (now empty)`
            : t`${{ field: label }} (now “${{ value }}”)`;
        })
        .join(", ");
      return {
        begun,
        files: answers.files,
        linked: answers.linked,
        said:
          now === ""
            ? errorText(cause)
            : t`Changed by someone else meanwhile: ${{ fields: now }}. Your answers are kept: send them again to replace what is there.`,
      };
    });
  };
  const refused = async (cause: unknown, changed: readonly string[]) => {
    // A client's table says it in its own word.
    const moved =
      refusedAs(cause, "row_conflict") || refusedAs(cause, "source_conflict");
    if (row && moved) {
      const read = await meet(cause, changed).then(
        () => true,
        () => false,
      );
      if (read) return;
    }
    // Signed out meanwhile, or the link's password changed: the page asks
    // for it, and what they answered waits as any answer begun does.
    if (shutSince(cause)) door.refresh();
    const lost = refusedAs(cause, "form_field_hidden");
    // What can still be changed of the row is asked again.
    if (row && lost) door.refresh();
    if (row && unanswered && (lost || refusedAs(cause, "answer_settled"))) {
      setError(
        t`What you just changed may have been saved, since the first try got no reply. It can no longer be changed here.`,
      );
      return;
    }
    if (corrects && refusedAs(cause, "answer_settled")) {
      setError(
        t`What you just changed was not saved: this answer can no longer be corrected.`,
      );
      return;
    }
    const { code, field } = reasonOf(cause);
    if (worthAsking(cause) || code === "creation_unsettled") {
      setUnanswered(true);
    } else if (!unanswered) settled();
    if (code === "idempotency_key_reused") {
      settled();
      another();
      setError(
        t`Your answer had already arrived, as it was before you changed it. Send it again to add this one beside it.`,
      );
      return;
    }
    if (code === "form_field_hidden" && field) {
      setNow(new Date());
      setHidden((current) => [...current, field]);
      const label = columns.find(({ name }) => name === field)?.label;
      const detail = fieldOf(field)?.label || label;
      setError(errorText(detail ? { code, detail } : cause));
      return;
    } else if (
      field !== undefined &&
      drawn.some(({ column }) => column.name === field)
    ) {
      answers.refuse(field, errorText(cause));
      return;
    }
    // Asked since the page was opened: it is read again, and draws it.
    if (code === "value_required" && field && !prefill.hidden.has(field)) {
      door.refresh();
      answers.refuse(field, errorText(cause));
      setError(
        t`This form changed while you were answering: a question was added. Your answers are kept: answer it, then send again.`,
      );
      return;
    }
    setError(errorText(cause));
  };
  /** What was changed of these fields, and what each was changed from. */
  const changesOf = (
    asked: readonly AskedField[],
    read: Record<string, unknown>,
  ) =>
    valuesChanged(
      asked.map(({ column }) => column),
      answers.opened,
      answers.values,
      read,
    );
  /**
   * What is asked whether it fits: of a row, what was changed and what is
   * missing. What it says already is not asked again.
   */
  const toRead = (asked: readonly AskedField[]) => {
    if (!row) return asked;
    const touched = changesOf(asked, {});
    return asked.filter(
      ({ column }) =>
        Object.hasOwn(touched, column.name) ||
        answerMissing(column, ownValue(answers.values, column.name)),
    );
  };
  async function send() {
    setError("");
    const sentAt = new Date();
    setNow(sentAt);
    const asked = usableAt(sentAt);
    const left = answerLeftOut(usable, asked, answers.values);
    if (left) {
      setError(errorText({ code: "form_field_hidden", detail: left.label }));
      return;
    }
    // A field the link fills and hides is not drawn: it is said at the foot.
    const read = answers.read(toRead(asked), setError);
    if (!read) return;
    const out = row ? changesOf(asked, read) : read;
    const changed = Object.keys(out);
    if (!row) keyDraft(stores(onDevice), token, key);
    const sent = await door
      .submit({
        values: out,
        ...(row ? { seen: heldAsSeen(row, changed, columns) } : { key }),
      })
      .catch((cause: unknown) => ({ cause }));
    if ("cause" in sent) {
      await refused(sent.cause, changed);
      return;
    }
    forget();
    const reply = replyFor(
      sent.ending ?? form,
      asked.map(({ column }) => column),
      // A field emptied is told empty, not with what the row held before.
      { ...row?.values, ...out },
      sent.given,
      locale,
    );
    // Whoever tries it stays: the address is said to them.
    if (!trial && formRedirectAfterSubmit(reply.address)) return;
    setDone({ ...reply, correct: sent.correctable ? key : undefined });
    setHidden([]);
    answers.clear();
  }
  async function correct(sentUnder: string) {
    setError("");
    await door.correct(sentUnder).then(toFirst, (cause: unknown) => {
      setError(errorText(cause));
    });
  }
  const drawn = usable.filter(({ column }) => !prefill.hidden.has(column.name));
  const { steps, at } = formSteps(items, shownAt(now), drawn, places.place);
  /** The keyboard on the first field, once what held it is gone. */
  function toFirst() {
    const first = drawn[0]?.column.name;
    if (first) setTimeout(() => focusFormField(first), 50);
  }
  /** On to the next step, once this one is answered as the form asks. */
  function next() {
    setError("");
    const here = steps[at]?.parts.flatMap(({ asked }) => asked) ?? [];
    const after = steps[at + 1];
    if (after && answers.read(toRead(here))) places.turn(after.id);
  }
  if (done) {
    const address = trial && done.address ? addressSaid(done.address) : null;
    return (
      <AnswerSaved
        // One from each person: there is no other to offer. One corrected is
        // corrected again.
        form={
          corrects || form.oncePerPerson === true
            ? { ...form, allowAnother: corrects }
            : form
        }
        message={
          address === null
            ? done.message
            : t`Your visitor is now led to: ${address}`
        }
        trial={trial}
        className="py-10"
        completes={row !== null}
        error={error}
        onCorrect={
          done.correct === undefined
            ? undefined
            : () => void sending.guard(() => correct(done.correct ?? ""))
        }
        onAnother={() => {
          places.restart();
          setError("");
          if (row === null) {
            setDone(undefined);
            // It may have been the last the form takes.
            door.refresh();
            toFirst();
          } else {
            void readAgain(() => ({})).catch((cause: unknown) => {
              setError(errorText(cause));
            });
          }
        }}
      />
    );
  }
  // A new answer may be all in what its link fills and hides; a row's is not.
  if (drawn.length === 0 && (row !== null || prefill.hidden.size === 0)) {
    return (
      <div className="mt-6 flex flex-col gap-2 text-sm">
        {error ? (
          <p role="alert" className="text-danger">
            {error}
          </p>
        ) : null}
        <p role="status" className="text-muted-foreground">
          {row
            ? t`Nothing is left to fill in here: what this form asks can no longer be changed.`
            : t`This form asks nothing of a visitor.`}
        </p>
      </div>
    );
  }
  const note = trial ? null : (
    <DraftNote
      draft={draft}
      onDevice={onDevice}
      answered={answers.changed}
      onStartOver={() => {
        forget();
        answers.clear();
        places.restart();
        setError("");
        toFirst();
      }}
    />
  );
  // One that comes with the first answer goes under the fields: above, it
  // would push them away from whoever is filling them.
  const noteFirst = draft !== undefined || onDevice;
  const closes = momentSaid(form.openUntil, locale);
  return (
    <form
      className="mt-6 flex flex-col gap-4"
      noValidate
      onSubmit={(event: SubmitEvent) => {
        event.preventDefault();
        if (at < steps.length - 1) next();
        else void sending.guard(send);
      }}
    >
      {closes === undefined || at > 0 ? null : (
        <p className="text-sm text-muted-foreground">
          {t`This form takes answers until ${{ when: closes }}.`}
        </p>
      )}
      {row && at === 0 ? (
        <p className="text-sm text-muted-foreground">
          {corrects
            ? t`This is your answer as it is kept now. Change what needs to be, then send it.`
            : t`This form is filled in with what is already known. Change what needs to be, then send it.`}
        </p>
      ) : null}
      {visitor === null || at > 0 ? null : (
        <p className="text-sm text-muted-foreground">
          {t`You answer as ${{ name: visitor }}: your answer is recorded under this name.`}
        </p>
      )}
      {noteFirst ? note : null}
      <AnswerSteps
        steps={steps}
        at={at}
        place={places.place}
        answers={answers}
        people={NO_PEOPLE}
        labelClassName="text-sm text-foreground"
        filesThere={filesThere}
        links={door.links}
        send={door.send}
      />
      {noteFirst ? null : note}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <FormStepButtons
        steps={steps}
        at={at}
        submit={form.submitLabel || t`Submit`}
        disabled={sending.busy || answers.sending}
        onBack={(page) => {
          setError("");
          places.turn(page);
        }}
      />
    </form>
  );
}
