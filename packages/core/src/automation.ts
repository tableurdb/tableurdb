import { z } from "zod";
import {
  filterColumnNames,
  type FilterGroup,
  filterGroupSchema,
} from "./filter";
import { isTimeZone, OPTION_NAME_CHARS } from "./field-config";
import {
  callHeaderRefusal,
  headerValueSchema,
  isAllowedCallHeader,
  MAX_CALL_HEADERS,
} from "./http-header";
import { columnNameSchema } from "./names";
import { cellText } from "./csv";
import { type DashboardFilter, keptChoicesSchema } from "./dashboard-filters";
import { compareDecimals, isDecimalString, numberToDecimal } from "./decimal";
import { AppError } from "./errors";
import { ceilingOf } from "./limits";
import { LOCALES } from "./locales";
import { ownValue } from "./own-value";
import { cutTo } from "./plain-text";
import { AGGREGATE_FNS, type AggregateFn } from "./query/read";
import { descriptionSchema } from "./schemas";

export { MAX_CALL_HEADERS };

/** Actions at the top of an automation. */
export const MAX_AUTOMATION_ACTIONS = ceilingOf("automation.max_actions");
/** Actions inside one branch or one loop. */
export const MAX_NESTED_ACTIONS = ceilingOf("automation.max_nested_actions");
/** Rows one loop goes through, at most. */
export const MAX_LOOP_ROWS = ceilingOf("automation.max_loop_rows");
/** Characters of one script, at most. */
export const MAX_SCRIPT_LENGTH = ceilingOf("automation.max_script_chars");
/** Secrets one automation keeps for its scripts, at most. */
export const MAX_AUTOMATION_SECRETS = ceilingOf("automation.max_secrets");
/** People one step notifies, at most: those it names and those its row does. */
export const MAX_NOTIFIED_PEOPLE = ceilingOf("automation.notified_people");
/** Days one step waits, at most. */
export const MAX_WAIT_DAYS = ceilingOf("automation.wait_days");

const templateSchema = z.string().max(10_000);

/** How a call is made; `POST` when it says nothing. */
export const CALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type CallMethod = (typeof CALL_METHODS)[number];

/** What every action may carry, whatever it does. */
const ofAnyAction = {
  /** What it is there for, in words; none when it is left empty. */
  description: descriptionSchema
    .transform((text) => text || undefined)
    .optional(),
  /** Kept as it is, and passed over by the runs until it is put back. */
  aside: z.literal(true).optional(),
};

/**
 * What comes after goes on when it fails (ADR 0284): the next action; for a
 * branch, what is after it; for a loop, its next row. Absent, the run stops.
 */
const passable = { goOn: z.literal(true).optional() };

/** Headers one HTTPS call of an automation may set (ADR 0223). */
const automationHeadersSchema = z
  .record(z.string(), headerValueSchema(1_000))
  .refine(
    (headers) =>
      Object.keys(headers).length <= MAX_CALL_HEADERS &&
      Object.keys(headers).every(isAllowedCallHeader),
    { error: "Invalid automation" },
  );
const valuesSchema = z
  .record(columnNameSchema, z.string().max(4_000))
  .refine((values) => Object.keys(values).length <= 50, {
    error: "Invalid automation",
  });

/** Options by name, `""` a field without one; none named means any. */
const optionsLeftOrTakenSchema = z
  .array(z.string().max(OPTION_NAME_CHARS))
  .max(200);

/** The minutes a schedule may leave between runs: they divide the hour. */
export const SCHEDULE_MINUTES = [5, 10, 15, 20, 30] as const;

/** A secret's name, as a script writes it: `{{secret.NAME}}`. */
const secretNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);

/** The header a call proves itself with, as whoever sends it names it. */
const proofHeaderSchema = z
  .string()
  .trim()
  .refine((name) => callHeaderRefusal(name) !== "name");

/**
 * How a call to an automation's address proves who sends it (ADR 0288), with
 * a secret both sides hold: one the automation keeps, by its name, and sends
 * nowhere.
 */
const callProofSchema = z.discriminatedUnion("type", [
  /** Signed as Standard Webhooks writes it: over its id, its time and its body. */
  z.object({ type: z.literal("signed"), secret: secretNameSchema }).strict(),
  /** A header holds the HMAC-SHA256 of its body, in hexadecimal or in base64. */
  z
    .object({
      type: z.literal("body_signed"),
      header: proofHeaderSchema,
      secret: secretNameSchema,
    })
    .strict(),
  /** A header holds the secret itself. */
  z
    .object({
      type: z.literal("header"),
      header: proofHeaderSchema,
      secret: secretNameSchema,
    })
    .strict(),
]);

export type CallProof = z.infer<typeof callProofSchema>;

/** The figures that give a number, which may pass another. */
export const FIGURE_MEASURES = AGGREGATE_FNS.filter(
  (fn): fn is Exclude<AggregateFn, "earliest" | "latest"> =>
    fn !== "earliest" && fn !== "latest",
);

/** How a figure is held to a value, in the words of a filter. */
export const FIGURE_COMPARISONS = ["lt", "lte", "gte", "gt"] as const;

export const automationTriggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("row_created") }).strict(),
  z
    .object({
      type: z.literal("row_updated"),
      /** Only changes to these columns; none means any change. */
      columns: z.array(columnNameSchema).max(50).optional(),
      /** A row created starts it too, whatever it holds. */
      created: z.literal(true).optional(),
    })
    .strict(),
  /** A single select goes from one of its options to another. */
  z
    .object({
      type: z.literal("value_changed"),
      column: columnNameSchema,
      before: optionsLeftOrTakenSchema.optional(),
      after: optionsLeftOrTakenSchema.optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("enters_filter"), filter: filterGroupSchema })
    .strict(),
  /**
   * A figure of the table's rows passes a value (ADR 0305): once as it does,
   * and again only after it has come back.
   */
  z
    .object({
      type: z.literal("figure_passes"),
      fn: z.enum(FIGURE_MEASURES),
      /** The field it is worked out of; none for a count of the rows. */
      column: columnNameSchema.optional(),
      /** The rows it is of; all of them when absent. */
      filter: filterGroupSchema.optional(),
      is: z.enum(FIGURE_COMPARISONS),
      /** In the figure's own unit: a duration's is the second. */
      value: z.string().max(100).refine(isDecimalString, {
        error: "Invalid automation",
      }),
    })
    .strict(),
  z
    .object({
      type: z.literal("form_submitted"),
      /** A form view of the table; any form when absent. */
      viewId: z.uuid().optional(),
      /**
       * An answer that completes a row, by a link to it (ADR 0266): without
       * it, one that adds a row.
       */
      completes: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("schedule"),
      /** `workday` is Monday to Friday. */
      every: z.enum(["minutes", "hour", "day", "workday", "week", "month"]),
      /** How many of them between two runs, for `minutes`. */
      minutes: z.literal(SCHEDULE_MINUTES).optional(),
      /** `HH:MM` for runs of a day or longer; the minute is used hourly. */
      at: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .default("09:00"),
      /** 0 is Sunday, for weekly runs. */
      weekday: z.int().min(0).max(6).optional(),
      /** For monthly runs; a month without that day runs on its last. */
      monthday: z.int().min(1).max(31).optional(),
      timeZone: z.string().max(64).refine(isTimeZone, {
        error: "Invalid automation",
      }),
    })
    .strict(),
  z.object({ type: z.literal("button"), column: columnNameSchema }).strict(),
  /** After a row is deleted: its id, and its values where the trail has them. */
  z.object({ type: z.literal("row_deleted") }).strict(),
  /**
   * After a row takes a step of its table's circuit (ADR 0130): any step,
   * or the one named by its key.
   */
  z
    .object({
      type: z.literal("step_taken"),
      transition: z
        .string()
        .regex(/^[a-z][a-z0-9_]{0,63}$/)
        .optional(),
    })
    .strict(),
  /**
   * After a comment is added to a row or to one of its cells, a reply
   * included, or after a thread is resolved: `COMMENT_KEYS` in its texts.
   */
  z
    .object({
      type: z.literal("commented"),
      on: z.enum(["added", "resolved"]),
    })
    .strict(),
  /**
   * A call to the automation's secret address (`POST /hooks/automations/<token>`):
   * its JSON body's fields as `{{body_<field>}}`. With a `proof`, only one that
   * gives it.
   */
  z
    .object({ type: z.literal("webhook"), proof: callProofSchema.optional() })
    .strict(),
  /**
   * Another automation of the base calls it about a row of this table
   * (`call_automation`, ADR 0249). Nothing else starts it.
   */
  z.object({ type: z.literal("called") }).strict(),
]);

