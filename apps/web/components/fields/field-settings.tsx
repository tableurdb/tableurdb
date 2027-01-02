import {
  BOOLEAN_APPEARANCES,
  BUTTON_CONFIRM_CHARS,
  FILE_KINDS,
  isFollowable,
  MAX_FIELD_OPTIONS,
  MAX_MASK_LENGTH,
  MULTI_SELECT_APPEARANCES,
  OPTION_COLORS,
  OPTION_NAME_CHARS,
  RATING_ICONS,
  SINGLE_SELECT_APPEARANCES,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  Textarea,
  Tooltip,
} from "@tableurdb/ui";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useRefusedText } from "../../lib/cell-reading";
import { FILE_KIND_NAMES } from "../../lib/file-kinds";
import { timeZonesWith } from "../../lib/time-zones";
import type { CatalogColumn } from "../../lib/types";
import { goalRefusal } from "../dashboards/figure-goal";
import { FilterBuilder } from "../table/filter-builder";
import { useTable } from "../table/table-context";
import {
  codeAppearance,
  DRAFT_SPOT_CONTROLS,
  type DraftSpot,
  type FieldDraft,
  type FieldOption,
  misnamedOptions,
  moveOption,
  typedBound,
  typedWhen,
} from "./field-draft";
import { FormattingHint } from "./formatting-hint";
import { OPTION_COLOR_NAMES, OptionColorButton } from "./option-color";

/** A section of the field dialog: it reads the draft and changes it. */
export type SettingsProps = {
  draft: FieldDraft;
  set: (change: Partial<FieldDraft>) => void;
  /** The parts still missing, once the dialog was sent (`draftProblems`). */
  problems?: ReadonlySet<DraftSpot>;
};

/** What a part of the dialog still needs, under its control. */
export function Missing({ control, text }: { control: string; text: string }) {
  return (
    <p id={`${control}-problem`} className="text-xs text-danger">
      {text}
    </p>
  );
}

/** What marks a control whose part is missing, and points to why. */
export function missingProps(control: string, missing: boolean) {
  return missing
    ? {
        "aria-invalid": true as const,
        "aria-describedby": `${control}-problem`,
      }
    : {};
}

/** Why a number typed here is not taken: that it reads two ways, if it does. */
function useNumberProblem({ locale }: FieldDraft) {
  const refusedText = useRefusedText();
  return (label: string, typed: string, otherwise: string): string => {
    const refused = goalRefusal(typed, false, locale);
    return refused?.code === "ambiguous_point"
      ? refusedText(label, refused)
      : otherwise;
  };
}

/** A place up or down, for an option that has one. */
const MOVE =
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-disabled:opacity-40 aria-disabled:hover:bg-transparent";

/**
 * The options of a list: each named once, coloured, put in its place, and
 * deleted. Their order is the one a cell offers them in, and a kanban its
 * stacks.
 */
