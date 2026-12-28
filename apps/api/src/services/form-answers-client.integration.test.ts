/**
 * A link that completes a row of a client's table (ADR 0266): the answer is
 * written in the client's database as any change is, with its trail, and
 * refused over what changed there meanwhile.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { definitionOf } from "@tableurdb/core";
import { keyRing } from "../auth/key-ring.js";
import { openShare } from "../data/open-share.js";
import { createShare, listRowShares } from "../data/sharing.js";
import { loadTableCircuit, saveTableCircuit } from "../data/status-circuits.js";
import { createView } from "../data/views.js";
import {
  type ClientSource,
  clientSource,
} from "../sources/client-source.test-helpers.js";
import { transitionExternalRow } from "../sources/statuses.js";
import { errorCode } from "../trpc/caller.test-helpers.js";
import { rowShown, writeAnswer } from "./form-answers.js";

describe("a link that completes a row of a client's table", () => {
  let source: ClientSource;
  let token = "";
  let shareId = "";
  const label = () => source.field("label");
  const depth = () => source.field("depth");
  const feeds = () => source.field("feeds");
  const inClient = async () =>
    (await source.client.query("select label, depth from wells where id = 1"))
      .rows[0] as { label: string | null; depth: number | null };
  const open = () =>
    openShare(
      {
        db: source.db,
        encryptionKey: keyRing(randomBytes(32)),
        visitor: () => Promise.resolve(null),
      },
      { token },
      "rows.write",
    );
  const answered = async () =>
    (
      await listRowShares(
        source.db,
        { tableId: source.tableId, recordId: "1" },
        source.actor,
      )
    )[0]?.answeredAt;

  beforeAll(async () => {
    source = await clientSource({
      name: "completed",
      table: "wells",
      tables: (role) => [
        "create table wells (id integer primary key, label text, depth integer, note text, feeds integer references wells (id))",
        "insert into wells values (1, 'North well', 12, 'ours', null), (7, 'South well', 9, null, null), (8, 'East well', 4, null, null)",
        `grant select, insert, update on wells to ${role}`,
      ],
      writes: { update: true, insert: false, delete: false },
    });
    const view = await createView(
      source.db,
      source.scope.engine,
      source.actor,
      {
        tableId: source.tableId,
        name: "Reading",
        viewType: "form",
        config: {
          form: {
            fields: [
              { column: label() },
              { column: depth() },
              { column: feeds() },
            ],
          },
        },
        ownerId: null,
      },
    );
    const made = await createShare(source.db, {
      viewId: view.id,
      recordId: "1",
      createdBy: source.actor,
      allowCopy: false,
    });
    token = made.token;
    shareId = made.id;
  }, 120_000);

  afterAll(async () => {
    await source.close();
  });

  it("opens on what the client's row holds, and writes what was changed there", async () => {
    const opened = await open();
    expect(opened.completes).not.toBeNull();
    if (!opened.completes) return;
    const shown = await rowShown(source.db, opened, opened.completes);
    expect(shown.values).toEqual({
      [label()]: "North well",
      [depth()]: "12",
      [feeds()]: [],
    });
    expect(await answered()).toBeNull();
    await writeAnswer(source.services(), opened, {
      values: { [depth()]: "15" },
      seen: { [depth()]: "12" },
    });
    expect(await inClient()).toEqual({ label: "North well", depth: 15 });
    expect(await answered()).not.toBeNull();
    expect(await source.steps("1")).toEqual(["applied"]);
    const write = await source.db
      .selectFrom("externalWrites")
      .select(["userId", "source"])
      .where("tableId", "=", source.tableId)
      .orderBy("requestedAt", "desc")
      .executeTakeFirstOrThrow();
    expect(write).toEqual({ userId: source.actor, source: `form:${shareId}` });
  });

  it("is refused over what the client changed since", async () => {
    const opened = await open();
    await source.client.query("update wells set label = 'Theirs' where id = 1");
    expect(
      await errorCode(
        writeAnswer(source.services(), opened, {
          values: { [label()]: "Mine" },
          seen: { [label()]: "North well" },
        }),
      ),
    ).toBe("source_conflict");
    expect((await inClient()).label).toBe("Theirs");
  });

  it("moves the key of a row, and refuses it over one put there since", async () => {
    const answer = (
      opened: Awaited<ReturnType<typeof open>>,
      values: string[],
      seen: string[],
    ) =>
      errorCode(
        writeAnswer(source.services(), opened, {
          values: { [feeds()]: values },
          seen: { [feeds()]: seen },
        }),
      );
    const fed = async () =>
      (await source.client.query("select feeds from wells where id = 1"))
        .rows[0] as { feeds: number | null };
    expect(await answer(await open(), ["7"], [])).toBe("ok");
    expect(await fed()).toEqual({ feeds: 7 });
    // Both read the row before either writes it.
    const [first, second] = [await open(), await open()];
    expect(await answer(first, ["8"], ["7"])).toBe("ok");
    expect(await answer(second, [], ["7"])).toBe("source_conflict");
    expect(await fed()).toEqual({ feeds: 8 });
  });

  it("asks nothing that the client row's state holds", async () => {
    const { db, tableId, actor } = source;
    const drawn = definitionOf(await loadTableCircuit(db, tableId));
    const table = await db
      .selectFrom("dataTables")
      .selectAll()
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    await saveTableCircuit(db, {
      userId: actor,
      tableId,
      circuit: {
        ...drawn,
        states: drawn.states.map((state) =>
          state.key === "submitted"
            ? { ...state, writable: true, writableFields: [depth()] }
            : state,
        ),
      },
      physicalName: table.physicalName,
      storage: "external",
      keyed: true,
    });
    const asked = async () => (await open()).fields;
    expect(await asked()).toEqual([label(), depth(), feeds()]);
    await transitionExternalRow(db, {
      userId: actor,
      role: "owner",
      table,
      rowId: "1",
      transitionKey: "submit",
      source: "test",
      depth: 0,
    });
    expect(await asked()).toEqual([depth()]);
  });

  it("stops once the client's row is gone", async () => {
    await source.client.query("update wells set id = 2 where id = 1");
    expect(await errorCode(open())).toBe("unknown_share");
    await source.client.query("update wells set id = 1 where id = 2");
    expect(await errorCode(open())).toBe("ok");
  });
});
