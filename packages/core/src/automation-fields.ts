/**
 * The fields an automation names, by the table each belongs to: those its
 * trigger watches or filters on, those its conditions and loops read, those
 * the dashboards it reads are filtered by, those its updates, its new rows and its imports write, those whose people it
 * notifies, those whose files it mails, and those its texts put in
 * (`{{name}}`).
 * Once one is deleted for good, every such place names `REMOVED_FIELD`, so
 * that a field made later under the old name never takes it up; a script,
 * whose code cannot be rewritten, keeps the name in `removed`. While a
 * place names a field its table no longer has (in the trash, deleted), the
 * automation does not run.
 */
import {
  actionsDone,
  daysFromToday,
  figureFields,
  hasScript,
  isResponseKey,
  isCreatedKey,
  LINK_KEY,
  DASHBOARD_KEY,
  readsDashboards,
  makesCalls,
  makesLinks,
  makesRows,
  stepsOf,
  tablesNamed,
  TEMPLATE_KEYS,
  triggerKeys,
  triggerRow,
  type AutomationAction,
  type AutomationStep,
  type AutomationTrigger,
  type ImportFileAction,
} from "./automation";
import type { DashboardFilter, KeptChoices } from "./dashboard-filters";
import { filterColumnNames, filterRenaming, type FilterGroup } from "./filter";
import { REMOVED_FIELD } from "./view-config";

/** What a purge rewrites and a run reads. */
export type AutomationParts = {
  tableId: string;
  trigger: AutomationTrigger;
  actions: readonly AutomationAction[];
};

/** A table's fields by name: those outside the trash, and those in it. */
export type TableFields = {
  live: ReadonlySet<string>;
  trashed: ReadonlySet<string>;
};

/** Where a key of a text is written: `{{name}}`, as `renderTemplate` reads it. */
const TEMPLATE_KEY = /\{\{\s*([A-Za-z0-9_]{1,63})\s*\}\}/g;

/** The tables whose fields an automation names: its own first. */
export function automationTables(parts: AutomationParts): string[] {
  return [
    ...new Set([
      parts.tableId,
      ...tablesNamed(parts.actions),
      ...stepsOf(parts.actions).flatMap((step) =>
        chosenOn(step).map(({ tableId }) => tableId),
      ),
    ]),
  ];
}

/** The fields that what a step chooses of a dashboard's filters reads. */
function chosenOn(step: AutomationStep): DashboardFilter["fields"] {
  return step.type === "read_dashboard"
    ? Object.values(step.filters ?? {}).flatMap(({ fields }) => fields)
    : [];
}

/** The choices of a dashboard's filters once `name`, of `tableId`, is gone. */
function forgetInChoices(
  kept: KeptChoices,
  tableId: string,
  name: string,
): KeptChoices {
  return Object.fromEntries(
    Object.entries(kept).map(([id, { choice, fields }]) => [
      id,
      {
        choice,
        fields: fields.map((field) =>
          field.tableId === tableId && field.column === name
            ? { tableId, column: REMOVED_FIELD }
            : field,
        ),
      },
    ]),
  );
}

/** The texts a step fills with a row's values. */
function stepTexts(step: AutomationStep): string[] {
  switch (step.type) {
    case "update_record":
    case "create_record":
      return Object.values(step.values);
    case "send_email":
      return [
        step.to,
        ...(step.cc === undefined ? [] : [step.cc]),
        ...(step.replyTo === undefined ? [] : [step.replyTo]),
        step.subject,
        step.body,
      ];
    case "call_webhook":
      return [
        step.url,
        ...(step.body === undefined ? [] : [step.body]),
        ...Object.values(step.headers ?? {}),
      ];
    case "send_slack":
      return [step.message];
    case "send_teams":
      return [step.message, ...(step.title === undefined ? [] : [step.title])];
    case "notify":
      return [step.message];
    case "answer":
      return [step.body];
    case "delete_record":
    case "make_link":
    case "read_dashboard":
    case "run_script":
    case "call_automation":
      return [];
  }
}

/** The keys a text puts in. */
function textKeys(text: string): string[] {
  return [...text.matchAll(TEMPLATE_KEY)].map((match) => match[1] ?? "");
}