export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;

/** An action that holds no other: what a branch or a loop runs. */
/** Where an action posts: an HTTPS address, checked again as public when it is saved and when it runs. */
const postAddressSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => value.startsWith("https://"), {
    error: "Invalid automation",
  });

/** A message to a chat channel, before the row's values are put in it. */
const chatMessageSchema = z.string().trim().min(1).max(3_000);

/** A file's address, as a person copies it: a calendar's own way included. */
const fileAddressSchema = z
  .string()
  .trim()
  .max(2_000)
  .refine((value) => /^(https|webcals?):\/\//i.test(value), {
    error: "Invalid automation",
  });

/**
 * Brings the rows of a file at an address into the automation's own table
 * (ADR 0227), read again at each run: a line whose key finds a row changes
 * it, another adds one, and a row gone from the file stays. A column is
 * named as the file names it, so that one moved in the file still finds
 * its field.
 */
const importFileSchema = z
  .object({
    ...ofAnyAction,
    ...passable,
    type: z.literal("import_file"),
    url: fileAddressSchema,
    /** Where each column of the file goes. */
    fields: z
      .array(
        z
          .object({
            header: z.string().min(1).max(200),
            column: columnNameSchema,
          })
          .strict(),
      )
      .min(1)
      .max(200),
    /** The field its rows are found by: one of `fields`. */
    key: columnNameSchema,
    /** What becomes of a row whose key left the file; it stays when absent. */
    gone: z.literal("trash").optional(),
    /** A workbook's worksheet; the first one shown when absent. */
    sheet: z.string().min(1).max(200).optional(),
    /**
     * The language of the columns the import itself names: a calendar's, and
     * those without a title. The instance's when absent.
     */
    locale: z.enum(LOCALES).optional(),
    /** Unknown select values become new options instead of refusals. */
    addOptions: z.boolean().default(true),
    decimalMark: z.enum([".", ","]).optional(),
    dayOrder: z.enum(["day-first", "month-first"]).optional(),
    /** Where a day alone starts, in a field with no zone of its own. */
    timeZone: z
      .string()
      .max(64)
      .refine(isTimeZone, { error: "Invalid automation" })
      .optional(),
    stripTextGuard: z.boolean().optional(),
  })
  .strict()
  .refine(
    ({ fields, key }) =>
      new Set(fields.map((field) => field.column)).size === fields.length &&
      new Set(fields.map((field) => field.header)).size === fields.length &&
      fields.some((field) => field.column === key),
    { error: "Invalid automation" },
  );

export type ImportFileAction = z.infer<typeof importFileSchema>;

/** Whether a status goes with an answer: neither a redirection nor an empty one. */
export function isAnswerStatus(status: number): boolean {
  return (
    Number.isInteger(status) &&
    ((status >= 200 && status < 300 && ![204, 205].includes(status)) ||
      (status >= 400 && status < 600))
  );
}

const answerStatusSchema = z
  .int()
  .refine(isAnswerStatus, { error: "Invalid automation" });

const automationStepSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("update_record"),
      values: valuesSchema,
    })
    .strict(),
  /** Deletes the row the run is about: the triggering one, or a loop's. */
  z
    .object({ ...ofAnyAction, ...passable, type: z.literal("delete_record") })
    .strict(),
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("create_record"),
      tableId: z.uuid(),
      values: valuesSchema,
    })
    .strict(),
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("send_email"),
      to: z.string().trim().min(1).max(500),
      /** Who is sent the same mail, seen by all; counted with `to`. */
      cc: z.string().trim().min(1).max(500).optional(),
      /** The one address an answer goes to, rather than the instance's own. */
      replyTo: z.string().trim().min(1).max(200).optional(),
      subject: z.string().trim().min(1).max(200),
      body: templateSchema,
      /** Fields of the step's row whose files go with it. */
      attachments: z.array(columnNameSchema).min(1).max(20).optional(),
    })
    .strict(),
  // What it is answered goes to the actions after it (`responseValues`).
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("call_webhook"),
      method: z.enum(CALL_METHODS).optional(),
      /** Its path and its query may hold keys (`renderAddress`). */
      url: postAddressSchema,
      /**
       * Sent as is after templating. When absent, a JSON summary of the row,
       * or nothing for a `DELETE`; a `GET` has none.
       */
      body: templateSchema.optional(),
      /** The body is a form's, `a=1&b={{name}}`: its values are encoded. */
      form: z.literal(true).optional(),
      /**
       * Headers of the call. A value may name a secret of this automation
       * (`{{secret.NAME}}`); the instance puts the secret in, for that host.
       */
      headers: automationHeadersSchema.optional(),
    })
    .strict()
    .refine(
      ({ method, body, form }) =>
        (method !== "GET" || body === undefined) &&
        (form === undefined || body !== undefined),
      { error: "Invalid automation" },
    ),
  // A message to a channel of Slack or Teams: the address of a webhook
  // the person made there, and a text with the row's values in it.
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("send_slack"),
      url: postAddressSchema,
      message: chatMessageSchema,
    })
    .strict(),
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("send_teams"),
      url: postAddressSchema,
      message: chatMessageSchema,
      /** The card's heading; none shows the message alone. */
      title: z.string().trim().max(200).optional(),
    })
    .strict(),
  // Tells people in the app, and by mail those who asked for it: the
  // accounts it names, and whoever its row names in fields of people.
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("notify"),
      users: z.array(z.uuid()).max(20),
      /** Fields of the step's row that hold people. */
      columns: z.array(columnNameSchema).min(1).max(20).optional(),
      message: z.string().trim().min(1).max(300),
    })
    .strict()
    .refine((step) => step.users.length > 0 || step.columns !== undefined, {
      error: "Invalid automation",
    }),
  /**
   * Makes a link by which whoever receives it completes the row, through a
   * form of its table (ADR 0267): `{{form_link}}` for the actions after it.
   */
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("make_link"),
      /** A shared form of the row's table. */
      viewId: z.uuid(),
      /** Days it opens; the longest the instance allows when absent. */
      days: z.int().min(1).max(365).optional(),
      signedInOnly: z.literal(true).optional(),
    })
    .strict(),
  /**
   * Reads a dashboard of the base as its author is shown it (ADR 0307):
   * `{{dashboard_text}}`, its figures as a text, for the actions after it.
   */
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("read_dashboard"),
      dashboardId: z.uuid(),
      /** What is chosen of its filters, by their id: none reads it all. */
      filters: keptChoicesSchema.optional(),
    })
    .strict(),
  /**
   * Runs its author's JavaScript apart from the instance (ADR 0099). The
   * script reads `input`, reads and writes records with its author's
   * rights, and what it returns is `{{script_<key>}}` for the actions
   * after it.
   */
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("run_script"),
      code: z.string().min(1).max(MAX_SCRIPT_LENGTH),
      /**
       * Fields its code may name that were deleted for good: it does not
       * run until it is saved again, which clears them.
       */
      removed: z.array(columnNameSchema).max(50).optional(),
    })
    .strict(),
  /**
   * Has another automation of the base run about this step's row (ADR
   * 0249): one that `called` starts, on the table of that row. It runs in
   * its own turn, as its own author; this one goes on without waiting.
   */
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("call_automation"),
      automationId: z.uuid(),
    })
    .strict(),
  /**
   * What the call that started the run is answered (ADR 0249): the last
   * step of an automation a `webhook` starts, which then runs while its
   * caller waits. The body is filled as a call's is (`renderBodyTemplate`).
   */
  z
    .object({
      ...ofAnyAction,
      type: z.literal("answer"),
      status: answerStatusSchema,
      body: templateSchema,
    })
    .strict(),
]);

