import {
  canBeRequired,
  canBeUnique,
  checkFormulaTyped,
  DESCRIPTION_CHARS,
  FIELD_LABEL_CHARS,
  type FieldType,
  followsFields,
  isPrimaryType,
  isWritableType,
  sameDocument,
  isListType,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  cn,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  Input,
  Label,
  Textarea,
} from "@tableurdb/ui";
import { ph, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useLocale } from "../../lib/i18n";
import { useTrackJob } from "../../lib/jobs";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import { Unheard } from "../../lib/unheard";
import { useLatest } from "../../lib/use-latest";
import { Earlier } from "../history/earlier";
import { CODE_FIELD_TYPES } from "./field-appearance";
import {
  conversionAsksFirst,
  conversionTimeZone,
  convertsValues,
  DEFAULTED_TYPES,
  defaultForType,
  DRAFT_SPOT_CONTROLS,
  draftOf,
  draftOver,
  draftProblems,
  type FieldDraft,
  type FieldEditorTarget,
  fieldRequest,
  listToFill,
  nextMain,
  optionsNamed,
  readsAs,
  SIDE_TYPES,
  typesOffered,
  withProposed,
} from "./field-draft";
import { formulaScope, FormulaSettings } from "./field-formula-settings";
import { LookupSettings, NewLinkSettings } from "./field-link-settings";
import {
  ButtonSettings,
  CheckboxSettings,
  CodeSettings,
  DateSettings,
  DefaultSettings,
  DurationSettings,
  FilesSettings,
  FollowedSettings,
  LongTextSettings,
  Missing,
  missingProps,
  NumberSettings,
  TextRulesSettings,
  type OptionsProposal,
  OptionsSettings,
  PeopleSettings,
  RatingSettings,
} from "./field-settings";
import { FieldTypePicker } from "./field-type-picker";
import { LinkSelectionEditor } from "./link-selection";
import { SavedMeanwhile, useAsking } from "../shell/dialogs";
import { NO_PEOPLE } from "../../lib/people";

export type { FieldEditorTarget } from "./field-draft";

/** What the dialog was opened on: a field, or none, and what it shows of it. */
type Opened = { column: CatalogColumn | null; draft: FieldDraft };

/** The types whose day is written in a format the field chooses. */
const DATED = new Set([
  "date",
  "datetime",
  "created_time",
  "last_modified_time",
]);