/** Whether a script's code names `name` as a word of its own. */
function codeNames(code: string, name: string): boolean {
  // A field's name is letters, digits and underscores (`COLUMN_NAME`).
  return new RegExp(`(?<![A-Za-z0-9_$])${name}(?![A-Za-z0-9_$])`).test(code);
}

/** A text whose keys `name` name `REMOVED_FIELD` instead. */
export function forgetInText(text: string, name: string): string {
  return text.replace(TEMPLATE_KEY, (match, key: string) =>
    key === name ? `{{${REMOVED_FIELD}}}` : match,
  );
}

/** Names whose `name` is `REMOVED_FIELD`: two deleted under one mark are one. */
export function forgetInNames(
  names: readonly string[],
  name: string,
): string[] {
  return [
    ...new Set(names.map((field) => (field === name ? REMOVED_FIELD : field))),
  ];
}

/** Values to write whose field `name` is `REMOVED_FIELD`, and whose texts too. */
function forgetInValues(
  values: Readonly<Record<string, string>>,
  name: string | null,
  inTexts: string | null,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [field, text] of Object.entries(values)) {
    const key = field === name ? REMOVED_FIELD : field;
    const kept = inTexts === null ? text : forgetInText(text, inTexts);
    // Two fields deleted under one mark: the first keeps its place.
    if (!Object.hasOwn(next, key)) next[key] = kept;
  }
  return next;
}

/** An import whose field `name` is `REMOVED_FIELD`, its column kept named. */
function forgetInImport(
  action: ImportFileAction,
  name: string,
): ImportFileAction {
  const fields: ImportFileAction["fields"] = [];
  for (const field of action.fields) {
    const column = field.column === name ? REMOVED_FIELD : field.column;
    // Two fields deleted under one mark: the first keeps its place.
    if (!fields.some((kept) => kept.column === column)) {
      fields.push({ ...field, column });
    }
  }
  return {
    ...action,
    fields,
    key: action.key === name ? REMOVED_FIELD : action.key,
  };
}

/**
 * An automation once `name`, a field of `tableId`, is deleted for good,
 * or null when it names it nowhere. `tableId` may be the automation's own
 * table, one its loops go through, or one it makes rows in; a script names
 * the field when its code holds the name as a word, whichever table: unless
 * it is handed no row of `tableId`, and another table has a field of that name
 * (`namedElsewhere`), which it may as well read.
 */
