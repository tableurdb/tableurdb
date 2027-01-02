import type { KeyRing } from "./auth/key-ring.js";
import { randomUUID } from "node:crypto";
import {
  AppError,
  ceilingOf,
  effectiveTableRole,
  type EngineCatalog,
  type FilterGroup,
  filterColumnNames,
  filterGroupSchema,
  OUTBOUND_FAILURES,
  type RowEvent,
  stepBetween,
  touchesWatched,
  webhookTargetFits,
  takingOut,
} from "@tableurdb/core";
import { granted } from "./access/declaration.js";
import type { Database, DeliveryRow, NewRow, WebhookRow } from "@tableurdb/db";
import { sql as sqlTag } from "kysely";
import { reachOf } from "./auth/access.js";
import { AUTHOR_NEEDS, authorsGoneOn } from "./authors-gone.js";
import { hiddenFrom, readerEngine } from "./data/acl.js";
import { loadTableCircuit } from "./data/status-circuits.js";
import { withAudit } from "./data/audit-context.js";
import { decryptSecret, encryptSecret } from "./auth/crypto.js";
import { loadEngine } from "./data/engine.js";
import { assertStoredFilter } from "./data/stored-filter.js";
import { webhookFilterRefusedCounted } from "./observability.js";
import { hiddenInPast, readPage, type RowRecord } from "./data/rows.js";
import {
  type FormulasChanged,
  formulasChanged,
  tellsOf,
  toldTo,
} from "./data/watched-formulas.js";
import { readMailVoice } from "./settings.js";
import { sendMail, type SmtpConfig } from "./mail.js";
import {
  askedWait,
  assertOutboundTarget,
  HttpRefused,
  newSigningSecret,
  outboundFailureText,
  postOutbound,
  signedHeaders,
} from "./outbound/index.js";
import {
  addDeliveries,
  deliveriesLeft,
  givenUp,
  noteDelivery,
  wakeDeliveries,
  type AttemptOutcome,
  type Destination,
} from "./outbound/deliveries.js";
import { commentTold } from "./services/row-comments.js";
import { findLiveTable } from "./services/rows.js";
import { holdKey } from "./sources/row-key.js";
import { signingSecrets } from "./webhook-secrets.js";
import {
  goneForGood,
  noteAnswered,
  noteFailed,
  quietUntil,
  type OutageDeps,
} from "./webhook-outage.js";

export type HookDeps = OutageDeps & {
  key: KeyRing;
  smtp: SmtpConfig;
  log: (error: unknown, message: string) => void;
};

/* ------------------------------------------------------------------ */
/* Public targets                                                      */
/* ------------------------------------------------------------------ */

/**
 * The address a webhook, an automation's call or a collector of the
 * sign-in trail is saved with: public HTTPS, as the outbound service
 * holds every call to (ADR 0125), refused as the form's own mistake. A
 * private network never: who saves one is not an administrator.
 */
export async function assertPublicHttps(target: string): Promise<URL> {
  try {
    return await assertOutboundTarget(target, { allowPrivate: false });
  } catch (error) {
    throw new AppError("invalid_webhook", { cause: error });
  }
}

/**
 * A short, stable description of a failed delivery, safe to show. A
 * webhook that writes to an address fails as `smtp_not_configured` when
 * the instance has no mail server.
 */
export function failureText(error: unknown): string {
  if (error instanceof AppError && error.code === "smtp_not_configured") {
    return "Mail is not configured";
  }
  if (error instanceof AppError && error.code === "invalid_webhook") {
    return "Invalid email settings";
  }
  return outboundFailureText(error);
}

/* ------------------------------------------------------------------ */
/* Webhook records                                                     */
/* ------------------------------------------------------------------ */

function sealHeaders(
  headers: Record<string, string> | null | undefined,
  key: KeyRing,
): { headersCiphertext: Buffer | null; headersNonce: Buffer | null } {
  if (!headers || Object.keys(headers).length === 0) {
    return { headersCiphertext: null, headersNonce: null };
  }
  const sealed = encryptSecret(JSON.stringify(headers), key, "webhook");
  return { headersCiphertext: sealed.ciphertext, headersNonce: sealed.nonce };
}

