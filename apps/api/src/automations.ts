import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  actionsDone,
  cutBetween,
  cutTo,
  dayInZone,
  daysNamed,
  plusDays,
  AppError,
  type AutomationAction,
  type COMMENT_KEYS,
  automationActionSchema,
  type AutomationSecretInfo,
  type AutomationSecretInput,
  type CallProof,
  callProofOf,
  type AutomationStep,
  type AutomationTrigger,
  type ErrorCode,
  answersCall,
  automationFieldsGone,
  FIGURE_KEY,
  type FigureTrigger,
  automationsCalled,
  automationTables,
  unknownTextKeys,
  automationTriggerSchema,
  checkFilter,
  filterColumnNames,
  filterRenaming,
  type FieldsGone,
  type TableFields,
  withoutScriptCode,
  withoutScriptMarks,
  type CallMethod,
  cellText,
  type CellValue,
  readCellValue,
  refusalDetail,
  describeColumns,
  type FilterGroup,
  effectiveTableRole,
  type EngineCatalog,
  type HeldKeys,
  hasScript,
  importsFile,
  type ImportFileAction,
  isAwaitedChange,
  isIsoDateTime,
  isEmail,
  isWritableType,
  MAX_EVENT_DEPTH,
  MAX_LOOP_ROWS,
  MAX_NOTIFIED_PEOPLE,
  nextScheduleRun,
  renderBodyTemplate,
  renderAddress,
  renderFormBody,
  renderTemplate,
  type RowEvent,
  CREATED_KEYS,
  isCreatedKey,
  LINK_KEY,
  DASHBOARD_KEY,
  isResponseKey,
  keysNamed,
  responseKeysNamed,
  writesAnswerFields,
  responseValues,
  scriptTemplateValues,
  slackEscaped,
  stepsOf,
  teamsEscaped,
  tablesNamed,
  tablesTakenOut,
  trashesGoneRows,
  linksMade,
  leavesToDo,
  type Permission,
  templateKeys,
  touchesWatched,
  webhookTemplateValues,
  writeSlackMessage,
  writeTeamsMessage,
  jsonCellText,
  ceilingOf,
  goesOn,
  isAside,
  takingOut,
  ownValue,
  fieldsHolding,
  keysIn,
  forgetFieldInAutomation,
  fillSecrets,
  isHeaderValue,
  secretNames,
  type AutomationParts,
  triggerRow,
  type ReadSpec,
  peopleByName,
  type PeopleByName,
  rowHidden,
  placeAfterWait,
  rowEventSchema,
  rowPutBack,
  writableText,
  type WaitAction,
  waitOver,
  waitsIn,
  withShortAddresses,
  sameDocument,
  hasStep,
  type StatusCircuit,
} from "@tableurdb/core";
import { granted } from "./access/declaration.js";
import {
  type AttachmentMeta,
  enrichAttachments,
  loadAttachmentMeta,
} from "./attachments.js";
import type { AutomationRow, Database, DB } from "@tableurdb/db";
import { sql, type UpdateQueryBuilder, type UpdateResult } from "kysely";
import { hashSecret, liveAccess, sqlArray } from "./auth/delegated.js";
import type { Bus } from "./realtime/bus.js";
import { z } from "zod";
import { reachOf } from "./auth/access.js";
import {
  assertDashboardRead,
  dashboardInWords,
} from "./automation-dashboards.js";
import { newlyAside } from "./aside-actions.js";
import { AUTHOR_NEEDS, authorsGoneOn } from "./authors-gone.js";
import { decryptSecret, encryptSecret } from "./auth/crypto.js";
import type { KeyRing } from "./auth/key-ring.js";
import { type ScriptSecret, scriptHost } from "./automation-scripts/host.js";
import {
  beginFigure,
  type FigureRead,
  figureInWords,
  figureOffered,
  lookAgain,
  lookAtFiguresSoon,
  LOOK_MS,
  noteFigure,
  noteMissed,
  readFigure,
  takeLook,
} from "./automation-figures.js";
import {
  allRefused,
  type FollowedReport,
  importFollowed,
} from "./automation-import.js";
import { ScriptFailure, ScriptRunner } from "./automation-scripts/sandbox.js";
import { hiddenFrom, readerEngine, type Reader } from "./data/acl.js";
import { withAudit, type AuditTx } from "./data/audit-context.js";
import { buttonActs } from "./data/button-condition.js";
import { loadEngine, type TableRow } from "./data/engine.js";
import {
  changedWith,
  changedWithout,
  type FieldsChanged,
} from "./data/field-walk.js";
import { importableColumns } from "./data/import-columns.js";
import { overOthers, ReadMoved } from "./data/over-others.js";
import { rowAddress } from "./data/row-address.js";
import { MAX_COPY_ROWS, readAll } from "./data/data-ops.js";
import { ERASED_USER_ID } from "./data/erasure.js";
import { loadBaseRows } from "./data/schema-ops.js";
import { loadTableCircuit } from "./data/status-circuits.js";
import {
  hiddenInPast,
  listCollaborators,
  readPage,
  rowTitle,
  storedRow,
  writeColumns,
  type RowRecord,
} from "./data/rows.js";
import {
  assertTold,
  type FormulasChanged,
  formulasChanged,
  toldTo,
} from "./data/watched-formulas.js";
import { addNamesOf } from "./data/people-named.js";
import {
  linkColumns,
  type LinkedRows,
  linkedRows,
  linksWritten,
  type WrittenLinks,
} from "./linked-rows.js";
import { type FileStore, readFile } from "./files/index.js";
import { mailNotTaken, sendMail, type SmtpConfig } from "./mail.js";
import {
  dayText,
  messageStyle,
  type MessageStyle,
  messageValues,
  worded,
} from "./message-values.js";
import { notify, type NotifyDeps, readersOf } from "./notifications.js";
import { withPulse } from "./notify/pulse.js";
import {
  askedWait,
  callNotTaken,
  HttpRefused,
  type OutboundAnswer,
  type OutboundMethod,
  Patience,
  readNotTaken,
  requestOutbound,
  secretsOut,
} from "./outbound/index.js";
import type { RowsFixed } from "./row-ceilings.js";
import { shareFileAddress } from "./share-address.js";
import { assertPublicHttps, failureText } from "./webhooks.js";
import { type Actor, presentRecord } from "./public-api/index.js";
import {
  exactInstant,
  lastCursor,
  pastCursor,
  type TrailCursor,
} from "./trail-cursor.js";
import { madeNamesFor, readGateSettings, readMailVoice } from "./settings.js";
import { liveBase, liveTable } from "./data/live.js";
import {
  firstDropToTell,
  nextMinute,
  paceIn,
  type Pace,
  releaseWaitingRuns,
  reserveMinute,
  startRun,
} from "./automation-pace.js";
import {
  automationFieldsGoneCounted,
  automationRunPaced,
  automationScriptCounted,
} from "./observability.js";
import { provesSender, type SentCall } from "./call-proof.js";
import { addJob, addJobs, type calledSchema, TASKS } from "./queue/jobs.js";
import { PROCESS_STOPPED, type StoppedRun } from "./queue/release.js";
import {
  type ActionNumber,
  atLeast,
  firstLeft,
  lastDone,
  LEFT_OUT,
  placeIn,
  placeNamed,
  placesStanding,
  placeStands,
  type RunPlace,
  runPlaceSchema,
  TAKEN_UP,
} from "./run-place.js";
import { RunSeats } from "./run-seats.js";
import {
  calledAfter,
  calledBy,
  calledNow,
  holdKey,
  keyHeld,
  nameHolds,
} from "./sources/row-key.js";
import { assertKeyKept } from "./sources/writes.js";
import { acquireLock, isLocked, releaseLock } from "./realtime/locks.js";
import {
  createRows,
  deleteRows,
  findLiveTable,
  loadRowScope,
  updateRows,
  type RowScope,
  type RowServiceDeps,
} from "./services/rows.js";
import { lastComments } from "./data/comments.js";
import { publicFailure } from "./data/pg-error.js";
import { commentTold, type ToldComment } from "./services/row-comments.js";
import {
  assertRowLink,
  chosenFormOf,
  formOf,
  makeRowLink,
} from "./services/row-completion-links.js";

export type AutomationDeps = {
  db: Database;
  bus: Bus;
  smtp: SmtpConfig;
  /** Where the files a mail carries are kept. */
  files: FileStore;
  webOrigin: string;
  log: (error: unknown, message: string) => void;
  /**
   * Opens what the instance keeps sealed: a schedule's monitor, and the
   * secrets of an automation's scripts.
   */
  key?: KeyRing;
  /** How a call leaves the instance, when a test says otherwise. */
  request?: typeof requestOutbound;
  /** The rows of a file the environment fixes: they win when set. */
  rowsFixed?: RowsFixed;
  /** The time the limit of runs is held on, when a test says otherwise. */
  clock?: () => Date;
  /** How long a call waits for its answer, when a test says otherwise. */
  answerMs?: number;
  /** How a run waits before it calls again, when a test says otherwise. */
  pause?: (ms: number) => Promise<unknown>;
};

const RUN_RETENTION_DAYS = ceilingOf("retention.automation_runs_days");
const ANSWER_MS = ceilingOf("automation.answer_ms");
const MAX_EMAIL_RECIPIENTS = ceilingOf("automation.email_recipients");
const MAX_EMAIL_FILES = ceilingOf("automation.email_files");
const MAX_EMAIL_FILE_BYTES = ceilingOf("automation.email_file_bytes");
const MAX_TRIAL_STEPS = ceilingOf("automation.trial_steps");
const MAX_COMMENTS_TRIED = ceilingOf("automation.trial_comments");
const MAX_TRIAL_TEXT_CHARS = ceilingOf("automation.trial_text_chars");
const MAX_WAITING_RUNS = ceilingOf("automation.waiting_runs");
const MAX_TRIAL_CALLS = ceilingOf("automation.trial_calls");
const TRIAL_CALLS_A_MINUTE = ceilingOf("automation.trial_calls_a_minute");
const MAX_PASSED_MS = ceilingOf("automation.passed_ms");
const RESPONSE_BYTES = ceilingOf("automation.response_bytes");
/** How much of what a step gives a trial tells: so many keys, each cut there. */
const GIVEN_TOLD = { keys: 20, chars: 200 };
/**
 * The rows a condition may hold when its automation is saved and still
 * have each of them noted: as many as a copy reads whole.
 */
const MAX_ROWS_INSIDE = MAX_COPY_ROWS;

/* ------------------------------------------------------------------ */
/* Records                                                             */
/* ------------------------------------------------------------------ */

function parseStored(row: Pick<AutomationRow, "trigger" | "actions">): {
  trigger: AutomationTrigger;
  actions: AutomationAction[];
} | null {
  const trigger = automationTriggerSchema.safeParse(row.trigger);
  const actions = z.array(automationActionSchema).safeParse(row.actions);
  return trigger.success && actions.success
    ? { trigger: trigger.data, actions: actions.data }
    : null;
}

/**
 * Which workers take an automation's run: one that imports a file may last
 * as long as an import made by hand, and goes where those do, so that no
 * webhook and no other automation waits behind it.
 */
function runTask(actions: AutomationRow["actions"]) {
  const read = z.array(automationActionSchema).safeParse(actions);
  return read.success && importsFile(read.data)
    ? TASKS.automationImport
    : TASKS.automationRun;
}

/**
 * The fields of these tables by name, outside the trash and in it: what an
 * automation's names are read against (`automationFieldsGone`).
 */
async function tableFields(
  db: Database,
  tableIds: readonly string[],
): Promise<(tableId: string) => TableFields | undefined> {
  const rows =
    tableIds.length === 0
      ? []
      : await db
          .selectFrom("dataColumns")
          .select(["tableId", "name", "deletedAt"])
          .where("tableId", "in", [...new Set(tableIds)])
          .execute();
  const known = new Map<string, { live: Set<string>; trashed: Set<string> }>();
  for (const row of rows) {
    const table = known.get(row.tableId) ?? {
      live: new Set<string>(),
      trashed: new Set<string>(),
    };
    (row.deletedAt === null ? table.live : table.trashed).add(row.name);
    known.set(row.tableId, table);
  }
  return (tableId) => known.get(tableId);
}

/** Whether a stored automation names a field that went, and which. */
async function fieldsGoneOf(
  db: Database,
  automation: Pick<AutomationRow, "tableId">,
  parsed: { trigger: AutomationTrigger; actions: AutomationAction[] },
): Promise<FieldsGone> {
  const parts = { tableId: automation.tableId, ...parsed };
  return automationFieldsGone(
    parts,
    await tableFields(db, automationTables(parts)),
  );
}

const held = (gone: FieldsGone) => gone.fields || gone.script.length > 0;

/** What a held automation's run says: the history shows it translated. */
const heldError = (gone: FieldsGone) =>
  gone.fields ? "Field gone" : "Script field gone";

/** What each automation was last logged as held for: one entry each. */
const LOGGED_HELD = new Map<string, string>();

/**
 * An automation that names a field that went does not run: counted each
 * time, and logged once for what it names. Its settings say it to whoever
 * may change it (`listAutomations`).
 */
function heldBack(
  deps: Pick<AutomationDeps, "log">,
  automation: Pick<AutomationRow, "id" | "trigger" | "actions">,
): void {
  automationFieldsGoneCounted();
  const named = JSON.stringify([automation.trigger, automation.actions]);
  if (LOGGED_HELD.get(automation.id) === named) return;
  LOGGED_HELD.set(automation.id, named);
  deps.log(null, "automation held: a field it names went");
}

/** A name no field bears: a filter's condition on it names nothing. */
const NO_FIELD = "";

/**
 * Checks names against the table as its author sees it: watched columns
 * and filters, written columns, the target table of a new record, the
 * button column, and what a text puts in. A field hidden from the author
 * is refused where a name the table does not have is, by the same error.
 * A text that puts in a field deleted, or in the trash, is refused too:
 * the automation would not run. An action set aside is held to its names
 * alone, and to nothing where the automation `had` it just so, as a field it
 * already waits for may be one whose changes nothing tells.
 */
export async function assertAutomation(
  db: Database,
  table: TableRow,
  input: { trigger: AutomationTrigger; actions: AutomationAction[] },
  authorId: string,
  had: Partial<Pick<AutomationParts, "trigger" | "actions">> = {},
): Promise<void> {
  const { trigger } = input;
  await assertNames(
    db,
    table,
    { trigger, actions: actionsDone(input.actions), waited: had.trigger },
    authorId,
  );
  const aside = newlyAside(input.actions, had.actions ?? [], table.id);
  if (aside.length === 0) return;
  await assertNames(
    db,
    table,
    {
      trigger,
      actions: aside,
      among: input.actions,
      waited: had.trigger,
    },
    authorId,
  );
}

/** Refuses a name that these actions, none of them aside, may not hold. */
async function assertNames(
  db: Database,
  table: TableRow,
  input: {
    trigger: AutomationTrigger;
    actions: AutomationAction[];
    /** All of the automation's, when these are some of them. */
    among?: readonly AutomationAction[];
    /** What it started on before this save. */
    waited?: AutomationTrigger | undefined;
  },
  authorId: string,
): Promise<void> {
  const { actions } = input;
  // Whoever saves a script has read it: what it may name is theirs.
  const saved = {
    tableId: table.id,
    trigger: input.trigger,
    actions: withoutScriptMarks(actions),
  };
  const hidden = await hiddenFrom(db, authorId, automationTables(saved));
  const seen = (tableId: string, names: Iterable<string>) =>
    [...names].filter((name) => !hidden(tableId, name));
  const { engine, rows } = await loadEngine(db, table.id, () => true);
  const own = new Map(
    engine.table.columns
      .filter((column) => !hidden(table.id, column.name))
      .map((column) => [column.name, column]),
  );
  const trigger = input.trigger;
  if (trigger.type === "row_updated" && trigger.columns) {
    if (trigger.columns.some((name) => !own.has(name))) {
      throw new AppError("invalid_automation");
    }
    const waited =
      input.waited?.type === "row_updated" ? input.waited.columns : undefined;
    assertTold(
      engine.table,
      trigger.columns.filter((name) => !waited?.includes(name)),
    );
  }
  /**
   * A filter its run will read as it is written: a condition without the
   * value its field takes is refused by name, as a row rule's is, since a
   * condition left out would let every row through.
   */
  const assertFilter = (on: EngineCatalog, filter: FilterGroup) => {
    const unseen = filterColumnNames(filter).filter((name) =>
      hidden(on.table.id, name),
    );
    try {
      checkFilter(
        on,
        unseen.reduce(
          (group, name) => filterRenaming(group, name, NO_FIELD),
          filter,
        ),
        "rule",
      );
    } catch (error) {
      if (error instanceof AppError && error.code === "invalid_filter") {
        throw error;
      }
      throw new AppError("invalid_automation", { cause: error });
    }
  };
  if (trigger.type === "enters_filter") assertFilter(engine, trigger.filter);
  if (trigger.type === "figure_passes") {
    if (trigger.filter) assertFilter(engine, trigger.filter);
    if (
      (trigger.column !== undefined && !own.has(trigger.column)) ||
      !figureOffered(engine, trigger)
    ) {
      throw new AppError("invalid_automation");
    }
  }
  if (
    trigger.type === "button" &&
    own.get(trigger.column)?.fieldType !== "button"
  ) {
    throw new AppError("invalid_automation");
  }
  // Told by what the trail kept of the change, which holds the changes of
  // TableurDB's own rows alone: on a client's table it would never start.
  if (
    trigger.type === "value_changed" &&
    (table.storage === "external" ||
      own.get(trigger.column)?.fieldType !== "single_select")
  ) {
    throw new AppError("invalid_automation");
  }
  const author = async (): Promise<Reader> => ({
    userId: authorId,
    bindings: (await reachOf(db, { author: authorId })).bindings,
  });
  // The answers of a form its author opens, as they would a link to it.
  if (trigger.type === "form_submitted" && trigger.viewId) {
    await formOf(db, await author(), {
      tableId: table.id,
      viewId: trigger.viewId,
    });
  }
  /** The live table `tableId`, in the automation's base. */
  const baseTable = async (tableId: string): Promise<TableRow> => {
    const known = rows.tables.find((item) => item.id === tableId);
    const [other] = known
      ? [known]
      : await db
          .selectFrom("dataTables")
          .selectAll()
          .where("id", "=", tableId)
          .where(liveTable())
          .limit(1)
          .execute();
    if (!other || other.baseId !== table.baseId) {
      throw new AppError("invalid_automation");
    }
    return other;
  };
  /** Actions about the rows of `writes`: its fields must be writable. */
  const assertSteps = async (
    list: readonly AutomationStep[],
    writes: EngineCatalog,
  ) => {
    const columns = new Map(
      writes.table.columns
        .filter((column) => !hidden(writes.table.id, column.name))
        .map((column) => [column.name, column]),
    );
    for (const action of list) {
      if (action.type === "update_record") {
        const links = new Set(linkColumns(writes).map(({ name }) => name));
        for (const name of Object.keys(action.values)) {
          const column = columns.get(name);
          if (
            !column ||
            !(isWritableType(column.fieldType) || links.has(name))
          ) {
            throw new AppError("invalid_automation");
          }
        }
      }
      if (action.type === "notify" && action.columns) {
        // Whoever its rows name: fields of people. One hidden from its
        // author is refused below, as a field that went is.
        const people = fieldsHolding(writes, "people");
        if (action.columns.some((name) => !people.has(name))) {
          throw new AppError("invalid_automation");
        }
      }
      if (action.type === "send_email" && action.attachments) {
        const files = fieldsHolding(writes, "files");
        if (action.attachments.some((name) => !files.has(name))) {
          throw new AppError("invalid_automation");
        }
      }
      if (action.type === "make_link") {
        // A form of the row's own table: the link asks its questions of it.
        await chosenFormOf(db, await author(), {
          tableId: writes.table.id,
          viewId: action.viewId,
        });
      }
      if (action.type === "read_dashboard") {
        await assertDashboardRead(db, authorId, {
          baseId: table.baseId,
          dashboardId: action.dashboardId,
          filters: action.filters,
        });
      }
      if (action.type === "create_record") {
        const other = await baseTable(action.tableId);
        const loaded = await loadEngine(db, other.id, () => true);
        const writable = new Set(
          seen(
            other.id,
            [...writeColumns(loaded.engine), ...linkColumns(loaded.engine)].map(
              (column) => column.name,
            ),
          ),
        );
        if (Object.keys(action.values).some((name) => !writable.has(name))) {
          throw new AppError("invalid_automation");
        }
      }
    }
  };
  for (const action of actions) {
    if (action.type === "wait") {
      if (action.until) assertFilter(engine, action.until);
    } else if (action.type === "branch") {
      assertFilter(engine, action.when);
      await assertSteps([...action.then, ...(action.otherwise ?? [])], engine);
    } else if (action.type === "for_each") {
      const other = await baseTable(action.tableId);
      const loaded = await loadEngine(db, other.id, () => true);
      if (action.filter) assertFilter(loaded.engine, action.filter);
      await assertSteps(action.actions, loaded.engine);
    } else if (action.type === "import_file") {
      const fillable = importableColumns(engine, table.storage === "external");
      if (
        action.fields.some(
          ({ column }) => !own.has(column) || !fillable.has(column),
        )
      ) {
        throw new AppError("invalid_automation");
      }
    } else {
      await assertSteps(stepsOf([action]), engine);
    }
  }
  const all = await tableFields(db, automationTables(saved));
  const fields = (tableId: string): TableFields | undefined => {
    const known = all(tableId);
    return (
      known && {
        live: new Set(seen(tableId, known.live)),
        trashed: new Set(seen(tableId, known.trashed)),
      }
    );
  };
  if (held(automationFieldsGone(saved, fields))) {
    throw new AppError("invalid_automation");
  }
  // A name nothing gives would leave a hole in each message sent.
  const [unknown] = unknownTextKeys(saved, fields, input.among);
  if (unknown !== undefined) {
    throw new AppError("unknown_text_key", `{{${unknown}}}`);
  }
}

/** What a stored automation says of its secrets: never a value. */
function secretInfo(stored: unknown): AutomationSecretInfo[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((item: unknown) => {
    if (!item || typeof item !== "object") return [];
    const { name, host, setAt } = item as Record<string, unknown>;
    return typeof name === "string" &&
      typeof host === "string" &&
      typeof setAt === "string"
      ? [{ name, host, setAt }]
      : [];
  });
}

/** An automation's secrets, opened: for the run that sends them. */
function openSecrets(
  row: Pick<AutomationRow, "secretsCiphertext" | "secretsNonce">,
  key: KeyRing,
): Map<string, ScriptSecret> {
  const opened = new Map<string, ScriptSecret>();
  if (!row.secretsCiphertext || !row.secretsNonce) return opened;
  const kept: unknown = JSON.parse(
    decryptSecret(row.secretsCiphertext, row.secretsNonce, key, "automation"),
  );
  if (!kept || typeof kept !== "object") return opened;
  for (const [name, secret] of Object.entries(kept)) {
    const { host, value } = (secret ?? {}) as Record<string, unknown>;
    if (typeof host === "string" && typeof value === "string") {
      opened.set(name, { host, value });
    }
  }
  return opened;
}

/**
 * The secrets an automation keeps once `asked` is applied to those it
 * has (ADR 0101). A secret named without a value keeps the one it has,
 * for the same host only: sent elsewhere, it is given again, or anyone
 * who may edit the automation could point it at a host of their own.
 * One that is not named is dropped.
 */
function mergeSecrets(
  asked: readonly AutomationSecretInput[],
  kept: ReadonlyMap<string, ScriptSecret>,
  info: readonly AutomationSecretInfo[],
  now: Date,
): { values: Map<string, ScriptSecret>; info: AutomationSecretInfo[] } {
  const values = new Map<string, ScriptSecret>();
  const said: AutomationSecretInfo[] = [];
  for (const secret of asked) {
    const before = kept.get(secret.name);
    // A host is compared as a request's is read: in lower case.
    const host = secret.host.toLowerCase();
    if (secret.value !== undefined) {
      values.set(secret.name, { host, value: secret.value });
      said.push({ name: secret.name, host, setAt: now.toISOString() });
      continue;
    }
    if (!before || before.host !== host) {
      throw new AppError("secret_value_required", secret.name);
    }
    values.set(secret.name, before);
    said.push({
      name: secret.name,
      host,
      setAt:
        info.find((item) => item.name === secret.name)?.setAt ??
        now.toISOString(),
    });
  }
  return { values, info: said };
}

/**
 * A table's automations, each saying whether a field it names went
 * (`fieldsGone`: in the trash, deleted) and which fields deleted for good
 * its scripts may name (`scriptFields`): either holds it until it is put
 * right. `callsStopped` says that one it calls would not run, `calledBy`
 * how many of the base's call it.
 */
export async function listAutomations(db: Database, tableId: string) {
  const rows = await db
    .selectFrom("automations as a")
    .leftJoin("users as u", "u.id", "a.createdBy")
    .leftJoin("delegatedAccesses as h", (join) =>
      join
        .onRef("h.automationId", "=", "a.id")
        .on("h.kind", "=", "inbound_hook")
        .on("h.revokedAt", "is", null),
    )
    .leftJoin("automationFigures as f", "f.automationId", "a.id")
    .selectAll("a")
    .select(["u.displayName as createdByName", "h.refusedAt"])
    .select(["f.readAt as figureReadAt", "f.missedAt as figureMissedAt"])
    .where("a.tableId", "=", tableId)
    .orderBy("a.createdAt", "asc")
    .execute();
  const parsed = rows.map((row) => parseStored(row));
  const fields = await tableFields(
    db,
    parsed.flatMap((parts) =>
      parts ? automationTables({ tableId, ...parts }) : [],
    ),
  );
  const stopped = await callsStopped(
    db,
    parsed.map((parts) =>
      automationsCalled(actionsDone(parts?.actions ?? []), tableId),
    ),
  );
  const callers = await callersOf(
    db,
    rows.map((row) => row.id),
  );
  const authorGone = await authorsGoneOn(
    db,
    tableId,
    "automations",
    rows.map((row) => row.createdBy),
  );
  return rows.map((row, index) => {
    const { createdByName: createdBy, ...automation } = row;
    const { figureReadAt, figureMissedAt } = row;
    const parts = parsed[index];
    const gone = parts
      ? automationFieldsGone({ tableId, ...parts }, fields)
      : { fields: false, script: [] };
    return {
      id: automation.id,
      name: automation.name,
      description: automation.description,
      enabled: automation.enabled,
      /** When it was last saved or switched: what an editor was opened on. */
      updatedAt: automation.updatedAt.toISOString(),
      trigger: automation.trigger as AutomationTrigger,
      actions: automation.actions as AutomationAction[],
      // Their names and hosts, for whoever edits it: no value leaves.
      secrets: secretInfo(automation.secrets),
      createdBy,
      /** Whose account saved it last: the list keeps it to itself. */
      savedBy: automation.createdBy,
      nextRunAt: automation.nextRunAt?.toISOString() ?? null,
      /** Of one that watches a figure, when it was last read, and since when it is not. */
      figureReadAt: figureReadAt?.toISOString() ?? null,
      figureMissedAt: figureMissedAt?.toISOString() ?? null,
      lastRunAt: automation.lastRunAt?.toISOString() ?? null,
      /** How the run of `lastRunAt` went, the last to end or to begin waiting. */
      lastRunStatus: automation.lastRunStatus,
      /** When a call was last refused for want of the proof it asks. */
      callRefusedAt: automation.refusedAt?.toISOString() ?? null,
      fieldsGone: gone.fields,
      scriptFields: gone.script,
      callsStopped: stopped[index] ?? false,
      /** Whoever made it may no longer act there: it does not run (ADR 0290). */
      authorGone: authorGone(automation.createdBy),
      calledBy: callers.get(automation.id) ?? 0,
    };
  });
}

/** For each list of calls, whether one is to an automation that would not run. */
async function callsStopped(
  db: Database,
  calls: ReadonlyArray<ReturnType<typeof automationsCalled>>,
): Promise<boolean[]> {
  const ids = calls.flat().map((call) => call.automationId);
  if (ids.length === 0) return calls.map(() => false);
  const found = await db
    .selectFrom("automations")
    .select(["id", "tableId", "trigger"])
    .where("id", "in", ids)
    .where("enabled", "=", true)
    .execute();
  const runs = new Set(
    found
      .filter(({ trigger }) => {
        const read = automationTriggerSchema.safeParse(trigger);
        return read.success && read.data.type === "called";
      })
      .map(({ id, tableId }) => `${id} ${tableId}`),
  );
  return calls.map((list) =>
    list.some((call) => !runs.has(`${call.automationId} ${call.tableId}`)),
  );
}

/** How many automations call each of these, whichever table they are on. */
async function callersOf(
  db: Database,
  automationIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  if (automationIds.length === 0) return new Map();
  // Those of the base alone: an automation calls none of another's.
  const { rows } = await sql<{ called: string; callers: string }>`
    select call.id #>> '{}' as called, count(distinct a.id) as callers
      from automations a
      join data_tables t on t.id = a.table_id
      cross join lateral jsonb_path_query(
        a.actions,
        'strict $.** ? (@.type == "call_automation" && exists(@.automationId)).automationId'
      ) as call(id)
     where t.base_id in (
             select own.base_id
               from automations one
               join data_tables own on own.id = one.table_id
              where one.id in (${sql.join(automationIds)}))
       and call.id #>> '{}' in (${sql.join(automationIds)})
     group by 1
  `.execute(db);
  return new Map(rows.map((row) => [row.called, Number(row.callers)]));
}

/** What an automation holds, and whose account saved it last. */
export type SavedParts = AutomationParts & { savedBy?: string | null };

/**
 * Whether someone reads an automation whole: one that names, in any place
 * (a watched field, a condition, a field written, a text, a script), a
 * field hidden from them (`hiddenFrom`) is kept from them altogether, as a
 * list that showed it would name the field. Asked of the automations given
 * at once.
 *
 * The words of a script they saved themselves are theirs, and are not looked
 * at: no save checks them, so that hiding it would tell which of the words
 * they wrote is a field's name.
 */