export type AutomationStep = z.infer<typeof automationStepSchema>;

/** What a wait is counted in, each with how many make a day. */
export const WAIT_UNITS = { minutes: 1_440, hours: 24, days: 1 } as const;
export type WaitUnit = keyof typeof WAIT_UNITS;

/**
 * Leaves the actions after it for later (ADR 0278): the run then reads the
 * row again, and finds its place by the wait's `id`, whatever was changed
 * around it meanwhile. With `until`, it is over as soon as its row meets that
 * condition (ADR 0285), and its amount is the longest it waits.
 */
const waitSchema = z
  .object({
    ...ofAnyAction,
    type: z.literal("wait"),
    id: z.uuid(),
    amount: z.int().min(1),
    unit: z.enum(["minutes", "hours", "days"]),
    until: filterGroupSchema.optional(),
  })
  .strict()
  .refine(({ amount, unit }) => amount <= MAX_WAIT_DAYS * WAIT_UNITS[unit], {
    error: "Invalid automation",
  });

/** What a branch or a loop holds: a call is answered once, at the end. */
const stepsSchema = (min: number) =>
  z
    .array(automationStepSchema)
    .min(min)
    .max(MAX_NESTED_ACTIONS)
    .refine((steps) => !steps.some((step) => step.type === "answer"), {
      error: "Invalid automation",
    });

export const automationActionSchema = z.union([
  automationStepSchema,
  /**
   * Runs `then` when the row matches `when`, `otherwise` when it does not:
   * the condition is a filter, read where the rows live.
   */
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("branch"),
      when: filterGroupSchema,
      then: stepsSchema(1), // NOSONAR: a stored JSON key holding steps, never a function
      otherwise: stepsSchema(0).optional(),
    })
    .strict(),
  /**
   * Runs its actions for each row of a table of the base that `filter`
   * keeps, in order, `limit` rows at most: each action is about that row.
   */
  z
    .object({
      ...ofAnyAction,
      ...passable,
      type: z.literal("for_each"),
      tableId: z.uuid(),
      filter: filterGroupSchema.optional(),
      limit: z.int().min(1).max(MAX_LOOP_ROWS).default(MAX_LOOP_ROWS),
      actions: stepsSchema(1),
    })
    .strict(),
  importFileSchema,
  waitSchema,
]);

export type AutomationAction = z.infer<typeof automationActionSchema>;
export type WaitAction = Extract<AutomationAction, { type: "wait" }>;

/**
 * The actions that may be passed over when they fail: a wait does not, and
 * nothing follows an answer.
 */
export function mayGoOn(
  type: AutomationAction["type"],
): type is Exclude<AutomationAction["type"], "wait" | "answer"> {
  return type !== "wait" && type !== "answer";
}

/** Whether what comes after an action goes on when it fails. */
export function goesOn(action: AutomationAction): boolean {
  return "goOn" in action && action.goOn === true;
}

/** Whether the runs pass over an action, which is kept as it is. */
export function isAside(action: AutomationAction): boolean {
  return action.aside === true;
}

/** What a run does of these actions: all but those set aside, inside the others too. */
export function actionsDone(
  actions: readonly AutomationAction[],
): AutomationAction[] {
  const steps = (list: readonly AutomationStep[]) =>
    list.filter((step) => !isAside(step));
  return actions
    .filter((action) => !isAside(action))
    .map((action): AutomationAction => {
      if (action.type === "for_each") {
        return { ...action, actions: steps(action.actions) };
      }
      if (action.type !== "branch") return action;
      const { then, otherwise } = action; // NOSONAR: a stored JSON key holding steps, never a function
      return {
        ...action,
        then: steps(then), // NOSONAR: the same
        ...(otherwise ? { otherwise: steps(otherwise) } : {}),
      };
    });
}

/**
 * Whether these actions leave a run anything to do: not where all are set
 * aside, nor where the conditions and loops left hold nothing that is not.
 */
export function leavesToDo(actions: readonly AutomationAction[]): boolean {
  return actionsDone(actions).some((action) => {
    if (action.type === "wait") return false;
    const holds = action.type === "branch" || action.type === "for_each";
    return !holds || stepsOf([action]).length > 0;
  });
}

/** Actions about the trigger's row, which some triggers have not. */
export const ROW_ACTIONS: ReadonlySet<AutomationAction["type"]> = new Set<
  AutomationAction["type"]
>(["update_record", "delete_record", "call_automation", "make_link", "branch"]);

/**
 * What each trigger gives its actions of a row: the row it is about; one
 * that is gone, whose people the trail still names; or none, for what
 * comes from outside the table. A new trigger says which here, and the
 * schema, the screens and a trial read it.
 */
const TRIGGER_ROWS = {
  row_created: "row",
  row_updated: "row",
  value_changed: "row",
  enters_filter: "row",
  form_submitted: "row",
  button: "row",
  step_taken: "row",
  commented: "row",
  called: "row",
  row_deleted: "gone",
  figure_passes: "none",
  schedule: "none",
  webhook: "none",
} as const satisfies Record<AutomationTrigger["type"], "row" | "gone" | "none">;

type Schedule = Extract<AutomationTrigger, { type: "schedule" }>;

/** Whether a schedule says what its pace asks: which day, how many minutes. */
function sayWhen(trigger: Schedule): boolean {
  switch (trigger.every) {
    case "minutes":
      return trigger.minutes !== undefined;
    case "week":
      return trigger.weekday !== undefined;
    case "month":
      return trigger.monthday !== undefined;
    default:
      return true;
  }
}

/**
 * Whether a change of a field, from what the row held to what it holds, is
 * the one a trigger waits for.
 */
export function isAwaitedChange(
  trigger: Extract<AutomationTrigger, { type: "value_changed" }>,
  before: unknown,
  after: unknown,
): boolean {
  const left = cellText(before);
  const taken = cellText(after);
  const among = (options: readonly string[] | undefined, held: string) =>
    !options || options.length === 0 || options.includes(held);
  return (
    left !== taken && among(trigger.before, left) && among(trigger.after, taken)
  );
}

export type FigureTrigger = Extract<
  AutomationTrigger,
  { type: "figure_passes" }
>;

/** The fields a figure is worked out of: its own, and those of its filter. */
export function figureFields({ column, filter }: FigureTrigger): string[] {
  return [
    ...new Set([
      ...(column === undefined ? [] : [column]),
      ...(filter ? filterColumnNames(filter) : []),
    ]),
  ];
}