function openHeaders(hook: WebhookRow, key: KeyRing): Record<string, string> {
  if (!hook.headersCiphertext || !hook.headersNonce) return {};
  const parsed: unknown = JSON.parse(
    decryptSecret(hook.headersCiphertext, hook.headersNonce, key, "webhook"),
  );
  if (!parsed || typeof parsed !== "object") return {};
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/**
 * Makes a webhook, and answers its secret, told this once. Sent again under
 * the id its page gave it, its answer lost, it is the same one, saved as it
 * was last sent and signed with a new secret, the first having been told to
 * nobody (ADR 0311). Whether it is on stays as it was switched since.
 */
export async function createWebhook(
  db: Database,
  key: KeyRing,
  input: {
    /** The one its page gave it; without it, one is made for it. */
    id?: string | undefined;
    tableId: string;
    createdBy: string;
    kind: "http" | "smtp";
    target: string;
    events: string[];
    name?: string;
    filter?: unknown;
    watchColumns?: string[];
    headers?: Record<string, string>;
    includeValues?: boolean;
  },
): Promise<{ id: string; secret: string }> {
  if (input.kind === "http") {
    await assertPublicHttps(input.target);
  }
  const secret = newSigningSecret();
  const sealed = encryptSecret(secret, key, "webhook");
  const { tableId, createdBy } = input;
  const saved = {
    kind: input.kind,
    target: input.target,
    secretCiphertext: sealed.ciphertext,
    secretNonce: sealed.nonce,
    events: input.events,
    name: input.name ?? "",
    filter: input.filter ?? null,
    watchColumns: input.watchColumns?.length ? input.watchColumns : null,
    includeValues: input.includeValues ?? false,
    ...sealHeaders(input.headers, key),
  };
  const made = await withAudit(
    db,
    { userId: createdBy, tableId, source: "web" },
    (tx) =>
      tx
        .insertInto("webhooks")
        .values({
          ...(input.id ? { id: input.id } : {}),
          tableId,
          createdBy,
          ...saved,
        })
        .onConflict((conflict) =>
          conflict
            .column("id")
            .doUpdateSet(saved)
            .where("webhooks.tableId", "=", tableId)
            .where("webhooks.createdBy", "=", createdBy),
        )
        .returning("id")
        .executeTakeFirst(),
  );
  // Someone else's says no more of itself than any id that cannot be used.
  if (!made) throw new AppError("invalid_webhook");
  return { id: made.id, secret };
}

/**
 * Refuses an address a webhook may not be moved to: one its channel does
 * not take, one that is not public, or another host while it keeps headers
 * entered for the one before. They often hold a key, which would leave for
 * the new host unasked.
 */
async function assertMoves(
  hook: Pick<WebhookRow, "kind" | "target" | "headersCiphertext">,
  target: string,
  headersEntered: boolean,
): Promise<void> {
  if (!webhookTargetFits(hook.kind, target)) {
    throw new AppError("invalid_webhook");
  }
  if (hook.kind !== "http") return;
  await assertPublicHttps(target);
  const keeps = hook.headersCiphertext !== null && !headersEntered;
  if (keeps && new URL(target).origin !== new URL(hook.target).origin) {
    throw new AppError("webhook_headers_again");
  }
}

/**
 * Changes a webhook. Whoever says what it sends, and where, is who it
 * sends as from then on, as whoever saves an automation is who it runs as:
 * it never takes out, on someone's word, what they could not themselves.
 * Its name, its headers, and whether it is on change nobody's.
 */
export async function updateWebhook(
  db: Database,
  key: KeyRing,
  actorId: string,
  webhookId: string,
  input: {
    active?: boolean;
    events?: string[];
    name?: string;
    filter?: unknown;
    watchColumns?: string[] | null;
    headers?: Record<string, string> | null;
    includeValues?: boolean;
    target?: string;
    source?: string;
  },
): Promise<void> {
  const patch: Partial<NewRow<"webhooks">> = {};
  if (input.active !== undefined) {
    patch.active = input.active;
    if (input.active) patch.disabledReason = null;
  }
  if (input.events) patch.events = input.events;
  if (input.name !== undefined) patch.name = input.name;
  if (input.filter !== undefined) patch.filter = input.filter;
  if (input.watchColumns !== undefined) {
    patch.watchColumns = input.watchColumns?.length ? input.watchColumns : null;
  }
  if (input.headers !== undefined)
    Object.assign(patch, sealHeaders(input.headers, key));
  if (input.includeValues !== undefined)
    patch.includeValues = input.includeValues;
  if (input.target !== undefined) patch.target = input.target;
  if (Object.keys(patch).length === 0) return;
  // Switched on again, or sent elsewhere: what failed before says nothing.
  const anew =
    input.active === true ||
    input.target !== undefined ||
    input.headers !== undefined;
  if (anew) {
    patch.failingSince = null;
    patch.failingToldAt = null;
    patch.quietUntil = null;
  }
  if (
    [
      patch.events,
      patch.filter,
      patch.watchColumns,
      patch.includeValues,
      patch.target,
    ].some((part) => part !== undefined)
  ) {
    patch.createdBy = actorId;
    // An absence told was the former author's.
    patch.authorGoneToldAt = null;
  }
  const hook = await db
    .selectFrom("webhooks")
    .select(["tableId", "kind", "target", "headersCiphertext", "active"])
    .where("id", "=", webhookId)
    .executeTakeFirst();
  if (!hook) throw new AppError("unknown_webhook");
  if (hook.kind === "smtp" && input.headers) {
    throw new AppError("invalid_webhook");
  }
  if (input.target !== undefined && input.target !== hook.target) {
    await assertMoves(hook, input.target, input.headers !== undefined);
  }
  await withAudit(
    db,
    { userId: actorId, tableId: hook.tableId, source: input.source ?? "web" },
    (tx) =>
      tx
        .updateTable("webhooks")
        .set(patch)
        .where("id", "=", webhookId)
        .execute(),
  );
  // Whoever changes it says that it answers again: what waits asks at once.
  if (anew && (input.active ?? hook.active)) {
    await wakeDeliveries(db, webhookId, { tried: true });
  }
}

/**
 * A table's webhooks, each saying whether its filter reads as written
 * (`filterBroken`): one that does not sends nothing until it is saved
 * again.
 */
export async function listWebhooks(db: Database, tableId: string) {
  const rows = await db
    .selectFrom("webhooks as w")
    .leftJoin("users as u", "u.id", "w.createdBy")
    .select([
      "w.id",
      "w.name",
      "w.kind",
      "w.target",
      "w.events",
      "w.filter",
      "w.watchColumns",
      "w.includeValues",
      sqlTag<boolean>`w.headers_ciphertext is not null`.as("hasHeaders"),
      "w.active",
      "w.failingSince",
      "w.disabledReason",
      (eb) =>
        eb
          .selectFrom("webhookFormerSecrets as f")
          .select((former) => former.fn.max("f.signsUntil").as("until"))
          .whereRef("f.webhookId", "=", "w.id")
          .where("f.signsUntil", ">", sqlTag<Date>`now()`)
          .as("formerSignsUntil"),
      "u.displayName as createdBy",
      "w.createdBy as authorId",
      "w.createdAt",
    ])
    .where("w.tableId", "=", tableId)
    .orderBy("w.createdAt", "asc")
    .execute();
  const engine = rows.some((row) => row.filter !== null)
    ? (await loadEngine(db, tableId, () => true)).engine
    : undefined;
  const reads = (filter: unknown): boolean => {
    if (!engine) return true;
    try {
      hookFilter(engine, {
        filter,
        createdBy: null,
      });
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === "invalid_filter") {
        return false;
      }
      throw error;
    }
  };
  const left = await deliveriesLeft(
    db,
    rows.map(({ id }) => id),
  );
  const authorGone = await authorsGoneOn(
    db,
    tableId,
    "webhooks",
    rows.map((row) => row.authorId),
  );
  return rows.map(({ authorId, ...row }) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    filterBroken: !reads(row.filter),
    /** Whoever made it may no longer take rows out: it sends none (ADR 0290). */
    authorGone: authorGone(authorId),
    /** How many deliveries it gave up and may send again. */
    failed: left.get(row.id)?.failed ?? 0,
    /** How many stand in its line. */
    waiting: left.get(row.id)?.waiting ?? 0,
  }));
}