export async function readsWhole(
  db: Database,
  userId: string,
  automations: readonly SavedParts[],
): Promise<(parts: SavedParts) => boolean> {
  const tables = [
    ...new Set(automations.flatMap((parts) => automationTables(parts))),
  ];
  const hidden = await hiddenFrom(db, userId, tables);
  const fields = await tableFields(db, tables);
  const unseen = tables.flatMap((tableId) => {
    const known = fields(tableId);
    return known
      ? [...known.live, ...known.trashed]
          .filter((name) => hidden(tableId, name))
          .map((name) => ({ tableId, name }))
      : [];
  });
  return ({ savedBy, ...parts }) => {
    const read =
      savedBy === userId
        ? { ...parts, actions: withoutScriptCode(parts.actions) }
        : parts;
    return !unseen.some(
      ({ tableId, name }) =>
        forgetFieldInAutomation(read, tableId, name) !== null,
    );
  };
}

/** Refuses an automation its reader does not read whole, as one not there. */
export async function automationSeenBy(
  db: Database,
  userId: string,
  automationId: string,
): Promise<void> {
  const row = await db
    .selectFrom("automations")
    .selectAll()
    .where("id", "=", automationId)
    .executeTakeFirst();
  const parts = row ? parseStored(row) : null;
  if (!row || !parts) return;
  const saved = { tableId: row.tableId, savedBy: row.createdBy, ...parts };
  const whole = await readsWhole(db, userId, [saved]);
  if (!whole(saved)) {
    throw new AppError("no_row");
  }
}

export async function automationTableId(
  db: Database,
  automationId: string,
): Promise<string> {
  const row = await db
    .selectFrom("automations")
    .select("tableId")
    .where("id", "=", automationId)
    .executeTakeFirst();
  if (!row) {
    throw new AppError("no_row");
  }
  return row.tableId;
}

function scheduleFor(
  trigger: AutomationTrigger,
  enabled: boolean,
): Date | null {
  return trigger.type === "schedule" && enabled
    ? nextScheduleRun(trigger, new Date())
    : null;
}

/** A webhook trigger's token: what its secret address ends with. */
const HOOK_TOKEN = /^tdbhook_[A-Za-z0-9_-]{43}$/;

function newHookToken(): string {
  return `tdbhook_${randomBytes(32).toString("base64url")}`;
}

/**
 * An automation's inbound secret after a save, in its transaction (ADR
 * 0131, §5): a webhook trigger keeps its live secret, now its saver's, or
 * gets one, returned once; any other trigger revokes it.
 */
async function keepInboundHook(
  tx: AuditTx,
  automationId: string,
  authorId: string,
  wanted: boolean,
): Promise<string | undefined> {
  const live = (
    query: UpdateQueryBuilder<
      DB,
      "delegatedAccesses",
      "delegatedAccesses",
      UpdateResult
    >,
  ) =>
    query
      .where("kind", "=", "inbound_hook")
      .where("automationId", "=", automationId)
      .where("revokedAt", "is", null);
  if (!wanted) {
    await live(
      tx.updateTable("delegatedAccesses").set({ revokedAt: new Date() }),
    ).execute();
    return undefined;
  }
  const kept = await live(tx.updateTable("delegatedAccesses").set({ authorId }))
    .returning("id")
    .executeTakeFirst();
  if (kept) return undefined;
  const token = newHookToken();
  await tx
    .insertInto("delegatedAccesses")
    .values({
      kind: "inbound_hook",
      name: "",
      authorId,
      automationId,
      secretHash: hashSecret(token),
    })
    .execute();
  return token;
}

/**
 * The automation `automationId`, when another may call it about a row of
 * `tableId`: one of that table's, that a call starts.
 */
async function callableAutomation(
  db: Database,
  automationId: string,
  tableId: string,
): Promise<{ id: string; name: string; enabled: boolean }> {
  const row = await db
    .selectFrom("automations")
    .select(["id", "name", "enabled", "trigger"])
    .where("id", "=", automationId)
    .where("tableId", "=", tableId)
    .executeTakeFirst();
  const trigger = automationTriggerSchema.safeParse(row?.trigger);
  if (!row || !trigger.success || trigger.data.type !== "called") {
    throw new AppError("automation_not_callable");
  }
  return row;
}

/**
 * Refuses the automations these actions call that whoever saves them could
 * not call: gone, on another table than the rows they are called about, or
 * naming a field hidden from them. `manages` refuses a table whose
 * automations they do not manage.
 */
export async function assertCalled(
  db: Database,
  userId: string,
  tableId: string,
  actions: readonly AutomationAction[],
  manages: (tableId: string) => Promise<unknown>,
): Promise<void> {
  for (const called of automationsCalled(actions, tableId)) {
    await manages(called.tableId);
    await callableAutomation(db, called.automationId, called.tableId);
    try {
      await automationSeenBy(db, userId, called.automationId);
    } catch (cause) {
      throw new AppError("automation_not_callable", { cause });
    }
  }
}

/**
 * The tables an automation's actions write, nested ones included: its
 * author needs write access to each.
 */
export function writtenTables(actions: readonly AutomationAction[]): string[] {
  return tablesNamed(actions);
}

/** A permission, and the table it is asked on. */
type Asked = { tableId: string; permission: Permission };

/**
 * What saving these actions asks of whoever saves them, who becomes their
 * author, beyond managing the automations of the table and of those they
 * call: a write of each table they write, an import into their own when they
 * bring a file in, a deletion there when they take out what left the file, an
 * export of each table their values leave (into another table, or out of the
 * instance), a link's publishing. Nothing for an action set aside.
 */
export function savingAsks(
  kept: readonly AutomationAction[],
  tableId: string,
): Asked[] {
  const actions = actionsDone(kept);
  const on = (permission: Permission, tables: readonly string[]) =>
    tables.map((table): Asked => ({ tableId: table, permission }));
  const linked = linksMade(actions, tableId).map((link) => link.tableId);
  return [
    ...on("rows.write", writtenTables(actions)),
    ...on("data.import", importsFile(actions) ? [tableId] : []),
    ...on("rows.delete", trashesGoneRows(actions) ? [tableId] : []),
    ...on("data.export", tablesTakenOut(actions, tableId)),
    ...on("publish", linked),
    ...on("rows.write", linked),
  ];
}

/** What these automations hold now, by their id, without those that no longer read. */
export async function storedParts(
  db: Database,
  automationIds: readonly string[],
): Promise<Map<string, SavedParts>> {
  if (automationIds.length === 0) return new Map();
  const rows = await db
    .selectFrom("automations")
    .select(["id", "tableId", "trigger", "actions", "createdBy"])
    .where("id", "in", automationIds)
    .execute();
  return new Map(
    rows.flatMap((row) => {
      const parts = parseStored(row);
      const { tableId, createdBy: savedBy } = row;
      return parts ? [[row.id, { tableId, savedBy, ...parts }]] : [];
    }),
  );
}

/**
 * A new secret address for a webhook automation; the old one stops. Only
 * the token's hash is kept: the address shows once.
 */
export async function renewAutomationWebhook(
  db: Database,
  actorId: string,
  automationId: string,
): Promise<string> {
  const row = await db
    .selectFrom("automations")
    .select(["trigger", "tableId", "createdBy"])
    .where("id", "=", automationId)
    .executeTakeFirst();
  const trigger = automationTriggerSchema.safeParse(row?.trigger);
  if (!row || !trigger.success || trigger.data.type !== "webhook") {
    throw new AppError("invalid_automation");
  }
  const token = newHookToken();
  await withAudit(
    db,
    { userId: actorId, tableId: row.tableId, source: "web" },
    async (tx) => {
      // The live secret takes the new value; with none, one is made, the
      // automation's author's, who it runs as.
      const renewed = await tx
        .updateTable("delegatedAccesses")
        .set({ secretHash: hashSecret(token) })
        .where("kind", "=", "inbound_hook")
        .where("automationId", "=", automationId)
        .where("revokedAt", "is", null)
        .returning("id")
        .executeTakeFirst();
      if (!renewed) {
        await tx
          .insertInto("delegatedAccesses")
          .values({
            kind: "inbound_hook",
            name: "",
            authorId: row.createdBy ?? actorId,
            automationId,
            secretHash: hashSecret(token),
          })
          .execute();
      }
    },
  );
  return token;
}

/** A call as it was sent, for the proof some ask, and what opens its secret. */
type ReceivedCall = SentCall & {
  key: KeyRing | undefined;
  log: (error: unknown, message: string) => void;
};

/** What the call to a webhook automation's address is told. */
export type CallAnswer =
  /** It names no enabled automation: the same whatever the reason. */
  | { kind: "unknown" }
  /** It does not prove who sends it, as the automation asks. */
  | { kind: "unproved" }
  /** Its run waits in the queue. */
  | { kind: "queued" }
  /** What its `answer` step gives. */
  | { kind: "answered"; status: number; body: string; json: boolean }
  /** Its run ended before it answered: a step failed, or it did not start. */
  | { kind: "failed" }
  /** As many runs as a minute takes have started: another one will do. */
  | { kind: "busy"; retryAfter: number }
  /** It still runs, longer than a caller waits. */
  | { kind: "late" };

/**
 * Says that a call was refused for want of its proof, once a minute at most:
 * whether it did, this time.
 */
async function noteCallRefused(
  db: Database,
  accessId: string,
): Promise<boolean> {
  const noted = await db
    .updateTable("delegatedAccesses")
    .set({ refusedAt: new Date() })
    .where("id", "=", accessId)
    .where((eb) =>
      eb.or([
        eb("refusedAt", "is", null),
        eb("refusedAt", "<", new Date(Date.now() - 60_000)),
      ]),
    )
    .executeTakeFirst();
  return noted.numUpdatedRows > 0n;
}

/**
 * Whether a call gives the proof its automation asks. One whose secret is
 * gone, or no longer opens, asks it still, and nothing gives it: the
 * operator is told why, the caller what any other is.
 */
async function callProved(
  db: Database,
  automation: AutomationRow & { accessId: string },
  proof: CallProof,
  sent: ReceivedCall | undefined,
): Promise<boolean> {
  let unopened: unknown;
  try {
    const kept = sent?.key && openSecrets(automation, sent.key);
    const secret = kept?.get(proof.secret);
    if (sent && secret && provesSender(proof, secret.value, sent)) return true;
  } catch (error) {
    unopened = error;
  }
  const noted = await noteCallRefused(db, automation.accessId);
  if (noted && unopened !== undefined) {
    sent?.log(unopened, "an automation's secrets could not be opened");
  }
  return false;
}

/**
 * A call to a webhook automation's address, with the body's fields as
 * values. One run is queued, unless the automation answers its caller
 * (ADR 0249): it then runs now, in the request, as a pressed button's does.
 */
export async function callWebhookAutomation(
  db: Database,
  token: string,
  body: unknown,
  /** What a run made in the request takes: asked when there is one. */
  runDeps: () => Promise<AutomationDeps>,
  sent?: ReceivedCall,
): Promise<CallAnswer> {
  if (!HOOK_TOKEN.test(token)) return { kind: "unknown" };
  const automation = await db
    .selectFrom("delegatedAccesses as a")
    .innerJoin("automations as m", "m.id", "a.automationId")
    .selectAll("m")
    .select("a.id as accessId")
    .where("a.kind", "=", "inbound_hook")
    .where("a.secretHash", "=", hashSecret(token))
    .where(liveAccess)
    .where("m.enabled", "=", true)
    .executeTakeFirst();
  const trigger = automationTriggerSchema.safeParse(automation?.trigger);
  if (!automation || !trigger.success || trigger.data.type !== "webhook") {
    return { kind: "unknown" };
  }
  const { proof } = trigger.data;
  if (proof && !(await callProved(db, automation, proof, sent))) {
    return { kind: "unproved" };
  }
  const values = webhookTemplateValues(body);
  if (answersCall(parseStored(automation)?.actions ?? [])) {
    return answeredRun(await runDeps(), automation, values);
  }
  await addJob(
    db,
    runTask(automation.actions),
    { automationId: automation.id, values },
    // Actions send mail and call URLs: a run is never repeated.
  );
  return { kind: "queued" };
}

/** When to ask again for an answer that found no place to run. */
const ANSWER_RETRY_SECONDS = 5;

/** The runs under way in this process that answer a call. */
const answering = new RunSeats(
  ceilingOf("automation.answers_at_once"),
  ceilingOf("automation.answers_in_process"),
);

/** A run whose caller waits for its answer, as long as a caller does. */
async function answeredRun(
  deps: AutomationDeps,
  automation: AutomationRow,
  values: Record<string, string>,
): Promise<CallAnswer> {
  // Refused before it starts, it leaves no line in the runs: a caller that
  // insists would fill them.
  const leave = answering.enter(automation.id);
  if (!leave) {
    automationRunPaced("dropped");
    return { kind: "busy", retryAfter: ANSWER_RETRY_SECONDS };
  }
  const at = deps.clock?.();
  let startedAt: Date | null = null;
  try {
    const pace = paceIn((await readGateSettings(deps.db)).limits);
    startedAt = await startRun(deps.db, automation.id, pace, at);
    if (!startedAt) {
      automationRunPaced("dropped");
      const next = await nextMinute(deps.db, at);
      const wait = next.getTime() - (at ?? new Date()).getTime();
      return { kind: "busy", retryAfter: Math.max(1, Math.ceil(wait / 1000)) };
    }
  } finally {
    if (!startedAt) leave();
  }
  let waiting = true;
  let answered: CallAnswer | undefined;
  const run = runAutomation(deps, automation, {
    depth: 0,
    trigger: "webhook",
    extra: values,
    startedAt,
    answer: (reply) => {
      if (!waiting) throw new AppError("answer_too_late");
      answered = { kind: "answered", ...reply };
    },
  })
    .then(
      () => answered ?? { kind: "failed" as const },
      (error: unknown) => {
        deps.log(error, "an automation that answers its caller failed");
        return { kind: "failed" as const };
      },
    )
    // Its place is held until it ends, whether or not it is waited for.
    .finally(leave);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<CallAnswer>((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: "late" });
    }, deps.answerMs ?? ANSWER_MS);
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    waiting = false;
    clearTimeout(timer);
  }
}

/** What an import's address says once it leads to no public HTTPS file. */
async function assertFollowable(action: ImportFileAction): Promise<void> {
  try {
    await assertPublicHttps(shareFileAddress(action.url, "sheet"));
  } catch (error) {
    throw new AppError("download_address_refused", { cause: error });
  }
}

/** What a call's address says once it is not public HTTPS. */
async function assertCallable(address: string): Promise<void> {
  try {
    await assertPublicHttps(address);
  } catch (error) {
    throw new AppError("call_address_refused", { cause: error });
  }
}

async function assertPublicWebhookActions(
  actions: readonly AutomationAction[],
): Promise<void> {
  for (const action of actions) {
    if (action.type === "import_file") {
      await assertFollowable(action);
      continue;
    }
    for (const step of stepsOf([action])) {
      if (
        step.type === "call_webhook" ||
        step.type === "send_slack" ||
        step.type === "send_teams"
      ) {
        await assertCallable(step.url);
      }
    }
  }
}

/** The host a call goes to, or nothing when its address is not HTTPS. */
function callHost(address: string): string | undefined {
  try {
    const url = new URL(address);
    return url.protocol === "https:" ? url.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A header may name a secret of this automation, sent only to the host
 * the call goes to (ADR 0101, 0223).
 */
function assertHeaderSecrets(
  actions: readonly AutomationAction[],
  hosts: ReadonlyMap<string, string>,
): void {
  for (const step of stepsOf(actions)) {
    if (step.type !== "call_webhook") continue;
    const host = callHost(step.url);
    if (!host) throw new AppError("invalid_automation");
    for (const value of Object.values(step.headers ?? {})) {
      for (const name of secretNames(value)) {
        const kept = hosts.get(name);
        if (!kept) throw new AppError("unknown_secret", name);
        if (kept !== host) {
          throw new AppError("secret_for_another_host", name);
        }
      }
    }
  }
}

/**
 * The secrets to keep of an automation saved without a word of them, once
 * the proof one served is asked no more: that one goes nowhere, and serves
 * nothing. Undefined when they stay as they are.
 */
function withoutIdleProof(
  kept: unknown,
  proof: CallProof | undefined,
): AutomationSecretInput[] | undefined {
  const secrets = secretInfo(kept);
  const used = secrets.filter(
    ({ name, host }) => host !== "" || name === proof?.secret,
  );
  return used.length === secrets.length
    ? undefined
    : used.map(({ name, host }) => ({ name, host }));
}

type AutomationInput = {
  id?: string | undefined;
  tableId: string;
  createdBy: string;
  name: string;
  /** What it is there for; absent, the one it has stays. */
  description?: string | undefined;
  /** Absent, the one it has stays switched on or off as it is. */
  enabled?: boolean | undefined;
  trigger: AutomationTrigger;
  actions: AutomationAction[];
  /** The secrets to keep; absent, those it has stay as they are. */
  secrets?: AutomationSecretInput[] | undefined;
  /** When the one its editor was opened on was saved: refused if it was since. */
  opened?: string | undefined;
  source?: string;
};

/**
 * What the instance checks of an automation before it is kept, and what it
 * would keep: the one saved until then, and the columns to write. A trial
 * of what is on screen passes here too, and writes nothing.
 */
async function checkedAutomation(
  db: Database,
  input: AutomationInput,
  key: KeyRing | undefined,
) {
  const actions = actionsDone(input.actions);
  // Same public-HTTPS check as table webhooks: refuse private targets at
  // save time, not only when the action runs.
  await assertPublicWebhookActions(actions);
  // A script runs only where an administrator allowed scripts (ADR 0099).
  if (hasScript(actions) && !(await readGateSettings(db)).automationScripts) {
    throw new AppError("scripts_disabled");
  }
  const current = input.id
    ? await db
        .selectFrom("automations")
        .selectAll()
        .where("id", "=", input.id)
        .executeTakeFirst()
    : undefined;
  if (input.id && !current) throw new AppError("no_row");
  const enabled = input.enabled ?? current?.enabled ?? true;
  const proof = callProofOf(input.trigger);
  const secrets = sealSecrets(
    input.secrets ?? withoutIdleProof(current?.secrets, proof),
    current,
    key,
  );
  // Names and hosts are on the row; a revert may save without the key.
  const keptHosts = new Map(
    secretInfo(
      secrets.secrets !== undefined ? secrets.secrets : current?.secrets,
    ).map((item) => [item.name, item.host]),
  );
  assertHeaderSecrets(actions, keptHosts);
  // One that is sent somewhere is known there: it proves nothing here.
  if (proof && keptHosts.get(proof.secret) !== "") {
    throw new AppError("unknown_secret", proof.secret);
  }
  const values = {
    ...secrets,
    name: input.name,
    description:
      input.description === undefined
        ? (current?.description ?? null)
        : input.description || null,
    enabled,
    trigger: input.trigger,
    // Saved, a script has been read: what it may name is its author's.
    actions: withoutScriptMarks(input.actions),
    nextRunAt: scheduleFor(input.trigger, enabled),
    updatedAt: new Date(),
  };
  return { current, values };
}

/**
 * Whether a save would change nothing: it came again, its answer lost. One
 * that gives a secret a value does not say: what is kept is sealed.
 */
function alreadySaved(
  asked: AutomationInput,
  current: AutomationRow | undefined,
  values: Awaited<ReturnType<typeof checkedAutomation>>["values"],
): boolean {
  const kept = (row: Pick<AutomationRow, keyof typeof values>) => ({
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    trigger: row.trigger,
    actions: row.actions,
    secrets: secretInfo(row.secrets).map(({ name, host }) => ({ name, host })),
  });
  return (
    current !== undefined &&
    !asked.secrets?.some(({ value }) => value !== undefined) &&
    sameDocument(kept(current), kept({ ...current, ...values }))
  );
}

/** Holds an automation until the end, still as it was read (`overOthers`). */
async function holdAutomation(
  tx: AuditTx,
  read: Pick<AutomationRow, "id" | "updatedAt">,
): Promise<void> {
  const now = await tx
    .selectFrom("automations")
    .select("updatedAt")
    .where("id", "=", read.id)
    .forUpdate()
    .executeTakeFirst();
  if (now?.updatedAt.getTime() !== read.updatedAt.getTime()) {
    throw new ReadMoved();
  }
}

/** An automation once saved: its webhook's token when one was just made. */
type SavedAutomation = { id: string; updatedAt: Date; webhookToken?: string };

/**
 * Saves an automation whole: a new one, or the one `id` names, unless it was
 * saved since its editor was `opened` (ADR 0311).
 */
export async function saveAutomation(
  db: Database,
  asked: AutomationInput,
  /** Seals the secrets again, where the save changes them. */
  key?: KeyRing,
): Promise<SavedAutomation> {
  return overOthers(() => saveOnce(db, asked, key));
}

/**
 * Makes an automation, under the id its author's page gave it when it gave
 * one (ADR 0311). Sent again, its answer lost, it is the same one, saved as
 * it now is: as it was switched since, and its webhook at a new address, the
 * first having been told to nobody.
 */
export async function createAutomation(
  db: Database,
  input: AutomationInput,
  key?: KeyRing,
): Promise<SavedAutomation> {
  const { id, enabled, ...body } = input;
  return overOthers(async () => {
    const made =
      id &&
      (await db
        .selectFrom("automations")
        .select(["tableId", "createdBy"])
        .where("id", "=", id)
        .executeTakeFirst());
    if (!made) return saveOnce(db, { ...body, enabled }, key, id);
    if (made.tableId !== body.tableId || made.createdBy !== body.createdBy) {
      throw new AppError("invalid_automation");
    }
    const saved = await saveOnce(db, { ...body, id }, key);
    if (body.trigger.type !== "webhook" || saved.webhookToken) return saved;
    const webhookToken = await renewAutomationWebhook(db, body.createdBy, id);
    return { ...saved, webhookToken };
  });
}

async function saveOnce(
  db: Database,
  asked: AutomationInput,
  key: KeyRing | undefined,
  /** The id a new one takes; without it, one is made for it. */
  newId?: string,
): Promise<SavedAutomation> {
  const { current, values } = await checkedAutomation(db, asked, key);
  const { opened } = asked;
  if (
    opened &&
    current?.updatedAt.getTime() !== Date.parse(opened) &&
    !alreadySaved(asked, current, values)
  ) {
    throw new AppError("saved_meanwhile");
  }
  const input = { ...asked, enabled: values.enabled };
  const { updatedAt } = values;
  // A webhook trigger keeps its address; a new one gets one, shown once.
  const hook = input.trigger.type === "webhook";
  // Switched off, it notes nothing: it reads its condition when switched on.
  const inside =
    input.enabled && input.trigger.type === "enters_filter"
      ? { trigger: input.trigger }
      : null;
  const watched = input.trigger.type === "figure_passes" ? input.trigger : null;
  if (current) {
    // Whoever saves an automation answers for it: it runs with their rights.
    const id = current.id;
    // A changed condition is read anew: the rows inside it now are noted,
    // and one starts the automation when it comes to meet it afterwards.
    const kept = sameCondition(current, input);
    const figure = kept ? null : await figureNow(db, input, watched);
    const token = await withAudit(
      db,
      {
        userId: input.createdBy,
        tableId: input.tableId,
        source: input.source ?? "web",
      },
      async (tx) => {
        await holdAutomation(tx, current);
        await tx
          .updateTable("automations")
          // An absence told was the former author's.
          .set({
            ...values,
            createdBy: input.createdBy,
            authorGoneToldAt: null,
          })
          .where("id", "=", id)
          .execute();
        if (!kept) {
          await tx
            .deleteFrom("automationMatches")
            .where("automationId", "=", id)
            .execute();
          if (inside) await noteRowsInside(db, tx, { ...input, ...inside, id });
          await beginFigure(tx, id, figure);
        }
        // Both sides may agree now: only a call refused from here on is said.
        await tx
          .updateTable("delegatedAccesses")
          .set({ refusedAt: null })
          .where("automationId", "=", id)
          .where("refusedAt", "is not", null)
          .execute();
        return keepInboundHook(tx, id, input.createdBy, hook);
      },
    );
    return { id, updatedAt, ...(token ? { webhookToken: token } : {}) };
  }
  const figure = await figureNow(db, input, watched);
  const created = await withAudit(
    db,
    { userId: input.createdBy, tableId: input.tableId, source: "web" },
    async (tx) => {
      const row = await tx
        .insertInto("automations")
        .values({
          ...values,
          ...(newId ? { id: newId } : {}),
          tableId: input.tableId,
          createdBy: input.createdBy,
        })
        // Sent twice at once: the other one is made by now.
        .onConflict((conflict) => conflict.column("id").doNothing())
        .returning("id")
        .executeTakeFirst();
      if (!row) throw new ReadMoved();
      if (inside) {
        await noteRowsInside(db, tx, { ...input, ...inside, id: row.id });
      }
      await beginFigure(tx, row.id, figure);
      const token = await keepInboundHook(tx, row.id, input.createdBy, hook);
      return { id: row.id, token };
    },
  );
  return {
    id: created.id,
    updatedAt,
    ...(created.token ? { webhookToken: created.token } : {}),
  };
}

/** An automation as it is on screen, held to what a save holds it to, for a trial. */
export async function unsavedAutomation(
  db: Database,
  input: AutomationInput,
  key: KeyRing,
): Promise<RunnableAutomation> {
  const { current, values } = await checkedAutomation(db, input, key);
  return {
    id: current?.id ?? randomUUID(),
    tableId: input.tableId,
    createdBy: input.createdBy,
    secrets: current?.secrets ?? [],
    secretsCiphertext: current?.secretsCiphertext ?? null,
    secretsNonce: current?.secretsNonce ?? null,
    ...values,
  };
}

/**
 * The columns that hold an automation's secrets after a save: nothing
 * when the save does not speak of them, the list of their names and the
 * sealed values otherwise.
 */
function sealSecrets(
  asked: readonly AutomationSecretInput[] | undefined,
  current:
    | Pick<AutomationRow, "secrets" | "secretsCiphertext" | "secretsNonce">
    | undefined,
  key: KeyRing | undefined,
): {
  secrets?: AutomationSecretInfo[];
  secretsCiphertext?: Buffer | null;
  secretsNonce?: Buffer | null;
} {
  if (asked === undefined) return {};
  if (asked.length === 0) {
    return { secrets: [], secretsCiphertext: null, secretsNonce: null };
  }
  if (!key) throw new AppError("internal_error");
  const merged = mergeSecrets(
    asked,
    current ? openSecrets(current, key) : new Map(),
    secretInfo(current?.secrets),
    new Date(),
  );
  const sealed = encryptSecret(
    JSON.stringify(Object.fromEntries(merged.values)),
    key,
    "automation",
  );
  return {
    secrets: merged.info,
    secretsCiphertext: sealed.ciphertext,
    secretsNonce: sealed.nonce,
  };
}

/**
 * Switches an automation on or off, and nothing else. Answers when it was
 * saved until then, and since: whoever has it open goes on from there.
 */
export async function setAutomationEnabled(
  db: Database,
  actorId: string,
  automationId: string,
  enabled: boolean,
): Promise<{ was: Date; updatedAt: Date }> {
  return overOthers(() => switchOnce(db, actorId, automationId, enabled));
}

async function switchOnce(
  db: Database,
  actorId: string,
  automationId: string,
  enabled: boolean,
): Promise<{ was: Date; updatedAt: Date }> {
  const row = await db
    .selectFrom("automations")
    .selectAll()
    .where("id", "=", automationId)
    .executeTakeFirst();
  if (!row) throw new AppError("no_row");
  const parsed = parseStored(row);
  const anew = enabled && !row.enabled;
  const figure =
    anew && row.createdBy && parsed?.trigger.type === "figure_passes"
      ? await figureNow(
          db,
          { ...row, ...parsed, enabled, createdBy: row.createdBy },
          parsed.trigger,
        ).catch((error: unknown) => {
          // Whoever switches it on may not be its author: a figure refused to
          // them is noted by its first look, or said to be missed.
          if (error instanceof AppError) return null;
          throw error;
        })
      : null;
  const updatedAt = new Date();
  await withAudit(
    db,
    { userId: actorId, tableId: row.tableId, source: "web" },
    async (tx) => {
      await holdAutomation(tx, row);
      await tx
        .updateTable("automations")
        .set({
          enabled,
          nextRunAt: parsed ? scheduleFor(parsed.trigger, enabled) : null,
          updatedAt,
        })
        .where("id", "=", automationId)
        .execute();
      if (!enabled) await releaseWaitingRuns(tx, automationId);
      // Switched on again, a condition is read anew: what entered or
      // left it meanwhile went unseen.
      if (anew) await beginFigure(tx, automationId, figure);
      if (anew && row.createdBy && parsed?.trigger.type === "enters_filter") {
        await tx
          .deleteFrom("automationMatches")
          .where("automationId", "=", automationId)
          .execute();
        await noteRowsInside(db, tx, {
          id: automationId,
          createdBy: row.createdBy,
          tableId: row.tableId,
          trigger: parsed.trigger,
          actions: parsed.actions,
        });
      }
    },
  );
  return { was: row.updatedAt, updatedAt };
}

export async function deleteAutomation(
  db: Database,
  actorId: string,
  automationId: string,
): Promise<void> {
  const row = await db
    .selectFrom("automations")
    .select("tableId")
    .where("id", "=", automationId)
    .executeTakeFirst();
  if (!row) throw new AppError("no_row");
  const deleted = await withAudit(
    db,
    { userId: actorId, tableId: row.tableId, source: "web" },
    (tx) =>
      tx
        .deleteFrom("automations")
        .where("id", "=", automationId)
        .returning("id")
        .execute(),
  );
  if (deleted.length === 0) throw new AppError("no_row");
}

/** A step's place and kind, without what is said after them (`1.notify:3`). */
function kindOf(type: string): string {
  return type.split(":", 1)[0] ?? type;
}

/**
 * A run's steps as told to someone who may not read its row: each one's
 * kind and whether it held, not what it said or its scripts wrote.
 */
export function stepsOutline(
  steps: readonly Pick<Step, "type" | "ok" | "again">[] | null,
): Pick<Step, "type" | "ok" | "again">[] | null {
  // What follows its kind tells of the row: the branch taken, whom it names.
  return (
    steps?.map(({ type, ok, again }) => ({
      type: kindOf(type),
      ok,
      ...(again === undefined ? {} : { again }),
    })) ?? null
  );
}

/** Said where a script's reason was: the app tells them whom to ask. */
const REASON_WITHHELD = "Script reason withheld";

/**
 * A run as told to someone who reads less of the base than its scripts may
 * have: a script reads as the run's author, and its words may quote any
 * row. The other steps say what they said.
 */
export function withoutScriptWords<
  Told extends { steps: readonly Step[] | null; error: string | null },
>(run: Told): Told {
  const isScript = (step: Step) => step.type.endsWith(".run_script");
  return {
    ...run,
    steps:
      run.steps?.map((step) =>
        isScript(step)
          ? {
              type: step.type,
              ok: step.ok,
              ...(step.row && { row: step.row }),
              ...(!step.ok && { error: REASON_WITHHELD }),
            }
          : step,
      ) ?? null,
    // A run repeats the error of the step it stopped at; one that was passed
    // over is not that step.
    error: run.steps?.some(
      (step) =>
        isScript(step) &&
        !step.ok &&
        (step.error === undefined || step.error === run.error),
    )
      ? REASON_WITHHELD
      : run.error,
  };
}

/** The runs an automation's history may show alone. */
export const RUNS_ALONE = ["waiting", "left", "failed", "in_part"] as const;

/**
 * How many actions of a run read as `r` failed and were passed over, as the
 * history counts them (`failedSteps`): less those done again since.
 */
const failedActions = sql<number>`(
  select coalesce(sum(case when (step->>'ok')::boolean
    then -coalesce((step->>'again')::int, 0) else 1 end), 0)
  from jsonb_array_elements(coalesce(r.steps, '[]')) step
)`;

/**
 * An automation's runs, the last one first, a page at a time; those that wait,
 * alone, the first to go on first. `among` names those that failed and that
 * the reader may have go on; `resumesAt` is said of a run that can be stopped.
 */
export async function listRuns(
  db: Database,
  automationId: string,
  {
    limit,
    only,
    among,
    cursor,
  }: {
    limit: number;
    only?: (typeof RUNS_ALONE)[number] | undefined;
    among: readonly string[];
    cursor?: TrailCursor | undefined;
  },
) {
  const waiting = only === "waiting";
  const at = waiting ? "w.resumeAt" : "r.startedAt";
  const order = waiting ? "asc" : "desc";
  const found = await db
    .selectFrom("automationRuns as r")
    .leftJoin("users as u", "u.id", "r.triggeredBy")
    .leftJoin("users as t", "t.id", "r.takenUpBy")
    .leftJoin("automationWaits as w", (join) =>
      join.onRef("w.runId", "=", "r.id").on("w.takenAt", "is", null),
    )
    .select([
      "r.id",
      "r.rowId",
      "r.trigger",
      "r.status",
      "r.steps",
      "r.error",
      "r.startedAt",
      "r.finishedAt",
      "u.displayName as triggeredBy",
      "r.triggeredBy as starterId",
      "t.displayName as takenUpBy",
      "w.resumeAt",
      "w.keptAt",
      exactInstant(at).as("occurredExact"),
    ])
    .where("r.automationId", "=", automationId)
    .$if(waiting, (query) => query.where("w.resumeAt", "is not", null))
    .$if(only === "left", (query) =>
      query.where("r.id", "=", sql<string>`any(${sqlArray(among, "uuid")})`),
    )
    .$if(only === "failed", (query) => query.where("r.status", "=", "failed"))
    .$if(only === "in_part", (query) =>
      query.where("r.status", "=", "success").where(failedActions, ">", 0),
    )
    .where(pastCursor(cursor, waiting, { at, id: "r.id" }))
    .orderBy(at, order)
    .orderBy("r.id", order)
    // One more than asked, to know whether the list goes on.
    .limit(limit + 1)
    .execute();
  const page = found.slice(0, limit);
  const runs = page.map(({ resumeAt, keptAt, occurredExact: _, ...row }) => {
    // As `logRun` keeps them.
    const steps: Step[] | null = row.steps;
    return {
      ...row,
      steps,
      resumesAt: resumeAt?.toISOString() ?? null,
      // It failed, and waits for its turn to go on, not for a moment.
      itsTurn: keptAt !== null,
      startedAt: row.startedAt.toISOString(),
      finishedAt: row.finishedAt?.toISOString() ?? null,
    };
  });
  return { runs, next: found.length > limit ? lastCursor(page) : null };
}

/* ------------------------------------------------------------------ */
/* Running                                                             */
/* ------------------------------------------------------------------ */

/**
 * The creator's view of a table, or null when they may no longer write it
 * or their account is disabled: the automation then does nothing, and
 * stays.
 */
async function creatorEngine(
  db: Database,
  userId: string,
  tableId: string,
): Promise<RowScope | null> {
  const { bindings } = await reachOf(db, { author: userId });
  const table = await findLiveTable(db, tableId);
  if (
    !table ||
    !AUTHOR_NEEDS.automations.every((asked) =>
      granted(effectiveTableRole(bindings, tableId, table.baseId), asked),
    )
  ) {
    return null;
  }
  return loadRowScope(db, { userId, bindings }, table);
}

/**
 * What reads a table's values for an automation that takes values out:
 * its author's roles that let rows out, and no other (ADR 0129). One
 * whose values stay where they are reads as its author does.
 */
async function valuesEngine(
  db: Database,
  userId: string,
  scope: RowScope,
  out: boolean,
): Promise<EngineCatalog> {
  if (!out) return scope.engine;
  const bindings = takingOut((await reachOf(db, { author: userId })).bindings);
  const reader = await readerEngine(db, scope.table.id, { userId, bindings });
  // What it says of a row is read where it writes it, as `scope` is.
  return { ...reader.engine, primary: true };
}

/**
 * The automation's author as the public API's operations take a caller:
 * their roles as they are now, and nothing of Administration, whoever
 * they are.
 */
async function authorActor(db: Database, userId: string): Promise<Actor> {
  const user = await db
    .selectFrom("users")
    .select(["id", "email", "displayName"])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!user) throw new AppError("access_denied");
  return {
    user: {
      ...user,
      isAdmin: false,
      isSupport: false,
      isAuditor: false,
      instanceRoles: [],
    },
    bindings: (await reachOf(db, { author: userId })).bindings,
  };
}

/**
 * Whether the author may still export each table their automation takes
 * values out of (`tablesTakenOut`): asked when it is saved, and at each
 * run, of their roles as they are then.
 */
async function authorExports(
  db: Database,
  userId: string,
  tableIds: readonly string[],
): Promise<boolean> {
  if (tableIds.length === 0) return true;
  const { bindings } = await reachOf(db, { author: userId });
  const tables = await db
    .selectFrom("dataTables")
    .select(["id", "baseId"])
    .where("id", "in", [...tableIds])
    .execute();
  return (
    tables.length === new Set(tableIds).size &&
    tables.every((table) =>
      granted(
        effectiveTableRole(bindings, table.id, table.baseId),
        "data.export",
      ),
    )
  );
}

/**
 * The names of each row's files, by field: what a message says in place
 * of the keys among the template values, which a step that writes a file
 * field, a script and a webhook still need.
 */
async function fileNames(
  db: Database,
  engine: EngineCatalog,
  rows: readonly RowRecord[],
): Promise<Array<Record<string, string>>> {
  const fields = fieldsHolding(engine, "files");
  if (fields.size === 0) return rows.map(() => ({}));
  const named = rows.map((row) => ({ ...row }));
  await enrichAttachments(db, fields, named);
  return named.map((row) =>
    Object.fromEntries(
      [...fields.keys()].map((name) => [name, cellText(ownValue(row, name))]),
    ),
  );
}

/**
 * Template values: every column as display text, plus the run's own keys.
 * `held` are the fields that hold people (`fieldsHolding`), written by name.
 */
export function templateValues(
  engine: EngineCatalog,
  row: RowRecord | null,
  people: ReadonlyMap<string, string>,
  held: ReadonlyMap<string, string>,
  extra: { table: string; recordUrl: string; now: Date },
): Record<string, string> {
  const values: Record<string, string> = {
    table: extra.table,
    now: extra.now.toISOString(),
    record_id: row?.id ?? "",
    record_url: row ? extra.recordUrl : "",
  };
  if (!row) return values;
  for (const column of engine.table.columns) {
    const value = ownValue(row, column.name);
    values[column.name] = held.has(column.name)
      ? keysIn(value)
          .map((id) => people.get(id) ?? "")
          .join(", ")
      : cellText(value);
  }
  return values;
}

/** The fields a row says an instant in, each with the zone it keeps, if any. */
function instantFields(
  engine: EngineCatalog,
): ReadonlyMap<string, string | undefined> {
  return new Map(
    describeColumns(engine)
      .filter(({ kind, elem }) => kind === "datetime" || elem === "datetime")
      .map(({ name, ownZone }) => [name, ownZone]),
  );
}

/**
 * A row's values as a date takes them: an instant, `{{now}}` or a field's, is
 * the day it falls on where its field tells it, else where the run keeps time.
 * What a call or a script gave is not among them: it stays as it was written.
 */
function dayValues(
  stored: Readonly<Record<string, string>>,
  instants: ReadonlyMap<string, string | undefined>,
  timeZone: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(stored).map(([key, value]) => [
      key,
      (key === "now" || instants.has(key)) && isIsoDateTime(value)
        ? dayInZone(new Date(value), instants.get(key) ?? timeZone)
        : value,
    ]),
  );
}

