/**
 * A view's public link given its password, through the real router on a
 * migrated database: the proof the password buys opens that link's
 * readings and no other's, a wrong password opens nothing, and guesses
 * lock the link but not who already gave the password.
 */
import { randomBytes } from "node:crypto";
import { ceilingOf } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { issueShareAccess } from "../data/sharing.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  errorCode,
} from "./caller.test-helpers.js";

const suffix = randomBytes(6).toString("hex");
const PASSWORD = "correct horse battery staple";
const LINK_PASSWORD = "a link password";
const ATTEMPTS = ceilingOf("link.password_attempts");
const PROOF_MS = ceilingOf("protocol.link_unlocked_ms");

describe("a public link's password", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const owner = browser();
  const visitor = browser();
  let viewId = "";
  let tableId = "";

  const link = async (password?: string) =>
    owner.call().catalog.createShare({
      viewId,
      ...(password ? { password } : {}),
    });

  const unlock = (token: string, password: string) =>
    visitor.call().share.unlock({ token, password });

  beforeAll(async () => {
    const created = await createTestDatabase("share_router");
    db = created.db;
    close = created.close;
    await owner.signUpFirst({
      email: `owner-${suffix}@example.org`,
      displayName: "Olive Owner",
      password: PASSWORD,
    });
    await enrollTotp(owner);
    const baseId = (await owner.call().catalog.createBase({ name: "Events" }))
      .id;
    tableId = (
      await owner.call().catalog.createTable({
        baseId,
        name: "Talks",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await owner
      .call()
      .rows.insert({ tableId, values: { title: "Opening talk" } });
    const [grid] = (await owner.call().catalog.views({ tableId })).views;
    viewId = grid?.id ?? "";
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("opens the link for its password, with a proof its readings then carry", async () => {
    const { token } = await link(LINK_PASSWORD);
    expect((await visitor.call().share.open({ token })).locked).toBe(true);
    const opened = await unlock(token, LINK_PASSWORD);
    expect(opened.locked).toBe(false);
    const access = opened.access ?? undefined;
    expect(access).toEqual(expect.any(String));
    const shown = await visitor.call().share.open({ token, access });
    expect(shown.locked).toBe(false);
    expect(shown.table?.name).toBe("Talks");
    const read = await visitor.call().share.rows({ token, access });
    expect(read.rows.map((row) => row.title)).toEqual(["Opening talk"]);
    // Without the proof, the readings stay closed.
    expect(await errorCode(visitor.call().share.rows({ token }))).toBe(
      "share_password_asked",
    );
  });

  it("asks again of a page left open whose link is given another password", async () => {
    const { token, id } = await link();
    const rows = (access?: string) =>
      visitor.call().share.rows({ token, ...(access ? { access } : {}) });
    expect((await rows()).rows).toHaveLength(1);
    await owner
      .call()
      .catalog.changeShare({ shareId: id, password: "the first one" });
    expect(await errorCode(rows())).toBe("share_password_asked");
    const first = (await unlock(token, "the first one")).access ?? "";
    expect((await rows(first)).rows).toHaveLength(1);
    await owner
      .call()
      .catalog.changeShare({ shareId: id, password: "the second one" });
    // Not "no such link": its reader has only to give the new one.
    expect(await errorCode(rows(first))).toBe("share_password_asked");
    const again = await visitor.call().share.open({ token, access: first });
    expect(again.locked).toBe(true);
  });

  it("tells a form's visitor its title, and no name its base has", async () => {
    const form = await owner
      .call()
      .catalog.createView({ tableId, name: "Draft 3", viewType: "form" });
    const { token } = await owner
      .call()
      .catalog.createShare({ viewId: form.id });
    const opened = () => visitor.call().share.open({ token });
    // Until it has a title of its own, it goes by its view's name.
    expect((await opened()).view?.name).toBe("Draft 3");
    await owner.call().catalog.updateView({
      viewId: form.id,
      patch: {
        form: { title: "Propose a talk", fields: [{ column: "title" }] },
      },
    });
    const told = await opened();
    expect(told.view?.name).toBe("Propose a talk");
    expect(told.table).toBeNull();
    expect(JSON.stringify(told)).not.toMatch(/Draft 3|Talks/);
  });

  it("says a field's description beside the question a form asks without one, and on no other link", async () => {
    const note = "Paid by the sponsor: never say it";
    const { name: fee } = await owner.call().catalog.addColumn({
      tableId,
      label: "Fee",
      fieldType: "text",
      description: note,
    });
    const descriptionOn = async (token: string) => {
      const { columns } = await visitor.call().share.open({ token });
      return columns.find((column) => column.name === fee)?.description;
    };
    expect(await descriptionOn((await link()).token)).toBeNull();
    const { baseId } = await db
      .selectFrom("dataTables")
      .select("baseId")
      .where("id", "=", tableId)
      .executeTakeFirstOrThrow();
    const { token } = await owner.call().catalog.createBaseShare({ baseId });
    const { tables } = await visitor.call().share.openBase({ token });
    expect(JSON.stringify(tables)).toContain("Fee");
    expect(JSON.stringify(tables)).not.toContain(note);

    const form = await owner
      .call()
      .catalog.createView({ tableId, name: "Fees", viewType: "form" });
    const ask = (field: { column: string; description?: string }) =>
      owner.call().catalog.updateView({
        viewId: form.id,
        patch: { form: { fields: [field] } },
      });
    await ask({ column: fee });
    const asked = (await owner.call().catalog.createShare({ viewId: form.id }))
      .token;
    expect(await descriptionOn(asked)).toBe(note);
    await ask({ column: fee, description: "In euros" });
    expect(await descriptionOn(asked)).toBeNull();
  });

  it("opens a link with no password at once, and buys no proof", async () => {
    const { token } = await link();
    expect(await unlock(token, "anything at all")).toEqual({
      locked: false,
      access: null,
    });
  });

  it("opens nothing for a wrong password, nor with another link's proof", async () => {
    const { token } = await link(LINK_PASSWORD);
    expect(await unlock(token, "not the password")).toEqual({
      locked: true,
      access: null,
    });
    const other = await link("another link password");
    const proof = (await unlock(other.token, "another link password")).access;
    const borrowed = await visitor
      .call()
      .share.open({ token, access: proof ?? undefined });
    expect(borrowed.locked).toBe(true);
    expect(
      await errorCode(
        visitor.call().share.rows({ token, access: proof ?? undefined }),
      ),
    ).toBe("share_password_asked");
  });

  it("locks the link after so many wrong passwords, and keeps open who gave the right one", async () => {
    const { token } = await link(LINK_PASSWORD);
    const access = (await unlock(token, LINK_PASSWORD)).access ?? undefined;
    for (let attempt = 1; attempt < ATTEMPTS; attempt += 1) {
      expect((await unlock(token, "a guess")).locked).toBe(true);
    }
    expect(await errorCode(unlock(token, "a guess"))).toBe("share_locked");
    // Locked, even the right password waits.
    expect(await errorCode(unlock(token, LINK_PASSWORD))).toBe("share_locked");
    expect(
      (await visitor.call().share.rows({ token, access })).rows,
    ).toHaveLength(1);
  });

  it("takes a proof only within its time", async () => {
    const made = await link(LINK_PASSWORD);
    const { passwordHash } = await db
      .selectFrom("delegatedAccesses")
      .select("passwordHash")
      .where("id", "=", made.id)
      .executeTakeFirstOrThrow();
    const proof = (at: number) =>
      issueShareAccess(
        env.AUTH_ENCRYPTION_KEY,
        { id: made.id, passwordHash },
        at,
      );
    const opens = async (access: string) =>
      !(await visitor.call().share.open({ token: made.token, access })).locked;
    expect([
      await opens(proof(Date.now())),
      await opens(proof(Date.now() - PROOF_MS - 1_000)),
    ]).toEqual([true, false]);
  });

  it("counts the wrong passwords again from nothing once the right one is given", async () => {
    const { token } = await link(LINK_PASSWORD);
    for (let attempt = 1; attempt < ATTEMPTS; attempt += 1) {
      await unlock(token, "a guess");
    }
    expect((await unlock(token, LINK_PASSWORD)).locked).toBe(false);
    for (let attempt = 1; attempt < ATTEMPTS; attempt += 1) {
      expect((await unlock(token, "a guess")).locked).toBe(true);
    }
    expect((await unlock(token, LINK_PASSWORD)).locked).toBe(false);
  });

  it("knows no link past its end", async () => {
    const made = await link();
    expect(
      (await visitor.call().share.open({ token: made.token })).locked,
    ).toBe(false);
    const ownerId = (
      await db
        .selectFrom("users")
        .select("id")
        .where("email", "=", `owner-${suffix}@example.org`)
        .executeTakeFirstOrThrow()
    ).id;
    await withAudit(db, { userId: ownerId }, (tx) =>
      tx
        .updateTable("delegatedAccesses")
        .set({ endsAt: new Date(Date.now() - 1_000) })
        .where("id", "=", made.id)
        .execute(),
    );
    expect(
      await errorCode(visitor.call().share.open({ token: made.token })),
    ).toBe("unknown_share");
  });

  it("knows no link revoked or never made", async () => {
    const made = await link(LINK_PASSWORD);
    await owner.call().catalog.revokeShare({ shareId: made.id });
    expect(await errorCode(unlock(made.token, LINK_PASSWORD))).toBe(
      "unknown_share",
    );
    expect(
      await errorCode(unlock(randomBytes(32).toString("base64url"), "x")),
    ).toBe("unknown_share");
  });
});
