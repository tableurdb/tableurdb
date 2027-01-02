import {
  type AclRule,
  filterGap,
  type FilterGroup,
  ownValue,
  roleGrants,
  rowError,
  rowHidden,
} from "@tableurdb/core";
import {
  Button,
  Loading,
  Select,
  SkeletonRows,
  SkeletonText,
  TableScroll,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, Shield } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { formatNumber } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { Wholes } from "../../lib/unheard";
import { CellValueView } from "../fields/cell-value";
import { ConfirmDialog, Refused } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { SavedHere, useSaving } from "../shell/save-state";
import { LoadFailed } from "../shell/load-failed";
import { conditionFields, FilterBuilder } from "../table/filter-builder";
import { useRoleLabel } from "./role-label";
import {
  narrowable,
  ruleOf,
  ruleSubjects,
  ruleToSave,
  sameRule,
  storedAccess,
  storedFieldRows,
  subjectInput,
  subjectKey,
  subjectShown,
  type FieldAccess,
  type RuleSubject,
} from "./table-rules";
import type { People } from "../../lib/people";

/** Who reaches the table, as `catalog.tableAccess` lists them. */
type Reach = RouterOutputs["catalog"]["tableAccess"];

/** What was changed for one person or group and is not saved yet. */
type Draft = {
  /** The rule these changes were begun on. */
  opened?: AclRule;
  rowFilter?: FilterGroup | null;
  access?: Record<string, FieldAccess>;
  /** The rows each field holds on, when not every row of the rule's. */
  fieldRows?: Record<string, FilterGroup | null>;
  /** Null: every shared view. */
  viewIds?: readonly string[] | null;
};

type Drafts = Readonly<Record<string, Draft>>;

/** The drafts left once one is saved, or its rule taken off. */
function withoutDraft(drafts: Drafts, key: string): Drafts {
  return Object.fromEntries(
    Object.entries(drafts).filter(([of]) => of !== key),
  );
}

/** A rule as a request carries it. */
const asSent = ({ rowFilter, columns, viewIds }: AclRule) => ({
  rowFilter,
  columns: [...columns],
  viewIds: viewIds && [...viewIds],
});

/** Rows of the table a preview shows. */
const PREVIEW_ROWS = 5;

/**
 * One person's or one group's permissions on a table: the rows they see,
 * what they may do with each field, and, for a person, a look at the
 * table as they read it. Whoever manages the table has none to set: they
 * read and change everything.
 */
