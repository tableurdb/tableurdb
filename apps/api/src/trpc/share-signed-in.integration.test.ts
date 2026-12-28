/**
 * Links kept to the people signed in to the instance (ADR 0261), through the
 * real router and the files' route on a migrated database: who they open for,
 * on every way in, and in whose name an answer to a form is written.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { SESSION_COOKIE } from "../auth/session.js";
import { createApiToken } from "../auth/tokens.js";
import { registerAttachmentRoutes } from "../attachments.js";
import { listAccesses } from "../data/accesses.js";
import { DiskStore } from "../files/index.js";
import { writeSettings } from "../settings.js";
import { uploadSlots } from "../upload-slots.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  joinBase,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const LINK_PASSWORD = "a link password";
const BOUNDARY = "----tableurdb-signed-in";

describe("a link kept to signed-in people", () => {
  let world: BaseWorld;
  let app: FastifyInstance;
  /** Signed in, with a role on the base. */
  let editor: TestBrowser;
  let editorId = "";
  /** Signed in, with a role on nothing. */
  let guest: TestBrowser;
  let guestId = "";
  /** Not signed in. */
  let nobody: TestBrowser;
  let tableId = "";
  let gridId = "";
  let formId = "";

  const link = async (
    viewId: string,
    more: { signedInOnly?: boolean; password?: string } = {},
  ) =>
    world.owner
      .call()
      .catalog.createShare({ viewId, signedInOnly: true, ...more });

  const answer = (page: TestBrowser, token: string, title: string) =>
    page.call().share.submit({ token, values: { title } });

  /** The row an answer wrote, and whom the trail and the row name. */
  const written = async (title: string) => {
    const page = await world.owner.call().rows.read({ tableId, limit: 1000 });
    const row = page.rows.find((one) => one.title === title);
    const trail = await world.db
      .selectFrom("auditEvents")
      .select(["userId", "source"])
      .where("recordId", "=", String(row?.id))
      .execute();
    return { row, trail };
  };

  beforeAll(async () => {
    world = await baseWorld("share_signed_in", "Requests");
    const browsers = plainBrowsers(() => world.db);
    const suffix = randomBytes(6).toString("hex");
    const signUp = async (page: TestBrowser, name: string) =>
      signUpProved(page, world.db, {
        email: `${name.toLowerCase()}-${suffix}@example.org`,
        displayName: `${name} Person`,
        password: PASSWORD,
      });
    editor = browsers();
    editorId = await signUp(editor, "Eddie");
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: editorId,
      role: "editor",
    });
    guest = browsers();
    guestId = await signUp(guest, "Greta");
    nobody = browsers();
    const owner = world.owner.call();
    tableId = (
      await owner.catalog.createTable({
        baseId: world.baseId,
        name: "Requests",
        columns: [
          { name: "title", label: "Title", fieldType: "text" },
          { name: "files", label: "Files", fieldType: "attachment" },
        ],
      })
    ).id;
    await owner.catalog.addColumn({
      tableId,
      name: "asker",
      label: "Asker",
      fieldType: "user",
      config: { defaultValue: "me" },
    });
    await owner.catalog.addColumn({
      tableId,
      name: "author",
      label: "Author",
      fieldType: "created_by",
    });
    await owner.rows.insert({ tableId, values: { title: "First" } });
    gridId = (
      await owner.catalog.createView({
        tableId,
        name: "List",
        viewType: "grid",
      })
    ).id;
    formId = (
      await owner.catalog.createView({ tableId, name: "Ask", viewType: "form" })
    ).id;
    app = Fastify();
    await app.register(cookie);
    await registerAttachmentRoutes(app, {
      db: world.db,
      files: new DiskStore(
        await mkdtemp(join(tmpdir(), "tableurdb-signed-in-")),
      ),
      encryptionKey: keyRing(randomBytes(32)),
      uploads: uploadSlots(4),
    });
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await world.close();
  });

  it("opens for an account with no role there, and for nobody signed out", async () => {
    const { token } = await link(gridId);
    const opened = await guest.call().share.open({ token });
    expect(opened).toMatchObject({ locked: false, visitor: "Greta Person" });
    const page = await guest.call().share.rows({ token });
    expect(page.rows.map((row) => row.title)).toContain("First");

    expect(await errorCode(nobody.call().share.open({ token }))).toBe(
      "share_signed_out",
    );
    expect(await errorCode(nobody.call().share.rows({ token }))).toBe(
      "share_signed_out",
    );
    // A link open to anyone goes on opening, and asks nobody's name.
    const open = await link(gridId, { signedInOnly: false });
    expect(await guest.call().share.open({ token: open.token })).toMatchObject({
      locked: false,
      visitor: null,
    });
    expect(
      await errorCode(nobody.call().share.open({ token: open.token })),
    ).toBe("ok");
  });

  it("opens for a person, never for a token of theirs", async () => {
    const { token } = await link(gridId);
    const made = await createApiToken(world.db, guestId, "script", { days: 1 });
    const headers = { authorization: `Bearer ${made.token}` };
    expect(await errorCode(nobody.call(headers).share.open({ token }))).toBe(
      "share_signed_out",
    );
    expect(await errorCode(guest.call(headers).share.open({ token }))).toBe(
      "share_signed_out",
    );
  });

  it("asks who they are before its password, and counts no guess of nobody", async () => {
    const { id, token } = await link(gridId, { password: LINK_PASSWORD });
    expect(
      await errorCode(
        nobody.call().share.unlock({ token, password: "wrong password" }),
      ),
    ).toBe("share_signed_out");
    const { passwordFailures } = await world.db
      .selectFrom("delegatedAccesses")
      .select("passwordFailures")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(passwordFailures).toBe(0);
    expect((await guest.call().share.open({ token })).locked).toBe(true);
    const proof = await guest
      .call()
      .share.unlock({ token, password: LINK_PASSWORD });
    const access = proof.access ?? undefined;
    expect(await errorCode(guest.call().share.rows({ token, access }))).toBe(
      "ok",
    );
    // The proof of the password is no proof of who holds it.
    expect(await errorCode(nobody.call().share.rows({ token, access }))).toBe(
      "share_signed_out",
    );
  });

  it("asks of them what the instance asks of anyone who works in it", async () => {
    const { token } = await link(gridId);
    await writeSettings(world.db, world.ownerId, { maintenance: true });
    try {
      expect(await errorCode(guest.call().share.open({ token }))).toBe(
        "instance_maintenance",
      );
    } finally {
      await writeSettings(world.db, world.ownerId, { maintenance: false });
    }
    await writeSettings(world.db, world.ownerId, { mfaScope: "everyone" });
    try {
      expect(await errorCode(guest.call().share.open({ token }))).toBe(
        "mfa_enrollment_required",
      );
    } finally {
      await writeSettings(world.db, world.ownerId, { mfaScope: "owners" });
    }
    expect(await errorCode(guest.call().share.open({ token }))).toBe("ok");
  });

  it("holds for a whole base's link, on each of its readings", async () => {
    const { token } = await world.owner.call().catalog.createBaseShare({
      baseId: world.baseId,
      password: LINK_PASSWORD,
      signedInOnly: true,
    });
    for (const call of [
      () => nobody.call().share.openBase({ token }),
      () => nobody.call().share.baseRows({ token, tableId }),
      () => nobody.call().share.unlockBase({ token, password: LINK_PASSWORD }),
    ]) {
      expect(await errorCode(call())).toBe("share_signed_out");
    }
    const { access } = await guest
      .call()
      .share.unlockBase({ token, password: LINK_PASSWORD });
    const page = await guest
      .call()
      .share.baseRows({ token, tableId, access: access ?? undefined });
    expect(page.rows.length).toBeGreaterThan(0);
  });

  it("writes an answer in the name of who sent it, not of who made the link", async () => {
    const { id, token } = await link(formId);
    expect(await errorCode(answer(nobody, token, "Nobody's"))).toBe(
      "share_signed_out",
    );
    await answer(guest, token, "Greta's");
    await answer(editor, token, "Eddie's");
    const theirs = await written("Greta's");
    expect(theirs.trail).toEqual([{ userId: guestId, source: `form:${id}` }]);
    // Someone with no role on the base is nobody a field of its people holds.
    expect(theirs.row?.asker ?? null).toBeNull();
    const member = await written("Eddie's");
    expect(member.trail).toEqual([{ userId: editorId, source: `form:${id}` }]);
    expect(member.row?.asker).toEqual([editorId]);

    // Open to anyone, the same form writes as its maker, whoever is signed in.
    const open = await link(formId, { signedInOnly: false });
    await answer(editor, open.token, "Unsigned");
    const unsigned = await written("Unsigned");
    expect(unsigned.trail).toEqual([
      { userId: world.ownerId, source: `form:${open.id}` },
    ]);
    expect(unsigned.row?.asker ?? null).toBeNull();
  });

  it("takes a file from who is signed in alone, and keeps it as theirs", async () => {
    const { id, token } = await link(formId);
    const send = (headers: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: `/api/shares/${token}/attachments?field=files`,
        headers: {
          ...headers,
          "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        },
        payload: `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${BOUNDARY}--\r\n`,
      });
    const refused = await send({});
    expect([refused.statusCode, refused.json<{ code: string }>().code]).toEqual(
      [401, "share_signed_out"],
    );
    const session = guest.jar[SESSION_COOKIE] ?? "";
    const taken = await send({ cookie: `${SESSION_COOKIE}=${session}` });
    expect(taken.statusCode).toBe(200);
    const { key } = taken.json<{ key: string }>();
    expect(
      await world.db
        .selectFrom("attachments")
        .select(["createdBy", "stagedShareId"])
        .where("key", "=", key)
        .executeTakeFirst(),
    ).toEqual({ createdBy: guestId, stagedShareId: id });
    await guest
      .call()
      .share.submit({ token, values: { title: "With a file", files: [key] } });
    expect((await written("With a file")).row?.files).toHaveLength(1);
  });

  it("closes to nobody, and opens to anyone, when its author changes it", async () => {
    const { id, token } = await link(gridId, { signedInOnly: false });
    const change = (signedInOnly: boolean) =>
      world.owner.call().catalog.changeShare({ shareId: id, signedInOnly });
    await change(true);
    expect(await errorCode(nobody.call().share.open({ token }))).toBe(
      "share_signed_out",
    );
    const { shares } = await world.owner
      .call()
      .catalog.shares({ viewId: gridId });
    expect(shares.find((share) => share.id === id)?.signedInOnly).toBe(true);
    await change(false);
    expect(await errorCode(nobody.call().share.open({ token }))).toBe("ok");
    const { rows } = await sql<{ kept: boolean }>`
      select (new_value ->> 'signed_in_only')::boolean as kept
        from audit_events
       where catalog_table = 'delegated_accesses'
         and new_value ->> 'id' = ${id}
       order by occurred_at
    `.execute(world.db);
    expect(rows.map((row) => row.kept)).toEqual([false, true, false]);
  });

  it("is the only one left to open where the instance asks it of every link", async () => {
    const open = await link(gridId, { signedInOnly: false });
    const kept = await link(gridId);
    const stateOf = async (id: string) =>
      (await listAccesses(world.db, { limit: 100 })).accesses
        .filter((access) => access.id === id)
        .map(({ state, signedInOnly }) => ({ state, signedInOnly }));
    await writeSettings(world.db, world.ownerId, { publicLinks: "signed_in" });
    try {
      expect(
        await errorCode(guest.call().share.open({ token: open.token })),
      ).toBe("unknown_share");
      expect(
        await errorCode(guest.call().share.open({ token: kept.token })),
      ).toBe("ok");
      expect(await stateOf(open.id)).toEqual([
        { state: "suspended", signedInOnly: false },
      ]);
      expect(await stateOf(kept.id)).toEqual([
        { state: "live", signedInOnly: true },
      ]);
      expect(await errorCode(link(gridId, { signedInOnly: false }))).toBe(
        "share_sign_in_required",
      );
    } finally {
      await writeSettings(world.db, world.ownerId, { publicLinks: "allowed" });
    }
  });
});
