/**
 * A person's notifications, through the real router on a migrated
 * database. A mute lifted on the settings: they no longer list it, what
 * it silenced reaches the person again, and no one lifts another's. And
 * the bell: its count is of what its list shows.
 */
import { type Database, readingUntil } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listNotifications } from "../notifications.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  joinBase,
  plainBrowsers,
  type TestBrowser,
} from "./caller.test-helpers.js";
import { appRouter } from "./router.js";

describe("a mute lifted", () => {
  let world: BaseWorld;
  let db: Database;
  let owner: TestBrowser;
  let viewer: TestBrowser;
  let viewerId = "";
  let baseId = "";
  let tableId = "";
  let rowId = "";

  const mutes = async (page: TestBrowser) =>
    (await page.call().notifications.preferences()).mutes;

  /** The owner names the viewer in a comment on the row. */
  const mention = () =>
    owner.call().rows.addComment({
      tableId,
      rowId,
      body: `@[Vera Viewer](${viewerId}) can you check this?`,
    });

  const mentionsHeard = async () =>
    (
      await viewer.call().notifications.list({ limit: 50 })
    ).notifications.filter((item) => item.kind === "mention").length;

  beforeAll(async () => {
    world = await baseWorld("notifications_router", "Clinic");
    ({ db, owner, viewer, viewerId, baseId } = world);
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Visits",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    rowId = (
      await owner.call().rows.insert({ tableId, values: { title: "Monday" } })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("lifts one's own mute: the settings no longer list it, and mentions there reach again", async () => {
    await viewer.call().notifications.addMute({ baseId });
    await viewer.call().notifications.addMute({ baseId, tableId });
    const [onBase] = (await mutes(viewer)).filter(
      (item) => item.tableId === null,
    );
    await mention();
    expect(await mentionsHeard()).toBe(0);

    expect(
      await viewer.call().notifications.removeMute({ id: onBase?.id ?? "" }),
    ).toEqual({ ok: true });
    expect((await mutes(viewer)).map((item) => item.tableId)).toEqual([
      tableId,
    ]);
    // The table's own mute still holds.
    await mention();
    expect(await mentionsHeard()).toBe(0);

    const [onTable] = await mutes(viewer);
    await viewer.call().notifications.removeMute({ id: onTable?.id ?? "" });
    expect(await mutes(viewer)).toEqual([]);
    await mention();
    expect(await mentionsHeard()).toBe(1);
  });

  it("lifts no one else's mute, answering as for one's own", async () => {
    await owner.call().notifications.addMute({ baseId });
    const [theirs] = await mutes(owner);
    expect(
      await viewer.call().notifications.removeMute({ id: theirs?.id ?? "" }),
    ).toEqual({ ok: true });
    expect((await mutes(owner)).map((item) => item.id)).toEqual([theirs?.id]);
    expect(
      await errorCode(
        plainBrowsers(() => db)()
          .call()
          .notifications.removeMute({ id: theirs?.id ?? "" }),
      ),
    ).toBe("UNAUTHORIZED");
    expect((await mutes(owner)).map((item) => item.id)).toEqual([theirs?.id]);
  });
});

describe("the bell", () => {
  let world: BaseWorld;
  let owner: TestBrowser;
  let viewer: TestBrowser;
  let viewerId = "";
  let visits = { tableId: "", rowId: "" };
  let stock = { tableId: "", rowId: "" };
  let annexId = "";

  /** A table with one row, in `baseId`. */
  const tableIn = async (baseId: string, name: string) => {
    const tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name,
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    const rowId = (
      await owner.call().rows.insert({ tableId, values: { title: "Monday" } })
    ).id;
    return { tableId, rowId };
  };

  /** The owner names the viewer in a comment on the table's row. */
  const mention = (where: { tableId: string; rowId: string }) =>
    owner.call().rows.addComment({
      ...where,
      body: `@[Vera Viewer](${viewerId}) can you check this?`,
    });

  /** What the bell lists is about, newest first, and the count beside it. */
  const bell = async (limit = 50) => {
    const { notifications, unread } = await viewer
      .call()
      .notifications.list({ limit });
    return {
      listed: notifications.map((item) => {
        if (item.tableId === null) return "no table";
        return item.tableId === visits.tableId ? "Visits" : "Stock";
      }),
      unread,
    };
  };

  beforeAll(async () => {
    world = await baseWorld("notifications_bell", "Clinic");
    ({ owner, viewer, viewerId } = world);
    visits = await tableIn(world.baseId, "Visits");
    annexId = (await owner.call().catalog.createBase({ name: "Annex" })).id;
    stock = await tableIn(annexId, "Stock");
    await joinBase(world.db, {
      baseId: annexId,
      userId: viewerId,
      role: "viewer",
    });
    // The oldest is about no table, as a notice about a base or an account
    // is. Written by hand: nothing a viewer is told names none.
    await world.db
      .insertInto("notifications")
      .values({
        userId: viewerId,
        kind: "role_given",
        actorId: world.ownerId,
        data: { baseId: world.baseId, base: "Clinic", role: "viewer" },
      })
      .execute();
    await mention(visits);
    await mention(visits);
    await mention(stock);
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("counts what it lists", async () => {
    expect(await bell()).toEqual({
      listed: ["Stock", "Visits", "Visits", "no table"],
      unread: 4,
    });
  });

  it("neither lists nor counts a table its person no longer reads, and leaves it no place in the list", async () => {
    await owner.call().catalog.revoke({ baseId: annexId, userId: viewerId });
    try {
      // What is about no table stays, in the list and in the count.
      expect(await bell()).toEqual({
        listed: ["Visits", "Visits", "no table"],
        unread: 3,
      });
      // The newest is about the table no longer read: the one place asked
      // for goes to the newest that is shown.
      expect(await bell(1)).toEqual({ listed: ["Visits"], unread: 3 });
    } finally {
      await joinBase(world.db, {
        baseId: annexId,
        userId: viewerId,
        role: "viewer",
      });
    }
    expect((await bell()).unread).toBe(4);
  });

  it("neither lists nor counts a table in the trash, or of a base there, until it is put back", async () => {
    await owner.call().catalog.deleteTable({ tableId: visits.tableId });
    try {
      expect(await bell()).toEqual({
        listed: ["Stock", "no table"],
        unread: 2,
      });
    } finally {
      await owner.call().catalog.restore({ kind: "table", id: visits.tableId });
    }
    await owner.call().catalog.deleteBase({ baseId: annexId });
    try {
      expect(await bell()).toEqual({
        listed: ["Visits", "Visits", "no table"],
        unread: 3,
      });
    } finally {
      await owner.call().catalog.restore({ kind: "base", id: annexId });
    }
    expect(await bell()).toEqual({
      listed: ["Stock", "Visits", "Visits", "no table"],
      unread: 4,
    });
  });

  it("counts the unread alone, whatever the list is asked for", async () => {
    const { notifications } = await viewer
      .call()
      .notifications.list({ limit: 50 });
    await viewer.call().notifications.markRead({
      ids: notifications
        .filter((item) => item.tableId === stock.tableId)
        .map((item) => item.id),
    });
    expect(await bell()).toEqual({
      listed: ["Stock", "Visits", "Visits", "no table"],
      unread: 3,
    });
    const waiting = await viewer
      .call()
      .notifications.list({ limit: 1, unreadOnly: true });
    expect(waiting.notifications).toHaveLength(1);
    expect(waiting.unread).toBe(3);
    await viewer.call().notifications.markRead({});
    expect(
      await viewer.call().notifications.list({ limit: 1, unreadOnly: true }),
    ).toEqual({ notifications: [], unread: 0, next: null });
  });

  it("is read again by every page of whom reads a notice, and by no one else's", async () => {
    const { id } = await world.db
      .insertInto("notifications")
      .values({ userId: world.viewerId, kind: "mention", data: null })
      .returning("id")
      .executeTakeFirstOrThrow();
    const { bus, published } = recordingBus();
    const reads = () =>
      appRouter
        .createCaller({ ...viewer.context(), bus })
        .notifications.markRead({});
    await reads();
    const told = {
      channel: `grid:${world.viewerId}`,
      message: { type: "notification", channel: world.viewerId },
    };
    expect(published).toEqual([told]);
    // Nothing was left to read: nothing changed for the other pages.
    await reads();
    expect(published).toEqual([told]);
    await world.db.deleteFrom("notifications").where("id", "=", id).execute();
  });

  it("reads back to its first notification, page after page, those written together included", async () => {
    // A burst is one instant, and a page ends inside it.
    await world.db
      .insertInto("notifications")
      .values(
        Array.from({ length: 5 }, (_, index) => ({
          userId: viewerId,
          kind: "automation" as const,
          tableId: visits.tableId,
          data: { name: "Burst", message: String(index) },
        })),
      )
      .execute();
    type Asked = { limit: number; unreadOnly?: boolean };
    const readBack = async (asked: Asked) => {
      const pages: string[][] = [];
      let cursor: string | undefined;
      do {
        const page = await viewer
          .call()
          .notifications.list({ ...asked, cursor });
        pages.push(page.notifications.map((item) => item.id));
        cursor = page.next ?? undefined;
      } while (cursor && pages.length < 20);
      return pages;
    };
    const [whole] = await readBack({ limit: 100 });
    expect(whole).toHaveLength(9);
    const pages = await readBack({ limit: 2 });
    expect(pages.map((page) => page.length)).toEqual([2, 2, 2, 2, 1]);
    expect(pages.flat()).toEqual(whole);
    // The last page is full, and nothing is before it.
    expect((await readBack({ limit: 3 })).map((page) => page.length)).toEqual([
      3, 3, 3,
    ]);
    expect((await readBack({ limit: 2, unreadOnly: true })).flat()).toEqual(
      whole?.slice(0, 5),
    );
  });

  it("ends with whoever opened it, and logs no error for that", async () => {
    const logged: unknown[] = [];
    await expect(
      readingUntil(AbortSignal.abort(), () =>
        listNotifications(
          world.db,
          viewerId,
          { limit: 50, unreadOnly: false },
          (error) => logged.push(error),
        ),
      ),
    ).rejects.toMatchObject({ code: "request_closed" });
    expect(logged).toEqual([]);
  });

  it("refuses a cursor it did not give", async () => {
    for (const cursor of ["", "30", "2026-12-25~1", "x' or true --"]) {
      expect(
        await errorCode(viewer.call().notifications.list({ limit: 2, cursor })),
      ).toBe("BAD_REQUEST");
    }
  });
});
