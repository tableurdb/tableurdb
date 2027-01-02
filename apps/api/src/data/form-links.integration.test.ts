/**
 * A form that asks for rows of another table, through the real router on a
 * migrated database: what its public link offers, what it takes, and that it
 * tells a stranger nothing more than the names its maker may let out.
 */
import { randomBytes } from "node:crypto";
import type { ViewConfig } from "@tableurdb/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "../trpc/base-world.test-helpers.js";
import {
  enrollTotp,
  errorCode,
  joinBase,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { narrowOn } from "./rules.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const HOUR = 3_600_000;

type Asked = NonNullable<NonNullable<ViewConfig["form"]>["fields"]>[number];

const where = (column: string, value: string) => ({
  conjunction: "and" as const,
  conditions: [{ column, op: "is" as const, value }],
});

describe("the rows a form asks for", () => {
  let world: BaseWorld;
  let owner: BaseWorld["owner"];
  /** Writes and publishes on the base: makes links of their own. */
  let editor: TestBrowser;
  let editorId = "";
  /** Signed in, with a role on nothing. */
  let guest: TestBrowser;
  /** Not signed in. */
  let nobody: TestBrowser;
  let clients = "";
  let products = "";
  let visits = "";
  const ids: Record<string, string> = {};

  const browsers = plainBrowsers(() => world.db);
  const suffix = randomBytes(6).toString("hex");
  const signUp = (page: TestBrowser, name: string) =>
    signUpProved(page, world.db, {
      email: `${name.toLowerCase()}-${suffix}@example.org`,
      displayName: `${name} Person`,
      password: PASSWORD,
    });

  /** A form's link, made by `maker`, that asks `fields`. */
  const formLink = async (
    fields: readonly Asked[] | undefined,
    given: {
      maker?: TestBrowser;
      tableId?: string;
      form?: ViewConfig["form"];
      signedInOnly?: boolean;
    } = {},
  ) => {
    const view = await owner.call().catalog.createView({
      tableId: given.tableId ?? visits,
      name: `Form ${randomBytes(4).toString("hex")}`,
      viewType: "form",
      config: {
        form: { ...given.form, ...(fields ? { fields: [...fields] } : {}) },
      },
    });
    return (
      await (given.maker ?? owner).call().catalog.createShare({
        viewId: view.id,
        signedInOnly: given.signedInOnly ?? false,
      })
    ).token;
  };
  const ALL: readonly Asked[] = [
    { column: "title" },
    { column: "client" },
    { column: "products" },
  ];
  const offered = async (
    token: string,
    column: string,
    asked: { search?: string; ids?: string[] } = {},
  ) =>
    (await nobody.call().share.linkRows({ token, column, ...asked })).rows.map(
      ({ label }) => label,
    );
  const asks = async (token: string) => {
    const opened = await nobody.call().share.open({ token });
    if (!("columns" in opened)) throw new Error("the link is locked");
    return opened.columns.map(({ name }) => name);
  };
  const send = (
    token: string,
    values: Record<string, string | string[]>,
    page = nobody,
  ) => page.call().share.submit({ token, values });
  const id = (name: string) => ids[name] ?? "";
  const linked = async (title: string) => {
    const page = await owner.call().rows.read({ tableId: visits, limit: 1000 });
    const row = page.rows.find((one) => one.title === title);
    const labels = (value: unknown) =>
      (value as { label: string }[]).map(({ label }) => label).sort();
    return row && [labels(row.client), labels(row.products)];
  };

  beforeAll(async () => {
    world = await baseWorld("form_links", "Visits");
    owner = world.owner;
    editor = browsers();
    editorId = await signUp(editor, "Eddie");
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: editorId,
      role: "editor",
    });
    guest = browsers();
    await signUp(guest, "Greta");
    nobody = browsers();

    const table = async (name: string, columns: object[] = []) =>
      (
        await owner.call().catalog.createTable({
          baseId: world.baseId,
          name,
          columns: [
            { name: "title", label: "Name", fieldType: "text" },
            ...columns,
          ] as never,
        })
      ).id;
    clients = await table("Clients", [
      { name: "city", label: "City", fieldType: "text" },
      { name: "open", label: "Open", fieldType: "boolean" },
    ]);
    products = await table("Products");
    visits = await table("Visits");
    await owner.call().catalog.addRelation({
      tableId: visits,
      name: "client",
      label: "Client",
      kind: "one_to_many",
      targetTableId: clients,
      twoWay: true,
    });
    await owner.call().catalog.addRelation({
      tableId: visits,
      name: "host",
      label: "Host",
      kind: "one_to_many",
      targetTableId: clients,
      twoWay: false,
    });
    await owner.call().catalog.updateColumn({
      tableId: visits,
      name: "host",
      config: {
        selectFrom: {
          filter: {
            conjunction: "and",
            conditions: [{ column: "open", op: "is", value: true }],
          },
        },
      },
    });
    await owner.call().catalog.addRelation({
      tableId: visits,
      name: "products",
      label: "Products",
      kind: "many_to_many",
      targetTableId: products,
      twoWay: true,
    });
    const add = async (
      tableId: string,
      name: string,
      more: Record<string, string | boolean> = {},
    ) => {
      ids[name] = (
        await owner
          .call()
          .rows.insert({ tableId, values: { title: name, ...more } })
      ).id;
    };
    await add(clients, "Élan", { city: "Lyon", open: true });
    await add(clients, "Fjord", { city: "Oslo", open: true });
    await add(clients, "Closed", { city: "Lyon", open: false });
    await add(products, "Bolt");
    await add(products, "Nut");
  }, 180_000);

  afterAll(async () => {
    await world.close();
  });

  it("offers them by their names alone", async () => {
    const token = await formLink(ALL);
    expect(await asks(token)).toEqual(["title", "client", "products"]);
    const { rows } = await nobody
      .call()
      .share.linkRows({ token, column: "client", search: "elan" });
    expect(rows).toEqual([{ id: id("Élan"), label: "Élan" }]);
    // The city would tell them apart in the application: nobody said that
    // the form shows it, so it is neither shown nor searched.
    expect(await offered(token, "client", { search: "Lyon" })).toEqual([]);
    expect((await offered(token, "products")).sort()).toEqual(["Bolt", "Nut"]);
    // Those chosen before the page was opened are named again.
    expect(
      await offered(token, "client", { ids: [id("Fjord"), id("Bolt")] }),
    ).toEqual(["Fjord"]);
  });

  it("writes the rows chosen with the answer", async () => {
    const token = await formLink(ALL);
    await send(token, {
      title: "Both",
      client: [id("Fjord")],
      products: [id("Bolt"), id("Nut"), id("Bolt")],
    });
    expect(await linked("Both")).toEqual([["Fjord"], ["Bolt", "Nut"]]);
    await send(token, { title: "Neither", client: [] });
    expect(await linked("Neither")).toEqual([[], []]);
  });

  it("writes them for whoever signed in, on its maker's word", async () => {
    const token = await formLink(ALL, { signedInOnly: true });
    const read = { token, column: "client" };
    expect(await errorCode(nobody.call().share.linkRows(read))).not.toBe("ok");
    expect((await guest.call().share.linkRows(read)).rows).toHaveLength(3);
    await send(token, { title: "Greta's", client: [id("Fjord")] }, guest);
    expect(await linked("Greta's")).toEqual([["Fjord"], []]);
  });

  it("refuses a row it does not offer, naming the field", async () => {
    const token = await formLink(ALL);
    const gone = "00000000-0000-4000-8000-000000000000";
    // A client's key may hold a line break: it is looked for, and not found.
    for (const wrong of [id("Bolt"), gone, "no row\n"]) {
      const refusal = await send(token, {
        title: "Wrong",
        client: [wrong],
      }).catch((error: unknown) => (error as { cause?: unknown }).cause);
      expect(refusal).toMatchObject({
        code: "link_outside_selection",
        field: "client",
      });
    }
    expect(
      await errorCode(
        send(token, { title: "Wrong", client: [id("Élan"), id("Fjord")] }),
      ),
    ).toBe("invalid_link_count");
    // One that no row can have goes no further than the door.
    for (const wrong of ["no row\0", "long ".repeat(201)]) {
      await expect(
        send(token, { title: "Wrong", products: [wrong] }),
      ).rejects.toThrow();
    }
    expect(await linked("Wrong")).toBeUndefined();
  });

  it("asks for one that is required", async () => {
    const token = await formLink([
      { column: "title" },
      { column: "client", required: true },
    ]);
    expect(await errorCode(send(token, { title: "None" }))).toBe(
      "value_required",
    );
    expect(await errorCode(send(token, { title: "None", client: [] }))).toBe(
      "value_required",
    );
    expect(await linked("None")).toBeUndefined();
  });

  it("asks for none that the form does not list, or hides", async () => {
    const silent = await formLink(undefined);
    const hiding = await formLink([
      { column: "title" },
      { column: "client", hidden: true },
    ]);
    for (const token of [silent, hiding]) {
      expect(await asks(token)).not.toContain("client");
      expect(await errorCode(offered(token, "client"))).toBe("unknown_column");
      await send(token, { title: "Not asked", client: [id("Fjord")] });
      expect(await linked("Not asked")).toEqual([[], []]);
    }
  });

  it("asks for none that would take a row from another", async () => {
    const back = await world.db
      .selectFrom("dataColumns")
      .select("name")
      .where("tableId", "=", clients)
      .where("fieldType", "in", [
        "relation_one_to_many",
        "relation_many_to_many",
      ])
      .executeTakeFirst();
    if (!back) throw new Error("no field on the other side");
    const token = await formLink([{ column: "title" }, { column: back.name }], {
      tableId: clients,
    });
    expect(await asks(token)).toEqual(["title"]);
    expect(await errorCode(offered(token, back.name))).toBe("unknown_column");
  });

  it("answers on no other link, nor once the form is closed", async () => {
    const over = await formLink(ALL, {
      form: { openUntil: new Date(Date.now() - HOUR).toISOString() },
    });
    expect(await errorCode(offered(over, "client"))).toBe("form_closed");
    const grid = await owner.call().catalog.createView({
      tableId: visits,
      name: "Sheet",
      viewType: "grid",
    });
    const { token } = await owner
      .call()
      .catalog.createShare({ viewId: grid.id });
    expect(await errorCode(offered(token, "client"))).toBe("unknown_share");
    expect(await errorCode(offered(await formLink(ALL), "title"))).toBe(
      "unknown_column",
    );
  });

  it("keeps to the rows its field takes", async () => {
    const token = await formLink([{ column: "title" }, { column: "host" }]);
    expect((await offered(token, "host")).sort()).toEqual(["Fjord", "Élan"]);
    expect(await offered(token, "host", { ids: [id("Closed")] })).toEqual([]);
    expect(
      await errorCode(send(token, { title: "Shut", host: [id("Closed")] })),
    ).toBe("link_outside_selection");
    expect(await linked("Shut")).toBeUndefined();
  });

  it("is not made to offer rows by someone who may not let them out", async () => {
    // Writes the table the form is of, and reads some of the clients.
    const writer = browsers();
    const writerId = await signUp(writer, "Wanda");
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: writerId,
      role: "editor",
    });
    await narrowOn(world.db, world.ownerId, {
      tableId: clients,
      userId: writerId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "city", op: "is", value: "Oslo" }],
      },
      columns: [],
    });
    const view = await owner.call().catalog.createView({
      tableId: visits,
      name: "Shared",
      viewType: "form",
      config: { form: { fields: [{ column: "title" }] } },
    });
    const ask = (page: TestBrowser, columns: readonly string[]) =>
      errorCode(
        page.call().catalog.updateView({
          viewId: view.id,
          patch: { form: { fields: columns.map((column) => ({ column })) } },
        }),
      );
    // Nobody holds a link to it yet: its maker will see what it asks.
    expect(await ask(writer, ["title", "client"])).toBe("ok");
    expect(await ask(writer, ["title"])).toBe("ok");
    const { token } = await owner
      .call()
      .catalog.createShare({ viewId: view.id });
    expect(await ask(writer, ["title", "client"])).toBe("view_linked");
    expect(await asks(token)).toEqual(["title"]);
    // Reads them all, and may take none out.
    await owner.call().catalog.setTableRole({
      tableId: clients,
      userId: writerId,
      role: "reader",
    });
    expect(await ask(writer, ["title", "client"])).toBe("view_linked");
    // Another link of the form, to rows they may let out, is theirs to add.
    expect(await ask(writer, ["title", "products"])).toBe("ok");
    expect(await ask(owner, ["title", "client"])).toBe("ok");
    expect(await asks(token)).toEqual(["title", "client"]);
    // What it asks already is no news: the rest of the form is theirs.
    expect(await ask(writer, ["client", "title"])).toBe("ok");
  });

  it("offers no more rows by the word of someone who may not let them out", async () => {
    const { catalog } = owner.call();
    // Whoever keeps the fields of the visits, and reads some of the clients.
    const keeper = browsers();
    const keeperId = await signUp(keeper, "Kim");
    await enrollTotp(keeper);
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: keeperId,
      role: "editor",
    });
    await narrowOn(world.db, world.ownerId, {
      tableId: clients,
      userId: keeperId,
      rowFilter: where("city", "Oslo"),
      columns: [],
    });
    await catalog.setTableRole({
      tableId: visits,
      userId: keeperId,
      role: "owner",
    });
    const chosen = await catalog.createView({
      tableId: clients,
      name: "Taken by visits",
      viewType: "grid",
    });
    await catalog.updateView({
      viewId: chosen.id,
      config: { filter: where("city", "Oslo") },
    });
    const guide = await catalog.addRelation({
      tableId: visits,
      name: "guide",
      label: "Guide",
      kind: "one_to_many",
      targetTableId: clients,
      twoWay: false,
    });
    const select = (page: TestBrowser, config: object, label?: string) =>
      errorCode(
        page.call().catalog.updateColumn({
          tableId: visits,
          name: guide.name,
          config,
          ...(label ? { label } : {}),
        } as never),
      );
    const byView = { selectFrom: { view: chosen.id } };
    expect(await select(owner, byView)).toBe("ok");
    const widen = (page: TestBrowser, patch: object) =>
      errorCode(page.call().catalog.updateView({ viewId: chosen.id, patch }));
    // No form that is open asks for it yet.
    expect(await widen(keeper, { filtersDisabled: true })).toBe("ok");
    expect(await widen(keeper, { filtersDisabled: false })).toBe("ok");

    const token = await formLink([{ column: "title" }, { column: guide.name }]);
    expect(await offered(token, guide.name)).toEqual(["Fjord"]);
    // Neither through the view its choices are in,
    expect(await widen(keeper, { filtersDisabled: true })).toBe("view_linked");
    expect(await widen(keeper, { filter: null })).toBe("view_linked");
    // nor by the field itself,
    for (const config of [
      {},
      { selectFrom: { filter: where("city", "Lyon") } },
    ]) {
      expect(await select(keeper, config)).toBe("link_offered");
    }
    expect(await offered(token, guide.name)).toEqual(["Fjord"]);
    // whose name, and what is not its choices, are theirs to change.
    expect(await select(keeper, byView, "Led by")).toBe("ok");
    expect(await widen(keeper, { rowHeight: "tall" })).toBe("ok");
    expect(await widen(owner, { filter: where("city", "Lyon") })).toBe("ok");
    expect(await offered(token, guide.name)).toEqual(["Élan", "Closed"]);
  });

  it("offers what its maker reads, and nothing once they may not let it out", async () => {
    const token = await formLink(ALL, { maker: editor });
    expect(await offered(token, "client")).toHaveLength(3);
    await narrowOn(world.db, world.ownerId, {
      tableId: clients,
      userId: editorId,
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "city", op: "is", value: "Oslo" }],
      },
      columns: [],
    });
    expect(await offered(token, "client")).toEqual(["Fjord"]);
    expect(
      await errorCode(send(token, { title: "Kept", client: [id("Élan")] })),
    ).toBe("link_outside_selection");
    await send(token, { title: "Kept", client: [id("Fjord")] });
    expect(await linked("Kept")).toEqual([["Fjord"], []]);
    // A role that takes nothing out of the table: its names stay in.
    await owner.call().catalog.setTableRole({
      tableId: clients,
      userId: editorId,
      role: "reader",
    });
    expect(await asks(token)).toEqual(["title", "products"]);
    expect(await errorCode(offered(token, "client"))).toBe("unknown_column");
  });
});
