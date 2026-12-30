import { Checkbox, cn, Input, Select, Textarea } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import type { CatalogColumn } from "../../lib/types";
import { optionsOf } from "../fields/cell-value";
import {
  booleanAppearance,
  singleSelectAppearance,
} from "../fields/field-appearance";
import { editingOf } from "../fields/field-editing";
import { RatingControl } from "../fields/rating-control";
import type { FormAnswer } from "./form-answers";
import { FormDate } from "./form-date";
import { describedBy, formFieldIds } from "./form-field";
import { offered, type People } from "../../lib/people";

/**
 * One answer of a form. It is named by its label and described by its
 * description (`formFieldIds`), and says when it is required.
 */
export function FieldInput(props: {
  column: CatalogColumn;
  value: FormAnswer;
  onChange: (value: FormAnswer) => void;
  people: People;
  /** The people could not be read: the field says so, not an empty list. */
  peopleFailed?: boolean;
  required?: boolean;
  /** Whether a description is shown under the label. */
  described?: boolean;
  /** Whether what an answer must keep to is said under it. */
  limited?: boolean;
  /** Whether what it holds is missing or refused, said under it. */
  invalid?: boolean;
  /** Shown, and not changed: a fieldset does not close a date or a rating. */
  disabled?: boolean;
}) {
  const { column, value, onChange, people } = props;
  const peopleFailed = props.peopleFailed === true;
  const required = props.required === true;
  const described = props.described === true;
  const invalid = props.invalid === true;
  const disabled = props.disabled === true;
  const { t } = useLingui();
  const ids = formFieldIds(column.name);
  const id = ids.id;
  const aria = {
    "aria-required": required || undefined,
    "aria-invalid": invalid || undefined,
    "aria-describedby": describedBy(
      column.name,
      described,
      invalid,
      props.limited === true,
    ),
  };
  const editing = editingOf(column.fieldType);
  switch (editing.by) {
    case "typing":
      return editing.lines === "many" ? (
        <Textarea
          id={id}
          {...aria}
          value={String(value)}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className={editing.code ? "font-mono text-xs" : undefined}
          spellCheck={editing.code ? false : undefined}
        />
      ) : (
        <Input
          id={id}
          {...aria}
          type={editing.input}
          inputMode={editing.digits ? "decimal" : undefined}
          value={String(value)}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "checkbox": {
      const appearance = booleanAppearance(column);
      if (appearance === "yes_no") {
        return (
          <Select
            id={id}
            {...aria}
            disabled={disabled}
            value={value === true ? "yes" : value === false ? "no" : ""}
            onChange={(event) => {
              const next = event.target.value;
              onChange(next === "yes" ? true : next === "no" ? false : "");
            }}
          >
            <option value="">—</option>
            <option value="yes">{t`Yes`}</option>
            <option value="no">{t`No`}</option>
          </Select>
        );
      }
      if (appearance === "switch") {
        const on = value === true;
        return (
          <button
            id={id}
            type="button"
            role="switch"
            aria-checked={on}
            aria-labelledby={ids.label}
            aria-describedby={aria["aria-describedby"]}
            aria-required={required || undefined}
            disabled={disabled}
            className={cn(
              "contrast-edge inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors",
              on ? "bg-primary" : "bg-muted",
            )}
            onClick={() => onChange(!on)}
          >
            <span
              className={cn(
                "h-5 w-5 rounded-full bg-card shadow-sm transition-transform",
                on
                  ? "translate-x-5"
                  : "translate-x-0 forced-colors:bg-[CanvasText]",
              )}
              aria-hidden
            />
          </button>
        );
      }
      return (
        <Checkbox
          id={id}
          aria-describedby={aria["aria-describedby"]}
          aria-invalid={aria["aria-invalid"]}
          aria-required={required || undefined}
          checked={value === true}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
      );
    }
    case "options":
      if (editing.multiple) {
        const list = Array.isArray(value) ? value : [];
        return (
          <div
            id={id}
            role="group"
            aria-labelledby={ids.label}
            {...aria}
            className="flex flex-wrap gap-3"
          >
            {optionsOf(column).map((option) => (
              <label
                key={option.name}
                className="flex items-center gap-1.5 text-sm"
              >
                <Checkbox
                  checked={list.includes(option.name)}
                  disabled={disabled}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...list, option.name]
                        : list.filter((item) => item !== option.name),
                    )
                  }
                />
                {option.name}
              </label>
            ))}
          </div>
        );
      }
      if (singleSelectAppearance(column) === "radio") {
        return (
          <div
            id={id}
            role="radiogroup"
            aria-labelledby={ids.label}
            {...aria}
            className="flex flex-col gap-2"
          >
            {optionsOf(column).map((option) => (
              <label
                key={option.name}
                className="flex items-center gap-2 text-sm"
              >
                <input
                  type="radio"
                  name={id}
                  checked={value === option.name}
                  disabled={disabled}
                  className="accent-primary"
                  onChange={() => onChange(option.name)}
                />
                {option.name}
              </label>
            ))}
          </div>
        );
      }
      return (
        <Select
          id={id}
          {...aria}
          disabled={disabled}
          value={String(value)}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">—</option>
          {optionsOf(column).map((option) => (
            <option key={option.name} value={option.name}>
              {option.name}
            </option>
          ))}
        </Select>
      );
    case "rating": {
      const rating =
        value === "" || typeof value === "boolean" ? null : Number(value);
      return (
        <RatingControl
          id={id}
          column={column}
          value={Number.isFinite(rating) ? rating : null}
          interactive={!disabled}
          aria-labelledby={ids.label}
          aria-describedby={aria["aria-describedby"]}
          aria-required={required || undefined}
          onChange={(next) => onChange(next === null ? "" : String(next))}
        />
      );
    }
    case "people": {
      const multiple =
        (column.config as { multiple?: boolean }).multiple === true;
      const picked = Array.isArray(value)
        ? value
        : value
          ? [String(value)]
          : [];
      if (peopleFailed) {
        return (
          <p id={id} className="text-sm text-muted-foreground" {...aria}>
            {t`The people of this base could not be read.`}
          </p>
        );
      }
      if (multiple) {
        return (
          <div
            id={id}
            role="group"
            aria-labelledby={ids.label}
            {...aria}
            className="flex flex-col gap-2"
          >
            {offered(people, picked).map((person) => {
              const checked = picked.includes(person.id);
              return (
                <label
                  key={person.id}
                  className="flex items-center gap-2 text-sm"
                >
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    onChange={(event) =>
                      onChange(
                        event.target.checked
                          ? [...picked, person.id]
                          : picked.filter((item) => item !== person.id),
                      )
                    }
                  />
                  {person.displayName}
                </label>
              );
            })}
          </div>
        );
      }
      return (
        <Select
          id={id}
          {...aria}
          disabled={disabled}
          value={picked[0] ?? ""}
          onChange={(event) =>
            onChange(event.target.value ? [event.target.value] : [])
          }
        >
          <option value="">—</option>
          {offered(people, picked).map((person) => (
            <option key={person.id} value={person.id}>
              {person.displayName}
            </option>
          ))}
        </Select>
      );
    }
    case "date":
      return (
        <FormDate
          id={id}
          labelId={ids.label}
          describedBy={aria["aria-describedby"]}
          required={required}
          invalid={invalid}
          disabled={disabled}
          column={column}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
        />
      );
    // Files are sent by `FormFiles`, rows chosen in `LinkAnswer`; nobody
    // gives the others a value.
    case "files":
    case "links":
    case "button":
    case "none":
      return null;
  }
}