export function forgetFieldInAutomation(
  parts: AutomationParts,
  tableId: string,
  name: string,
  namedElsewhere = false,
): { trigger: AutomationTrigger; actions: AutomationAction[] } | null {
  const own = parts.tableId === tableId;
  const filter = (group: FilterGroup, on: boolean) =>
    on ? filterRenaming(group, name, REMOVED_FIELD) : group;
  let trigger = parts.trigger;
  if (own && trigger.type === "row_updated" && trigger.columns) {
    trigger = { ...trigger, columns: forgetInNames(trigger.columns, name) };
  } else if (trigger.type === "enters_filter") {
    trigger = { ...trigger, filter: filter(trigger.filter, own) };
  } else if (
    own &&
    (trigger.type === "button" || trigger.type === "value_changed") &&
    trigger.column === name
  ) {
    trigger = { ...trigger, column: REMOVED_FIELD };
  } else if (own && trigger.type === "figure_passes") {
    trigger = {
      ...trigger,
      ...(trigger.column === name ? { column: REMOVED_FIELD } : {}),
      ...(trigger.filter ? { filter: filter(trigger.filter, own) } : {}),
    };
  }
  /**
   * A step about the rows of `rowsOf`, its texts reading the values of
   * `reads` (a loop's step reads its row's and the trigger's).
   */
  const step = (
    item: AutomationStep,
    rowsOf: string,
    reads: boolean,
  ): AutomationStep => {
    const inTexts = reads ? name : null;
    const text = (value: string) =>
      inTexts === null ? value : forgetInText(value, inTexts);
    switch (item.type) {
      case "update_record":
        return {
          ...item,
          values: forgetInValues(
            item.values,
            rowsOf === tableId ? name : null,
            inTexts,
          ),
        };
      case "create_record":
        return {
          ...item,
          values: forgetInValues(
            item.values,
            item.tableId === tableId ? name : null,
            inTexts,
          ),
        };
      case "send_email":
        return {
          ...item,
          to: text(item.to),
          ...(item.cc === undefined ? {} : { cc: text(item.cc) }),
          ...(item.replyTo === undefined
            ? {}
            : { replyTo: text(item.replyTo) }),
          subject: text(item.subject),
          body: text(item.body),
          ...(item.attachments && rowsOf === tableId
            ? { attachments: forgetInNames(item.attachments, name) }
            : {}),
        };
      case "call_webhook":
        return {
          ...item,
          url: text(item.url),
          ...(item.body === undefined ? {} : { body: text(item.body) }),
          ...(item.headers === undefined
            ? {}
            : {
                headers: Object.fromEntries(
                  Object.entries(item.headers).map(([name, value]) => [
                    name,
                    text(value),
                  ]),
                ),
              }),
        };
      case "send_slack":
        return { ...item, message: text(item.message) };
      case "send_teams":
        return {
          ...item,
          message: text(item.message),
          ...(item.title === undefined ? {} : { title: text(item.title) }),
        };
      case "notify":
        return {
          ...item,
          message: text(item.message),
          ...(item.columns && rowsOf === tableId
            ? { columns: forgetInNames(item.columns, name) }
            : {}),
        };
      case "run_script":
        return (reads || !namedElsewhere) &&
          codeNames(item.code, name) &&
          !item.removed?.includes(name)
          ? { ...item, removed: [...(item.removed ?? []), name] }
          : item;
      case "answer":
        return { ...item, body: text(item.body) };
      case "read_dashboard":
        return item.filters
          ? { ...item, filters: forgetInChoices(item.filters, tableId, name) }
          : item;
      case "delete_record":
      case "make_link":
      case "call_automation":
        return item;
    }
  };
  const steps = (
    list: readonly AutomationStep[],
    rowsOf: string,
    reads: boolean,
  ) => list.map((item) => step(item, rowsOf, reads));
  const actions = parts.actions.map((action): AutomationAction => {
    if (action.type === "branch") {
      return {
        ...branchSteps(action, (list) => steps(list, parts.tableId, own)),
        when: filter(action.when, own),
      };
    }
    if (action.type === "for_each") {
      const loops = action.tableId === tableId;
      return {
        ...action,
        ...(action.filter ? { filter: filter(action.filter, loops) } : {}),
        actions: steps(action.actions, action.tableId, own || loops),
      };
    }
    if (action.type === "import_file") {
      return own ? forgetInImport(action, name) : action;
    }
    if (action.type === "wait") {
      return action.until
        ? { ...action, until: filter(action.until, own) }
        : action;
    }
    return step(action, parts.tableId, own);
  });
  const next = { trigger, actions };
  return JSON.stringify(next) ===
    JSON.stringify({ trigger: parts.trigger, actions: parts.actions })
    ? null
    : next;
}

/** Why an automation does not run, from the fields it names. */
export type FieldsGone = {
  /** A place names a field its table no longer has: in the trash, deleted. */
  fields: boolean;
  /** Fields deleted for good that a script may name, until it is saved. */
  script: string[];
};

/**
 * Whether an automation names a field its table no longer has, read
 * against `fields` (a table it does not know is left to the run, which
 * refuses it). A text's key is only a field when one of its tables has or
 * had it: `{{record_id}}` and a webhook's `{{body_…}}` are not. An action
 * set aside holds nothing back.
 */