/**
 * Whether a figure, as it is read, is past the value its trigger names. A
 * sum of no row is nothing in stock, and is held to it as zero; no other
 * figure of nothing is past anything.
 */
export function figurePasses(
  { fn, is, value }: Pick<FigureTrigger, "fn" | "is" | "value">,
  figure: unknown,
): boolean {
  const held =
    typeof figure === "number"
      ? numberToDecimal(figure)
      : (figure ?? (fn === "sum" ? "0" : null));
  if (!isDecimalString(held)) return false;
  const order = compareDecimals(held, value);
  switch (is) {
    case "lt":
      return order < 0;
    case "lte":
      return order <= 0;
    case "gte":
      return order >= 0;
    case "gt":
      return order > 0;
  }
}

/** What a call must give to start an automation, where one is asked. */
export function callProofOf(trigger: AutomationTrigger): CallProof | undefined {
  return trigger.type === "webhook" ? trigger.proof : undefined;
}

/** What a trigger gives its actions of a row. */
export function triggerRow(
  type: AutomationTrigger["type"],
): "row" | "gone" | "none" {
  return TRIGGER_ROWS[type];
}

/** The one host a secret is sent to: a name, no port, no path; empty, none. */
const secretHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .regex(
    /^$|^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
  );

/**
 * A secret an automation keeps for its scripts (ADR 0101): sent only to
 * its host, in the place a script wrote its name, or nowhere, for what
 * proves who calls (`CallProof`). Its value is written and never read back:
 * absent, the one already kept stays.
 */
export const automationSecretInputSchema = z
  .object({
    name: secretNameSchema,
    host: secretHostSchema,
    value: z.string().min(1).max(4_000).optional(),
  })
  .strict();

export type AutomationSecretInput = z.infer<typeof automationSecretInputSchema>;

/** What is said of a secret: never its value. */
export type AutomationSecretInfo = {
  name: string;
  host: string;
  /** When its value was last set. */
  setAt: string;
};

/** The longest name an automation takes. */
export const AUTOMATION_NAME_CHARS = 100;

const automationShape = {
  name: z.string().trim().min(1).max(AUTOMATION_NAME_CHARS),
  /** What it is there for; absent, the one it has stays. */
  description: descriptionSchema.optional(),
  enabled: z.boolean().default(true),
  trigger: automationTriggerSchema,
  actions: z.array(automationActionSchema).min(1).max(MAX_AUTOMATION_ACTIONS),
  /** The secrets to keep, by name; absent, they stay as they are. */
  secrets: z
    .array(automationSecretInputSchema)
    .max(MAX_AUTOMATION_SECRETS)
    .optional(),
};

/**
 * Why an automation cannot answer whoever calls it, or null when it can,
 * or answers nothing: no call starts it, the answer is not its last action,
 * or it imports a file or waits, which takes longer than a caller does. Set
 * aside, neither the answer nor those two count.
 */
export function answerRefusal(input: {
  trigger: AutomationTrigger;
  actions: readonly AutomationAction[];
}): "trigger" | "last" | "import" | "wait" | null {
  const at = input.actions.findIndex((action) => action.type === "answer");
  if (at === -1) return null;
  if (input.trigger.type !== "webhook") return "trigger";
  if (at !== input.actions.length - 1) return "last";
  if (!answersCall(input.actions)) return null;
  const done = actionsDone(input.actions);
  if (waitsIn(done).length > 0) return "wait";
  return importsFile(done) ? "import" : null;
}

/** The waits among an automation's actions, in their order. */
export function waitsIn(actions: readonly AutomationAction[]): WaitAction[] {
  return actions.filter((action) => action.type === "wait");
}

/**
 * Where a run goes on once a wait is over: the place of the action after it,
 * or null when the wait has been taken out of the automation meanwhile.
 */
export function placeAfterWait(
  actions: readonly AutomationAction[],
  waitId: string,
): number | null {
  const at = actions.findIndex(
    (action) => action.type === "wait" && action.id === waitId,
  );
  return at === -1 ? null : at + 1;
}

/** Whether an action tells the people, or mails the files, a row's fields hold. */
export function namesRowFields(action: AutomationAction): boolean {
  return (
    (action.type === "notify" && action.columns !== undefined) ||
    (action.type === "send_email" && action.attachments !== undefined)
  );
}

function checkShape(
  input: {
    trigger: AutomationTrigger;
    actions: AutomationAction[];
    secrets?: AutomationSecretInput[] | undefined;
  },
  context: z.RefinementCtx,
) {
  const names = (input.secrets ?? []).map((secret) => secret.name);
  if (new Set(names).size !== names.length) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  // The secret that proves a call goes nowhere, and no other goes nowhere.
  const proving = callProofOf(input.trigger)?.secret;
  const kept = input.secrets?.filter((secret) => secret.host === "");
  if (kept?.some((secret) => secret.name !== proving)) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  if (proving !== undefined && kept?.length === 0) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  // A loop's actions have its row; the others need the trigger's.
  if (
    triggerRow(input.trigger.type) !== "row" &&
    input.actions.some((action) => ROW_ACTIONS.has(action.type))
  ) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  // A condition is met by a row.
  if (
    triggerRow(input.trigger.type) !== "row" &&
    waitsIn(input.actions).some((wait) => wait.until !== undefined)
  ) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  // A file is imported on what comes from outside the table: on a row's
  // own trigger, each write would read the whole file again.
  if (triggerRow(input.trigger.type) !== "none" && importsFile(input.actions)) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  if (answerRefusal(input) !== null) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  // A wait is for what comes after it, and each is found by its own name.
  const waits = waitsIn(input.actions);
  if (
    input.actions.at(-1)?.type === "wait" ||
    new Set(waits.map((wait) => wait.id)).size !== waits.length
  ) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  // What a row names or holds is that row's: a loop's, where none started it.
  if (
    triggerRow(input.trigger.type) === "none" &&
    input.actions.some(namesRowFields)
  ) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  // One that does nothing is switched off, and says so in the list.
  if (!leavesToDo(input.actions)) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  if (input.trigger.type === "schedule" && !sayWhen(input.trigger)) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
  // Only the rows are counted without a field.
  if (
    input.trigger.type === "figure_passes" &&
    (input.trigger.column === undefined) !== (input.trigger.fn === "count_all")
  ) {
    context.addIssue({ code: "custom", message: "Invalid automation" });
  }
}

export const createAutomationInputSchema = z
  .object({
    tableId: z.uuid(),
    ...automationShape,
    /**
     * The id its editor gave it as it opened: sent again, its answer lost,
     * it is the same one, saved as it now is (ADR 0311).
     */
    id: z.uuid().optional(),
  })
  .superRefine(checkShape);

export const updateAutomationInputSchema = z
  .object({
    automationId: z.uuid(),
    ...automationShape,
    /** Absent, it stays switched on or off as it is. */
    enabled: z.boolean().optional(),
    /**
     * When the one its editor was opened on was saved (`updatedAt`): refused
     * when someone else changed it since (ADR 0311).
     */
    opened: z.iso.datetime().optional(),
  })
  .superRefine(checkShape);

/** An automation to try as it is on screen: a saved one with its changes, or one not saved yet. */
export const tryAutomationInputSchema = z
  .object({
    tableId: z.uuid(),
    automationId: z.uuid().optional(),
    ...automationShape,
  })
  .superRefine(checkShape);

/**
 * Replaces `{{key}}` with the matching value, as plain text. Nothing is
 * evaluated: an unknown key becomes an empty string.
 */
