import {
  MAX_AUTOMATION_ACTIONS,
  MAX_AUTOMATION_SECRETS,
  MAX_CALL_HEADERS,
  MAX_LOOP_ROWS,
  MAX_NESTED_ACTIONS,
  MAX_SCRIPT_LENGTH,
  REMOVED_FIELD,
  TEMPLATE_KEYS,
  WRITABLE_TYPES,
  filterGap,
  answersCall,
  hasScript,
  LINK_KEY,
  makesLinks,
  madeNames,
  ROW_ACTIONS,
  triggerKeys,
  triggerRow,
  stepsOf,
  type AutomationAction,
  type AutomationStep,
  type AutomationTrigger,
  type FilterGroup,
  type ImportFileAction,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  cn,
  Input,
  Label,
  Loading,
  sectionHeading,
  Select,
  SkeletonRows,
  Spinner,
  Textarea,
  Tooltip,
} from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  Copy,
  FlaskConical,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { lazy, Suspense, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { FilterBuilder } from "./filter-builder";
import { useTableFrame } from "./table-page";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Earlier } from "../history/earlier";
import { ConfirmDialog, Refusal, useRefusal } from "../shell/dialogs";
import { CodeSample } from "../shell/code-sample";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { EmptyState } from "../shell/notebook-page";
import { SaveState } from "../shell/save-state";
import { useCopy } from "../../lib/clipboard";
import { useErrorText } from "../../lib/errors";
import { useLocale, useWhen } from "../../lib/i18n";
import { useSubmitGuard } from "../../lib/submit-guard";
import {
  automationProblems,
  headerRefusal,
  headersOfLines,
  partControl,
  problemKey,
  type AutomationPart,
  type SecretDraft,
} from "./automation-problems";
import { AnswerEditor, CallEditor, Editing } from "./automation-calls";
import { copyName } from "./automation-copy";
import { PartMissing, Problems, usePart } from "./automation-part";
import { LinkStepEditor } from "./link-step";
import { circuitWord } from "../record/circuit-labels";
import {
  ACTIONS,
  type ActionType,
  HELD_STEPS,
  type StepType,
  TRIGGERS,
  type TriggerType,
  useLabels,
} from "./automation-labels";
import { ChangeEditor, changingFields } from "./automation-change";
import {
  DescribeStep,
  DescriptionField,
  inPlaceOf,
  StepDescription,
} from "./automation-description";
import { RunsList } from "./automation-runs";
import { ScheduleEditor } from "./automation-schedule";
import { type Trial, TrialResult } from "./automation-trial";
import { useHeaderWords } from "./header-words";
import { offered } from "../../lib/people";

// CodeMirror and the JavaScript grammar load with the first script.
const ScriptCodeEditor = lazy(() => import("./script-code-editor"));

/** What the trigger or the order of the actions rules out: said at once. */
const BY_TRIGGER: ReadonlySet<AutomationPart> = new Set<AutomationPart>([
  "row",
  "clock",
  "caller",
  "last",
  "slow",
]);

type Automation = RouterOutputs["automations"]["list"]["automations"][number];

/** What a new script starts as: its row's id, handed to the actions after it. */
const FIRST_SCRIPT = `const row = input.record;
console.log("Run for", row ? row.id : "no row");
return { id: row ? row.id : "" };
`;
const EMPTY_FILTER: FilterGroup = { conjunction: "and", conditions: [] };

/** Names a text may hold, written as it holds them. */
function Keys(props: { names: readonly string[] }) {
  return <code>{props.names.map((name) => `{{${name}}}`).join(" ")}</code>;
}

/**
 * A filter of the automation, which takes the keyboard and says what it
 * misses once a save was refused: a group without a condition (`empty`
 * says what to do instead), or the first condition without its value.
 */
