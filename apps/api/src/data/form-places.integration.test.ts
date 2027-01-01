/**
 * A form that takes so many answers, or one from each person (ADR 0291),
 * through the real router on a migrated database.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { compareCodeUnits, type ViewConfig } from "@tableurdb/core";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "../trpc/base-world.test-helpers.js";
import {
  errorCode,
  plainBrowsers,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { listAccesses } from "./accesses.js";
import { withAudit } from "./audit-context.js";
import { eraseAccount } from "./erasure.js";
import { acceptsFormFile, openShare } from "./open-share.js";

type Form = NonNullable<ViewConfig["form"]>;

const MIGRATION = new URL(
  "../../../../packages/db/migrations/0042_the_answers_a_form_took.sql",
  import.meta.url,
);

describe("the answers a form takes", () => {
  let world: BaseWorld;
  let tableId = "";
  const catalog = () => world.owner.call().catalog;
  const stranger = () => plainBrowsers(() => world.db)();

  async function linkTo(form: Form, more: { signedInOnly?: boolean } = {}) {
    const { id: viewId } = await catalog().createView({
      tableId,
      name: `Form ${randomUUID()}`,
      viewType: "form",
      config: { form },
    });
    const { id, token } = await catalog().createShare({ viewId, ...more });
    return { viewId, id, token };
  }
  const submit = (
    token: string,
    name: string,
    page: TestBrowser = stranger(),
    key?: string,
  ) =>
    page.call().share.submit({
      token,
      values: { name },
      ...(key === undefined ? {} : { key }),
    });
  const standing = async (token: string, page: TestBrowser = stranger()) => {
    const opened = await page.call().share.open({ token });
    return opened.locked ? "locked" : opened.view.window;
  };
  const taken = async (viewId: string) =>
    (await catalog().formAnswers({ viewId })).taken;
  const rowsNamed = async (name: string) =>
    (await world.owner.call().rows.read({ tableId, limit: 1000 })).rows.filter(
      (row) => (row as Record<string, unknown>).name === name,
    );
  const idOf = async (name: string) => (await rowsNamed(name))[0]?.id ?? "";

  beforeAll(async () => {
    world = await baseWorld("form_places", "Registrations");
    tableId = (
      await catalog().createTable({
        baseId: world.baseId,
        name: "People",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "papers", label: "Papers", fieldType: "attachment" },
        ],
      })
    ).id;
  }, 120_000);
  afterAll(async () => {
    await world.close();
  });

  it("closes its links once it has them all, whichever took them", async () => {
    const { viewId, token } = await linkTo({ maxAnswers: 2 });
    const { token: other } = await catalog().createShare({ viewId });
    await submit(token, "Ada");
    expect(await standing(token)).toBe("open");
    expect(await taken(viewId)).toBe(1);
    await submit(other, "Bea");
    expect([await standing(token), await standing(other)]).toEqual([
      "full",
      "full",
    ]);
    expect(await errorCode(submit(token, "Cleo"))).toBe("form_full");
    expect(await rowsNamed("Cleo")).toEqual([]);
    expect(await taken(viewId)).toBe(2);
  });

  it("gives the last place to one of those who ask for it at once", async () => {
    const { viewId, token } = await linkTo({ maxAnswers: 3 });
    const codes = await Promise.all(
      Array.from({ length: 8 }, () => errorCode(submit(token, "Dora"))),
    );
    expect(codes.sort(compareCodeUnits)).toEqual([
      ...Array.from({ length: 5 }, () => "form_full"),
      ...Array.from({ length: 3 }, () => "ok"),
    ]);
    expect(await rowsNamed("Dora")).toHaveLength(3);
    expect(await taken(viewId)).toBe(3);
  });

  it("tells whoever took the last place that they have it, sent again", async () => {
    const { token } = await linkTo({ maxAnswers: 1 });
    const key = randomUUID();
    const both = await Promise.all([
      submit(token, "Edda", stranger(), key),
      submit(token, "Edda", stranger(), key),
    ]);
    expect(both[0]).toEqual(both[1]);
    expect(await submit(token, "Edda", stranger(), key)).toEqual(both[0]);
    expect(await rowsNamed("Edda")).toHaveLength(1);
  });

  it("gives back the place of a row deleted, and counts one put back", async () => {
    const { viewId, token } = await linkTo({ maxAnswers: 1 });
    await submit(token, "Fay");
    const rowId = await idOf("Fay");
    await world.owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    expect([await standing(token), await taken(viewId)]).toEqual(["open", 0]);
    await submit(token, "Gil");
    expect(await standing(token)).toBe("full");
    // Put back beside the one that took its place: both are there.
    await world.owner.call().rows.restore({ tableId, rowIds: [rowId] });
    expect(await errorCode(submit(token, "Hugo"))).toBe("form_full");
    await catalog().updateView({ viewId, patch: { form: { maxAnswers: 5 } } });
    expect(await taken(viewId)).toBe(2);
  });

  it("counts no row added in the base, nor one that a link completes", async () => {
    const { viewId, token } = await linkTo({ maxAnswers: 1 });
    const { id: rowId } = await world.owner
      .call()
      .rows.insert({ tableId, values: { name: "Hana" } });
    const { token: toRow } = await catalog().createRowShare({ viewId, rowId });
    await submit(toRow, "Hana H.");
    expect(await taken(viewId)).toBe(0);
    await submit(token, "Ida");
    // Full for whoever adds a row; what completes one is not concerned.
    expect(await errorCode(submit(token, "Jo"))).toBe("form_full");
    expect(await standing(toRow)).toBe("open");
    await submit(toRow, "Hana again");
    expect(await rowsNamed("Hana again")).toHaveLength(1);
  });

  it("takes answers again once it is told to take more", async () => {
    const { viewId, token } = await linkTo({ maxAnswers: 1 });
    await submit(token, "Kay");
    await catalog().updateView({
      viewId,
      patch: { form: { maxAnswers: 2 } },
    });
    expect(await standing(token)).toBe("open");
    await catalog().updateView({ viewId, patch: { form: null } });
    await submit(token, "Lou");
    await submit(token, "Lou");
    // Counted all the same, for the day a number is set.
    expect(await taken(viewId)).toBe(3);
  });

  it("takes neither a file nor a choice of rows once it is full", async () => {
    const { token } = await linkTo({ maxAnswers: 1 });
    const open = () =>
      openShare(
        {
          db: world.db,
          encryptionKey: undefined as never,
          visitor: () => Promise.resolve(null),
        },
        { token },
        "rows.write",
      );
    expect(acceptsFormFile(await open(), "papers")).toBe(true);
    await submit(token, "Mia");
    expect(acceptsFormFile(await open(), "papers")).toBe(false);
    expect(
      await errorCode(
        stranger().call().share.linkRows({ token, column: "papers" }),
      ),
    ).toBe("form_full");
  });

  it("asks who answers, and takes one answer from each", async () => {
    const { viewId, token } = await linkTo({ oncePerPerson: true });
    // Its link was not kept to signed-in people: the form asks it.
    expect(await errorCode(submit(token, "Nora"))).toBe("share_signed_out");
    expect(await errorCode(stranger().call().share.open({ token }))).toBe(
      "share_signed_out",
    );
    const codes = await Promise.all(
      [1, 2, 3].map(() => errorCode(submit(token, "Nora", world.viewer))),
    );
    expect(codes.sort(compareCodeUnits)).toEqual([
      "form_answered",
      "form_answered",
      "ok",
    ]);
    expect(await standing(token, world.viewer)).toBe("answered");
    expect(await standing(token, world.owner)).toBe("open");
    await submit(token, "Olive", world.owner);
    expect(await taken(viewId)).toBe(2);
    // Their row deleted, they may answer again.
    await world.owner
      .call()
      .rows.deleteMany({ tableId, rowIds: [await idOf("Nora")] });
    await submit(token, "Nora again", world.viewer);
  });

  it("lists its links as they open, for signed-in people", async () => {
    const asks = await linkTo({ oncePerPerson: true });
    const open = await linkTo({ maxAnswers: 5 });
    const { id: rowId } = await world.owner
      .call()
      .rows.insert({ tableId, values: { name: "Theo" } });
    const toRow = await catalog().createRowShare({
      viewId: asks.viewId,
      rowId,
    });
    const { accesses } = await listAccesses(world.db, { limit: 1000 });
    const listed = (id: string) =>
      accesses.find((access) => access.id === id)?.signedInOnly;
    expect(listed(asks.id)).toBe(true);
    expect(listed(open.id)).toBe(false);
    // One that completes a row takes no place, and asks nobody.
    expect(listed(toRow.id)).toBe(false);
  });

  it("asks nobody who they are for a row it has completed", async () => {
    const { viewId } = await linkTo({ oncePerPerson: true });
    const { id: rowId } = await world.owner
      .call()
      .rows.insert({ tableId, values: { name: "Uma" } });
    const { token } = await catalog().createRowShare({ viewId, rowId });
    await submit(token, "Uma U.");
    await submit(token, "Uma V.");
    expect(await rowsNamed("Uma V.")).toHaveLength(1);
    expect(await taken(viewId)).toBe(0);
  });

  it("tells one who has answered that they have, though it is full", async () => {
    const { token } = await linkTo({ oncePerPerson: true, maxAnswers: 1 });
    await submit(token, "Pia", world.viewer);
    expect(await standing(token, world.viewer)).toBe("answered");
    expect(await standing(token, world.owner)).toBe("full");
  });

  it("says what it has taken to whoever may set it, and to no other", async () => {
    const { viewId } = await linkTo({ maxAnswers: 1 });
    expect(
      await errorCode(world.viewer.call().catalog.formAnswers({ viewId })),
    ).toBe("access_denied");
    const { id: grid } = await catalog().createView({
      tableId,
      name: "Grid",
      viewType: "grid",
    });
    expect(await errorCode(catalog().formAnswers({ viewId: grid }))).toBe(
      "unknown_view",
    );
  });

  it("holds no more than a form may say, nor less than one", async () => {
    for (const maxAnswers of [0, 1.5, 10_001]) {
      expect([maxAnswers, await errorCode(linkTo({ maxAnswers }))]).not.toEqual(
        [maxAnswers, "ok"],
      );
    }
  });

  it("finds the answers taken before in the trail", async () => {
    const open = await linkTo({});
    const known = await linkTo({}, { signedInOnly: true });
    await submit(open.token, "Quinn", world.viewer);
    await submit(known.token, "Rosa", world.viewer);
    // One a stranger answered, that asks to sign in since: the trail names its
    // maker, who has answered nothing.
    const later = await linkTo({});
    await submit(later.token, "Tess");
    await catalog().changeShare({ shareId: later.id, signedInOnly: true });
    const kept = () =>
      world.db
        .selectFrom("formAnswers")
        .select(["viewId", "rowId", "userId", "answeredAt"])
        .where("viewId", "in", [open.viewId, known.viewId, later.viewId])
        .orderBy("rowId")
        .execute();
    const before = await kept();
    expect(
      before.map(({ userId }) => String(userId)).sort(compareCodeUnits),
    ).toEqual(["null", "null", world.viewerId].sort(compareCodeUnits));
    await world.db.deleteFrom("formAnswers").execute();
    const written = (await readFile(MIGRATION, "utf8"))
      .split(/^(?=INSERT INTO form_answers)/m)
      .slice(1);
    expect(written).toHaveLength(2);
    for (const statement of written) {
      await sql.raw(statement).execute(world.db);
    }
    expect(await kept()).toEqual(before);
  });

  it("keeps the place of an account erased, and goes with its view", async () => {
    const { viewId, token } = await linkTo({ oncePerPerson: true });
    await submit(token, "Sam", world.viewer);
    const lines = () =>
      world.db
        .selectFrom("formAnswers")
        .select("userId")
        .where("viewId", "=", viewId)
        .execute();
    expect(await lines()).toEqual([{ userId: world.viewerId }]);
    await eraseAccount(world.db, world.viewerId, undefined);
    expect(await lines()).toEqual([{ userId: null }]);
    expect(await taken(viewId)).toBe(1);
    await withAudit(world.db, { userId: world.ownerId, source: "web" }, (tx) =>
      tx.deleteFrom("views").where("id", "=", viewId).execute(),
    );
    expect(await lines()).toEqual([]);
  });
});