/**
 * Whether someone reads a webhook whole: one that watches or filters on a
 * field hidden from them (`hiddenFrom`) is kept from them altogether, as a
 * list that showed it would name the field.
 */
export async function webhooksSeenBy(
  db: Database,
  userId: string,
  tableId: string,
): Promise<(hook: { filter: unknown; watchColumns: unknown }) => boolean> {
  const hidden = await hiddenFrom(db, userId, [tableId]);
  return (hook) => {
    const filter = filterGroupSchema.safeParse(hook.filter);
    const watched: unknown[] = Array.isArray(hook.watchColumns)
      ? hook.watchColumns
      : [];
    const named = [
      ...watched,
      ...(filter.success ? filterColumnNames(filter.data) : []),
    ];
    return !named.some(
      (name) => typeof name === "string" && hidden(tableId, name),
    );
  };
}

/** Refuses a webhook its reader does not read whole, as one not there. */
export async function webhookSeenBy(
  db: Database,
  userId: string,
  webhookId: string,
): Promise<void> {
  const row = await db
    .selectFrom("webhooks")
    .select(["tableId", "filter", "watchColumns"])
    .where("id", "=", webhookId)
    .executeTakeFirst();
  if (!row) return;
  if (!(await webhooksSeenBy(db, userId, row.tableId))(row)) {
    throw new AppError("unknown_webhook");
  }
}

