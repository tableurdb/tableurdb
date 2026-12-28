import { ownValue } from "@tableurdb/core";
import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { CheckCircle2 } from "lucide-react";
import type { ReactNode } from "react";
import type { SentFile } from "../../lib/send-file";
import type { CatalogColumn } from "../../lib/types";
import { blankAnswer } from "../fields/field-editing";
import { FieldInput } from "./field-input";
import {
  describedBy,
  FormField,
  formFieldIds,
  FormProblems,
} from "./form-field";
import { FormFiles } from "./form-files";
import type { FormConfig } from "./form-view";
import type { Answers, AskedField } from "./use-answers";
import type { People } from "../../lib/people";

/** The fields of a form being filled, each with its control and its problem. */
export function AnswerFields(props: {
  asked: readonly AskedField[];
  answers: Answers;
  people: People;
  /** The people could not be read: a field says so, not an empty list. */
  peopleFailed?: boolean;
  disabled?: boolean;
  labelClassName?: string;
  /** Sends a file one of the fields takes. */
  send: (column: CatalogColumn, file: File) => Promise<SentFile>;
  /** A control of the form's own for a field, in place of the usual one. */
  control?: (column: CatalogColumn) => ReactNode;
}) {
  const { answers } = props;
  return (
    <>
      {props.asked.map(({ column, label, description, required }) => {
        const { name } = column;
        const problem = ownValue(answers.problems, name);
        const ids = formFieldIds(name);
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
            error={problem}
          >
            {props.control?.(column) ??
              (column.fieldType === "attachment" ? (
                <FormFiles
                  id={ids.id}
                  labelId={ids.label}
                  descriptionId={describedBy(
                    name,
                    Boolean(description),
                    Boolean(problem),
                  )}
                  required={required}
                  files={ownValue(answers.files, name) ?? []}
                  onChange={(files) => answers.answerFiles(name, files)}
                  send={(file) => props.send(column, file)}
                  busy={answers.sendingIn(name)}
                  onBusy={(busy) => answers.sendingFiles(name, busy)}
                />
              ) : (
                <FieldInput
                  column={column}
                  required={required}
                  described={Boolean(description)}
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
              ))}
          </FormField>
        );
      })}
      <FormProblems count={Object.keys(answers.problems).length} />
    </>
  );
}

/** What a form says once an answer is saved, and the way to give another. */
export function AnswerSaved(props: {
  form: FormConfig;
  className: string;
  onAnother: () => void;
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
      <p>
        {props.form.successMessage || t`Thank you, your response was saved.`}
      </p>
      {props.form.allowAnother !== false ? (
        <Button variant="outline" onClick={props.onAnother}>
          {t`Submit another response`}
        </Button>
      ) : null}
    </div>
  );
}