export function renderTemplate(
  source: string,
  values: Readonly<Record<string, string>>,
): string {
  return source.replace(
    /\{\{\s*([A-Za-z0-9_]{1,63})\s*\}\}/g,
    (_, key: string) => (Object.hasOwn(values, key) ? (values[key] ?? "") : ""),
  );
}

/** Keys a template reads, for validation and hints. */
export function templateKeys(source: string): string[] {
  return [
    ...new Set(
      [...source.matchAll(/\{\{\s*([A-Za-z0-9_]{1,63})\s*\}\}/g)].map(
        (match) => match[1] ?? "",
      ),
    ),
  ];
}

/** What servers take of an address. */
const MAX_FILLED_ADDRESS = ceilingOf("automation.address_chars");
const HALF = /\p{Surrogate}/gu;

/**
 * A call's address with a row's values in its path and its query, each
 * percent-encoded: what a row holds adds no separator, no parameter and no
 * host. A value that leaves a part of the path empty, or that names the
 * folder above (`..`), would call another address: it is refused, by its key.
 */
export function renderAddress(
  source: string,
  values: Readonly<Record<string, string>>,
): { address: string } | { refused: string } {
  const keys = templateKeys(source);
  const [first] = keys;
  if (first === undefined) return { address: source };
  const plain = Object.fromEntries(keys.map((key) => [key, "x"]));
  const written = new URL(source);
  const parts = new URL(renderTemplate(source, plain)).pathname.split("/");
  /** The address these values make, when it is the one that was written. */
  const kept = (these: Readonly<Record<string, string>>) => {
    const encoded = Object.fromEntries(
      keys.map((key) => {
        // Half a character, which a text cut short may end on, has no code.
        const value = (ownValue(these, key) ?? "").replace(HALF, "\uFFFD");
        return [key, encodeURIComponent(value)];
      }),
    );
    const address = renderTemplate(source, encoded);
    const url = new URL(address);
    const path = url.pathname.split("/");
    return address.length <= MAX_FILLED_ADDRESS &&
      url.origin === written.origin &&
      path.length === parts.length &&
      parts.every((part, at) => part === "" || path[at] !== "")
      ? address
      : undefined;
  };
  const address = kept(values);
  if (address !== undefined) return { address };
  const wrong = keys.find(
    (key) =>
      kept({ ...plain, [key]: ownValue(values, key) ?? "" }) === undefined,
  );
  return { refused: wrong ?? first };
}

/** A key of a template, read where the scan stands. */
const KEY_HERE = /\{\{\s*([A-Za-z0-9_]{1,63})\s*\}\}/y;
/** Whether `text` is one whole JSON value: it then fills its place alone. */
function isJsonValue(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

type BodyPiece = string | { key: string; quoted: boolean };

/** A template's text and its keys, each said to stand inside quotes or not. */
function bodyPieces(source: string): BodyPiece[] {
  const pieces: BodyPiece[] = [];
  let text = "";
  let quoted = false;
  let at = 0;
  while (at < source.length) {
    KEY_HERE.lastIndex = at;
    const key = KEY_HERE.exec(source);
    if (key) {
      pieces.push(text, { key: key[1] ?? "", quoted });
      text = "";
      at = KEY_HERE.lastIndex;
      continue;
    }
    const char = source.charAt(at);
    const step = quoted && char === "\\" ? 2 : 1;
    if (char === '"') quoted = !quoted;
    text += source.slice(at, at + step);
    at += step;
  }
  pieces.push(text);
  return pieces;
}

function filled(
  pieces: readonly BodyPiece[],
  value: (key: string, quoted: boolean) => string,
): string {
  return pieces
    .map((piece) =>
      typeof piece === "string" ? piece : value(piece.key, piece.quoted),
    )
    .join("");
}

/**
 * A request's body from its template. Written as JSON, a key inside quotes
 * takes its value as a JSON text's characters, and one outside them the
 * value as it is when it is one whole JSON value (a number, a list), a
 * quoted text otherwise, null when empty: what a row holds stays in its
 * place, never a key of its own or the body's end. A template that is no
 * JSON object or list, `{{body}}` alone among them, is filled as text
 * (`renderTemplate`).
 */
export function renderBodyTemplate(
  source: string,
  values: Readonly<Record<string, string>>,
): string {
  const pieces = bodyPieces(source);
  const shape = filled(pieces, (_, quoted) => (quoted ? "" : "null")).trim();
  if (!/^[[{]/.test(shape) || !isJsonValue(shape)) {
    return renderTemplate(source, values);
  }
  return filled(pieces, (key, quoted) => {
    const value = Object.hasOwn(values, key) ? (values[key] ?? "") : "";
    if (quoted) return JSON.stringify(value).slice(1, -1);
    const bare = value.trim();
    if (bare === "") return "null";
    return isJsonValue(bare) ? bare : JSON.stringify(value);
  });
}

/** How many levels of a JSON text have a key of their own, and how many of each. */
const JSON_LEVELS = [100, 50, 50, 50];
/** The first of a list that have a key of their own. */
const JSON_ITEMS = 10;
/** Keys one text gives at most: those of its first two levels, when full. */
const JSON_KEYS = 5_100;

/** A JSON value as a text takes it: a word as it is, the rest as JSON. */
function jsonWord(value: unknown): string {
  if (typeof value === "string") return value;
  return value === null || value === undefined ? "" : JSON.stringify(value);
}

/**
 * What a JSON value holds, as template values: the whole as `<prefix>`, each
 * field as `<prefix>_<field>`, one inside it as `<prefix>_<field>_<inner>`,
 * four levels down, and the first ten of a list by their place, from 0. Keys
 * keep their letters, digits, and underscores; of two that come out alike, the
 * one nearer the top is given. `chars` bounds all of them together.
 */
function jsonValues(
  prefix: string,
  json: unknown,
  chars = Number.POSITIVE_INFINITY,
): Record<string, string> {
  const values: Record<string, string> = {
    [prefix]: cutTo(JSON.stringify(json ?? null), 10_000),
  };
  let left = chars;
  let keys = 0;
  let level: Array<[key: string, value: unknown]> = [[prefix, json]];
  for (const most of JSON_LEVELS) {
    const next: typeof level = [];
    for (const [key, held] of level) {
      if (!held || typeof held !== "object") continue;
      const inside = Array.isArray(held)
        ? Object.entries(held.slice(0, JSON_ITEMS))
        : Object.entries(held).slice(0, most);
      for (const [name, value] of inside) {
        const own = `${key}_${name.replace(/[^A-Za-z0-9_]/g, "_")}`.slice(
          0,
          63,
        );
        if (Object.hasOwn(values, own)) continue;
        const text = cutTo(jsonWord(value), 4_000);
        left -= text.length;
        keys += 1;
        if (left < 0 || keys > JSON_KEYS) return values;
        values[own] = text;
        next.push([own, value]);
      }
    }
    level = next;
  }
  return values;
}

/** A webhook body's fields as template values: `body`, `body_<field>`. */
export function webhookTemplateValues(body: unknown): Record<string, string> {
  return jsonValues("body", body);
}

/** What a call is answered with: its status, which no field of the body hides. */
const STATUS_KEY = "http_status";
/** And its body, whole and by field, all of them in this many characters. */
const RESPONSE_CHARS = ceilingOf("automation.response_chars");

/**
 * What a call was answered, as template values for the actions after it:
 * `http_status`, `response`, and `response_<field>` when it is JSON. `hide`
 * takes out of a text what no action may write: of JSON, it is given each
 * text as it reads, whichever way the answer spelt it.
 */
export function responseValues(
  answer: { status: number; body: string },
  hide: (text: string) => string = (text) => text,
): Record<string, string> {
  const given = (body: string) => ({
    [STATUS_KEY]: String(answer.status),
    response: cutTo(body, 10_000),
  });
  let read: { json: unknown; changed: boolean };
  try {
    read = hiddenIn(
      JSON.parse(answer.body.replace(/^\uFEFF/, ""), exactInteger),
      hide,
    );
  } catch {
    return given(hide(answer.body));
  }
  // As it came, unless something was taken out of it.
  const whole = given(read.changed ? JSON.stringify(read.json) : answer.body);
  // Before its fields: a trial tells the first keys.
  return {
    ...whole,
    ...jsonValues("response", read.json, RESPONSE_CHARS),
    response: whole.response,
  };
}

/** A JSON value whose texts, its names and its numbers included, went through `hide`. */
function hiddenIn(
  json: unknown,
  hide: (text: string) => string,
): { json: unknown; changed: boolean } {
  let changed = false;
  const text = (written: string): string => {
    const left = hide(written);
    changed ||= left !== written;
    return left;
  };
  const read = (value: unknown): unknown => {
    if (typeof value === "string") return text(value);
    if (typeof value === "number") {
      const written = String(value);
      const left = text(written);
      return left === written ? value : left;
    }
    if (Array.isArray(value)) return value.map(read);
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, held]) => [text(name), read(held)]),
    );
  };
  return { json: read(json), changed };
}