/** What a step gives those after it: the same, however they write it. */
function giveValues(
  frame: Frame,
  output: Readonly<Record<string, string>>,
): void {
  Object.assign(frame.values, output);
  Object.assign(frame.days, output);
  Object.assign(frame.shown, output);
  Object.assign(frame.given, output);
}

/** The same, as a trial tells it: what the texts after it may write, by its key. */
function toldGiven(
  output: Readonly<Record<string, string>>,
): Pick<Would, "gives"> {
  const gives = Object.entries(output)
    .slice(0, GIVEN_TOLD.keys)
    .map(([key, value]) => ({ key, value: cutTo(value, GIVEN_TOLD.chars) }));
  return gives.length > 0 ? { gives } : {};
}

/** The names a text reads as a field's: those of the row the frame is about, and of the run's own. */
function fieldNames(
  { top, own, request, tried }: Run,
  frame: Frame,
): ReadonlySet<string> {
  return new Set(
    [
      ...(frame.row ? [frame.scope] : []),
      // A trial of a deletion holds none: its row is still there.
      ...(top.row || request.deleted || tried ? [own] : []),
    ].flatMap(({ engine }) => engine.table.columns.map(({ name }) => name)),
  );
}

/**
 * Gives the actions after a call what it was answered, instead of what the
 * one before it was: a key that this answer lacks is empty. A field of the
 * run's rows that has such a name keeps it. In a trial, `made` is false for a
 * call that was not: its keys stand for what they would hold.
 */
function giveResponse(
  run: Run,
  frame: Frame,
  answer: Readonly<Record<string, string>>,
  { made = true, cut = false }: { made?: boolean; cut?: boolean } = {},
): void {
  const fields = fieldNames(run, frame);
  const before = Object.keys(frame.values).filter((key) => isResponseKey(key));
  const given = Object.entries(answer).filter(([key]) => !fields.has(key));
  giveValues(frame, {
    ...Object.fromEntries(
      before.filter((key) => !fields.has(key)).map((key) => [key, ""]),
    ),
    ...Object.fromEntries(given),
  });
  standIn(frame, isResponseKey, made ? [] : given.map(([key]) => key));
  frame.cut = cut;
}

/** Of the keys a step gives, those that stand, in a trial, for what it would have given. */
function standIn(
  frame: Frame,
  gives: (key: string) => boolean,
  keys: readonly string[],
): void {
  frame.unanswered = new Set([
    ...[...frame.unanswered].filter((key) => !gives(key)),
    ...keys,
  ]);
}

/**
 * Gives the actions after one that makes a row that row, by its identifier and
 * its address; none, when it was not made. In a trial, which makes none, its
 * keys stand for them. A field of the run's rows that has such a name keeps it.
 */
function giveCreated(
  run: Run,
  frame: Frame,
  made: { table: { id: string; baseId: string }; rowId: string } | null,
): void {
  const fields = fieldNames(run, frame);
  const keys = CREATED_KEYS.filter((key) => !fields.has(key));
  const values: Record<(typeof CREATED_KEYS)[number], string> = {
    created_record_id: made?.rowId ?? "",
    created_record_url: made
      ? rowAddress(run.deps.webOrigin, made.table, made.rowId)
      : "",
  };
  const tried = run.request.trial === true;
  giveValues(
    frame,
    Object.fromEntries(
      keys.map((key) => [key, tried ? `{{${key}}}` : values[key]]),
    ),
  );
  standIn(frame, isCreatedKey, tried ? keys : []);
}

/**
 * Refuses actions that write a field of an answer cut on its way: what is cut
 * reads as no JSON, and each would write nothing where a value was.
 */
function assertAnswerRead(
  frame: Frame,
  actions: readonly AutomationAction[],
): void {
  if (frame.cut && writesAnswerFields(actions)) {
    throw new AppError("answer_too_long");
  }
}

/** Whether a text writes what a trial only stands for: an answer or a row that it did not make. */
function unanswered(frame: Frame, ...texts: string[]): boolean {
  return texts.some((text) =>
    templateKeys(text).some((key) => frame.unanswered.has(key)),
  );
}

/** What a step writes in a row: its cells, and the rows its fields of links lead to. */
type WrittenRow = {
  cells: Record<string, CellValue>;
  links: WrittenLinks[];
};

/** Turns the texts of a step into what a row takes; one that does not fit fails the step. */
async function writtenIn(
  run: Run,
  scope: RowScope,
  templates: Readonly<Record<string, string>>,
  frame: Frame,
  /** What the row's own fields of links lead to: nothing, for a new one. */
  held: LinkedRows,
): Promise<WrittenRow> {
  const labels = new Map(
    linkColumns(scope.engine).map(({ name, label }) => [name, label]),
  );
  const written = Object.entries(templates);
  const cells = coerceAll(
    scope.engine,
    Object.fromEntries(written.filter(([name]) => !labels.has(name))),
    frame,
    run,
  );
  const links: WrittenLinks[] = [];
  const fields = fieldNames(run, frame);
  for (const [name, template] of written) {
    const label = labels.get(name);
    // A trial tells by its text a link to a row it did not make.
    if (label === undefined || unanswered(frame, template)) continue;
    const { values, linked } = frame;
    // The row it was to lead to was not made: written without it, the field
    // would lose the rows it has.
    const unmade = templateKeys(template).some(
      (key) => isCreatedKey(key) && !fields.has(key) && !ownValue(values, key),
    );
    if (unmade) throw new AppError("link_unknown", label);
    const text = { template, values, linked };
    const own = held[name] ?? [];
    links.push(await linksWritten(run.rowDeps, scope, name, text, own));
  }
  return { cells, links };
}

/** Turns templated text into cell values; a value that does not fit fails the step. */
function coerceAll(
  engine: EngineCatalog,
  templates: Record<string, string>,
  frame: Frame,
  { byName: people, timeZone }: Pick<Run, "byName" | "timeZone">,
): Record<string, CellValue> {
  const columns = new Map(
    writeColumns(engine).map((column) => [column.name, column]),
  );
  const out: Record<string, CellValue> = {};
  for (const [name, template] of Object.entries(templates)) {
    const column = columns.get(name);
    if (!column) throw new AppError("unknown_column", name);
    // Known once the call is made: a trial tells the cell by its text.
    if (unanswered(frame, template)) continue;
    const text = renderTemplate(
      template,
      column.fieldType === "date" ? frame.days : frame.values,
    );
    const reading = readCellValue(column, text, { people, timeZone });
    if ("refused" in reading) {
      const { refused } = reading;
      const detail = refusalDetail(refused);
      throw refused.code === "invalid_cell" ||
        refused.code === "ambiguous_point"
        ? new AppError("invalid_value", name)
        : new AppError(
            refused.code,
            detail === undefined ? name : `${name}: ${detail}`,
          );
    }
    out[name] = reading.value;
  }
  return out;
}

/** What a step would have done, had it not been a trial: said to whoever tries, and never kept. */
export type Would = {
  /** The people it would tell, by name, or the addresses its mail would go to. */
  to?: string[];
  /** Who else its mail would go to, and where an answer to it would. */
  cc?: string[];
  replyTo?: string;
  subject?: string;
  text?: string;
  /** The files its mail would carry, by name. */
  files?: string[];
  /** Each field it would write, by its label, and its value as the app shows it. */
  values?: Array<{ field: string; value: string }>;
  /** The table it would add a row to. */
  table?: string;
  /** The form its link would open the row in. */
  form?: string;
  /** The automation it would call. */
  automation?: string;
  /** Where it would call or post, and the headers it would set there: their names alone. */
  address?: string;
  headers?: string[];
  /** How it would call, and whether the trial did: one that only reads is made. */
  method?: CallMethod;
  made?: boolean;
  /** What it gave the texts after it, by key: a script's, or a call's made for real. */
  gives?: Array<{ key: string; value: string }>;
  /** When it would go on, had it waited. */
  until?: string;
};

/** A row a step was about: by its title too, for a trial, whose reader reads it. */
type StepRow = { tableId: string; id: string; title?: string };

export type Step = {
  type: string;
  ok: boolean;
  error?: string;
  /** How many times what it sends was tried, when the first was not taken. */
  tries?: number;
  /** What a script wrote with `console.log`. */
  log?: string[];
  /** What an import wrote and refused. */
  report?: FollowedReport;
  /** When the run was to go on, for a wait. */
  until?: string;
  /** When a run that had failed went on from here. */
  since?: string;
  /** How many steps that had failed are done again from here. */
  again?: number;
  /** The loop's row it stopped at, or, in a trial, was about. */
  row?: StepRow;
  would?: Would;
};

/** Short, displayable reason for a failed step. */
export function stepError(error: unknown): string {
  return refusalText(error) ?? failureText(error);
}

/** What refused a step, in words of its own; null for any other failure. */
function refusalText(error: unknown): string | null {
  // A script's own error, or the ceiling it reached, in its own words.
  if (error instanceof ScriptFailure) return cutTo(error.message, 300);
  // A public error keeps its words, which the app translates from its code:
  // a client's database refusing a value, a locked row, a missing field, or
  // what the instance's own database did.
  const told = publicFailure(error);
  if (told && told.code !== "internal_error") return cutTo(told.message, 200);
  if (error instanceof Error) {
    if (/^(Unknown column|Invalid value): /.test(error.message))
      return cutTo(error.message, 120);
    if (
      [
        "Row locked",
        "Reason required",
        "No row",
        "Invalid automation",
        "Access denied",
      ].includes(error.message)
    ) {
      return error.message;
    }
    if (error.message === "SMTP not configured")
      return "Mail is not configured";
    if (error.message === "Invalid webhook") return "Invalid email settings";
  }
  return null;
}

/** The actions that fail as another server answers, or does not. */
const CALLS_OUT: ReadonlySet<AutomationAction["type"]> = new Set<
  AutomationAction["type"]
>(["call_webhook", "send_slack", "send_teams", "send_email", "import_file"]);

const OF_THE_DATABASE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "database_unreachable",
  "database_busy",
  "database_full",
]);

/**
 * Whether a failure is the instance's own: its database away, busy or full, or
 * a bug. Nobody asked to go on past that, and its log says it. A client's
 * database that is busy is told of by its own refusal.
 */
function isOwnFault(type: AutomationAction["type"], error: unknown): boolean {
  const told = publicFailure(error);
  if (told && told.code !== "internal_error") {
    return OF_THE_DATABASE.has(told.code);
  }
  return refusalText(error) === null && !CALLS_OUT.has(type);
}

/**
 * Makes an action's call, to a public address only (`requestOutbound`), and
 * fails the action on any answer that is not a success, once `heard` was told
 * of it. A call nobody took is made again (`Patience`), and one that only
 * reads whenever it may have been lost.
 */
async function callFromAutomation(
  run: Run,
  said: Said,
  sent: {
    url: string;
    method: OutboundMethod;
    body?: string | undefined;
    /** What its body is. */
    type?: string;
    headers?: Readonly<Record<string, string>>;
  },
  heard?: { maxBytes: number; tell: (answer: OutboundAnswer) => void },
): Promise<void> {
  const { url, method, body } = sent;
  const call = async () => {
    const answer = await (run.deps.request ?? requestOutbound)({
      url,
      method,
      headers: {
        ...(body === undefined || !sent.type
          ? {}
          : { "content-type": sent.type }),
        ...(heard
          ? { accept: "application/json, text/plain;q=0.9, */*;q=0.8" }
          : {}),
        "user-agent": "TableurDB-Automation/1",
        "x-tableurdb-automation": run.automation.id,
        ...sent.headers,
      },
      ...(body === undefined ? {} : { body }),
      maxBytes: heard?.maxBytes ?? 0,
      tooLarge: "cut",
    });
    const { status, headers } = answer;
    heard?.tell(answer);
    if (status < 200 || status >= 300) {
      throw new HttpRefused(status, askedWait(headers));
    }
  };
  try {
    // Whoever tries it waits for it, and asks again by themselves.
    await (run.request.trial
      ? call()
      : untilTaken(
          run,
          said,
          call,
          method === "GET" ? readNotTaken : callNotTaken,
        ));
  } catch (error) {
    throw error instanceof AppError && error.code === "invalid_outbound_target"
      ? new AppError("call_address_refused", { cause: error })
      : error;
  }
}

/** Makes a step's call until it is taken, and has the step say how many tries it took. */
function untilTaken<T>(
  run: Run,
  said: Said,
  call: () => Promise<T>,
  notTaken: (error: unknown) => boolean,
): Promise<T> {
  return run.patience.untilTaken(said.place, call, notTaken, (tries) => {
    said.tries = tries;
  });
}

/**
 * Headers of a call: this automation's secrets first, then the row's values.
 * And all it holds, for the answer to be cleared of them: an address may say
 * back what another call sent it.
 */
function filledCallHeaders(
  run: Run,
  action: StepOf<"call_webhook">,
  frame: Frame,
): { headers: Record<string, string>; held: string[] } {
  const headers = action.headers ?? {};
  const opened =
    run.deps.key !== undefined
      ? openSecrets(run.automation, run.deps.key)
      : new Map<string, ScriptSecret>();
  const held = [...opened.values()].map((secret) => secret.value);
  const filled: Record<string, string> = {};
  if (Object.keys(headers).length === 0) return { headers: filled, held };
  const host = callHost(action.url);
  if (!host) throw new AppError("invalid_automation");
  for (const [name, written] of Object.entries(headers)) {
    // Secrets first: a row's value must not name a secret of its own.
    const allowed = new Map<string, string>();
    for (const secretName of secretNames(written)) {
      const secret = opened.get(secretName);
      if (!secret) throw new AppError("unknown_secret", secretName);
      if (secret.host !== host) {
        throw new AppError("secret_for_another_host", secretName);
      }
      allowed.set(secretName, secret.value);
    }
    const withSecrets = fillSecrets(written, allowed);
    if ("missing" in withSecrets) {
      throw new AppError("unknown_secret", withSecrets.missing);
    }
    const value = renderTemplate(withSecrets.text, frame.values);
    if (!isHeaderValue(value)) throw new AppError("header_value", name);
    filled[name] = value;
  }
  return { headers: filled, held };
}

/** What a run reads of its automation: one saved, or one on screen (`unsavedAutomation`). */
type RunnableAutomation = Pick<
  AutomationRow,
  | "id"
  | "tableId"
  | "createdBy"
  | "name"
  | "trigger"
  | "actions"
  | "secrets"
  | "secretsCiphertext"
  | "secretsNonce"
>;

/** What a run is asked to do, and where it came from. */
type RunRequest = {
  rowId?: string;
  /** The key that `rowId`, a client's row, was read by. */
  key?: readonly string[] | undefined;
  depth: number;
  trigger: string;
  triggeredBy?: string;
  /**
   * Whom it acts as, when not its author: a run started now acts as
   * whoever started it, with their rights, rules and exports.
   */
  as?: string;
  /** A row deleted: it is not read; the trail's entry gives its values. */
  deleted?: { auditId?: string };
  /** The comment it was started by, read again as it runs. */
  comment?: RowEvent["comment"];
  /** Template values of their own: a webhook call's body. */
  extra?: Readonly<Record<string, string>>;
  /** Tells whoever waits for this run what its `answer` step gives. */
  answer?: (reply: { status: number; body: string; json: boolean }) => void;
  /** When it took its place in the automation's limit, if it already did. */
  startedAt?: Date;
  /** What says that it is under way on its row, once it is (`noteBegun`). */
  begun?: string | undefined;
  /** It waited past the limit of a delay: it is logged, and does nothing. */
  dropped?: boolean;
  /** The figure it watches has not been read for long: it is logged, and does nothing. */
  unread?: boolean;
  /**
   * The run it goes on with, whom it acted as until then, and where it is:
   * the wait of its automation that is over, or the action it failed at.
   */
  resumed?: {
    runId: string;
    by: string;
    /** For one started by hand, the actions its starter saw (`actionsSeen`). */
    seen: string | undefined;
    stepId: string | null;
    place: RunPlace | null;
    /** What it knew there, besides `extra`. */
    kept: Pick<WaitContext, "cut" | "inRows">;
    /** Its row met the condition it waited for, before its time was up. */
    met: boolean;
    /** When its wait was to end, or when somebody had it go on. */
    at: Date;
    /** Of one that had failed, since when it is kept. */
    keptAt: Date | undefined;
  };
  /**
   * A trial: it reads and evaluates, and neither writes, sends, makes a
   * call that is not a `GET`, nor keeps a run in the history. It finds its
   * row itself.
   */
  trial?: boolean;
};

/** The row a trial was on: `meets` is false when none meets its condition, and it took another. */
type TriedRow = { id: string; title: string; meets: boolean };

/** The figure a trial read, as a message says it, and whether it is past its value. */
type TriedFigure = { shown: string; past: boolean };

type RunStatus = "success" | "failed" | "skipped" | "waiting";

/** Where a run stopped: at a wait, what it needs to go on being kept. */
type RunEnd = {
  status: RunStatus;
  error?: string;
  wait?: {
    stepId: string;
    resumeAt: Date;
    rowId: string | null;
    context: WaitContext;
    /** It may be over before: a change of its row since is looked for. */
    until: boolean;
  };
  /** Where one that failed may be taken up again, and with what. */
  rest?: {
    place: RunPlace;
    context: WaitContext;
    keptAt?: Date | undefined;
    /** The table whose rows its loop has left, by the key they were read by. */
    loop?: LoopTable | undefined;
  };
};

/** A table that a loop reads, and the key of a client's one. */
type LoopTable = { tableId: string; key: readonly string[] | undefined };

/** What the steps of one row of a loop gave those after them. */
const givenSchema = z.object({
  given: z.record(z.string(), z.string()),
  cut: z.boolean().optional(),
});
type Given = z.infer<typeof givenSchema>;

/**
 * What a run that waits, or that failed and may go on, keeps of what it knew:
 * all that reading its row again does not tell. `given` is what its call's body, and its steps, gave the
 * texts of those after them; `by`, whom it acted as when they did.
 */
const waitContextSchema = z.object({
  by: z.uuid(),
  deleted: z.object({ auditId: z.uuid().optional() }).optional(),
  comment: rowEventSchema.shape.comment,
  given: z.record(z.string(), z.string()),
  /** Of one started by hand, the fingerprint of the actions its starter saw. */
  seen: z.string().optional(),
  /** Whether the last call was answered more than was read of it. */
  cut: z.boolean().optional(),
  /** What a loop's steps had given, by the row left to do. */
  inRows: z.record(z.string(), givenSchema).optional(),
});
type WaitContext = z.infer<typeof waitContextSchema>;

/** Where a run is inside a branch or a loop, and what the rows left had been given. */
type Inside = Pick<RunPlace, "branch" | "rows" | "noneDone"> &
  Partial<Pick<RunPlace, "failed">> &
  Pick<WaitContext, "inRows"> & {
    /** Of a loop's rows: their table; or, as they were kept, since when. */
    loop?: LoopTable;
    keptAt?: Date | undefined;
  };

/** What every action of one run reads and writes with. */
type Run = {
  deps: AutomationDeps;
  automation: RunnableAutomation;
  request: RunRequest;
  actions: readonly AutomationAction[];
  /** The place of its first action: what is before it is done. */
  from: number;
  /** Where it goes on inside that action, when it failed there. */
  goesOnIn: Inside | null;
  /** Where it stopped inside its last action, when it did. */
  inside: Inside | null;
  /**
   * Whom it acts as, with their rights as they are now: its author, or
   * whoever started it now.
   */
  creatorId: string;
  /** The automation's table, as its author writes it. */
  own: RowScope;
  /** Whether it takes values out of the tables it reads (ADR 0129). */
  out: boolean;
  /** What its actions run in, outside a loop: the row it is about. */
  top: Frame;
  /** How many times it wrote rows: what was read before may have changed. */
  writes: number;
  /** The rows it deleted (`rowKey`): what it read of them last is still told. */
  deleted: Set<string>;
  /** In a trial, what rows would hold once written, by `rowKey`. */
  unwritten: Map<string, Unwritten>;
  /** In a trial, by identifier, the fields that read through a link what it would have written. */
  reached: Set<string>;
  /** The fields that a trial's writes may change, by what each writes. */
  changes: Map<string, Promise<FieldsChanged>>;
  /** Set once the row it is about is there no more. */
  rowGone: boolean;
  /** The row a trial found to be on. */
  tried?: TriedRow;
  /** The figure a trial read, as a message says it, and whether it is past its value. */
  figure?: TriedFigure;
  /** The dashboards it has read, by what was chosen of each: each once. */
  boards: Map<string, Promise<string>>;
  /** How its messages are written. */
  style: MessageStyle;
  /** Where it reads the day (`zoneOf`). */
  timeZone: string;
  people: Map<string, string>;
  /** Who a text it writes in a field of people may name. */
  byName: PeopleByName;
  /** What its writes say: the automation, its name, one level deeper. */
  origin: {
    source: string;
    fixedReason: string;
    depth: number;
    /** Where it reads the day (`zoneOf`). */
    timeZone: string;
  };
  rowDeps: RowServiceDeps;
  /** What it may still wait for calls nobody took. */
  patience: Patience;
  /** The calls a trial may still make for real. */
  trialCalls: number;
  /** What its actions that failed took, those before a wait left out. */
  failedMs: number;
  /** Set by a failure that nobody asked to go on past. */
  ends: boolean;
  /**
   * The last action that stopped a list: its place among its siblings, and what
   * those before it had given, which a call that was refused has written over.
   */
  stopped: { step: number; had: Given };
  /** The process its scripts share: started by the first of them. */
  scripts: ScriptRunner;
  steps: Step[];
};