export async function webhookTableId(
  db: Database,
  webhookId: string,
): Promise<string> {
  const row = await db
    .selectFrom("webhooks")
    .select("tableId")
    .where("id", "=", webhookId)
    .executeTakeFirst();
  if (!row) {
    throw new AppError("unknown_webhook");
  }
  return row.tableId;
}

export async function deliveryWebhookId(
  db: Database,
  deliveryId: string,
): Promise<string> {
  const row = await db
    .selectFrom("deliveries")
    .select("webhookId")
    .where("id", "=", deliveryId)
    .executeTakeFirst();
  if (!row?.webhookId) {
    throw new AppError("unknown_webhook");
  }
  return row.webhookId;
}

export async function deleteWebhook(
  db: Database,
  actorId: string,
  webhookId: string,
) {
  const hook = await db
    .selectFrom("webhooks")
    .select("tableId")
    .where("id", "=", webhookId)
    .executeTakeFirst();
  if (!hook) throw new AppError("unknown_webhook");
  const deleted = await withAudit(
    db,
    { userId: actorId, tableId: hook.tableId, source: "web" },
    (tx) =>
      tx
        .deleteFrom("webhooks")
        .where("id", "=", webhookId)
        .returning("id")
        .execute(),
  );
  if (deleted.length === 0) {
    throw new AppError("unknown_webhook");
  }
}

export async function listDeliveries(
  db: Database,
  webhookId: string,
  { limit, failed = false }: { limit: number; failed?: boolean | undefined },
) {
  const rows = await db
    .selectFrom("deliveries")
    .select([
      "id",
      "event",
      "rowId",
      "status",
      "attempts",
      "responseStatus",
      "error",
      sqlTag<boolean>`payload is not null`.as("retryable"),
      "inLine",
      "nextAttemptAt",
      "createdAt",
      "finishedAt",
    ])
    .where("webhookId", "=", webhookId)
    // Those it counts, and sends again.
    .$if(failed, (query) => query.where(givenUp))
    .orderBy("createdAt", "desc")
    .limit(limit)
    .execute();
  return rows.map((row) => ({
    ...row,
    nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  }));
}

/* ------------------------------------------------------------------ */
/* Delivery                                                            */
/* ------------------------------------------------------------------ */

/** What a webhook sends: a public interface (ADR 0200). */
export type WebhookPayload = {
  id: string;
  event: string;
  occurredAt: string;
  table: { id: string; name: string };
  rowId: string | null;
  changed: string[] | null;
  source: string | null;
  count?: number;
  /** A step of the circuit: the states it moved between, and its key. */
  step?: { from: string; to: string; transition: string | null };
  /** A comment, on the row or on a `field`; its words only with the values. */
  comment?: {
    id: string;
    replyTo: string | null;
    field: string | null;
    text?: string;
    by?: string;
    /** What it carries, when it carries something (ADR 0272). */
    files?: Array<{
      key: string;
      filename: string;
      mime: string;
      size: number;
    }>;
  };
  row: {
    id: string;
    status: string | null;
    fields: Record<string, unknown>;
  } | null;
};

/**
 * The row as sent: system columns out, fields keyed by column name. A field
 * `hidden` from the webhook's maker is left out: read as empty, it would
 * tell the receiver to empty its own.
 */
export function payloadRow(
  row: RowRecord,
  hidden: (name: string) => boolean = () => false,
): WebhookPayload["row"] {
  const fields = Object.fromEntries(
    Object.entries(row).filter(
      ([key]) => key !== "id" && !key.startsWith("tableurdb_") && !hidden(key),
    ),
  );
  return {
    id: row.id,
    status:
      typeof row.tableurdb_status === "string" ? row.tableurdb_status : null,
    fields,
  };
}