function FilterPart(props: {
  at: string;
  label: string;
  group: FilterGroup | undefined;
  columns: readonly CatalogColumn[];
  empty: string;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { id, missing } = usePart(props.at, "condition");
  const gap = missing && props.group ? filterGap(props.group) : null;
  const field =
    gap?.kind === "blank"
      ? (props.columns.find((column) => column.name === gap.column)?.label ??
        gap.column)
      : "";
  return (
    <div
      id={id}
      role="group"
      aria-label={props.label}
      tabIndex={-1}
      className="flex flex-col gap-1 rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
      {...(gap ? { "aria-describedby": `${id}-problem` } : {})}
    >
      {props.children}
      {gap ? (
        <p id={`${id}-problem`} className="text-xs text-danger">
          {gap.kind === "empty"
            ? props.empty
            : t`The condition on ${{ field }} has no value yet: give it one, or remove it.`}
        </p>
      ) : null}
    </div>
  );
}

/** Whether this instance runs scripts (ADR 0099); unknown is taken as yes. */
function useScriptsOn(): boolean {
  const api = useTRPC();
  const instance = useQuery(api.auth.instance.queryOptions());
  return instance.data ? instance.data.automationScripts : true;
}

function writable(columns: readonly CatalogColumn[]) {
  return columns.filter((column) =>
    (WRITABLE_TYPES as readonly string[]).includes(column.fieldType),
  );
}

function defaultTrigger(
  type: TriggerType,
  columns: readonly CatalogColumn[],
): AutomationTrigger {
  switch (type) {
    case "row_created":
      return { type };
    case "row_updated":
      return { type, columns: [] };
    case "value_changed":
      return { type, column: changingFields(columns)[0]?.name ?? "" };
    case "enters_filter":
      return { type, filter: { conjunction: "and", conditions: [] } };
    case "form_submitted":
      return { type };
    case "schedule":
      return {
        type,
        every: "day",
        at: "09:00",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    case "button":
      return {
        type,
        column:
          columns.find((column) => column.fieldType === "button")?.name ?? "",
      };
    case "commented":
      return { type, on: "added" };
    case "row_deleted":
    case "webhook":
    case "step_taken":
    case "called":
      return { type };
  }
}

function defaultAction(type: ActionType, tableId: string): AutomationAction {
  switch (type) {
    case "import_file":
      return {
        type,
        url: "https://",
        fields: [],
        key: "",
        addOptions: true,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
    case "branch":
      return {
        type,
        when: EMPTY_FILTER,
        then: [defaultStep("update_record", tableId)], // NOSONAR: a stored JSON key holding steps, never a function
        otherwise: [],
      };
    case "for_each":
      return {
        type,
        tableId,
        limit: MAX_LOOP_ROWS,
        actions: [defaultStep("update_record", tableId)],
      };
    default:
      return defaultStep(type, tableId);
  }
}

function defaultStep(type: StepType, tableId: string): AutomationStep {
  switch (type) {
    case "delete_record":
      return { type };
    case "update_record":
      return { type, values: {} };
    case "create_record":
      return { type, tableId, values: {} };
    case "send_email":
      return { type, to: "", subject: "", body: "" };
    case "call_webhook":
      return { type, url: "https://" };
    case "send_slack":
    case "send_teams":
      return { type, url: "https://", message: "" };
    case "notify":
      return { type, users: [], message: "" };
    case "run_script":
      return { type, code: FIRST_SCRIPT };
    case "call_automation":
      return { type, automationId: "" };
    case "make_link":
      return { type, viewId: "", days: 30 };
    case "answer":
      return { type, status: 200, body: "" };
  }
}

/** Column → template rows, used by the update and create actions. */
function ValuesEditor(props: {
  /** The action's place, when it must fill a field (an update). */
  at?: string;
  columns: readonly CatalogColumn[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
}) {
  const { t } = useLingui();
  const field = usePart(props.at ?? "", "values");
  const unused = props.columns.filter(
    (column) => !Object.hasOwn(props.values, column.name),
  );
  return (
    <div className="flex flex-col gap-1">
      {Object.entries(props.values).map(([name, template]) => {
        const label =
          props.columns.find((column) => column.name === name)?.label ??
          (name === REMOVED_FIELD ? t`Deleted field` : name);
        return (
          <div key={name} className="flex items-center gap-1">
            <span className="w-36 shrink-0 text-xs break-words">{label}</span>
            <Input
              aria-label={t`Value`}
              className="h-8 text-xs"
              value={template}
              onChange={(event) =>
                props.onChange({ ...props.values, [name]: event.target.value })
              }
            />
            <Button
              size="icon"
              variant="ghost"
              aria-label={t`Remove ${{ name: label }}`}
              onClick={() => {
                const next = { ...props.values };
                Reflect.deleteProperty(next, name);
                props.onChange(next);
              }}
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </div>
        );
      })}
      {unused.length > 0 ? (
        <Select
          aria-label={t`Field to fill`}
          {...(props.at ? field.props : {})}
          className="h-8 w-56 text-xs"
          value=""
          onChange={(event) => {
            if (event.target.value)
              props.onChange({ ...props.values, [event.target.value]: "" });
          }}
        >
          <option value="">{t`+ Field to fill`}</option>
          {unused.map((column) => (
            <option key={column.name} value={column.name}>
              {column.label}
            </option>
          ))}
        </Select>
      ) : null}
      {props.at ? <PartMissing at={props.at} part="values" /> : null}
    </div>
  );
}

/**
 * The picker of one action: while it holds a script the instance will not
 * run, it is what must change, and takes the keyboard for it.
 */
function ActionPicker<Type extends ActionType>(props: {
  at: string;
  types: readonly Type[];
  value: ActionType;
  className: string;
  onChange: (type: Type) => void;
}) {
  const { t } = useLingui();
  const labels = useLabels();
  const script = usePart(props.at, "code");
  const row = usePart(props.at, "row");
  const clock = usePart(props.at, "clock");
  const caller = usePart(props.at, "caller");
  const last = usePart(props.at, "last");
  const slow = usePart(props.at, "slow");
  const wrong =
    [row, clock, caller, last, slow].find((part) => part.missing) ?? script;
  return (
    <Select
      aria-label={t`Action`}
      {...wrong.props}
      className={props.className}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value as Type)}
    >
      {props.types.map((type) => (
        <option key={type} value={type}>
          {labels.action(type)}
        </option>
      ))}
    </Select>
  );
}

/** A list of actions inside a branch or a loop, about `columns`' rows. */
function StepsEditor(props: {
  /** Where the list is: its action's place and its name (`then`, `each`…). */
  at: string;
  steps: AutomationStep[];
  columns: readonly CatalogColumn[];
  tableId: string;
  onChange: (steps: AutomationStep[]) => void;
}) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-2 border-l-2 border-border pl-3">
      {props.steps.map((step, index) => {
        const at = `${props.at}${String(index)}`;
        const put = (next: AutomationStep) =>
          props.onChange(
            props.steps.map((item, place) => (place === index ? next : item)),
          );
        return (
          <div key={index} className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <ActionPicker
                at={at}
                types={HELD_STEPS}
                value={step.type}
                className="h-8 w-56 min-w-0 text-xs"
                onChange={(type) =>
                  put(inPlaceOf(defaultStep(type, props.tableId), step))
                }
              />
              <DescribeStep
                step={step}
                onChange={(change) => put({ ...step, ...change })}
              />
              <Button
                size="icon"
                variant="ghost"
                aria-label={t`Remove action`}
                onClick={() =>
                  props.onChange(
                    props.steps.filter((_, place) => place !== index),
                  )
                }
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </div>
            <StepDescription
              step={step}
              onChange={(change) => put({ ...step, ...change })}
            />
            <PartMissing at={at} part="code" />
            <ActionEditor
              at={at}
              action={step}
              columns={props.columns}
              rowsOf={props.tableId}
              onChange={(next) => put(next as AutomationStep)}
            />
          </div>
        );
      })}
      {props.steps.length < MAX_NESTED_ACTIONS ? (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          onClick={() =>
            props.onChange([
              ...props.steps,
              defaultStep("update_record", props.tableId),
            ])
          }
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add an action`}
        </Button>
      ) : null}
    </div>
  );
}

function ActionEditor(props: {
  /** The action's place, as its problems name it (`a0`, `a1.then0`…). */
  at: string;
  action: AutomationAction;
  /** The fields of the rows the action is about: a loop's, or the table's. */
  columns?: readonly CatalogColumn[];
  /** The table of those rows, when it is a loop's. */
  rowsOf?: string;
  /** Whether no row started the run: none names anyone to notify. */
  rowless?: boolean;
  onChange: (action: AutomationAction) => void;
}) {
  const { t } = useLingui();
  const table = useTableFrame();
  const { action, at } = props;
  const columns = props.columns ?? table.columns;
  const to = usePart(at, "to");
  const subject = usePart(at, "subject");
  const url = usePart(at, "url");
  const message = usePart(at, "message");
  const users = usePart(at, "users");
  switch (action.type) {
    case "update_record":
      return (
        <ValuesEditor
          at={at}
          columns={writable(columns)}
          values={action.values}
          onChange={(values) => props.onChange({ ...action, values })}
        />
      );
    case "import_file":
      return (
        <ImportFileEditor at={at} action={action} onChange={props.onChange} />
      );
    case "call_automation":
      return (
        <CallEditor
          at={at}
          action={action}
          tableId={props.rowsOf ?? table.table.id}
          onChange={props.onChange}
        />
      );
    case "make_link":
      return (
        <LinkStepEditor
          at={at}
          action={action}
          tableId={props.rowsOf ?? table.table.id}
          onChange={props.onChange}
        />
      );
    case "answer":
      return <AnswerEditor at={at} action={action} onChange={props.onChange} />;
    case "delete_record":
      return (
        <p className="text-xs text-muted-foreground">
          {t`The row can still be restored from the deleted rows; the history keeps the automation's name.`}
        </p>
      );
    case "branch":
      return (
        <div className="flex flex-col gap-2">
          <span className="text-xs text-muted-foreground">{t`If the row matches:`}</span>
          <FilterPart
            at={at}
            label={t`If the row matches`}
            group={action.when}
            columns={table.columns}
            empty={t`Add a condition, or remove this action.`}
          >
            <FilterBuilder
              group={action.when}
              columns={table.columns}
              people={table.people}
              onChange={(when: FilterGroup) =>
                props.onChange({ ...action, when })
              }
            />
          </FilterPart>
          <span className="text-xs text-muted-foreground">{t`Then:`}</span>
          <StepsEditor
            at={`${at}.then`}
            steps={action.then}
            columns={table.columns}
            tableId={table.table.id}
            onChange={(then) => props.onChange({ ...action, then })} // NOSONAR: a stored JSON key holding steps, never a function
          />
          <span className="text-xs text-muted-foreground">{t`Otherwise:`}</span>
          <StepsEditor
            at={`${at}.otherwise`}
            steps={action.otherwise ?? []}
            columns={table.columns}
            tableId={table.table.id}
            onChange={(otherwise) => props.onChange({ ...action, otherwise })}
          />
        </div>
      );
    case "for_each": {
      const target = table.tables.find((item) => item.id === action.tableId);
      return (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Select
              aria-label={t`Table to go through`}
              className="h-8 w-56 text-xs"
              value={action.tableId}
              onChange={(event) =>
                props.onChange({
                  type: "for_each",
                  tableId: event.target.value,
                  limit: action.limit,
                  actions: [defaultStep("update_record", event.target.value)],
                })
              }
            >
              {table.tables.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
            <label className="flex items-center gap-1">
              {t`at most`}
              <Input
                type="number"
                aria-label={t`Number of rows at most`}
                className="h-8 w-20 text-xs"
                min={1}
                max={MAX_LOOP_ROWS}
                value={action.limit}
                onChange={(event) =>
                  props.onChange({
                    ...action,
                    limit: Math.min(
                      MAX_LOOP_ROWS,
                      Math.max(1, Number(event.target.value) || 1),
                    ),
                  })
                }
              />
              {t`rows`}
            </label>
          </div>
          <span className="text-xs text-muted-foreground">{t`That match (optional):`}</span>
          <FilterPart
            at={at}
            label={t`That match`}
            group={action.filter}
            columns={target?.columns ?? []}
            empty={t`Add a condition.`}
          >
            <FilterBuilder
              group={action.filter ?? EMPTY_FILTER}
              columns={target?.columns ?? []}
              people={table.people}
              onChange={(filter: FilterGroup) =>
                props.onChange({
                  ...action,
                  filter: filter.conditions.length > 0 ? filter : undefined,
                })
              }
            />
          </FilterPart>
          <span className="text-xs text-muted-foreground">{t`For each one:`}</span>
          <p className="text-xs text-muted-foreground">
            {t`Values of each row, for the texts below:`}{" "}
            <Keys
              names={[
                ...TEMPLATE_KEYS,
                ...(target?.columns ?? []).map((column) => column.name),
              ]}
            />
          </p>
          <StepsEditor
            at={`${at}.each`}
            steps={action.actions}
            columns={target?.columns ?? []}
            tableId={action.tableId}
            onChange={(actions) => props.onChange({ ...action, actions })}
          />
        </div>
      );
    }
    case "create_record": {
      const target = table.tables.find((item) => item.id === action.tableId);
      return (
        <div className="flex flex-col gap-2">
          <Select
            aria-label={t`Table`}
            className="h-8 w-56 text-xs"
            value={action.tableId}
            onChange={(event) =>
              props.onChange({
                ...action,
                tableId: event.target.value,
                values: {},
              })
            }
          >
            {table.tables.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
          <ValuesEditor
            columns={writable(target?.columns ?? [])}
            values={action.values}
            onChange={(values) => props.onChange({ ...action, values })}
          />
        </div>
      );
    }
    case "send_email":
      return (
        <div className="flex flex-col gap-1">
          <Input
            aria-label={t`Recipients`}
            {...to.props}
            placeholder={t`Recipients, separated by commas`}
            className="h-8 text-xs"
            value={action.to}
            onChange={(event) =>
              props.onChange({ ...action, to: event.target.value })
            }
          />
          <PartMissing
            at={at}
            part="to"
            wrong={
              action.to.trim()
                ? t`One of these is not an email address.`
                : undefined
            }
          />
          <Input
            aria-label={t`Subject`}
            {...subject.props}
            placeholder={t`Subject`}
            className="h-8 text-xs"
            value={action.subject}
            onChange={(event) =>
              props.onChange({ ...action, subject: event.target.value })
            }
          />
          <PartMissing at={at} part="subject" />
          <Textarea
            aria-label={t`Message`}
            className="min-h-20 text-xs"
            value={action.body}
            onChange={(event) =>
              props.onChange({ ...action, body: event.target.value })
            }
          />
        </div>
      );
    case "call_webhook":
      return (
        <div className="flex flex-col gap-1">
          <Input
            aria-label={t`URL`}
            {...url.props}
            className="h-8 text-xs"
            value={action.url}
            onChange={(event) =>
              props.onChange({ ...action, url: event.target.value })
            }
          />
          <PartMissing at={at} part="url" />
          <p className="text-xs text-muted-foreground">
            {t`What follows the host may hold values too:`}{" "}
            <code>{"https://example.org/orders/{{record_id}}"}</code>
          </p>
          <Textarea
            aria-label={t`Request body`}
            placeholder={t`Empty: the row as JSON`}
            className="min-h-16 font-mono text-xs"
            value={action.body ?? ""}
            onChange={(event) =>
              props.onChange({
                ...action,
                body: event.target.value || undefined,
              })
            }
          />
          <CallHeaders
            at={at}
            headers={action.headers}
            onChange={(headers) =>
              props.onChange({
                ...action,
                ...(headers ? { headers } : { headers: undefined }),
              })
            }
          />
        </div>
      );
    case "send_slack":
    case "send_teams":
      return (
        <div className="flex flex-col gap-1">
          <Input
            aria-label={t`Webhook address`}
            {...url.props}
            className="h-8 text-xs"
            placeholder={
              action.type === "send_slack"
                ? "https://hooks.slack.com/services/…"
                : "https://…"
            }
            value={action.url}
            onChange={(event) =>
              props.onChange({ ...action, url: event.target.value })
            }
          />
          <PartMissing at={at} part="url" />
          {action.type === "send_teams" ? (
            <Input
              aria-label={t`Title`}
              className="h-8 text-xs"
              placeholder={t`Title (optional)`}
              value={action.title ?? ""}
              onChange={(event) =>
                props.onChange({
                  ...action,
                  title: event.target.value || undefined,
                })
              }
            />
          ) : null}
          <Textarea
            aria-label={t`Message`}
            {...message.props}
            className="min-h-16 text-xs"
            value={action.message}
            onChange={(event) =>
              props.onChange({ ...action, message: event.target.value })
            }
          />
          <PartMissing at={at} part="message" />
          <p className="text-xs text-muted-foreground">
            {action.type === "send_slack"
              ? t`The address of an incoming webhook made in your Slack workspace.`
              : t`The address of a Teams workflow that posts to a channel when it receives a webhook request.`}
          </p>
        </div>
      );
    case "notify":
      return (
        <div className="flex flex-col gap-1">
          <fieldset
            className="flex flex-wrap gap-3 text-xs"
            {...(users.missing
              ? { "aria-describedby": `${users.id}-problem` }
              : {})}
          >
            <legend className="mb-1 text-xs text-muted-foreground">
              {t`People to notify`}
            </legend>
            {offered(table.people, action.users).map((person, index) => (
              <label key={person.id} className="flex items-center gap-1">
                <Checkbox
                  {...(index === 0 ? { id: users.id } : {})}
                  checked={action.users.includes(person.id)}
                  onChange={(event) =>
                    props.onChange({
                      ...action,
                      users: event.target.checked
                        ? [...action.users, person.id]
                        : action.users.filter((id) => id !== person.id),
                    })
                  }
                />
                {person.displayName}
              </label>
            ))}
          </fieldset>
          <PartMissing at={at} part="users" />
          <RowPeople
            columns={columns}
            rowless={props.rowless === true}
            named={action.columns ?? []}
            onChange={(named) => {
              const { columns: _named, ...rest } = action;
              props.onChange(
                named.length > 0 ? { ...rest, columns: named } : rest,
              );
            }}
          />
          <Input
            aria-label={t`Message`}
            {...message.props}
            placeholder={t`Message`}
            className="h-8 text-xs"
            maxLength={300}
            value={action.message}
            onChange={(event) =>
              props.onChange({ ...action, message: event.target.value })
            }
          />
          <PartMissing at={at} part="message" />
        </div>
      );
    case "run_script":
      return (
        <ScriptEditor
          code={action.code}
          onChange={(code) => props.onChange({ ...action, code })}
        />
      );
  }
}

/** A file read at each run: its address, its columns' fields, and its key. */
function ImportFileEditor(props: {
  at: string;
  action: ImportFileAction;
  onChange: (action: ImportFileAction) => void;
}) {
  const { t } = useLingui();
  const table = useTableFrame();
  const { locale } = useLocale();
  const { action, at } = props;
  // Its columns are named in the language of whoever names them first.
  const onChange = (next: ImportFileAction) =>
    props.onChange({ ...next, locale: next.locale ?? locale });
  const url = usePart(at, "fileUrl");
  const columns = usePart(at, "columns");
  const key = usePart(at, "key");
  const fillable = writable(table.columns).filter(
    (column) => column.fieldType !== "attachment",
  );
  const labelOf = (name: string) =>
    table.columns.find((column) => column.name === name)?.label ??
    (name === REMOVED_FIELD ? t`Deleted field` : name);
  const unused = fillable.filter(
    (column) => !action.fields.some((field) => field.column === column.name),
  );
  return (
    <div className="flex flex-col gap-2 text-xs">
      <Input
        aria-label={t`Address of the file`}
        {...url.props}
        className="h-8 text-xs"
        maxLength={2000}
        value={action.url}
        onChange={(event) => onChange({ ...action, url: event.target.value })}
      />
      <PartMissing at={at} part="fileUrl" />
      <p className="text-muted-foreground">
        {t`Read again at each run. A row found by its key is updated, another is added.`}
      </p>
      {action.fields.map((field, index) => (
        <div key={field.column} className="flex items-center gap-1">
          <Input
            aria-label={t`Column of the file for ${{ field: labelOf(field.column) }}`}
            className="h-8 w-44 text-xs"
            maxLength={200}
            value={field.header}
            onChange={(event) =>
              onChange({
                ...action,
                fields: action.fields.map((item, place) =>
                  place === index
                    ? { ...item, header: event.target.value }
                    : item,
                ),
              })
            }
          />
          <span aria-hidden>→</span>
          <span className="min-w-0 flex-1 break-words">
            {labelOf(field.column)}
          </span>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t`Stop filling ${{ field: labelOf(field.column) }}`}
            onClick={() =>
              onChange({
                ...action,
                fields: action.fields.filter((_, place) => place !== index),
              })
            }
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </div>
      ))}
      <Select
        aria-label={t`Field to fill`}
        {...columns.props}
        className="h-8 w-56 text-xs"
        value=""
        onChange={(event) => {
          const column = unused.find(
            (item) => item.name === event.target.value,
          );
          if (!column) return;
          onChange({
            ...action,
            fields: [
              ...action.fields,
              { header: column.label, column: column.name },
            ],
          });
        }}
      >
        <option value="">{t`+ Field to fill`}</option>
        {unused.map((column) => (
          <option key={column.name} value={column.name}>
            {column.label}
          </option>
        ))}
      </Select>
      <PartMissing at={at} part="columns" />
      <label className="flex flex-wrap items-center gap-2">
        {t`Find each row by`}
        <Select
          {...key.props}
          className="h-8 w-56 text-xs"
          value={action.key}
          onChange={(event) => onChange({ ...action, key: event.target.value })}
        >
          <option value="">{t`Choose a field`}</option>
          {action.fields.map((field) => (
            <option key={field.column} value={field.column}>
              {labelOf(field.column)}
            </option>
          ))}
        </Select>
      </label>
      <PartMissing at={at} part="key" />
      <label className="flex items-center gap-2">
        <Checkbox
          checked={action.addOptions}
          onChange={(event) =>
            onChange({ ...action, addOptions: event.target.checked })
          }
        />
        {t`Add missing select options`}
      </label>
      <label className="flex items-center gap-2">
        <Checkbox
          checked={action.gone === "trash"}
          onChange={(event) =>
            onChange({
              ...action,
              gone: event.target.checked ? "trash" : undefined,
            })
          }
        />
        {t`Put the rows gone from the file in the trash`}
      </label>
      <p className="text-muted-foreground">
        {t`A row without a key stays, and so does every row when the file is empty or one of its keys cannot be read.`}
      </p>
    </div>
  );
}

/**
 * The fields of people a notification reads its row's people from: those
 * the row has, and any it still names that it cannot read them from (no row
 * starts the run, the field went or holds people no more), to take out.
 */
function RowPeople(props: {
  /** The fields of the rows the step is about. */
  columns: readonly CatalogColumn[];
  /** Whether no row started the run: none names anyone to notify. */
  rowless: boolean;
  named: readonly string[];
  onChange: (named: string[]) => void;
}) {
  const { t } = useLingui();
  const offered = props.rowless
    ? []
    : props.columns.filter((column) => column.holds === "people");
  const stale = props.named.filter(
    (name) => !offered.some((column) => column.name === name),
  );
  if (offered.length === 0 && stale.length === 0) return null;
  const labelOf = (name: string) =>
    props.columns.find((column) => column.name === name)?.label ??
    (name === REMOVED_FIELD ? t`Deleted field` : name);
  const toggled = (name: string, on: boolean) =>
    on ? [...props.named, name] : props.named.filter((kept) => kept !== name);
  return (
    <fieldset className="flex flex-wrap gap-3 text-xs">
      <legend className="mb-1 text-xs text-muted-foreground">
        {t`And whoever the row names in`}
      </legend>
      {offered.map((column) => (
        <label key={column.name} className="flex items-center gap-1">
          <Checkbox
            checked={props.named.includes(column.name)}
            onChange={(event) =>
              props.onChange(toggled(column.name, event.target.checked))
            }
          />
          {column.label}
        </label>
      ))}
      {stale.map((name) => (
        <label key={name} className="flex items-center gap-1 text-danger">
          <Checkbox
            checked
            onChange={() => props.onChange(toggled(name, false))}
          />
          {labelOf(name)}
        </label>
      ))}
    </fieldset>
  );
}

/** A script's source, and what it may use: said once, under the text. */
function ScriptEditor(props: {
  code: string;
  onChange: (code: string) => void;
}) {
  const { t } = useLingui();
  const helpId = useId();
  const off = !useScriptsOn();
  return (
    <div className="flex flex-col gap-1">
      {off ? (
        <p role="note" className="text-xs text-warning">
          {t`Scripts are turned off on this instance: an administrator turns them on in Administration, Security, Policy.`}
        </p>
      ) : null}
      {/* The editor comes with the first script opened; until then the
          text is there to read. */}
      <Suspense
        fallback={
          <pre className="min-h-48 overflow-auto rounded-md border border-border p-2 font-mono text-xs">
            {props.code}
          </pre>
        }
      >
        <ScriptCodeEditor
          label={t`Script`}
          describedBy={helpId}
          maxLength={MAX_SCRIPT_LENGTH}
          value={props.code}
          onChange={props.onChange}
        />
      </Suspense>
      <div
        id={helpId}
        className="flex flex-col gap-1 text-xs text-muted-foreground"
      >
        <p>
          {t`JavaScript, run apart from the instance, with your access to this base and nothing else: it opens no file and no connection of its own.`}
        </p>
        <ul className="list-disc pl-4">
          {(
            [
              [
                "input.record",
                t`The row the run is about, with its id and its fields; none when the trigger has no row.`,
              ],
              ["input.values", t`The values texts can use, by key.`],
              [
                "(await records.list(table, { filter, sort, limit })).records",
                t`The rows of a table of this base, named as it is here: 100 at a time, 1,000 at most.`,
              ],
              [
                "records.get(table, id) · records.create(table, fields) · records.update(table, id, fields) · records.delete(table, id)",
                t`One row read, created, changed, or deleted.`,
              ],
              [
                "await fetch(url, { method, headers, body })",
                t`A call to a public HTTPS address, made by the instance: 10 calls a script, 1 MiB an answer. It answers status, ok, headers.get(name), text(), and json().`,
              ],
              ["console.log(…)", t`Writes a line to the run's log.`],
              [
                "return { total: 3 }",
                t`Gives ${"{{script_total}}"} to the actions after this one.`,
              ],
            ] as const
          ).map(([code, says]) => (
            <li key={code}>
              <code>{code}</code>: {says}
            </li>
          ))}
        </ul>
        <p>
          {t`A script is stopped after 10 seconds, at 64 MiB of memory, or after 100 reads and writes; the scripts of one run share a minute.`}
        </p>
      </div>
    </div>
  );
}

/** One secret: its name, the host it goes to, its value. */
function SecretRow(props: {
  at: string;
  secret: SecretDraft;
  onChange: (patch: Partial<SecretDraft>) => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const { at, secret } = props;
  const name = usePart(at, "secretName");
  const host = usePart(at, "secretHost");
  const value = usePart(at, "secretValue");
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1">
        <Input
          aria-label={t`Secret name`}
          {...name.props}
          placeholder="API_TOKEN"
          className="h-8 w-40 font-mono text-xs"
          maxLength={40}
          value={secret.name}
          onChange={(event) => props.onChange({ name: event.target.value })}
        />
        <Input
          aria-label={t`Host the secret is sent to`}
          {...host.props}
          placeholder="api.example.com"
          className="h-8 w-56 text-xs"
          maxLength={253}
          value={secret.host}
          onChange={(event) => props.onChange({ host: event.target.value })}
        />
        <Input
          type="password"
          autoComplete="new-password"
          aria-label={t`Secret value`}
          {...value.props}
          placeholder={secret.kept ? t`Kept: type to replace it` : t`Value`}
          className="h-8 w-56 text-xs"
          maxLength={4000}
          value={secret.value}
          onChange={(event) => props.onChange({ value: event.target.value })}
        />
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Remove secret`}
          onClick={props.onRemove}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      <PartMissing at={at} part="secretName" />
      <PartMissing at={at} part="secretHost" />
      <PartMissing at={at} part="secretValue" />
    </div>
  );
}

/** Whether an action, or one it holds, calls an address. */
function hasCall(actions: readonly AutomationAction[]): boolean {
  return stepsOf(actions).some((step) => step.type === "call_webhook");
}

/** Headers of a call: a name, and a value that may name a secret. */
function CallHeaders(props: {
  at: string;
  headers: Record<string, string> | undefined;
  onChange: (headers: Record<string, string> | undefined) => void;
}) {
  const { t } = useLingui();
  const words = useHeaderWords();
  const [rows, setRows] = useState<Array<[string, string]>>(() =>
    Object.entries(props.headers ?? {}),
  );
  const write = (next: Array<[string, string]>) => {
    setRows(next);
    const { headers } = headersOfLines(next);
    props.onChange(Object.keys(headers).length === 0 ? undefined : headers);
  };
  const { headers, keys } = headersOfLines(rows);
  const names = Object.keys(headers);
  return (
    <div className="flex flex-col gap-1">
      {rows.map((row, index) => {
        const place = names.indexOf(keys[index] ?? "");
        const refused = place < 0 ? null : headerRefusal(names, place);
        return (
          <HeaderLine
            key={index}
            at={`${props.at}.h${String(place)}`}
            line={row}
            why={refused ? words[refused] : undefined}
            onChange={(line) =>
              write(rows.map((kept, at) => (at === index ? line : kept)))
            }
            onRemove={() => write(rows.filter((_, at) => at !== index))}
          />
        );
      })}
      {rows.length < MAX_CALL_HEADERS ? (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          onClick={() => write([...rows, ["", ""]])}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add a header`}
        </Button>
      ) : null}
    </div>
  );
}