/** What a step runs in: the table it writes, its row, its values. */
type Frame = {
  scope: RowScope;
  /** What reads its row's values (`valuesEngine`). */
  reading: EngineCatalog;
  /** The row it is about: none for a deleted one. */
  row: RowRecord | null;
  /** How many times the run had written rows as it was read. */
  seen: number;
  /** The moment its texts call now. */
  now: Date;
  values: Record<string, string>;
  /** The same, as a date takes them (`dayValues`). */
  days: Record<string, string>;
  /** The names of its files, by field (`fileNames`). */
  files: Readonly<Record<string, string>>;
  /** The rows its row leads to, by field of links. */
  linked: LinkedRows;
  /** The same as `values`, as a message says them (`messageValues`). */
  shown: Record<string, string>;
  /** What of them started the run: it comes before the row's own fields. */
  brought: ReadonlySet<string>;
  /** What steps gave those after them, to be kept while the run waits. */
  given: Record<string, string>;
  /**
   * In a trial, by key, what a call it did not make would have been answered,
   * and the row it did not make.
   */
  unanswered: ReadonlySet<string>;
  /**
   * In a trial, the row with what only a write would tell of it as it was last
   * read: a script computes with it, where a text says its key.
   */
  lastRead?: { row: RowRecord; values: Record<string, string> };
  /** Whether the last call was answered more than is read of it. */
  cut?: boolean;
  /** Whom its row names, by field of people: a deleted one's, as the trail kept them. */
  named: KeysHeld;
  /** The files its row holds, by field of files, likewise. */
  attached: KeysHeld;
  /** In a loop, the row it is at. */
  at?: Required<StepRow>;
};

/** What a row would hold that a trial did not write. */
type Unwritten = {
  cells: Readonly<Record<string, unknown>>;
  /** The keys that only the write would tell: a formula that reads a cell. */
  untold: ReadonlySet<string>;
};

/** What a step says of itself, as it goes: kept when it fails halfway. */
type Said = {
  /** Which action it is, whatever the row of its loop. */
  place: string;
  /** What its kind is followed by: how many it told, or were refused its mail. */
  detail?: string;
  tries?: number;
  log?: string[];
  would?: Would;
};

/** The accounts, or the files, a row holds, by each such field its reader reads. */
type KeysHeld = ReadonlyMap<string, readonly string[]>;

/**
 * Whom a row names in its fields of people, or what it holds in its fields of
 * files, as the engine's reader reads them: a field hidden from them is left
 * out, as one that holds no such key is, and a step that names it says so.
 */
function keysHeld(
  engine: EngineCatalog,
  row: Readonly<Record<string, unknown>>,
  keys: HeldKeys,
): KeysHeld {
  const { access, table } = engine;
  return new Map(
    [...fieldsHolding(engine, keys).keys()]
      .filter((name) => !access?.hidden(table.id, name))
      .map((name) => [name, keysIn(ownValue(row, name))]),
  );
}

/**
 * What a row holds in its fields of files, of those it can say: one a deleted
 * row did not keep, a lookup of files among them, and one its reader is shown
 * on other rows alone are left out, as one hidden from them is. Read as empty,
 * a mail would leave without its files, and nobody would know.
 */
function filesHeld(
  engine: EngineCatalog,
  row: Readonly<Record<string, unknown>>,
): KeysHeld {
  return new Map(
    [...keysHeld(engine, row, "files")].filter(
      ([name]) => Object.hasOwn(row, name) && !rowHidden(row, name),
    ),
  );
}

/** A message's text, for whoever reads it: files by their names. */
function message(
  template: string,
  frame: Frame,
  escape?: (value: string) => string,
): string {
  const stored = { ...frame.values, ...frame.files };
  return worded(template, stored, { ...stored, ...frame.shown }, escape);
}

/**
 * Runs the actions of one automation in order, as its creator, and logs
 * the run. The first failing action stops the run, unless its author asked
 * that the next go on: `passed` counts those. Writes it makes are audited with
 * source `automation:<id>` and may trigger other automations, one level deeper
 * each time, up to the depth limit.
 */
export async function runAutomation(
  deps: AutomationDeps,
  automation: AutomationRow,
  request: RunRequest,
): Promise<RunOutcome> {
  return outcomeOf(await executeRun(deps, automation, request));
}

/** How a run ended, for whoever started it. */
type RunOutcome = { status: RunStatus; error?: string; passed?: number };

function outcomeOf(run: {
  status: RunStatus;
  error?: string | null;
  steps: readonly Step[] | null;
}): RunOutcome {
  const { status, error, steps } = run;
  const passed =
    status === "failed" ? 0 : (steps?.filter((step) => !step.ok).length ?? 0);
  return {
    status,
    ...(error ? { error } : {}),
    ...(passed ? { passed } : {}),
  };
}

/**
 * Tries an automation without writing, sending, or keeping a run, nor making
 * a call that does more than read, and says what each step would have done.
 * `more` counts the steps left out once `automation.trial_steps` are told: the
 * last that failed, as many again, are told wherever they stand.
 */
export async function tryAutomation(
  deps: AutomationDeps,
  automation: RunnableAutomation,
  request: Pick<RunRequest, "depth" | "triggeredBy" | "as">,
): Promise<{
  status: RunStatus;
  error?: string;
  row: TriedRow | null;
  /** The figure it watches as it reads now, and whether it is past its value. */
  figure?: TriedFigure;
  steps: Step[];
  more: number;
  /** How many of all its steps failed, told or not. */
  failed: number;
}> {
  const done = await executeRun(deps, automation, {
    ...request,
    trigger: "manual",
    trial: true,
  });
  const told = new Set([
    ...done.steps.slice(0, MAX_TRIAL_STEPS),
    ...done.steps.filter((step) => !step.ok).slice(-MAX_TRIAL_STEPS),
  ]);
  const steps = done.steps.filter((step) => told.has(step));
  return {
    ...done,
    row: done.row ?? null,
    steps,
    more: done.steps.length - steps.length,
    failed: done.steps.filter((step) => !step.ok).length,
  };
}

async function executeRun(
  deps: AutomationDeps,
  automation: RunnableAutomation,
  request: RunRequest,
): Promise<{
  status: RunStatus;
  error?: string;
  steps: Step[];
  row?: TriedRow;
  figure?: TriedFigure;
}> {
  let opened: Awaited<ReturnType<typeof openRun>>;
  let { begun } = request;
  try {
    opened = await openRun(deps, automation, request);
    if ("run" in opened && !request.trial && !request.resumed) {
      begun = await noteBegun(deps.db, automation.id, opened.run.request);
    }
  } catch (error) {
    // Whoever tries it, or has just started it, is told on the spot.
    if (request.trial || (request.as && !request.resumed)) throw error;
    // Its row could not be read: said as a step that fails is.
    opened = {
      startedAt: request.startedAt,
      refused: "failed",
      error: shownError(deps, error, "automation run not opened"),
    };
  }
  const startedAt = opened.startedAt ?? request.startedAt;
  const finish = async (end: RunEnd, steps: Step[]) => {
    const { status, error } = end;
    if (!request.trial) {
      const wentOn = request.resumed !== undefined && "run" in opened;
      const asked = "run" in opened ? opened.run.request : request;
      await logRun(deps, automation, asked, {
        ...end,
        startedAt,
        steps,
        wentOn,
        begun,
      });
    }
    return {
      status,
      steps,
      ...(error ? { error } : {}),
      ...("run" in opened && opened.run.tried ? { row: opened.run.tried } : {}),
      ...("run" in opened && opened.run.figure
        ? { figure: opened.run.figure }
        : {}),
    };
  };
  if ("refused" in opened) {
    const { refused: status, error } = opened;
    return finish(
      {
        status,
        error,
        ...(status === "failed" ? restNotBegun(automation, request) : {}),
      },
      [],
    );
  }
  const { run } = opened;
  try {
    return await finish(await runActions(run), run.steps);
  } finally {
    // The scripts' process ends with the run.
    run.scripts.close();
  }
}

/**
 * What is kept of a run that could not begin, or go on: its place, and what
 * started it, which nothing else tells once it was a call.
 */
function restNotBegun(
  automation: RunnableAutomation,
  request: RunRequest,
): Pick<RunEnd, "rest"> {
  // A figure that was not read has passed nothing: there is nothing to go on.
  if (request.unread) return {};
  const { resumed, extra = {}, deleted, comment } = request;
  const by = resumed?.by ?? request.as ?? automation.createdBy;
  const actions = parseStored(automation)?.actions;
  if (!by || !actions) return {};
  const at = resumed
    ? placeAfterWait(actions, resumed.stepId ?? "")
    : /* its first action */ 0;
  const place =
    resumed?.place ??
    (at === null ? null : placeIn(actions, { at, failed: 0 }));
  if (!place) return {};
  const context: WaitContext = {
    by,
    // What one that was to go on holds is kept whole: by the actions as they
    // are now, it would lose what they ask once they are put right.
    given: resumed ? extra : givenOn({ actions }, extra),
    ...resumed?.kept,
    ...(deleted ? { deleted } : {}),
    ...(comment ? { comment } : {}),
  };
  // Nothing of it was done: it is kept no longer than it was to be.
  return { rest: { place, context, keptAt: resumed?.keptAt } };
}

/** The event a comment's trigger waits for. */
function commentEvent(
  trigger: Extract<AutomationTrigger, { type: "commented" }>,
): "comment" | "comment_resolved" {
  return trigger.on === "added" ? "comment" : "comment_resolved";
}

/**
 * What a comment gives the texts (`COMMENT_KEYS`); empty where there is none.
 * One that says nothing but the files it carries is told by their names.
 */
function commentValues(told: ToldComment | null): Record<string, string> {
  return {
    comment_text:
      told?.text || (told?.files.map((file) => file.filename).join(", ") ?? ""),
    comment_by: told?.by ?? "",
    comment_field: told?.field?.label ?? "",
  } satisfies Record<(typeof COMMENT_KEYS)[number], string>;
}

/** What a row meets to stand for one that starts the automation, if anything. */
function conditionToTry(trigger: AutomationTrigger): FilterGroup | null {
  if (trigger.type === "enters_filter") return trigger.filter;
  if (trigger.type !== "value_changed" || !trigger.after?.length) return null;
  // A field left empty is no option a condition names.
  if (trigger.after.includes("")) return null;
  const { column, after } = trigger;
  return {
    conjunction: "and",
    conditions: [{ column, op: "is_any_of", value: after }],
  };
}

/**
 * The row a trial is on: the table's first that would start it, or the
 * first of all when none meets its condition now.
 */
async function rowToTry(
  db: Database,
  engine: EngineCatalog,
  trigger: AutomationTrigger,
  me: string,
  timeZone: string,
): Promise<{
  row: RowRecord | null;
  meets: boolean;
  comment?: RowEvent["comment"];
}> {
  const first = async (
    only: Pick<ReadSpec, "filter" | "filterCheck" | "rowIds">,
  ) =>
    (
      await readPage(
        db,
        engine,
        { ...only, limit: 1, timeZone, me },
        { total: false },
      )
    ).rows[0] ?? null;
  const filter = conditionToTry(trigger);
  if (trigger.type === "commented") {
    for (const last of await lastComments(
      db,
      engine.table.id,
      trigger.on,
      MAX_COMMENTS_TRIED,
    )) {
      const comment = { id: last.id };
      const told = await commentTold(db, engine, {
        event: commentEvent(trigger),
        rowId: last.rowId,
        comment,
      });
      const row = told && (await first({ rowIds: [last.rowId] }));
      if (row) return { row, meets: true, comment };
    }
    return { row: await first({}), meets: false };
  }
  if (!filter) return { row: await first({}), meets: true };
  const inside = await first({ filter, filterCheck: "rule" });
  return inside
    ? { row: inside, meets: true }
    : { row: await first({}), meets: false };
}

/**
 * `value` with its texts as PostgreSQL can keep them: an error's message may
 * hold a NUL that a script or another host wrote, or a character cut in two.
 */
function storable<Value>(value: Value): Value {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) =>
      typeof item === "string" ? writableText(item) : item,
    ),
  ) as Value;
}

/** An action's number as the database compares it. */
const numbered = ([top, inside]: ActionNumber) =>
  sql<number[]>`array[${top}, ${inside}]::integer[]`;

/**
 * Writes the run in the automation's history, and when it last ran. A run
 * that waits stays one line of it: what it did after its wait is added there.
 */
async function logRun(
  deps: AutomationDeps,
  automation: RunnableAutomation,
  request: RunRequest,
  end: RunEnd & {
    startedAt: Date | undefined;
    steps: Step[];
    /** Whether a run that waited, or had failed, did go on. */
    wentOn: boolean;
    /** What said that it was under way. */
    begun: string | undefined;
  },
): Promise<void> {
  const { startedAt } = end;
  const { error, steps } = storable({ error: end.error, steps: end.steps });
  const reached = lastDone(steps);
  const kept = await deps.db.transaction().execute(async (tx) => {
    // Its table may have taken another key since it read its row.
    const called = async (rowId: string | null | undefined) =>
      rowId == null
        ? null
        : calledNow(tx, automation.tableId, request.key, rowId);
    const rowId = await called(request.rowId);
    // Gone meanwhile: nothing is left to do for it.
    const gone = request.rowId !== undefined && rowId === null;
    const { wait, rest } = gone ? {} : end;
    const ended =
      gone && end.wait
        ? { status: "skipped" as const, error: NO_ROW }
        : { status: end.status, error: error ?? null };
    const { status } = ended;
    const told = {
      ...ended,
      finishedAt: wait ? null : new Date(),
      // One that went on and did nothing more is as it was noted before.
      ...(request.resumed && status === "failed" && !reached
        ? {}
        : { notedAt: sql<Date>`clock_timestamp()` }),
    };
    // Before the rest: whoever asks what is left waits for this line, or it is
    // noted after they asked (`askedNow`).
    await tx
      .updateTable("automations")
      .set({ lastRunAt: new Date(), lastRunStatus: status })
      .where("id", "=", automation.id)
      .execute();
    // One dropped before it went on is still held by its wait.
    if (request.resumed) {
      await tx
        .deleteFrom("automationWaits")
        .where("runId", "=", request.resumed.runId)
        .execute();
    }
    if (end.begun) {
      await tx
        .deleteFrom("automationRunsBegun")
        .where("id", "=", end.begun)
        .execute();
    }
    const logged = request.resumed
      ? await tx
          .updateTable("automationRuns")
          .set({
            ...told,
            steps: sql`coalesce(steps, '[]') || ${JSON.stringify(steps)}::jsonb`,
            // It went on from there: whatever it did comes after.
            ...(reached ? { reached: numbered(reached) } : {}),
            ...(end.wentOn && startedAt ? { wentOnAt: startedAt } : {}),
          })
          .where("id", "=", request.resumed.runId)
          .where("status", "=", "waiting")
          .returning("id")
          .executeTakeFirst()
      : await tx
          .insertInto("automationRuns")
          .values({
            ...told,
            automationId: automation.id,
            rowId,
            trigger: request.trigger,
            steps,
            reached: reached && numbered(reached),
            depth: request.depth,
            triggeredBy: request.triggeredBy ?? null,
            ...(startedAt ? { startedAt } : {}),
          })
          .returning("id")
          .executeTakeFirst();
    // Whoever waits for its answer is told that it failed, and calls again.
    if (logged && rest && !request.answer) {
      await keepRest(deps, tx, automation.id, logged.id, rest);
    }
    // Deleted while the rest of it ran: its history went with it.
    if (!wait || !logged) return null;
    const waiting = { runId: logged.id, rowId: await called(wait.rowId) };
    await tx
      .insertInto("automationWaits")
      .values({
        ...waiting,
        automationId: automation.id,
        stepId: wait.stepId,
        resumeAt: wait.resumeAt,
        ...sealContext(deps, wait.context),
      })
      .execute();
    return waiting;
  });
  const { wait, status } = end;
  if (wait?.until && kept) {
    // Its row may have changed between the reading of the condition and now:
    // that change found no run that waited.
    await wakeMet(deps, automation, [
      {
        ...kept,
        stepId: wait.stepId,
        by: wait.context.by,
      },
    ]);
  }
  if (status === "failed") await tellFailure(deps, automation, request, error);
}

/** How long an automation that keeps failing says nothing more: a day. */
const FAILURE_TOLD_MS = 24 * 60 * 60 * 1000;

/**
 * Tells an automation's author that it failed, once a day at most. A run
 * started by hand says so to whoever started it: on the spot, or by a notice
 * once it has waited.
 */
async function tellFailure(
  deps: AutomationDeps,
  automation: RunnableAutomation,
  request: Pick<StoppedRun, "trigger"> & {
    triggeredBy?: string | null;
    resumed?: unknown;
  },
  error: string | undefined,
): Promise<void> {
  const why = {
    code: "failed",
    ...(error === undefined ? {} : { error: cutTo(error, 300) }),
  };
  if (request.trigger === "manual" && !request.resumed) return;
  try {
    if (request.trigger === "manual") {
      await tell(deps, automation, request.triggeredBy, why);
      return;
    }
    const first = await deps.db
      .updateTable("automations")
      .set({ failureToldAt: new Date() })
      .where("id", "=", automation.id)
      .where((eb) =>
        eb.or([
          eb("failureToldAt", "is", null),
          eb("failureToldAt", "<", new Date(Date.now() - FAILURE_TOLD_MS)),
        ]),
      )
      .returning("id")
      .executeTakeFirst();
    if (!first) return;
    await tell(deps, automation, automation.createdBy, why);
  } catch (cause) {
    deps.log(cause, "failed automation notice failed");
  }
}

/**
 * Tells of the runs that their process left, and that the queue has said to
 * have failed (ADR 0170), as of any other that fails.
 */
export async function tellStopped(
  deps: AutomationDeps,
  runs: readonly StoppedRun[],
): Promise<void> {
  for (const run of runs) {
    const automation = await deps.db
      .selectFrom("automations")
      .selectAll()
      .where("id", "=", run.automationId)
      .executeTakeFirst();
    if (automation) await tellFailure(deps, automation, run, PROCESS_STOPPED);
  }
}

/**
 * Tells the author of each automation that waits for a step its table's
 * circuit had `before` this save, and has no longer: it starts no more, and
 * no run says so.
 */
export async function tellStepsGone(
  deps: NoticeDeps,
  tableId: string,
  before: StatusCircuit,
  now: StatusCircuit,
): Promise<void> {
  const waiting = await deps.db
    .selectFrom("automations")
    .select(["id", "name", "tableId", "createdBy", "trigger"])
    .where("tableId", "=", tableId)
    .where("enabled", "=", true)
    .execute();
  for (const automation of waiting) {
    const read = automationTriggerSchema.safeParse(automation.trigger);
    if (!read.success || read.data.type !== "step_taken") continue;
    const step = read.data.transition;
    if (!step || !hasStep(before, step) || hasStep(now, step)) continue;
    await tell(deps, automation, automation.createdBy, { code: "step_gone" });
  }
}

/** What a notice about an automation goes out with. */
type NoticeDeps = Pick<
  AutomationDeps,
  "db" | "bus" | "smtp" | "webOrigin" | "log" | "key"
>;

/** A notice about the automation itself: to whoever made it, or started it. */
async function tell(
  deps: NoticeDeps,
  automation: Pick<RunnableAutomation, "id" | "name" | "tableId">,
  userId: string | null | undefined,
  data: Record<string, string>,
): Promise<void> {
  if (!userId) return;
  await notify(
    {
      db: deps.db,
      bus: deps.bus,
      smtp: deps.smtp,
      webOrigin: deps.webOrigin,
      log: deps.log,
      keys: deps.key,
    },
    [
      {
        userId,
        kind: "automation_failed",
        actorId: null,
        tableId: automation.tableId,
        data: { automationId: automation.id, name: automation.name, ...data },
      },
    ],
  );
}

/** Where an automation reads the day: its schedule's zone, or the instance's. */
async function zoneOf(
  db: Database,
  trigger: AutomationTrigger,
): Promise<string> {
  return trigger.type === "schedule"
    ? trigger.timeZone
    : (await readGateSettings(db)).defaultTimeZone;
}

/** What the history says where a run that had failed goes on: from there, and since when. */
function takenUp(place: RunPlace): Step {
  return {
    type: `${placeNamed(place)}.${TAKEN_UP}`,
    ok: true,
    since: new Date().toISOString(),
    again: place.failed,
  };
}

/** What the history says of a wait for a condition, once it is over. */
function overBy(
  action: AutomationAction | undefined,
  resumed: RunRequest["resumed"],
  place: number,
): Step[] {
  if (!resumed || action?.type !== "wait" || !action.until) return [];
  const how = resumed.met ? "met" : "late";
  return [{ type: `${String(place)}.wait:${how}`, ok: true }];
}

/** What a run says whose row is there no more, or not for whom it acts as. */
const NO_ROW = "No row";

/** How it ends: what is left of one that had failed is still to do, once its row is back. */
function endsWithoutRow({ resumed }: RunRequest): "failed" | "skipped" {
  return resumed?.place ? "failed" : "skipped";
}

/** A row as its reader reads it now, or null. */
async function rowNow(
  db: Database,
  engine: EngineCatalog,
  rowId: string,
  as: Required<Pick<ReadSpec, "timeZone" | "me">>,
): Promise<RowRecord | null> {
  const { rows } = await readPage(
    db,
    engine,
    { rowIds: [rowId], limit: 1, ...as },
    { total: false },
  );
  return rows[0] ?? null;
}

/**
 * What a run is asked, its row called as the table it reads calls it: another
 * key may have named it since. Null where nothing says which row it is now.
 */
async function asCalledBy(
  db: Database,
  { engine }: RowScope,
  request: RunRequest,
): Promise<RunRequest | null> {
  const key = engine.table.external?.key;
  const { rowId } = request;
  if (rowId === undefined || !key) return request;
  const row = { rowId, key: request.key };
  const now = await calledBy(db, engine.table.id, key, row);
  return now === null ? null : { ...request, rowId: now, key };
}

/**
 * Whether the run may start, and what with: actions that still parse, a
 * depth under the limit, a place in the automation's pace, an author who
 * may still write its table and export what it takes out, and its row.
 * Otherwise why it does nothing. `startedAt` is its place, once it has one.
 */
async function openRun(
  deps: AutomationDeps,
  automation: RunnableAutomation,
  request: RunRequest,
): Promise<
  { startedAt?: Date } & (
    { refused: "failed" | "skipped"; error: string } | { run: Run }
  )
> {
  const parsed = parseStored(automation);
  if (!parsed) return { refused: "failed", error: "Invalid automation" };
  // A field it names went: read as anything else, it would act on what its
  // author never named, or on a field made since under the same name.
  const gone = await fieldsGoneOf(deps.db, automation, parsed);
  if (held(gone)) {
    heldBack(deps, automation);
    return { refused: "failed", error: heldError(gone) };
  }
  const { resumed } = request;
  // What it had done is no longer what comes before: nothing says what is left.
  if (resumed?.place && !placeStands(parsed.actions, resumed.place)) {
    return { refused: "failed", error: "Actions changed" };
  }
  // Its wait is no longer one of its actions: nothing says what is after it.
  const from =
    resumed?.place?.at ??
    (resumed ? placeAfterWait(parsed.actions, resumed.stepId ?? "") : 0);
  if (from === null) return { refused: "skipped", error: "Wait removed" };
  if (request.depth >= MAX_EVENT_DEPTH) {
    return { refused: "skipped", error: "Loop limit" };
  }
  if (request.dropped) {
    // One that had failed, and was to go on, may be asked for again.
    const refused = resumed?.place ? "failed" : "skipped";
    return { refused, error: "Delayed too long" };
  }
  // A press of a button is answered now: it does not wait for a place.
  const startedAt =
    request.startedAt ??
    (request.trial
      ? (deps.clock?.() ?? new Date())
      : ((await startRun(
          deps.db,
          automation.id,
          paceIn((await readGateSettings(deps.db)).limits),
          deps.clock?.(),
        )) ?? undefined));
  if (!startedAt) return { refused: "skipped", error: "Rate limit" };
  const denied = {
    startedAt,
    refused: "failed",
    error: "Access denied",
  } as const;
  // Started now by someone, it acts as them: nobody reaches through
  // another's automation a row, a field or a right their own role and
  // rules keep from them.
  const creatorId = request.as ?? automation.createdBy;
  if (!creatorId) return denied;
  // What a script read, and the link a step made, were for the one it acted
  // as: whoever saved the automation since is not handed them.
  if (
    resumed &&
    resumed.by !== creatorId &&
    holdsOwn({ given: request.extra ?? {}, ...resumed.kept })
  ) {
    return { startedAt, refused: "failed", error: "Author changed" };
  }
  // Started by hand, the rest is done in its starter's name: what somebody
  // else has made of the automation since is not theirs to do.
  if (
    request.resumed &&
    request.as &&
    request.as !== automation.createdBy &&
    request.resumed.seen !== actionsSeen(parsed.actions)
  ) {
    return { startedAt, refused: "failed", error: "Automation changed" };
  }
  if (
    resumed?.place &&
    (await doneMeanwhile(deps.db, automation.id, resumed.runId, {
      place: resumed.place,
      since: resumed.at,
    }))
  ) {
    return { startedAt, refused: "failed", error: "Done meanwhile" };
  }
  const own = await creatorEngine(deps.db, creatorId, automation.tableId);
  if (!own) return denied;
  const takenOut = tablesTakenOut(parsed.actions, automation.tableId);
  if (!(await authorExports(deps.db, creatorId, takenOut))) return denied;
  const out = takenOut.length > 0;
  const readEngine = await valuesEngine(deps.db, creatorId, own, out);
  if (request.unread) {
    return { startedAt, refused: "failed", error: "Figure not read" };
  }
  const noRow = {
    startedAt,
    refused: endsWithoutRow(request),
    error: NO_ROW,
  } as const;
  const named = await asCalledBy(deps.db, own, request);
  if (!named) return noRow;
  const timeZone = await zoneOf(deps.db, parsed.trigger);
  let row: RowRecord | null = null;
  let tried: TriedRow | undefined;
  let comment = request.comment;
  const about = triggerRow(parsed.trigger.type);
  if (request.trial && about !== "none") {
    const found = await rowToTry(
      deps.db,
      readEngine,
      parsed.trigger,
      creatorId,
      timeZone,
    );
    row = found.row;
    comment = found.comment;
    if (!row) return { ...noRow, error: "No row to try on" };
    tried = {
      id: row.id,
      title: rowTitle(readEngine, row),
      meets: found.meets,
    };
  } else if (named.rowId !== undefined && !request.deleted) {
    row = await rowNow(deps.db, readEngine, named.rowId, {
      timeZone,
      me: creatorId,
    });
    if (!row) return noRow;
  }
  const { trigger } = parsed;
  const told =
    trigger.type === "commented" && row
      ? await commentTold(deps.db, readEngine, {
          event: commentEvent(trigger),
          rowId: row.id,
          comment,
        })
      : null;
  // Deleted, or its field hidden, since it started this run.
  if (comment && !told) return noRow;
  // Started by hand, or tried, it reads the figure as it is now.
  const figure =
    trigger.type === "figure_passes" &&
    request.extra?.[FIGURE_KEY] === undefined
      ? await readFigure(deps.db, readEngine, trigger, {
          me: creatorId,
          timeZone,
        })
      : null;
  const given = {
    ...(request.extra ?? {}),
    ...(figure ? { [FIGURE_KEY]: figure.text } : {}),
  };
  const extra = {
    ...(trigger.type === "commented" ? commentValues(told) : {}),
    ...given,
  };
  // A trial of a deletion takes a row still there as one just gone.
  const asGone = tried && about === "gone" ? row : null;
  if (asGone) row = null;
  // A row rule is held to the table's rows, and this one has left it:
  // nothing says whether its author could read it.
  const deleted = request.deleted !== undefined || asGone !== null;
  if (deleted && readEngine.access?.rowFilter(own.table.id)) return noRow;
  const collaborators = await listCollaborators(deps.db, own.table.baseId);
  const people = new Map(
    collaborators.map((person) => [person.id, person.displayName]),
  );
  const [files] = await fileNames(deps.db, readEngine, row ? [row] : []);
  const before = asGone
    ? await deletedRow(deps.db, readEngine, { triedId: asGone.id })
    : request.deleted
      ? await deletedRow(deps.db, readEngine, request.deleted)
      : {};
  const rowId = tried?.id ?? named.rowId ?? "";
  // Whoever the row names is named in a text, their role gone or not.
  await addNamesOf(deps.db, people, readEngine, [row ?? before]);
  const now = new Date();
  // Every script is given the day, whether or not a text names it.
  const today = dayInZone(startedAt, timeZone);
  const counted = [
    ...new Map([["today", 0], ...daysNamed(parsed.actions)]),
  ].map(([key, ahead]) => [key, plusDays(today, ahead)] as const);
  const stored = {
    // A field of that name comes first.
    ...Object.fromEntries(counted),
    ...templateValues(
      readEngine,
      row,
      people,
      fieldsHolding(readEngine, "people"),
      {
        table: own.table.name,
        recordUrl: rowAddress(deps.webOrigin, own.table, rowId),
        now,
      },
    ),
    ...(deleted
      ? { record_id: rowId, ...deletedValues(readEngine, before) }
      : {}),
  };
  const style = messageStyle((await readMailVoice(deps.db)).locale, timeZone);
  const shown = {
    ...Object.fromEntries(
      counted.map(([key, day]) => [key, dayText(day, style.locale)]),
    ),
    ...messageValues(readEngine, row ?? before, people, style, now),
    ...(files ?? {}),
    ...extra,
    ...(trigger.type === "figure_passes"
      ? {
          [FIGURE_KEY]: figureInWords(
            readEngine,
            trigger,
            given[FIGURE_KEY] ?? "",
            style.locale,
          ),
        }
      : {}),
  };
  // No one asked in a language: the instance's default names it.
  const reason = cutTo(
    (await madeNamesFor(deps.db)).automation(automation.name),
    500,
  );
  return {
    startedAt,
    run: {
      deps,
      automation,
      request: named,
      actions: parsed.actions,
      from,
      goesOnIn: resumed?.place
        ? {
            ...resumed.place,
            inRows: resumed.kept.inRows,
            keptAt: resumed.keptAt,
          }
        : null,
      inside: null,
      creatorId,
      own,
      out,
      top: {
        scope: own,
        reading: readEngine,
        row,
        seen: 0,
        now,
        values: { ...stored, ...extra },
        days: {
          ...dayValues(stored, instantFields(readEngine), timeZone),
          ...extra,
        },
        files: files ?? {},
        linked: linkedRows(readEngine, row),
        shown,
        brought: new Set(Object.keys(extra)),
        given,
        unanswered: new Set(),
        ...(resumed?.kept.cut ? { cut: true } : {}),
        named: keysHeld(readEngine, row ?? before, "people"),
        attached: filesHeld(readEngine, row ?? before),
      },
      writes: 0,
      deleted: new Set(),
      unwritten: new Map(),
      reached: new Set(),
      changes: new Map(),
      rowGone: false,
      ...(tried ? { tried } : {}),
      ...(request.trial && figure
        ? {
            figure: { shown: shown[FIGURE_KEY] ?? "", past: figure.past },
          }
        : {}),
      style,
      timeZone,
      people,
      byName: peopleByName(collaborators),
      origin: {
        source: `automation:${automation.id}`,
        fixedReason: reason,
        depth: request.depth + 1,
        timeZone,
      },
      rowDeps: { db: deps.db, bus: deps.bus, log: deps.log },
      patience: new Patience(automation.id, deps.pause),
      boards: new Map(),
      trialCalls: MAX_TRIAL_CALLS,
      failedMs: 0,
      ends: false,
      stopped: { step: 0, had: { given: {} } },
      scripts: new ScriptRunner(),
      steps: resumed?.place
        ? [takenUp(resumed.place)]
        : overBy(parsed.actions[from - 1], resumed, from),
    },
  };
}

