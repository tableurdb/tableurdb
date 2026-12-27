/**
 * What is said of one cell, and what it held (ADR 0248), through the real
 * router on a migrated database: a comment on a field is read, counted,
 * answered and told of by whoever is shown that field on that row, and by
 * nobody else; a field's own history gives the events that changed it.
 */
import { randomBytes } from "node:crypto";
import { mentionMarkup } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createAttribute,
  setAccountAttributes,
} from "../data/person-attributes.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { insertBase, insertTable, purgeColumn } from "../data/schema-ops.js";
import { writeSettings } from "../settings.js";
import { createTestDatabase } from "../test-database.js";
import {
  errorCode,
  joinBase,
  makeTokenHolders,
  plainBrowsers,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");

describe("what is said of a cell, and what it held", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const page = plainBrowsers(() => db)();
  // Hugo is shown no diagnosis; Wanda, that of her own ward alone.
  const ids = { owner: "", carl: "", hugo: "", wanda: "" };
  const tokens = { owner: "", carl: "", hugo: "", wanda: "" };
  let tableId = "";
  let alba = "";
  let boris = "";
  let thread = "";

  const as = (who: keyof typeof tokens) =>
    page.call({ authorization: `Bearer ${tokens[who]}` });
  const said = async (who: keyof typeof tokens, rowId = alba) =>
    (await as(who).rows.comments({ tableId, rowId })).comments.map(
      ({ body, field }) => [body, field],
    );
  const counted = (who: keyof typeof tokens) =>
    as(who).rows.commentCounts({ tableId, rowIds: [alba, boris] });
  const past = async (who: keyof typeof tokens, field: string, rowId = alba) =>
    (await as(who).rows.audit({ tableId, recordId: rowId, field })).events.map(
      (event) => [
        event.action,
        (event.oldValue as Record<string, unknown> | null)?.[field] ?? null,
        (event.newValue as Record<string, unknown> | null)?.[field] ?? null,
      ],
    );

  beforeAll(async () => {
    const created = await createTestDatabase("cell_notes");
    db = created.db;
    close = created.close;
    await makeTokenHolders(db, ids, tokens, suffix);
    await writeSettings(db, ids.owner, { mfaScope: "admins" });
    await createAttribute(db, ids.owner, {
      key: "ward",
      label: "Ward",
      scimField: null,
      claim: null,
    });
    await setAccountAttributes(db, ids.owner, {
      userId: ids.wanda,
      values: { ward: ["3"] },
    });
    const baseId = (await insertBase(db, ids.owner, { name: "Hospital" })).id;
    tableId = (
      await insertTable(db, ids.owner, {
        baseId,
        name: "Patients",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "ward", label: "Ward", fieldType: "text" },
          { name: "diagnosis", label: "Diagnosis", fieldType: "text" },
        ],
      })
    ).id;
    for (const userId of [ids.carl, ids.hugo, ids.wanda]) {
      await joinBase(db, { baseId, userId, role: "commenter" });
    }
    const shown = [
      { column: "name", access: "read" as const },
      { column: "ward", access: "read" as const },
    ];
    await narrowOn(db, ids.owner, {
      tableId,
      userId: ids.hugo,
      rowFilter: null,
      columns: [...shown, { column: "diagnosis", access: "hide" }],
    });
    await narrowOn(db, ids.owner, {
      tableId,
      userId: ids.wanda,
      rowFilter: null,
      columns: [
        ...shown,
        {
          column: "diagnosis",
          access: "read",
          rows: {
            conjunction: "and",
            conditions: [
              { column: "ward", op: "is", value: { attribute: "ward" } },
            ],
          },
        },
      ],
    });
    const insert = async (values: Record<string, string>) =>
      (await as("owner").rows.insert({ tableId, values })).id;
    alba = await insert({ name: "Alba", ward: "3", diagnosis: "flu" });
    boris = await insert({ name: "Boris", ward: "4" });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("is said of a field of the row, a reply on the field of what it answers", async () => {
    await as("owner").rows.addComment({
      tableId,
      rowId: alba,
      body: "Who is this?",
    });
    thread = (
      await as("carl").rows.addComment({
        tableId,
        rowId: alba,
        body: "Really the flu?",
        field: "diagnosis",
      })
    ).id;
    await as("owner").rows.addComment({
      tableId,
      rowId: alba,
      body: "Tested twice",
      parentId: thread,
    });
    await as("owner").rows.addComment({
      tableId,
      rowId: boris,
      body: "Still waiting",
      field: "diagnosis",
    });
    expect(await said("owner")).toEqual([
      ["Who is this?", null],
      ["Really the flu?", "diagnosis"],
      ["Tested twice", "diagnosis"],
    ]);
    expect(await counted("owner")).toEqual({
      counts: { [alba]: 3, [boris]: 1 },
      cells: { [alba]: { diagnosis: 2 }, [boris]: { diagnosis: 1 } },
    });
  });

  it("is of no field the row does not have, and of one field alone", async () => {
    const comment = { tableId, rowId: alba, body: "Lost" };
    expect(
      await errorCode(
        as("owner").rows.addComment({ ...comment, field: "allergies" }),
      ),
    ).toBe("unknown_column");
    // A reply is about what it answers: it names no field of its own.
    expect(
      await errorCode(
        as("owner").rows.addComment({
          ...comment,
          parentId: thread,
          field: "name",
        }),
      ),
    ).toBe("BAD_REQUEST");
  });

  it("is kept, with its count, from whoever is not shown the field", async () => {
    expect(await said("hugo")).toEqual([["Who is this?", null]]);
    expect(await counted("hugo")).toEqual({
      counts: { [alba]: 1 },
      cells: {},
    });
    const refused = [
      () =>
        as("hugo").rows.addComment({
          tableId,
          rowId: alba,
          body: "And this?",
          field: "diagnosis",
        }),
      () =>
        as("hugo").rows.addComment({
          tableId,
          rowId: alba,
          body: "And this?",
          parentId: thread,
        }),
      () =>
        as("hugo").rows.resolveComment({ commentId: thread, resolved: true }),
    ];
    for (const act of refused) {
      expect(await errorCode(act())).toBe("unknown_column");
    }
  });

  it("follows a field shown on some rows only, row by row", async () => {
    expect(await said("wanda", alba)).toHaveLength(3);
    expect(await said("wanda", boris)).toEqual([]);
    expect(await counted("wanda")).toEqual({
      counts: { [alba]: 3 },
      cells: { [alba]: { diagnosis: 2 } },
    });
    expect(
      await errorCode(
        as("wanda").rows.addComment({
          tableId,
          rowId: boris,
          body: "Which?",
          field: "diagnosis",
        }),
      ),
    ).toBe("unknown_column");
  });

  it("tells nobody it is kept from, though they are named", async () => {
    const named = (["carl", "hugo", "wanda"] as const)
      .map((who) => mentionMarkup(who, ids[who]))
      .join(" ");
    await as("owner").rows.addComment({
      tableId,
      rowId: boris,
      body: `${named} have you seen this?`,
      field: "diagnosis",
    });
    const told = await db
      .selectFrom("notifications")
      .select("userId")
      .where("rowId", "=", boris)
      .where("kind", "=", "mention")
      .execute();
    expect(told.map((notice) => notice.userId)).toEqual([ids.carl]);
  });

  it("marks its cell while a thread is open, and its row all along", async () => {
    await as("carl").rows.resolveComment({ commentId: thread, resolved: true });
    const settled = await counted("owner");
    expect(settled.counts[alba]).toBe(3);
    expect(settled.cells[alba]).toBeUndefined();
    await as("carl").rows.resolveComment({
      commentId: thread,
      resolved: false,
    });
    expect((await counted("owner")).cells[alba]).toEqual({ diagnosis: 2 });
  });

  it("marks its cell no more once the comment that began the thread is deleted", async () => {
    const { rows } = as("owner");
    const on = { tableId, rowId: boris, field: "ward" };
    const { id } = await rows.addComment({ ...on, body: "Ward 4?" });
    const answer = await rows.addComment({
      tableId,
      rowId: boris,
      body: "It is",
      parentId: id,
    });
    const begun = await counted("owner");
    expect(begun.cells[boris]?.ward).toBe(2);
    await rows.deleteComment({ commentId: id });
    // Its answer is still read, and nobody could resolve what it answers.
    const left = await counted("owner");
    expect(left.cells[boris]?.ward).toBeUndefined();
    expect(left.counts[boris]).toBe((begun.counts[boris] ?? 0) - 1);
    // Nothing of it for what follows, which reads every comment there is.
    await db
      .deleteFrom("comments")
      .where("id", "in", [answer.id, id])
      .execute();
  });

  it("gives what one field held, from the value its row was made with", async () => {
    const write = (values: Record<string, string | null>) =>
      as("owner").rows.updateMany({
        tableId,
        updates: [{ rowId: alba, values }],
      });
    await write({ name: "Alba B." });
    await write({ diagnosis: "cold", ward: "3b" });
    await write({ ward: "3" });
    await write({ diagnosis: null });
    expect(await past("owner", "diagnosis")).toEqual([
      ["update", "cold", null],
      ["update", "flu", "cold"],
      ["insert", null, "flu"],
    ]);
    // Boris was made with none: nothing has changed it yet.
    expect(await past("owner", "diagnosis", boris)).toEqual([]);
    // Its row's history stays whole.
    const whole = await as("owner").rows.audit({ tableId, recordId: alba });
    expect(whole.events).toHaveLength(5);
  });

  it("tells when a field changed to whoever is shown it alone", async () => {
    expect(await past("wanda", "diagnosis")).toHaveLength(3);
    for (const [who, rowId] of [
      ["hugo", alba],
      ["wanda", boris],
    ] as const) {
      expect(await errorCode(past(who, "diagnosis", rowId))).toBe(
        "unknown_column",
      );
    }
    expect(await past("hugo", "name")).toHaveLength(2);
  });

  it("goes from sight with its field, comes back with it, and ends with it", async () => {
    const field = await db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "diagnosis")
      .executeTakeFirstOrThrow();
    const trash = () =>
      as("owner").catalog.deleteColumn({ tableId, name: "diagnosis" });
    await trash();
    expect(await said("owner")).toEqual([["Who is this?", null]]);
    expect(await counted("owner")).toEqual({
      counts: { [alba]: 1 },
      cells: {},
    });
    await as("owner").catalog.restore({ kind: "column", id: field.id });
    expect(await said("owner")).toHaveLength(3);
    await trash();
    await purgeColumn(db, ids.owner, field.id);
    // Gone for good, and never put on the row, where others would read it.
    expect(await said("owner")).toEqual([["Who is this?", null]]);
    const left = await db
      .selectFrom("comments")
      .select("body")
      .where("tableId", "=", tableId)
      .execute();
    expect(left).toEqual([{ body: "Who is this?" }]);
  });
});