/** One header of a call, and, once a save was refused, why its name is. */
function HeaderLine(props: {
  at: string;
  line: [string, string];
  why: string | undefined;
  onChange: (line: [string, string]) => void;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const part = usePart(props.at, "header");
  const [name, value] = props.line;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <Input
          {...part.props}
          aria-label={t`HTTP header`}
          className="h-8 w-36 text-xs"
          value={name}
          onChange={(event) => props.onChange([event.target.value, value])}
        />
        <Input
          aria-label={t`Header value`}
          className="h-8 min-w-0 flex-1 text-xs"
          value={value}
          onChange={(event) => props.onChange([name, event.target.value])}
        />
        <Button
          size="icon"
          variant="ghost"
          aria-label={t`Remove`}
          onClick={props.onRemove}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      {part.missing ? (
        <p id={`${part.id}-problem`} className="text-xs text-danger">
          {props.why}
        </p>
      ) : null}
    </div>
  );
}

/** The secrets an automation keeps for its calls. */
function SecretsEditor(props: {
  secrets: SecretDraft[];
  onChange: (secrets: SecretDraft[]) => void;
}) {
  const { t } = useLingui();
  const helpId = useId();
  const set = (index: number, patch: Partial<SecretDraft>) =>
    props.onChange(
      props.secrets.map((secret, at) =>
        at === index ? { ...secret, ...patch } : secret,
      ),
    );
  return (
    <section
      aria-describedby={helpId}
      className="flex flex-col gap-2 rounded-sm border border-border p-3"
    >
      <span className="text-xs font-medium text-muted-foreground">
        {t`Secrets`}
      </span>
      <p id={helpId} className="text-xs text-muted-foreground">
        {t`A secret is kept sealed and never shown again. A call's header, or a script, writes ${"{{secret.NAME}}"}: the instance puts the secret there, and only in a call to its own host.`}
      </p>
      {props.secrets.map((secret, index) => (
        <SecretRow
          key={index}
          at={`s${String(index)}`}
          secret={secret}
          onChange={(patch) => set(index, patch)}
          onRemove={() =>
            props.onChange(props.secrets.filter((_, at) => at !== index))
          }
        />
      ))}
      {props.secrets.length < MAX_AUTOMATION_SECRETS ? (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          onClick={() =>
            props.onChange([
              ...props.secrets,
              { name: "", host: "", value: "", kept: false },
            ])
          }
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t`Add a secret`}
        </Button>
      ) : null}
    </section>
  );
}