/** An identifier too long for a JavaScript number, as it was written. */
function exactInteger(
  _key: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  return Number.isInteger(value) && !Number.isSafeInteger(value)
    ? (context?.source ?? value)
    : value;
}

/** Whether a key of the texts is one a call's answer gives. */
export function isResponseKey(key: string): boolean {
  return key === STATUS_KEY || /^response(_\w*)?$/.test(key);
}

/** Whether an automation makes a call, whose answer its texts may write. */
export function makesCalls(actions: readonly AutomationAction[]): boolean {
  return stepsOf(actions).some((step) => step.type === "call_webhook");
}

/**
 * A form's body from its template: what a row holds is encoded, and adds no
 * field of its own.
 */
export function renderFormBody(
  source: string,
  values: Readonly<Record<string, string>>,
): string {
  return renderTemplate(
    source.trim(),
    Object.fromEntries(
      templateKeys(source).map((key) => [
        key,
        encodeURIComponent(
          (ownValue(values, key) ?? "").replace(HALF, "\uFFFD"),
        ),
      ]),
    ),
  );
}

/** Whether an automation answers the call that starts it. */
export function answersCall(actions: readonly AutomationAction[]): boolean {
  return actions.some((action) => action.type === "answer" && !isAside(action));
}

/**
 * The automations these actions call, each with the table whose rows it is
 * called about: a loop's, or the automation's own (`tableId`).
 */
export function automationsCalled(
  actions: readonly AutomationAction[],
  tableId: string,
): Array<{ automationId: string; tableId: string }> {
  return actions.flatMap((action) =>
    stepsOf([action]).flatMap((step) =>
      step.type === "call_automation"
        ? [
            {
              automationId: step.automationId,
              tableId: action.type === "for_each" ? action.tableId : tableId,
            },
          ]
        : [],
    ),
  );
}

/** Whether an automation imports a file into its table. */
export function importsFile(actions: readonly AutomationAction[]): boolean {
  return actions.some((action) => action.type === "import_file");
}

/** Whether one of these actions deletes the rows gone from a file. */
export function trashesGoneRows(actions: readonly AutomationAction[]): boolean {
  return actions.some(
    (action) => action.type === "import_file" && action.gone === "trash",
  );
}

/**
 * The steps these actions run: an action that is one, those on either side
 * of a branch, those of a loop. A file's import and a wait run none.
 * Whatever reads every step of an automation reads them here: a kind of
 * action that holds steps, added later, does not compile until it gives them.
 */
export function stepsOf(
  actions: readonly AutomationAction[],
): AutomationStep[] {
  return actions.flatMap((action): readonly AutomationStep[] => {
    switch (action.type) {
      case "branch":
        return [...action.then, ...(action.otherwise ?? [])];
      case "for_each":
        return action.actions;
      case "import_file":
      case "wait":
        return [];
      default:
        return [action];
    }
  });
}

/**
 * The tables its actions name besides its own, in the order they come: a
 * loop's, and where a step makes a row.
 */
export function tablesNamed(actions: readonly AutomationAction[]): string[] {
  return [
    ...new Set(
      actions.flatMap((action) => [
        ...(action.type === "for_each" ? [action.tableId] : []),
        ...stepsOf([action]).flatMap((step) =>
          step.type === "create_record" ? [step.tableId] : [],
        ),
      ]),
    ),
  ];
}

/** What a link made by an automation is called in the texts after it. */
export const LINK_KEY = "form_link";

/** And the dashboard it read last, as a text (ADR 0307). */
export const DASHBOARD_KEY = "dashboard_text";

/** And the row it made last: its identifier, and where the app opens it. */
export const CREATED_KEYS = [
  "created_record_id",
  "created_record_url",
] as const;

/** Whether a key of the texts is one the row an automation made gives. */
export function isCreatedKey(key: string): boolean {
  return (CREATED_KEYS as readonly string[]).includes(key);
}

/** Whether an automation makes a row, which its texts may name. */
export function makesRows(actions: readonly AutomationAction[]): boolean {
  return stepsOf(actions).some((step) => step.type === "create_record");
}

/** Whether an automation makes links by which its rows are completed. */
export function makesLinks(actions: readonly AutomationAction[]): boolean {
  return stepsOf(actions).some((step) => step.type === "make_link");
}

/** Whether an automation reads a dashboard, which its texts may give. */
export function readsDashboards(actions: readonly AutomationAction[]): boolean {
  return stepsOf(actions).some((step) => step.type === "read_dashboard");
}

/**
 * The links an automation makes, each with the table whose row it opens: a
 * loop's own, or the automation's.
 */
export function linksMade(
  actions: readonly AutomationAction[],
  tableId: string,
): Array<{
  tableId: string;
  step: Extract<AutomationStep, { type: "make_link" }>;
}> {
  return actions.flatMap((action) =>
    stepsOf([action]).flatMap((step) =>
      step.type === "make_link"
        ? [
            {
              tableId: action.type === "for_each" ? action.tableId : tableId,
              step,
            },
          ]
        : [],
    ),
  );
}

/** The fields an automation writes, each with the table of the rows it does. */
export function fieldsWritten(
  kept: readonly AutomationAction[],
  tableId: string,
): Array<{ tableId: string; column: string }> {
  return actionsDone(kept).flatMap((action) => {
    const rowsOf = action.type === "for_each" ? action.tableId : tableId;
    return stepsOf([action]).flatMap((step) => {
      if (step.type !== "update_record" && step.type !== "create_record") {
        return [];
      }
      const into = step.type === "create_record" ? step.tableId : rowsOf;
      return Object.keys(step.values).map((column) => ({
        tableId: into,
        column,
      }));
    });
  });
}

/** Whether an automation runs a script, at the top or inside a branch or a loop. */
export function hasScript(actions: readonly AutomationAction[]): boolean {
  return stepsOf(actions).some((step) => step.type === "run_script");
}

/**
 * Whether a step sends what it holds outside the instance. Each kind says
 * so: one left out would let its author take out rows they may not export.
 */
const SENDS_OUT: Record<AutomationStep["type"], boolean> = {
  update_record: false,
  delete_record: false,
  create_record: false,
  send_email: true,
  call_webhook: true,
  send_slack: true,
  send_teams: true,
  notify: false,
  // It opens to whoever has it what its form asks of the row.
  make_link: true,
  // What it reads leaves by the steps after it.
  read_dashboard: false,
  run_script: true,
  // The one called sends what its own author may.
  call_automation: false,
  answer: true,
};

