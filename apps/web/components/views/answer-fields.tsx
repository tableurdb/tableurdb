import { ownValue } from "@tableurdb/core";
import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { CheckCircle2 } from "lucide-react";
import type { SentFile } from "../../lib/send-file";
import type { CatalogColumn } from "../../lib/types";
import { blankAnswer } from "../fields/field-editing";
import { isLinkField } from "../fields/field-meta";
import { FieldInput } from "./field-input";
import {
  describedBy,
  FormField,
  formFieldIds,
  FormProblems,
} from "./form-field";
import { FormFiles } from "./form-files";
import { charactersTyped, useAnswerLimit } from "./answer-limit";
import type { FormAnswer } from "./form-answers";
import type { FormConfig } from "./form-view";
import { type FormPlaces, FormStepParts, type formSteps } from "./form-steps";
import { LinkAnswer, type LinkSource } from "./link-answer";
import type { Answers, AskedField } from "./use-answers";
import type { People } from "../../lib/people";

/** The ids of the rows a link was answered with. */
const rowsAnswered = (answer: FormAnswer | undefined): readonly string[] =>
  Array.isArray(answer) ? answer : [];

/** What the fields of a form being filled are drawn with. */
type FieldsDrawn = {
  answers: Answers;
  people: People;
  /** The people could not be read: a field says so, not an empty list. */
  peopleFailed?: boolean;
  disabled?: boolean;
  labelClassName?: string;
  /** Sends a file one of the fields takes. */
  send: (column: CatalogColumn, file: File) => Promise<SentFile>;
  /** The files the row being completed holds already, by field: named. */
  filesThere?: Readonly<Record<string, string[]>> | undefined;
  /** Where the rows its links may take are read, when it asks for some. */
  links?: LinkSource;
};

/** The fields of a form being filled, and how many need correcting. */
export function AnswerFields(
  props: FieldsDrawn & { asked: readonly AskedField[] },
) {
  return (
    <>
      <AskedFields {...props} />
      <FormProblems count={Object.keys(props.answers.problems).length} />
    </>
  );
}

/** The same fields, step by step where the form has some (ADR 0292). */
export function AnswerSteps(
  props: FieldsDrawn & {
    steps: ReturnType<typeof formSteps>["steps"];
    at: number;
    place: FormPlaces["place"];
  },
) {
  const { steps, at, place, ...drawn } = props;
  const marked = Object.keys(drawn.answers.problems).filter((name) =>
    steps[at]?.parts.some(({ asked }) =>
      asked.some(({ column }) => column.name === name),
    ),
  );
  return (
    <>
      <FormStepParts
        steps={steps}
        at={at}
        place={place}
        draw={(asked) => <AskedFields {...drawn} asked={asked} />}
      />
      <FormProblems count={marked.length} />
    </>
  );
}

/** Each field a form asks, with its control and its problem. */
function AskedFields(props: FieldsDrawn & { asked: readonly AskedField[] }) {
  const { answers } = props;
  const limitOf = useAnswerLimit();
  return (
    <>
      {props.asked.map(({ column, label, description, required }) => {
        const { name } = column;
        const problem = ownValue(answers.problems, name);
        const ids = formFieldIds(name);
        const limit = limitOf(column);
        return (
          <FormField
            key={name}
            name={name}
            label={label}
            description={description}
            required={required}
            {...(props.labelClassName
              ? { labelClassName: props.labelClassName }
              : {})}
            limit={limit}
            count={charactersTyped(column, ownValue(answers.values, name))}
            error={problem}
          >
            {column.fieldType === "attachment" ? (
              <FormFiles
                id={ids.id}
                labelId={ids.label}
                descriptionId={describedBy(
                  name,
                  Boolean(description),
                  Boolean(problem),
                )}
                required={required}
                accepts={column.config.accepts}
                there={ownValue(props.filesThere ?? {}, name) ?? []}
                files={ownValue(answers.files, name) ?? []}
                onChange={(files) => answers.answerFiles(name, files)}
                send={(file) => props.send(column, file)}
                busy={answers.sendingIn(name)}
                onBusy={(busy) => answers.sendingFiles(name, busy)}
              />
            ) : props.links && isLinkField(column.fieldType) ? (
              <LinkAnswer
                column={column}
                value={rowsAnswered(ownValue(answers.values, name))}
                known={ownValue(answers.linked, name) ?? []}
                source={props.links}
                required={required}
                described={Boolean(description)}
                invalid={Boolean(problem)}
                disabled={props.disabled === true}
                onChange={(rows) => answers.answerRows(name, rows)}
              />
            ) : (
              <FieldInput
                column={column}
                required={required}
                described={Boolean(description)}
                limited={limit !== undefined}
                invalid={Boolean(problem)}
                disabled={props.disabled === true}
                value={
                  ownValue(answers.values, name) ??
                  blankAnswer(column.fieldType)
                }
                onChange={(value) => answers.answer(name, value)}
                people={props.people}
                peopleFailed={props.peopleFailed === true}
              />
            )}
          </FormField>
        );
      })}
    </>
  );
}

/** What a form says once an answer is saved, and the way to give another. */
export function AnswerSaved(props: {
  form: FormConfig;
  /** The form's message, with what was given in it. */
  message: string | undefined;
  className: string;
  /** The answer was a row's own: it is changed again, not given another. */
  completes?: boolean;
  /** It was given to try the form: it is always tried again. */
  trial?: boolean;
  onAnother: () => void;
  /** Opens it again, where its form lets it be corrected (ADR 0308). */
  onCorrect?: (() => void) | undefined;
  /** Why it could not be opened again. */
  error?: string;
}) {
  const { t } = useLingui();
  return (
    <div
      role="status"
      tabIndex={-1}
      ref={(node) => node?.focus()}
      className={`flex flex-col items-center gap-3 text-center ${props.className}`}
    >
      <CheckCircle2 className="h-10 w-10 text-primary" aria-hidden />
      <p className="max-w-full break-words whitespace-pre-line">
        {props.message || t`Thank you, your response was saved.`}
      </p>
      {props.trial ? (
        <p className="text-sm text-muted-foreground">
          {t`This was a trial: nothing was written.`}
        </p>
      ) : null}
      {props.onCorrect ? (
        <Button variant="outline" onClick={props.onCorrect}>
          {t`Correct your response`}
        </Button>
      ) : null}
      {props.error ? (
        <p role="alert" className="text-sm text-danger">
          {props.error}
        </p>
      ) : null}
      {props.trial || props.form.allowAnother !== false ? (
        <Button variant="outline" onClick={props.onAnother}>
          {props.trial
            ? t`Try again`
            : props.completes === true
              ? t`Change your response`
              : t`Submit another response`}
        </Button>
      ) : null}
    </div>
  );
}