/**
 * Why a run stops at an action that failed, or null when its author asked
 * that what comes after go on (ADR 0284). Failures passed over hold a worker
 * as any step does: past a minute of them in all, the run stops.
 */
function stopsWith(
  run: Run,
  action: AutomationAction,
  error: string,
): string | null {
  if (run.ends || !goesOn(action)) return error;
  if (run.failedMs <= MAX_PASSED_MS) return null;
  run.ends = true;
  return stepError(new AppError("failures_too_long"));
}

/** What failed, in words for the history, once it is counted and judged. */
function failedAt(
  run: Run,
  type: AutomationAction["type"],
  /** When it began. */
  began: number,
  cause: unknown,
): string {
  run.failedMs += performance.now() - began;
  if (isOwnFault(type, cause)) {
    run.ends = true;
    run.deps.log(cause, "automation action failed");
  }
  return stepError(cause);
}

/**
 * The run's actions in order: the first that fails stops it, and says why,
 * unless it may be passed over. A wait leaves those after it for later, unless
 * the run is a trial, which says when they would go on and tries them now.
 */
async function runActions(run: Run): Promise<RunEnd> {
  const { top } = run;
  for (const [index, action] of run.actions.entries()) {
    if (index < run.from || isAside(action)) continue;
    const path = String(index + 1);
    const from = index === run.from ? run.goesOnIn : null;
    const before = had(top);
    run.inside = null;
    run.stopped = { step: 0, had: before };
    if (action.type === "wait") {
      const after = run.actions.slice(index + 1);
      // What it waited for was set aside: nothing is left for later.
      if (!leavesToDo(after)) continue;
      const left = actionsDone(after);
      const end = await beginWait(run, action, top, index, left);
      if (!end) continue;
      return end.status === "failed"
        ? { ...end, ...restOf(run, index, before) }
        : end;
    }
    const failed =
      action.type === "branch"
        ? await runBranch(run, action, top, path, from?.branch)
        : action.type === "for_each"
          ? await runForEach(run, action, top, path, from)
          : action.type === "import_file"
            ? await runImportFile(run, action, path)
            : await runSteps(run, [action], top, "", index);
    if (run.rowGone) {
      const status = endsWithoutRow(run.request);
      const rest =
        status === "failed" ? restOf(run, index, run.stopped.had) : {};
      return { status, error: NO_ROW, ...rest };
    }
    const error = failed && stopsWith(run, action, failed);
    if (error !== null) {
      // A loop's steps give to its own rows alone; those of a branch, to all.
      const known = action.type === "for_each" ? before : run.stopped.had;
      return { status: "failed", error, ...restOf(run, index, known) };
    }
  }
  return { status: "success" };
}

/** What a run that stops at an action keeps to go on from there (ADR 0286). */
function restOf(
  run: Run,
  at: number,
  /** What the run had been given by then. */
  had: Given,
): Pick<RunEnd, "rest"> {
  const { inRows, loop, keptAt, ...inside } = run.inside ?? {};
  const place = placeIn(run.actions, { failed: 1, ...inside, at });
  if (!place) return {};
  return {
    rest: {
      place,
      context: { ...contextOf(run, had), ...(inRows ? { inRows } : {}) },
      loop,
      keptAt,
    },
  };
}

/** What the steps before had given, as it is now. */
function had({ given, cut }: Frame): Given {
  return { given: { ...given }, ...(cut ? { cut } : {}) };
}

/** What a run knew that reading its row again does not tell. */
function contextOf(run: Run, { given, cut }: Given): WaitContext {
  const { creatorId: by, request } = run;
  return {
    by,
    given: givenOn(run, given),
    ...(cut ? { cut } : {}),
    ...(request.as ? { seen: actionsSeen(run.actions) } : {}),
    ...(request.deleted ? { deleted: request.deleted } : {}),
    ...(request.comment ? { comment: request.comment } : {}),
  };
}

/**
 * Whether a key of the texts is one that a step gave, or its author's own
 * reading of a figure: not its call's body.
 */
function givenByStep(key: string): boolean {
  return (
    key === LINK_KEY ||
    key === DASHBOARD_KEY ||
    key === FIGURE_KEY ||
    key.startsWith("script_") ||
    isCreatedKey(key) ||
    isResponseKey(key)
  );
}

/** A fingerprint of an automation's actions, as they are stored. */
function actionsSeen(actions: readonly AutomationAction[]): string {
  return createHash("sha256").update(JSON.stringify(actions)).digest("base64");
}

/** Whether what a run keeps holds what its own steps gave, a loop's included. */
function holdsOwn({
  given,
  inRows = {},
}: Pick<WaitContext, "given" | "inRows">): boolean {
  return [given, ...Object.values(inRows).map((row) => row.given)].some(
    (keys) => Object.keys(keys).some(givenByStep),
  );
}

/** How long a run that failed may be taken up again, and how many of an automation's. */
const REST_DAYS = ceilingOf("automation.rest_days");
const MAX_RESTS = ceilingOf("automation.rests");
/** What one of them keeps at most: past it, it starts again from its first action. */
const MAX_REST_CHARS = ceilingOf("automation.rest_chars");

/**
 * Keeps what a run that failed goes on with, and lets the oldest go past the
 * most kept.
 */
async function keepRest(
  deps: AutomationDeps,
  tx: AuditTx,
  automationId: string,
  runId: string,
  { place, context, keptAt, loop }: NonNullable<RunEnd["rest"]>,
): Promise<void> {
  // Without a ring, nothing is sealed, and nothing is kept.
  if (!deps.key || JSON.stringify(context).length > MAX_REST_CHARS) return;
  // Nor of rows whose table took another key while the loop was at them.
  if (loop?.key && !(await nameHolds(tx, loop.tableId, loop.key))) return;
  await tx
    .insertInto("automationRests")
    .values({
      runId,
      automationId,
      place: JSON.stringify({
        ...place,
        heldFor: holdsOwn(context) ? context.by : undefined,
      }),
      ...(keptAt ? { keptAt } : {}),
      ...sealContext(deps, context),
    })
    .execute();
  await dropOldestRests(tx, automationId);
}

/** Lets the oldest runs that may go on go, past the most an automation keeps. */
async function dropOldestRests(
  tx: AuditTx,
  automationId: string,
): Promise<void> {
  await tx
    .deleteFrom("automationRests")
    .where("runId", "in", (eb) =>
      eb
        .selectFrom("automationRests")
        .select("runId")
        .where("automationId", "=", automationId)
        .orderBy("keptAt", "desc")
        .offset(MAX_RESTS),
    )
    .execute();
}

/**
 * What a run keeps while it waits, sealed: a call's body, what a script read,
 * the address of a link, which nothing else keeps.
 */
function sealContext(
  { key }: AutomationDeps,
  context: WaitContext,
): { contextCiphertext: Buffer; contextNonce: Buffer } {
  if (!key) throw new AppError("internal_error");
  const text = JSON.stringify(context);
  const { ciphertext, nonce } = encryptSecret(text, key, "automation");
  return { contextCiphertext: ciphertext, contextNonce: nonce };
}

function openContext(
  { key }: AutomationDeps,
  kept: { contextCiphertext: Buffer; contextNonce: Buffer },
): WaitContext {
  if (!key) throw new AppError("internal_error");
  const { contextCiphertext, contextNonce } = kept;
  return waitContextSchema.parse(
    JSON.parse(
      decryptSecret(contextCiphertext, contextNonce, key, "automation"),
    ),
  );
}

/**
 * Where a wait stops the run; null in a trial, which goes on at once. A row
 * that meets already what it waits for ends the wait as it begins (`logRun`):
 * what follows then reads the row again, as after any wait.
 */
async function beginWait(
  run: Run,
  action: WaitAction,
  top: Frame,
  index: number,
  /** What comes after it. */
  left: readonly AutomationAction[],
): Promise<RunEnd | null> {
  const type = `${String(index + 1)}.wait`;
  const { automation, deps, request } = run;
  const resumeAt = waitOver(action, deps.clock?.() ?? new Date(), run.timeZone);
  const until = resumeAt.toISOString();
  // With a condition, that is the longest it waits.
  const said = action.until ? `${type}:most` : type;
  try {
    if (request.trial) {
      const met = action.until && (await rowMeets(run, action.until));
      run.steps.push(
        met
          ? { type: `${type}:met`, ok: true }
          : { type: said, ok: true, would: { until } },
      );
      return null;
    }
    // Known now, and not once it goes on: what was cut is not kept.
    assertAnswerRead(top, left);
    if ((await countWaiting(deps.db, automation.id)) >= MAX_WAITING_RUNS) {
      throw new AppError("too_many_waiting");
    }
  } catch (thrown) {
    const error = shownError(deps, thrown, "a wait not begun");
    run.steps.push({ type, ok: false, error });
    return { status: "failed", error };
  }
  run.steps.push({ type: said, ok: true, until });
  return {
    status: "waiting",
    wait: {
      stepId: action.id,
      resumeAt,
      // As its table writes it: whoever started the run may have written it otherwise.
      rowId: run.top.row?.id ?? null,
      until: action.until !== undefined,
      context: contextOf(run, had(top)),
    },
  };
}

/**
 * What was given to a run that is kept of it: of a call's answer and of a row
 * made, what the automation's texts write, or all of it for a script, which may
 * read any.
 */
function givenOn(
  { actions }: Pick<Run, "actions">,
  given: Readonly<Record<string, string>>,
): Record<string, string> {
  if (hasScript(actions)) return given;
  const named = keysNamed(actions);
  return Object.fromEntries(
    Object.entries(given).filter(
      ([key]) => !(isResponseKey(key) || isCreatedKey(key)) || named.has(key),
    ),
  );
}

/** Whether the run's row meets a condition, read where the row lives. */
async function rowMeets(run: Run, condition: FilterGroup): Promise<boolean> {
  const { row, reading } = run.top;
  if (!row) throw new AppError("no_row");
  const page = await readPage(
    run.deps.db,
    reading,
    {
      rowIds: [row.id],
      filter: condition,
      filterCheck: "rule",
      limit: 1,
      timeZone: run.timeZone,
      me: run.creatorId,
    },
    { total: false },
  );
  return page.rows.length > 0;
}

/** The side a branch takes, its condition read on the run's row; null when it cannot be. */
async function sideTaken(
  run: Run,
  action: Extract<AutomationAction, { type: "branch" }>,
  path: string,
): Promise<{ side: "then" | "otherwise" } | { error: string }> {
  try {
    const side = (await rowMeets(run, action.when)) ? "then" : "otherwise";
    run.steps.push({ type: `${path}.branch:${side}`, ok: true });
    return { side };
  } catch (cause) {
    const error = stepError(cause);
    run.steps.push({ type: `${path}.branch`, ok: false, error });
    // Its actions may be passed over, not the question of which to do.
    run.ends = true;
    return { error };
  }
}

/** The steps a branch takes: from its condition, or where it had stopped. */
async function runBranch(
  run: Run,
  action: Extract<AutomationAction, { type: "branch" }>,
  top: Frame,
  path: string,
  from?: RunPlace["branch"],
): Promise<string | null> {
  const taken = from ?? (await sideTaken(run, action, path));
  if ("error" in taken) return taken.error;
  const { side } = taken;
  const first = from?.step ?? 0;
  const failed = await runSteps(
    run,
    (action[side] ?? []).slice(first),
    top,
    `${path}.`,
    first,
  );
  if (failed !== null) {
    run.inside = { branch: { side, step: run.stopped.step } };
  }
  return failed;
}

/** A loop's row still to do: its place among them all, the action it is at, what it was given. */
type LoopRow = Partial<Given> & {
  row: RowRecord;
  nth: number;
  step: number;
  /** Its turn has come, whatever it did then. */
  begun?: true;
};

/**
 * The rows a loop takes: those its filter keeps, or those left where it had
 * stopped. One whose turn had come is taken up as it is; one still to come is
 * left out when the filter keeps it no more.
 */
async function loopRows(
  run: Run,
  action: Extract<AutomationAction, { type: "for_each" }>,
  reading: EngineCatalog,
  from: Inside | null,
): Promise<{
  rows: LoopRow[];
  /** Those begun that are there no more, or not for its author. */
  gone: ReadonlyArray<Pick<LoopRow, "nth" | "step">>;
  /** How many still to come are there no more, or not for its filter. */
  leftOut: number;
}> {
  const read = async (only: Pick<ReadSpec, "rowIds">, filtered: boolean) => {
    const { rows } = await readPage(
      run.deps.db,
      reading,
      {
        ...only,
        ...(filtered && action.filter
          ? { filter: action.filter, filterCheck: "rule" as const }
          : {}),
        limit: Math.min(only.rowIds?.length ?? action.limit, MAX_LOOP_ROWS),
        timeZone: run.timeZone,
        me: run.creatorId,
      },
      { total: false },
    );
    return rows;
  };
  if (!from?.rows) {
    const rows = await read({}, true);
    return {
      rows: rows.map((row, index) => ({ row, nth: index + 1, step: 0 })),
      gone: [],
      leftOut: 0,
    };
  }
  const { inRows = {} } = from;
  const key = reading.table.external?.key;
  // Its rows are found again once they have followed it to another key.
  if (key?.length === 0) throw new AppError("external_table_no_key");
  const called =
    key && from.keptAt
      ? await calledAfter(
          run.deps.db,
          action.tableId,
          from.rows.map(({ id }) => id),
          from.keptAt,
        )
      : null;
  const left = from.rows.map((row) => ({
    ...row,
    now: called ? called.get(row.id) : row.id,
  }));
  const found = new Map<string | undefined, RowRecord>();
  for (const begun of [true, false]) {
    const rowIds = left.flatMap((row) =>
      row.now !== undefined && (row.begun ?? false) === begun ? [row.now] : [],
    );
    if (rowIds.length === 0) continue;
    for (const row of await read({ rowIds }, !begun)) found.set(row.id, row);
  }
  const missing = left.filter(({ now }) => !found.has(now));
  const gone = missing.filter(({ begun }) => begun);
  return {
    rows: left.flatMap(({ id, now, ...at }) => {
      const row = found.get(now);
      return row ? [{ row, ...at, ...ownValue(inRows, id) }] : [];
    }),
    gone,
    leftOut: missing.length - gone.length,
  };
}

/** A loop's steps, for each row of a table of the base its filter keeps. */
async function runForEach(
  run: Run,
  action: Extract<AutomationAction, { type: "for_each" }>,
  top: Frame,
  path: string,
  from: Inside | null,
): Promise<string | null> {
  const { deps, creatorId } = run;
  let scope: RowScope;
  let reading: EngineCatalog;
  let todo: LoopRow[];
  try {
    // Its texts name the fields of the run's row too.
    if (!(await readAgain(run, top, action))) {
      run.rowGone = true;
      run.inside = from;
      return NO_ROW;
    }
    const target = await creatorEngine(deps.db, creatorId, action.tableId);
    if (!target || target.table.baseId !== run.own.table.baseId) {
      throw new AppError("access_denied");
    }
    scope = target;
    reading = await valuesEngine(deps.db, creatorId, target, run.out);
    const taken = await loopRows(run, action, reading, from);
    todo = taken.rows;
    // What was left to do for them is not done, and nobody could do it.
    for (const { nth, step } of taken.gone) {
      run.steps.push({
        type: `${path}[${String(nth)}].${String(step + 1)}.${action.actions[step]?.type ?? ""}`,
        ok: false,
        error: NO_ROW,
      });
    }
    if (taken.leftOut > 0) {
      const type = `${path}.${LEFT_OUT}:${String(taken.leftOut)}`;
      run.steps.push({ type, ok: true });
    }
    // Taken up again, it says already how many it has.
    if (!from?.rows) {
      const type = `${path}.for_each:${String(todo.length)}`;
      run.steps.push({ type, ok: true });
    }
  } catch (error) {
    const message = stepError(error);
    run.steps.push({ type: `${path}.for_each`, ok: false, error: message });
    // A row may be passed over, not the reading of them all.
    run.ends = true;
    // Those left are still left.
    run.inside = from && { ...from, failed: 1 };
    return message;
  }
  const tell = await rowsTold(
    run,
    { scope, reading },
    todo.map(({ row }) => row),
  );
  const loop = { tableId: action.tableId, key: reading.table.external?.key };
  /** The rows left undone, each at the action that failed, and what it had been given. */
  const left: LoopRow[] = [];
  let noneDone = !from?.rows || from.noneDone === true;
  for (const [place, { row: item, nth, step, given, cut }] of todo.entries()) {
    // Each action is about the loop's row; the trigger's own keys stay.
    const now = new Date();
    const told = tell(item, { ...top, now });
    const frame: Frame = {
      scope,
      reading,
      ...told,
      // Those a trial would have written since are told as it would have.
      seen: run.request.trial ? 0 : run.writes,
      now,
      brought: new Set(),
      // What a loop's steps give ends with each of its rows.
      given: {},
      ...(cut ? { cut } : {}),
      unanswered: new Set(withoutFieldsOf(reading, top)),
      at: {
        tableId: scope.table.id,
        id: item.id,
        title: rowTitle(reading, item),
      },
    };
    if (given) giveValues(frame, given);
    const failed = await runSteps(
      run,
      action.actions.slice(step),
      frame,
      `${path}[${String(nth)}].`,
      step,
    );
    if (failed === null) {
      noneDone = false;
      continue;
    }
    // The rest of this row is left as it is, and the next one begins.
    left.push({
      row: item,
      nth,
      begun: true,
      step: run.stopped.step,
      ...run.stopped.had,
      given: givenOn(run, run.stopped.had.given),
    });
    const error = stopsWith(run, action, failed);
    if (error === null) continue;
    // What was passed over before it stays so, once a row was done: until
    // then, what is wrong may be no row's, and each is still to do.
    const failing = noneDone ? left : left.slice(-1);
    run.inside = insideLoop([...failing, ...todo.slice(place + 1)], {
      failed: failing.length,
      noneDone,
      loop,
    });
    return error;
  }
  // As a file whose every line is refused: what is wrong is no row's.
  if (left.length === 0 || !noneDone) return null;
  run.ends = true;
  run.inside = insideLoop(left, { failed: left.length, noneDone, loop });
  return stepError(new AppError("every_row_failed"));
}

/** Where a loop is, by its rows left to do. */
function insideLoop(
  left: readonly LoopRow[],
  {
    failed,
    noneDone,
    loop,
  }: {
    /** How many of them. */
    failed: number;
    noneDone: boolean;
    loop: LoopTable;
  },
): Inside {
  const held = left.flatMap(({ row, given = {}, cut }) =>
    cut || Object.keys(given).length > 0
      ? [[row.id, { given, ...(cut ? { cut } : {}) }] as const]
      : [],
  );
  return {
    failed,
    loop,
    ...(noneDone ? { noneDone } : {}),
    rows: left.map(({ row, step, nth, begun }) => ({
      id: row.id,
      step,
      nth,
      ...(begun ? { begun } : {}),
    })),
    ...(held.length > 0 ? { inRows: Object.fromEntries(held) } : {}),
  };
}

/** The runs a person waits for, made in their request and not by the queue. */
const HAND_STARTED: ReadonlySet<string> = new Set(["manual", "button"]);

/** An import of the file at an address into the automation's own table. */
async function runImportFile(
  run: Run,
  action: ImportFileAction,
  path: string,
): Promise<string | null> {
  const { deps, own } = run;
  const type = `${path}.import_file`;
  const began = performance.now();
  try {
    const report = await importFollowed(deps, {
      automationId: run.automation.id,
      userId: run.creatorId,
      scope: own,
      action,
      origin: run.origin,
      people: run.byName,
      trial: run.request.trial === true,
      ...(HAND_STARTED.has(run.request.trigger)
        ? { waiting: run.request.triggeredBy ?? run.creatorId }
        : {}),
    });
    const said = report
      ? { report }
      : { would: { address: clipped(action.url) } };
    // Some lines refused are said beside the others; all of them is a
    // failure, which its author is told of.
    if (!report || !allRefused(report)) {
      run.steps.push({ type, ok: true, ...said });
      return null;
    }
    const error = stepError(new AppError("import_all_refused"));
    run.steps.push({ type, ok: false, error, ...said });
    return error;
  } catch (cause) {
    const error = failedAt(run, action.type, began, cause);
    run.steps.push({ type, ok: false, error });
    return error;
  }
}

/** What a row gives the steps about it. */
type RowTold = Pick<
  Frame,
  | "row"
  | "values"
  | "days"
  | "files"
  | "linked"
  | "shown"
  | "named"
  | "attached"
>;

/**
 * What tells each of these rows to the steps about it, over what their texts
 * had before it (`under`): a loop's rows, or one read again.
 */
async function rowsTold(
  { deps, people, style, timeZone }: Run,
  { scope, reading }: Pick<Frame, "scope" | "reading">,
  rows: readonly RowRecord[],
): Promise<(row: RowRecord, under: Frame) => RowTold> {
  const held = fieldsHolding(reading, "people");
  const instants = instantFields(reading);
  const names = await fileNames(deps.db, reading, rows);
  const filesOf = new Map(rows.map((row, place) => [row, names[place]]));
  await addNamesOf(deps.db, people, reading, rows);
  return (row, under) => {
    const stored = templateValues(reading, row, people, held, {
      table: scope.table.name,
      recordUrl: rowAddress(deps.webOrigin, scope.table, row.id),
      now: under.now,
    });
    const files = filesOf.get(row);
    return {
      row,
      values: { ...under.values, ...stored },
      days: { ...under.days, ...dayValues(stored, instants, timeZone) },
      files: { ...under.files, ...files },
      linked: {
        // A field of the row comes first, whatever it holds.
        ...Object.fromEntries(
          Object.entries(under.linked).filter(
            ([key]) => !Object.hasOwn(stored, key),
          ),
        ),
        ...linkedRows(reading, row),
      },
      shown: {
        ...under.shown,
        // Its own table and record, whatever a field of the trigger's is
        // called.
        ...stored,
        ...messageValues(reading, row, people, style, under.now),
        ...files,
      },
      named: keysHeld(reading, row, "people"),
      attached: filesHeld(reading, row),
    };
  };
}

/** A row among those a run wrote: a client's is named by its key alone. */
const rowKey = (tableId: string, rowId: string) => `${tableId}:${rowId}`;

/** Whether a call with no body of its own sends the row. */
function sendsRow({ method, body }: StepOf<"call_webhook">): boolean {
  return body === undefined && method !== "GET" && method !== "DELETE";
}

/** Whether an action makes use of what the frame's row holds, and not only of which row it is. */
function usesRow({ scope, reading }: Frame, action: AutomationAction): boolean {
  const done = actionsDone([action]);
  const named = keysNamed(done);
  if (
    reading.table.columns.some(({ name }) => named.has(name)) ||
    stepsOf(done).some(
      (step) =>
        step.type === "run_script" ||
        (step.type === "call_webhook" && sendsRow(step)),
    )
  ) {
    return true;
  }
  switch (action.type) {
    // What comes after it still tells the row: this is its last reading.
    case "delete_record":
      return true;
    case "update_record":
      // The rows a field of links has are kept, whatever it offers now.
      return linkColumns(scope.engine).some(({ name }) =>
        Object.hasOwn(action.values, name),
      );
    case "send_email":
      return (action.attachments ?? []).length > 0;
    case "notify":
      return (action.columns ?? []).length > 0;
    default:
      return false;
  }
}

/**
 * Has an action read the frame's row as it is now, where the run wrote since
 * it was read: a condition would. Whatever it wrote, since a row made may be
 * linked to this one. Answers false when the row is there no more, or not for
 * whom the run acts as; one that the run itself deleted stays as it was.
 */
async function readAgain(
  run: Run,
  frame: Frame,
  action: AutomationAction,
): Promise<boolean> {
  const { scope, reading, row } = frame;
  const seen = run.writes;
  if (!row || frame.seen === seen || !usesRow(frame, action)) return true;
  if (run.deleted.has(rowKey(scope.table.id, row.id))) return true;
  if (run.request.trial) {
    await tellUnwritten(run, frame, row);
  } else {
    const now = await rowNow(run.deps.db, reading, row.id, {
      timeZone: run.timeZone,
      me: run.creatorId,
    });
    if (!now) return false;
    tellRow(frame, (await rowsTold(run, frame, [now]))(now, frame));
  }
  frame.seen = seen;
  return true;
}

/** Whether a key keeps what a step gave, or what started the run: each comes before the row's fields. */
function keepsOver({ brought, given }: Frame, key: string): boolean {
  return brought.has(key) || Object.hasOwn(given, key);
}

/** Has the frame's texts tell its row so, `untold` by their keys. */
function tellRow(
  frame: Frame,
  told: RowTold,
  untold: readonly string[] = [],
): void {
  const texts = (of: "values" | "days" | "shown") => ({
    ...told[of],
    ...Object.fromEntries(untold.map((key) => [key, `{{${key}}}`])),
    ...Object.fromEntries(
      Object.entries(frame[of]).filter(([key]) => keepsOver(frame, key)),
    ),
  });
  Object.assign(frame, {
    ...told,
    values: texts("values"),
    days: texts("days"),
    shown: texts("shown"),
    unanswered: new Set([...withoutFieldsOf(frame.reading, frame), ...untold]),
  } satisfies Partial<Frame>);
}

/** In a trial, has the frame's texts tell its row as the writes it did not make would have left it. */
async function tellUnwritten(
  run: Run,
  frame: Frame,
  row: RowRecord,
): Promise<void> {
  const { scope, reading } = frame;
  const { access, table } = reading;
  const unwritten = run.unwritten.get(rowKey(scope.table.id, row.id));
  const { cells = {}, untold: own = [] } = unwritten ?? {};
  // One its reader is not shown stays unsaid.
  const linked = table.columns
    .filter(
      ({ id, name }) => run.reached.has(id) && !Object.hasOwn(cells, name),
    )
    .map(({ name }) => name)
    .filter((name) => !access?.hidden(table.id, name));
  const untold = [...new Set([...own, ...linked])].filter(
    (key) => !keepsOver(frame, key),
  );
  if (!unwritten && untold.length === 0) return;
  const last: RowRecord = { ...(frame.lastRead?.row ?? row), ...cells };
  const now: RowRecord = {
    ...last,
    ...Object.fromEntries(untold.map((name) => [name, null])),
  };
  const tell = await rowsTold(run, frame, [now, last]);
  const { values } = tell(last, frame);
  tellRow(frame, tell(now, frame), untold);
  frame.lastRead = {
    row: last,
    values: Object.fromEntries(untold.map((key) => [key, values[key] ?? ""])),
  };
}

/** What a trial stands for, but for what the fields of this table say themselves. */
function withoutFieldsOf(
  { table }: EngineCatalog,
  { unanswered }: Frame,
): string[] {
  const own = new Set(table.columns.map(({ name }) => name));
  return [...unanswered].filter((key) => !own.has(key));
}

