/**
 * An administrator acts as someone else (ADR 0091): the session stays
 * theirs, Administration closes, and the sign-in trail names both. The
 * owners of every base that person can reach are told (ADR 0189).
 */
import { giveInstanceRole } from "../auth/instance-roles.test-helpers.js";
import { randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import { PAGE_PERSON_HEADER, personOfSession } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import Fastify from "fastify";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { SESSION_COOKIE, sessionIdentities } from "../auth/session.js";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "./audit-context.js";
import { ERASED_USER_ID } from "./erasure.js";
import { bindRole, setMemberRole } from "./members.js";
import { insertBase, insertTable } from "./schema-ops.js";
import { giveOnTableOnly } from "./sharing.test-helpers.js";
import { registerActingRequests } from "../acting-requests.js";
import type { Env } from "../env.js";
import { fakeSmtp, mailHolding, mailText } from "../mail.test-helpers.js";
import { queuedMailOf } from "../notify/person-mail.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { registerRestApi } from "../rest-api.js";
import { addLocalGroupMember, createLocalGroup } from "../scim/groups.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
  signUpProved,
} from "../trpc/caller.test-helpers.js";
import { appRouter } from "../trpc/router.js";

const suffix = randomBytes(4).toString("hex");
const PASSWORD = "correct horse battery staple";

/** A session hub that closes nothing: these callers hold no socket. */
const quietHub = {
  closeUser: () => 0,
  closeAllBut: () => 0,
  closeSession: () => 0,
  publish: () => Promise.resolve(),
};

/** The instance the callers sign in to; it mails from `from` when given. */
function instanceEnv(from?: string) {
  return {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
    ...(from === undefined ? {} : { SMTP_FROM: from }),
  } as unknown as Env & { SMTP_HOST?: string; SMTP_PORT?: number };
}