function OptionsEditor({
  options,
  onChange,
  missing,
  misnamed,
}: {
  options: FieldOption[];
  onChange: (options: FieldOption[]) => void;
  /** The list may not be empty, and is. */
  missing: boolean;
  /** Some options have no name, or another's: say which. */
  misnamed: boolean;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState("");
  const misnamedAt = misnamedOptions(options);
  // The first of them takes the keyboard when the dialog says so: it
  // holds the control's name before then.
  const first = Math.min(...misnamedAt);
  const wrong = misnamed ? misnamedAt : new Set<number>();
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{t`Options`}</Label>
      <ul className="flex flex-col gap-1">
        {options.map((option, index) => (
          <li
            key={option.id ?? String(index)}
            className="flex items-center gap-1.5"
          >
            {/* The first and the last keep their buttons, so that the
                focus stays on the one just pressed: they say they do
                nothing more. */}
            <Tooltip content={t`Move up`}>
              <button
                type="button"
                aria-label={t`Move ${{ option: option.name }} up`}
                aria-disabled={index === 0}
                className={MOVE}
                onClick={() => onChange(moveOption(options, index, -1))}
              >
                <ArrowUp className="h-3.5 w-3.5" aria-hidden />
              </button>
            </Tooltip>
            <Tooltip content={t`Move down`}>
              <button
                type="button"
                aria-label={t`Move ${{ option: option.name }} down`}
                aria-disabled={index === options.length - 1}
                className={MOVE}
                onClick={() => onChange(moveOption(options, index, 1))}
              >
                <ArrowDown className="h-3.5 w-3.5" aria-hidden />
              </button>
            </Tooltip>
            <OptionColorButton
              label={t`Colour of ${{ option: option.name }}`}
              value={option.color}
              onChange={(color) =>
                onChange(
                  options.map((item, at) =>
                    at === index ? { ...item, color } : item,
                  ),
                )
              }
            />
            <Input
              className="h-8"
              aria-label={t`Option name`}
              maxLength={OPTION_NAME_CHARS}
              id={index === first ? DRAFT_SPOT_CONTROLS.optionNames : undefined}
              {...missingProps(
                DRAFT_SPOT_CONTROLS.optionNames,
                wrong.has(index),
              )}
              value={option.name}
              onChange={(event) =>
                onChange(
                  options.map((item, at) =>
                    at === index ? { ...item, name: event.target.value } : item,
                  ),
                )
              }
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={t`Delete`}
              onClick={() => onChange(options.filter((_, at) => at !== index))}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {wrong.size > 0 ? (
        <Missing
          control={DRAFT_SPOT_CONTROLS.optionNames}
          text={t`Give each option a name of its own.`}
        />
      ) : null}
      <form
        className="flex gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          const name = draft.trim();
          if (!name || options.some((option) => option.name === name)) return;
          onChange([
            ...options,
            {
              name,
              color:
                OPTION_COLORS[options.length % OPTION_COLORS.length] ?? "gray",
              id: crypto.randomUUID(),
            },
          ]);
          setDraft("");
        }}
      >
        <Input
          id={DRAFT_SPOT_CONTROLS.options}
          className="h-8"
          placeholder={t`New option`}
          aria-label={t`New option`}
          maxLength={OPTION_NAME_CHARS}
          {...missingProps(DRAFT_SPOT_CONTROLS.options, missing)}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          aria-label={t`Add the option`}
        >
          <Plus className="h-4 w-4" aria-hidden />
        </Button>
      </form>
      {missing ? (
        <Missing
          control={DRAFT_SPOT_CONTROLS.options}
          text={t`Add at least one option.`}
        />
      ) : null}
    </div>
  );
}

/**
 * Where the options of a field that becomes a list stand: being read from
 * its values, read, or too many for a list.
 */
export type OptionsProposal = "none" | "reading" | "read" | "tooMany";

/** Says where the options proposed come from, and what deleting one does. */
function ProposalNote({ proposal }: { proposal: OptionsProposal }) {
  const { t } = useLingui();
  return (
    <p role="status" className="text-xs text-muted-foreground empty:hidden">
      {proposal === "reading"
        ? t`Reading the field's values…`
        : proposal === "read"
          ? t`These options are the field's values. Deleting or renaming one here clears the cells that hold it: save the field first to rename it.`
          : proposal === "tooMany"
            ? t`The field holds more than ${ph({ count: MAX_FIELD_OPTIONS })} different values, too many for a list. Name the options to keep: the other values will be cleared.`
            : null}
    </p>
  );
}

/** A list of options, and how a cell draws the ones it holds. */
export function OptionsSettings({
  draft,
  set,
  problems,
  proposal,
}: SettingsProps & { proposal: OptionsProposal }) {
  const { t } = useLingui();
  return (
    <>
      <ProposalNote proposal={proposal} />
      <OptionsEditor
        options={draft.options}
        onChange={(options) => set({ options })}
        missing={problems?.has("options") === true}
        misnamed={problems?.has("optionNames") === true}
      />
      <div className="flex flex-col gap-1">
        <Label htmlFor="field-appearance">{t`Display`}</Label>
        <Select
          id="field-appearance"
          value={draft.appearance || "badge"}
          onChange={(event) =>
            set({
              appearance:
                event.target.value === "badge" ? "" : event.target.value,
            })
          }
        >
          <option value="badge">{t`Coloured badges`}</option>
          <option value="text">{t`Plain text`}</option>
          {draft.fieldType === "single_select"
            ? SINGLE_SELECT_APPEARANCES.filter(
                (value) => value === "radio",
              ).map((value) => (
                <option key={value} value={value}>
                  {t`Radio buttons`}
                </option>
              ))
            : null}
          {draft.fieldType === "multi_select"
            ? MULTI_SELECT_APPEARANCES.filter(
                (value) => value === "checklist",
              ).map((value) => (
                <option key={value} value={value}>
                  {t`Checklist`}
                </option>
              ))
            : null}
        </Select>
      </div>
    </>
  );
}

/** A short text drawn as itself, or as a code a scanner reads. */
export function CodeSettings({ draft, set }: SettingsProps) {
  const { t } = useLingui();
  const drawnAs = codeAppearance(draft);
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor="field-appearance">{t`Display`}</Label>
      <Select
        id="field-appearance"
        value={drawnAs ?? "text"}
        onChange={(event) =>
          set({
            appearance: event.target.value === "text" ? "" : event.target.value,
          })
        }
      >
        <option value="text">{t`Text`}</option>
        <option value="qr">{t`QR code`}</option>
        <option value="barcode">{t`Barcode`}</option>
      </Select>
      {drawnAs ? (
        <p className="text-xs text-muted-foreground">
          {t`An expanded row draws this field's text as a code, for a scanner to read.`}
        </p>
      ) : null}
    </div>
  );
}

