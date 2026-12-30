import {
  ANSWER_ID_KEY,
  cellText,
  mustBeAnswered,
  type FilterGroup,
  formWindowNeverOpens,
  heldConditionFields,
  isReplyAddress,
  MAX_FORM_ANSWERS,
  misplacedConditionFields,
  visibleFormFields,
  withRequiredFormFields,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  cn,
  DatePicker,
  Dialog,
  DialogContent,
  entityHeading,
  Input,
  Label,
  partHeading,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Textarea,
} from "@tableurdb/ui";
import {
  ChevronDown,
  ChevronUp,
  Filter,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode, type SubmitEvent } from "react";
import { useNarrowScreen } from "../../lib/narrow-screen";
import { formRedirectAfterSubmit } from "./form-redirect";
import { keysOffered, numbersNamed, replyFor } from "./form-reply";
import { TemplateKeys } from "./template-keys";
import { sendFile, tableFileUrl } from "../../lib/send-file";
import {
  dateFieldLocale,
  editZone,
  fromDateValue,
  startingPoint,
  toDateValue,
} from "../../lib/dates";
import { intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useSession } from "../../lib/session";
import { useLeaveGuard } from "../shell/leave-guard";
import { countConditions, FilterBuilder } from "../table/filter-builder";
import { toast } from "sonner";
import { trpc, useTRPC } from "../../lib/trpc";
import type { CatalogColumn, RowItem, ViewConfig } from "../../lib/types";
import { useWeekStart } from "../../lib/week";
import { editingOf, type Editing } from "../fields/field-editing";
import { isEditableColumn } from "../grid/grid-clipboard";
import { wholeNumberIn } from "../grid/whole-number";
import { useTable } from "../table/table-context";
import { formPrefill } from "./form-prefill";
import type { ViewProps } from "./view-common";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { AnswerFields, AnswerSaved } from "./answer-fields";
import { DRAFT_DAYS, TAB_DRAFT_MINUTES } from "../public/form-draft";
import { FORM_TIME_ZONE } from "./form-answers";
import { fieldsRead } from "../table/filter-values";
import { isOwnLink } from "../table/new-row-fields";
import { useTableLinks } from "../table/table-links";
import { useAnswers } from "./use-answers";
import type { People } from "../../lib/people";

/** A form as its view keeps it, and one of the fields it asks. */
export type FormConfig = NonNullable<ViewConfig["form"]>;
type FormFieldConfig = NonNullable<FormConfig["fields"]>[number];

/** What a form asks: what a person types, picks, ticks, or sends. */
const ANSWERED: ReadonlySet<Editing["by"]> = new Set([
  "typing",
  "date",
  "rating",
  "options",
  "checkbox",
  "people",
  "files",
]);

const isAnswered = (fieldType: string) => ANSWERED.has(editingOf(fieldType).by);

const isAskableLink = (column: CatalogColumn) =>
  isOwnLink(column) && column.insertable && !column.error;