/**
 * The webhook creator's view of the table, or null when they can no longer
 * read it and export it, when their account is disabled, or when the table or
 * its base is in the trash: a webhook never sends what its creator could not
 * take out themselves. It stays, and sends again once they may.
 */
async function creatorEngine(
  db: Database,
  userId: string,
  tableId: string,
): Promise<EngineCatalog | null> {
  const { bindings } = await reachOf(db, { author: userId });
  const table = await findLiveTable(db, tableId);
  if (
    !table ||
    !AUTHOR_NEEDS.webhooks.every((asked) =>
      granted(effectiveTableRole(bindings, tableId, table.baseId), asked),
    )
  ) {
    return null;
  }
  const out = { userId, bindings: takingOut(bindings) };
  return (await readerEngine(db, tableId, out)).engine;
}

/** What is told of a row, and read again as its webhook's maker: a test too. */
const ROW_EVENTS = new Set([
  "insert",
  "update",
  "status",
  "comment",
  "comment_resolved",
  "test",
]);

/**
 * A webhook's stored filter as its deliveries apply it, read on `engine`:
 * refused (`invalid_filter`) unless it reads as written. Read as no
 * filter, it would send every row.
 */
function hookFilter(
  engine: EngineCatalog,
  hook: Pick<WebhookRow, "filter" | "createdBy">,
): FilterGroup | undefined {
  if (hook.filter === null) return undefined;
  const parsed = filterGroupSchema.safeParse(hook.filter);
  if (!parsed.success) throw new AppError("invalid_filter");
  assertStoredFilter(engine, parsed.data, hook.createdBy ?? undefined);
  return parsed.data;
}

/** The filter each webhook was last logged for: one entry a webhook. */
const LOGGED_FILTERS = new Map<string, string>();

/**
 * A webhook whose filter does not read as written sends nothing, and says
 * so once in the log for that filter, and each time in a metric. Its
 * settings say it to whoever may change it (`listWebhooks`).
 */
function filterRefused(
  deps: Pick<HookDeps, "log">,
  hook: WebhookRow,
  error: unknown,
): void {
  webhookFilterRefusedCounted();
  const filter = JSON.stringify(hook.filter);
  if (LOGGED_FILTERS.get(hook.id) === filter) return;
  LOGGED_FILTERS.set(hook.id, filter);
  deps.log(error, "webhook filter refused: nothing sent");
}

/**
 * Builds the payload for one webhook, or null when its filter leaves the
 * row out. A filter that does not read as written is refused
 * (`invalid_filter`): nothing is sent for that webhook.
 */
async function payloadFor(
  deps: Pick<HookDeps, "db">,
  hook: WebhookRow,
  event: RowEvent,
  tableName: string,
  deliveryId: string,
  formulas: FormulasChanged,
): Promise<WebhookPayload | null> {
  let row: WebhookPayload["row"] = null;
  let changed = event.columns ? changedFor(hook, event, formulas) : null;
  let comment: WebhookPayload["comment"];
  // What was said is read by its maker's rights, and by nobody else's.
  if (event.comment && !hook.createdBy) return null;
  if (hook.createdBy) {
    // Deletes and imports carry no values, but the creator must still
    // read the table, and the webhook's filter still read as written.
    const engine = await creatorEngine(deps.db, hook.createdBy, event.tableId);
    if (!engine) return null;
    const filter = hookFilter(engine, hook);
    // A deleted row is no longer there to be held to a rule of rows: it is
    // told to nobody whose rule keeps some from them, as an automation of
    // theirs does not run for it.
    if (event.event === "delete" && engine.access?.rowFilter(event.tableId)) {
      return null;
    }
    if (event.rowId !== undefined && ROW_EVENTS.has(event.event)) {
      const page = await readPage(
        deps.db,
        engine,
        {
          rowIds: [event.rowId],
          filter,
          limit: 1,
          timeZone: "UTC",
          me: hook.createdBy,
        },
        { total: false },
      );
      const found = page.rows[0];
      if (!found) return null;
      // A change of nothing they see is not told, nor the name of a field
      // kept from them, nor that it is one they watch.
      const hidden = await hiddenInPast(deps.db, engine, event.rowId);
      if (changed?.length) {
        changed = changed.filter(toldTo(hidden, formulas));
        if (changed.length === 0 || !awaits(hook, event, changed)) return null;
      }
      if (hook.includeValues) row = payloadRow(found, hidden);
      if (event.comment) {
        const told = await commentTold(deps.db, engine, {
          ...event,
          rowId: event.rowId,
        });
        if (!told) return null;
        comment = {
          id: told.id,
          replyTo: told.replyTo,
          field: told.field?.name ?? null,
          ...(hook.includeValues ? { text: told.text, by: told.by } : {}),
          ...(hook.includeValues && told.files.length > 0
            ? {
                files: told.files.map(({ key, filename, mime, size }) => ({
                  key,
                  filename,
                  mime,
                  size,
                })),
              }
            : {}),
        };
      }
    }
  }
  return {
    id: deliveryId,
    event: event.event,
    occurredAt: event.at ?? new Date().toISOString(),
    table: { id: event.tableId, name: tableName },
    rowId: event.rowId ?? null,
    changed,
    source: event.source ?? null,
    ...(event.count === undefined ? {} : { count: event.count }),
    ...(event.status
      ? {
          step: {
            ...event.status,
            transition:
              stepBetween(
                await loadTableCircuit(deps.db, event.tableId),
                event.status.from,
                event.status.to,
              )?.key ?? null,
          },
        }
      : {}),
    ...(comment ? { comment } : {}),
    row,
  };
}