/**
 * The tables an automation takes values out of, if it does: a step that
 * sends them outside the instance (a mail, a call, a channel's message, a
 * script), a row made in another table, or a loop over another table's
 * rows. Its author needs `data.export` on each, to save it and to run it.
 * Empty when its values stay where they are, as those of an action set
 * aside do.
 */
export function tablesTakenOut(
  kept: readonly AutomationAction[],
  tableId: string,
): string[] {
  const actions = actionsDone(kept);
  const loops = new Set(
    actions.flatMap((action) =>
      action.type === "for_each" && action.tableId !== tableId
        ? [action.tableId]
        : [],
    ),
  );
  const out =
    loops.size > 0 ||
    stepsOf(actions).some(
      (step) =>
        SENDS_OUT[step.type] ||
        (step.type === "create_record" && step.tableId !== tableId),
    );
  return out ? [tableId, ...loops] : [];
}

/** Whether a step is given every value of its row, whichever it names. */
function takesWholeRow(step: AutomationStep): boolean {
  if (step.type === "run_script") return true;
  return (
    step.type === "call_webhook" &&
    step.body === undefined &&
    step.method !== "GET" &&
    step.method !== "DELETE"
  );
}

/**
 * The tables whose rows an automation gives whole to a step that sends them
 * out: to a script, or to a call that says no body. Any field of these leaves
 * by it, named or not.
 */
export function tablesToldWhole(
  kept: readonly AutomationAction[],
  tableId: string,
): string[] {
  const told = actionsDone(kept).filter((action) =>
    stepsOf([action]).some(takesWholeRow),
  );
  return [
    ...new Set(
      told.flatMap((action) =>
        action.type === "for_each" ? [tableId, action.tableId] : [tableId],
      ),
    ),
  ];
}

/**
 * The filters that decide which rows an automation takes up, each with the
 * table whose fields it reads: its trigger's, and those of its branches, its
 * waits and its loops.
 */
export function automationFilters(automation: {
  tableId: string;
  trigger: AutomationTrigger;
  actions: readonly AutomationAction[];
}): Array<{ tableId: string; filter: FilterGroup }> {
  const { tableId, trigger, actions } = automation;
  return [
    ...((trigger.type === "enters_filter" ||
      trigger.type === "figure_passes") &&
    trigger.filter
      ? [{ tableId, filter: trigger.filter }]
      : []),
    ...actions.flatMap((action) => {
      if (action.type === "branch") return [{ tableId, filter: action.when }];
      if (action.type === "wait") {
        return action.until ? [{ tableId, filter: action.until }] : [];
      }
      return action.type === "for_each" && action.filter
        ? [{ tableId: action.tableId, filter: action.filter }]
        : [];
    }),
  ];
}

/**
 * The fields that decide which rows the dashboards an automation reads count:
 * those of the filters it chooses in, as each dashboard has them now, and as
 * it had them: one taken off its filter may be put back.
 */
export function filtersChosen(
  actions: readonly AutomationAction[],
  filtersOf: (dashboardId: string) => readonly DashboardFilter[],
): DashboardFilter["fields"] {
  return stepsOf(actions).flatMap((step) => {
    if (step.type !== "read_dashboard" || !step.filters) return [];
    const filters = filtersOf(step.dashboardId);
    return Object.entries(step.filters).flatMap(([id, { fields }]) => [
      ...fields,
      ...(filters.find((filter) => filter.id === id)?.fields ?? []),
    ]);
  });
}

/**
 * What a script returned, as template values for the actions after it:
 * `script_<key>` for each key of an object, `script_result` for anything
 * else, each as text. Keys keep their letters, digits, and underscores.
 */
export function scriptTemplateValues(output: unknown): Record<string, string> {
  const text = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    return value === null || value === undefined ? "" : JSON.stringify(value);
  };
  if (output === null || output === undefined) return {};
  if (typeof output !== "object" || Array.isArray(output)) {
    return { script_result: cutTo(text(output), 4_000) };
  }
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(output).slice(0, 50)) {
    const key = `script_${name.replace(/[^A-Za-z0-9_]/g, "_")}`.slice(0, 63);
    values[key] = cutTo(text(value), 4_000);
  }
  return values;
}

/** What a script writes where a secret goes: `{{secret.NAME}}`. */
const SECRET_PLACE = /\{\{\s*secret\.([A-Za-z][A-Za-z0-9_]{0,39})\s*\}\}/g;

/** The secrets a text names, in the order it names them. */
export function secretNames(text: string): string[] {
  return [...text.matchAll(SECRET_PLACE)].map((match) => match[1] ?? "");
}

/**
 * Puts each secret where its name is written. A name `values` does not
 * hold is not a secret of this call: the answer says which one, and
 * nothing is filled.
 */
export function fillSecrets(
  text: string,
  values: ReadonlyMap<string, string>,
): { text: string } | { missing: string } {
  const missing = secretNames(text).find((name) => !values.has(name));
  if (missing !== undefined) return { missing };
  return {
    text: text.replace(
      SECRET_PLACE,
      (_, name: string) => values.get(name) ?? "",
    ),
  };
}

/** A step or an action that names an address: a call, a chat's, a file's. */
type Addressed = Extract<AutomationAction | AutomationStep, { url: string }>;

/** Those among these actions, the steps of a branch and a loop included. */
function addressedIn(actions: readonly AutomationAction[]): Addressed[] {
  return actions
    .flatMap((action): Array<AutomationAction | AutomationStep> =>
      action.type === "import_file" ? [action] : stepsOf([action]),
    )
    .filter((action): action is Addressed => "url" in action);
}

/** How an address whose end the change trail left out finishes there. */
const LEFT_OUT = "…";

/**
 * An address as the change trail keeps it: nothing of what follows `?`, which
 * may be a key. A chat's is one from its path on, and leaves its host alone.
 */
function trailAddress({ type, url }: Addressed): string {
  if (type === "send_slack" || type === "send_teams") {
    return `${/^https:\/\/[^/?#]*/.exec(url)?.[0] ?? ""}/${LEFT_OUT}`;
  }
  const query = url.indexOf("?");
  return query < 0 ? url : `${url.slice(0, query)}?${LEFT_OUT}`;
}

/** Whether the change trail left out the end of this address. */
export function isTrailAddressCut(address: unknown): boolean {
  return typeof address === "string" && /[?/]…$/.test(address);
}

/**
 * Gives the addresses of `earlier`, actions read on the change trail, what
 * the trail does not hold (ADR 0244, 0250): the end of an address, and the
 * value of a call's header (ADR 0223), as `current` has them for the same
 * kind of step and the same address. False when one cannot be told: put back
 * as it is, the step would go out without its key.
 */
export function restoreAddresses(
  earlier: readonly AutomationAction[],
  current: readonly AutomationAction[],
): boolean {
  const known = new Map<string, Set<string>>();
  const keep = (value: string, ...place: string[]) => {
    const at = JSON.stringify(place);
    known.set(at, (known.get(at) ?? new Set()).add(value));
  };
  const told = (...place: string[]) => {
    const [value, ...others] = known.get(JSON.stringify(place)) ?? [];
    return others.length === 0 ? value : undefined;
  };
  for (const step of addressedIn(current)) {
    const address = trailAddress(step);
    keep(step.url, step.type, address);
    if (step.type !== "call_webhook") continue;
    for (const [name, value] of Object.entries(step.headers ?? {})) {
      keep(value, step.type, address, name.toLowerCase());
    }
  }
  for (const step of addressedIn(earlier)) {
    const address = trailAddress(step);
    if (isTrailAddressCut(step.url)) {
      const url = told(step.type, address);
      if (url === undefined) return false;
      step.url = url;
    }
    if (step.type !== "call_webhook" || !step.headers) continue;
    const filled: Record<string, string> = {};
    for (const name of Object.keys(step.headers)) {
      const value = told(step.type, address, name.toLowerCase());
      if (value === undefined) return false;
      filled[name] = value;
    }
    step.headers = filled;
  }
  return true;
}