/** What a trial's write may change besides what it writes, its reading of the base made once. */
function wouldChange(
  run: Run,
  tableId: string,
  written: readonly string[] | "deleted",
): Promise<FieldsChanged> {
  const asked = JSON.stringify([tableId, written]);
  let changes = run.changes.get(asked);
  if (!changes) {
    changes = loadBaseRows(run.deps.db, run.own.table.baseId).then((rows) =>
      written === "deleted"
        ? { own: new Set(), linked: changedWithout(rows, tableId) }
        : changedWith(rows, tableId, written),
    );
    run.changes.set(asked, changes);
  }
  return changes;
}

/** Notes a write that a trial did not make: what reads it through a link is told by its key from then on. */
function noteUnwritten(run: Run, { linked }: FieldsChanged): void {
  run.writes += 1;
  for (const id of linked) run.reached.add(id);
}

/**
 * Keeps what a trial's update would have left in its row, for the texts after
 * it. What only the write would tell is told by its key: a formula that reads
 * a cell, a cell that waits for a call not made, a field shown on some rows
 * alone. One its reader is not shown stays unsaid.
 */
async function keepUnwritten(
  run: Run,
  { scope, reading, row }: Frame,
  written: readonly string[],
  { cells, links }: WrittenRow,
): Promise<void> {
  if (!row) return;
  const key = rowKey(scope.table.id, row.id);
  const before = run.unwritten.get(key);
  const { access, table } = reading;
  const known = new Map<string, unknown>([
    ...Object.entries(cells),
    ...links.map(
      ({ column, targetIds, titles }) =>
        [
          column,
          targetIds.map((id, place) => ({ id, label: titles[place] ?? id })),
        ] as const,
    ),
  ]);
  const shown = (name: string) => !access?.hidden(table.id, name);
  for (const name of [...known.keys()]) {
    if (!shown(name) || access?.shownOn?.(table.id, name)) known.delete(name);
  }
  const changes = await wouldChange(run, table.id, written);
  run.unwritten.set(key, {
    cells: { ...before?.cells, ...Object.fromEntries(known) },
    untold: new Set(
      [...(before?.untold ?? []), ...changes.own].filter(
        (name) => shown(name) && !known.has(name),
      ),
    ),
  });
  noteUnwritten(run, changes);
}

/**
 * A list of steps, each logged; the first that fails and may not be passed
 * over stops it, and says why.
 */
async function runSteps(
  run: Run,
  list: readonly AutomationStep[],
  frame: Frame,
  path: string,
  /** Where the list starts among its siblings: a top action's own place. */
  first = 0,
): Promise<string | null> {
  for (const [index, action] of list.entries()) {
    if (isAside(action)) continue;
    const kind = `${path}${String(first + index + 1)}.${action.type}`;
    const said: Said = { place: kind.replace(/\[\d+\]/, "") };
    const step = (ok: boolean, rest: Partial<Step>): Step => ({
      type: said.detail === undefined ? kind : `${kind}:${said.detail}`,
      ok,
      ...rest,
      ...(said.tries && said.tries > 1 ? { tries: said.tries } : {}),
      ...(said.log?.length ? { log: said.log } : {}),
      ...(said.would ? { would: said.would } : {}),
    });
    const { at } = frame;
    const before = had(frame);
    const began = performance.now();
    // Kept by its id alone: whoever reads the history may not read it.
    const row = at && {
      row: run.request.trial ? at : { tableId: at.tableId, id: at.id },
    };
    try {
      if (!(await readAgain(run, frame, action))) {
        run.stopped = { step: first + index, had: before };
        run.rowGone = !at;
        if (!at) return NO_ROW;
        // What is left to do for a loop's row is not done, and nobody could
        // do it: the next one begins.
        run.steps.push(step(false, { error: NO_ROW, ...row }));
        return null;
      }
      await runStep(run, action, frame, said);
      run.steps.push(step(true, run.request.trial && at ? { row: at } : {}));
    } catch (cause) {
      const error = failedAt(run, action.type, began, cause);
      run.steps.push(step(false, { error, ...row }));
      const stop = stopsWith(run, action, error);
      if (stop !== null) {
        run.stopped = { step: first + index, had: before };
        return stop;
      }
    }
  }
  return null;
}

/** One action that holds no other: throws what fails, and says the rest in `said`. */
async function runStep(
  run: Run,
  action: AutomationStep,
  frame: Frame,
  said: Said,
): Promise<void> {
  // A call says itself what one that failed leaves.
  if (action.type !== "call_webhook") assertAnswerRead(frame, [action]);
  switch (action.type) {
    case "make_link":
      return makeLinkStep(run, action, frame, said);
    case "read_dashboard":
      return readDashboardStep(run, action, frame, said);
    case "run_script":
      return runScriptStep(run, action, frame, said);
    case "update_record":
      return updateRecordStep(run, action, frame, said);
    case "create_record":
      return createRecordStep(run, action, frame, said);
    case "send_email":
      return sendEmailStep(run, action, frame, said);
    case "call_webhook":
      return callWebhookStep(run, action, frame, said);
    case "send_slack":
    case "send_teams":
      return sendChatStep(run, action, frame, said);
    case "notify":
      return notifyStep(run, action, frame, said);
    case "delete_record":
      return deleteRecordStep(run, frame);
    case "call_automation":
      return callAutomationStep(run, action, frame, said);
    case "answer":
      answerStep(run, action, frame, said);
  }
}

/**
 * Queues a run of another automation, about the step's row (ADR 0249): in
 * its own turn and as its own author, one level deeper than this one. Whom
 * this run acts as must still manage that table's automations.
 */
async function callAutomationStep(
  run: Run,
  action: StepOf<"call_automation">,
  frame: Frame,
  said: Said,
): Promise<void> {
  if (!frame.row) throw new AppError("no_row");
  const { db } = run.deps;
  const { table } = frame.scope;
  const { bindings } = await reachOf(db, { author: run.creatorId });
  if (
    !granted(
      effectiveTableRole(bindings, table.id, table.baseId),
      "automations.manage",
    )
  ) {
    throw new AppError("access_denied");
  }
  const called = await callableAutomation(db, action.automationId, table.id);
  if (run.request.trial) said.would = { automation: called.name };
  // Switched off, it would do nothing without a word.
  if (!called.enabled) throw new AppError("automation_switched_off");
  if (run.request.trial) return;
  const { triggeredBy } = run.request;
  await addJob(
    db,
    // One that a row starts never imports a file.
    TASKS.automationRun,
    {
      automationId: called.id,
      called: {
        rowId: frame.row.id,
        key: frame.reading.table.external?.key,
        depth: run.request.depth + 1,
        ...(triggeredBy ? { triggeredBy } : {}),
      },
    } satisfies QueuedRun,
    // Actions send mail and call URLs: a run is never repeated.
  );
}

/** What the call that started the run is answered, its body filled as a call's is. */
function answerStep(
  run: Run,
  action: StepOf<"answer">,
  frame: Frame,
  said: Said,
): void {
  const body = renderBodyTemplate(action.body, frame.values);
  said.detail = String(action.status);
  if (run.request.trial) {
    said.would = { text: clipped(body) };
    return;
  }
  // Run by hand, nobody waits for it.
  run.request.answer?.({ status: action.status, body, json: isJson(body) });
}

/** A text as a trial shows it: cut where nobody reads on. */
function clipped(text: string): string {
  return text.length > MAX_TRIAL_TEXT_CHARS
    ? `${cutTo(text, MAX_TRIAL_TEXT_CHARS)}…`
    : text;
}

/** What a trial says of cells it does not write: each by its field's label, as the app shows it. */
function wouldWrite(
  run: Run,
  engine: EngineCatalog,
  written: Readonly<Record<string, string>>,
  { cells, links }: WrittenRow,
  frame: Frame,
): Would["values"] {
  const shown = messageValues(engine, cells, run.people, run.style);
  const rows = new Map(links.map(({ column, titles }) => [column, titles]));
  const files = fieldsHolding(engine, "files");
  return engine.table.columns
    .filter((column) => Object.hasOwn(written, column.name))
    .map(({ name, label }) => ({
      field: label,
      value: clipped(
        rows.get(name)?.join(", ") ??
          // A cell of files holds their keys: the row they come from names them.
          (files.has(name) || !Object.hasOwn(cells, name)
            ? message(written[name] ?? "", frame)
            : (shown[name] ?? "")),
      ),
    }));
}

type StepOf<Type extends AutomationStep["type"]> = Extract<
  AutomationStep,
  { type: Type }
>;

/** The ring a script's list is sealed with. Production always has one. */
function scriptKeys(key: KeyRing | undefined): KeyRing {
  if (!key) throw new AppError("internal_error");
  return key;
}

/** Its author's JavaScript, apart from the instance (ADR 0099). */
async function runScriptStep(
  run: Run,
  action: StepOf<"run_script">,
  frame: Frame,
  said: Said,
): Promise<void> {
  const { deps, automation } = run;
  // An administrator may have turned scripts off since it was saved.
  if (!(await readGateSettings(deps.db)).automationScripts) {
    throw new AppError("scripts_disabled");
  }
  const result = await countedScript(
    run,
    action.code,
    {
      trigger: run.request.trigger,
      table: { id: frame.scope.table.id, name: frame.scope.table.name },
      record: frame.row
        ? presentRecord(
            frame.lastRead?.row ?? frame.row,
            frame.scope.engine,
            "name",
          )
        : null,
      values: { ...frame.values, ...frame.lastRead?.values },
    },
    scriptHost(
      {
        db: deps.db,
        bus: deps.bus,
        publicUrl: deps.webOrigin,
        keys: scriptKeys(deps.key),
        log: deps.log,
      },
      {
        author: await authorActor(deps.db, run.creatorId),
        baseId: run.own.table.baseId,
        // On the trail as the automation's other writes are.
        origin: run.origin,
        // Opened for this run, for the calls its scripts make.
        ...(deps.key ? { secrets: openSecrets(automation, deps.key) } : {}),
        ...(deps.request ? { request: deps.request } : {}),
        ...(run.request.trial ? { trial: true } : {}),
        wrote: (deleted) => {
          run.writes += 1;
          if (deleted) run.deleted.add(rowKey(deleted.tableId, deleted.id));
        },
      },
    ),
    (error) => shownError(deps, error, "automation script call failed"),
  ).catch((error: unknown) => {
    if (error instanceof ScriptFailure) said.log = [...error.logs];
    // Passed over, it returned nothing: not what the one before it did.
    giveValues(frame, scriptTemplateValues(""));
    throw error;
  });
  said.log = [...result.logs];
  // What it returned is there for the actions after it.
  const output = scriptTemplateValues(result.output);
  giveValues(frame, output);
  if (run.request.trial) said.would = toldGiven(output);
}

/**
 * Makes the link by which the step's row is completed, for the actions after
 * it (ADR 0267). Its address is given once and is not kept: the run's log
 * says that a link was made, never which.
 */
async function makeLinkStep(
  run: Run,
  action: StepOf<"make_link">,
  frame: Frame,
  said: Said,
): Promise<void> {
  const { db, webOrigin } = run.deps;
  // Passed over, it leaves no link: never the one another step made.
  giveValues(frame, { [LINK_KEY]: "" });
  if (!frame.row) throw new AppError("no_row");
  const maker = {
    userId: run.creatorId,
    bindings: (await reachOf(db, { author: run.creatorId })).bindings,
  };
  const asked = {
    tableId: frame.scope.table.id,
    rowId: frame.row.id,
    viewId: action.viewId,
  };
  const give = (token: string) => {
    giveValues(frame, { [LINK_KEY]: `${webOrigin}/s/${token}` });
  };
  await chosenFormOf(db, maker, asked);
  if (run.request.trial) {
    const { view } = await assertRowLink(db, maker, asked);
    said.would = { form: view.name };
    give("…");
    return;
  }
  // An instance that asks more of its links since asks it of this one.
  const { publicLinks, tokenMaxDays } = await readGateSettings(db);
  const { token } = await makeRowLink(db, maker, {
    ...asked,
    days: Math.min(action.days ?? tokenMaxDays, tokenMaxDays),
    signedInOnly: action.signedInOnly === true || publicLinks === "signed_in",
    source: run.origin.source,
  });
  give(token);
}

/**
 * Reads a dashboard for the messages after it (ADR 0307): once a run, whatever
 * rows a loop goes through. Its figures go to those its author wrote to, as
 * its author is shown them, whoever starts the run. The author of what is
 * tried is whoever tries it.
 */
async function readDashboardStep(
  run: Run,
  { dashboardId, filters }: StepOf<"read_dashboard">,
  frame: Frame,
  said: Said,
): Promise<void> {
  // A field of the run's rows that has such a name keeps it.
  const taken = fieldNames(run, frame).has(DASHBOARD_KEY);
  const give = (text: string) => {
    if (!taken) giveValues(frame, { [DASHBOARD_KEY]: text });
  };
  // Passed over, it leaves no text: never that of the one read before.
  give("");
  const readerId = run.automation.createdBy;
  if (!readerId) throw new AppError("access_denied");
  const asked = JSON.stringify([dashboardId, filters]);
  let reading = run.boards.get(asked);
  if (!reading) {
    reading = dashboardInWords(
      run.deps,
      readerId,
      { baseId: run.own.table.baseId, dashboardId, filters },
      { style: run.style, timeZone: run.timeZone },
    );
    run.boards.set(asked, reading);
  }
  const text = await reading;
  give(text);
  if (run.request.trial) said.would = toldGiven({ [DASHBOARD_KEY]: text });
}

/** A script, counted by how it ended; one that was cut short is logged. */
async function countedScript(
  run: Run,
  ...call: Parameters<ScriptRunner["run"]>
): ReturnType<ScriptRunner["run"]> {
  try {
    const result = await run.scripts.run(...call);
    automationScriptCounted("success");
    return result;
  } catch (error) {
    const kind = error instanceof ScriptFailure ? error.kind : "stopped";
    automationScriptCounted(kind);
    // Its own error is its author's to read; a process that ended
    // without answering is the operator's.
    if (kind === "stopped") run.deps.log(error, "automation script stopped");
    throw error;
  }
}

/** What failed, in words that may be shown; anything else is logged. */
function shownError(
  deps: AutomationDeps,
  error: unknown,
  logged: string,
): string {
  if (error instanceof AppError && error.code !== "internal_error") {
    return stepError(error);
  }
  deps.log(error, logged);
  return "Internal error";
}

/** The row's new values, written as the author, within their rules. */
async function updateRecordStep(
  run: Run,
  action: StepOf<"update_record">,
  frame: Frame,
  said: Said,
): Promise<void> {
  if (!frame.row) throw new AppError("no_row");
  const written = await writtenIn(
    run,
    frame.scope,
    action.values,
    frame,
    linkedRows(frame.scope.engine, frame.row),
  );
  if (run.request.trial) {
    const { engine } = frame.scope;
    const { values, links } = rowInput(written);
    assertKeyKept(engine.table, frame.row, {
      ...values,
      ...Object.fromEntries(
        links.map(({ column, targetIds: [id] }) => [column, id ?? null]),
      ),
    });
    said.would = {
      values: wouldWrite(run, engine, action.values, written, frame),
    };
    await keepUnwritten(run, frame, Object.keys(action.values), written);
    return;
  }
  run.writes += 1;
  // Every automation write is audited with the automation's name.
  await updateRows(
    run.rowDeps,
    frame.scope,
    [{ rowId: frame.row.id, ...rowInput(written) }],
    run.origin,
  );
}

/** What a step writes, as the row service takes it. */
function rowInput({ cells, links }: WrittenRow) {
  return {
    values: cells,
    links: links.map(({ column, targetIds }) => ({ column, targetIds })),
  };
}

/**
 * A row in a table of the same base the author may write. Its texts read the
 * row made before it, which it then takes the place of.
 */
async function createRecordStep(
  run: Run,
  action: StepOf<"create_record">,
  frame: Frame,
  said: Said,
): Promise<void> {
  let made: Parameters<typeof giveCreated>[2] = null;
  try {
    made = await makeRow(run, action, frame, said);
  } finally {
    // Passed over, it leaves none: never the one another step made.
    giveCreated(run, frame, made);
  }
}

/** The row made; none by a trial, which says what it would hold. */
async function makeRow(
  run: Run,
  action: StepOf<"create_record">,
  frame: Frame,
  said: Said,
): Promise<{ table: TableRow; rowId: string } | null> {
  const target = await creatorEngine(
    run.deps.db,
    run.creatorId,
    action.tableId,
  );
  if (!target || target.table.baseId !== run.own.table.baseId) {
    throw new AppError("access_denied");
  }
  const written = await writtenIn(run, target, action.values, frame, {});
  if (run.request.trial) {
    said.would = {
      table: target.table.name,
      values: wouldWrite(run, target.engine, action.values, written, frame),
    };
    // Of a row made, others read what it links alone.
    const links = linkColumns(target.engine)
      .map(({ name }) => name)
      .filter((name) => Object.hasOwn(action.values, name));
    noteUnwritten(run, await wouldChange(run, target.table.id, links));
    return null;
  }
  const { table } = target;
  const row = rowInput(written);
  run.writes += 1;
  const [rowId] = await createRows(run.rowDeps, target, [row], run.origin);
  return rowId === undefined ? null : { table, rowId };
}

/** The addresses a text gives once filled, however they are set apart. */
function addressesIn(template: string | undefined, frame: Frame): string[] {
  return renderTemplate(template ?? "", frame.values)
    .split(/[,;\s]+/)
    .filter(Boolean);
}

/**
 * The author's own text, sent under the instance's name, unsigned. A row
 * that names nobody to copy, or nobody to answer, is mailed all the same.
 */
async function sendEmailStep(
  run: Run,
  action: StepOf<"send_email">,
  frame: Frame,
  said: Said,
): Promise<void> {
  const to = addressesIn(action.to, frame);
  const cc = addressesIn(action.cc, frame);
  const recipients = [...to, ...cc];
  const [replyTo, ...others] = addressesIn(action.replyTo, frame);
  const subject = cutTo(
    message(action.subject, frame).replace(/[\r\n]+/g, " "),
    200,
  );
  const text = message(action.body, frame);
  if (run.request.trial) {
    said.would = {
      to: to.slice(0, MAX_EMAIL_RECIPIENTS).map(clipped),
      ...(cc.length > 0
        ? { cc: cc.slice(0, MAX_EMAIL_RECIPIENTS).map(clipped) }
        : {}),
      ...(replyTo ? { replyTo: clipped(replyTo) } : {}),
      subject,
      text: clipped(text),
    };
  }
  if (
    !unanswered(frame, action.to, action.cc ?? "") &&
    (to.length === 0 ||
      recipients.length > MAX_EMAIL_RECIPIENTS ||
      recipients.some((item) => !isEmail(item)))
  ) {
    throw new AppError("mail_recipients");
  }
  if (
    !unanswered(frame, action.replyTo ?? "") &&
    (others.length > 0 || (replyTo && !isEmail(replyTo)))
  ) {
    throw new AppError("mail_reply_to");
  }
  const attached = await filesAttached(run, action, frame);
  const untold = keysUntold(frame, action.attachments);
  if (said.would && attached.length + untold.length > 0) {
    said.would.files = [
      ...attached
        .slice(0, MAX_EMAIL_FILES)
        .map(({ filename }) => clipped(filename)),
      ...untold,
    ];
  }
  assertCarried(attached);
  if (run.request.trial) return;
  const files = await filesRead(run.deps.files, attached);
  const { sender } = await readMailVoice(run.deps.db);
  const id = randomUUID();
  const mail = (only?: "to" | "cc") =>
    sendMail(
      run.deps.smtp,
      { sender, signature: null },
      {
        to: to.join(", "),
        cc: cc.join(", "),
        ...(replyTo ? { replyTo } : {}),
        subject,
        text,
        files,
        id,
        ...(only ? { only } : {}),
        unmarked: true,
      },
    );
  // The copies leave once the mail is taken for one it is written to: until
  // then it fails, or is sent again, as it does without them.
  const { refused } = await untilTaken(
    run,
    said,
    () => mail(cc.length > 0 ? "to" : undefined),
    mailNotTaken,
  );
  const missed =
    refused +
    (cc.length > 0 ? await copiesRefused(run, said, mail, cc.length) : 0);
  if (missed > 0) said.detail = String(missed);
}

/**
 * Sends a mail's copies, and says how many were refused: all of them when
 * none left. The mail itself has: a step that failed here would have it sent
 * a second time by who starts the run again.
 */
async function copiesRefused(
  run: Run,
  { place }: Said,
  mail: (only: "cc") => Promise<{ refused: number }>,
  copies: number,
): Promise<number> {
  try {
    const { refused } = await run.patience.untilTaken(
      place,
      () => mail("cc"),
      mailNotTaken,
      () => undefined,
    );
    return refused;
  } catch (error) {
    run.deps.log(error, "automation mail's copies not sent");
    return copies;
  }
}

/**
 * The files the step's row holds in the fields its mail names, each once. A
 * field its author no longer reads, there or on this row, that holds no files,
 * or that a deleted row did not keep, fails the step: the mail would leave
 * without what it speaks of.
 */
async function filesAttached(
  run: Run,
  action: StepOf<"send_email">,
  frame: Frame,
): Promise<AttachmentMeta[]> {
  const keptBy = fieldsHolding(frame.scope.engine, "files");
  const tables = new Map<string, string | undefined>();
  for (const name of action.attachments ?? []) {
    const keys = frame.attached.get(name);
    if (!keys) throw new AppError("invalid_value", name);
    for (const key of keys) tables.set(key, keptBy.get(name));
  }
  const known = await loadAttachmentMeta(run.deps.db, [...tables.keys()]);
  return [...tables].map(([key, tableId]) => {
    const file = known.get(key);
    if (!file || file.staged || file.tableId !== tableId) {
      throw new AppError("mail_file_gone");
    }
    return file;
  });
}

/** One mail carries so many files, and so many bytes of them. */
function assertCarried(files: readonly AttachmentMeta[]): void {
  const bytes = files.reduce((sum, { size }) => sum + size, 0);
  if (files.length > MAX_EMAIL_FILES || bytes > MAX_EMAIL_FILE_BYTES) {
    throw new AppError("mail_files");
  }
}

/** Each file whole, before the mail begins: the relay would keep half of one. */
async function filesRead(store: FileStore, files: readonly AttachmentMeta[]) {
  const read = [];
  for (const { key, filename, mime, size } of files) {
    const file = await readFile(store, key, size);
    if (!file) throw new AppError("mail_file_gone");
    read.push({ filename, mime, bytes: file.bytes });
  }
  return read;
}

/** What a call was answered, and whether that was more than is read. */
type Heard = { answer: Record<string, string>; cut: boolean };

async function callWebhookStep(
  run: Run,
  action: StepOf<"call_webhook">,
  frame: Frame,
  said: Said,
): Promise<void> {
  const heard: Heard = { answer: {}, cut: false };
  try {
    assertAnswerRead(frame, [action]);
    await makeCall(run, action, frame, said, heard);
  } catch (error) {
    // Passed over, what follows reads what this call was answered, a 404
    // for one, or nothing: never what the one before it was.
    giveResponse(run, frame, heard.answer, heard);
    throw error;
  }
}

/** Its body as written, or a summary of the row as JSON. */
async function makeCall(
  run: Run,
  action: StepOf<"call_webhook">,
  frame: Frame,
  said: Said,
  heard: Heard,
): Promise<void> {
  const method = action.method ?? "POST";
  const filled = renderAddress(action.url, frame.values);
  if ("refused" in filled) throw new AppError("address_value", filled.refused);
  const { address } = filled;
  const body = calledBody(run, action, frame);
  // Filled for a trial too: it says that a secret lacks, or that a row's
  // value cannot go in a header.
  const { headers, held } = filledCallHeaders(run, action, frame);
  const { trial } = run.request;
  if (trial) {
    said.would = {
      method,
      address: clipped(shownAddress(address, frame)),
      headers: Object.keys(headers),
      ...(body === undefined ? {} : { text: clipped(body) }),
    };
    await assertCallable(address);
    // One that only reads is made, a few times: what comes after it is tried
    // with what it is answered, and its author sees which keys that gives.
    if (
      method !== "GET" ||
      unanswered(frame, action.url, ...Object.values(action.headers ?? {})) ||
      run.trialCalls <= 0 ||
      !takeTrialCall(run.creatorId)
    ) {
      const holes = responseKeysNamed(run.actions);
      giveResponse(
        run,
        frame,
        Object.fromEntries(holes.map((key) => [key, `{{${key}}}`])),
        { made: false },
      );
      return;
    }
    run.trialCalls -= 1;
    said.would.made = true;
  }
  const { would } = said;
  await callFromAutomation(
    run,
    said,
    {
      url: address,
      method,
      body,
      headers,
      type: action.form
        ? "application/x-www-form-urlencoded"
        : bodyType(body ?? ""),
    },
    {
      maxBytes: RESPONSE_BYTES,
      tell: (answered) => {
        // An address that says back what it was sent is not a way to read a
        // secret, which is never shown again.
        heard.answer = responseValues(answered, secretsOut(held));
        heard.cut = answered.cut === true;
        if (would) said.would = { ...would, ...toldGiven(heard.answer) };
      },
    },
  );
  giveResponse(run, frame, heard.answer, heard);
}

/** The calls each person's trials made in the minute under way, in this process. */
const TRIAL_CALLS = new Map<string, { minute: number; calls: number }>();

/** Whether a trial may make one more call for whoever tries. */
function takeTrialCall(userId: string): boolean {
  const minute = Math.floor(Date.now() / 60_000);
  for (const [who, made] of TRIAL_CALLS) {
    if (made.minute !== minute) TRIAL_CALLS.delete(who);
  }
  const calls = (TRIAL_CALLS.get(userId)?.calls ?? 0) + 1;
  TRIAL_CALLS.set(userId, { minute, calls });
  return calls <= TRIAL_CALLS_A_MINUTE;
}

/** What a call sends: what its author wrote, or what says which row it is about. */
function calledBody(
  run: Run,
  step: StepOf<"call_webhook">,
  frame: Frame,
): string | undefined {
  const { body, form } = step;
  if (body !== undefined) {
    return form
      ? renderFormBody(body, frame.values)
      : renderBodyTemplate(body, frame.values);
  }
  if (!sendsRow(step)) return undefined;
  const { automation } = run;
  // What one address answered goes to another only where its author wrote it,
  // and so does the row made before the call.
  const fields = fieldNames(run, frame);
  const told = Object.entries(frame.values).filter(
    ([key]) => !(isResponseKey(key) || isCreatedKey(key)) || fields.has(key),
  );
  return JSON.stringify({
    automation: { id: automation.id, name: automation.name },
    table: { id: frame.scope.table.id, name: frame.scope.table.name },
    row: frame.row
      ? { id: frame.row.id, fields: Object.fromEntries(told) }
      : null,
  });
}

/** An address as a trial tells it: what a call before it would give, by its key. */
function shownAddress(address: string, frame: Frame): string {
  return [...frame.unanswered].reduce(
    (text, key) =>
      text.replaceAll(encodeURIComponent(`{{${key}}}`), () => `{{${key}}}`),
    address,
  );
}

function bodyType(body: string): string {
  return isJson(body) ? "application/json" : "text/plain; charset=utf-8";
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** A message to a channel of Slack or Teams. */
async function sendChatStep(
  run: Run,
  action: StepOf<"send_slack" | "send_teams">,
  frame: Frame,
  said: Said,
): Promise<void> {
  if (run.request.trial) {
    said.would = {
      // What follows the host is the channel's own key.
      address: callHost(action.url) ?? "",
      ...(action.type === "send_teams" && action.title
        ? { subject: clipped(message(action.title, frame)) }
        : {}),
      text: clipped(message(action.message, frame)),
    };
    return assertCallable(action.url);
  }
  const body =
    action.type === "send_slack"
      ? writeSlackMessage(message(action.message, frame, slackEscaped))
      : writeTeamsMessage(
          message(action.message, frame, teamsEscaped),
          action.title ? message(action.title, frame, teamsEscaped) : undefined,
        );
  await callFromAutomation(run, said, {
    url: action.url,
    method: "POST",
    body,
    type: "application/json",
  });
}

/** A notification to each person the action names. */
async function notifyStep(
  run: Run,
  action: StepOf<"notify">,
  frame: Frame,
  said: Said,
): Promise<void> {
  const { deps, automation } = run;
  const notifyDeps: NotifyDeps = {
    db: deps.db,
    bus: deps.bus,
    smtp: deps.smtp,
    webOrigin: deps.webOrigin,
    log: deps.log,
    keys: deps.key,
  };
  const named = (action.columns ?? []).flatMap((name) => {
    const people = frame.named.get(name);
    // No longer a field of people its author reads: said, not passed over.
    if (!people) throw new AppError("invalid_value", name);
    return people;
  });
  const told = [...new Set([...action.users, ...named])];
  if (told.length > MAX_NOTIFIED_PEOPLE) {
    throw new AppError("too_many_notified");
  }
  const whole = message(action.message, frame);
  const text = cutBetween(withShortAddresses(whole, 300), 300);
  const untold = keysUntold(frame, action.columns);
  if (run.request.trial) {
    const to = await namesTold(deps.db, frame, told);
    said.would = { to: [...to, ...untold], text };
  }
  // The row it reads names no one, and the step no account of its own.
  if (told.length === 0 && untold.length === 0) said.detail = "unnamed";
  if (run.request.trial || told.length === 0) return;
  // How many, never who could not be told: it would say what they may read.
  const count = await notify(
    notifyDeps,
    told.map((userId) => ({
      userId,
      kind: "automation" as const,
      actorId: null,
      tableId: frame.scope.table.id,
      rowId: frame.row?.id ?? null,
      data: {
        automationId: automation.id,
        name: automation.name,
        message: text,
      },
    })),
  );
  said.detail = String(count);
}

/** In a trial, the fields among these that only a write would tell, by their keys. */
function keysUntold(
  { unanswered }: Frame,
  fields: readonly string[] = [],
): string[] {
  return fields
    .filter((name) => unanswered.has(name))
    .map((name) => `{{${name}}}`);
}

/** The people a trial's notification would reach, by name: those who read its table. */
async function namesTold(
  db: Database,
  { scope }: Frame,
  userIds: readonly string[],
): Promise<string[]> {
  const readers = await readersOf(db, scope.table, userIds);
  if (readers.size === 0) return [];
  const people = await db
    .selectFrom("users")
    .select("displayName")
    .where("id", "in", [...readers])
    .where("disabledAt", "is", null)
    .orderBy("displayName")
    .execute();
  return people.map((person) => person.displayName);
}

/** The row the step is about: the triggering one, or a loop's. */
async function deleteRecordStep(run: Run, frame: Frame): Promise<void> {
  if (!frame.row) throw new AppError("no_row");
  const { id } = frame.scope.table;
  if (run.request.trial) {
    noteUnwritten(run, await wouldChange(run, id, "deleted"));
  } else {
    await deleteRows(run.rowDeps, frame.scope, [frame.row.id], run.origin);
    run.writes += 1;
  }
  run.deleted.add(rowKey(id, frame.row.id));
}

/**
 * A deleted row as the trail kept it (`old_value`), by field: a row of
 * TableurDB's own tables; or, for a trial, a row still there as the trail
 * would keep it. A client's row gives none. The trail holds every field:
 * one hidden from the engine's reader, or shown to them on some rows only
 * (ADR 0144), gives nothing.
 */
async function deletedRow(
  db: Database,
  engine: EngineCatalog,
  of: { auditId?: string } | { triedId: string },
): Promise<Record<string, unknown>> {
  const { access, table } = engine;
  if (table.external) return {};
  const before =
    "triedId" in of
      ? await storedRow(db, table.physicalName, of.triedId)
      : await keptByTrail(db, of.auditId);
  return Object.fromEntries(
    table.columns.flatMap(({ name }) =>
      !Object.hasOwn(before, name) ||
      access?.hidden(table.id, name) ||
      access?.shownOn?.(table.id, name)
        ? []
        : [[name, ownValue(before, name)]],
    ),
  );
}

/** The row an event of the trail deleted, whole. */
async function keptByTrail(
  db: Database,
  auditId: string | undefined,
): Promise<Record<string, unknown>> {
  if (!auditId) return {};
  const entry = await db
    .selectFrom("auditEvents")
    .select("oldValue")
    .where("id", "=", auditId)
    .executeTakeFirst();
  const old = entry?.oldValue;
  return old && typeof old === "object" ? (old as Record<string, unknown>) : {};
}

/** The values of a deleted row (`deletedRow`), as text. */
function deletedValues(
  engine: EngineCatalog,
  before: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const column of engine.table.columns) {
    if (!Object.hasOwn(before, column.name)) continue;
    const value = ownValue(before, column.name);
    // The trail holds a document as the object or the list it is.
    values[column.name] =
      column.fieldType === "json" ? jsonCellText(value) : cellText(value);
  }
  return values;
}