/** What a webhook that sends no values leaves out: the row, and what was said. */
function withoutValues({ comment, ...kept }: WebhookPayload): WebhookPayload {
  if (!comment) return { ...kept, row: null };
  const { id, replyTo, field } = comment;
  return { ...kept, comment: { id, replyTo, field }, row: null };
}

/**
 * What a delivery kept, as its webhook may send it now, or null when it may
 * not. It was built for whoever had made the webhook then: their rights may
 * have changed since, whoever gave it another address is its maker now, and
 * it may have been told since to send no values.
 */
async function stillTold(
  db: Database,
  hook: WebhookRow,
  built: WebhookPayload,
): Promise<WebhookPayload | null> {
  const kept = hook.includeValues ? built : withoutValues(built);
  if (!hook.createdBy) {
    if (kept.comment || !(await findLiveTable(db, hook.tableId))) return null;
    return { ...kept, row: null };
  }
  const engine = await creatorEngine(db, hook.createdBy, hook.tableId);
  if (!engine) return null;
  const ruled = Boolean(engine.access?.rowFilter(hook.tableId));
  if (kept.event === "delete") return ruled ? null : kept;
  const { rowId } = kept;
  if (rowId === null || !ROW_EVENTS.has(kept.event)) return kept;
  if (ruled) {
    // Gone since, or out of their reach: nothing says any more which.
    const { rows } = await readPage(
      db,
      engine,
      { rowIds: [rowId], limit: 1, timeZone: "UTC", me: hook.createdBy },
      { total: false },
    );
    if (rows.length === 0) return null;
  }
  const hidden = await hiddenInPast(db, engine, rowId);
  const changed = kept.changed?.filter((name) => !hidden(name)) ?? null;
  if (kept.changed?.length && !changed?.length) return null;
  if (kept.comment) {
    const { comment } = kept;
    const event = kept.event as RowEvent["event"];
    if (!(await commentTold(db, engine, { event, comment, rowId }))) {
      return null;
    }
  }
  return {
    ...kept,
    changed,
    row: kept.row && {
      ...kept.row,
      fields: Object.fromEntries(
        Object.entries(kept.row.fields).filter(([name]) => !hidden(name)),
      ),
    },
  };
}

async function send(
  deps: Pick<HookDeps, "db" | "key" | "smtp">,
  hook: WebhookRow,
  payload: unknown,
): Promise<number> {
  const body = JSON.stringify(payload);
  const { id, event } = payload as Pick<WebhookPayload, "id" | "event">;
  if (hook.kind === "smtp") {
    // A payload for a program to read: under the instance's name, and
    // nothing after it, so no signature.
    const voice = await readMailVoice(deps.db);
    await sendMail(
      deps.smtp,
      { sender: voice.sender, signature: null },
      {
        to: hook.target,
        subject: `${voice.name} ${event}${hook.name ? ` · ${hook.name}` : ""}`,
        text: JSON.stringify(payload, null, 2),
        unmarked: true,
      },
    );
    return 250;
  }
  const secrets = await signingSecrets(deps.db, deps.key, hook.id);
  const { status, headers } = await postOutbound(hook.target, body, {
    ...openHeaders(hook, deps.key),
    "content-type": "application/json",
    "user-agent": "TableurDB-Webhook/2",
    ...signedHeaders({ ...secrets, id, body }),
  });
  if (status < 200 || status >= 300) {
    throw new HttpRefused(status, askedWait(headers));
  }
  return status;
}