/**
 * What an automation's own address answers to whoever calls it: its own
 * answer, when it gives one, or that its run is queued.
 */
function AddressAnswers({ own }: { own: boolean }) {
  const { t } = useLingui();
  if (own) {
    return (
      <p>
        {t`It runs while its caller waits, and answers what its last action says. It answers 500 when a step fails, 504 past 30 seconds, 429 when too many calls come at once, and 404 to anything it cannot read, or while the automation is switched off.`}
      </p>
    );
  }
  return (
    <p>
      {t`It answers 202 to a JSON body, and the run is then queued. It answers 404 to anything it cannot read, and to everything while the automation is switched off.`}
    </p>
  );
}

function TriggerEditor(props: {
  trigger: AutomationTrigger;
  /** Whether its last action answers the call that starts it. */
  answers: boolean;
  /** How many automations call it. */
  calledBy: number;
  onChange: (trigger: AutomationTrigger) => void;
}) {
  const { t, i18n } = useLingui();
  const api = useTRPC();
  const table = useTableFrame();
  const views = useQuery(
    api.catalog.views.queryOptions({ tableId: table.table.id }),
  );
  const circuit = useQuery({
    ...api.catalog.getCircuit.queryOptions({ tableId: table.table.id }),
    enabled: props.trigger.type === "step_taken",
  });
  const { trigger } = props;
  switch (trigger.type) {
    case "row_created":
      return null;
    case "row_deleted":
      return (
        <p className="text-xs text-muted-foreground">
          {t`Texts read the row's id and, for a TableurDB table, its values from before the deletion.`}
        </p>
      );
    case "webhook":
      return (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <p>
            {t`A secret address is created when you save. A JSON POST (64 KiB at most) triggers it; each field of the body becomes a variable, listed below.`}
          </p>
          <AddressAnswers own={props.answers} />
        </div>
      );
    case "called":
      return (
        <p className="text-xs text-muted-foreground">
          {t`Another automation starts it, about a row of this table, with the action “Call another automation”. It runs with your access, not with that of whoever made the other one.`}{" "}
          {props.calledBy > 0
            ? plural(props.calledBy, {
                one: "# automation calls it.",
                other: "# automations call it.",
              })
            : null}
        </p>
      );
    case "row_updated":
      return (
        <div className="flex flex-col gap-2 text-xs">
          <fieldset className="flex flex-wrap gap-3">
            <legend className="mb-1 text-xs text-muted-foreground">
              {t`Watched fields (none: all)`}
            </legend>
            {table.columns.map((column) => (
              <label key={column.name} className="flex items-center gap-1">
                <Checkbox
                  checked={trigger.columns?.includes(column.name) ?? false}
                  onChange={(event) =>
                    props.onChange({
                      ...trigger,
                      columns: event.target.checked
                        ? [...(trigger.columns ?? []), column.name]
                        : (trigger.columns ?? []).filter(
                            (name) => name !== column.name,
                          ),
                    })
                  }
                />
                {column.label}
              </label>
            ))}
            {(trigger.columns ?? [])
              .filter((name) => !table.columns.some((c) => c.name === name))
              .map((name) => (
                <label
                  key={name}
                  className="flex items-center gap-1 text-danger"
                >
                  <Checkbox
                    checked
                    onChange={() =>
                      props.onChange({
                        ...trigger,
                        columns: (trigger.columns ?? []).filter(
                          (kept) => kept !== name,
                        ),
                      })
                    }
                  />
                  {name === REMOVED_FIELD ? t`Deleted field` : name}
                </label>
              ))}
          </fieldset>
          <label className="flex items-center gap-1">
            <Checkbox
              checked={trigger.created ?? false}
              onChange={(event) =>
                props.onChange({
                  ...trigger,
                  created: event.target.checked || undefined,
                })
              }
            />
            {t`Also when a row is created`}
          </label>
        </div>
      );
    case "value_changed":
      return (
        <ChangeEditor
          trigger={trigger}
          columns={table.columns}
          onChange={props.onChange}
        />
      );
    case "enters_filter":
      return (
        <FilterPart
          at="t"
          label={t`The condition a row meets`}
          group={trigger.filter}
          columns={table.columns}
          empty={t`Add a condition, or choose another trigger.`}
        >
          <FilterBuilder
            group={trigger.filter}
            columns={table.columns}
            people={table.people}
            onChange={(filter: FilterGroup) =>
              props.onChange({ ...trigger, filter })
            }
          />
        </FilterPart>
      );
    case "step_taken":
      return (
        <Select
          aria-label={t`Step`}
          className="h-8 w-64 text-xs"
          value={trigger.transition ?? ""}
          onChange={(event) =>
            props.onChange({
              ...trigger,
              transition: event.target.value || undefined,
            })
          }
        >
          <option value="">{t`Any step`}</option>
          {[
            ...new Map(
              (circuit.data?.transitions ?? []).map((step) => [step.key, step]),
            ).values(),
          ].map((step) => (
            <option key={step.key} value={step.key}>
              {circuitWord(i18n, "transition", step)}
            </option>
          ))}
        </Select>
      );
    case "commented":
      return (
        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <Select
            aria-label={t`What starts it`}
            className="h-8 w-64 text-xs text-foreground"
            value={trigger.on}
            onChange={(event) =>
              props.onChange({
                ...trigger,
                on: event.target.value === "resolved" ? "resolved" : "added",
              })
            }
          >
            <option value="added">{t`A comment or a reply is added`}</option>
            <option value="resolved">{t`A thread is resolved`}</option>
          </Select>
          <p>
            {t`On the row or on one of its cells, those you may read. Texts read what the comment says, who wrote it or resolved the thread, and its field.`}
          </p>
        </div>
      );
    case "form_submitted":
      return (
        <div className="flex flex-wrap gap-2">
          <Select
            aria-label={t`Form`}
            className="h-8 w-64 text-xs"
            value={trigger.viewId ?? ""}
            onChange={(event) =>
              props.onChange({
                ...trigger,
                viewId: event.target.value || undefined,
              })
            }
          >
            <option value="">{t`Any form of the table`}</option>
            {(views.data?.views ?? [])
              .filter((view) => view.viewType === "form")
              .map((view) => (
                <option key={view.id} value={view.id}>
                  {view.name}
                </option>
              ))}
          </Select>
          <Select
            aria-label={t`Answers`}
            className="h-8 w-64 text-xs"
            value={trigger.completes ? "completes" : "adds"}
            onChange={(event) => {
              const { completes: _completes, ...rest } = trigger;
              props.onChange(
                event.target.value === "completes"
                  ? { ...rest, completes: true }
                  : rest,
              );
            }}
          >
            <option value="adds">{t`An answer that adds a row`}</option>
            <option value="completes">{t`An answer that completes a row`}</option>
          </Select>
        </div>
      );
    case "schedule":
      return <ScheduleEditor trigger={trigger} onChange={props.onChange} />;
    case "button":
      return (
        <Select
          aria-label={t`Button`}
          className="h-8 w-56 text-xs"
          value={trigger.column}
          onChange={(event) =>
            props.onChange({ ...trigger, column: event.target.value })
          }
        >
          {table.columns.some(
            (column) => column.name === trigger.column,
          ) ? null : (
            <option value={trigger.column}>
              {trigger.column === REMOVED_FIELD
                ? t`Deleted field`
                : trigger.column}
            </option>
          )}
          {table.columns
            .filter((column) => column.fieldType === "button")
            .map((column) => (
              <option key={column.name} value={column.name}>
                {column.label}
              </option>
            ))}
        </Select>
      );
  }
}