export function TableRulesPanel(props: {
  baseId: string;
  tableId: string;
  /** The table's name: a base's settings hold a panel for each table. */
  tableName: string;
  columns: readonly CatalogColumn[];
  /** Everyone with a role on the table, and the groups given one there. */
  reach: Reach;
  people: People;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const saving = useSaving();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const rules = useQuery(
    api.catalog.tableAcl.queryOptions({ tableId: props.tableId }),
  );
  const listed = useQuery(
    api.catalog.views.queryOptions({ tableId: props.tableId }),
  );
  // What a rule may name as the reader's own (ADR 0142).
  const attributes = useQuery(api.catalog.personAttributes.queryOptions());
  // Left out until read: an attribute not read yet is not one removed.
  const ruleAttributes = attributes.data ?? {};
  const subjects = ruleSubjects(props.reach.people, props.reach.groups);
  const [chosen, setChosen] = useState("");
  const key = subjectShown(subjects, chosen);
  const subject = subjects.find((item) => item.key === key);
  // What is set and not saved, for each person or group: choosing another
  // to look at loses none of it, and leaving the page asks first.
  const [drafts, setDrafts] = useState<Drafts>({});
  // A rule is saved whole, in place of the one its changes were begun on.
  const [wholes] = useState(() => new Wholes<AclRule>(sameRule));
  // What was last asked: what is done again over someone else's.
  const [clearing, setClearing] = useState(false);
  const unsaved = Object.keys(drafts);
  const leave = useLeaveGuard(unsaved.length > 0);
  const [viewing, setViewing] = useState(false);
  // Giving a role table by table is asked first: nobody undoes it alone.
  const [splitting, setSplitting] = useState(false);
  const userId = subject?.kind === "person" ? subject.userId : "";
  // The table as the person shown reads it, once it is asked for.
  const preview = useQuery({
    ...api.catalog.viewAs.queryOptions({
      tableId: props.tableId,
      userId,
      limit: PREVIEW_ROWS,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    enabled: viewing && userId !== "",
  });

  // Nobody to narrow here yet: the section's own words say how one comes
  // to be, once for every table.
  if (!subject) return null;

  const groups = subjects.filter((item) => item.kind === "group");
  const stored = ruleOf(rules.data?.rules ?? [], key);
  const own = ownValue(drafts, key) ?? null;
  const access =
    own?.access ??
    storedAccess(
      stored,
      props.columns.map((column) => column.name),
    );
  const rowFilter =
    own?.rowFilter !== undefined ? own.rowFilter : stored.rowFilter;
  const viewIds = own?.viewIds !== undefined ? own.viewIds : stored.viewIds;
  // A form takes rows and shows none: nobody is limited to one.
  const shared = (listed.data?.views ?? []).filter(
    (view) => !view.personal && view.viewType !== "form",
  );
  const fieldRows: Record<string, FilterGroup | null> =
    own?.fieldRows ?? storedFieldRows(stored);
  const edit = (patch: Draft) =>
    setDrafts((current) => ({
      ...current,
      [key]: { opened: stored, ...own, ...patch },
    }));
  const waiting = subjects.filter(
    (item) => item.key !== key && unsaved.includes(item.key),
  );
  const name = subject.displayName;
  const isGroup = subject.kind === "group";

  const asked = api.catalog.tableAcl.queryOptions({ tableId: props.tableId });

  /**
   * Reads the rules again. What was changed is settled; what was changed
   * since it was sent stays, on the rule as it now is.
   */
  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: asked.queryKey }),
      queryClient.invalidateQueries({
        queryKey: api.catalog.viewAs.pathKey(),
      }),
    ]);
    const now = queryClient.getQueryData(asked.queryKey)?.rules ?? [];
    setDrafts((current) => {
      const since = ownValue(current, key);
      return since && since !== own
        ? { ...current, [key]: { ...since, opened: ruleOf(now, key) } }
        : withoutDraft(current, key);
    });
  }

  const labelOf = (name: string) =>
    props.columns.find((column) => column.name === name)?.label ?? name;

  const readNow = async () => {
    const now = await queryClient.query({ ...asked, staleTime: 0 });
    return ruleOf(now.rules, key);
  };

  /** Writes their rule in place of the one this page was given. */
  async function replace(
    target: RuleSubject,
    rule: AclRule,
    over: boolean,
    write: (opened: { opened?: ReturnType<typeof asSent> }) => Promise<unknown>,
  ) {
    await wholes.save(key, {
      opened: own?.opened ?? stored,
      sent: rule,
      read: readNow,
      write: (opened) => write(over ? {} : { opened: asSent(opened) }),
    });
    // Told at once: the next change is made on it, whatever the read below
    // answers.
    const saved = { ...subjectInput(target), ...asSent(rule) };
    queryClient.setQueryData(asked.queryKey, (held) => ({
      rules: [
        ...(held?.rules ?? []).filter((one) => subjectKey(one) !== key),
        saved,
      ],
    }));
    await refresh();
  }

  /** Saves it, over what someone else saved meanwhile when `over` says so. */
  async function save(target: RuleSubject, over = false) {
    setClearing(false);
    await saving.save(key, async () => {
      const gap = rowFilter ? filterGap(rowFilter) : null;
      if (gap) {
        const field = gap.kind === "blank" ? labelOf(gap.column) : "";
        throw new Refused(
          gap.kind === "empty"
            ? t`Add a condition on the rows ${{ name: target.displayName }} sees, or choose Every row.`
            : t`The condition on ${{ field }} has no value yet: give it one, or remove it.`,
        );
      }
      // A field's own rows hold to the same: each condition whole.
      for (const [column, rows] of Object.entries(fieldRows)) {
        const fieldGap =
          rows && ownValue(access, column) !== "hide" ? filterGap(rows) : null;
        if (!fieldGap) continue;
        const field = labelOf(column);
        const on = fieldGap.kind === "blank" ? labelOf(fieldGap.column) : "";
        throw new Refused(
          fieldGap.kind === "empty"
            ? t`Add a condition on the rows where ${{ field }} is given, or choose On every row.`
            : t`The condition on ${{ field: on }} has no value yet: give it one, or remove it.`,
        );
      }
      const rule = { ...ruleToSave(access, rowFilter, fieldRows), viewIds };
      await replace(target, rule, over, (opened) =>
        trpc.catalog.setTableAcl.mutate({
          tableId: props.tableId,
          ...subjectInput(target),
          ...asSent(rule),
          ...opened,
        }),
      );
    });
  }

  /**
   * Their own role on the base, given table by table so a rule may narrow
   * it, once confirmed: a refusal is said in the dialog that asked.
   */
  async function split() {
    await trpc.catalog.splitBaseRole.mutate({
      baseId: props.baseId,
      userId,
    });
    setSplitting(false);
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: api.catalog.tableAccess.pathKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: api.catalog.members.pathKey(),
      }),
    ]);
    await refresh();
  }

  async function clear(target: RuleSubject, over = false) {
    setClearing(true);
    await saving.save(key, () =>
      replace(target, ruleOf([], key), over, (opened) =>
        trpc.catalog.clearTableAcl.mutate({
          tableId: props.tableId,
          ...subjectInput(target),
          ...opened,
        }),
      ),
    );
  }

  const choice = (item: RuleSubject) => (
    <option key={item.key} value={item.key}>
      {item.displayName}
    </option>
  );

  return (
    <section
      aria-label={t`Permissions on ${{ table: props.tableName }}`}
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
    >
      {leave.guard}
      <div className="flex flex-wrap items-center gap-2">
        <Shield className="h-4 w-4 text-muted-foreground" aria-hidden />
        <span className="text-sm font-medium">{t`Permissions of`}</span>
        <Select
          aria-label={t`Whose permissions are set`}
          className="w-72 max-w-full"
          value={key}
          onChange={(event) => {
            setChosen(event.target.value);
            setViewing(false);
          }}
        >
          {groups.length === 0 ? (
            subjects.map(choice)
          ) : (
            <>
              <optgroup label={t`People`}>
                {subjects.filter((item) => item.kind === "person").map(choice)}
              </optgroup>
              <optgroup label={t`Groups`}>{groups.map(choice)}</optgroup>
            </>
          )}
        </Select>
        {isGroup ? null : (
          <Button
            size="xs"
            variant="outline"
            className="ml-auto"
            aria-expanded={viewing}
            onClick={() => setViewing(true)}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden />
            {t`View as`}
          </Button>
        )}
      </div>
      {waiting.length > 0 ? (
        <p role="status" className="text-xs text-warning">
          {t`Not saved yet: ${{ people: waiting.map((item) => item.displayName).join(", ") }}`}
        </p>
      ) : null}
      {rules.isLoading ? (
        <Loading>
          <SkeletonRows />
        </Loading>
      ) : null}
      {[rules, attributes].some((read) => read.isError && !read.data) ? (
        <LoadFailed error={rules.error ?? attributes.error} part />
      ) : null}

      {/* Not before the rules are read: the editor showed every field as
          read and write meanwhile, and could save that over them. */}
      {!rules.data ? null : narrowable(subject) ? (
        <>
          {isGroup ? (
            <p className="text-xs text-muted-foreground">
              {t`These permissions bind each member of the group who holds nothing more on this table. A role of their own, or another group's, adds to them. To see the table as one of them reads it, choose them under People.`}
            </p>
          ) : null}
          {roleGrants(subject.tableRole, "schema.manage") ? (
            <p className="text-xs text-muted-foreground">
              {isGroup
                ? t`This group's role lets its members change the fields of this table: not while a rule keeps rows, fields or views of it from them.`
                : t`${{ name }}'s role lets them change the fields of this table: not while a rule keeps rows, fields or views of it from them.`}
            </p>
          ) : null}
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t`Views`}
              </span>
              <Select
                aria-label={t`Views this member may open`}
                className="h-8 w-64"
                value={viewIds === null ? "all" : "some"}
                onChange={(event) =>
                  edit({
                    viewIds:
                      event.target.value === "all"
                        ? null
                        : shared.map((view) => view.id),
                  })
                }
              >
                <option value="all">{t`Every shared view`}</option>
                <option value="some">{t`Only these views`}</option>
              </Select>
            </div>
            {viewIds === null ? null : (
              <div className="flex flex-col gap-1">
                {shared.map((view) => (
                  <label
                    key={view.id}
                    className="flex items-center gap-2 text-sm"
                  >
                    <input
                      type="checkbox"
                      className="h-6 w-6"
                      checked={viewIds.includes(view.id)}
                      onChange={(event) =>
                        edit({
                          viewIds: event.target.checked
                            ? [...viewIds, view.id]
                            : viewIds.filter((id) => id !== view.id),
                        })
                      }
                    />
                    {view.name}
                  </label>
                ))}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t`Rows`}
              </span>
              <Select
                aria-label={
                  isGroup
                    ? t`Rows the members of ${{ name }} see`
                    : t`Rows this member sees`
                }
                className="h-8 w-64"
                value={rowFilter === null ? "all" : "some"}
                onChange={(event) =>
                  edit({
                    rowFilter:
                      event.target.value === "all"
                        ? null
                        : { conjunction: "and", conditions: [] },
                  })
                }
              >
                <option value="all">{t`Every row`}</option>
                <option value="some">{t`Only the rows that match`}</option>
              </Select>
            </div>
            {rowFilter === null ? null : (
              <>
                <FilterBuilder
                  group={rowFilter}
                  columns={conditionFields(props.columns)}
                  people={props.people}
                  {...ruleAttributes}
                  onChange={(group) => edit({ rowFilter: group })}
                />
                <p className="text-xs text-muted-foreground">
                  {isGroup
                    ? t`A row that does not match is hidden from them in every view, export, and answer of the API. “Me”, in a collaborator field, keeps each member to their own rows.`
                    : t`A row that does not match is hidden from this member in every view, export, and answer of the API. “Me”, in a collaborator field, keeps each person to their own rows.`}
                </p>
              </>
            )}
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">
              {t`Fields`}
            </span>
            <ul className="divide-y divide-border text-sm">
              {props.columns.map((column) => {
                const given = ownValue(access, column.name) ?? "write";
                const rows =
                  given === "hide"
                    ? null
                    : (ownValue(fieldRows, column.name) ?? null);
                return (
                  <li key={column.name} className="flex flex-col gap-2 py-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">
                        {column.label}
                      </span>
                      <Select
                        aria-label={
                          isGroup
                            ? t`What the members of ${{ name }} may do with ${{ field: column.label }}`
                            : t`What this member may do with ${{ field: column.label }}`
                        }
                        className="h-8 w-44"
                        value={given}
                        onChange={(event) =>
                          edit({
                            access: {
                              ...access,
                              [column.name]: event.target.value as FieldAccess,
                            },
                          })
                        }
                      >
                        <option value="write">{t`Read and write`}</option>
                        <option value="read">{t`Read only`}</option>
                        <option value="hide">{t`Hidden`}</option>
                      </Select>
                      {given === "hide" ? null : (
                        <Select
                          aria-label={t`Rows on which ${{ field: column.label }} is given`}
                          className="h-8 w-64"
                          value={rows === null ? "all" : "some"}
                          onChange={(event) =>
                            edit({
                              fieldRows: {
                                ...fieldRows,
                                [column.name]:
                                  event.target.value === "all"
                                    ? null
                                    : { conjunction: "and", conditions: [] },
                              },
                            })
                          }
                        >
                          <option value="all">{t`On every row`}</option>
                          <option value="some">{t`On the rows that match`}</option>
                        </Select>
                      )}
                    </div>
                    {rows === null ? null : (
                      <div className="flex flex-col gap-1 pl-4">
                        <FilterBuilder
                          group={rows}
                          columns={conditionFields(props.columns)}
                          people={props.people}
                          {...ruleAttributes}
                          onChange={(group) =>
                            edit({
                              fieldRows: { ...fieldRows, [column.name]: group },
                            })
                          }
                        />
                        <p className="text-xs text-muted-foreground">
                          {t`On another row, ${{ field: column.label }} is hidden from them, as a hidden field is.`}
                        </p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void save(subject)}>
              {t`Save`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void clear(subject)}
            >
              {t`Clear restrictions`}
            </Button>
            <SavedHere
              saving={saving}
              at={key}
              whole={{
                onMine: () => (clearing ? clear : save)(subject, true),
                onTheirs: () => readNow().then(refresh),
              }}
            />
          </div>
        </>
      ) : (
        <div className="flex flex-col items-start gap-2 text-sm">
          <Unnarrowed
            subject={subject}
            splitting={splitting}
            onSplitting={setSplitting}
            onSplit={split}
          />
        </div>
      )}

      {viewing && !isGroup ? (
        <MemberPreview
          columns={props.columns}
          people={props.people}
          loading={preview.isLoading}
          failure={preview.error ? errorText(preview.error) : null}
          seen={preview.data}
          unsaved={own !== null}
          onClose={() => setViewing(false)}
        />
      ) : null}
    </section>
  );
}

/**
 * Why a rule cannot narrow this person or group here, and for someone
 * whose own role on the base gives the table whole, the way out.
 */
function Unnarrowed(props: {
  subject: RuleSubject;
  splitting: boolean;
  onSplitting: (open: boolean) => void;
  onSplit: () => Promise<void>;
}) {
  const { t } = useLingui();
  const { subject } = props;
  const name = subject.displayName;
  if (subject.kind === "group") {
    return (
      <p className="text-muted-foreground">
        {t`The group ${{ name }} also holds a role on the base, which gives this table whole: a rule cannot narrow it. Remove the group's role on the base to narrow it here.`}
      </p>
    );
  }
  if (subject.baseOwn) {
    return (
      <>
        <p className="text-muted-foreground">
          {t`${{ name }} reaches this table through their role on the base, which gives it whole. To narrow what they see here, give them that role on each table of the base instead.`}
        </p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => props.onSplitting(true)}
        >
          {t`Give the role table by table`}
        </Button>
        <ConfirmDialog
          open={props.splitting}
          onOpenChange={props.onSplitting}
          title={t`Give ${{ name }} their role table by table?`}
          description={t`They keep their role on each table the base holds now, and no longer hold it on the base: a table made later is not theirs until someone gives it to them.`}
          confirmLabel={t`Give it table by table`}
          onConfirm={props.onSplit}
        />
      </>
    );
  }
  if (subject.baseRole !== null) {
    return (
      <p className="text-muted-foreground">
        {t`A group gives ${{ name }} their role on the base, which gives this table whole: a rule cannot narrow it.`}
      </p>
    );
  }
  return (
    <p className="text-muted-foreground">
      {t`${{ name }} reaches this table through a group's role on it: set that group's permissions here, or give ${{ name }} a role of their own on this table to set theirs.`}
    </p>
  );
}

/** What the server answers of a member: their role, fields, and first rows. */
type Seen = RouterOutputs["catalog"]["viewAs"];

/**
 * The table as a member reads it: their role, how many rows they see, and
 * the first of them with the fields they may read, by the rules kept.
 */
function MemberPreview(props: {
  columns: readonly CatalogColumn[];
  people: People;
  loading: boolean;
  failure: string | null;
  seen: Seen | undefined;
  /** Changes were made that the preview does not hold yet. */
  unsaved: boolean;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const roleLabel = useRoleLabel();
  const seen = props.seen;
  const name = seen?.user.displayName ?? "…";
  const readable = new Map(
    (seen?.columns ?? [])
      .filter((column) => column.access !== "hide")
      .map((column) => [column.name, column.access]),
  );
  const fields = props.columns.filter((column) => readable.has(column.name));
  const rows = seen?.sample.rows ?? [];
  const visible = seen?.sample.total ?? 0;
  const shown = formatNumber(rows.length, locale);
  const total = formatNumber(visible, locale);
  return (
    <section
      aria-label={t`Preview: ${{ name }}`}
      className="flex flex-col gap-2 rounded-md border border-primary/30 bg-accent/30 p-3 text-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">{t`Preview: ${{ name }}`}</p>
        <Button size="xs" variant="ghost" onClick={props.onClose}>
          {t`Close`}
        </Button>
      </div>
      {props.loading ? (
        <Loading>
          <SkeletonText />
        </Loading>
      ) : null}
      {props.failure ? (
        <p role="alert" className="text-sm text-danger">
          {props.failure}
        </p>
      ) : null}
      {props.unsaved ? (
        <p className="text-xs text-muted-foreground">
          {t`Changes not saved yet are not in this preview.`}
        </p>
      ) : null}
      {seen ? (
        <>
          <p className="text-xs text-muted-foreground">
            {roleLabel(seen.role)} ·{" "}
            {plural(visible, {
              one: "# visible row",
              other: "# visible rows",
            })}
          </p>
          {fields.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t`No field is visible to this member.`}
            </p>
          ) : rows.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t`No row is visible to this member.`}
            </p>
          ) : (
            <TableScroll
              label={t`The first rows as ${{ name }} reads them`}
              className="rounded-sm border border-border bg-card"
            >
              <table
                className="w-full text-left text-xs"
                aria-label={t`The first rows as ${{ name }} reads them`}
              >
                <thead>
                  <tr>
                    {fields.map((column) => (
                      <th
                        key={column.name}
                        scope="col"
                        className="border-b border-rule px-2 py-1 font-medium whitespace-nowrap text-muted-foreground"
                      >
                        {column.label}
                        {readable.get(column.name) === "read" ? (
                          <span className="font-normal"> {t`(read only)`}</span>
                        ) : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id} className="border-b border-border">
                      {fields.map((column) => (
                        <td key={column.name} className="max-w-56 px-2 py-1">
                          <span className="flex min-w-0">
                            {rowHidden(row, column.name) ? (
                              <span className="text-muted-foreground">
                                {t`Hidden`}
                              </span>
                            ) : (
                              <CellValueView
                                value={ownValue(row, column.name)}
                                error={rowError(row, column.name)}
                                column={column}
                                locale={locale}
                                people={props.people}
                                inColumn={false}
                                oneLine
                              />
                            )}
                          </span>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
          {visible > rows.length && rows.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {t`The first ${shown} of ${total} rows`}
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