export function automationFieldsGone(
  parts: AutomationParts,
  fields: (tableId: string) => TableFields | undefined,
): FieldsGone {
  const script = new Set<string>();
  let gone = false;
  const lacks = (tableId: string, names: Iterable<string>) => {
    const table = fields(tableId);
    if (!table) return;
    for (const name of names) {
      if (!table.live.has(name)) gone = true;
    }
  };
  const filter = (tableId: string, group: FilterGroup | undefined) => {
    if (group) lacks(tableId, filterColumnNames(group));
  };
  /** A text's key that names a field its tables no longer have. */
  const keyGone = (key: string, tables: readonly string[]) => {
    if (key === REMOVED_FIELD) return true;
    const known = tables.flatMap((id) => fields(id) ?? []);
    return (
      known.some((table) => table.trashed.has(key)) &&
      !known.some((table) => table.live.has(key))
    );
  };
  const steps = (
    list: readonly AutomationStep[],
    rowsOf: string,
    tables: readonly string[],
  ) => {
    for (const step of list) {
      if (step.type === "update_record")
        lacks(rowsOf, Object.keys(step.values));
      if (step.type === "create_record") {
        lacks(step.tableId, Object.keys(step.values));
      }
      for (const { tableId, column } of chosenOn(step)) {
        lacks(tableId, [column]);
      }
      if (step.type === "notify") lacks(rowsOf, step.columns ?? []);
      if (step.type === "send_email") lacks(rowsOf, step.attachments ?? []);
      if (step.type === "run_script") {
        for (const name of step.removed ?? []) script.add(name);
      }
      if (
        stepTexts(step).some((text) =>
          textKeys(text).some((key) => keyGone(key, tables)),
        )
      ) {
        gone = true;
      }
    }
  };
  const own = parts.tableId;
  const { trigger } = parts;
  if (trigger.type === "row_updated") lacks(own, trigger.columns ?? []);
  if (trigger.type === "enters_filter") filter(own, trigger.filter);
  if (trigger.type === "figure_passes") lacks(own, figureFields(trigger));
  if (trigger.type === "button" || trigger.type === "value_changed") {
    lacks(own, [trigger.column]);
  }
  for (const action of actionsDone(parts.actions)) {
    if (action.type === "branch") {
      filter(own, action.when);
      steps([...action.then, ...(action.otherwise ?? [])], own, [own]);
    } else if (action.type === "for_each") {
      filter(action.tableId, action.filter);
      steps(action.actions, action.tableId, [action.tableId, own]);
    } else if (action.type === "import_file") {
      lacks(
        own,
        action.fields.map((field) => field.column),
      );
    } else if (action.type === "wait") {
      filter(own, action.until);
    } else steps([action], own, [own]);
  }
  return { fields: gone, script: [...script] };
}

/** Anything written between two pairs of braces, a name or not. */
const PUT_IN = /\{\{([^{}]{1,200})\}\}/g;

/**
 * What the automation's texts put in that nothing gives: no field of the
 * row they are about, no key of the run, no field of a webhook's body or of
 * what a call was answered, no value of a script, no link and no row made
 * before. The run would leave a hole there, or the braces. What an action set
 * aside would give, nothing gives, and its own texts are not read. Where
 * `parts` holds some of an automation's actions, `among` are all of them, set
 * aside or not: what any of them gives is given.
 */