/** A value of a conversion's example, as the dialog writes it. */
function sampleText(value: unknown, empty: string): string {
  if (value === null || value === undefined) return empty;
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * The dialog that makes a field or changes one: its name and type, the
 * settings of that type, and what holds for any type (unique, primary,
 * required, a reason for every change, a description). What it holds
 * while open is a draft (`field-draft`), which also says what saving it
 * asks of the server.
 */
export function FieldEditor({
  open,
  onOpenChange,
  target,
  table,
  tables,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: FieldEditorTarget;
  table: CatalogTable;
  tables: readonly CatalogTable[];
  /** Asks to delete the field: a phone draws no header with its menu. */
  onDelete: (column: CatalogColumn) => void;
}) {
  const { t } = useLingui();
  const { refusal, busy, ask } = useAsking();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const { locale } = useLocale();
  const isNew = target.mode === "create";
  // The field as the dialog was given it: what is saved takes its place.
  const [opened, setOpened] = useState((): Opened => {
    const column = target.mode === "edit" ? target.column : null;
    const starts = target.mode === "create" ? target.fieldType : undefined;
    return { column, draft: draftOf(column, table, tables, locale, starts) };
  });
  const editing = opened.column;
  const [draft, setDraft] = useState(opened.draft);
  const latest = useLatest(draft);
  const [unheard] = useState(() => new Unheard<FieldDraft>());
  const set = (change: Partial<FieldDraft>) =>
    setDraft((current) => ({ ...current, ...change }));
  const { fieldType } = draft;
  // A client's table: its columns are the client's; TableurDB adds
  // computed fields always, and storage fields when enrichable.
  const external = table.external !== null;
  const enrichable = table.external?.enrichable === true;
  const enrichmentBlocked = table.external?.enrichmentBlocked ?? null;
  const enrichmentMode = table.external?.enrichment ?? null;
  // A client's table says itself what it requires.
  const requirable = canBeRequired(fieldType as FieldType) && !external;
  // Kept in TableurDB's database (ADR 0046): no row label can read it.
  const keptApart = isNew
    ? external &&
      enrichmentMode === "control_plane" &&
      SIDE_TYPES.has(fieldType)
    : editing?.controlPlane === true;
  const linkTarget = editing?.relation
    ? tables.find((item) => item.id === editing.relation?.targetTableId)
    : undefined;
  const track = useTrackJob();
  const [conversion, setConversion] = useState<
    | (RouterOutputs["catalog"]["previewConversion"] & { fieldType: string })
    | null
  >(null);
  // A conversion preview holds for the type it was computed for only.
  const preview = conversion?.fieldType === fieldType ? conversion : null;
  // A primary field of a type that cannot name the rows leaves that to another.
  const handsOnTo =
    editing && !isPrimaryType(fieldType as FieldType)
      ? nextMain(table, editing)
      : undefined;
  const scope = formulaScope(table, tables, editing?.name);
  // The server would refuse it: a formula that does not parse or type is not sent.
  const formulaBlocked =
    fieldType === "formula" &&
    (!draft.formula.trim() ||
      checkFormulaTyped(draft.formula, scope.refs, scope.typeContext) !== null);
  // The options read from the field's values, for the person to trim.
  const [proposed, setProposed] = useState<FieldDraft["options"] | null>(null);
  const [proposal, setProposal] = useState<OptionsProposal>("none");
  const typesChosen = useRef(0);
  // Once a save was refused here, each part still missing says so.
  const [tried, setTried] = useState(false);
  const problems = new Set(tried ? draftProblems(draft, isNew) : []);
  const settings = { draft, set, problems };

  /**
   * Takes the type chosen. A field that becomes a list starts with the
   * options its values make, unless some were named already.
   */
  async function chooseType(next: string) {
    typesChosen.current += 1;
    const chosen = typesChosen.current;
    const list = listToFill(draft, editing, next, proposed);
    set({
      fieldType: next,
      defaultValue: defaultForType(draft, opened.draft, next),
      ...(list ? { options: [] } : {}),
    });
    setProposal(list ? "reading" : "none");
    if (!list || !editing) return;
    let read: RouterOutputs["catalog"]["conversionOptions"];
    try {
      read = await trpc.catalog.conversionOptions.query({
        tableId: table.id,
        name: editing.name,
        fieldType: list,
      });
    } catch {
      // The options are named by hand, as for a new field.
      if (typesChosen.current === chosen) setProposal("none");
      return;
    }
    // Another type was chosen meanwhile.
    if (typesChosen.current !== chosen) return;
    const options = optionsNamed(read.names);
    setDraft((current) => withProposed(current, options));
    setProposed(options);
    setProposal(
      read.tooMany ? "tooMany" : options.length > 0 ? "read" : "none",
    );
  }

  /**
   * Whether a change of type must be confirmed first: it would lose or
   * rewrite values, reads days in a zone, runs in the background, or stops
   * something that depends on the field. The dialog says which.
   */
  async function asksFirst(
    name: string,
    next: string,
    config: Record<string, unknown> | undefined,
    timeZone: string,
  ): Promise<boolean> {
    const result = await trpc.catalog.previewConversion.query({
      tableId: table.id,
      name,
      fieldType: next as never,
      config,
      timeZone,
    });
    if (!conversionAsksFirst(result) && !handsOnTo) return false;
    setConversion({ ...result, fieldType: next });
    return true;
  }

  /** The field as it now is, whoever changed it; undefined once it is gone. */
  async function readNow() {
    const bases = await queryClient.query({
      ...api.catalog.list.queryOptions(),
      staleTime: 0,
    });
    const held = bases.flatMap((base) => base.tables);
    const now = held.find((item) => item.id === table.id);
    const column = now?.columns.find((item) => item.id === editing?.id);
    return now && column
      ? { column, draft: draftOf(column, now, held, draft.locale) }
      : undefined;
  }

  /** Goes on from the field as it now is, with what was typed or without. */
  function openOn(now: Opened, typed?: FieldDraft) {
    setOpened(now);
    setDraft(typed ?? now.draft);
    setConversion(null);
  }

  /**
   * What was typed, over what the dialog was opened on or, where someone else
   * saved the field since and `over` says so, over what they left. Saved here
   * before with no answer, it is one's own: the next goes over it unasked.
   */
  async function onto(over: boolean): Promise<Opened & { typed: FieldDraft }> {
    if (!editing) return { ...opened, typed: draft };
    const own = await unheard.made(
      editing.id,
      readNow,
      (sent, now) => now !== undefined && readsAs(sent, now.column, table),
    );
    const was = own?.changes.at(-1) ?? opened.draft;
    const now = own?.now ?? (over ? await readNow() : undefined);
    if (!now) return { ...opened, typed: latest.current };
    const typed = draftOver(latest.current, was, now.draft);
    openOn(now, typed);
    return { ...now, typed };
  }

  /**
   * What the server would refuse without saying which part is said here,
   * under that part, which takes the keyboard.
   */
  function lacks(held: FieldDraft): boolean {
    const missing = draftProblems(held, isNew)[0];
    if (!missing) return false;
    setTried(true);
    document.getElementById(DRAFT_SPOT_CONTROLS[missing])?.focus();
    return true;
  }

  async function send(over = false) {
    const { column, typed } = await onto(over);
    refusal.clear();
    if (lacks(typed)) return;
    // What a conversion would do was said of the field the dialog had then.
    const said = preview !== null && column === editing;
    const converted =
      column && convertsValues(typed, column) && !said
        ? column.name
        : undefined;
    const request = fieldRequest(
      typed,
      column ? { mode: "edit", column } : target,
      table,
    );
    const timeZone = conversionTimeZone(column);
    const toConfirm =
      converted !== undefined && request.call === "updateColumn"
        ? { name: converted, config: request.input.config }
        : null;
    if (toConfirm) {
      const confirmFirst = await asksFirst(
        toConfirm.name,
        typed.fieldType,
        toConfirm.config,
        timeZone,
      );
      if (confirmFirst) return;
    }
    let primary: string | undefined;
    switch (request.call) {
      case "addRelation":
        await trpc.catalog.addRelation.mutate(request.input);
        break;
      case "addLookup":
        await trpc.catalog.addLookup.mutate(request.input);
        break;
      case "addRollup":
        await trpc.catalog.addRollup.mutate(request.input);
        break;
      case "addColumn": {
        const created = await trpc.catalog.addColumn.mutate(request.input);
        if (request.makePrimary) primary = created.name;
        break;
      }
      case "updateColumn": {
        const { jobId } = await unheard.send(column?.id ?? "", typed, () =>
          trpc.catalog.updateColumn.mutate({ ...request.input, timeZone }),
        );
        // A large table: the field changes when its job ends.
        if (jobId) {
          void track(jobId, {
            label: t`Converting ${{ field: typed.label.trim() }}`,
            onDone: () => ({ message: t`Field converted` }),
          });
          onOpenChange(false);
          return;
        }
        if (request.makePrimary) primary = request.input.name;
        break;
      }
    }
    if (primary !== undefined) {
      await trpc.catalog.setPrimaryColumn.mutate({
        tableId: table.id,
        name: primary,
      });
    }
    await queryClient.invalidateQueries({
      queryKey: api.catalog.list.queryKey(),
    });
    onOpenChange(false);
  }

  /** Shows the field as it now is, or closes where it is gone. */
  async function readTheirs() {
    const now = await readNow();
    refusal.clear();
    if (now) openOn(now);
    else onOpenChange(false);
  }

  /**
   * An earlier version was put back from here, or was not as the field had
   * changed: what was typed goes on what it now is.
   */
  async function readPutBack() {
    const now = await readNow();
    if (now) openOn(now, draftOver(latest.current, opened.draft, now.draft));
  }

  function save() {
    if (lacks(draft)) return;
    // A formula that does not parse or type says why under it, as it is
    // typed: the keyboard goes back there.
    if (formulaBlocked) {
      document.getElementById(DRAFT_SPOT_CONTROLS.formula)?.focus();
      return;
    }
    void ask(send);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={isNew ? t`New field` : t`Edit field`} wide>
        <DialogDraft changed={!sameDocument(draft, opened.draft)} />
        <div className="flex flex-col gap-3">
          {isNew && external && table.external?.hosted ? (
            <p
              role="status"
              className="rounded-md border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground"
            >
              {t`This table was created in the external source. The field is a column of that table, and the values you type are written there.`}
            </p>
          ) : null}
          {isNew && external && !enrichable ? (
            <p
              role="status"
              className="rounded-md border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground"
            >
              {enrichmentBlocked === "synced"
                ? t`This table is a synced copy: only formulas, lookups, rollups, and buttons can be added. Storage fields need a live table.`
                : enrichmentBlocked === "no_key"
                  ? t`This table has no primary key: only formulas, lookups, rollups, and buttons can be added. Storage fields need a key so rows can be matched.`
                  : t`Only formulas, lookups, rollups, and buttons can be added on this table.`}
            </p>
          ) : null}
          {isNew &&
          external &&
          enrichable &&
          enrichmentMode === "control_plane" ? (
            <p
              role="status"
              className="rounded-md border border-border bg-muted/50 px-3 py-2 text-sm text-muted-foreground"
            >
              {t`This source has no side schema: the field is kept in TableurDB. A view filters on it by value or emptiness; it cannot sort or group, and formulas, automations, and rules do not read it. Fields added once an administrator names a side schema sort and group.`}
            </p>
          ) : null}
          {/* Two columns from a tablet up, so the dialog holds on one
              screen: the field and its type's settings, then its rules
              and what it was. A formula keeps the width for its editor. */}
          <div
            className={cn(
              "grid gap-x-6 gap-y-3",
              fieldType !== "formula" && "md:grid-cols-2",
            )}
          >
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-col gap-1">
                <Label
                  htmlFor={DRAFT_SPOT_CONTROLS.label}
                >{t`Field name`}</Label>
                <Input
                  id={DRAFT_SPOT_CONTROLS.label}
                  autoFocus
                  maxLength={FIELD_LABEL_CHARS}
                  value={draft.label}
                  onChange={(event) => set({ label: event.target.value })}
                  {...missingProps(
                    DRAFT_SPOT_CONTROLS.label,
                    problems.has("label"),
                  )}
                />
                {problems.has("label") ? (
                  <Missing
                    control={DRAFT_SPOT_CONTROLS.label}
                    text={
                      draft.label.trim()
                        ? t`A field's name holds no brace: formulas name a field between them.`
                        : t`Name the field.`
                    }
                  />
                ) : null}
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="field-type">{t`Type`}</Label>
                <FieldTypePicker
                  id="field-type"
                  value={fieldType}
                  types={typesOffered(editing, table)}
                  onChange={(next) => void chooseType(next)}
                />
              </div>

              {isListType(fieldType) ? (
                <OptionsSettings {...settings} proposal={proposal} />
              ) : null}
              {CODE_FIELD_TYPES.has(fieldType) ? (
                <CodeSettings {...settings} />
              ) : null}
              {fieldType === "long_text" ? (
                <LongTextSettings {...settings} />
              ) : null}
              {fieldType === "boolean" ? (
                <CheckboxSettings {...settings} />
              ) : null}
              {fieldType === "text" ? (
                <TextRulesSettings {...settings} />
              ) : null}
              {fieldType === "number" ? <NumberSettings {...settings} /> : null}
              {DATED.has(fieldType) ? <DateSettings {...settings} /> : null}
              {followsFields(fieldType as FieldType) ? (
                <FollowedSettings
                  {...settings}
                  columns={table.columns}
                  untold={
                    editing?.fieldType === fieldType &&
                    Array.isArray(editing.config.watch) &&
                    editing.config.watch.length === 0
                  }
                />
              ) : null}
              {fieldType === "rating" ? <RatingSettings {...settings} /> : null}
              {fieldType === "duration" ? (
                <DurationSettings {...settings} />
              ) : null}
              {fieldType === "user" ? <PeopleSettings {...settings} /> : null}
              {fieldType === "attachment" ? (
                <FilesSettings {...settings} />
              ) : null}
              {fieldType === "button" ? (
                <ButtonSettings
                  {...settings}
                  columns={table.columns}
                  untold={editing?.conditionUntold === true}
                />
              ) : null}
              {fieldType === "link" && isNew ? (
                <NewLinkSettings {...settings} table={table} tables={tables} />
              ) : null}
              {fieldType === "link" && !isNew && linkTarget ? (
                <LinkSelectionEditor
                  value={draft.selection}
                  onChange={(selection) => set({ selection })}
                  target={linkTarget}
                  people={NO_PEOPLE}
                />
              ) : null}
              {fieldType === "lookup" || fieldType === "rollup" ? (
                <LookupSettings
                  {...settings}
                  table={table}
                  tables={tables}
                  isNew={isNew}
                />
              ) : null}
              {fieldType === "formula" ? (
                <FormulaSettings
                  {...settings}
                  table={table}
                  editing={editing}
                  scope={scope}
                />
              ) : null}
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              {canBeUnique(fieldType as FieldType) && !external ? (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={draft.unique}
                    onChange={(event) => set({ unique: event.target.checked })}
                  />
                  {t`Unique values`}
                </label>
              ) : null}
              {isPrimaryType(fieldType as FieldType) && !keptApart ? (
                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={draft.primary}
                      disabled={Boolean(editing?.isPrimary)}
                      onChange={(event) =>
                        set({ primary: event.target.checked })
                      }
                    />
                    {t`Primary field`}
                  </label>
                  {editing?.isPrimary ? (
                    <p className="text-xs text-muted-foreground">
                      {t`Every table needs a primary field. Choose another field to change it.`}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {requirable ? (
                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={draft.required}
                      onChange={(event) =>
                        set({ required: event.target.checked })
                      }
                    />
                    {t`Require a value in every row`}
                  </label>
                  {draft.required && !editing?.required ? (
                    <p className="text-xs text-muted-foreground">
                      {t`Rows already empty here stay so until someone changes this field.`}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {DEFAULTED_TYPES.has(fieldType) && !external ? (
                <DefaultSettings {...settings} />
              ) : null}
              {fieldType === "formula" && !external ? (
                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={draft.check}
                      onChange={(event) => set({ check: event.target.checked })}
                    />
                    {t`Refuse a row where this reads false`}
                  </label>
                  {draft.check ? (
                    <p className="text-xs text-muted-foreground">
                      {t`A row added or changed is refused when this formula reads false, and not when it reads nothing. It reads fields the row stores, not a link nor today’s date. Rows already there stay until one of those fields is changed.`}
                    </p>
                  ) : null}
                </div>
              ) : null}
              {isWritableType(fieldType as FieldType) ? (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={draft.requireReason}
                    onChange={(event) =>
                      set({ requireReason: event.target.checked })
                    }
                  />
                  {t`Require a reason for every change`}
                </label>
              ) : null}
              <div className="flex flex-col gap-1">
                <Label htmlFor="field-description">{t`Description`}</Label>
                <Textarea
                  id="field-description"
                  className="min-h-14"
                  maxLength={DESCRIPTION_CHARS}
                  value={draft.description}
                  onChange={(event) => set({ description: event.target.value })}
                />
              </div>
            </div>
          </div>
          {preview ? (
            <div
              role="alert"
              className="flex flex-col gap-1 rounded-md border border-danger/40 bg-danger/10 p-2 text-sm"
            >
              {preview.lost > 0 ? (
                <p>
                  {plural(
                    { lost: preview.lost },
                    {
                      one: `# value out of ${ph({ total: preview.total })} cannot be converted and will be cleared. Save anyway?`,
                      other: `# values out of ${ph({ total: preview.total })} cannot be converted and will be cleared. Save anyway?`,
                    },
                  )}
                </p>
              ) : null}
              {preview.rewritten > 0 ? (
                <p>
                  {plural(
                    { rewritten: preview.rewritten },
                    {
                      one: "# value will be written differently.",
                      other: "# values will be written differently.",
                    },
                  )}
                </p>
              ) : null}
              {handsOnTo ? (
                <p>{t`“${ph({ name: handsOnTo.label })}” becomes the primary field.`}</p>
              ) : null}
              {preview.sampled ? (
                <p>{t`Counted on the first ${ph({ total: preview.total })} values: the table holds more.`}</p>
              ) : null}
              {preview.timeZone ? (
                <p>{t`Days are read in this time zone: ${ph({ zone: preview.timeZone })}.`}</p>
              ) : null}
              {preview.background ? (
                <p>{t`This table is large: it is converted in the background, and stays read-only until that ends.`}</p>
              ) : null}
              {preview.views.length > 0 ? (
                <p>{t`The filter of these views will no longer apply, and they will show no rows until it is corrected: ${ph({ views: preview.views.map((view) => view.name).join(", ") })}.`}</p>
              ) : null}
              {preview.fields.length > 0 ? (
                <p>{t`These fields will stop computing: ${ph({ fields: preview.fields.map((item) => item.label).join(", ") })}.`}</p>
              ) : null}
              {preview.fieldsElsewhere > 0 ? (
                <p>
                  {plural(
                    { elsewhere: preview.fieldsElsewhere },
                    {
                      one: "# field in a table you cannot read will stop computing.",
                      other:
                        "# fields in tables you cannot read will stop computing.",
                    },
                  )}
                </p>
              ) : null}
              {preview.samples.length > 0 ? (
                <ul className="text-xs">
                  {preview.samples.map((sample, index) => (
                    <li key={index} className="break-words">
                      {sampleText(sample.before, t`empty`)} →{" "}
                      {sampleText(sample.after, t`empty`)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <SavedMeanwhile
            refusal={refusal}
            busy={busy}
            onMine={() => ask(() => send(true))}
            onTheirs={() => ask(readTheirs)}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              {t`Cancel`}
            </Button>
            <Button disabled={busy} onClick={save}>
              {preview ? t`Convert` : isNew ? t`Create field` : t`Save`}
            </Button>
          </DialogFooter>
          {editing ? (
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate text-xs text-muted-foreground">
                {t`API key: ${ph({ name: editing.name })}`}
              </p>
              <Button
                size="xs"
                variant="ghost"
                className="shrink-0 text-danger"
                disabled={busy}
                onClick={() => onDelete(editing)}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                {t`Delete field`}
              </Button>
            </div>
          ) : null}
          {/* Last: it comes once it is read, and would move the buttons. */}
          {editing ? (
            <Earlier
              kind="column"
              id={editing.id}
              tableId={table.id}
              seen={() => ({
                label: editing.label,
                description: editing.description,
                config: editing.config,
                requireReason: editing.requireReason,
                required: editing.required,
                isUnique: editing.isUnique,
              })}
              onReverted={() => ask(readPutBack)}
              onStale={() => ask(readPutBack)}
            />
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
