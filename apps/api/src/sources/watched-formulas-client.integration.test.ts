/**
 * A webhook and an automation that wait for a formula of a client's table:
 * no trail holds the row on both sides of a change, so a field the formula
 * reads is enough to start them. A change made in the client's own database,
 * which names no field, starts whatever waits for one.
 */
import { randomBytes } from "node:crypto";
import type { AutomationTrigger, RowEvent } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import {
  assertAutomation,
  type AutomationDeps,
  handleAutomationEvent,
  saveAutomation,
} from "../automations.js";
import { addColumn } from "../data/schema-ops.js";
import { emptyStore } from "../files/store.test-helpers.js";
import { TASKS } from "../queue/jobs.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { updateRows } from "../services/rows.js";
import {
  createWebhook,
  handleWebhookEvent,
  type WebhookPayload,
} from "../webhooks.js";
import {
  type ClientSource,
  clientSource,
} from "./client-source.test-helpers.js";
import { runWatch, setTableWatch } from "./watch.js";

describe("a formula of a client's table waited for", () => {
  let source: ClientSource;
  let db: Database;
  let webhookId = "";
  let automationId = "";
  const key = keyRing(randomBytes(32));
  const { bus } = recordingBus();
  const deps = () =>
    ({
      db,
      bus,
      key,
      smtp: {},
      files: emptyStore,
      webOrigin: "https://grid.example.org",
      log: (error: unknown) => {
        throw error;
      },
    }) as unknown as AutomationDeps & { key: typeof key };

  beforeAll(async () => {
    source = await clientSource({
      name: "orders",
      table: "orders",
      tables: (role) => [
        "create table orders (id int primary key, label text, qty numeric, price numeric, changed timestamptz not null default now())",
        "insert into orders values (1, 'a', 2, 10), (2, 'b', 1, 5)",
        `grant select, update on orders to ${role}`,
      ],
      writes: { update: true, insert: false, delete: false },
    });
    ({ db } = source);
    const { actor, tableId } = source;
    await addColumn(db, actor, tableId, {
      name: "total",
      label: "Total",
      fieldType: "formula",
      formulaSource: "{qty} * {price}",
    });
    await setTableWatch(source.deps, actor, {
      tableId,
      method: "column",
      column: "changed",
      intervalSeconds: 5,
    });
    await runWatch({ db, bus, log: deps().log }, tableId);
    webhookId = (
      await createWebhook(db, key, {
        tableId,
        createdBy: actor,
        kind: "smtp",
        target: "orders@example.org",
        events: ["update"],
        watchColumns: ["total"],
      })
    ).id;
    automationId = (
      await saveAutomation(db, {
        tableId,
        createdBy: actor,
        name: "Told",
        enabled: true,
        trigger: { type: "row_updated", columns: ["total"] },
        actions: [{ type: "update_record", values: { label: "seen" } }],
      })
    ).id;
  }, 180_000);

  afterAll(async () => {
    await source.close();
  });

  /** What the changes queued since the last look tell, once handed on. */
  async function told() {
    const jobs = await sql<{
      payload: { event?: RowEvent; events?: RowEvent[] };
    }>`
      delete from graphile_worker._private_jobs as j
       using graphile_worker._private_tasks as t
       where t.id = j.task_id and t.identifier = ${TASKS.rowEvents}
      returning j.payload
    `.execute(db);
    for (const { payload } of jobs.rows) {
      for (const event of payload.events ?? [payload.event]) {
        if (!event) continue;
        await handleWebhookEvent(deps(), event);
        await handleAutomationEvent(deps(), event);
      }
    }
    const sent = await db
      .deleteFrom("deliveries")
      .where("webhookId", "=", webhookId)
      .returning("payload")
      .execute();
    const runs = await sql<{ id: string }>`
      delete from graphile_worker._private_jobs as j
       using graphile_worker._private_tasks as t
       where t.id = j.task_id and t.identifier = ${TASKS.automationRun}
      returning j.payload ->> 'automationId' as id
    `.execute(db);
    return {
      changed: sent.map(({ payload }) => (payload as WebhookPayload).changed),
      runs: runs.rows.map(({ id }) => id),
    };
  }

  it("is told by a write of a field it reads, and by no other", async () => {
    const write = (values: Record<string, string | number>) =>
      updateRows(source.services(), source.scope, [{ rowId: "1", values }], {
        source: "web",
      });
    await write({ [source.field("label")]: "b" });
    expect(await told()).toEqual({ changed: [], runs: [] });
    await write({ [source.field("price")]: "12" });
    expect(await told()).toEqual({
      changed: [[source.field("price"), "total"]],
      runs: [automationId],
    });
  });

  it("is told by a change made in the client's own database, whatever it is", async () => {
    await source.client.query(
      "update orders set price = 7, changed = now() + interval '1 second' where id = 2",
    );
    await runWatch({ db, bus, log: deps().log }, source.tableId);
    expect(await told()).toEqual({ changed: [null], runs: [automationId] });
  });

  it("may be chosen, and what reads other rows may not", async () => {
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", source.tableId)
      .executeTakeFirstOrThrow();
    const saved = (trigger: AutomationTrigger) =>
      assertAutomation(db, table, { trigger, actions: [] }, source.actor).then(
        () => "ok",
        (error: unknown) => (error as { code?: string }).code ?? String(error),
      );
    expect(await saved({ type: "row_updated", columns: ["total"] })).toBe("ok");
    await addColumn(db, source.actor, source.tableId, {
      name: "late",
      label: "Late",
      fieldType: "formula",
      formulaSource: "{changed} < TODAY()",
    });
    expect(await saved({ type: "row_updated", columns: ["late"] })).toBe(
      "field_never_told",
    );
  });
});