export function FormView(props: ViewProps & { viewId?: string }) {
  const { t } = useLingui();
  const table = useTable();
  const canDesign = props.canDesign === true;
  const form = props.config.form ?? {};
  // A link is asked where the form lists it, and nowhere else: whoever
  // answers reads the names of the rows it offers (ADR 0262).
  const candidates = props.allColumns.filter(
    (column) =>
      (isEditableColumn(column) && isAnswered(column.fieldType)) ||
      isAskableLink(column),
  );
  // A field the table requires is on the form, required, unconditioned,
  // unless it takes a value by itself.
  const fields: FormFieldConfig[] = withRequiredFormFields(
    form.fields,
    candidates.filter((column) => !isOwnLink(column)).map(({ name }) => name),
    candidates.filter(mustBeAnswered).map((column) => column.name),
  );
  // A link may fill fields of the form (`?prefill_<field>=`), and hide
  // the ones it fills (`?hide_<field>=true`); they are still sent.
  const [prefill] = useState(() =>
    formPrefill(
      window.location.search,
      fields.flatMap(
        (field) =>
          candidates.find((column) => column.name === field.column) ?? [],
      ),
    ),
  );
  const answers = useAnswers({
    given: prefill.values,
    hidden: prefill.hidden,
    locale: table.locale,
  });
  const links = useTableLinks();
  const session = useSession();
  const me = session.data?.id;
  const weekStart = useWeekStart();
  const read = useMemo(() => fieldsRead(props.allColumns), [props.allColumns]);
  // Fields hidden by their condition are not shown, required, or sent.
  const visible = new Set(
    visibleFormFields(fields, answers.values, {
      ...read,
      weekStart,
      timeZone: FORM_TIME_ZONE,
      ...(me ? { me } : {}),
    }),
  );
  const shown = fields
    .filter((field) => visible.has(field.column))
    .flatMap((field) => {
      const column = candidates.find((item) => item.name === field.column);
      return column
        ? [
            {
              column,
              label: field.label || column.label,
              description: field.description || column.description,
              required: field.required === true,
            },
          ]
        : [];
    });
  const misplaced = misplacedConditionFields(fields);
  const held = heldConditionFields(fields);
  // What the form says of the answer it just took, until another is begun.
  const [done, setDone] = useState<{ message: string | undefined }>();
  const [busy, setBusy] = useState(false);
  // An answer begun and not sent: leaving the form asks first.
  const leave = useLeaveGuard(!done && answers.changed);
  // What is wrong with the address typed, said under it.
  const [badRedirect, setBadRedirect] = useState<string>();
  const patchForm = (next: Partial<FormConfig>) =>
    props.onPatch({ form: { ...form, ...next } });
  // On a phone the fields are set over the form, from a button above it.
  const narrow = useNarrowScreen();
  const [fieldsOpen, setFieldsOpen] = useState(false);

  /** What the table gave the row, where the form's texts put it in. */
  async function givenOf(id: string): Promise<Record<string, string>> {
    const given: Record<string, string> = { [ANSWER_ID_KEY]: id };
    const numbers = numbersNamed(form, props.allColumns);
    if (numbers.length === 0) return given;
    // The row is written: a number that cannot be read is left out.
    const read = await trpc.rows.get
      .query({ tableId: table.table.id, rowIds: [id] })
      .catch(() => ({ rows: [] }));
    for (const name of numbers) {
      given[name] = cellText(read.rows[0]?.[name as keyof RowItem]);
    }
    return given;
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    // A field the link fills and hides is not drawn: it is said apart.
    const out = answers.read(shown, (text) => toast.error(text));
    if (!out) return;
    setBusy(true);
    try {
      const id = await props.onCreate(out);
      if (id) {
        const reply = replyFor(
          form,
          shown.map(({ column }) => column),
          out,
          await givenOf(id),
          table.locale,
        );
        leave.release();
        if (formRedirectAfterSubmit(reply.address)) return;
        leave.hold();
        setDone({ message: reply.message });
        answers.clear();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
      {leave.guard}
      {/* A form its reader may not answer holds nothing to focus: it takes the
          keyboard itself, to be scrolled. */}
      <div
        className="min-h-0 flex-1 overflow-y-auto bg-muted/40 p-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring max-md:p-3"
        {...(props.canEdit
          ? {}
          : { role: "region", "aria-label": t`Form`, tabIndex: 0 })}
      >
        {canDesign && narrow ? (
          <div className="mx-auto mb-3 flex max-w-xl justify-end">
            <Button
              size="sm"
              variant="outline"
              aria-haspopup="dialog"
              onClick={() => setFieldsOpen(true)}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              {t`Form fields`}
            </Button>
          </div>
        ) : null}
        <div className="mx-auto max-w-xl rounded-sm border border-border bg-card p-6 max-md:p-4">
          {canDesign ? (
            <input
              aria-label={t`Form title`}
              className="w-full rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring bg-transparent text-title font-semibold"
              maxLength={200}
              defaultValue={form.title ?? ""}
              placeholder={t`Form title`}
              onBlur={(event) =>
                event.target.value !== (form.title ?? "") &&
                patchForm({ title: event.target.value || undefined })
              }
            />
          ) : (
            <h2 className={entityHeading()}>{form.title}</h2>
          )}
          {canDesign ? (
            <textarea
              aria-label={t`Form description`}
              className="mt-2 w-full resize-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring bg-transparent text-sm text-muted-foreground"
              maxLength={4_000}
              defaultValue={form.description ?? ""}
              placeholder={t`Description (optional)`}
              onBlur={(event) =>
                event.target.value !== (form.description ?? "") &&
                patchForm({ description: event.target.value || undefined })
              }
            />
          ) : form.description ? (
            <p className="mt-2 text-sm text-muted-foreground">
              {form.description}
            </p>
          ) : null}
          {done ? (
            <AnswerSaved
              form={form}
              message={done.message}
              className="mt-6 py-6"
              onAnother={() => setDone(undefined)}
            />
          ) : (
            <form
              className="mt-6 flex flex-col gap-4"
              noValidate
              onSubmit={submit}
            >
              {!props.canEdit ? (
                <p className="text-sm text-muted-foreground" role="status">
                  {t`Your role does not let you add a row from this form.`}
                </p>
              ) : null}
              <fieldset
                disabled={!props.canEdit}
                className="flex min-w-0 flex-col gap-4 border-0 p-0"
              >
                <AnswerFields
                  asked={shown.filter(
                    ({ column }) => !prefill.hidden.has(column.name),
                  )}
                  answers={answers}
                  people={table.people}
                  peopleFailed={table.peopleFailed}
                  disabled={!props.canEdit}
                  labelClassName="text-sm text-foreground"
                  links={links}
                  send={(field, file) =>
                    sendFile(tableFileUrl(table.table.id, field.name), file)
                  }
                />
                <Button
                  type="submit"
                  disabled={busy || answers.sending || !props.canEdit}
                  className="self-start"
                >
                  {form.submitLabel || t`Submit`}
                </Button>
              </fieldset>
            </form>
          )}
        </div>
      </div>
      {canDesign ? (
        <FormFieldsPanel
          narrow={narrow}
          open={fieldsOpen}
          onOpenChange={setFieldsOpen}
        >
          <ul className="flex flex-col gap-2">
            {[
              ...fields.flatMap((item) => {
                const column = candidates.find(
                  (candidate) => candidate.name === item.column,
                );
                return column ? [column] : [];
              }),
              ...candidates.filter(
                (column) => !fields.some((item) => item.column === column.name),
              ),
            ].map((column) => {
              const field = fields.find((item) => item.column === column.name);
              const included = Boolean(field) && !field?.hidden;
              // The table requires it: the form cannot leave it out.
              const byTable = mustBeAnswered(column);
              // A condition reads the fields placed before this one.
              const place = fields.findIndex(
                (item) => item.column === column.name,
              );
              const earlier = fields
                .slice(0, place < 0 ? fields.length : place)
                .filter((item) => !item.hidden)
                .flatMap((item) => {
                  const found = candidates.find(
                    (candidate) => candidate.name === item.column,
                  );
                  return found && !isOwnLink(found) ? [found] : [];
                });
              const update = (next: Partial<FormFieldConfig>) => {
                const base = fields.some((item) => item.column === column.name)
                  ? fields
                  : [...fields, { column: column.name, hidden: true }];
                patchForm({
                  fields: base.map((item) =>
                    item.column === column.name ? { ...item, ...next } : item,
                  ),
                });
              };
              const move = (delta: number) => {
                if (place < 0) return;
                const target = place + delta;
                if (target < 0 || target >= fields.length) return;
                const next = [...fields];
                const [item] = next.splice(place, 1);
                if (!item) return;
                next.splice(target, 0, item);
                patchForm({ fields: next });
              };
              return (
                <li
                  key={column.name}
                  className="flex flex-col gap-1 rounded-md border border-unseen px-0.5 py-0.5 text-sm hover:border-border"
                >
                  <div className="flex items-center gap-2">
                    <Checkbox
                      checked={included}
                      disabled={byTable}
                      aria-label={t`Include ${{ field: column.label }}`}
                      onChange={(event) =>
                        update({ hidden: !event.target.checked })
                      }
                    />
                    <span className="min-w-0 flex-1 break-words">
                      {column.label}
                    </span>
                    {place >= 0 ? (
                      <span className="flex items-center">
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6"
                          disabled={place === 0}
                          aria-label={t`Move ${{ field: column.label }} up`}
                          onClick={() => move(-1)}
                        >
                          <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-6 w-6"
                          disabled={place >= fields.length - 1}
                          aria-label={t`Move ${{ field: column.label }} down`}
                          onClick={() => move(1)}
                        >
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      </span>
                    ) : null}
                  </div>
                  {included ? (
                    <div className="ml-6 flex flex-col gap-1">
                      <div className="flex min-h-6 items-center justify-between gap-2">
                        <label className="flex items-center gap-1 text-xs text-muted-foreground">
                          <Checkbox
                            checked={field?.required === true}
                            disabled={byTable}
                            onChange={(event) =>
                              update({ required: event.target.checked })
                            }
                          />
                          {t`Required`}
                        </label>
                        {!byTable &&
                        (earlier.length > 0 || held.has(column.name)) ? (
                          <DisplayCondition
                            label={column.label}
                            showIf={field?.showIf}
                            columns={earlier}
                            people={table.people}
                            onChange={(showIf) => update({ showIf })}
                          />
                        ) : null}
                      </div>
                      <Input
                        aria-label={t`Label for ${{ field: column.label }}`}
                        className="h-7 text-xs"
                        maxLength={200}
                        defaultValue={field?.label ?? ""}
                        placeholder={column.label}
                        onBlur={(event) => {
                          const value = event.target.value.trim();
                          if (value === (field?.label ?? "")) return;
                          update({ label: value || undefined });
                        }}
                      />
                      <Textarea
                        aria-label={t`Description for ${{ field: column.label }}`}
                        className="min-h-12 text-xs"
                        maxLength={1_000}
                        defaultValue={field?.description ?? ""}
                        placeholder={t`Description (optional)`}
                        onBlur={(event) => {
                          const value = event.target.value.trim();
                          if (value === (field?.description ?? "")) return;
                          update({ description: value || undefined });
                        }}
                      />
                      {isOwnLink(column) ? (
                        <p className="text-xs text-muted-foreground">
                          {t`Whoever opens the form's link can search the names of the rows this field offers.`}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {misplaced.has(column.name) ? (
                    <p className="w-full text-xs text-danger">
                      {t`Its condition reads a field placed after it, or left out of the form: that part is ignored.`}
                    </p>
                  ) : null}
                  {held.has(column.name) ? (
                    <p className="w-full text-xs text-danger">
                      {t`Its condition reads a field that was deleted: it is hidden until its condition is set again.`}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <div className="mt-4 flex flex-col gap-2">
            <Label htmlFor="form-submit-label">{t`Submit button label`}</Label>
            <Input
              id="form-submit-label"
              maxLength={60}
              defaultValue={form.submitLabel ?? ""}
              placeholder={t`Submit`}
              onBlur={(event) =>
                event.target.value !== (form.submitLabel ?? "") &&
                patchForm({ submitLabel: event.target.value || undefined })
              }
            />
            <Label htmlFor="form-success">{t`Message after submit`}</Label>
            <Textarea
              id="form-success"
              className="min-h-14"
              maxLength={1_000}
              aria-describedby="form-reply-keys"
              defaultValue={form.successMessage ?? ""}
              onBlur={(event) =>
                event.target.value !== (form.successMessage ?? "") &&
                patchForm({ successMessage: event.target.value || undefined })
              }
            />
            <Label htmlFor="form-redirect">{t`Redirect after submit`}</Label>
            <Input
              id="form-redirect"
              type="url"
              inputMode="url"
              placeholder="https://"
              maxLength={2_000}
              aria-invalid={badRedirect !== undefined}
              aria-describedby={
                badRedirect
                  ? "form-redirect-bad form-reply-keys"
                  : "form-reply-keys"
              }
              defaultValue={form.redirectUrl ?? ""}
              onBlur={(event) => {
                // Kept in its field until it is one: sent as it is, the
                // server refuses it, and with it all that is set after.
                const address = event.target.value.trim();
                const bad = address !== "" && !isReplyAddress(address);
                setBadRedirect(
                  !bad
                    ? undefined
                    : /^https:\/\/[^/?#]*\{\{/i.test(address)
                      ? t`Write the site's name itself: an answer fills only what follows it.`
                      : t`Give an address that starts with https://.`,
                );
                if (!bad && address !== (form.redirectUrl ?? "")) {
                  patchForm({ redirectUrl: address || undefined });
                }
              }}
            />
            {badRedirect ? (
              <p id="form-redirect-bad" className="text-xs text-danger">
                {badRedirect}
              </p>
            ) : null}
            <p id="form-reply-keys" className="text-xs text-muted-foreground">
              {t`The message and the address may hold what the answer brings:`}{" "}
              <TemplateKeys
                names={keysOffered(
                  props.allColumns,
                  fields.flatMap(
                    ({ column, hidden }) =>
                      (hidden !== true &&
                        candidates.find(({ name }) => name === column)) ||
                      [],
                  ),
                )}
              />
            </p>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={form.allowAnother !== false}
                onChange={(event) =>
                  patchForm({ allowAnother: event.target.checked })
                }
              />
              {t`Offer to submit another response`}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                className="shrink-0"
                checked={form.keepOnDevice === true}
                aria-describedby="form-keep-on-device"
                onChange={(event) =>
                  patchForm({ keepOnDevice: event.target.checked || undefined })
                }
              />
              {t`Keep an answer begun on the visitor's device`}
            </label>
            <p
              id="form-keep-on-device"
              className="text-xs text-muted-foreground"
            >
              {t`It comes back there for ${{ days: DRAFT_DAYS }} days, or until it is sent. Leave it off where several people share a device: without it, the answer comes back in the visitor's tab alone, for ${{ minutes: TAB_DRAFT_MINUTES }} minutes.`}
            </p>
            <p className="text-xs text-muted-foreground">
              {t`A link can fill fields: add ?prefill_field_name=value to its address, and &hide_field_name=true to hide a filled field.`}
            </p>
            <FormWindowSetting form={form} onPatch={patchForm} />
            {props.viewId ? (
              <FormPlacesSetting
                viewId={props.viewId}
                form={form}
                onPatch={patchForm}
              />
            ) : null}
          </div>
        </FormFieldsPanel>
      ) : null}
    </div>
  );
}

/**
 * When a field of the form shows: set in a panel, and kept when it closes,
 * once, rather than at each letter of a value.
 */
function DisplayCondition(props: {
  label: string;
  showIf: FilterGroup | undefined;
  columns: readonly CatalogColumn[];
  people: People;
  onChange: (showIf: FilterGroup | undefined) => void;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<FilterGroup | null>(null);
  const count = countConditions(props.showIf);
  return (
    <Popover
      open={draft !== null}
      onOpenChange={(open) => {
        if (open) {
          setDraft(props.showIf ?? { conjunction: "and", conditions: [] });
          return;
        }
        setDraft(null);
        const next = draft && draft.conditions.length > 0 ? draft : undefined;
        if (JSON.stringify(next) !== JSON.stringify(props.showIf)) {
          props.onChange(next);
        }
      }}
    >
      <PopoverTrigger>
        <Button
          size="icon"
          variant={count > 0 ? "outline" : "ghost"}
          className="h-6 w-6"
          aria-label={
            count > 0
              ? t`Display condition of ${{ field: props.label }}: ${{ count }}`
              : t`Show ${{ field: props.label }} on a condition`
          }
        >
          <Filter className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[36rem] max-w-[95vw]">
        <p className="mb-2 text-xs text-muted-foreground">
          {t`Show “${{ field: props.label }}” only when earlier answers match:`}
        </p>
        {draft ? (
          <FilterBuilder
            group={draft}
            columns={props.columns}
            people={props.people}
            onChange={setDraft}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * When the form's public link takes answers: from an instant, until
 * another, or both; empty, at any time. Set in the reader's own zone,
 * kept as instants. The people of the base are not held to it: they add
 * rows whenever they may.
 */
function FormWindowSetting({
  form,
  onPatch,
}: {
  form: FormConfig;
  onPatch: (next: Partial<FormConfig>) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const zone = editZone({});
  const field = (key: "openFrom" | "openUntil", label: string) => (
    <div className="flex flex-col gap-1">
      <Label id={`form-${key}-label`}>{label}</Label>
      <div className="flex items-center gap-1">
        <DatePicker
          aria-labelledby={`form-${key}-label`}
          value={toDateValue(form[key], true, zone)}
          onChange={(next) =>
            onPatch({ [key]: fromDateValue(next, true) ?? undefined })
          }
          granularity="minute"
          hideTimeZone
          placeholderValue={startingPoint(zone)}
          locale={dateFieldLocale(locale)}
        />
        {form[key] ? (
          <Button
            size="icon"
            variant="ghost"
            aria-label={t`Clear: ${{ name: label }}`}
            onClick={() => onPatch({ [key]: undefined })}
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        ) : null}
      </div>
    </div>
  );
  const inverted = formWindowNeverOpens(form);
  return (
    <>
      {field("openFrom", t`Its link takes answers from`)}
      {field("openUntil", t`Its link takes answers until`)}
      <p
        className={cn(
          "text-xs",
          inverted ? "text-danger" : "text-muted-foreground",
        )}
      >
        {inverted
          ? t`The form closes before it opens: its link takes no answer.`
          : t`Empty, the link takes answers at any time. The people of the base add rows whenever they may.`}
      </p>
    </>
  );
}

/**
 * How many answers the form's links take, and whether each person gives one
 * (ADR 0291). What they have taken is said beside it: a row deleted since
 * gives its place back.
 */
function FormPlacesSetting({
  viewId,
  form,
  onPatch,
}: {
  viewId: string;
  form: FormConfig;
  onPatch: (next: Partial<FormConfig>) => void;
}) {
  const { t, i18n } = useLingui();
  const api = useTRPC();
  const [bad, setBad] = useState(false);
  const taken = useQuery(api.catalog.formAnswers.queryOptions({ viewId }));
  const count = taken.data?.taken;
  return (
    <>
      <Label
        htmlFor="form-max-answers"
        className="mt-1"
      >{t`Answers its links take at most`}</Label>
      <Input
        id="form-max-answers"
        inputMode="numeric"
        placeholder={t`No limit`}
        defaultValue={form.maxAnswers ?? ""}
        aria-invalid={bad}
        aria-describedby="form-max-answers-said"
        onBlur={(event) => {
          const typed = event.target.value.trim();
          const most = wholeNumberIn(typed, 1, MAX_FORM_ANSWERS);
          // Kept in its field until it is one, as an address is.
          setBad(typed !== "" && most === null);
          if (typed !== "" && most === null) return;
          const next = most ?? undefined;
          if (next !== form.maxAnswers) onPatch({ maxAnswers: next });
        }}
      />
      <p
        id="form-max-answers-said"
        className={cn("text-xs", bad ? "text-danger" : "text-muted-foreground")}
      >
        {bad
          ? t`Write a whole number, from 1 to ${{ most: MAX_FORM_ANSWERS.toLocaleString(intlLocale(i18n.locale)) }}.`
          : count === undefined
            ? t`The link then says that the form has all the answers it takes.`
            : plural(count, {
                one: "# answer taken so far. A row deleted gives its place back.",
                other:
                  "# answers taken so far. A row deleted gives its place back.",
              })}
      </p>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          className="shrink-0"
          checked={form.oncePerPerson === true}
          aria-describedby="form-once-said"
          onChange={(event) =>
            onPatch({ oncePerPerson: event.target.checked || undefined })
          }
        />
        {t`One answer from each person`}
      </label>
      <p id="form-once-said" className="text-xs text-muted-foreground">
        {t`Its links then ask to sign in, which is how a person is known. The people of the base add rows here as they may.`}
      </p>
    </>
  );
}

/**
 * Where a form's builder sets its fields and what it says once sent:
 * beside the form, or, on a phone, over the whole screen, opened from a
 * button above the form.
 */
function FormFieldsPanel(props: {
  narrow: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const { t } = useLingui();
  if (props.narrow) {
    return (
      <Dialog open={props.open} onOpenChange={props.onOpenChange}>
        <DialogContent savedAsLeft title={t`Form fields`} fullOnPhone>
          {props.children}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <aside className="w-72 shrink-0 overflow-y-auto border-l border-border bg-card p-4">
      <h3 className={partHeading("mb-2")}>{t`Form fields`}</h3>
      {props.children}
    </aside>
  );
}