/** What a condition's rows are read through: its author's rights. */
async function conditionEngine(
  db: Database,
  of: {
    createdBy: string;
    tableId: string;
    actions: readonly AutomationAction[];
  },
): Promise<EngineCatalog | null> {
  const own = await creatorEngine(db, of.createdBy, of.tableId);
  if (!own) return null;
  // Whether a run starts says what the filter read. One whose author no
  // longer exports is still started: it is refused, and says so.
  const takenOut = tablesTakenOut(of.actions, of.tableId);
  const out =
    takenOut.length > 0 && (await authorExports(db, of.createdBy, takenOut));
  return valuesEngine(db, of.createdBy, own, out);
}

/**
 * Notes the rows a condition holds as an automation is saved: they are
 * inside already, so none of them enters it at its next change. Read as
 * `rowMatches` reads one, a page at a time. Past `MAX_ROWS_INSIDE` the
 * rest is left: such a row still starts the automation the next time it
 * changes while it meets the condition.
 */
async function noteRowsInside(
  db: Database,
  tx: AuditTx,
  of: {
    id: string;
    createdBy: string;
    tableId: string;
    trigger: Extract<AutomationTrigger, { type: "enters_filter" }>;
    actions: readonly AutomationAction[];
  },
): Promise<void> {
  const engine = await conditionEngine(db, of);
  if (!engine) return;
  try {
    await readAll(
      db,
      engine,
      [],
      async (rows) => {
        if (rows.length === 0) return;
        await tx
          .insertInto("automationMatches")
          .values(rows.map((row) => ({ automationId: of.id, rowId: row.id })))
          .onConflict((conflict) => conflict.doNothing())
          .execute();
      },
      {
        filter: of.trigger.filter,
        filterCheck: "rule",
        timeZone: await zoneOf(db, of.trigger),
        me: of.createdBy,
      },
      MAX_ROWS_INSIDE,
      "too_many_rows",
    );
  } catch (error) {
    // A condition kept without its value holds no row (`rowMatches`).
    const left =
      error instanceof AppError &&
      (error.code === "too_many_rows" || error.code === "invalid_filter");
    if (!left) throw error;
  }
}

/**
 * Whether a save leaves an automation's condition as it was read: the
 * same trigger, by the same author, taking values out of the same
 * tables, on before and after. The rows noted inside it then stay.
 */
function sameCondition(
  before: AutomationRow | undefined,
  after: {
    tableId: string;
    createdBy: string;
    enabled: boolean;
    trigger: AutomationTrigger;
    actions: readonly AutomationAction[];
  },
): boolean {
  if (!before?.enabled || !after.enabled) return false;
  if (before.createdBy !== after.createdBy) return false;
  const stored = parseStored(before);
  return (
    stored !== null &&
    isDeepStrictEqual(stored.trigger, after.trigger) &&
    isDeepStrictEqual(
      tablesTakenOut(stored.actions, after.tableId),
      tablesTakenOut(after.actions, after.tableId),
    )
  );
}

/**
 * Whether a row is inside the automation's filter, read with the creator's
 * rights. A filter kept before its conditions were held to their values,
 * or whose field has since changed type, holds no row: left out, its
 * condition would let every row in.
 */
async function rowMatches(
  deps: AutomationDeps,
  automation: AutomationRow,
  trigger: Extract<AutomationTrigger, { type: "enters_filter" }>,
  actions: readonly AutomationAction[],
  rowId: string,
): Promise<boolean> {
  const { createdBy, tableId } = automation;
  if (!createdBy) return false;
  const of = { createdBy, tableId, trigger, actions };
  return (await rowsMeeting(deps, of, trigger.filter, [rowId])).length > 0;
}

/** Those of these rows that meet a condition of an automation, as `createdBy` reads them. */
async function rowsMeeting(
  deps: AutomationDeps,
  of: {
    createdBy: string;
    tableId: string;
    trigger: AutomationTrigger;
    actions: readonly AutomationAction[];
  },
  filter: FilterGroup,
  rowIds: readonly string[],
): Promise<string[]> {
  const engine = await conditionEngine(deps.db, of);
  if (!engine) return [];
  try {
    const page = await readPage(
      deps.db,
      engine,
      {
        rowIds,
        // Which they are is all that is asked.
        fields: [],
        filter,
        filterCheck: "rule",
        limit: rowIds.length,
        timeZone: await zoneOf(deps.db, of.trigger),
        me: of.createdBy,
      },
      { total: false },
    );
    return page.rows.map((row) => row.id);
  } catch (error) {
    if (!(error instanceof AppError && error.code === "invalid_filter")) {
      throw error;
    }
    deps.log(
      error,
      "an automation's filter holds a condition without its value",
    );
    return [];
  }
}

/**
 * Whether a change is the one the automation waits for, told by what the
 * trail kept of it: the row may have moved on since. Its author learns of
 * it what they may know: a change of a row they read, in a field whose past
 * their rules do not keep from them.
 */
async function changedAsAwaited(
  deps: AutomationDeps,
  automation: AutomationRow,
  trigger: Extract<AutomationTrigger, { type: "value_changed" }>,
  actions: readonly AutomationAction[],
  event: RowEvent & { rowId: string },
): Promise<boolean> {
  if (!event.auditId) return false;
  const entry = await deps.db
    .selectFrom("auditEvents")
    .select(["oldValue", "newValue"])
    .where("id", "=", event.auditId)
    .executeTakeFirst();
  const held = (side: unknown) =>
    side && typeof side === "object"
      ? ownValue(side as Record<string, unknown>, trigger.column)
      : null;
  if (!isAwaitedChange(trigger, held(entry?.oldValue), held(entry?.newValue))) {
    return false;
  }
  const hidden = await hiddenFromAuthor(deps, automation, actions, event.rowId);
  return hidden !== null && !hidden(trigger.column);
}

/**
 * Which fields of a row's past the automation's author is kept from, or null
 * where they do not read the row.
 */
async function hiddenFromAuthor(
  deps: AutomationDeps,
  { createdBy, tableId }: AutomationRow,
  actions: readonly AutomationAction[],
  rowId: string,
): Promise<((name: string) => boolean) | null> {
  if (!createdBy) return null;
  const engine = await conditionEngine(deps.db, {
    createdBy,
    tableId,
    actions,
  });
  if (!engine) return null;
  const page = await readPage(
    deps.db,
    engine,
    { rowIds: [rowId], limit: 1, timeZone: "UTC", me: createdBy },
    { total: false },
  );
  return page.rows.length === 0 ? null : hiddenInPast(deps.db, engine, rowId);
}

/**
 * Whether an update changed a formula the automation waits for, which its
 * author reads with all it is made of.
 */
async function formulaAsAwaited(
  deps: AutomationDeps,
  automation: AutomationRow,
  watched: readonly string[] | undefined,
  actions: readonly AutomationAction[],
  rowId: string,
  formulas: FormulasChanged,
): Promise<boolean> {
  const changed = watched?.filter((name) => formulas.has(name)) ?? [];
  if (changed.length === 0) return false;
  const hidden = await hiddenFromAuthor(deps, automation, actions, rowId);
  return hidden !== null && changed.some(toldTo(hidden, formulas));
}

/**
 * Whether the automation's author may read the comment, on a row they read:
 * of one they may not, nothing starts, and its history says nothing.
 */
async function commentAsAwaited(
  deps: AutomationDeps,
  automation: AutomationRow,
  actions: readonly AutomationAction[],
  event: RowEvent & { rowId: string },
): Promise<boolean> {
  const { createdBy, tableId } = automation;
  if (!createdBy) return false;
  const engine = await conditionEngine(deps.db, {
    createdBy,
    tableId,
    actions,
  });
  if (!engine) return false;
  const page = await readPage(
    deps.db,
    engine,
    { rowIds: [event.rowId], limit: 1, timeZone: "UTC", me: createdBy },
    { total: false },
  );
  return (
    page.rows.length > 0 && (await commentTold(deps.db, engine, event)) !== null
  );
}

/**
 * Decides which automations a row event triggers, and queues one run for
 * each. The filter state and the queued runs commit together, so an event
 * handled twice never runs an automation twice.
 */
export async function handleAutomationEvent(
  deps: AutomationDeps,
  event: RowEvent,
): Promise<void> {
  const rowId = event.rowId;
  if (rowId === undefined) {
    await lookAtFiguresSoon(deps.db, event.tableId);
    return lookSoon(deps.db, event.tableId);
  }
  const depth = event.depth ?? 0;
  const list = await deps.db
    .selectFrom("automations")
    .selectAll()
    .where("tableId", "=", event.tableId)
    .where("enabled", "=", true)
    .execute();
  const listening = await notHeld(deps, list);
  if (ROW_CHANGES.has(event.event)) await wakeByRow(deps, listening, rowId);
  if (
    MOVES_FIGURES.has(event.event) &&
    listening.some(({ parsed }) => parsed.trigger.type === "figure_passes")
  ) {
    await lookAtFiguresSoon(deps.db, event.tableId);
  }
  const formulas = await formulasChanged(
    deps,
    event,
    listening.map(({ parsed: { trigger } }) =>
      trigger.type === "row_updated" ? trigger.columns : [],
    ),
  );
  await deps.db.transaction().execute(async (tx) => {
    await holdKey(tx, event.tableId, event.key);
    const fired = await matchAutomations(
      deps,
      tx,
      listening,
      { ...event, rowId },
      formulas,
    );
    for (const automationId of fired) {
      await addJob(
        tx,
        TASKS.automationRun,
        { automationId, event: { ...event, depth } },
        // Actions send mail and call URLs: a run is never repeated.
      );
    }
  });
}

/**
 * One queued run of one automation: for one row event, for a call to its
 * webhook (`values`, its body's fields), or for another automation's
 * (`called`).
 */
export async function runQueuedAutomation(
  deps: AutomationDeps,
  input: QueuedRun,
): Promise<void> {
  if (input.resumed) {
    await resumeRun(deps, { ...input, resumed: input.resumed });
    return;
  }
  const automation = await deps.db
    .selectFrom("automations")
    .selectAll()
    .where("id", "=", input.automationId)
    .where("enabled", "=", true)
    .executeTakeFirst();
  if (!automation) return;
  const parsed = parseStored(automation);
  const { event, called } = input;
  // Its trigger changed since it was called: a call starts it no more.
  if (called && parsed && parsed.trigger.type !== "called") return;
  // Another answers for it since, or it watches another figure: what was read
  // is not theirs to send, and the figure was noted anew.
  const { watched } = input;
  if (
    watched &&
    (watched.by !== automation.createdBy ||
      !isDeepStrictEqual(watched.trigger, parsed?.trigger))
  ) {
    return;
  }
  const { rowId, key } = called ?? event ?? {};
  const triggeredBy = called?.triggeredBy ?? event?.actorId;
  const context = {
    ...(rowId === undefined ? {} : { rowId, key }),
    depth: called?.depth ?? event?.depth ?? 0,
    trigger: parsed?.trigger.type ?? "row",
    ...(triggeredBy ? { triggeredBy } : {}),
    ...(parsed?.trigger.type === "row_deleted"
      ? { deleted: event?.auditId ? { auditId: event.auditId } : {} }
      : {}),
    ...(parsed?.trigger.type === "commented" && event?.comment
      ? { comment: event.comment }
      : {}),
    ...(input.values ? { extra: input.values } : {}),
    ...(input.unread ? { unread: true } : {}),
  };
  // A run that will only log why it stops takes no place.
  let startedAt: Date | undefined;
  if (parsed && context.depth < MAX_EVENT_DEPTH) {
    const place = await takePlace(deps, automation, input, context);
    if (!place) return;
    startedAt = place;
  }
  const run = () =>
    runAutomation(deps, automation, {
      ...context,
      ...(startedAt ? { startedAt } : {}),
    });
  if (parsed?.trigger.type === "schedule" && deps.key) {
    // A run that fails is logged, and answers so rather than throwing.
    await withPulse(
      { db: deps.db, key: deps.key, log: deps.log },
      `automation:${automation.id}`,
      run,
      ({ status }) => status !== "success" && status !== "waiting",
    );
  } else {
    await run();
  }
}

/**
 * What is left of a run whose wait is over, its automation and its row being
 * as they are now. What fails before it is taken is queued again by the
 * scheduler: nothing of it was done.
 */
async function resumeRun(
  deps: AutomationDeps,
  input: QueuedRun & { resumed: string },
): Promise<void> {
  let taken: Awaited<ReturnType<typeof takeRest>>;
  try {
    taken = await takeRest(deps, input);
  } catch (error) {
    await putBack(deps.db, input.resumed);
    throw error;
  }
  if (taken) await runAutomation(deps, taken.automation, taken.request);
}

/** Leaves the rest of a run to the scheduler's next minute. */
async function putBack(db: Database, runId: string): Promise<void> {
  await db
    .updateTable("automationWaits")
    .set({ queuedAt: null })
    .where("runId", "=", runId)
    .execute();
}

/**
 * Takes the rest of a run, or answers null: stopped, held by the pace, its
 * automation switched off, or its table in the trash. Whoever takes the wait
 * has the run: this, or a person who stops it; so it is taken once the run has
 * its place, before any of its actions, and goes when the run ends.
 */
async function takeRest(
  deps: AutomationDeps,
  input: QueuedRun & { resumed: string },
): Promise<{ automation: AutomationRow; request: RunRequest } | null> {
  const { automationId, resumed: runId } = input;
  const automation = await deps.db
    .selectFrom("automations")
    .selectAll()
    .where("id", "=", automationId)
    .executeTakeFirst();
  const left = await deps.db
    .selectFrom("automationWaits as w")
    .innerJoin("automationRuns as r", "r.id", "w.runId")
    .innerJoin("automations as a", "a.id", "w.automationId")
    .innerJoin("dataTables as t", "t.id", "a.tableId")
    .select(["w.stepId", "w.place", "w.met", "w.resumeAt", "w.keptAt"])
    .select(["w.contextCiphertext", "w.contextNonce"])
    .select(["r.rowId", "r.depth", "r.trigger", "r.triggeredBy"])
    .select(["t.externalKey as key", "t.externalFormerKey as former"])
    .where("w.runId", "=", runId)
    .where("w.automationId", "=", automationId)
    .executeTakeFirst();
  if (!automation || !left) return null;
  if (!automation.enabled) {
    await endWaits(deps.db, { automationId, runId }, "Switched off");
    return null;
  }
  const inTrash = !(await liveTables(deps.db)
    .where("t.id", "=", automation.tableId)
    .executeTakeFirst());
  // Nor is its row found while it has yet to follow its table to another key.
  if (inTrash || left.former) {
    await putBack(deps.db, runId);
    return null;
  }
  const { by, seen, given, deleted, comment, ...kept } = openContext(
    deps,
    left,
  );
  const place = left.place === null ? null : runPlaceSchema.parse(left.place);
  const { rowId, key, depth, trigger, triggeredBy } = left;
  const request = {
    ...(rowId === null ? {} : { rowId, key: key ?? undefined }),
    depth,
    trigger,
    ...(triggeredBy === null ? {} : { triggeredBy }),
    // Started by hand, it goes on as whoever started it, or as no one once
    // they are gone: never as its author instead.
    ...(trigger === "manual" ? { as: triggeredBy ?? ERASED_USER_ID } : {}),
    ...(deleted ? { deleted } : {}),
    ...(comment ? { comment } : {}),
    extra: given,
    resumed: {
      runId,
      by,
      stepId: left.stepId,
      place,
      // Taken up by its starter, what they saw as they asked it.
      seen: place?.seen ?? seen,
      kept,
      met: left.met,
      at: left.resumeAt,
      keptAt: left.keptAt ?? undefined,
    },
  } satisfies RunRequest;
  const startedAt = await takePlace(deps, automation, input, request);
  if (!startedAt) return null;
  const taken = await takeTurn(deps.db, automationId, request);
  if (taken === "later") {
    await putBack(deps.db, runId);
    return null;
  }
  return taken && { automation, request: { ...request, ...taken, startedAt } };
}

/**
 * How long a run is believed to be under way: one that has said nothing for
 * longer has lost its process, or could not say how it ended.
 */
const UNDER_WAY_MS = 60 * 60_000;

/**
 * Says that a run about a row has begun, until its line is written: one that
 * had failed on that row does not go on beside it. Answers what to take away.
 */
async function noteBegun(
  db: Database,
  automationId: string,
  request: Pick<RunRequest, "rowId" | "trigger">,
): Promise<string | undefined> {
  const { rowId = null, trigger } = request;
  const about = aboutRow({ rowId, trigger });
  if (about === null) return undefined;
  const begun = await db
    .insertInto("automationRunsBegun")
    .values({ automationId, rowId: about })
    .returning("id")
    .executeTakeFirstOrThrow();
  return begun.id;
}

/**
 * Takes the wait of a run whose turn has come, or answers null when somebody
 * has. One that had failed goes on "later" while another is under way on its
 * row: that one may be doing the very action it goes on from.
 */
async function takeTurn(
  db: Database,
  automationId: string,
  request: RunRequest & { resumed: NonNullable<RunRequest["resumed"]> },
): Promise<Pick<RunRequest, "begun"> | "later" | null> {
  const { runId, place } = request.resumed;
  const about = aboutRow({
    rowId: request.rowId ?? null,
    trigger: request.trigger,
  });
  return db.transaction().execute(async (tx) => {
    if (place && about !== null) {
      // Two of them whose turns come together: the second finds the first.
      const row = `automation_row:${automationId}:${about}`;
      await sql`select pg_advisory_xact_lock(hashtext(${row}))`.execute(tx);
      const other = await tx
        .selectFrom("automationRunsBegun")
        .select("id")
        .where("automationId", "=", automationId)
        .where("rowId", "=", about)
        .where("begunAt", ">", new Date(Date.now() - UNDER_WAY_MS))
        .limit(1)
        .executeTakeFirst();
      if (other) return "later";
    }
    const taken = await tx
      .updateTable("automationWaits")
      .set({ takenAt: new Date() })
      .where("runId", "=", runId)
      .where("takenAt", "is", null)
      .returning("runId")
      .executeTakeFirst();
    return taken ? { begun: await noteBegun(tx, automationId, request) } : null;
  });
}

/** A run that failed and may go on from there, as far as its automation is asked. */
export type RunLeft = {
  runId: string;
  rowId: string | null;
  trigger: string;
  starterId: string | null;
  /** The action it goes on from, as the screens number them. */
  goesOnAt: string;
  /**
   * The automation has run on its row since, as far as the action this one
   * goes on from, or may do so itself: it would be done twice.
   */
  ranSince: boolean;
};

/** What starts a run about something of its own, which no other run tells. */
const TOLD_APART = ["webhook", "commented", "row_deleted"];

/** The row a run is about, with whatever it holds, or null. */
function aboutRow(run: {
  rowId: string | null;
  trigger: string;
}): string | null {
  return TOLD_APART.includes(run.trigger) ? null : run.rowId;
}

/** What another run did on a row, and when it began to: all of its actions, or those up to one. */
type DoneOn = { at: Date; reached: ActionNumber | null };

/**
 * The runs that count as having done all of their actions on a row: one that
 * held, that waits and does the rest itself, or whose process stopped, which
 * nobody can say did not.
 */
const maybeWhole = (run: string) =>
  sql<boolean>`(${sql.ref(`${run}.status`)} in ('success', 'waiting')
    or ${sql.ref(`${run}.error`)} is not distinct from ${PROCESS_STOPPED})`;

/**
 * What the runs about each of these rows did on it, all of it or what comes up
 * to the last action it did, and when it began to: one that somebody has go on
 * and waits for its turn, as they asked.
 */
async function doneOnRows(
  db: Database,
  automationId: string,
  rowIds: readonly string[],
): Promise<ReadonlyMap<string | null, readonly DoneOn[]>> {
  if (rowIds.length === 0) return new Map();
  const whole = maybeWhole("r");
  const { rows } = await sql<DoneOn & { rowId: string }>`
    select r.row_id as "rowId",
           case when ${whole} then null else r.reached end as "reached",
           max(coalesce(w.resume_at, r.went_on_at, r.started_at)) as "at"
      from automation_runs r
      left join automation_waits w on w.run_id = r.id and w.place is not null
     where r.automation_id = ${automationId}::uuid
       and r.row_id = any(${sqlArray(rowIds, "text")})
       and (${whole} or r.reached is not null)
       and r.trigger <> all(${sqlArray(TOLD_APART, "text")})
     group by 1, 2
  `.execute(db);
  const onRow = new Map<string, DoneOn[]>();
  for (const { rowId, ...done } of rows) {
    onRow.set(rowId, [...(onRow.get(rowId) ?? []), done]);
  }
  return onRow;
}

/**
 * Whether another run did, on the same row, the action a run goes on from,
 * since somebody had this one go on: it waited for its turn, and the row has
 * changed again, or its button was pressed.
 */
async function doneMeanwhile(
  db: Database,
  automationId: string,
  runId: string,
  { place, since }: { place: RunPlace; since: Date },
): Promise<boolean> {
  const first = numbered(firstLeft(place));
  const found = await db
    .selectFrom("automationRuns as r")
    .innerJoin("automationRuns as other", (join) =>
      join
        .onRef("other.automationId", "=", "r.automationId")
        .onRef("other.rowId", "=", "r.rowId")
        .onRef("other.id", "!=", "r.id"),
    )
    .select("other.id")
    .where("r.id", "=", runId)
    .where("r.automationId", "=", automationId)
    .where("r.trigger", "not in", TOLD_APART)
    .where("other.trigger", "not in", TOLD_APART)
    .where("other.notedAt", ">", since)
    .where((eb) =>
      eb.or([maybeWhole("other"), sql<boolean>`other.reached >= ${first}`]),
    )
    .limit(1)
    .executeTakeFirst();
  return found !== undefined;
}

/**
 * The moment somebody asks what an automation's runs have left. A run whose
 * line is being written then is waited for, and is read; one written after is
 * noted after (`logRun`), and is found once their turn comes.
 */
export async function askedNow(
  db: Database,
  automationId: string,
): Promise<Date> {
  const { rows } = await sql<{ at: Date }>`
    with held as materialized (
      select id from automations
       where id = ${automationId}::uuid for no key update
    )
    select clock_timestamp() as "at" from held
  `.execute(db);
  const [asked] = rows;
  if (!asked) throw new AppError("no_row");
  return asked.at;
}

/** The runs of an automation that failed and may go on, as it is now. */
export async function runsLeft(
  db: Database,
  automation: RunnableAutomation & { enabled: boolean },
): Promise<RunLeft[]> {
  const parsed = automation.enabled && parseStored(automation);
  if (!parsed) return [];
  const { trigger: starts, actions } = parsed;
  const kept = await db
    .selectFrom("automationRests as k")
    .innerJoin("automationRuns as r", "r.id", "k.runId")
    .select(["k.runId", "k.place", "r.rowId", "r.trigger"])
    .select("r.triggeredBy as starterId")
    .select((eb) => eb.fn.coalesce("r.wentOnAt", "r.startedAt").as("beganAt"))
    .where("k.automationId", "=", automation.id)
    .where("r.status", "=", "failed")
    .orderBy("k.keptAt")
    .execute();
  const stands = placesStanding(actions);
  const left = kept.flatMap(({ place: stored, ...run }) => {
    const place = runPlaceSchema.parse(stored);
    // What its steps gave was for the author of then: nobody else is handed it.
    const theirs =
      !place.heldFor ||
      run.trigger === "manual" ||
      place.heldFor === automation.createdBy;
    // What it was about is read again as its trigger says: another cannot.
    const told =
      !TOLD_APART.includes(run.trigger) || run.trigger === starts.type;
    return theirs && told && stands(place) ? [{ ...run, place }] : [];
  });
  const rowIds = left.map(aboutRow).filter((id) => id !== null);
  const done = await doneOnRows(db, automation.id, [...new Set(rowIds)]);
  // Of those on one row, the last does what is left.
  const last = new Map<string | null, Date>();
  for (const run of left) {
    const before = last.get(run.rowId);
    if (aboutRow(run) !== null && (!before || before < run.beganAt)) {
      last.set(run.rowId, run.beganAt);
    }
  }
  return left.map(({ place, beganAt, ...run }) => {
    const first = firstLeft(place);
    const later = [
      last.get(run.rowId),
      ...(done.get(run.rowId) ?? [])
        .filter(({ reached }) => !reached || atLeast(reached, first))
        .map(({ at }) => at),
    ];
    const ranSince =
      aboutRow(run) !== null && later.some((at) => at && at > beganAt);
    return { ...run, goesOnAt: placeNamed(place), ranSince };
  });
}

/** What is kept of a run, whether it waits or may be taken up again. */
const KEPT_OF_A_RUN = sql.raw(
  "run_id, automation_id, place, context_ciphertext, context_nonce, kept_at",
);

/**
 * Has runs that failed go on from where they stopped (ADR 0286), in the queue,
 * at their automation's pace, and as whom they acted: each is again a run that
 * waits, for its turn alone. Answers how many: one that somebody else has just
 * taken up is not among them.
 */
export async function takeUpRuns(
  db: Database,
  automation: RunnableAutomation,
  runIds: readonly string[],
  /** Who asks for it, and when they did (`askedNow`). */
  asked: { by: string; at: Date },
): Promise<number> {
  const actions = parseStored(automation)?.actions;
  if (!actions || runIds.length === 0) return 0;
  const { id: automationId } = automation;
  const seen = JSON.stringify({ seen: actionsSeen(actions) });
  return db.transaction().execute(async (tx) => {
    // What each keeps is moved where it is: together it may be large.
    const { rows } = await sql<{ id: string }>`
      with taken as (
        delete from automation_rests
         where automation_id = ${automationId}::uuid
           and run_id = any(${sqlArray(runIds, "uuid")})
        returning ${KEPT_OF_A_RUN}
      ), waits as (
        insert into automation_waits (${KEPT_OF_A_RUN}, resume_at, queued_at)
        select run_id, automation_id, place || ${seen}::jsonb,
               context_ciphertext, context_nonce, kept_at,
               ${asked.at}::timestamptz, now()
          from taken
      )
      update automation_runs as r
         set status = 'waiting', error = null, finished_at = null,
             taken_up_by = ${asked.by}::uuid
        from taken
       where r.id = taken.run_id
      returning r.id
    `.execute(tx);
    await addJobs(
      tx,
      rows.map(({ id }) => ({
        task: runTask(actions),
        payload: { automationId, resumed: id } satisfies QueuedRun,
      })),
    );
    return rows.length;
  });
}

/**
 * Ends runs that wait, saying why: one, or all those of an automation. One
 * whose rest has begun is no longer there to end. One that had failed, and
 * waited for its turn to go on, may be asked for again. Answers how many ended.
 */
export async function endWaits(
  db: Database,
  { automationId, runId }: { automationId: string; runId?: string | undefined },
  why: "Stopped by hand" | "Switched off",
): Promise<number> {
  const only = runId === undefined ? sql`` : sql`and run_id = ${runId}::uuid`;
  return db.transaction().execute(async (tx) => {
    const { rows } = await sql`
    with gone as (
      delete from automation_waits
       where automation_id = ${automationId}::uuid and taken_at is null ${only}
      returning ${KEPT_OF_A_RUN}
    ), kept as (
      insert into automation_rests (${KEPT_OF_A_RUN})
      select ${KEPT_OF_A_RUN} from gone where place is not null
    )
    update automation_runs as r
       set status = case when gone.place is null then 'skipped' else 'failed' end::automation_run_status,
           error = ${why}, finished_at = now()
      from gone
     where r.id = gone.run_id
    returning r.id
  `.execute(tx);
    // With those that failed since, they may be too many.
    await dropOldestRests(tx, automationId);
    return rows.length;
  });
}