/** How an automation fares: how its last run ended, and when a schedule runs next. */
function Health({ automation }: { automation: Automation }) {
  const { t } = useLingui();
  const when = useWhen();
  const { enabled, lastRunAt, lastRunStatus, nextRunAt } = automation;
  const failed = lastRunStatus === "failed";
  const said = [
    ...(lastRunAt
      ? [
          failed
            ? t`Failed ${{ date: when.instant(lastRunAt) }}`
            : lastRunStatus === "skipped"
              ? t`Skipped ${{ date: when.instant(lastRunAt) }}`
              : t`Ran ${{ date: when.instant(lastRunAt) }}`,
        ]
      : []),
    ...(enabled && nextRunAt
      ? [t`Next run ${{ date: when.instant(nextRunAt) }}`]
      : []),
  ];
  return said.map((line) => (
    <p
      key={line}
      className={cn(
        "text-xs",
        failed && line === said[0] ? "text-danger" : "text-muted-foreground",
      )}
    >
      {line}
    </p>
  ));
}

/** That an automation it calls would not run: gone, or switched off. */
function CallsStoppedNotice(props: { automation: Automation }) {
  const { t } = useLingui();
  if (!props.automation.callsStopped) return null;
  return (
    <p className="text-xs text-danger">
      {t`An automation it calls was deleted or is switched off: that step fails.`}
    </p>
  );
}

