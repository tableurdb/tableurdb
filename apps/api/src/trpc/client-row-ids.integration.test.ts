/**
 * The rows of a client's table whose key is a text a screen hardly shows,
 * empty, or ended by a line break a file left: each is written, commented on
 * and deleted as the others are, and keeps nothing from those of its page.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeSettings } from "../settings.js";
import {
  type ClientSource,
  clientSource,
} from "../sources/client-source.test-helpers.js";
import {
  errorCode,
  joinBase,
  plainBrowsers,
  signedInBrowser,
} from "./caller.test-helpers.js";

const IDS = ["", "A", "B\r\n", "C\t1"];

describe("a client's row whose key is empty or holds a line break", () => {
  let source: ClientSource;
  let owner = "";

  const calls = async () =>
    (
      await signedInBrowser(
        plainBrowsers(() => source.db),
        source.db,
        owner,
      )
    ).call();

  beforeAll(async () => {
    source = await clientSource({
      name: "row_ids",
      table: "parts",
      tables: (role) => [
        "create table parts (code varchar(20) primary key, label text)",
        "insert into parts values ('', 'none'), ('A', 'one'), ('B' || chr(13) || chr(10), 'two'), ('C' || chr(9) || '1', 'three')",
        `grant select, insert, update, delete on parts to ${role}`,
      ],
      writes: { update: true, insert: true, delete: true },
      kept: ["Note"],
    });
    owner = (
      await source.db
        .insertInto("users")
        .values({ email: "owner@example.com", displayName: "Owner" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    await joinBase(source.db, {
      baseId: source.baseId,
      userId: owner,
      role: "owner",
    });
    await writeSettings(source.db, owner, { mfaScope: "admins" });
  }, 120_000);

  afterAll(async () => {
    await source.close();
  });

  it("is written, commented on, deleted and put back as any other", async () => {
    const { rows } = await calls();
    const { tableId } = source;
    const label = source.field("label");
    const note = source.kept[0] ?? "";
    const page = async () =>
      (await rows.read({ tableId })).rows.map((row) => [
        row.id,
        row[label],
        row[note],
      ]);
    expect((await page()).map(([id]) => id)).toEqual(IDS);

    await rows.updateMany({
      tableId,
      updates: IDS.map((rowId, index) => ({
        rowId,
        values: {
          [label]: `label ${String(index)}`,
          [note]: `note ${String(index)}`,
        },
      })),
    });
    const written = IDS.map((id, index) => [
      id,
      `label ${String(index)}`,
      `note ${String(index)}`,
    ]);
    expect(await page()).toEqual(written);

    for (const rowId of IDS) {
      await rows.addComment({ tableId, rowId, body: "seen" });
      expect((await rows.comments({ tableId, rowId })).comments).toHaveLength(
        1,
      );
    }
    // The grid asks for those of its whole page at once.
    expect(
      (await rows.commentCounts({ tableId, rowIds: IDS })).counts,
    ).toMatchObject(Object.fromEntries(IDS.map((id) => [id, 1])));

    await rows.deleteMany({ tableId, rowIds: IDS });
    expect(await page()).toEqual([]);
    await rows.restore({ tableId, rowIds: IDS });
    expect(await page()).toEqual(written);
  });

  it("is refused where no database keeps the text", async () => {
    const { rows } = await calls();
    expect(
      await errorCode(rows.comments({ tableId: source.tableId, rowId: "A\0" })),
    ).toBe("invalid_input");
  });
});