type Sent =
  | { status: number; error: null }
  | { status: number | null; error: string; cause: unknown };

/** What one attempt to a webhook came to, from what `send` threw. */
async function sendOnce(
  deps: Pick<HookDeps, "db" | "key" | "smtp">,
  hook: WebhookRow,
  payload: unknown,
): Promise<Sent> {
  try {
    return { status: await send(deps, hook, payload), error: null };
  } catch (cause) {
    const status = cause instanceof HttpRefused ? cause.status : null;
    return { status, error: failureText(cause), cause };
  }
}

/** The wait an address asked for, a day at most. */
function askedMs(cause: unknown): number {
  const asked = cause instanceof HttpRefused ? cause.waitMs : undefined;
  return Math.min(asked ?? 0, ceilingOf("webhook.asked_wait_ms"));
}

async function attemptOf(
  deps: HookDeps,
  delivery: DeliveryRow,
): Promise<AttemptOutcome> {
  const hook =
    delivery.webhookId === null
      ? undefined
      : await deps.db
          .selectFrom("webhooks")
          .selectAll()
          .where("id", "=", delivery.webhookId)
          .executeTakeFirst();
  if (!hook?.active) return { refused: OUTBOUND_FAILURES.webhookOff };
  // First, before it takes the turn of one that may be sent.
  const payload = await stillTold(
    deps.db,
    hook,
    delivery.payload as WebhookPayload,
  );
  if (!payload) return { refused: OUTBOUND_FAILURES.notTold };
  const later = await quietUntil(deps.db, hook);
  if (later) return { later };
  const sent = await sendOnce(deps, hook, payload);
  if (sent.error === null) return { sent: true, status: sent.status };
  const { status, error, cause } = sent;
  const waitMs = askedMs(cause);
  await noteFailed(deps, hook, delivery, cause, waitMs);
  return { sent: false, status, error, waitMs, final: goneForGood(cause) };
}

/**
 * How the journal sends a webhook's deliveries: to its target while it is
 * on, one at a time while the target is out of order (`webhook-outage.ts`).
 */
export function webhookDestination(deps: HookDeps): Destination {
  return {
    attempt: async (delivery) => {
      try {
        return await attemptOf(deps, delivery);
      } catch (error) {
        // A fault of this one's, not of its address: it has its own tries, and
        // those after it in line do not wait for it.
        deps.log(error, "webhook delivery not prepared: tried again later");
        return {
          sent: false,
          status: null,
          error: OUTBOUND_FAILURES.unprepared,
        };
      }
    },
    delivered: async (delivery) => {
      if (delivery.webhookId !== null) {
        await noteAnswered(deps.db, delivery.webhookId);
      }
    },
  };
}

/** The fields an event wrote, and the formulas the webhook watches that it changed. */
function changedFor(
  hook: WebhookRow,
  event: RowEvent,
  formulas: FormulasChanged,
): string[] {
  return [
    ...(event.columns ?? []),
    ...(hook.watchColumns ?? []).filter((name) => formulas.has(name)),
  ];
}

/** Whether a webhook waits for an event that changed these fields. */
function awaits(
  hook: WebhookRow,
  { event }: RowEvent,
  changed: readonly string[] | undefined,
): boolean {
  return event !== "update" || touchesWatched(hook.watchColumns, changed);
}

