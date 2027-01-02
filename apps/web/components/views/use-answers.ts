import {
  isBlankCell,
  ownValue,
  sameDocument,
  type Locale,
} from "@tableurdb/core";
import { useState } from "react";
import { readingIn } from "../../lib/cell-reading";
import { reasonOf, useErrorText } from "../../lib/errors";
import type { LinkValue } from "../../lib/format";
import type { SentFile } from "../../lib/send-file";
import type { CatalogColumn } from "../../lib/types";
import {
  answersToSend,
  fieldsSending,
  type FormAnswer,
  readFormAnswers,
} from "./form-answers";
import { focusFormField, useAnswerProblemText } from "./form-field";

/** A field a form asks, as it asks it. */
export type AskedField = {
  column: CatalogColumn;
  label: string;
  description?: string | null;
  required: boolean;
};

const NONE: ReadonlySet<string> = new Set();

function without(
  problems: Readonly<Record<string, string>>,
  name: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(problems).filter(([field]) => field !== name),
  );
}

/**
 * The answers of a form while a person fills it: what each field holds, the
 * files it sent and those on their way, and what was wrong with it when the
 * form was last sent. A
 * public form, the form view and the dialog of a new row hold theirs here,
 * and draw them with `AnswerFields`.
 */
export function useAnswers(options: {
  /** What a link or the page filled already, not in the reader's language. */
  given: Readonly<Record<string, FormAnswer>>;
  /** What its fields open on besides, written in the reader's language. */
  opens?: Readonly<Record<string, FormAnswer>>;
  /** What the person had answered already, and comes back to. */
  begun?: Readonly<Record<string, FormAnswer>> | undefined;
  /** The fields a link fills and hides: sent, and not drawn. */
  hidden?: ReadonlySet<string>;
  /** The files those answers sent already, by field. */
  sent?: Readonly<Record<string, SentFile[]>> | undefined;
  /** What the rows it opens linked to are called, by the link's field. */
  linked?: Readonly<Record<string, readonly LinkValue[]>>;
  locale: Locale;
  /** Told of each change, as what the form says at its foot is then old. */
  onAnswer?: () => void;
  /** Goes to the first field that is wrong, where not all are drawn. */
  seek?: (name: string) => void;
}) {
  const { given, locale, onAnswer } = options;
  const hidden = options.hidden ?? NONE;
  const seek = options.seek ?? focusFormField;
  const start = { ...given, ...options.opens };
  const [opened, setOpened] = useState(start);
  const [values, setValues] = useState<Record<string, FormAnswer>>({
    ...start,
    ...options.begun,
  });
  // The files each attachment field sent, shown by name; the answer names
  // their keys.
  const [files, setFiles] = useState<Record<string, SentFile[]>>({
    ...options.sent,
  });
  // The rows each link was given, by name; the answer holds their ids.
  const [linked, setLinked] = useState<Record<string, readonly LinkValue[]>>({
    ...options.linked,
  });
  // The attachment fields whose files are on their way: an answer sent
  // before they arrive would be saved without them.
  const [sending, setSending] = useState<ReadonlySet<string>>(NONE);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const problemText = useAnswerProblemText();
  const errorText = useErrorText();
  // A changed answer clears what the last send said about it.
  const answer = (name: string, value: FormAnswer) => {
    onAnswer?.();
    setValues((current) => ({ ...current, [name]: value }));
    setProblems((current) => without(current, name));
  };
  /** Says under a field why its answer was refused, and goes to it. */
  const refuse = (name: string, text: string) => {
    setProblems((current) => ({ ...current, [name]: text }));
    seek(name);
  };
  return {
    values,
    /** What its fields opened on. */
    opened,
    files,
    linked,
    problems,
    answer,
    /**
     * The answers as the form's conditions read them, those of any field:
     * what would be sent, not what is typed.
     */
    toSend: (columns: readonly CatalogColumn[]): Record<string, unknown> =>
      answersToSend(columns, values, { reading: readingIn(locale), given }),
    /** Something was answered since it opened, or a file is on its way. */
    changed: sending.size > 0 || !sameDocument(values, opened),
    /** What was answered since it opened, for another opening to go on from. */
    answered: () => ({
      begun: Object.fromEntries(
        Object.entries(values).filter(
          ([name, value]) => !sameDocument(value, ownValue(opened, name)),
        ),
      ),
      sent: files,
      linked,
    }),
    /**
     * Whether this field opened on a value that was taken away since. What it
     * would open on now says nothing of that: a default may have come since.
     */
    emptied: (name: string) =>
      Object.hasOwn(opened, name) && isBlankCell(values[name]),
    /** Files are on their way: the form is not sent before they arrive. */
    sending: sending.size > 0,
    /** Whether this field's files are on their way. */
    sendingIn: (name: string) => sending.has(name),
    /** Says that a field's files are on their way, or that they arrived. */
    sendingFiles: (name: string, on: boolean) => {
      setSending((current) => fieldsSending(current, name, on));
    },
    answerFiles: (name: string, sent: SentFile[]) => {
      setFiles((current) => ({ ...current, [name]: sent }));
      answer(
        name,
        sent.map((file) => file.key),
      );
    },
    answerRows: (name: string, rows: readonly LinkValue[]) => {
      setLinked((current) => ({ ...current, [name]: rows }));
      answer(
        name,
        rows.map((row) => row.id),
      );
    },
    /**
     * The answers as their fields write them, or undefined when one is
     * missing or refused: each is said under its field, and the keyboard
     * goes to the first. One that is not drawn is said by `unseen`. None
     * while files are on their way: the form's button waits for them.
     */
    read: (
      asked: readonly AskedField[],
      unseen: (text: string) => void = () => undefined,
    ): Record<string, unknown> | undefined => {
      if (sending.size > 0) return undefined;
      const read = readFormAnswers(asked, values, {
        reading: readingIn(locale),
        given,
      });
      const drawn = read.problems.filter((item) => !hidden.has(item.column));
      const undrawn = read.problems.find((item) => hidden.has(item.column));
      setProblems(
        Object.fromEntries(
          drawn.map((item) => [item.column, problemText(item)]),
        ),
      );
      if (undrawn) unseen(problemText(undrawn));
      if (drawn[0]) seek(drawn[0].column);
      return read.problems.length > 0 ? undefined : read.values;
    },
    refuse,
    /**
     * Says a refusal of the server under the field it names; `false` where
     * that is none of these.
     */
    refusedIn: (asked: readonly AskedField[], cause: unknown): boolean => {
      const { field } = reasonOf(cause);
      if (!asked.some(({ column }) => column.name === field)) return false;
      refuse(field ?? "", errorText(cause));
      return true;
    },
    /** Back to what it opened with, less what was begun, once it is sent. */
    clear: () => {
      setOpened(start);
      setValues(start);
      setFiles({});
      setProblems({});
    },
  };
}

export type Answers = ReturnType<typeof useAnswers>;