/** How many runs of an automation wait, counted no further than their ceiling. */
export async function countWaiting(
  db: Database,
  automationId: string,
): Promise<number> {
  const { count } = await db
    .selectFrom((eb) =>
      eb
        .selectFrom("automationWaits")
        .select("runId")
        .where("automationId", "=", automationId)
        .where("takenAt", "is", null)
        .limit(MAX_WAITING_RUNS)
        .as("w"),
    )
    .select((eb) => eb.fn.countAll<string>().as("count"))
    .executeTakeFirstOrThrow();
  return Number(count);
}

/** A run that waits for its row to meet a condition. */
type Waiting = {
  runId: string;
  /** Null for one that had failed, and waits for its turn alone. */
  stepId: string | null;
  rowId: string | null;
  /** Whom the rest of it acts as. */
  by: string | null;
};

/** The waits of an automation that a condition may end, each by its name. */
function conditionsAwaited(
  actions: readonly AutomationAction[],
): ReadonlyMap<string, FilterGroup> {
  return new Map(
    waitsIn(actions).flatMap(({ id, until }) =>
      until ? [[id, until] as const] : [],
    ),
  );
}

/** The runs that wait and whose condition was not met yet, each as it will act. */
function waitingRuns(db: Database) {
  return db
    .selectFrom("automationWaits as w")
    .innerJoin("automationRuns as r", "r.id", "w.runId")
    .innerJoin("automations as a", "a.id", "w.automationId")
    .select(["w.runId", "w.stepId", "w.rowId", "w.automationId"])
    .select(
      sql<string | null>`case when r.trigger = 'manual' then r.triggered_by
        else a.created_by end`.as("by"),
    )
    .where("w.takenAt", "is", null)
    .where("w.met", "=", false);
}

/** Ends the waits of the automations of a row that has just changed. */
async function wakeByRow(
  deps: AutomationDeps,
  listening: readonly Listening[],
  rowId: string,
): Promise<void> {
  const awaiting = listening.filter(
    ({ parsed }) => conditionsAwaited(parsed.actions).size > 0,
  );
  if (awaiting.length === 0) return;
  const waits = await waitingRuns(deps.db)
    .where("w.rowId", "=", rowId)
    .where(
      "w.automationId",
      "in",
      awaiting.map(({ automation }) => automation.id),
    )
    .execute();
  for (const { automation } of awaiting) {
    await wakeMet(
      deps,
      automation,
      waits.filter((wait) => wait.automationId === automation.id),
    );
  }
}

/**
 * Queues the rest of those of these runs whose row meets now what they wait
 * for, read with the rights of whom each will act as. One already in the queue
 * for its last moment is left there. What cannot be read is left to the next
 * look, and to the end of its wait: answers whether all was read.
 */
async function wakeMet(
  deps: AutomationDeps,
  automation: RunnableAutomation,
  waits: readonly Waiting[],
): Promise<boolean> {
  const parsed = parseStored(automation);
  if (!parsed) return true;
  let read = true;
  const awaited = conditionsAwaited(parsed.actions);
  // Those of one wait that act as one person are read together.
  const together = new Map<string, Waiting[]>();
  for (const wait of waits) {
    const key = `${wait.stepId} ${String(wait.by)}`;
    const some = together.get(key);
    if (some) some.push(wait);
    else together.set(key, [wait]);
  }
  for (const some of together.values()) {
    const stepId = some[0]?.stepId ?? "";
    const condition = awaited.get(stepId);
    const by = some[0]?.by;
    const rowIds = [
      ...new Set(some.flatMap(({ rowId }) => (rowId === null ? [] : [rowId]))),
    ];
    if (!condition || !by || rowIds.length === 0) continue;
    try {
      const met = new Set(
        await rowsMeeting(
          deps,
          { createdBy: by, tableId: automation.tableId, ...parsed },
          condition,
          rowIds,
        ),
      );
      await queueMet(
        deps,
        { automationId: automation.id, actions: parsed.actions, stepId },
        some.flatMap(({ runId, rowId }) =>
          rowId !== null && met.has(rowId) ? [runId] : [],
        ),
      );
    } catch (error) {
      deps.log(error, "a condition a run waits for not read");
      read = false;
    }
  }
  return read;
}

/** Notes that these runs wait no more, and queues what is left of them, once. */
async function queueMet(
  deps: AutomationDeps,
  {
    automationId,
    actions,
    stepId,
  }: {
    automationId: string;
    actions: readonly AutomationAction[];
    /** The wait whose condition was read: a run may be at the next one since. */
    stepId: string;
  },
  runIds: readonly string[],
): Promise<void> {
  if (runIds.length === 0) return;
  const now = deps.clock?.() ?? new Date();
  await deps.db.transaction().execute(async (tx) => {
    const waits = await tx
      .selectFrom("automationWaits")
      .select(["runId", "queuedAt"])
      .where("runId", "in", runIds)
      .where("stepId", "=", stepId)
      .where("takenAt", "is", null)
      .where("met", "=", false)
      .orderBy("runId")
      .forUpdate()
      .execute();
    if (waits.length === 0) return;
    await tx
      .updateTable("automationWaits")
      .set({
        met: true,
        resumeAt: sql`least(resume_at, ${now})`,
        queuedAt: sql`coalesce(queued_at, ${now})`,
      })
      .where(
        "runId",
        "in",
        waits.map(({ runId }) => runId),
      )
      .execute();
    await addJobs(
      tx,
      waits.flatMap(({ runId, queuedAt }) =>
        queuedAt === null
          ? [
              {
                task: runTask(actions),
                payload: { automationId, resumed: runId } satisfies QueuedRun,
              },
            ]
          : [],
      ),
    );
  });
}

/**
 * How long a condition a run waits for goes unread when its row does not
 * change: a day that comes, a row of another table, or a client's own write
 * may meet it too.
 */
const LOOK_AGAIN_MS = 15 * 60_000;
/** How many runs are looked at together. */
const WAITS_LOOKED_AT = 500;

/** Has the rows that runs wait for in a table looked at within a minute: an import names none of those it wrote. */
async function lookSoon(db: Database, tableId: string): Promise<void> {
  await db
    .updateTable("automationWaits")
    .set({ lookedAt: new Date(0) })
    .where("rowId", "is not", null)
    .where("queuedAt", "is", null)
    .where("automationId", "in", (eb) =>
      eb.selectFrom("automations").select("id").where("tableId", "=", tableId),
    )
    .execute();
}

/** Reads again the conditions that runs wait for, those unread the longest first. */
export async function lookAtWaits(deps: AutomationDeps): Promise<void> {
  const now = deps.clock?.() ?? new Date();
  const before = new Date(now.getTime() - LOOK_AGAIN_MS);
  const list = await deps.db
    .selectFrom("automations as a")
    .selectAll("a")
    .where("a.enabled", "=", true)
    .where("a.tableId", "in", liveTables(deps.db))
    .where(
      sql<boolean>`jsonb_path_exists(a.actions, '$[*] ? (@.type == "wait").until')`,
    )
    .execute();
  for (const { automation, parsed } of await notHeld(deps, list, "looking")) {
    const stepIds = [...conditionsAwaited(parsed.actions).keys()];
    let looked: number;
    do {
      // Noted first: a condition that cannot be read waits for its turn too.
      const claimed = await deps.db
        .updateTable("automationWaits")
        .set({ lookedAt: now })
        .where("runId", "in", (eb) =>
          eb
            .selectFrom("automationWaits")
            .select("runId")
            .where("automationId", "=", automation.id)
            .where("stepId", "in", stepIds)
            .where("lookedAt", "<=", before)
            .where("queuedAt", "is", null)
            .orderBy("lookedAt")
            .limit(WAITS_LOOKED_AT)
            .forUpdate()
            .skipLocked(),
        )
        .returning("runId")
        .execute();
      looked = claimed.length;
      if (looked > 0) {
        const waits = await waitingRuns(deps.db)
          .where(
            "w.runId",
            "in",
            claimed.map(({ runId }) => runId),
          )
          .execute();
        // A table that cannot be read now is not asked for the others' rows.
        if (!(await wakeMet(deps, automation, waits))) break;
      }
    } while (looked === WAITS_LOOKED_AT);
  }
}

/**
 * What a figure reads now, for an automation that is saved or switched on: it
 * starts when the figure passes its value from then on. Null for one that
 * watches none, or that is off.
 */
async function figureNow(
  db: Database,
  of: {
    enabled: boolean;
    createdBy: string;
    tableId: string;
    trigger: AutomationTrigger;
    actions: readonly AutomationAction[];
  },
  trigger: FigureTrigger | null,
): Promise<FigureRead | null> {
  if (!trigger || !of.enabled) return null;
  const engine = await conditionEngine(db, of);
  if (!engine) throw new AppError("access_denied");
  return readFigure(db, engine, trigger, {
    me: of.createdBy,
    timeZone: await zoneOf(db, trigger),
  });
}

/**
 * Reads the figures automations watch, those due the longest first, and starts
 * the automation of each that has passed its value since it was last read (ADR
 * 0305). One after another, for a minute: a client's database slow to answer
 * holds one worker, and what it kept waiting comes first the next time.
 */
export async function lookAtFigures(deps: AutomationDeps): Promise<void> {
  const time = () => deps.clock?.() ?? new Date();
  const now = time();
  const list = await deps.db
    .selectFrom("automations as a")
    .leftJoin("automationFigures as f", "f.automationId", "a.id")
    .selectAll("a")
    .where("a.enabled", "=", true)
    .where("a.tableId", "in", liveTables(deps.db))
    .where(sql<boolean>`a.trigger ->> 'type' = 'figure_passes'`)
    .where((eb) =>
      eb.or([eb("f.lookAt", "is", null), eb("f.lookAt", "<=", now)]),
    )
    .orderBy("f.lookAt")
    .execute();
  for (const { automation, parsed } of await notHeld(deps, list, "looking")) {
    const { trigger, actions } = parsed;
    if (trigger.type !== "figure_passes" || !automation.createdBy) continue;
    const began = time();
    if (began.getTime() - now.getTime() >= LOOK_MS) return;
    if (!(await takeLook(deps.db, automation.id, began))) continue;
    let read: FigureRead | null = null;
    try {
      read = await figureNow(
        deps.db,
        { ...automation, trigger, actions, createdBy: automation.createdBy },
        trigger,
      );
    } catch (error) {
      deps.log(error, "a figure an automation watches could not be read");
    }
    const ended = time();
    await deps.db.transaction().execute(async (tx) => {
      // Saved or switched off as it was read, it is another's figure.
      const current = await tx
        .selectFrom("automations")
        .select(["enabled", "updatedAt"])
        .where("id", "=", automation.id)
        .forUpdate()
        .executeTakeFirst();
      if (
        !current?.enabled ||
        current.updatedAt.getTime() !== automation.updatedAt.getTime()
      ) {
        // What it reads now is not known: not in a quarter of an hour.
        await lookAgain(tx, automation.id, ended);
        return;
      }
      const run = {
        automationId: automation.id,
        watched: { by: automation.createdBy, trigger },
      } satisfies QueuedRun;
      if (!read) {
        if (await noteMissed(tx, automation.id, ended)) {
          await addJob(tx, TASKS.automationRun, { ...run, unread: true });
        }
      } else if (await noteFigure(tx, automation.id, read, ended)) {
        await addJob(tx, runTask(automation.actions), {
          ...run,
          values: { [FIGURE_KEY]: read.text },
        });
      }
    });
  }
}

/** How many waits one transaction claims. */
const WAITS_CLAIMED = 100;
/** How far ahead waits are claimed: to the next time the scheduler looks. */
const WAITS_AHEAD_MS = 60_000;

/**
 * Queues the rest of every run whose wait is over before the scheduler looks
 * again, each for its own moment, the longest over first. The wait stays until
 * the run has its place, so that it can be stopped until then.
 */
export async function queueOverWaits(deps: AutomationDeps): Promise<void> {
  const now = deps.clock?.() ?? new Date();
  const ahead = new Date(now.getTime() + WAITS_AHEAD_MS);
  let claimed: number;
  do {
    claimed = await deps.db.transaction().execute(async (tx) => {
      const over = await tx
        .selectFrom("automationWaits as w")
        .innerJoin("automations as a", "a.id", "w.automationId")
        .select(["w.runId", "w.automationId", "w.resumeAt", "a.actions"])
        .where("w.queuedAt", "is", null)
        .where("w.resumeAt", "<=", ahead)
        // Those of a table in the trash wait for it to come back.
        .where("a.tableId", "in", liveTables(tx))
        .orderBy("w.resumeAt")
        .limit(WAITS_CLAIMED)
        .forUpdate("w")
        .skipLocked()
        .execute();
      if (over.length === 0) return 0;
      await tx
        .updateTable("automationWaits")
        .set({ queuedAt: now })
        .where(
          "runId",
          "in",
          over.map((wait) => wait.runId),
        )
        .execute();
      await addJobs(
        tx,
        over.map(({ automationId, runId, resumeAt, actions }) => ({
          task: runTask(actions),
          payload: { automationId, resumed: runId } satisfies QueuedRun,
          runAt: resumeAt,
        })),
      );
      return over.length;
    });
  } while (claimed === WAITS_CLAIMED);
}

type QueuedRun = {
  automationId: string;
  event?: RowEvent;
  /** The row another automation calls it about, and how deep that is. */
  called?: z.infer<typeof calledSchema>;
  values?: Record<string, string>;
  /** Whose reading of which figure starts it. */
  watched?: { by: string | null; trigger: AutomationTrigger };
  /** The figure it watches has not been read for long: its history says so. */
  unread?: true;
  /** The run it goes on with, whose wait is over. */
  resumed?: string;
  /** When the run was first asked for: set once it has had to wait. */
  queuedAt?: string;
};

/**
 * A run's place in its automation's limit (ADR 0115), taken before any of
 * its actions: to wait is never to do anything twice. Answers when it
 * started, or null when it now waits in the queue or was dropped.
 */
async function takePlace(
  deps: AutomationDeps,
  automation: AutomationRow,
  input: QueuedRun,
  context: Parameters<typeof runAutomation>[2],
): Promise<Date | null> {
  const at = deps.clock?.();
  const now = at ?? new Date();
  const pace = paceIn((await readGateSettings(deps.db)).limits);
  const queuedAt = input.queuedAt ?? now.toISOString();
  const again = { ...input, queuedAt };
  if (input.queuedAt === undefined) {
    const given = await deps.db.transaction().execute(async (tx) => {
      const minute = await reserveMinute(tx, automation.id, pace, at);
      if (minute && !minute.due) {
        await addJob(tx, runTask(automation.actions), again, {
          runAt: minute.runAt,
          // Actions send mail and call URLs: a run is never repeated.
        });
      }
      return minute;
    });
    if (!given) {
      await dropRun(deps, automation, context, at, pace);
      return null;
    }
    if (!given.due) {
      automationRunPaced("delayed");
      return null;
    }
  } else if (
    now.getTime() - new Date(input.queuedAt).getTime() >=
    pace.maxDelayMinutes * 60_000
  ) {
    await dropRun(deps, automation, context, at, pace);
    return null;
  }
  // While its table's rows have yet to follow it to another key, none is
  // found: it waits for them.
  const held = await keyHeld(deps.db, automation.tableId);
  const started = !held && (await startRun(deps.db, automation.id, pace, at));
  if (started) return started;
  // This minute went to runs that came late to theirs: the next one.
  await addJob(deps.db, runTask(automation.actions), again, {
    runAt: await nextMinute(deps.db, at),
  });
  automationRunPaced("delayed");
  return null;
}

/**
 * Logs a run that waited longer than Administration allows, and tells its
 * author, once a day at most, how long that was: an hour to a week.
 */
async function dropRun(
  deps: AutomationDeps,
  automation: AutomationRow,
  context: Parameters<typeof runAutomation>[2],
  at: Date | undefined,
  pace: Pace,
): Promise<void> {
  automationRunPaced("dropped");
  await runAutomation(deps, automation, { ...context, dropped: true });
  if (!(await firstDropToTell(deps.db, automation.id, at))) return;
  deps.log(null, "automation runs dropped past their longest wait");
  try {
    await tell(deps, automation, automation.createdBy, {
      code: "runs_dropped",
      waitMinutes: String(pace.maxDelayMinutes),
    });
  } catch (error) {
    deps.log(error, "dropped automation runs notice failed");
  }
}

/** What an event does to its row that a condition may tell. */
const ROW_CHANGES: ReadonlySet<string> = new Set([
  "insert",
  "update",
  "status",
]);
/** And the events that may move a figure of its table. */
const MOVES_FIGURES: ReadonlySet<string> = new Set([...ROW_CHANGES, "delete"]);

type Listening = {
  automation: AutomationRow;
  parsed: NonNullable<ReturnType<typeof parseStored>>;
};

/**
 * These automations as they are stored, without those held by a field they
 * name that went: nothing they read now says what they would have read, so
 * their rows inside a filter stay as they were, and the read that would refuse
 * the field never stops the others.
 */
async function notHeld(
  deps: AutomationDeps,
  list: readonly AutomationRow[],
  /** One held is counted when an event would have started it, not at each look. */
  why: "event" | "looking" = "event",
): Promise<Listening[]> {
  const read = list.flatMap((automation) => {
    const parsed = parseStored(automation);
    return parsed ? [{ automation, parsed }] : [];
  });
  const named = ({ automation, parsed }: Listening) => ({
    tableId: automation.tableId,
    ...parsed,
  });
  const fields = await tableFields(
    deps.db,
    read.flatMap((one) => automationTables(named(one))),
  );
  return read.filter((one) => {
    const gone = held(automationFieldsGone(named(one), fields));
    if (gone && why === "event") heldBack(deps, one.automation);
    return !gone;
  });
}

/** The enabled automations of the event's table that it triggers. */
async function matchAutomations(
  deps: AutomationDeps,
  tx: AuditTx,
  listening: readonly Listening[],
  event: RowEvent & { rowId: string },
  formulas: FormulasChanged,
): Promise<string[]> {
  const fired: string[] = [];
  const putBack = rowPutBack(event);
  const created = event.event === "insert" && !putBack;
  for (const { automation, parsed } of listening) {
    // An automation never reacts to its own writes.
    if (event.source === `automation:${automation.id}`) continue;
    const trigger = parsed.trigger;
    let fire = false;
    switch (trigger.type) {
      case "row_created":
        fire = created;
        break;
      case "row_updated":
        fire =
          (created && trigger.created === true) ||
          (event.event === "update" &&
            (touchesWatched(trigger.columns, event.columns) ||
              (await formulaAsAwaited(
                deps,
                automation,
                trigger.columns,
                parsed.actions,
                event.rowId,
                formulas,
              ))));
        break;
      case "value_changed":
        fire =
          event.event === "update" &&
          touchesWatched([trigger.column], event.columns) &&
          (await changedAsAwaited(
            deps,
            automation,
            trigger,
            parsed.actions,
            event,
          ));
        break;
      case "form_submitted": {
        const answer = trigger.completes ? "update" : "insert";
        if (event.event !== answer || !event.source?.startsWith("form:")) {
          break;
        }
        if (!trigger.viewId && !trigger.completes) {
          fire = true;
          break;
        }
        const share = await deps.db
          .selectFrom("delegatedAccesses as a")
          .innerJoin("views as v", "v.id", "a.viewId")
          .select(["a.viewId", "a.recordId", "v.tableId"])
          .where("a.kind", "=", "link")
          .where("a.id", "=", event.source.slice("form:".length))
          .executeTakeFirst();
        fire =
          share !== undefined &&
          (!trigger.viewId || share.viewId === trigger.viewId) &&
          // The row it was asked of, not one its answer links to.
          (!trigger.completes ||
            (share.recordId === event.rowId &&
              share.tableId === event.tableId));
        break;
      }
      case "enters_filter": {
        if (event.event === "delete") {
          await tx
            .deleteFrom("automationMatches")
            .where("automationId", "=", automation.id)
            .where("rowId", "=", event.rowId)
            .execute();
          break;
        }
        if (!ROW_CHANGES.has(event.event)) break;
        const inside = await rowMatches(
          deps,
          automation,
          trigger,
          parsed.actions,
          event.rowId,
        );
        if (!inside) {
          await tx
            .deleteFrom("automationMatches")
            .where("automationId", "=", automation.id)
            .where("rowId", "=", event.rowId)
            .execute();
          break;
        }
        const added = await tx
          .insertInto("automationMatches")
          .values({ automationId: automation.id, rowId: event.rowId })
          .onConflict((conflict) => conflict.doNothing())
          .returning("rowId")
          .execute();
        fire = added.length > 0 && !putBack;
        break;
      }
      case "row_deleted":
        fire = event.event === "delete";
        break;
      case "commented":
        fire =
          event.event === commentEvent(trigger) &&
          (await commentAsAwaited(deps, automation, parsed.actions, event));
        break;
      case "step_taken": {
        if (event.event !== "status" || !event.status) break;
        if (!trigger.transition) {
          fire = true;
          break;
        }
        const { from, to } = event.status;
        const circuit = await loadTableCircuit(deps.db, event.tableId);
        fire = circuit.transitions.some(
          (step) =>
            step.key === trigger.transition &&
            step.fromStateKey === from &&
            step.toStateKey === to,
        );
        break;
      }
      case "figure_passes":
      case "schedule":
      case "button":
      case "webhook":
      case "called":
        break;
    }
    if (fire) fired.push(automation.id);
  }
  return fired;
}

/** How many due schedules one transaction claims. */
const SCHEDULES_CLAIMED = 20;

/**
 * Queues the runs of every scheduled automation that is due, the longest
 * awaited first: the hour many of them share is no queue of its own.
 */
export async function runDueSchedules(deps: AutomationDeps): Promise<number> {
  let queued = 0;
  for (;;) {
    const claimed = await claimSchedules(deps);
    queued += claimed;
    if (claimed < SCHEDULES_CLAIMED) return queued;
  }
}

/** The tables that are out of the trash, as their base is. */
function liveTables(db: Database | AuditTx) {
  return db
    .selectFrom("dataTables as t")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .select("t.id")
    .where(liveTable("t"))
    .where(liveBase("b"));
}

/**
 * Queues the runs of some scheduled automations that are due. Each is claimed
 * by moving its next run, and its run is queued in the same transaction:
 * a process that stops after the claim leaves the run in the queue, which
 * runs it or says it stopped (ADR 0170), and the run beats as every
 * queued run does.
 */
async function claimSchedules(deps: AutomationDeps): Promise<number> {
  const due = await deps.db.transaction().execute(async (tx) => {
    const rows = await tx
      .selectFrom("automations")
      .selectAll()
      .where("enabled", "=", true)
      .where("nextRunAt", "is not", null)
      .where("nextRunAt", "<=", new Date())
      // Schedules of a table in the trash wait for it to come back.
      .where("tableId", "in", liveTables(tx))
      .orderBy("nextRunAt")
      .limit(SCHEDULES_CLAIMED)
      .forUpdate()
      .skipLocked()
      .execute();
    for (const row of rows) {
      const parsed = parseStored(row);
      await tx
        .updateTable("automations")
        .set({
          nextRunAt:
            parsed?.trigger.type === "schedule"
              ? nextScheduleRun(parsed.trigger, new Date())
              : null,
        })
        .where("id", "=", row.id)
        .execute();
      await addJob(
        tx,
        runTask(row.actions),
        { automationId: row.id },
        // Actions send mail and call URLs: a run is never repeated.
      );
    }
    return rows;
  });
  return due.length;
}

/** A button pressed on a row, by whom, and the zone its days are in. */
type ButtonPress = {
  userId: string;
  table: TableRow;
  rowId: string;
  column: string;
  timeZone?: string | undefined;
  /** Whether they read all of the base: told what any script of it wrote. */
  readsWhole: boolean;
};

/**
 * What became of one automation behind the button. `running`: the row's button
 * had just been pressed. `paced`: this minute's runs are all taken, and none of
 * the button's automations started.
 */
type PressResult = Omit<RunOutcome, "status"> & {
  status: RunStatus | "running" | "paced";
};

/**
 * Runs the automations behind a button cell. The clicking user must be
 * able to write the table; each automation still acts as its creator. The
 * row meets the button's condition when the press is taken: what a first
 * automation writes does not stop the second. Whatever it throws, it throws
 * before the first of them runs: past that, a fault is its automation's.
 */
export async function pressButton(
  deps: AutomationDeps,
  press: ButtonPress,
): Promise<PressResult[]> {
  const list = await deps.db
    .selectFrom("automations")
    .selectAll()
    .where("tableId", "=", press.table.id)
    .where("enabled", "=", true)
    .execute();
  const linked = list.filter((automation) => {
    const parsed = parseStored(automation);
    return (
      parsed?.trigger.type === "button" &&
      parsed.trigger.column === press.column
    );
  });
  if (linked.length === 0) throw new AppError("button_unused");
  const release = await takePress(deps.db, press);
  if (!release) return linked.map(() => ({ status: "running" }));
  const places = await placesOf(deps, linked).catch(async (error: unknown) => {
    await release();
    throw error;
  });
  if (!places) {
    await release();
    return linked.map(() => ({ status: "paced", error: "Rate limit" }));
  }
  const results: PressResult[] = [];
  for (const { automation, startedAt } of places) {
    results.push(
      await executeRun(deps, automation, {
        rowId: press.rowId,
        depth: 0,
        trigger: "button",
        triggeredBy: press.userId,
        startedAt,
      }).then(
        (run) => {
          const told = { ...run, error: run.error ?? null };
          // Its scripts read as its author: they quote only what that one reads.
          const theirs = automation.createdBy === press.userId;
          return outcomeOf(
            press.readsWhole || theirs ? told : withoutScriptWords(told),
          );
        },
        (error: unknown) => {
          deps.log(error, "a button's automation failed");
          return { status: "failed" as const, error: stepError(error) };
        },
      ),
    );
  }
  return results;
}

/**
 * A place for each of these automations in its limit of runs a minute, or null
 * when one has none left. All are taken before the first one acts: a press
 * stopped half way could not be made again without doing its first half twice.
 */
async function placesOf(
  deps: AutomationDeps,
  automations: readonly AutomationRow[],
): Promise<Array<{ automation: AutomationRow; startedAt: Date }> | null> {
  const pace = paceIn((await readGateSettings(deps.db)).limits);
  const places: Array<{ automation: AutomationRow; startedAt: Date }> = [];
  for (const automation of automations) {
    const at = deps.clock?.();
    const startedAt = await startRun(deps.db, automation.id, pace, at);
    if (!startedAt) return null;
    places.push({ automation, startedAt });
  }
  return places;
}

/**
 * Takes a press for all the automations behind the button, or says that one
 * is running: one a row every two seconds, so a double click runs once. A row
 * that does not meet the condition is refused (`button_inactive`) before the
 * press is taken, so that whoever may not press never holds back whoever may,
 * and once more after: another press may have changed the row in between.
 * Gives the way to let the press go when nothing was run; null when not taken.
 */
async function takePress(
  db: Database,
  press: ButtonPress,
): Promise<(() => Promise<void>) | null> {
  const lock = {
    key: `button:${press.table.id}:${press.column}:${press.rowId}`,
    owner: randomUUID(),
  };
  const { engine } = await loadEngine(db, press.table.id, () => true);
  const pressed = engine.table.columns.find(
    (column) => column.name === press.column,
  );
  const timeZone =
    press.timeZone ?? (await readGateSettings(db)).defaultTimeZone;
  const isMet = () =>
    buttonActs(db, engine, pressed?.config.button?.when, {
      rowId: press.rowId,
      me: press.userId,
      timeZone,
    });
  if (!(await isMet())) {
    // The second of a double click finds the row as the first one left it.
    if (await isLocked(db, lock.key)) return null;
    throw new AppError("button_inactive");
  }
  if (!(await acquireLock(db, { ...lock, ttlSeconds: 2 }))) return null;
  const release = async () => {
    await releaseLock(db, lock);
  };
  const met = await isMet().catch(async (error: unknown) => {
    await release();
    throw error;
  });
  if (met) return release;
  await release();
  throw new AppError("button_inactive");
}

/** Deletes the runs that ended too long ago: one that waits has not ended. */
export async function purgeRuns(db: Database): Promise<void> {
  await endLostRests(db);
  await db
    .deleteFrom("automationRests")
    .where("keptAt", "<", new Date(Date.now() - REST_DAYS * 24 * 60 * 60_000))
    .execute();
  const before = new Date(Date.now() - RUN_RETENTION_DAYS * 24 * 60 * 60_000);
  await db
    .deleteFrom("automationRuns")
    .where("startedAt", "<", before)
    .where("status", "<>", "waiting")
    .where((eb) =>
      eb.or([eb("finishedAt", "is", null), eb("finishedAt", "<", before)]),
    )
    .execute();
  // Their process stopped, or the database left as they were about to end.
  await db
    .deleteFrom("automationRunsBegun")
    .where("begunAt", "<", new Date(Date.now() - REST_LOST_MS))
    .execute();
}

/** How long the rest of a run may take before it is said to have stopped. */
const REST_LOST_MS = 24 * 60 * 60_000;

/**
 * Ends the runs whose rest was taken long ago and never said how it ended:
 * the database left as it was about to.
 */
async function endLostRests(db: Database): Promise<void> {
  await db
    .with("lost", (cte) =>
      cte
        .deleteFrom("automationWaits")
        .where("takenAt", "<", new Date(Date.now() - REST_LOST_MS))
        .returning(["runId", "takenAt"]),
    )
    .updateTable("automationRuns as r")
    .from("lost")
    .set({
      status: "failed",
      error: PROCESS_STOPPED,
      finishedAt: new Date(),
      notedAt: sql<Date>`clock_timestamp()`,
      wentOnAt: sql<Date>`lost.taken_at`,
    })
    .whereRef("r.id", "=", "lost.runId")
    .where("r.status", "=", "waiting")
    .execute();
}
