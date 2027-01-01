/**
 * A first page's one read, against a real database: each part is what the
 * page's own read answers, who calls is read once for all of them, and the
 * server asks nothing that would be refused: no catalog before a second
 * factor the policy asks for, nothing about a table the catalog does not
 * hold.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { statementsOf } from "../sent-statements.test-helpers.js";
import { withAudit } from "../data/audit-context.js";
import { baseWorld, type BaseWorld } from "./base-world.test-helpers.js";
import { asking, t } from "./init.js";
import { appRouter } from "./router.js";
import {
  errorCode,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";

describe("a first page's read", () => {
  let world: BaseWorld;
  let tableId = "";
  /** An account with no role on the base. */
  let stranger: TestBrowser;
  let nobody: TestBrowser;

  beforeAll(async () => {
    world = await baseWorld("first_page", "Ledger");
    tableId = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Entries",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await world.owner
      .call()
      .dashboards.create({ baseId: world.baseId, name: "Month" });
    const browsers = plainBrowsers(() => world.db);
    stranger = browsers();
    nobody = browsers();
    await signUpProved(stranger, world.db, {
      email: `stranger-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Sam Stranger",
      password: PASSWORD,
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("answers nobody that nobody is there, and no more", async () => {
    expect(await nobody.call().firstPage.read({ tableId })).toEqual({
      session: null,
    });
    expect(nobody.log.warn).not.toHaveBeenCalled();
  });

  it("gives who is signed in their session and their bases, as the page's own reads do", async () => {
    const viewer = world.viewer.call();
    const first = await viewer.firstPage.read({});
    expect(first.session).toEqual(await viewer.session.current());
    expect(first.session?.id).toBe(world.viewerId);
    expect(first.catalog).toEqual(await viewer.catalog.list());
    expect(first.catalog?.map((base) => base.id)).toEqual([world.baseId]);
    expect(first.workspaces).toEqual(await viewer.catalog.workspaces());
    expect(first.workspaces).toHaveLength(1);
    expect(first).not.toHaveProperty("table");
  });

  it("answers an API token as nobody: a page is a person's", async () => {
    const { token } = await world.owner
      .call()
      .auth.createToken({ name: "page" });
    const holder = world.owner.call({ authorization: `Bearer ${token}` });
    const first = await holder.firstPage.read({ tableId });
    expect(first).toEqual({ session: null });
  });

  it("adds the first reads of the table its address names", async () => {
    const viewer = world.viewer.call();
    const first = await viewer.firstPage.read({ tableId });
    expect(first.table).toEqual({
      id: tableId,
      baseId: world.baseId,
      views: await viewer.catalog.views({ tableId }),
      collaborators: await viewer.catalog.collaborators({
        baseId: world.baseId,
      }),
      circuit: await viewer.catalog.getCircuit({ tableId }),
      dashboards: await viewer.dashboards.list({ baseId: world.baseId }),
    });
    // Parts that say something: a view, two people, a dashboard.
    expect(first.table?.views.views.length).toBeGreaterThan(0);
    expect(first.table?.collaborators.users.length).toBeGreaterThan(1);
    expect(first.table?.dashboards.dashboards).toHaveLength(1);
  });

  it("reads who calls once for all its parts", async () => {
    const viewer = world.viewer.call();
    const together = await statementsOf(() =>
      viewer.firstPage.read({ tableId }),
    );
    expect(
      together.filter((text) => /from "sessions"/.test(text)),
    ).toHaveLength(1);
    const apart = await statementsOf(async () => {
      await viewer.session.current();
      await viewer.catalog.list();
      await viewer.catalog.views({ tableId });
      await viewer.catalog.collaborators({ baseId: world.baseId });
      await viewer.catalog.getCircuit({ tableId });
      await viewer.dashboards.list({ baseId: world.baseId });
    });
    expect(together.length).toBeLessThanOrEqual(apart.length);
  });

  it("holds who calls for a call's own calls, and for no other request's", async () => {
    // A call that asks, of its own, as its request and as another's.
    const inside = t.createCallerFactory(
      t.router({
        own: asking({ exception: "signIn" }).query(({ ctx }) =>
          appRouter.createCaller(ctx).session.current(),
        ),
        another: asking({ exception: "signIn" }).query(() =>
          appRouter.createCaller(world.viewer.context()).session.current(),
        ),
      }),
    );
    const asOwner = inside(world.owner.context());
    expect((await asOwner.own())?.id).toBe(world.ownerId);
    expect((await asOwner.another())?.id).toBe(world.viewerId);
    const own = await statementsOf(() => inside(world.owner.context()).own());
    expect(own.filter((text) => /from "sessions"/.test(text))).toHaveLength(1);
  });

  it("asks nothing about a table the catalog does not hold", async () => {
    stranger.log.warn.mockClear();
    for (const named of [tableId, randomUUID()]) {
      const first = await stranger.call().firstPage.read({ tableId: named });
      expect(first.session?.displayName).toBe("Sam Stranger");
      expect(first.catalog).toEqual([]);
      expect(first).not.toHaveProperty("table");
    }
    expect(stranger.log.warn).not.toHaveBeenCalled();
    // Asked by the page itself, the same table is refused, and logged.
    expect(await errorCode(stranger.call().catalog.views({ tableId }))).toBe(
      "access_denied",
    );
    expect(stranger.log.warn).toHaveBeenCalledWith("access denied");
  });

  it("answers every part to who holds the table alone", async () => {
    const clerk = plainBrowsers(() => world.db)();
    const clerkId = await signUpProved(clerk, world.db, {
      email: `clerk-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Cleo Clerk",
      password: PASSWORD,
    });
    // A role on the table, and on nothing else of its base.
    await withAudit(world.db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx
        .insertInto("attributions")
        .values({
          userId: clerkId,
          role: "viewer",
          scope: "table",
          scopeId: tableId,
        })
        .execute(),
    );
    const reader = clerk.call();
    const first = await reader.firstPage.read({ tableId });
    expect(first.catalog?.map((base) => base.role)).toEqual([null]);
    expect(first.table).toEqual({
      id: tableId,
      baseId: world.baseId,
      views: await reader.catalog.views({ tableId }),
      collaborators: await reader.catalog.collaborators({
        baseId: world.baseId,
      }),
      circuit: await reader.catalog.getCircuit({ tableId }),
      dashboards: await reader.dashboards.list({ baseId: world.baseId }),
    });
    expect(clerk.log.warn).not.toHaveBeenCalled();
  });

  it("stops at the session while the policy asks for a factor the account has not", async () => {
    const owner = world.owner.call();
    await owner.admin.stepUp({ password: PASSWORD });
    await owner.admin.updateSettings({ mfaScope: "everyone" });
    try {
      world.viewer.log.warn.mockClear();
      const first = await world.viewer.call().firstPage.read({ tableId });
      expect(first).toEqual({
        session: expect.objectContaining({
          id: world.viewerId,
          mfaRequired: true,
          mfaEnrolled: false,
        }) as unknown,
      });
      expect(world.viewer.log.warn).not.toHaveBeenCalled();
      // Asked by the page itself, the bases are refused, and logged.
      expect(await errorCode(world.viewer.call().catalog.list())).toBe(
        "mfa_enrollment_required",
      );
      expect(world.viewer.log.warn).toHaveBeenCalled();
    } finally {
      await owner.admin.updateSettings({ mfaScope: "owners" });
    }
  });

  it("refuses an address that names no table's id", async () => {
    expect(
      await errorCode(
        world.viewer.call().firstPage.read({ tableId: "entries" }),
      ),
    ).toBe("BAD_REQUEST");
  });
});