/** Records and sends one event to every active webhook of its table that wants it. */
export async function handleWebhookEvent(
  deps: HookDeps,
  event: RowEvent,
): Promise<void> {
  const hooks = await deps.db
    .selectFrom("webhooks")
    .selectAll()
    .where("tableId", "=", event.tableId)
    .where("active", "=", true)
    .execute();
  const listening = hooks.filter((hook) => hook.events.includes(event.event));
  const formulas = await formulasChanged(
    deps,
    event,
    listening.map((hook) => hook.watchColumns),
  );
  const wanted = listening.filter((hook) =>
    awaits(hook, event, event.columns && changedFor(hook, event, formulas)),
  );
  if (wanted.length === 0) return;
  const table = await findLiveTable(deps.db, event.tableId);
  if (!table) return;
  const deliveries: Array<NewRow<"deliveries">> = [];
  for (const hook of wanted) {
    const id = randomUUID();
    let payload: WebhookPayload | null;
    try {
      payload = await payloadFor(deps, hook, event, table.name, id, formulas);
    } catch (error) {
      // One webhook's refusal never holds back the table's others.
      if (!(error instanceof AppError)) throw error;
      if (error.code === "invalid_filter") filterRefused(deps, hook, error);
      else deps.log(error, "webhook payload refused: nothing sent");
      continue;
    }
    if (!payload) continue;
    deliveries.push({
      id,
      webhookId: hook.id,
      event: event.event,
      rowId: event.rowId ?? null,
      payload,
    });
  }
  // The deliveries and their first attempts exist together, or not at all,
  // so a retried event never sends twice.
  await deps.db.transaction().execute(async (tx) => {
    await holdKey(tx, event.tableId, event.key);
    await addDeliveries(tx, deliveries);
  });
}

/**
 * What a test tells of the table: the first row the webhook's conditions
 * keep, as an event it follows would tell of it to this address, with its
 * values only where one of them carries some. No row where they would send
 * none: an import names none, nobody reads the table for this webhook any
 * more, its conditions no longer read as written, or they keep nothing.
 */
async function sampleFor(
  deps: Pick<HookDeps, "db" | "log">,
  hook: WebhookRow,
): Promise<Pick<WebhookPayload, "rowId" | "changed" | "row">> {
  const none = { rowId: null, changed: null, row: null };
  const valued = hook.events.some((event) => ROW_EVENTS.has(event));
  if (!hook.createdBy || !(valued || hook.events.includes("delete"))) {
    return none;
  }
  try {
    const engine = await creatorEngine(deps.db, hook.createdBy, hook.tableId);
    if (!engine) return none;
    // A row deleted is told to nobody whose rule keeps some from them.
    if (!valued && engine.access?.rowFilter(hook.tableId)) return none;
    const { rows } = await readPage(
      deps.db,
      engine,
      {
        filter: hookFilter(engine, hook),
        limit: 1,
        timeZone: "UTC",
        me: hook.createdBy,
      },
      { total: false },
    );
    const [found] = rows;
    if (!found) return none;
    const row = payloadRow(
      found,
      await hiddenInPast(deps.db, engine, found.id),
    );
    const fields = Object.keys(row?.fields ?? {});
    const watched = fields.filter(
      (name) =>
        hook.watchColumns?.includes(name) && tellsOf(engine.table, name),
    );
    const changed = watched.length > 0 ? watched : fields.slice(0, 1);
    return {
      rowId: found.id,
      changed: hook.events.includes("update") ? changed : null,
      row: hook.includeValues && valued ? row : null,
    };
  } catch (error) {
    // The address is still tried: what refused the row is the log's.
    if (!(error instanceof AppError)) throw error;
    deps.log(error, "webhook test sent without a row");
    return none;
  }
}

/**
 * Sends a sample event now, and records it like any delivery. `withRow` says
 * whether it told of a row, as the webhook's calls do.
 */
export async function testWebhook(
  deps: HookDeps,
  webhookId: string,
): Promise<{
  ok: boolean;
  status: number | null;
  error: string | null;
  withRow: boolean;
}> {
  const hook = await deps.db
    .selectFrom("webhooks")
    .selectAll()
    .where("id", "=", webhookId)
    .executeTakeFirst();
  if (!hook) {
    throw new AppError("unknown_webhook");
  }
  const table = await deps.db
    .selectFrom("dataTables")
    .select("name")
    .where("id", "=", hook.tableId)
    .executeTakeFirst();
  const id = randomUUID();
  const { rowId, changed, row } = await sampleFor(deps, hook);
  const payload: WebhookPayload = {
    id,
    event: "test",
    occurredAt: new Date().toISOString(),
    table: { id: hook.tableId, name: table?.name ?? "" },
    rowId,
    changed,
    source: "test",
    row,
  };
  // A test is a single attempt: it is never retried and never counts as a
  // failure. One that goes through says that the address is back.
  const { status, error } = await sendOnce(deps, hook, payload);
  if (error === null) await noteAnswered(deps.db, hook.id);
  await noteDelivery(deps.db, {
    id,
    webhookId: hook.id,
    event: "test",
    rowId,
    status: error ? "failed" : "success",
    responseStatus: status,
    error,
    payload: error ? payload : null,
  });
  return { ok: error === null, status, error, withRow: rowId !== null };
}
