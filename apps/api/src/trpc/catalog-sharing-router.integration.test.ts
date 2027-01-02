/**
 * What leaves a base by a link or a feed, through the real router on a
 * migrated database: a view's links and a base's, listed to who may make
 * them and revoked by them, and a person's own feed of a calendar.
 */
import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAudit } from "../data/audit-context.js";
import { calendarFeedDocument } from "../data/calendar-feeds.js";
import { writeSettings } from "../settings.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  joinBase,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const NOWHERE = "00000000-0000-4000-8000-000000000001";

describe("the links and feeds of a base", () => {
  let world: BaseWorld;
  let editor: TestBrowser;
  let editorId = "";
  let stranger: TestBrowser;
  let visitor: TestBrowser;
  let tableId = "";
  let gridId = "";
  let calendarId = "";

  beforeAll(async () => {
    world = await baseWorld("catalog_sharing", "Ledger");
    const browsers = plainBrowsers(() => world.db);
    const suffix = randomBytes(6).toString("hex");
    editor = browsers();
    editorId = await signUpProved(editor, world.db, {
      email: `editor-${suffix}@example.org`,
      displayName: "Eddie Editor",
      password: PASSWORD,
    });
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: editorId,
      role: "editor",
    });
    stranger = browsers();
    await signUpProved(stranger, world.db, {
      email: `stranger-${suffix}@example.org`,
      displayName: "Sam Stranger",
      password: PASSWORD,
    });
    visitor = browsers();
    tableId = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Visits",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "day", label: "Day", fieldType: "date" },
        ],
      })
    ).id;
    await world.owner.call().rows.insert({
      tableId,
      values: { title: "Audit", day: "2026-12-07" },
    });
    gridId = (
      await world.owner
        .call()
        .catalog.createView({ tableId, name: "Public", viewType: "grid" })
    ).id;
    calendarId = (
      await world.owner
        .call()
        .catalog.createView({ tableId, name: "Agenda", viewType: "calendar" })
    ).id;
    await world.owner.call().catalog.updateView({
      viewId: calendarId,
      config: { startColumn: "day" },
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  describe("a view's links", () => {
    it("lists them to who may publish the view, newest first, with what guards each", async () => {
      const open = await world.owner
        .call()
        .catalog.createShare({ viewId: gridId });
      const guarded = await world.owner.call().catalog.createShare({
        viewId: gridId,
        password: "a long passphrase",
        allowCopy: true,
      });
      const { shares } = await editor.call().catalog.shares({ viewId: gridId });
      expect(shares.slice(0, 2)).toMatchObject([
        {
          id: guarded.id,
          protected: true,
          allowCopy: true,
          revoked: false,
          createdBy: "Olive Owner",
        },
        { id: open.id, protected: false, allowCopy: false, revoked: false },
      ]);
    });

    it("is refused to a member who may not publish, and answered to a stranger as a view that is not there", async () => {
      expect(
        await errorCode(world.viewer.call().catalog.shares({ viewId: gridId })),
      ).toBe("access_denied");
      expect(
        await errorCode(stranger.call().catalog.shares({ viewId: gridId })),
      ).toBe("unknown_view");
      expect(
        await errorCode(stranger.call().catalog.shares({ viewId: NOWHERE })),
      ).toBe("unknown_view");
    });

    it("stops a revoked link at once, and lists it as revoked", async () => {
      const link = await world.owner
        .call()
        .catalog.createShare({ viewId: gridId });
      expect(
        (await visitor.call().share.rows({ token: link.token, limit: 10 }))
          .total,
      ).toBe(1);
      expect(
        await editor.call().catalog.revokeShare({ shareId: link.id }),
      ).toEqual({ ok: true });
      expect(
        await errorCode(
          visitor.call().share.rows({ token: link.token, limit: 10 }),
        ),
      ).toBe("unknown_share");
      const { shares } = await world.owner
        .call()
        .catalog.shares({ viewId: gridId });
      expect(shares.find((share) => share.id === link.id)?.revoked).toBe(true);
    });

    it("is not revoked by a member who may not publish, nor by a stranger, who is told no such link exists", async () => {
      const link = await world.owner
        .call()
        .catalog.createShare({ viewId: gridId });
      expect(
        await errorCode(
          world.viewer.call().catalog.revokeShare({ shareId: link.id }),
        ),
      ).toBe("access_denied");
      expect(
        await errorCode(
          stranger.call().catalog.revokeShare({ shareId: link.id }),
        ),
      ).toBe("no_row");
      expect(
        await errorCode(
          stranger.call().catalog.revokeShare({ shareId: NOWHERE }),
        ),
      ).toBe("no_row");
      expect(
        (await visitor.call().share.rows({ token: link.token, limit: 10 }))
          .total,
      ).toBe(1);
    });
  });

  describe("a link its author changes", () => {
    const opened = async (token: string, access?: string) =>
      (await visitor.call().share.open({ token, access })).locked;
    const listed = async (id: string, who = world.owner) =>
      (await who.call().catalog.shares({ viewId: gridId })).shares.find(
        (share) => share.id === id,
      );

    it("keeps its address, and asks its new password of who gave the last one", async () => {
      const { id, token } = await world.owner.call().catalog.createShare({
        viewId: gridId,
        password: "a long passphrase",
        expiresInDays: 7,
      });
      const { access } = await visitor
        .call()
        .share.unlock({ token, password: "a long passphrase" });
      expect(await opened(token, access ?? undefined)).toBe(false);

      await world.owner
        .call()
        .catalog.changeShare({ shareId: id, password: "another passphrase" });
      expect(await opened(token, access ?? undefined)).toBe(true);
      expect(
        (
          await visitor
            .call()
            .share.unlock({ token, password: "a long passphrase" })
        ).locked,
      ).toBe(true);
      expect(
        (
          await visitor
            .call()
            .share.unlock({ token, password: "another passphrase" })
        ).locked,
      ).toBe(false);

      await world.owner
        .call()
        .catalog.changeShare({ shareId: id, password: null });
      expect(await opened(token)).toBe(false);
    });

    it("changes what is named and leaves the rest", async () => {
      const { id, token } = await world.owner.call().catalog.createShare({
        viewId: gridId,
        password: "a long passphrase",
        expiresInDays: 7,
        embedOrigins: ["https://portal.example.com"],
      });
      const before = await listed(id);
      await world.owner
        .call()
        .catalog.changeShare({ shareId: id, allowCopy: true });
      expect(await listed(id)).toEqual({ ...before, allowCopy: true });
      await world.owner
        .call()
        .catalog.changeShare({ shareId: id, embedOrigins: [] });
      expect(await listed(id)).toEqual({
        ...before,
        allowCopy: true,
        embedOrigins: [],
      });
      await world.owner
        .call()
        .catalog.changeShare({ shareId: id, expiresInDays: 30 });
      const after = await listed(id);
      expect(
        Date.parse(after?.expiresAt ?? "") -
          Date.parse(before?.expiresAt ?? ""),
      ).toBeGreaterThan(22 * 86_400_000);
      expect(after?.protected).toBe(true);
      expect(await opened(token)).toBe(true);
    });

    it("opens again past its end once it is given another, and never once revoked", async () => {
      const { id, token } = await world.owner
        .call()
        .catalog.createShare({ viewId: gridId, expiresInDays: 1 });
      await withAudit(
        world.db,
        { userId: world.ownerId, source: "test" },
        (tx) =>
          tx
            .updateTable("delegatedAccesses")
            .set({ endsAt: new Date(Date.now() - 86_400_000) })
            .where("id", "=", id)
            .execute(),
      );
      expect(await errorCode(opened(token))).toBe("unknown_share");
      await world.owner
        .call()
        .catalog.changeShare({ shareId: id, expiresInDays: null });
      expect(await opened(token)).toBe(false);
      await world.owner.call().catalog.revokeShare({ shareId: id });
      expect(
        await errorCode(
          world.owner
            .call()
            .catalog.changeShare({ shareId: id, expiresInDays: 7 }),
        ),
      ).toBe("no_row");
    });

    it("is changed by nobody else, who may still revoke it", async () => {
      const { id, token } = await world.owner.call().catalog.createShare({
        viewId: gridId,
        password: "a long passphrase",
      });
      expect((await listed(id))?.mine).toBe(true);
      expect((await listed(id, editor))?.mine).toBe(false);
      for (const [who, code] of [
        [editor, "access_denied"],
        [world.viewer, "access_denied"],
        [stranger, "no_row"],
      ] as const) {
        expect(
          await errorCode(
            who.call().catalog.changeShare({ shareId: id, password: null }),
          ),
        ).toBe(code);
      }
      expect(await opened(token)).toBe(true);
      expect(
        await errorCode(
          stranger.call().catalog.changeShare({ shareId: NOWHERE }),
        ),
      ).toBe("no_row");
      await editor.call().catalog.revokeShare({ shareId: id });
      expect(await errorCode(opened(token))).toBe("unknown_share");
    });

    it("is changed no more by an author who lost the right to make it", async () => {
      const as = (role: "editor" | "viewer") =>
        joinBase(world.db, { baseId: world.baseId, userId: editorId, role });
      const { id } = await editor
        .call()
        .catalog.createShare({ viewId: gridId });
      await as("viewer");
      try {
        expect(
          await errorCode(
            editor.call().catalog.changeShare({ shareId: id, allowCopy: true }),
          ),
        ).toBe("access_denied");
      } finally {
        await as("editor");
      }
      expect(
        await editor
          .call()
          .catalog.changeShare({ shareId: id, allowCopy: true }),
      ).toEqual({ ok: true });
    });

    it("is one line of the trail, which says when its password was given or taken off", async () => {
      const { id } = await world.owner
        .call()
        .catalog.createShare({ viewId: gridId });
      const trail = async () =>
        (
          await sql<{
            oldValue: Record<string, unknown> | null;
            newValue: Record<string, unknown>;
          }>`select old_value, new_value from audit_events where catalog_table = 'delegated_accesses' and new_value ->> 'id' = ${id} order by occurred_at`.execute(
            world.db,
          )
        ).rows;
      await world.owner.call().catalog.changeShare({
        shareId: id,
        password: "a long passphrase",
        expiresInDays: 30,
        allowCopy: true,
      });
      await world.owner
        .call()
        .catalog.changeShare({ shareId: id, password: null });
      // Nothing to change is nothing to say.
      await world.owner.call().catalog.changeShare({ shareId: id });
      const [made, changed, open, ...more] = await trail();
      expect(more).toEqual([]);
      expect(made?.newValue.password_changed_at).toBeNull();
      expect(changed?.oldValue?.password_changed_at).toBeNull();
      expect(changed?.newValue).toMatchObject({
        password_changed_at: expect.any(String),
        allow_copy: true,
      });
      expect(changed?.newValue.ends_at).not.toBe(changed?.oldValue?.ends_at);
      expect(open?.newValue.password_changed_at).toBeNull();
      expect(JSON.stringify([made, changed, open])).not.toContain("argon2");
    });
  });

  describe("a base's links", () => {
    it("lists them to the base's managers, a revoked one marked", async () => {
      const kept = await world.owner.call().catalog.createBaseShare({
        baseId: world.baseId,
        password: "a long passphrase",
      });
      const dropped = await world.owner
        .call()
        .catalog.createBaseShare({ baseId: world.baseId });
      await world.owner.call().catalog.revokeShare({ shareId: dropped.id });
      const { shares } = await world.owner
        .call()
        .catalog.baseShares({ baseId: world.baseId });
      expect(shares).toHaveLength(2);
      expect(shares).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: kept.id,
            protected: true,
            revoked: false,
            createdBy: "Olive Owner",
          }),
          expect.objectContaining({ id: dropped.id, revoked: true }),
        ]),
      );
      expect(
        await errorCode(
          visitor.call().share.openBase({ token: dropped.token }),
        ),
      ).toBe("unknown_share");
    });

    it("are listed to nobody who does not manage the base", async () => {
      for (const who of [world.viewer, editor, stranger]) {
        expect(
          await errorCode(
            who.call().catalog.baseShares({ baseId: world.baseId }),
          ),
        ).toBe("access_denied");
      }
    });

    it("is not revoked by a member who may publish a view but not manage the base", async () => {
      const link = await world.owner
        .call()
        .catalog.createBaseShare({ baseId: world.baseId });
      expect(
        await errorCode(
          editor.call().catalog.revokeShare({ shareId: link.id }),
        ),
      ).toBe("access_denied");
      expect(
        (await visitor.call().share.openBase({ token: link.token })).locked,
      ).toBe(false);
    });

    it("are changed by their author: a password and an end, no site to frame it", async () => {
      const { id, token } = await world.owner
        .call()
        .catalog.createBaseShare({ baseId: world.baseId });
      await world.owner
        .call()
        .catalog.changeShare({ shareId: id, password: "a long passphrase" });
      expect((await visitor.call().share.openBase({ token })).locked).toBe(
        true,
      );
      for (const change of [
        { allowCopy: true },
        { embedOrigins: ["https://portal.example.com"] },
      ]) {
        expect(
          await errorCode(
            world.owner.call().catalog.changeShare({ shareId: id, ...change }),
          ),
        ).toBe("invalid_input");
      }
      expect(
        await errorCode(
          editor.call().catalog.changeShare({ shareId: id, password: null }),
        ),
      ).toBe("access_denied");
      await world.owner.call().catalog.revokeShare({ shareId: id });
    });
  });

  describe("a person's feed of a calendar", () => {
    it("is none until made, is the person's own, and is none again once revoked", async () => {
      expect(
        await world.owner.call().catalog.calendarFeed({ viewId: calendarId }),
      ).toEqual({ feed: null });
      const { url } = await world.owner
        .call()
        .catalog.renewCalendarFeed({ viewId: calendarId });
      expect(url).toMatch(/^https:\/\/grid\.example\.org\/ical\/tdbcal_/);
      const { feed } = await world.owner
        .call()
        .catalog.calendarFeed({ viewId: calendarId });
      expect(feed?.createdAt).toBeInstanceOf(Date);
      expect(feed?.lastUsedAt).toBeNull();
      // A viewer exports what they read: their feed is theirs to make.
      expect(
        await world.viewer.call().catalog.calendarFeed({ viewId: calendarId }),
      ).toEqual({ feed: null });
      await world.owner
        .call()
        .catalog.revokeCalendarFeed({ viewId: calendarId });
      expect(
        await world.owner.call().catalog.calendarFeed({ viewId: calendarId }),
      ).toEqual({ feed: null });
    });

    it("is asked of a calendar only, and answered to a stranger as a view that is not there", async () => {
      expect(
        await errorCode(
          world.owner.call().catalog.calendarFeed({ viewId: gridId }),
        ),
      ).toBe("invalid_view");
      const mine = await world.owner.call().catalog.createView({
        tableId,
        name: "My agenda",
        viewType: "calendar",
        personal: true,
      });
      expect(
        await errorCode(
          world.viewer.call().catalog.calendarFeed({ viewId: mine.id }),
        ),
      ).toBe("unknown_view");
      expect(
        await errorCode(
          stranger.call().catalog.calendarFeed({ viewId: calendarId }),
        ),
      ).toBe("unknown_view");
    });

    it("is read, and made again, only while its person may take rows out", async () => {
      const { url } = await world.viewer
        .call()
        .catalog.renewCalendarFeed({ viewId: calendarId });
      const token = /\/ical\/(tdbcal_[A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "";
      const read = () =>
        calendarFeedDocument(world.db, token, "https://grid.example.org");
      expect(await read()).toContain("BEGIN:VCALENDAR");
      // A reader takes nothing out of the base: the feed made before says
      // nothing, and none is made again.
      const as = (role: "reader" | "viewer") =>
        joinBase(world.db, {
          baseId: world.baseId,
          userId: world.viewerId,
          role,
        });
      await as("reader");
      try {
        expect(await read()).toBeNull();
        expect(
          await errorCode(
            world.viewer
              .call()
              .catalog.renewCalendarFeed({ viewId: calendarId }),
          ),
        ).toBe("access_denied");
      } finally {
        await as("viewer");
      }
      expect(await read()).toContain("BEGIN:VCALENDAR");
    });

    it("says nothing while its base is in the trash, and again once it is put back", async () => {
      const { url } = await world.viewer
        .call()
        .catalog.renewCalendarFeed({ viewId: calendarId });
      const token = /\/ical\/(tdbcal_[A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "";
      const read = () =>
        calendarFeedDocument(world.db, token, "https://grid.example.org");
      expect(await read()).toContain("BEGIN:VCALENDAR");
      // A base in the trash keeps its roles, the viewer's too, and its
      // table its own mark: it is the base that says nothing is read.
      await world.owner.call().catalog.deleteBase({ baseId: world.baseId });
      try {
        expect(await read()).toBeNull();
      } finally {
        await world.owner
          .call()
          .catalog.restore({ kind: "base", id: world.baseId });
      }
      expect(await read()).toContain("BEGIN:VCALENDAR");
    });

    it("tells its person when it was last read, to the minute", async () => {
      const { url } = await world.owner
        .call()
        .catalog.renewCalendarFeed({ viewId: calendarId });
      const token = /\/ical\/(tdbcal_[A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "";
      const readAt = (at: string) =>
        calendarFeedDocument(
          world.db,
          token,
          "https://grid.example.org",
          new Date(at),
        );
      const lastUsed = async () =>
        (
          await world.owner.call().catalog.calendarFeed({ viewId: calendarId })
        ).feed?.lastUsedAt?.toISOString();
      await readAt("2026-03-02T10:00:00.000Z");
      expect(await lastUsed()).toBe("2026-03-02T10:00:00.000Z");
      // Read again within the minute: not written each time.
      await readAt("2026-03-02T10:00:40.000Z");
      expect(await lastUsed()).toBe("2026-03-02T10:00:00.000Z");
      await readAt("2026-03-02T10:01:30.000Z");
      expect(await lastUsed()).toBe("2026-03-02T10:01:30.000Z");
      await world.owner
        .call()
        .catalog.revokeCalendarFeed({ viewId: calendarId });
    });

    describe("of a table with starts, ends and other names", () => {
      const NOW = new Date("2026-06-15T12:00:00.000Z");
      let planId = "";

      const day = (offset: number) =>
        new Date(NOW.getTime() + offset * 86_400_000)
          .toISOString()
          .slice(0, 10);

      /** The feed of a calendar with these settings, line by line. */
      async function told(
        config: Record<string, unknown>,
        now: Date,
        tableId = planId,
      ): Promise<string[]> {
        const view = await world.owner.call().catalog.createView({
          tableId,
          name: "Plan",
          viewType: "calendar",
          config: { startColumn: "starts", ...config },
        });
        const { url } = await world.owner
          .call()
          .catalog.renewCalendarFeed({ viewId: view.id });
        const token = /\/ical\/(tdbcal_[A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "";
        const document = await calendarFeedDocument(
          world.db,
          token,
          "https://grid.example.org",
          now,
        );
        return (document ?? "").split("\r\n");
      }

      /** Each event's name. */
      async function named(
        config: Record<string, unknown>,
        now = NOW,
        tableId = planId,
      ) {
        const lines = await told(config, now, tableId);
        return lines
          .filter((line) => line.startsWith("SUMMARY:"))
          .map((line) => line.slice("SUMMARY:".length));
      }

      beforeAll(async () => {
        const owner = world.owner.call();
        planId = (
          await owner.catalog.createTable({
            baseId: world.baseId,
            name: "Plans",
            columns: [
              { name: "title", label: "Title", fieldType: "text" },
              { name: "starts", label: "Starts", fieldType: "date" },
              { name: "ends", label: "Ends", fieldType: "date" },
              { name: "spent", label: "Spent", fieldType: "duration" },
              { name: "who", label: "Who", fieldType: "user" },
              { name: "call", label: "Call", fieldType: "datetime" },
            ],
          })
        ).id;
        await owner.rows.insertMany({
          tableId: planId,
          rows: [
            { title: "Gone", starts: day(-300), ends: day(-200) },
            { title: "Running", starts: day(-300), ends: day(30) },
            { title: "Before", starts: day(-10), spent: 5400 },
            {
              title: "Today",
              starts: day(0),
              ends: day(2),
              who: [world.viewerId],
              call: "2026-06-15T22:30:00.000Z",
            },
            { starts: day(3) },
            { title: "Later", starts: day(9) },
            { title: "Too far", starts: day(900) },
            { title: "No day" },
          ],
        });
      });

      it("keeps a row that still runs, however long ago it began, when the view says where rows end", async () => {
        expect(await named({ endColumn: "ends" })).toEqual([
          "Running",
          "Today",
          "#5",
          "Later",
          "Before",
        ]);
        expect(await named({})).toEqual(["Today", "#5", "Later", "Before"]);
      });

      it("names each row as the calendar does: by the view's field in its own words, else by its number", async () => {
        expect(await named({ titleColumn: "spent" })).toEqual([
          "#4",
          "#5",
          "#6",
          "1:30",
        ]);
        expect(await named({ titleColumn: "who" })).toEqual([
          "Vera Viewer",
          "#5",
          "#6",
          "#3",
        ]);
      });

      describe("saying more of each row", () => {
        let viewId = "";
        let read: () => Promise<string[]>;

        const say = (change: { place?: string | null; says?: string[] }) =>
          world.owner.call().catalog.changeCalendarFeed({ viewId, ...change });
        /** What the event of this name says, by property. */
        const event = async (summary: string) => {
          const lines = await read();
          const at = lines.indexOf(`SUMMARY:${summary}`);
          return lines
            .slice(at + 1, lines.indexOf("END:VEVENT", at))
            .filter((line) => !line.startsWith("URL:"));
        };

        const todayId = async () => {
          const { rows } = await world.owner.call().rows.read({
            tableId: planId,
            limit: 1,
            filter: {
              conjunction: "and",
              conditions: [{ column: "title", op: "is", value: "Today" }],
            },
          });
          return rows[0]?.id ?? "";
        };

        beforeAll(async () => {
          const view = await world.owner.call().catalog.createView({
            tableId: planId,
            name: "Plan",
            viewType: "calendar",
            config: { startColumn: "starts" },
          });
          viewId = view.id;
          const { url } = await world.owner
            .call()
            .catalog.renewCalendarFeed({ viewId });
          const token = /\/ical\/(tdbcal_[A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "";
          read = async () =>
            (
              (await calendarFeedDocument(
                world.db,
                token,
                "https://grid.example.org",
                NOW,
              )) ?? ""
            )
              // Long lines are folded: one property, one line.
              .replaceAll("\r\n ", "")
              .split("\r\n");
        });

        it("says nothing more until its person chooses", async () => {
          expect(await event("Today")).toEqual([]);
          const { feed } = await world.owner
            .call()
            .catalog.calendarFeed({ viewId });
          expect(feed).toMatchObject({ place: null, says: [] });
          expect(feed?.fields).toContain("who");
        });

        it("says the place, then each field in the order chosen, as the screen does", async () => {
          await say({ place: "title", says: ["who", "call", "spent"] });
          expect(await event("Today")).toEqual([
            "LOCATION:Today",
            "DESCRIPTION:Who: Vera Viewer\\nCall: 15/06/2026\\, 22:30 UTC",
          ]);
          expect(await event("Before")).toEqual([
            "LOCATION:Before",
            "DESCRIPTION:Spent: 1:30",
          ]);
          // A row that holds none of it says none of it.
          expect(await event("#5")).toEqual([]);
          // What is not named in a change stays; twice the same is once.
          await say({ says: ["spent", "spent"] });
          const { feed } = await world.owner
            .call()
            .catalog.calendarFeed({ viewId });
          expect(feed).toMatchObject({ place: "title", says: ["spent"] });
          await say({ place: null });
          expect(await event("Before")).toEqual(["DESCRIPTION:Spent: 1:30"]);
        });

        it("goes on saying a field renamed, and not one deleted or made after it", async () => {
          const owner = world.owner.call();
          const add = (name: string, fieldType: "text" | "place") =>
            owner.catalog.addColumn({
              tableId: planId,
              name,
              label: name,
              fieldType,
            });
          await add("room", "text");
          await add("point", "place");
          await owner.rows.updateMany({
            tableId: planId,
            updates: [
              {
                rowId: await todayId(),
                values: {
                  room: `B${"é".repeat(700)}`,
                  point: "48.8566,2.3522",
                },
              },
            ],
          });
          await say({ place: "point", says: ["room"] });
          const [location, geo, description] = await event("Today");
          expect(location).toBe("LOCATION:48.8566\\, 2.3522");
          expect(geo).toBe("GEO:48.8566;2.3522");
          // A long text is told up to a point.
          expect(description).toBe(`DESCRIPTION:room: B${"é".repeat(498)}…`);
          await owner.catalog.updateColumn({
            tableId: planId,
            name: "room",
            label: "Room",
          });
          expect((await event("Today"))[2]).toMatch(/^DESCRIPTION:Room: B/);
          await owner.catalog.deleteColumn({ tableId: planId, name: "room" });
          expect(await event("Today")).toEqual([location, geo]);
        });

        it("says a file by its name, and a row's state by its word", async () => {
          const owner = world.owner.call();
          for (const [name, label, fieldType] of [
            ["papers", "Papers", "attachment"],
            ["step", "Step", "row_state"],
          ] as const) {
            await owner.catalog.addColumn({
              tableId: planId,
              name,
              label,
              fieldType,
            });
          }
          const keys = ["plan", "menu"].map(
            (name) => `att${randomBytes(16).toString("hex")}${name}`,
          );
          await withAudit(
            world.db,
            { userId: world.ownerId, source: "web" },
            (tx) =>
              tx
                .insertInto("attachments")
                .values(
                  keys.map((key) => ({
                    key,
                    tableId: planId,
                    filename: `${key.slice(-4)}.pdf`,
                    mime: "application/pdf",
                    size: 1,
                    createdBy: world.ownerId,
                  })),
                )
                .execute(),
          );
          await owner.rows.updateMany({
            tableId: planId,
            updates: [{ rowId: await todayId(), values: { papers: keys } }],
          });
          await say({ place: null, says: ["papers", "step"] });
          expect(await event("Today")).toEqual([
            "DESCRIPTION:Papers: plan.pdf\\, menu.pdf\\nStep: Draft",
          ]);
          // In its person's language, as the calendar's own page says it.
          await owner.auth.setLanguage({ locale: "fr" });
          await say({ says: ["step"] });
          const [told] = await event("Today");
          await owner.auth.setLanguage({ locale: "en" });
          expect(told).toMatch(/^DESCRIPTION:Step.*: Brouillon$/);
        });

        it("keeps what it says when its address is renewed, and forgets it once revoked", async () => {
          await say({ place: null, says: ["spent"] });
          const { feed } = await world.owner
            .call()
            .catalog.calendarFeed({ viewId });
          expect(feed?.says).toEqual(["spent"]);
          await world.owner.call().catalog.renewCalendarFeed({ viewId });
          const after = await world.owner
            .call()
            .catalog.calendarFeed({ viewId });
          expect(after.feed?.says).toEqual(["spent"]);
          await world.owner.call().catalog.revokeCalendarFeed({ viewId });
          expect(await errorCode(say({ says: [] }))).toBe("no_row");
          await world.owner.call().catalog.renewCalendarFeed({ viewId });
          const anew = await world.owner
            .call()
            .catalog.calendarFeed({ viewId });
          expect(anew.feed?.says).toEqual([]);
        });

        it("is each person's own, takes the table's fields alone, and is on the trail", async () => {
          const viewer = world.viewer.call();
          await viewer.catalog.renewCalendarFeed({ viewId });
          await say({ says: ["spent"] });
          const { feed } = await viewer.catalog.calendarFeed({ viewId });
          expect(feed?.says).toEqual([]);
          expect(await errorCode(say({ says: ["nothing"] }))).toBe(
            "unknown_column",
          );
          expect(await errorCode(say({ place: "nothing" }))).toBe(
            "unknown_column",
          );
          expect(
            await errorCode(
              say({ says: Array.from({ length: 11 }, () => "x") }),
            ),
          ).not.toBe("ok");
          const events = await world.db
            .selectFrom("auditEvents")
            .select(["userId", "oldValue", "newValue"])
            .where("catalogTable", "=", "delegated_accesses")
            .where("tableId", "=", planId)
            .where("action", "=", "catalog")
            .orderBy("occurredAt", "desc")
            .orderBy("id", "desc")
            .limit(1)
            .execute();
          expect(events[0]?.userId).toBe(world.ownerId);
          expect(events[0]?.oldValue).toMatchObject({ said_fields: null });
          expect(JSON.stringify(events[0]?.newValue)).toMatch(
            /"said_fields":\["[0-9a-f-]{36}"\]/,
          );
          expect(JSON.stringify(events[0])).not.toContain("secret_hash");
        });
      });

      it("tells an instant where the instance is", async () => {
        const call = async () => (await named({ titleColumn: "call" }))[0];
        expect(await call()).toBe("15/06/2026\\, 22:30 UTC");
        await writeSettings(world.db, world.ownerId, {
          defaultTimeZone: "Europe/Paris",
        });
        try {
          expect(await call()).toBe("16/06/2026\\, 00:30");
        } finally {
          await writeSettings(world.db, world.ownerId, {
            defaultTimeZone: "UTC",
          });
        }
      });

      it("ends a row on the day its calendar does, though one date keeps a time and the other none", async () => {
        const ends = async (startColumn: string, endColumn: string) => {
          const lines = await told({ startColumn, endColumn }, NOW);
          const at = lines.indexOf("SUMMARY:Today");
          return lines
            .slice(0, at)
            .filter((line) => /^DT(START|END)/.test(line))
            .slice(-2);
        };
        await writeSettings(world.db, world.ownerId, {
          defaultTimeZone: "Europe/Paris",
        });
        try {
          // Until half past midnight on the 16th there, a day's end is the
          // day after its last; then from that moment to the end of the 17th.
          expect(await ends("starts", "call")).toEqual([
            "DTSTART;VALUE=DATE:20260615",
            "DTEND;VALUE=DATE:20260617",
          ]);
          expect(await ends("call", "ends")).toEqual([
            "DTSTART:20260615T223000Z",
            "DTEND:20260617T220000Z",
          ]);
        } finally {
          await writeSettings(world.db, world.ownerId, {
            defaultTimeZone: "UTC",
          });
        }
      });

      it("tells a row that only ends on the day it does, or at that instant", async () => {
        const owner = world.owner.call();
        const { id } = await owner.rows.insert({
          tableId: planId,
          values: {
            title: "Order",
            ends: day(3),
            call: "2026-06-18T15:00:00Z",
          },
        });
        try {
          const dated = async (endColumn?: string) => {
            const lines = await told(endColumn ? { endColumn } : {}, NOW);
            const at = lines.indexOf("SUMMARY:Order");
            return at < 0
              ? null
              : lines
                  .slice(lines.lastIndexOf("BEGIN:VEVENT", at), at)
                  .filter((line) => /^DT(START|END)/.test(line));
          };
          expect(await dated("ends")).toEqual([
            "DTSTART;VALUE=DATE:20260618",
            "DTEND;VALUE=DATE:20260619",
          ]);
          expect((await dated("call"))?.[0]).toBe("DTSTART:20260618T150000Z");
          // A calendar that names no end places nothing by it.
          expect(await dated()).toBeNull();
        } finally {
          await owner.rows.deleteMany({ tableId: planId, rowIds: [id] });
        }
      });

      it("counts today among those to come where the instance is", async () => {
        await writeSettings(world.db, world.ownerId, {
          defaultTimeZone: "America/Los_Angeles",
        });
        try {
          // Five in the afternoon there on the 15th, the 16th in UTC.
          expect(await named({}, new Date("2026-06-16T00:00:00Z"))).toEqual([
            "Today",
            "#5",
            "Later",
            "Before",
          ]);
          // The 17th there: what was today is past, and told after.
          expect(await named({}, new Date("2026-06-17T12:00:00Z"))).toEqual([
            "#5",
            "Later",
            "Today",
            "Before",
          ]);
        } finally {
          await writeSettings(world.db, world.ownerId, {
            defaultTimeZone: "UTC",
          });
        }
      });

      it("reads those to come before those past, up to what a feed holds", async () => {
        const past = Array.from({ length: 500 }, (_, index) => ({
          title: `Past ${String(index)}`,
          starts: day(-20),
        }));
        for (let batch = 0; batch < 7; batch++) {
          await world.owner
            .call()
            .rows.insertMany({ tableId: planId, rows: past });
        }
        const names = await named({});
        expect(names.slice(0, 4)).toEqual(["Today", "#5", "Later", "Before"]);
        expect(names).toHaveLength(3_000);
        // However many are to come, those past take what is left.
        for (let batch = 0; batch < 4; batch++) {
          await world.owner.call().rows.insertMany({
            tableId: planId,
            rows: Array.from({ length: batch < 3 ? 500 : 497 }, () => ({
              title: "Coming",
              starts: day(20),
            })),
          });
        }
        const more = await named({});
        expect(more).toHaveLength(3_000);
        expect(more.filter((name) => name === "Coming")).toHaveLength(1_997);
        expect(more.at(-1)).toMatch(/^Past /);
      });
    });
  });
});
