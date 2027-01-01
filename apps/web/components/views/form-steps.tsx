import {
  type FormItem,
  formPages,
  type FormSectionConfig,
  type FormShown,
} from "@tableurdb/core";
import { Button, partHeading } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { focusFormField } from "./form-field";
import type { AskedField } from "./use-answers";

/** A part of a page of a form: what heads it, and the fields it asks. */
type FormPart = {
  key: string;
  title: string | undefined;
  text: string | undefined;
  asked: AskedField[];
};

type FormStep = { id: string | null; parts: FormPart[] };

/**
 * Where someone is in a form asked by steps (ADR 0292): the section that
 * begins their page, or the field they are sent to, whatever page it is on.
 * `moves` counts each, so that the keyboard follows it once.
 */
type FormPlace = { page: string | null; field?: string; moves: number };

const START: FormPlace = { page: null, moves: 0 };

/** Holds where someone is in a form, before its answers are read. */
export function useFormPlace() {
  const [place, setPlace] = useState(START);
  return {
    place,
    /** Goes to a field, on the page that asks it. */
    seek: (field: string) =>
      setPlace((now) => ({ ...now, field, moves: now.moves + 1 })),
    /** Goes to a page, by the section that begins it. */
    turn: (page: string | null) =>
      setPlace((now) => ({ page, moves: now.moves + 1 })),
    /** Back where a form begins, the keyboard left where it is. */
    restart: () => setPlace(START),
  };
}

export type FormPlaces = ReturnType<typeof useFormPlace>;

const asksField = (step: FormStep, name: string | undefined) =>
  step.parts.some(({ asked }) =>
    asked.some(({ column }) => column.name === name),
  );

/**
 * The steps of a form given what is shown of it, and the one its reader is on.
 * A step that goes while they are elsewhere is not counted; one that goes under
 * them leaves them on the first.
 */
export function formSteps(
  items: readonly FormItem[],
  shown: FormShown,
  drawn: readonly AskedField[],
  place: Pick<FormPlace, "page" | "field">,
): { steps: FormStep[]; at: number } {
  const byName = new Map(drawn.map((field) => [field.column.name, field]));
  const steps = formPages<FormSectionConfig>(items, {
    fields: new Set([...shown.fields].filter((name) => byName.has(name))),
    sections: shown.sections,
  }).map(({ id, parts }) => ({
    id,
    parts: parts.map(({ section, fields }) => ({
      key: section?.section ?? "",
      title: section?.title,
      text: section?.text,
      asked: fields.flatMap((name) => byName.get(name) ?? []),
    })),
  }));
  const sought = steps.findIndex((step) => asksField(step, place.field));
  const at =
    sought >= 0 ? sought : steps.findIndex(({ id }) => id === place.page);
  return { steps, at: Math.max(at, 0) };
}

const STEP = "form-step";

/**
 * A form's page: what heads each of its parts, over its fields, and which
 * step it is when there are several. `draw` draws the fields of one part.
 */
export function FormStepParts({
  steps,
  at,
  place,
  draw,
}: {
  steps: readonly FormStep[];
  at: number;
  place: FormPlace;
  draw: (asked: readonly AskedField[]) => ReactNode;
}) {
  const { t } = useLingui();
  const { moves, field } = place;
  const step = steps[at];
  // A field sought before it is drawn, as a question just added to the form,
  // takes the keyboard once it is there, and only that once.
  const there =
    field === undefined || (step !== undefined && asksField(step, field));
  const followed = useRef(0);
  useEffect(() => {
    if (moves === followed.current || (moves > 0 && !there)) return;
    followed.current = moves;
    if (moves === 0) return;
    if (field === undefined) document.getElementById(STEP)?.focus();
    else focusFormField(field);
  }, [moves, field, there]);
  return (
    <>
      {steps.length > 1 ? (
        <p
          id={STEP}
          tabIndex={-1}
          className="scroll-mt-4 text-sm text-muted-foreground"
        >
          {t`Step ${{ step: at + 1 }} of ${{ steps: steps.length }}`}
        </p>
      ) : null}
      {(step?.parts ?? []).map(({ key, title, text, asked }) =>
        key === "" ? (
          <div key={key} className="contents">
            {draw(asked)}
          </div>
        ) : (
          <div
            key={key}
            className="flex flex-col gap-4"
            {...(title
              ? { role: "group", "aria-labelledby": `form-part-${key}` }
              : {})}
          >
            {title ? (
              <h3 id={`form-part-${key}`} className={partHeading("mt-2")}>
                {title}
              </h3>
            ) : null}
            {text ? (
              <p className="text-sm break-words whitespace-pre-line text-muted-foreground">
                {text}
              </p>
            ) : null}
            {draw(asked)}
          </div>
        ),
      )}
    </>
  );
}

/**
 * The buttons at a form's foot: back to the step before, then on to the next
 * or, on the last, the form's own to send it.
 */
/** Two taps this near are one press made twice, where nothing counts them. */
const TAPS_MS = 500;

/**
 * Leaves out the second press of two: "Next" pressed twice, as some press
 * every button, would press what has taken its place, which sends the form
 * or goes back. A browser counts them, but not always those of a finger.
 */
function useOncePressed() {
  const last = useRef(-TAPS_MS);
  return (event: MouseEvent) => {
    const { nativeEvent: native, detail, timeStamp } = event;
    const tapped = "pointerType" in native && native.pointerType === "touch";
    const again = detail > 1 || (tapped && timeStamp - last.current < TAPS_MS);
    last.current = timeStamp;
    if (!again) return;
    event.preventDefault();
    event.stopPropagation();
  };
}

export function FormStepButtons({
  steps,
  at,
  submit,
  disabled,
  onBack,
}: {
  steps: readonly FormStep[];
  at: number;
  /** What the form calls its sending. */
  submit: string;
  disabled: boolean;
  onBack: (page: string | null) => void;
}) {
  const { t } = useLingui();
  const before = steps[at - 1];
  const oncePressed = useOncePressed();
  return (
    <div
      className="flex flex-wrap items-center gap-2"
      onClickCapture={oncePressed}
    >
      {before ? (
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          onClick={() => onBack(before.id)}
        >
          {t`Back`}
        </Button>
      ) : null}
      <Button type="submit" disabled={disabled}>
        {at < steps.length - 1 ? t`Next` : submit}
      </Button>
    </div>
  );
}
