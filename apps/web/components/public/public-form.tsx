import {
  answerMissing,
  formWindowNeverOpens,
  isLinkArray,
  type Locale,
  NEVER_SHOWN,
  ownValue,
  sameDocument,
  visibleFormFields,
} from "@tableurdb/core";
import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState, type SubmitEvent } from "react";
import { reasonOf, refusedAs, useErrorText } from "../../lib/errors";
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
import { AnswerFields, AnswerSaved } from "../views/answer-fields";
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
import { useAnswers } from "../views/use-answers";
import { DraftNote } from "./draft-note";
import {
  draftStore,
  dropOldDrafts,
  forgetDraft,
  keepDraft,
  keyDraft,
  openDraft,
} from "./form-draft";

/** What the row a link completes holds, in the fields its form asks. */
export type RowHeld = {
  values: Record<string, unknown>;
  /** The names of its files, by field: they are not opened here. */
  files: Record<string, string[]>;
};

type Answered = Readonly<Record<string, FormAnswer>>;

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

type PublicFormProps = {
  token: string;
  access: string | undefined;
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
  const links = columns.filter(
    ({ name, fieldType }) => isLinkField(fieldType) && names.includes(name),
  );
  return {
    ...seen,
    ...Object.fromEntries(
      links.map(({ name }) => [name, linkedIds(ownValue(values, name))]),
    ),
  };
}

/**
 * A public form: one that adds a row at each answer or, by a link to a row,
 * one opened on what that row holds, whose answer changes it (ADR 0266). A
 * row changed by someone else meanwhile is read again, and what was answered
 * is put back over it.
 */