export function unknownTextKeys(
  parts: AutomationParts,
  fields: (tableId: string) => TableFields | undefined,
  among?: readonly AutomationAction[],
): string[] {
  const { type } = parts.trigger;
  // Without a row, the table's fields have no value to give.
  const own = triggerRow(type) === "none" ? [] : [parts.tableId];
  // A file's import gives none: its address is read as it is written.
  const actions = actionsDone(parts.actions);
  const givers = among ?? actions;
  const scripted = hasScript(givers);
  const linked = makesLinks(givers);
  const boards = readsDashboards(givers);
  const called = makesCalls(givers);
  // Whether a row was made by then, among the actions a text comes after.
  let made = among !== undefined && makesRows(among);
  const unknown = new Set<string>();
  const read = (
    list: readonly AutomationStep[],
    tables: readonly string[],
    keys: readonly string[],
  ) => {
    const known = tables.map((id) => fields(id));
    // A table it does not know is left to the run, which refuses it.
    if (known.includes(undefined)) return;
    for (const step of list) {
      for (const text of stepTexts(step)) {
        // Another system's own braces may travel in what is posted to it,
        // never in the address.
        const written =
          step.type === "call_webhook" && text !== step.url
            ? TEMPLATE_KEY
            : PUT_IN;
        for (const [, inside = ""] of text.matchAll(written)) {
          const key = inside.trim();
          const gives =
            keys.includes(key) ||
            daysFromToday(key) !== null ||
            known.some((table) => table?.live.has(key)) ||
            (type === "webhook" && /^body(_\w+)?$/.test(key)) ||
            (scripted && /^script_\w+$/.test(key)) ||
            (linked && key === LINK_KEY) ||
            (boards && key === DASHBOARD_KEY) ||
            (made && isCreatedKey(key)) ||
            (called && isResponseKey(key));
          if (!gives) unknown.add(key);
        }
      }
      if (step.type === "create_record") made = true;
    }
  };
  /** Reads a list whose rows made are not those of the actions after it. */
  const readApart = (...of: Parameters<typeof read>) => {
    const before = made;
    read(...of);
    const within = made;
    made = before;
    return within;
  };
  const keys = triggerKeys(type);
  for (const action of actions) {
    if (action.type === "branch") {
      // One side is taken, and what it made is there for what comes after.
      const sides = [action.then, action.otherwise ?? []].map((side) =>
        readApart(side, own, keys),
      );
      made = sides.includes(true);
    } else if (action.type === "for_each") {
      // The loop's row is there whatever started the run; what is made for
      // it ends with it.
      readApart(
        action.actions,
        [action.tableId, ...own],
        [...TEMPLATE_KEYS, ...keys],
      );
    } else read(stepsOf([action]), own, keys);
  }
  return [...unknown];
}

/** The days its texts name, `today_plus_14`, each with how far it is. */
export function daysNamed(
  actions: readonly AutomationAction[],
): Map<string, number> {
  const named = new Map<string, number>();
  for (const key of stepsOf(actions).flatMap(stepTexts).flatMap(textKeys)) {
    const days = daysFromToday(key);
    if (days !== null) named.set(key, days);
  }
  return named;
}

/** Every key its texts write. */
export function keysNamed(
  actions: readonly AutomationAction[],
): ReadonlySet<string> {
  return new Set(stepsOf(actions).flatMap(stepTexts).flatMap(textKeys));
}

/** What they write of a call's answer: `http_status`, `response_id`. */
export function responseKeysNamed(
  actions: readonly AutomationAction[],
): string[] {
  return [...keysNamed(actions)].filter((key) => isResponseKey(key));
}

/** Whether they write a field of what a call was answered, and not its text alone. */
export function writesAnswerFields(
  actions: readonly AutomationAction[],
): boolean {
  return responseKeysNamed(actions).some((key) => key.startsWith("response_"));
}

type Branch = Extract<AutomationAction, { type: "branch" }>;

/** A branch whose lists of steps, `then` and `otherwise`, are mapped. */
function branchSteps(
  action: Branch,
  map: (list: readonly AutomationStep[]) => AutomationStep[],
): Branch {
  return {
    ...action,
    then: map(action.then), // NOSONAR: a stored JSON key holding steps, never a function
    ...(action.otherwise ? { otherwise: map(action.otherwise) } : {}),
  };
}

type ScriptStep = Extract<AutomationStep, { type: "run_script" }>;

/** An automation's actions with each of its scripts changed. */
function withScripts(
  actions: readonly AutomationAction[],
  change: (script: ScriptStep) => ScriptStep,
): AutomationAction[] {
  const clean = (step: AutomationStep): AutomationStep =>
    step.type === "run_script" ? change(step) : step;
  return actions.map((action): AutomationAction => {
    if (action.type === "branch") {
      return branchSteps(action, (list) => list.map(clean));
    }
    if (action.type === "for_each") {
      return { ...action, actions: action.actions.map(clean) };
    }
    if (action.type === "import_file" || action.type === "wait") return action;
    return clean(action);
  });
}

/** An automation's actions as saved: whoever saves a script has read it. */
export const withoutScriptMarks = (
  actions: readonly AutomationAction[],
): AutomationAction[] =>
  withScripts(actions, ({ removed: _read, ...script }) => script);

/** An automation's actions with nothing in their scripts. */
export const withoutScriptCode = (
  actions: readonly AutomationAction[],
): AutomationAction[] =>
  withScripts(actions, (script) => ({ ...script, code: "" }));
