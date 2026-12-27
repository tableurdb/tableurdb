import type { ParameterizedSql } from "@tableurdb/core";
import { runStatement, type Database, type Tx } from "@tableurdb/db";
import { sql } from "kysely";
import {
  queueSummaryEvent,
  queueTransactionEvents,
  type SummaryEvent,
} from "../queue/jobs.js";
import { actingUserId } from "./acting-context.js";
import { rethrowAuditError } from "./pg-error.js";
import { withTransactionRetry } from "./retry.js";

export type AuditTx = Tx;

export type AuditContext = {
  userId: string;
  tableId?: string;
  reason?: string | null;
  action?: string;
  unlock?: boolean;
  /**
   * The rows written keep the dates and authors they are given (ADR 0117):
   * for a copy the instance makes of its own base, and nothing else.
   */
  keepRowState?: boolean;
  /** web, api, import, restore, form:<id>, automation:<id>. */
  source?: string;
  /**
   * Queues the transaction's row events for webhooks, automations, and
   * notifications, in the same transaction. `depth` counts the automations
   * that led to the write.
   */
  events?: { depth: number } | { summary: SummaryEvent };
  /**
   * Told, once it is kept, by what number the trail knows this transaction:
   * the change its writer may ask to undo (ADR 0255).
   */
  changed?: ((change: string) => void) | undefined;
};

/** Runs SQL built by `@tableurdb/core` inside an audited transaction. */
export async function runRows(
  tx: AuditTx,
  statement: ParameterizedSql,
): Promise<Record<string, unknown>[]> {
  return runStatement(tx, statement);
}

async function currentChange(tx: AuditTx): Promise<string> {
  const { rows } = await sql<{
    change: string;
  }>`select pg_current_xact_id()::text as change`.execute(tx);
  return rows[0]?.change ?? "";
}

/**
 * One transaction whose writes the audit triggers attribute to `context`:
 * who, on which table, why, and from where. Every write to a user table,
 * and to the audited catalog, runs in one.
 */
export async function withAudit<T>(
  db: Database,
  context: AuditContext,
  fn: (tx: AuditTx) => Promise<T>,
): Promise<T> {
  let change = "";
  try {
    const kept = await withTransactionRetry(() =>
      db.transaction().execute(async (tx) => {
        await sql`
          select
            set_config('tableurdb.user_id', ${context.userId}, true),
            set_config('tableurdb.table_id', ${context.tableId ?? ""}, true),
            set_config('tableurdb.reason', ${context.reason ?? ""}, true),
            set_config('tableurdb.action', ${context.action ?? ""}, true),
            set_config('tableurdb.unlock', ${context.unlock ? "on" : ""}, true),
            set_config('tableurdb.keep_row_state', ${context.keepRowState ? "on" : ""}, true),
            set_config('tableurdb.source', ${context.source ?? ""}, true),
            set_config('tableurdb.impersonated_user_id', ${actingUserId() ?? ""}, true)
        `.execute(tx);
        const result = await fn(tx);
        if (context.events && "summary" in context.events) {
          await queueSummaryEvent(tx, context.events.summary);
        } else if (context.events) {
          await queueTransactionEvents(tx, context.events.depth);
        }
        if (context.changed) change = await currentChange(tx);
        return result;
      }),
    );
    context.changed?.(change);
    return kept;
  } catch (error) {
    rethrowAuditError(error);
  }
}