export function PublicForm(props: PublicFormProps) {
  const { token, access } = props;
  const api = useTRPC();
  const client = useQueryClient();
  const [reading, setReading] = useState<Reading>({ time: 0, row: props.row });
  const readAgain = async (next: (row: RowHeld) => Partial<Reading>) => {
    const { row } = await trpc.share.open.query({ token, access });
    // Its fields, or the time it takes answers, may have changed with it.
    void client.invalidateQueries(api.share.open.queryFilter({ token }));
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
  useEffect(() => {
    dropOldDrafts();
    if (window === "ended" || window === "answered") forgetDraft(token);
  }, [token, window]);
  const said = (instant: string | undefined) => momentSaid(instant, locale);
  if (window === "full" || window === "answered") {
    return (
      <FormNotice>
        {window === "full"
          ? t`This form has all the answers it takes.`
          : t`You have already answered this form. It takes one answer from each person.`}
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

/** The files just sent in a field, by what names them. */
const filesSent = (values: Answered, name: string): readonly string[] => {
  const sent = ownValue(values, name);
  return Array.isArray(sent) ? sent : [];
};

function FormFilled({
  token,
  access,
  columns,
  form,
  visitor,
  row,
  reading,
  readAgain,
}: PublicFormProps & {
  reading: Reading;
  readAgain: (next: (row: RowHeld) => Partial<Reading>) => Promise<void>;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const client = useQueryClient();
  const { locale } = useLocale();
  const errorText = useErrorText();
  // A link may fill fields of the form, and hide the ones it fills; the
  // server checks the answer as if it had been typed. One that completes a
  // row is filled by that row.
  const [prefill] = useState(() =>
    formPrefill(
      row ? "" : window.location.search,
      columns.filter(
        (column) =>
          !form.fields?.length ||
          form.fields.some((field) => field.column === column.name),
      ),
    ),
  );
  const [held] = useState(() =>
    row ? answersHolding(columns, row.values, locale) : NOTHING,
  );
  const given = row ? held : prefill.values;
  // What the form says of the answer it just took, until another is begun.
  const [done, setDone] = useState<{ message: string | undefined }>();
  const [error, setError] = useState(reading.said ?? "");
  const sending = useSubmitGuard();
  const weekStart = useWeekStart();
  // When the conditions are read, as one may count minutes from now, and the
  // fields the server hides by its own clock: both until the next answer.
  const [now, setNow] = useState(() => new Date());
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const fieldOf = (name: string) =>
    form.fields?.find((field) => field.column === name);
  const filesThere = row?.files;
  const thereIn = (name: string) => ownValue(filesThere ?? {}, name) ?? [];
  // What a row holds is not left on a device for days.
  const onDevice = form.keepOnDevice === true && row === null;
  const [draft, setDraft] = useState(() =>
    openDraft({ token, locale, given, columns }, onDevice),
  );
  const answers = useAnswers({
    given: prefill.values,
    opens: held,
    begun: reading.begun ?? draft?.answers,
    sent: reading.files,
    linked: { ...rowsLinked(row), ...reading.linked },
    hidden: prefill.hidden,
    locale,
    // What the last try said is old.
    onAnswer: () => {
      setError("");
      setNow(new Date());
      setHidden([]);
    },
  });
  const { values } = answers;
  useEffect(() => {
    keepDraft(draftStore(onDevice), { token, locale, given, columns }, values);
  }, [values, onDevice, token, locale, given, columns]);
  // What this answer is sent under until the server says that it was taken:
  // sent again because nothing came back, it is not written twice.
  const [key, setKey] = useState(() => draft?.key ?? crypto.randomUUID());
  const renamed = () => {
    const next = crypto.randomUUID();
    setKey(next);
    keyDraft(draftStore(onDevice), token, next);
  };
  const forget = () => {
    forgetDraft(token);
    setDraft(undefined);
    setKey(crypto.randomUUID());
  };
  // Fields hidden by their condition are not shown, required, or sent;
  // the server decides the same way.
  const usableAt = (moment: Date) => {
    const visible = new Set(
      visibleFormFields(
        form.fields?.length
          ? form.fields.map((field) =>
              hidden.includes(field.column)
                ? { ...field, showIf: NEVER_SHOWN }
                : field,
            )
          : columns.map((column) => ({ column: column.name })),
        {
          ...answers.values,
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
      ),
    );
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
    // Signed out meanwhile: the page asks them to sign in, and what they
    // answered waits for them as any answer begun does.
    if (refusedAs(cause, "share_signed_out")) {
      void client.invalidateQueries(api.share.open.queryFilter({ token }));
    }
    const { code, field } = reasonOf(cause);
    if (code === "idempotency_key_reused") {
      renamed();
      setError(
        t`Your answer had already arrived, as it was before you changed it. Send it again to add this one beside it.`,
      );
      return;
    }
    if (code === "form_field_hidden" && field) {
      setNow(new Date());
      setHidden((current) => [...current, field]);
    } else if (
      field !== undefined &&
      drawn.some(({ column }) => column.name === field)
    ) {
      answers.refuse(field, errorText(cause));
      return;
    }
    setError(errorText(cause));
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
    // Of a row, what was changed alone, and what it was changed from.
    const changes = (read: Record<string, unknown>) =>
      valuesChanged(
        asked.map(({ column }) => column),
        answers.opened,
        answers.values,
        read,
      );
    const touched = changes({});
    // A field the link fills and hides is not drawn: it is said at the foot.
    const read = answers.read(
      row
        ? // What the row says already is not asked again whether it fits.
          asked.filter(
            ({ column }) =>
              Object.hasOwn(touched, column.name) ||
              answerMissing(column, ownValue(answers.values, column.name)),
          )
        : asked,
      setError,
    );
    if (!read) return;
    const out = row ? changes(read) : read;
    const changed = Object.keys(out);
    if (!row) keyDraft(draftStore(onDevice), token, key);
    const sent = await trpc.share.submit
      .mutate({
        token,
        access,
        values: out as never,
        ...(row ? { seen: heldAsSeen(row, changed, columns) } : { key }),
        timeZone: FORM_TIME_ZONE,
      })
      .catch((cause: unknown) => ({ cause }));
    if ("cause" in sent) {
      await refused(sent.cause, changed);
      return;
    }
    forget();
    const reply = replyFor(
      form,
      asked.map(({ column }) => column),
      // A field emptied is told empty, not with what the row held before.
      { ...row?.values, ...out },
      sent.given,
      locale,
    );
    if (formRedirectAfterSubmit(reply.address)) return;
    setDone({ message: reply.message });
    setHidden([]);
    answers.clear();
  }
  const drawn = usable.filter(({ column }) => !prefill.hidden.has(column.name));
  if (done) {
    return (
      <AnswerSaved
        // One from each person: there is no other to offer.
        form={
          form.oncePerPerson === true ? { ...form, allowAnother: false } : form
        }
        message={done.message}
        className="py-10"
        completes={row !== null}
        onAnother={() => {
          if (row === null) {
            setDone(undefined);
            // It may have been the last the form takes.
            void client.invalidateQueries(
              api.share.open.queryFilter({ token }),
            );
          } else void readAgain(() => ({}));
        }}
      />
    );
  }
  if (drawn.length === 0 && prefill.hidden.size === 0) {
    return (
      <p role="status" className="mt-6 text-sm text-muted-foreground">
        {row
          ? t`Nothing is left to fill in here: what this form asks can no longer be changed.`
          : t`This form asks nothing of a visitor.`}
      </p>
    );
  }
  const note = (
    <DraftNote
      draft={draft}
      onDevice={onDevice}
      answered={answers.changed}
      onStartOver={() => {
        forget();
        answers.clear();
        setError("");
        const first = drawn[0]?.column.name;
        // Once the dialog has given the keyboard back.
        if (first) setTimeout(() => focusFormField(first), 50);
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
        void sending.guard(send);
      }}
    >
      {closes === undefined ? null : (
        <p className="text-sm text-muted-foreground">
          {t`This form takes answers until ${{ when: closes }}.`}
        </p>
      )}
      {row ? (
        <p className="text-sm text-muted-foreground">
          {t`This form is filled in with what is already known. Change what needs to be, then send it.`}
        </p>
      ) : null}
      {visitor === null ? null : (
        <p className="text-sm text-muted-foreground">
          {t`You answer as ${{ name: visitor }}: your answer is recorded under this name.`}
        </p>
      )}
      {noteFirst ? note : null}
      <AnswerFields
        asked={drawn}
        answers={answers}
        people={NO_PEOPLE}
        labelClassName="text-sm text-foreground"
        filesThere={filesThere}
        links={{
          key: ["form-links", token],
          read: async (column, asked) => {
            const { rows } = await trpc.share.linkRows.query({
              token,
              access,
              column: column.name,
              ...asked,
            });
            return rows;
          },
        }}
        send={(column, file) =>
          sendFile(
            formFileUrl(token, column.name),
            file,
            access ? { "x-share-access": access } : undefined,
          )
        }
      />
      {noteFirst ? null : note}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button
        type="submit"
        disabled={sending.busy || answers.sending}
        className="self-start"
      >
        {form.submitLabel || t`Submit`}
      </Button>
    </form>
  );
}