describe("acting as another person", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = instanceEnv();
  const browser = browserFactory({ db: () => db, env, hub: quietHub });
  const admin = browser();
  const member = browser();
  const at = (name: string) => `${name}-${suffix}@example.org`;
  let memberId = "";

  beforeAll(async () => {
    const created = await createTestDatabase("actingas");
    db = created.db;
    close = created.close;
    await admin.signUpFirst({
      email: at("admin"),
      displayName: "Ada Admin",
      password: PASSWORD,
    });
    await enrollTotp(admin);
    memberId = await signUpProved(member, db, {
      email: at("member"),
      displayName: "Sam Member",
      password: PASSWORD,
    });
    await admin.call().admin.stepUp({ password: PASSWORD });
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("refuses the administrator's own account", async () => {
    const me = await admin.call().session.current();
    expect(
      await errorCode(
        admin.call().admin.startActing({ userId: me?.id ?? "", reason: "me" }),
      ),
    ).toBe("cannot_act_as");
  });

  it("uses the person's rights, closes Administration, and stops", async () => {
    const theirs = (await insertBase(db, memberId, { name: `Seen ${suffix}` }))
      .id;
    const started = await admin.call().admin.startActing({
      userId: memberId,
      reason: "See their home",
    });
    expect(started.until).toEqual(expect.any(String));
    const during = await admin.call().session.current();
    expect(during?.actingAs).toMatchObject({
      id: memberId,
      displayName: "Sam Member",
    });
    expect(during?.id).not.toBe(memberId);
    await admin
      .call()
      .catalog.updateBase({ baseId: theirs, name: `Seen again ${suffix}` });
    const event = await db
      .selectFrom("auditEvents")
      .select(["userId", "impersonatedUserId"])
      .where("catalogTable", "=", "bases")
      .orderBy("occurredAt", "desc")
      .executeTakeFirst();
    expect(event).toMatchObject({
      userId: during?.id,
      impersonatedUserId: memberId,
    });
    expect(await errorCode(admin.call().admin.users({}))).toBe("acting_as");
  });

  it("records both people and lets the administrator stop twice", async () => {
    // The previous test left the session acting. Stop, then read the trail.
    const first = await admin.call().admin.stopActing();
    expect(first.stopped).toBe(true);
    expect((await admin.call().session.current())?.actingAs).toBeNull();
    const again = await admin.call().admin.stopActing();
    expect(again.stopped).toBe(false);
    const trail = await admin.call().admin.authAudit({ limit: 50 });
    const started = trail.events.find(
      (event) => event.action === "acting_as_started",
    );
    expect(started).toMatchObject({
      userId: memberId,
      detail: "See their home",
    });
    expect(started?.actorId).toBe((await admin.call().session.current())?.id);
    expect(
      trail.events.some((event) => event.action === "acting_as_ended"),
    ).toBe(true);
  });

  it("gives the administrator no role of their own while acting, by any way", async () => {
    const adminId = (await admin.call().session.current())?.id ?? "";
    // A base the person owns, where the administrator holds nothing; a
    // group the administrator is in.
    const owned = (await insertBase(db, memberId, { name: `Kept ${suffix}` }))
      .id;
    const theirs = (
      await createLocalGroup(db, adminId, {
        displayName: `Helpers ${suffix}`,
        description: null,
      })
    ).id;
    await addLocalGroupMember(db, adminId, {
      groupId: theirs,
      userId: adminId,
    });
    await admin.call().admin.startActing({ userId: memberId, reason: "Help" });
    const invited: { token: string | null } = { token: null };
    const refused: string[] = [];
    try {
      refused.push(
        await errorCode(
          admin
            .call()
            .catalog.invite({
              baseId: owned,
              email: at("admin"),
              role: "owner",
            })
            .then((answer) => {
              invited.token = answer.token;
            }),
        ),
        await errorCode(
          admin.call().catalog.setGroupRole({
            baseId: owned,
            groupId: theirs,
            role: "owner",
          }),
        ),
        await errorCode(
          admin.call().catalog.createBase({ name: `Mine ${suffix}` }),
        ),
      );
    } finally {
      await admin.call().admin.stopActing();
    }
    // Back in their own session, nothing waits for them to take.
    if (invited.token) {
      await admin.call().auth.acceptInvitation({ token: invited.token });
    }
    const held = await db
      .selectFrom("attributions as a")
      .leftJoin("groupMembers as gm", "gm.groupId", "a.groupId")
      .select("a.role")
      .where("a.scopeId", "=", owned)
      .where((eb) =>
        eb.or([eb("a.userId", "=", adminId), eb("gm.userId", "=", adminId)]),
      )
      .execute();
    expect([refused, held]).toEqual([
      ["acting_gives_no_role", "acting_gives_no_role", "acting_gives_no_role"],
      [],
    ]);
  });

  describe("with the person's rules, and none of the administrator's", () => {
    let adminId = "";
    let baseId = "";
    let tableId = "";
    const act = () =>
      admin.call().admin.startActing({ userId: memberId, reason: "Support" });

    beforeAll(async () => {
      adminId = (await admin.call().session.current())?.id ?? "";
      baseId = (await admin.call().catalog.createBase({ name: "Rules" })).id;
      await withAudit(db, { userId: adminId, source: "web" }, (tx) =>
        bindRole(tx, memberId, "editor", baseId),
      );
      tableId = (
        await admin.call().catalog.createTable({
          baseId,
          name: "Staff",
          columns: [
            { name: "who", label: "Who", fieldType: "text" },
            { name: "salary", label: "Salary", fieldType: "number" },
          ],
        })
      ).id;
      await admin.call().rows.insert({
        tableId,
        values: { who: "mine", salary: 1 },
      });
      await admin.call().rows.insert({
        tableId,
        values: { who: "theirs", salary: 2 },
      });
      // A rule narrows only a role given on its table (ADR 0131).
      await admin.call().catalog.splitBaseRole({ baseId, userId: memberId });
      await admin.call().catalog.setTableAcl({
        tableId,
        userId: memberId,
        rowFilter: {
          conjunction: "and",
          conditions: [{ column: "who", op: "is", value: "mine" }],
        },
        columns: [{ column: "who", access: "write" }],
      });
    });

    afterEach(async () => {
      await admin.call().admin.stopActing();
    });

    it("reads only the rows and fields the person may", async () => {
      await act();
      const page = await admin.call().rows.read({ tableId });
      expect(page.rows.map((row) => row.who)).toEqual(["mine"]);
      expect(page.rows[0]).not.toHaveProperty("salary");
    });

    /** The instance's plain HTTP routes, as the server registers them. */
    async function httpRoutes() {
      const app = Fastify();
      await app.register(cookie);
      registerActingRequests(app, db);
      registerRestApi(app, {
        db,
        bus: recordingBus().bus,
        publicUrl: "https://grid.example.org",
        keys: keyRing(randomBytes(32)),
        notify: () => Promise.resolve(),
      });
      await app.ready();
      return app;
    }

    it("answers nothing to a page drawn for someone else, and writes nothing it sends", async () => {
      const acting = personOfSession({
        id: adminId,
        actingAs: { id: memberId },
      });
      const ofAdmin = { [PAGE_PERSON_HEADER]: adminId };
      const ofActing = { [PAGE_PERSON_HEADER]: acting };
      const ofMember = { [PAGE_PERSON_HEADER]: memberId };
      const ended = (run: Promise<unknown>) =>
        run.then(
          () => "answered",
          (cause: unknown) => (cause as { code?: string }).code,
        );
      const read = (page: Record<string, string>) =>
        ended(admin.call(page).rows.read({ tableId }));
      const held = async () =>
        (await admin.call().rows.read({ tableId })).rows.length;
      expect([await read(ofAdmin), await read(ofActing)]).toEqual([
        "answered",
        "UNAUTHORIZED",
      ]);
      // The whole instance's rights are somebody else's now: the page the
      // administrator left in another tab is not the person's.
      const before = await held();
      await act();
      const late = admin.call(ofAdmin);
      expect([
        await read(ofAdmin),
        await ended(late.rows.insert({ tableId, values: { who: "mine" } })),
        await ended(late.session.current()),
        await ended(late.auth.logout()),
        // Nor is the page the person left open in this browser.
        await read(ofMember),
        await read(ofActing),
      ]).toEqual([
        "UNAUTHORIZED",
        "UNAUTHORIZED",
        "UNAUTHORIZED",
        "UNAUTHORIZED",
        "UNAUTHORIZED",
        "answered",
      ]);
      // Whose session it met: the page knows its own account by it.
      const context = admin.context(ofAdmin);
      const header = vi.spyOn(context.res, "header");
      await ended(appRouter.createCaller(context).session.current());
      expect(header).toHaveBeenCalledWith(PAGE_PERSON_HEADER, acting);
      const app = await httpRoutes();
      try {
        const asked = (headers: Record<string, string>) =>
          app.inject({
            method: "GET",
            url: `/api/v1/tables/${tableId}/records`,
            cookies: { [SESSION_COOKIE]: admin.jar[SESSION_COOKIE] ?? "" },
            headers,
          });
        const refused = await asked(ofAdmin);
        expect(refused.statusCode).toBe(401);
        expect(refused.headers[PAGE_PERSON_HEADER]).toBe(acting);
        expect(refused.body).not.toContain("mine");
        const served = await asked(ofActing);
        expect(served.statusCode).toBe(200);
        expect(served.headers[PAGE_PERSON_HEADER]).toBeUndefined();
      } finally {
        await app.close();
      }
      await admin.call().admin.stopActing();
      expect(await held()).toBe(before);
    });

    it("holds to them on the REST API, by a session's cookie", async () => {
      const app = await httpRoutes();
      try {
        await act();
        const answer = await app.inject({
          method: "GET",
          url: `/api/v1/tables/${tableId}/records`,
          cookies: { [SESSION_COOKIE]: admin.jar[SESSION_COOKIE] ?? "" },
        });
        expect(answer.statusCode).toBe(200);
        expect(answer.body).toContain("mine");
        expect(answer.body).not.toContain("theirs");
        expect(answer.body).not.toContain("salary");
        // What it writes there names the person, as in the app.
        const made = await app.inject({
          method: "POST",
          url: `/api/v1/tables/${tableId}/records`,
          cookies: { [SESSION_COOKIE]: admin.jar[SESSION_COOKIE] ?? "" },
          headers: { origin: "https://grid.example.org" },
          payload: { records: [{ fields: { who: "mine" } }] },
        });
        expect(made.statusCode).toBe(200);
        const id = made.json<{ records: Array<{ id: string }> }>().records[0]
          ?.id;
        const event = await db
          .selectFrom("auditEvents")
          .select(["userId", "impersonatedUserId"])
          .where("tableId", "=", tableId)
          .where("recordId", "=", id ?? "")
          .executeTakeFirst();
        expect(event).toEqual({
          userId: adminId,
          impersonatedUserId: memberId,
        });
      } finally {
        await app.close();
      }
    });

    it("sets aside what only an administrator may do", async () => {
      const noSource = "00000000-0000-4000-8000-0000000000aa";
      expect(
        await errorCode(
          admin.call().catalog.createBase({ name: "Held", sourceId: noSource }),
        ),
      ).not.toBe("access_denied");
      await act();
      expect(
        await errorCode(
          admin.call().catalog.createBase({ name: "Held", sourceId: noSource }),
        ),
      ).toBe("access_denied");
    });

    it("starts no job, which would run with the administrator's rights", async () => {
      await withAudit(db, { userId: adminId, source: "web" }, (tx) =>
        bindRole(tx, memberId, "owner", baseId),
      );
      await act();
      expect(
        await errorCode(admin.call().catalog.exportSnapshot({ baseId })),
      ).toBe("acting_no_job");
      await admin.call().admin.stopActing();
      await withAudit(db, { userId: adminId, source: "web" }, (tx) =>
        bindRole(tx, memberId, "editor", baseId),
      );
    });

    it("names the person whatever other header a request carries", async () => {
      await act();
      await admin
        .call({ authorization: "Basic eDp5" })
        .rows.insert({ tableId, values: { who: "mine" } });
      const event = await db
        .selectFrom("auditEvents")
        .select("impersonatedUserId")
        .where("tableId", "=", tableId)
        .orderBy("occurredAt", "desc")
        .executeTakeFirst();
      expect(event?.impersonatedUserId).toBe(memberId);
    });

    it("ends when its administrator is one no longer", async () => {
      await act();
      await giveInstanceRole(db, adminId, "administrator", false);
      try {
        expect((await admin.call().session.current())?.actingAs).toBeNull();
      } finally {
        await giveInstanceRole(db, adminId, "administrator", true);
      }
    });

    it("ends for good the moment its person may no longer be acted as", async () => {
      const acting = () =>
        db
          .updateTable("sessions")
          .where("userId", "=", adminId)
          .where("impersonatedUserId", "is not", null);
      const disable = (at: Date | null) =>
        withAudit(db, { userId: adminId, source: "test" }, (tx) =>
          tx
            .updateTable("users")
            .set({ disabledAt: at })
            .where("id", "=", memberId)
            .execute(),
        );
      const ended = async () =>
        Number(
          (
            await db
              .selectFrom("authEvents")
              .select(db.fn.countAll<string>().as("n"))
              .where("action", "=", "acting_as_ended")
              .where("actorId", "=", adminId)
              .where("method", "=", "admin")
              .where("detail", "=", "expired")
              .executeTakeFirstOrThrow()
          ).n,
        );
      const none = async () => undefined;
      const changes: [
        string,
        () => Promise<unknown>,
        () => Promise<unknown>,
      ][] = [
        [
          "its window passed",
          () =>
            acting()
              .set({ impersonateUntil: new Date(Date.now() - 1_000) })
              .execute(),
          none,
        ],
        ["the person disabled", () => disable(new Date()), () => disable(null)],
        ...(["administrator", "support", "auditor"] as const).map(
          (role): [string, () => Promise<unknown>, () => Promise<unknown>] => [
            `the person made ${role}`,
            () => giveInstanceRole(db, memberId, role, true),
            () => giveInstanceRole(db, memberId, role, false),
          ],
        ),
        [
          "the person's account erased",
          () => acting().set({ impersonatedUserId: ERASED_USER_ID }).execute(),
          none,
        ],
      ];
      for (const [what, change, undo] of changes) {
        await act();
        expect(
          (await admin.call().session.current())?.actingAs,
          what,
        ).not.toBeNull();
        const before = await ended();
        await change();
        try {
          expect(
            (await admin.call().session.current())?.actingAs,
            what,
          ).toBeNull();
          expect(await ended(), what).toBe(before + 1);
        } finally {
          await undo();
        }
        // Ended, not set aside: the change undone, it does not start again.
        expect(
          (await admin.call().session.current())?.actingAs,
          what,
        ).toBeNull();
      }
    });

    it("names the person beside the administrator on what an open and a print write", async () => {
      await admin.call().catalog.updateTable({ tableId, trailReads: true });
      // Their own open within the hour does not stand for the person's.
      await admin.call().shortcuts.touchTable({ tableId });
      await act();
      await admin.call().shortcuts.touchTable({ tableId });
      await admin.call().rows.print({ tableId });
      const written = await db
        .selectFrom("auditEvents")
        .select(["action", "userId", "impersonatedUserId"])
        .where("tableId", "=", tableId)
        .where("action", "in", ["open", "export"])
        .orderBy("id")
        .execute();
      expect(written).toEqual([
        { action: "open", userId: adminId, impersonatedUserId: null },
        { action: "open", userId: adminId, impersonatedUserId: memberId },
        { action: "export", userId: adminId, impersonatedUserId: memberId },
      ]);
    });

    it("tells a socket of no session that it holds none", async () => {
      expect(await sessionIdentities(db, [])).toEqual(new Map());
    });

    it("tells a socket whose rights its session holds now", async () => {
      await act();
      const row = await db
        .selectFrom("sessions")
        .select("tokenHash")
        .where("userId", "=", adminId)
        .where("impersonatedUserId", "=", memberId)
        .executeTakeFirstOrThrow();
      expect(
        (await sessionIdentities(db, [row.tokenHash])).get(row.tokenHash),
      ).toBe(memberId);
      await admin.call().admin.stopActing();
      expect(
        (await sessionIdentities(db, [row.tokenHash])).get(row.tokenHash),
      ).toBe(adminId);
    });
  });
});

describe("acting as someone tells the bases' owners (ADR 0189)", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let mails: ReturnType<typeof queuedMailOf>;
  let memberId = "";
  let ownerId = "";
  let sharedOwnerId = "";
  let tableOwnerId = "";
  let aloneBase = "";
  let sharedBase = "";
  const env = instanceEnv("grid@example.org");
  const browser = browserFactory({ db: () => db, env, hub: quietHub });
  const admin = browser();
  const member = browser();
  const owner = browser();
  const shared = browser();
  const tableOwner = browser();
  const at = (name: string) => `${name}-owners-${suffix}@example.org`;
  const notices = (userId: string) =>
    db
      .selectFrom("notifications")
      .select(["kind", "actorId", "data"])
      .where("userId", "=", userId)
      .where("kind", "=", "acting_as_bases")
      .orderBy("createdAt", "asc")
      .execute();

  beforeAll(async () => {
    const created = await createTestDatabase("actingowners");
    db = created.db;
    close = created.close;
    smtp = await fakeSmtp();
    env.SMTP_HOST = "127.0.0.1";
    env.SMTP_PORT = smtp.port;
    mails = queuedMailOf(created, env, smtp);
    await admin.signUpFirst({
      email: at("admin"),
      displayName: "Ada Admin",
      password: PASSWORD,
    });
    await enrollTotp(admin);
    memberId = await signUpProved(member, db, {
      email: at("member"),
      displayName: "Sam Member",
      password: PASSWORD,
    });
    ownerId = await signUpProved(owner, db, {
      email: at("owner"),
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    sharedOwnerId = await signUpProved(shared, db, {
      email: at("shared"),
      displayName: "Cole Owner",
      password: PASSWORD,
    });
    tableOwnerId = await signUpProved(tableOwner, db, {
      email: at("table"),
      displayName: "Tia Owner",
      password: PASSWORD,
    });
    // A role on one table reaches its base; the owner's other base is not.
    const ward = (
      await insertBase(db, tableOwnerId, { name: `Ward ${suffix}` })
    ).id;
    await insertBase(db, tableOwnerId, { name: `Elsewhere ${suffix}` });
    const patients = await insertTable(db, tableOwnerId, {
      baseId: ward,
      name: "Patients",
      columns: [{ name: "name", label: "Name", fieldType: "text" }],
    });
    await giveOnTableOnly(db, tableOwnerId, patients.id, memberId, "editor");
    aloneBase = (await insertBase(db, ownerId, { name: `Alone ${suffix}` })).id;
    await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
      bindRole(tx, memberId, "editor", aloneBase),
    );
    sharedBase = (await insertBase(db, ownerId, { name: `Shared ${suffix}` }))
      .id;
    await setMemberRole(db, ownerId, {
      baseId: sharedBase,
      userId: sharedOwnerId,
      role: "owner",
    });
    await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
      bindRole(tx, memberId, "viewer", sharedBase),
    );
    await admin.call().admin.stepUp({ password: PASSWORD });
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await mails.close();
    await close?.();
  });

  it("mails each owner once, listing every base they run that the person reaches", async () => {
    await admin.call().admin.startActing({
      userId: memberId,
      reason: "See their home",
    });
    try {
      const forOwner = await notices(ownerId);
      const forShared = await notices(sharedOwnerId);
      expect(forOwner).toHaveLength(1);
      expect(forShared).toHaveLength(1);
      expect(forOwner[0]?.data).toMatchObject({
        person: "Sam Member",
        userId: memberId,
        reason: "See their home",
      });
      expect(forOwner[0]?.data?.bases).toContain(`Alone ${suffix}`);
      expect(forOwner[0]?.data?.bases).toContain(`Shared ${suffix}`);
      expect(forOwner[0]?.data?.count).toBe("2");
      expect(forShared[0]?.data?.bases).toBe(`Shared ${suffix}`);
      expect(forShared[0]?.data?.count).toBe("1");
      const forTable = await notices(tableOwnerId);
      expect(forTable).toHaveLength(1);
      expect(forTable[0]?.data?.bases).toBe(`Ward ${suffix}`);
      expect(await notices(memberId)).toEqual([]);

      const ownerMail = mailText(
        await smtp.next(
          at("owner"),
          5_000,
          mailHolding(/acting on your bases/),
        ),
      );
      expect(ownerMail).toContain("Sam Member");
      expect(ownerMail).toContain(`Alone ${suffix}`);
      expect(ownerMail).toContain(`Shared ${suffix}`);
      const sharedMail = mailText(
        await smtp.next(
          at("shared"),
          5_000,
          mailHolding(/acting on your bases/),
        ),
      );
      expect(sharedMail).toContain("Sam Member");
      expect(sharedMail).toContain(`Shared ${suffix}`);
      expect(sharedMail).not.toContain(`Alone ${suffix}`);
    } finally {
      await admin.call().admin.stopActing();
    }
  });
});