/** Why an automation does not run while a field it names is gone. */
function FieldsGoneNotice(props: { automation: Automation }) {
  const { t } = useLingui();
  const { fieldsGone, scriptFields } = props.automation;
  if (fieldsGone) {
    return (
      <p className="text-xs text-danger">
        {t`A field it names was deleted or is in the trash: it does not run until it is set again.`}
      </p>
    );
  }
  if (scriptFields.length === 0) return null;
  return (
    <p className="text-xs text-danger">
      {t`Its script may read a field that was deleted (${{ fields: scriptFields.join(", ") }}): it does not run until it is read and saved again.`}
    </p>
  );
}

function AutomationEditor(props: {
  initial: Automation | null;
  /** The one a new automation is copied from, under the copy's name. */
  copied?: Automation | undefined;
  /** Once it is saved: what it is now called by. */
  onSaved: (automationId: string) => Promise<void>;
  /** Once an earlier version of it was put back. */
  onReverted: () => void;
  onCancel: () => void;
  /** Whether its earlier versions are shown: to whoever sees every field. */
  earlier: boolean;
}) {
  const { t } = useLingui();
  const refusal = useRefusal();
  const copy = useCopy();
  const table = useTableFrame();
  const labels = useLabels();
  const start = props.initial ?? props.copied;
  const [name, setName] = useState(start?.name ?? "");
  const [description, setDescription] = useState(start?.description ?? "");
  const [trigger, setTrigger] = useState<AutomationTrigger>(
    start?.trigger ?? { type: "row_created" },
  );
  const [actions, setActions] = useState<AutomationAction[]>(
    start?.actions ?? [defaultAction("update_record", table.table.id)],
  );
  // The secrets it keeps for its scripts: their values are never read
  // back, so a kept one shows empty and stays unless it is typed again. A
  // copy has none of them: each is typed for it.
  const [secrets, setSecrets] = useState<SecretDraft[]>(() =>
    (start?.secrets ?? []).map((secret) => ({
      name: secret.name,
      host: secret.host,
      value: "",
      kept: props.initial !== null,
    })),
  );
  const [busy, setBusy] = useState<"save" | "try" | null>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  /** The last trial, of the draft it took, and how many there were. */
  const [trial, setTrial] = useState<{
    result: Trial;
    draft: string;
    trigger: TriggerType;
    count: number;
  } | null>(null);
  /** A webhook's new address: shown once, here, with what it was saved as. */
  const [address, setAddress] = useState<{
    url: string;
    automationId: string;
  } | null>(null);
  // What the page holds that was not saved: leaving it asks first.
  const draft = JSON.stringify({
    name,
    description,
    trigger,
    actions,
    secrets,
  });
  const [kept, setKept] = useState(draft);
  const leave = useLeaveGuard(draft !== kept);
  /** The triggers this table's fields allow, and the one already chosen. */
  const triggers = TRIGGERS.filter((type) => {
    if (type === trigger.type) return true;
    if (type === "button") {
      return table.columns.some((column) => column.fieldType === type);
    }
    // The changes of a client's rows are not kept value by value.
    return (
      type !== "value_changed" ||
      (!table.table.external && changingFields(table.columns).length > 0)
    );
  });
  const describe = (index: number, change: { description?: string }) =>
    setActions((current) =>
      current.map((item, at) => (at === index ? { ...item, ...change } : item)),
    );
  const rowless = triggerRow(trigger.type) !== "row";
  const scripts = useScriptsOn();
  // Once a save or a trial was refused here, each part still missing says so; what
  // the trigger just chosen rules out, at once.
  const [refused, setRefused] = useState(false);
  const found = automationProblems(
    { name, trigger, actions, secrets },
    scripts,
  );
  const problems = new Set(
    found
      .filter((problem) => refused || BY_TRIGGER.has(problem.part))
      .map((problem) => problemKey(problem.at, problem.part)),
  );

  const onScreen = () => ({
    name: name.trim(),
    description: description.trim(),
    // A copy waits to be read before it does what the first one does.
    enabled: props.initial?.enabled ?? props.copied === undefined,
    trigger,
    actions,
    secrets: secrets.map((secret) => ({
      name: secret.name.trim(),
      host: secret.host.trim(),
      ...(secret.value ? { value: secret.value } : {}),
    })),
  });

  /** Sends what is on screen, once it lacks nothing. */
  function send(to: (body: ReturnType<typeof onScreen>) => Promise<void>) {
    // What the server would refuse without saying which part: said here,
    // under that part, which takes the keyboard.
    const first = found[0];
    if (first) {
      setRefused(true);
      document.getElementById(partControl(first.at, first.part))?.focus();
      return;
    }
    refusal.clear();
    void to(onScreen());
  }

  async function tryIt(body: ReturnType<typeof onScreen>) {
    setBusy("try");
    try {
      const result = await trpc.automations.try.mutate({
        tableId: table.table.id,
        automationId: props.initial?.id,
        ...body,
      });
      setTrial((last) => ({
        result,
        draft,
        trigger: trigger.type,
        count: (last?.count ?? 0) + 1,
      }));
    } catch (cause) {
      refusal.say(cause);
    } finally {
      setBusy(null);
    }
  }

  async function save(body: ReturnType<typeof onScreen>) {
    setBusy("save");
    try {
      const saved = props.initial
        ? await trpc.automations.update.mutate({
            automationId: props.initial.id,
            ...body,
          })
        : await trpc.automations.create.mutate({
            tableId: table.table.id,
            ...body,
          });
      setKept(draft);
      setSavedAt(new Date());
      if (saved.webhookUrl) {
        setAddress({ url: saved.webhookUrl, automationId: saved.id });
        return;
      }
      if (!props.initial) leave.release();
      await props.onSaved(saved.id);
    } catch (cause) {
      refusal.say(cause);
    } finally {
      setBusy(null);
    }
  }

  async function renew() {
    if (!props.initial) return;
    try {
      const renewed = await trpc.automations.renewWebhook.mutate({
        automationId: props.initial.id,
      });
      setAddress({ url: renewed.webhookUrl, automationId: props.initial.id });
    } catch (cause) {
      refusal.say(cause);
    }
  }

  if (address) {
    return (
      <div className="flex flex-col gap-3 text-sm">
        <p>{t`Here is this webhook's address. Copy it now: it will not be shown again.`}</p>
        <div className="flex gap-2">
          <Input
            readOnly
            aria-label={t`Webhook address`}
            value={address.url}
            onFocus={(event) => event.target.select()}
          />
          <Button
            size="icon"
            variant="outline"
            aria-label={t`Copy the address`}
            onClick={() => copy(address.url, t`Address copied`)}
          >
            <Copy className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        <AddressAnswers own={answersCall(actions)} />
        <CodeSample
          text={`curl -X POST -H "Content-Type: application/json" \\\n  "${address.url}" \\\n  -d '{"name":"Ana"}'`}
        />
        <p className="text-muted-foreground">
          {t`This call gives the name Ana to the automation, as ${"{{body_name}}"}.`}
        </p>
        <div className="flex justify-end">
          <Button
            onClick={() => {
              if (!props.initial) leave.release();
              void props.onSaved(address.automationId);
              setAddress(null);
            }}
          >
            {t`Done`}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Problems value={problems}>
      <Editing value={props.initial?.id}>
        {leave.guard}
        <div className="flex flex-col gap-3 text-sm">
          {props.copied ? (
            <p className="text-muted-foreground">
              {t`Once saved, this copy stays off until you switch it on in the list.`}{" "}
              {props.copied.secrets.length > 0
                ? t`The values of its secrets are not copied: type them again.`
                : null}
            </p>
          ) : null}
          <NameField name={name} onChange={setName} />
          <DescriptionField
            description={description}
            onChange={setDescription}
          />
          {start ? <FieldsGoneNotice automation={start} /> : null}
          {props.initial ? (
            <CallsStoppedNotice automation={props.initial} />
          ) : null}
          <section className="flex flex-col gap-2 rounded-sm border border-border p-3">
            <Label htmlFor="automation-trigger">{t`When`}</Label>
            <Select
              id="automation-trigger"
              className="w-full max-w-sm"
              value={trigger.type}
              onChange={(event) => {
                const next = defaultTrigger(
                  event.target.value as TriggerType,
                  table.columns,
                );
                setTrigger(next);
              }}
            >
              {triggers.map((type) => (
                <option key={type} value={type}>
                  {labels.trigger(type)}
                </option>
              ))}
            </Select>
            <TriggerEditor
              trigger={trigger}
              answers={answersCall(actions)}
              calledBy={props.initial?.calledBy ?? 0}
              onChange={setTrigger}
            />
            {trigger.type === "webhook" &&
            props.initial?.trigger.type === "webhook" ? (
              <Button
                size="xs"
                variant="outline"
                className="self-start"
                onClick={() => void renew()}
              >
                {t`New address (the old one stops working)`}
              </Button>
            ) : null}
          </section>
          {actions.map((action, index) => (
            <section
              key={index}
              className="flex flex-col gap-2 rounded-sm border border-border p-3"
            >
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-xs font-medium text-muted-foreground">
                  {t`Then (${{ index: index + 1 }})`}
                </span>
                <ActionPicker
                  at={`a${String(index)}`}
                  types={ACTIONS.filter(
                    (type) =>
                      type === action.type ||
                      (type === "answer"
                        ? trigger.type === "webhook" &&
                          index === actions.length - 1
                        : !rowless || !ROW_ACTIONS.has(type)),
                  )}
                  value={action.type}
                  className="h-8 w-60 min-w-0 text-xs"
                  onChange={(type) =>
                    setActions((current) =>
                      current.map((item, at) =>
                        at === index
                          ? inPlaceOf(defaultAction(type, table.table.id), item)
                          : item,
                      ),
                    )
                  }
                />
                <span className="flex-1" />
                <DescribeStep
                  step={action}
                  onChange={(change) => describe(index, change)}
                />
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Remove action`}
                  disabled={actions.length === 1}
                  onClick={() =>
                    setActions((current) =>
                      current.filter((_, at) => at !== index),
                    )
                  }
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <StepDescription
                step={action}
                onChange={(change) => describe(index, change)}
              />
              <PartMissing at={`a${String(index)}`} part="code" />
              <PartMissing at={`a${String(index)}`} part="row" />
              <PartMissing at={`a${String(index)}`} part="clock" />
              <PartMissing at={`a${String(index)}`} part="caller" />
              <PartMissing at={`a${String(index)}`} part="last" />
              <PartMissing at={`a${String(index)}`} part="slow" />
              <ActionEditor
                at={`a${String(index)}`}
                action={action}
                rowless={triggerRow(trigger.type) === "none"}
                onChange={(next) =>
                  setActions((current) =>
                    current.map((item, at) => (at === index ? next : item)),
                  )
                }
              />
            </section>
          ))}
          {hasScript(actions) || hasCall(actions) || secrets.length > 0 ? (
            <SecretsEditor secrets={secrets} onChange={setSecrets} />
          ) : null}
          {actions.length < MAX_AUTOMATION_ACTIONS ? (
            <div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setActions((current) => {
                    const added = defaultAction(
                      rowless ? "send_email" : "update_record",
                      table.table.id,
                    );
                    // An answer stays the last.
                    const end = current.at(-1);
                    return end?.type === "answer"
                      ? [...current.slice(0, -1), added, end]
                      : [...current, added];
                  })
                }
              >
                <Plus className="h-4 w-4" aria-hidden />
                {t`Add an action`}
              </Button>
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">
            {t`Values you can use in texts:`}{" "}
            <Keys
              names={[
                ...triggerKeys(trigger.type),
                ...(triggerRow(trigger.type) === "none"
                  ? []
                  : table.columns.map((column) => column.name)),
                ...(trigger.type === "webhook"
                  ? ["body", `body_<${t`field`}>`]
                  : []),
                ...(makesLinks(actions) ? [LINK_KEY] : []),
                ...(hasScript(actions) ? [`script_<${t`key`}>`] : []),
              ]}
            />
            .{" "}
            {t`The automation acts with your access; every write is recorded in the audit trail.`}
          </p>
          <Refusal text={refusal.text} />
          <div className="flex flex-wrap items-center justify-end gap-2">
            <SaveState
              status={busy === "save" ? "saving" : savedAt ? "saved" : "idle"}
              savedAt={savedAt}
            />
            <Button
              variant="ghost"
              onClick={() => {
                // Cancel leaves what was changed on purpose: nothing to ask.
                leave.release();
                props.onCancel();
              }}
            >
              {t`Cancel`}
            </Button>
            <Button
              variant="outline"
              onClick={() => send(tryIt)}
              disabled={busy !== null}
            >
              {busy === "try" ? (
                <Spinner />
              ) : (
                <FlaskConical className="h-4 w-4" aria-hidden />
              )}
              {t`Try`}
            </Button>
            <Button onClick={() => send(save)} disabled={busy !== null}>
              {busy === "save" ? <Spinner /> : null}
              {t`Save`}
            </Button>
          </div>
          <div role="status">
            {trial ? (
              <TrialResult
                key={trial.count}
                trial={trial.result}
                trigger={trial.trigger}
                changed={trial.draft !== draft}
              />
            ) : null}
          </div>
          {props.initial && props.earlier ? (
            <Earlier
              kind="automation"
              id={props.initial.id}
              tableId={table.table.id}
              seen={() => ({
                name: props.initial?.name,
                description: props.initial?.description,
                enabled: props.initial?.enabled,
                trigger: props.initial?.trigger,
                actions: props.initial?.actions,
              })}
              onReverted={props.onReverted}
            />
          ) : null}
        </div>
      </Editing>
    </Problems>
  );
}

/** The automation's name, and what it says while it has none. */
function NameField(props: { name: string; onChange: (name: string) => void }) {
  const { t } = useLingui();
  const part = usePart("", "name");
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={part.id}>{t`Name`}</Label>
      <Input
        {...part.props}
        maxLength={100}
        value={props.name}
        onChange={(event) => props.onChange(event.target.value)}
      />
      <PartMissing at="" part="name" />
    </div>
  );
}

/**
 * A table's automations, as a page under the table's address: the list on
 * the left, the automation open on the right with its own address (its
 * settings, or its runs), so that a link to one can be shared and the
 * browser's back goes back.
 */
export function AutomationsPage(props: {
  /** The automation open: its id, `new` for one being made, or none. */
  automationId?: string;
  /** Its runs rather than its settings. */
  runs: boolean;
  /** The automation a new one is copied from. */
  from?: string | undefined;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const errorText = useErrorText();
  const refusal = useRefusal();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const table = useTableFrame();
  const labels = useLabels();
  const options = api.automations.list.queryOptions({
    tableId: table.table.id,
  });
  const list = useQuery(options);
  // The automation about to be deleted, once that is confirmed.
  const [removing, setRemoving] = useState<Automation | null>(null);
  // Bumped when an earlier version is put back: the editor reads it anew.
  const [version, setVersion] = useState(0);
  // An automation run by hand, one at a time: the server answers once it
  // ran, and a second click would send its mail and its calls again.
  const runs = useSubmitGuard();
  const [runningId, setRunningId] = useState<string | null>(null);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: options.queryKey });
  const at = (automationId?: string, runs = false) =>
    navigate({
      to: "/b/$baseId/t/$tableId/automations/{-$automationId}",
      params: { baseId: table.baseId, tableId: table.table.id, automationId },
      search: runs ? { runs: true } : {},
    });
  const copyOf = (automationId: string) =>
    navigate({
      to: "/b/$baseId/t/$tableId/automations/{-$automationId}",
      params: {
        baseId: table.baseId,
        tableId: table.table.id,
        automationId: "new",
      },
      search: { from: automationId },
    });
  async function act(action: () => Promise<unknown>) {
    refusal.clear();
    try {
      await action();
      await refresh();
    } catch (cause) {
      refusal.say(cause);
    }
  }
  const automations = list.data?.automations ?? [];
  // Those that name a field hidden from the reader: counted, never shown.
  const withheld = list.data?.withheld ?? 0;
  const opened =
    props.automationId && props.automationId !== "new"
      ? automations.find((automation) => automation.id === props.automationId)
      : undefined;
  // A new one that starts as a copy: the first one, under another name.
  const from =
    props.automationId === "new" && props.from
      ? automations.find((automation) => automation.id === props.from)
      : undefined;
  const copied = from && {
    ...from,
    name: copyName(
      from.name,
      automations.map((automation) => automation.name),
      madeNames(locale),
    ),
  };
  const linkTo = (automationId: string, runs: boolean) => ({
    to: "/b/$baseId/t/$tableId/automations/{-$automationId}" as const,
    params: { baseId: table.baseId, tableId: table.table.id, automationId },
    search: runs ? { runs: true } : {},
  });
  const pane =
    props.automationId === "new" && (copied || !props.from) ? (
      <>
        <h2 className={sectionHeading("break-words")}>
          {from ? t`Copy of ${{ name: from.name }}` : t`New automation`}
        </h2>
        <AutomationEditor
          key={`new:${props.from ?? ""}`}
          initial={null}
          copied={copied}
          onSaved={async (automationId) => {
            await refresh();
            await at(automationId);
          }}
          onReverted={() => undefined}
          onCancel={() => void at()}
          earlier={false}
        />
      </>
    ) : opened ? (
      <>
        <h2 className={sectionHeading("break-words")}>{opened.name}</h2>
        <nav
          aria-label={t`What to show of the automation`}
          className="flex gap-1 border-b border-rule"
        >
          {[
            { runs: false, label: t`Settings` },
            { runs: true, label: t`Runs` },
          ].map((tab) => (
            <Link
              key={tab.label}
              {...linkTo(opened.id, tab.runs)}
              aria-current={props.runs === tab.runs ? "page" : undefined}
              className={cn(
                "-mb-px border-b-2 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring",
                props.runs === tab.runs
                  ? "border-primary font-medium text-foreground"
                  : "border-unseen text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
        {props.runs ? (
          <RunsList
            key={opened.id}
            automationId={opened.id}
            trigger={opened.trigger.type}
          />
        ) : (
          <AutomationEditor
            key={`${opened.id}:${version}`}
            initial={opened}
            onSaved={() => refresh()}
            onReverted={() =>
              void refresh().then(() => setVersion((count) => count + 1))
            }
            onCancel={() => void at()}
            earlier={list.data?.earlier === true}
          />
        )}
      </>
    ) : props.automationId && list.isFetching ? (
      <Loading>
        <SkeletonRows rows={3} columns={1} />
      </Loading>
    ) : props.automationId && list.isSuccess ? (
      <EmptyState
        title={t`This automation is not there any more.`}
        description={t`It was deleted, or it belongs to another table.`}
      />
    ) : list.isSuccess ? (
      <EmptyState
        title={
          automations.length > 0
            ? t`Choose an automation to read or change it.`
            : withheld > 0
              ? t`Every automation of this table names fields you do not see.`
              : t`No automations on this table.`
        }
        description={t`An automation does something when a row is added, changed or deleted, on a schedule, or when a webhook calls it.`}
      />
    ) : null;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-[18rem_minmax(0,1fr)] md:items-start">
      <section
        aria-label={t`Automations of ${{ table: table.table.name }}`}
        className={cn(
          "flex flex-col gap-2",
          props.automationId !== undefined && "max-md:hidden",
        )}
      >
        <Button
          className="self-start"
          onClick={() => void at("new")}
          disabled={props.automationId === "new" && !props.from}
        >
          <Plus className="h-4 w-4" aria-hidden />
          {t`New automation`}
        </Button>
        {list.isLoading ? (
          <Loading>
            <SkeletonRows rows={3} columns={1} />
          </Loading>
        ) : null}
        {list.isError && !list.data ? (
          <LoadFailed error={list.error} part />
        ) : null}
        {automations.length > 0 ? (
          <ul className="divide-y divide-border rounded-md border border-border text-sm">
            {automations.map((automation) => (
              <li
                key={automation.id}
                className={cn(
                  "flex items-start gap-2 px-2 py-2",
                  automation.id === props.automationId && "bg-accent",
                )}
              >
                <Checkbox
                  className="mt-0.5"
                  aria-label={t`Active: ${{ name: automation.name }}`}
                  checked={automation.enabled}
                  onChange={(event) =>
                    void act(() =>
                      trpc.automations.setEnabled.mutate({
                        automationId: automation.id,
                        enabled: event.target.checked,
                      }),
                    )
                  }
                />
                <div className="min-w-0 flex-1">
                  <Link
                    {...linkTo(automation.id, false)}
                    aria-current={
                      automation.id === props.automationId ? "page" : undefined
                    }
                    className="block rounded-sm font-medium break-words hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {automation.name}
                  </Link>
                  {automation.description ? (
                    <p className="line-clamp-2 text-xs break-words">
                      {automation.description}
                    </p>
                  ) : null}
                  <Health automation={automation} />
                  <p className="text-xs text-muted-foreground">
                    {labels.trigger(automation.trigger.type)}
                  </p>
                  <FieldsGoneNotice automation={automation} />
                  <CallsStoppedNotice automation={automation} />
                </div>
                {/* Run by hand: what waits for no row. */}
                {triggerRow(automation.trigger.type) === "none" ? (
                  <Tooltip content={t`Run now`}>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      aria-label={t`Run now: ${{ name: automation.name }}`}
                      disabled={runs.busy}
                      onClick={() =>
                        void runs.guard(async () => {
                          setRunningId(automation.id);
                          // `act` says a failure, and never throws.
                          await act(async () => {
                            const result = await trpc.automations.runNow.mutate(
                              {
                                automationId: automation.id,
                              },
                            );
                            if (result.status === "success")
                              toast.success(t`The automation ran`);
                            else
                              refusal.show(
                                t`Failed: ${{ error: result.error ? errorText(result.error) : "—" }}`,
                              );
                          });
                          setRunningId(null);
                        })
                      }
                    >
                      {runs.busy && runningId === automation.id ? (
                        <Spinner />
                      ) : (
                        <Play className="h-4 w-4" aria-hidden />
                      )}
                    </Button>
                  </Tooltip>
                ) : null}
                <Tooltip content={t`Duplicate`}>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    aria-label={t`Duplicate: ${{ name: automation.name }}`}
                    onClick={() => void copyOf(automation.id)}
                  >
                    <Copy className="h-4 w-4" aria-hidden />
                  </Button>
                </Tooltip>
                <Tooltip content={t`Delete`}>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="h-7 w-7"
                    aria-label={t`Delete: ${{ name: automation.name }}`}
                    onClick={() => setRemoving(automation)}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </Tooltip>
              </li>
            ))}
          </ul>
        ) : null}
        {withheld > 0 ? (
          <p className="text-xs text-muted-foreground">
            {plural(withheld, {
              one: "# automation names fields you do not see: someone who sees them manages it.",
              other:
                "# automations name fields you do not see: someone who sees them manages them.",
            })}
          </p>
        ) : null}
        <Refusal text={refusal.text} />
      </section>
      <section
        aria-label={t`The automation open`}
        className={cn(
          "flex min-w-0 flex-col gap-3",
          props.automationId === undefined && "max-md:hidden",
        )}
      >
        {props.automationId !== undefined ? (
          <Link
            to="/b/$baseId/t/$tableId/automations/{-$automationId}"
            params={{ baseId: table.baseId, tableId: table.table.id }}
            className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground md:hidden"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            {t`Every automation`}
          </Link>
        ) : null}
        {pane}
      </section>
      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Delete the automation “${{ name: removing.name }}”?`}
          description={[
            t`It stops at once. Its steps, the secrets it keeps, and the record of its runs go with it: a deleted automation cannot be brought back.`,
            ...(removing.calledBy > 0
              ? [
                  plural(removing.calledBy, {
                    one: "# automation calls it, and will fail at that step.",
                    other: "# automations call it, and will fail at that step.",
                  }),
                ]
              : []),
          ].join(" ")}
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            await trpc.automations.delete.mutate({
              automationId: removing.id,
            });
            if (removing.id === props.automationId) await at();
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}