/** A long text shown as it is typed, or drawn from its Markdown. */
export function LongTextSettings({ draft, set }: SettingsProps) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor="field-appearance">{t`Display`}</Label>
      <Select
        id="field-appearance"
        value={draft.formatted ? "formatted" : "text"}
        onChange={(event) =>
          set({ formatted: event.target.value === "formatted" })
        }
      >
        <option value="text">{t`Plain text`}</option>
        <option value="formatted">{t`Formatted text (Markdown)`}</option>
      </Select>
      {draft.formatted ? (
        <>
          <p className="text-xs text-muted-foreground">
            {t`An expanded row draws titles, lists and links. A cell shows the text without its marks. The text itself stays as typed.`}
          </p>
          <FormattingHint />
        </>
      ) : null}
    </div>
  );
}

/** A checkbox, a switch, or the words yes and no. */
export function CheckboxSettings({ draft, set }: SettingsProps) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor="field-appearance">{t`Display`}</Label>
      <Select
        id="field-appearance"
        value={draft.appearance || "check"}
        onChange={(event) =>
          set({
            appearance:
              event.target.value === "check" ? "" : event.target.value,
          })
        }
      >
        {BOOLEAN_APPEARANCES.map((value) => (
          <option key={value} value={value}>
            {value === "check"
              ? t`Checkbox`
              : value === "switch"
                ? t`Switch`
                : t`Yes / No`}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** How a number is written, and whether it may go under zero. */
export function NumberSettings({ draft, set, problems }: SettingsProps) {
  const { t } = useLingui();
  const problem = useNumberProblem(draft);
  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="number-style">{t`Format`}</Label>
          <Select
            id="number-style"
            value={draft.numberStyle}
            onChange={(event) => set({ numberStyle: event.target.value })}
          >
            <option value="decimal">{t`Decimal`}</option>
            <option value="percent">{t`Percent`}</option>
            <option value="currency">{t`Currency`}</option>
          </Select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="number-precision">{t`Decimals`}</Label>
          <Select
            id="number-precision"
            value={draft.precision}
            onChange={(event) => set({ precision: event.target.value })}
          >
            <option value="">{t`Auto`}</option>
            {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
        </div>
        {draft.numberStyle === "currency" ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor={DRAFT_SPOT_CONTROLS.currency}>{t`Currency`}</Label>
            <Input
              id={DRAFT_SPOT_CONTROLS.currency}
              maxLength={3}
              value={draft.currency}
              onChange={(event) =>
                set({ currency: event.target.value.toUpperCase() })
              }
              {...missingProps(
                DRAFT_SPOT_CONTROLS.currency,
                problems?.has("currency") === true,
              )}
            />
            {problems?.has("currency") ? (
              <Missing
                control={DRAFT_SPOT_CONTROLS.currency}
                text={t`Write a currency's three letters, such as EUR.`}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={DRAFT_SPOT_CONTROLS.numberMin}>
            {t`Smallest value`}
          </Label>
          <Input
            id={DRAFT_SPOT_CONTROLS.numberMin}
            inputMode="decimal"
            placeholder={t({ message: "None", context: "value" })}
            value={draft.numberMin}
            onChange={(event) => set({ numberMin: event.target.value })}
            {...missingProps(
              DRAFT_SPOT_CONTROLS.numberMin,
              problems?.has("numberMin") === true,
            )}
          />
          {problems?.has("numberMin") ? (
            <Missing
              control={DRAFT_SPOT_CONTROLS.numberMin}
              text={problem(
                t`Smallest value`,
                draft.numberMin,
                t`Write a number, or leave it empty.`,
              )}
            />
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={DRAFT_SPOT_CONTROLS.numberMax}>
            {t`Largest value`}
          </Label>
          <Input
            id={DRAFT_SPOT_CONTROLS.numberMax}
            inputMode="decimal"
            placeholder={t({ message: "None", context: "value" })}
            value={draft.numberMax}
            onChange={(event) => set({ numberMax: event.target.value })}
            {...missingProps(
              DRAFT_SPOT_CONTROLS.numberMax,
              problems?.has("numberMax") === true,
            )}
          />
          {problems?.has("numberMax") ? (
            <Missing
              control={DRAFT_SPOT_CONTROLS.numberMax}
              text={
                typedBound(draft.numberMax, draft.locale) === undefined
                  ? problem(
                      t`Largest value`,
                      draft.numberMax,
                      t`Write a number, or leave it empty.`,
                    )
                  : t`The largest value is below the smallest.`
              }
            />
          ) : null}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t`Both included. Checked on every change, wherever it comes from; values already in the table stay until they are changed.`}
      </p>
    </>
  );
}

/**
 * What a short text takes (ADR 0141): its longest length, and a mask its
 * whole value fits.
 */
export function TextRulesSettings({ draft, set, problems }: SettingsProps) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-1">
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={DRAFT_SPOT_CONTROLS.textMaxLength}>
            {t`Most characters`}
          </Label>
          <Input
            id={DRAFT_SPOT_CONTROLS.textMaxLength}
            inputMode="numeric"
            placeholder={t({ message: "None", context: "limit" })}
            value={draft.textMaxLength}
            onChange={(event) => set({ textMaxLength: event.target.value })}
            {...missingProps(
              DRAFT_SPOT_CONTROLS.textMaxLength,
              problems?.has("textMaxLength") === true,
            )}
          />
          {problems?.has("textMaxLength") ? (
            <Missing
              control={DRAFT_SPOT_CONTROLS.textMaxLength}
              text={t`From 1 to 4,000, or leave it empty.`}
            />
          ) : null}
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor={DRAFT_SPOT_CONTROLS.textMask}>{t`Pattern`}</Label>
          <Input
            id={DRAFT_SPOT_CONTROLS.textMask}
            className="font-mono"
            placeholder="AA-####"
            maxLength={MAX_MASK_LENGTH}
            value={draft.textMask}
            onChange={(event) => set({ textMask: event.target.value })}
            {...missingProps(
              DRAFT_SPOT_CONTROLS.textMask,
              problems?.has("textMask") === true,
            )}
          />
          {problems?.has("textMask") ? (
            <Missing
              control={DRAFT_SPOT_CONTROLS.textMask}
              text={t`End the pattern on something other than a lone \\.`}
            />
          ) : null}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {t`In a pattern, # is a digit, A a letter from A to Z, * either, \\ makes the next sign itself, and every other sign is itself. Checked on every change, wherever it comes from; values already in the table stay until they are changed.`}
      </p>
    </div>
  );
}

/** How a day is written and where, and the earliest and latest it takes. */
export function DateSettings({ draft, set, problems }: SettingsProps) {
  const { t } = useLingui();
  const instant = draft.fieldType === "datetime";
  const empty = instant
    ? t`Write an instant with its zone, as 2026-01-01T00:00:00Z, or leave it empty.`
    : t`Write a day as YYYY-MM-DD, or leave it empty.`;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <Label htmlFor="date-format">{t`Date format`}</Label>
        <Select
          id="date-format"
          value={draft.dateFormat}
          onChange={(event) => set({ dateFormat: event.target.value })}
        >
          <option value="eu">{t`European (31/12/2026)`}</option>
          <option value="us">{t`US (12/31/2026)`}</option>
          <option value="iso">ISO (2026-12-31)</option>
          <option value="long">{t`Long (December 31, 2026)`}</option>
          <option value="relative">{t`Relative (in 3 days)`}</option>
        </Select>
      </div>
      {draft.fieldType === "date" ? null : (
        <div className="flex flex-col gap-1">
          <Label htmlFor="date-zone">{t`Time zone`}</Label>
          <Select
            id="date-zone"
            value={draft.dateZone}
            aria-describedby="date-zone-help"
            onChange={(event) => set({ dateZone: event.target.value })}
          >
            <option value="">{t`Each reader's own`}</option>
            {timeZonesWith(draft.dateZone).map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </Select>
          <p id="date-zone-help" className="text-xs text-muted-foreground">
            {t`With a time zone, everyone sees, types, filters and groups its dates and times there. Choosing one changes no value.`}
          </p>
        </div>
      )}
      {instant || draft.fieldType === "date" ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor={DRAFT_SPOT_CONTROLS.dateMin}>{t`Earliest`}</Label>
              <Input
                id={DRAFT_SPOT_CONTROLS.dateMin}
                type={instant ? "text" : "date"}
                placeholder={instant ? "2026-01-01T00:00:00Z" : undefined}
                value={draft.dateMin}
                onChange={(event) => set({ dateMin: event.target.value })}
                {...missingProps(
                  DRAFT_SPOT_CONTROLS.dateMin,
                  problems?.has("dateMin") === true,
                )}
              />
              {problems?.has("dateMin") ? (
                <Missing control={DRAFT_SPOT_CONTROLS.dateMin} text={empty} />
              ) : null}
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor={DRAFT_SPOT_CONTROLS.dateMax}>{t`Latest`}</Label>
              <Input
                id={DRAFT_SPOT_CONTROLS.dateMax}
                type={instant ? "text" : "date"}
                placeholder={instant ? "2026-12-31T23:59:59Z" : undefined}
                value={draft.dateMax}
                onChange={(event) => set({ dateMax: event.target.value })}
                {...missingProps(
                  DRAFT_SPOT_CONTROLS.dateMax,
                  problems?.has("dateMax") === true,
                )}
              />
              {problems?.has("dateMax") ? (
                <Missing
                  control={DRAFT_SPOT_CONTROLS.dateMax}
                  text={
                    typedWhen(draft.dateMax, instant ? "datetime" : "date") ===
                    undefined
                      ? empty
                      : t`The latest is before the earliest.`
                  }
                />
              ) : null}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {t`Both included. Checked on every change, wherever it comes from; values already in the table stay until they are changed.`}
          </p>
        </>
      ) : null}
    </div>
  );
}

/**
 * What a "Last modified" or a "Last modified by" follows (ADR 0274): the
 * whole row, or the last change of the fields ticked. `untold`: it follows
 * some, and none that whoever opens the dialog may be told of.
 */
export function FollowedSettings({
  draft,
  set,
  columns,
  untold,
}: SettingsProps & { columns: readonly CatalogColumn[]; untold: boolean }) {
  const { t } = useLingui();
  const offered = columns.filter((column) => isFollowable(column.fieldType));
  // Deleted for good, or in the trash with the table they link to.
  const gone = draft.watch.filter(
    (name) => !columns.some((column) => column.name === name),
  );
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-2 border-0 p-0"
      aria-describedby="followed-hint"
    >
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{t`Fields followed`}</legend>
      <div className="flex max-h-48 flex-col gap-2 overflow-y-auto">
        {offered.map(({ name, label }) => (
          <label key={name} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={draft.watch.includes(name)}
              onChange={(event) =>
                set({
                  watch: event.target.checked
                    ? [...draft.watch, name]
                    : draft.watch.filter((item) => item !== name),
                })
              }
            />
            <span className="min-w-0 break-words">{label}</span>
          </label>
        ))}
        {gone.map((name) => (
          <label key={name} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked
              onChange={() =>
                set({ watch: draft.watch.filter((item) => item !== name) })
              }
            />
            <span className="min-w-0 text-muted-foreground">{t`Deleted field`}</span>
          </label>
        ))}
      </div>
      <p id="followed-hint" className="text-xs text-muted-foreground">
        {draft.watch.length > 0
          ? t`Tells the last change of the fields ticked, from now on. A row keeps nothing until one of them changes.`
          : untold
            ? t`It follows fields hidden from you, and goes on following them.`
            : t`With nothing ticked, it tells the last change of any field of the row.`}
      </p>
    </fieldset>
  );
}

/** A score: out of how many, drawn with which symbol, in which colour. */
export function RatingSettings({ draft, set }: SettingsProps) {
  const { t } = useLingui();
  return (
    <div className="grid grid-cols-3 gap-2">
      <div className="flex flex-col gap-1">
        <Label htmlFor="rating-max">{t`Maximum rating`}</Label>
        <Select
          id="rating-max"
          value={draft.ratingMax}
          onChange={(event) => set({ ratingMax: event.target.value })}
        >
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="rating-icon">{t`Icon`}</Label>
        <Select
          id="rating-icon"
          value={draft.ratingIcon}
          onChange={(event) => set({ ratingIcon: event.target.value })}
        >
          {RATING_ICONS.map((value) => (
            <option key={value} value={value}>
              {value === "star"
                ? t`Star`
                : value === "heart"
                  ? t`Heart`
                  : value === "thumb"
                    ? t`Thumb`
                    : value === "flag"
                      ? t`Flag`
                      : t`Fire`}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="rating-color">{t`Colour`}</Label>
        <Select
          id="rating-color"
          value={draft.ratingColor}
          onChange={(event) => set({ ratingColor: event.target.value })}
        >
          <option value="">{t`Default`}</option>
          {OPTION_COLORS.map((color) => (
            <option key={color} value={color}>
              {t(OPTION_COLOR_NAMES[color])}
            </option>
          ))}
        </Select>
      </div>
    </div>
  );
}

/** How a length of time is written. */
export function DurationSettings({ draft, set }: SettingsProps) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor="duration-format">{t`Format`}</Label>
      <Select
        id="duration-format"
        value={draft.durationFormat}
        onChange={(event) => set({ durationFormat: event.target.value })}
      >
        <option value="h:mm">h:mm</option>
        <option value="h:mm:ss">h:mm:ss</option>
        <option value="d h:mm">d h:mm</option>
      </Select>
    </div>
  );
}

/** One person or several, told or not when they are assigned. */
export function PeopleSettings({ draft, set }: SettingsProps) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={draft.multiple}
          onChange={(event) => set({ multiple: event.target.checked })}
        />
        {t`Allow several people`}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={draft.notify}
          onChange={(event) => set({ notify: event.target.checked })}
        />
        {t`Notify people when they are assigned`}
      </label>
    </div>
  );
}

/** The kinds of file a field takes: any while none is ticked. */
export function FilesSettings({ draft, set }: SettingsProps) {
  const { t } = useLingui();
  return (
    <fieldset
      className="flex flex-col gap-2 border-0 p-0"
      aria-describedby="files-taken-hint"
    >
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{t`Files taken`}</legend>
      <div className="grid grid-cols-2 gap-2">
        {FILE_KINDS.map((kind) => (
          <label key={kind} className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={draft.accepts.includes(kind)}
              onChange={(event) =>
                set({
                  accepts: FILE_KINDS.filter((item) =>
                    item === kind
                      ? event.target.checked
                      : draft.accepts.includes(item),
                  ),
                })
              }
            />
            {t(FILE_KIND_NAMES[kind])}
          </label>
        ))}
      </div>
      <p id="files-taken-hint" className="text-xs text-muted-foreground">
        {draft.accepts.length === 0
          ? t`With nothing ticked, the field takes every file.`
          : t`A PDF and a PNG, JPEG, GIF or WebP image are told by what the file holds, everything else by the end of its name. Files already in the table stay.`}
      </p>
    </fieldset>
  );
}

/** What a new row takes in this field when nobody says anything (ADR 0254). */
export function DefaultSettings({ draft, set, problems }: SettingsProps) {
  const { t } = useLingui();
  const problem = useNumberProblem(draft);
  const id = DRAFT_SPOT_CONTROLS.defaultValue;
  const { fieldType } = draft;
  const wrong = problems?.has("defaultValue") === true;
  const shared = {
    id,
    value: draft.defaultValue,
    onChange: (event: { target: { value: string } }) =>
      set({ defaultValue: event.target.value }),
  };
  const choices =
    fieldType === "boolean"
      ? [{ value: "true", label: t`Ticked` }]
      : fieldType === "date"
        ? [{ value: "today", label: t`The day the row is added` }]
        : fieldType === "datetime"
          ? [{ value: "now", label: t`The moment the row is added` }]
          : fieldType === "user"
            ? [{ value: "me", label: t`Whoever adds the row` }]
            : draft.options
                .filter((option) => option.id && option.name.trim())
                .map(({ id: value, name }) => ({ value, label: name.trim() }));
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{t`Default value`}</Label>
      {fieldType === "long_text" ? (
        <Textarea className="min-h-14" maxLength={4_000} {...shared} />
      ) : fieldType === "text" || fieldType === "number" ? (
        <Input
          {...shared}
          {...(fieldType === "number"
            ? { inputMode: "decimal" as const }
            : { maxLength: 4_000 })}
          placeholder={t({ message: "None", context: "value" })}
          {...missingProps(id, wrong)}
        />
      ) : (
        <Select {...shared}>
          <option value="">
            {fieldType === "boolean"
              ? t`Not ticked`
              : t({ message: "None", context: "value" })}
          </option>
          {choices.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      )}
      {wrong ? (
        <Missing
          control={id}
          text={
            fieldType === "number"
              ? problem(
                  t`Default value`,
                  draft.defaultValue,
                  t`Write a number the field takes, or leave it empty.`,
                )
              : t`This text does not follow the field’s own rules.`
          }
        />
      ) : null}
      <p className="text-xs text-muted-foreground">
        {t`Given to a new row when nothing else is said. Rows already in the table do not change.`}
      </p>
    </div>
  );
}

/**
 * A button: what it says, its colour, what a press does, on which rows of its
 * table (`columns`), and what it asks first.
 */
export function ButtonSettings({
  draft,
  set,
  problems,
  columns,
  untold,
}: SettingsProps & {
  columns: readonly CatalogColumn[];
  /** It has a condition already, on what is kept from whoever reads this. */
  untold: boolean;
}) {
  const { t } = useLingui();
  const { people } = useTable();
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor="button-label">{t`Button text`}</Label>
          <Input
            id="button-label"
            maxLength={40}
            value={draft.buttonLabel}
            onChange={(event) => set({ buttonLabel: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label>{t`Colour`}</Label>
          <div className="flex h-9 items-center">
            <OptionColorButton
              label={t`Colour of the button`}
              value={draft.buttonColor}
              onChange={(buttonColor) => set({ buttonColor })}
            />
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="button-action">{t`Action`}</Label>
        <Select
          id="button-action"
          value={draft.buttonAction}
          onChange={(event) =>
            set({
              buttonAction:
                event.target.value === "run_automation"
                  ? "run_automation"
                  : "open_url",
            })
          }
        >
          <option value="open_url">{t`Open a URL`}</option>
          <option value="run_automation">{t`Run an automation`}</option>
        </Select>
      </div>
      {draft.buttonAction === "open_url" ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="button-url">{t`URL`}</Label>
          <Input
            id={DRAFT_SPOT_CONTROLS.buttonUrl}
            placeholder="https://example.com/client/{{record_id}}"
            {...missingProps(
              DRAFT_SPOT_CONTROLS.buttonUrl,
              problems?.has("buttonUrl") === true,
            )}
            value={draft.buttonUrl}
            onChange={(event) => set({ buttonUrl: event.target.value })}
          />
          {problems?.has("buttonUrl") ? (
            <Missing
              control={DRAFT_SPOT_CONTROLS.buttonUrl}
              text={t`Give the address the button opens.`}
            />
          ) : null}
          <p className="text-xs text-muted-foreground">
            {t`Insert a value with ${{ field: `{{${t`field_name`}}}` }} or ${{ id: "{{record_id}}" }}. Only http and https links open.`}
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t`Then create an automation triggered by this button, from the view menu.`}
        </p>
      )}
      <div
        role="group"
        aria-labelledby="button-when"
        aria-describedby="button-when-hint"
        className="flex flex-col gap-1"
      >
        <span
          id="button-when"
          className="text-xs font-medium text-muted-foreground"
        >
          {t`Acts only on the rows that match`}
        </span>
        {untold ? null : (
          <div className="rounded-md border border-border p-2">
            <FilterBuilder
              group={draft.buttonWhen}
              columns={columns}
              people={people}
              onChange={(buttonWhen) => set({ buttonWhen })}
            />
          </div>
        )}
        <p id="button-when-hint" className="text-xs text-muted-foreground">
          {untold
            ? t`This button acts under a condition on what is kept from you: someone it is not kept from changes it.`
            : t`Without a condition, it acts on every row. Where it does not act, it is greyed, and says why when it is pressed.`}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="button-confirm">{t`Question asked first`}</Label>
        <Input
          id="button-confirm"
          aria-describedby="button-confirm-hint"
          maxLength={BUTTON_CONFIRM_CHARS}
          placeholder={t`Send the contract to the client?`}
          value={draft.buttonConfirm}
          onChange={(event) => set({ buttonConfirm: event.target.value })}
        />
        <p id="button-confirm-hint" className="text-xs text-muted-foreground">
          {t`Left empty, the button acts as soon as it is pressed.`}
        </p>
      </div>
    </div>
  );
}