/** Keys a template may use besides the names of its row's fields. */
export const TEMPLATE_KEYS = [
  "record_id",
  "record_url",
  "table",
  "now",
  "today",
] as const;

/** Four digits at most: some 27 years, which no date's year runs out of. */
const DAY_KEY = /^today(?:_(plus|minus)_([1-9]\d{0,3}))?$/;

/**
 * How many days from the run's own a key names: `today`, `today_plus_14`,
 * `today_minus_7`. Null for any other key. A field of that name comes first.
 */
export function daysFromToday(key: string): number | null {
  const [found, way, days = "0"] = DAY_KEY.exec(key) ?? [];
  if (found === undefined) return null;
  return way === "minus" ? -Number(days) : Number(days);
}

/**
 * What a comment gives the texts of an automation it starts: what it says,
 * who wrote it or resolved its thread, and the field it is about.
 */
export const COMMENT_KEYS = [
  "comment_text",
  "comment_by",
  "comment_field",
] as const;

/** What a figure that passed a value gives the texts: the figure, as it was read. */
export const FIGURE_KEY = "figure";

/**
 * Those a trigger gives: a row that is gone has no address any more, and one
 * without a row gives neither.
 */
export function triggerKeys(type: AutomationTrigger["type"]): string[] {
  const row = triggerRow(type);
  const own = TEMPLATE_KEYS.filter(
    (key) =>
      row === "row" ||
      (key !== "record_url" && (key !== "record_id" || row === "gone")),
  );
  if (type === "commented") return [...own, ...COMMENT_KEYS];
  return type === "figure_passes" ? [...own, FIGURE_KEY] : own;
}

/** Minutes east of UTC for `timeZone` at `date`. */
function offsetMinutes(timeZone: string, date: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return Math.round((asUtc - date.getTime()) / 60_000);
}

/** The instant a wall-clock time in `timeZone` happens. */
function zonedTime(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  const guess = Date.UTC(year, month, day, hour, minute);
  const first = guess - offsetMinutes(timeZone, new Date(guess)) * 60_000;
  // A second pass settles times near a daylight saving change.
  return new Date(guess - offsetMinutes(timeZone, new Date(first)) * 60_000);
}

/** Whether a schedule of days runs on this one, given as UTC's midnight. */
function runsOn(trigger: Schedule, day: Date): boolean {
  switch (trigger.every) {
    case "workday":
      return day.getUTCDay() >= 1 && day.getUTCDay() <= 5;
    case "week":
      return day.getUTCDay() === (trigger.weekday ?? 1);
    case "month": {
      const last = new Date(
        Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0),
      ).getUTCDate();
      return day.getUTCDate() === Math.min(trigger.monthday ?? 1, last);
    }
    default:
      return true;
  }
}

/** The first run of a schedule strictly after `after`. */
export function nextScheduleRun(trigger: Schedule, after: Date): Date {
  const [hour = 9, minute = 0] = trigger.at.split(":").map(Number);
  if (trigger.every === "minutes") {
    // On the zone's own clock: at the hour, then every so many minutes.
    const step = (trigger.minutes ?? 15) * 60_000;
    const offset = offsetMinutes(trigger.timeZone, after) * 60_000;
    const local = after.getTime() + offset;
    return new Date((Math.floor(local / step) + 1) * step - offset);
  }
  if (trigger.every === "hour") {
    const next = new Date(after.getTime());
    next.setUTCSeconds(0, 0);
    // Hour offsets of real time zones are whole or half hours; the minute
    // is taken in the zone's own clock.
    const local = new Date(
      next.getTime() + offsetMinutes(trigger.timeZone, next) * 60_000,
    );
    local.setUTCMinutes(minute);
    let candidate = new Date(
      local.getTime() - offsetMinutes(trigger.timeZone, next) * 60_000,
    );
    while (candidate.getTime() <= after.getTime()) {
      candidate = new Date(candidate.getTime() + 60 * 60_000);
    }
    return candidate;
  }
  const local = new Date(
    after.getTime() + offsetMinutes(trigger.timeZone, after) * 60_000,
  );
  // Two months ahead at most: a monthly run just gone, the next one's day.
  for (let days = 0; days <= 62; days += 1) {
    const day = new Date(
      Date.UTC(
        local.getUTCFullYear(),
        local.getUTCMonth(),
        local.getUTCDate() + days,
      ),
    );
    if (!runsOn(trigger, day)) continue;
    const candidate = zonedTime(
      trigger.timeZone,
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate(),
      hour,
      minute,
    );
    if (candidate.getTime() > after.getTime()) return candidate;
  }
  throw new AppError("invalid_automation");
}

/**
 * When a wait begun at `from` is over: so many days are the same time of day
 * in the automation's zone, whichever way the clocks moved in between.
 */
export function waitOver(
  wait: Pick<WaitAction, "amount" | "unit">,
  from: Date,
  timeZone: string,
): Date {
  if (wait.unit !== "days") {
    const minutes = wait.amount * (wait.unit === "hours" ? 60 : 1);
    return new Date(from.getTime() + minutes * 60_000);
  }
  const local = new Date(
    from.getTime() + offsetMinutes(timeZone, from) * 60_000,
  );
  const minute = zonedTime(
    timeZone,
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate() + wait.amount,
    local.getUTCHours(),
    local.getUTCMinutes(),
  );
  return new Date(minute.getTime() + (from.getTime() % 60_000));
}

/** What a chat service shows of one message, however long the row's values make it. */
const CHAT_TEXT_MAX = 3_000;

/**
 * A value in a Slack message, its `&`, `<` and `>` written as Slack asks:
 * what a row holds opens no link and calls no one (`<!channel>`).
 */
export function slackEscaped(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * A value in a Teams card, whose text reads Markdown: a word joiner after
 * each `]` keeps what a row holds from naming an address behind words of
 * its own (`[text](address)`, or by reference); an address written as it
 * is still shows itself.
 */
export function teamsEscaped(value: string): string {
  return value.replaceAll("]", "]\u2060");
}

/** The body Slack's incoming webhooks take: the text, and nothing else. */
export function writeSlackMessage(message: string): string {
  return JSON.stringify({ text: cutTo(message, CHAT_TEXT_MAX) });
}

/**
 * The body a Teams workflow takes when it posts what a webhook request
 * brings: a message holding one Adaptive Card. The connectors of before,
 * and their MessageCard, were retired by Microsoft in 2026.
 */
export function writeTeamsMessage(message: string, title?: string): string {
  const heading = title?.trim();
  return JSON.stringify({
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json", // NOSONAR: the card format's identifier, never fetched
          type: "AdaptiveCard",
          version: "1.4",
          body: [
            ...(heading
              ? [
                  {
                    type: "TextBlock",
                    text: cutTo(heading, 200),
                    weight: "Bolder",
                    wrap: true,
                  },
                ]
              : []),
            {
              type: "TextBlock",
              text: cutTo(message, CHAT_TEXT_MAX),
              wrap: true,
            },
          ],
        },
      },
    ],
  });
}
