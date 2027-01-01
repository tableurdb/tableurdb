/**
 * An answer corrected by whoever sent it (ADR 0308), through the real router
 * on a migrated database: when its page may offer it, what the form's link then
 * opens on, for how long, and who may change the form meanwhile.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import type { ViewConfig, ViewConfigPatch } from "@tableurdb/core";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerAttachmentRoutes } from "../attachments.js";
import { keyRing } from "../auth/key-ring.js";
import { createMadeRole } from "../data/made-roles.js";
import { setMemberRole } from "../data/members.js";
import { DiskStore } from "../files/index.js";
import { type BaseWorld, baseWorld } from "../trpc/base-world.test-helpers.js";
import {
  errorCode,
  plainBrowsers,
  type TestBrowser,
} from "../trpc/caller.test-helpers.js";
import { uploadSlots } from "../upload-slots.js";

type Form = NonNullable<ViewConfig["form"]>;

const HOUR_MS = 3_600_000;
const BOUNDARY = "----tableurdb-correct";
const FORM: Form = {
  fields: [{ column: "name" }, { column: "phone" }],
  correctDays: 7,
};

describe("an answer corrected by whoever sent it", () => {
  let world: BaseWorld;
  let tableId = "";
  let roles = 0;

  const catalog = () => world.owner.call().catalog;
  const stranger = () => plainBrowsers(() => world.db)();

  /** What the base's other member may do there, and nothing else. */
  async function hold(permissions: readonly string[]) {
    const role = await createMadeRole(world.db, world.ownerId, {
      name: `Role ${String((roles += 1))}`,
      permissions: permissions as never,
    });
    await setMemberRole(world.db, world.ownerId, {
      baseId: world.baseId,
      userId: world.viewerId,
      role,
    });
  }
  async function linkTo(
    form: Form,
    more: { signedInOnly?: boolean; password?: string } = {},
    maker: TestBrowser = world.owner,
  ) {
    const { id: viewId } = await catalog().createView({
      tableId,
      name: `Form ${randomUUID()}`,
      viewType: "form",
      config: { form },
    });
    const made = await maker.call().catalog.createShare({ viewId, ...more });
    return { viewId, id: made.id, token: made.token };
  }
  const rows = async () =>
    (await world.owner.call().rows.read({ tableId, limit: 1000 })).rows;
  /** An answer sent as its page does, and the row it made. */
  async function answer(
    token: string,
    { page = stranger(), access }: { page?: TestBrowser; access?: string } = {},
  ) {
    const key = randomUUID();
    const name = `Ada ${key}`;
    const { correctable } = await page.call().share.submit({
      token,
      values: { name, phone: "0102" },
      key,
      ...(access === undefined ? {} : { access }),
    });
    const row = (await rows()).find((one) => one.name === name);
    return { key, name, correctable, rowId: row?.id ?? "" };
  }
  /** The form's link again, on the answer sent under `answer`. */
  const reopened = async (
    token: string,
    answer: string,
    { page = stranger(), access }: { page?: TestBrowser; access?: string } = {},
  ) => {
    const link = await page.call().share.open({ token, answer, access });
    return link.locked ? "locked" : link.row?.values;
  };
  const correct = (
    token: string,
    answer: string,
    values: Record<string, unknown>,
    seen: Record<string, unknown>,
    page: TestBrowser = stranger(),
  ) =>
    page.call().share.submit({
      token,
      answer,
      values,
      seen,
      key: randomUUID(),
    } as never);
  const rowOf = async (rowId: string) =>
    (await rows()).find(({ id }) => id === rowId);
  /** As if everything had been sent that long ago. */
  const sentAgo = (hours: number) =>
    world.db
      .updateTable("apiCreations")
      .set({ createdAt: new Date(Date.now() - hours * HOUR_MS) })
      .execute();

  beforeAll(async () => {
    world = await baseWorld("form_correction", "Registrations");
    tableId = (
      await catalog().createTable({
        baseId: world.baseId,
        name: "People",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "phone", label: "Phone", fieldType: "text" },
          { name: "note", label: "Note", fieldType: "text" },
        ],
      })
    ).id;
  }, 120_000);
  afterAll(async () => {
    await world.close();
  });

  it("opens on the row it made, and changes that one", async () => {
    const { id, token } = await linkTo(FORM);
    const sent = await answer(token);
    expect(sent.correctable).toBe(true);
    const before = (await rows()).length;
    expect(await reopened(token, sent.key)).toEqual({
      name: sent.name,
      phone: "0102",
    });
    // The link alone still opens on nothing.
    expect(await stranger().call().share.open({ token })).toMatchObject({
      row: null,
    });
    const again = await correct(
      token,
      sent.key,
      { phone: "0304" },
      { phone: "0102" },
    );
    expect(again.correctable).toBe(false);
    expect(await rows()).toHaveLength(before);
    expect(await rowOf(sent.rowId)).toMatchObject({
      name: sent.name,
      phone: "0304",
    });
    const { source, userId } = await world.db
      .selectFrom("auditEvents")
      .select(["source", "userId"])
      .where("recordId", "=", sent.rowId)
      .where("action", "=", "update")
      .executeTakeFirstOrThrow();
    expect({ source, userId }).toEqual({
      source: `form:${id}`,
      userId: world.ownerId,
    });
    // Its last answer is told of a row's own link, and of no form's.
    const { lastUsedAt } = await world.db
      .selectFrom("delegatedAccesses")
      .select("lastUsedAt")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(lastUsedAt).toBeNull();
    // Opened as often as they like, on what the row then holds.
    expect(await reopened(token, sent.key)).toMatchObject({ phone: "0304" });
  });

  it("is told of what the team wrote meanwhile, and writes over none of it", async () => {
    const { token } = await linkTo(FORM);
    const { key, rowId } = await answer(token);
    await world.owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: { phone: "ours", note: "called" } }],
    });
    expect(
      await errorCode(correct(token, key, { phone: "9" }, { phone: "0102" })),
    ).toBe("row_conflict");
    expect(await rowOf(rowId)).toMatchObject({ phone: "ours", note: "called" });
  });

  it("lasts the days its form gives, from when it was sent", async () => {
    const { token } = await linkTo({ ...FORM, correctDays: 2 });
    const { key, rowId } = await answer(token);
    await sentAgo(47);
    expect(await reopened(token, key)).toMatchObject({ phone: "0102" });
    await sentAgo(49);
    expect(await errorCode(reopened(token, key))).toBe("answer_settled");
    expect(
      await errorCode(correct(token, key, { phone: "9" }, { phone: "0102" })),
    ).toBe("answer_settled");
    expect(await rowOf(rowId)).toMatchObject({ phone: "0102" });
  });

  it("is refused by a form that does not say so, and to who sent nothing", async () => {
    const { viewId, token } = await linkTo({ ...FORM, correctDays: undefined });
    const sent = await answer(token);
    expect(sent.correctable).toBe(false);
    expect(await errorCode(reopened(token, sent.key))).toBe("answer_settled");
    // Said since, it holds for the answers there already are; unsaid, for none.
    const say = (form: Form) =>
      catalog().updateView({ viewId, patch: { form } });
    await say(FORM);
    expect(await reopened(token, sent.key)).toMatchObject({ phone: "0102" });
    await say({ ...FORM, correctDays: undefined });
    expect(await errorCode(reopened(token, sent.key))).toBe("answer_settled");
    const { token: other } = await linkTo(FORM);
    // Neither an unknown answer, nor one that another form took.
    for (const key of [randomUUID(), sent.key]) {
      expect(await errorCode(reopened(other, key))).toBe("answer_settled");
    }
    // A program that names its answer by nothing cannot ask for it.
    const nameless = await stranger()
      .call()
      .share.submit({ token: other, values: { name: "Nameless" } });
    expect(nameless.correctable).toBe(false);
  });

  it("is corrected on a form that is full, and not on one that has closed", async () => {
    const { viewId, token } = await linkTo({ ...FORM, maxAnswers: 1 });
    const { key, rowId } = await answer(token);
    expect(await errorCode(answer(token))).toBe("form_full");
    await correct(token, key, { phone: "9" }, { phone: "0102" });
    expect(await rowOf(rowId)).toMatchObject({ phone: "9" });
    await catalog().updateView({
      viewId,
      patch: { form: { ...FORM, openUntil: "2026-01-01T00:00:00Z" } },
    });
    expect(
      await stranger().call().share.open({ token, answer: key }),
    ).toMatchObject({ row: null, view: { window: "ended" } });
    expect(
      await errorCode(correct(token, key, { phone: "8" }, { phone: "9" })),
    ).toBe("form_closed");
  });

  it("is kept to who answered, where the form asks who they are", async () => {
    const { token } = await linkTo({ ...FORM, oncePerPerson: true });
    const { key, rowId, correctable } = await answer(token, {
      page: world.viewer,
    });
    expect(correctable).toBe(true);
    const seen = { phone: "0102" };
    expect(await errorCode(reopened(token, key))).toBe("share_signed_out");
    expect(await errorCode(reopened(token, key, { page: world.owner }))).toBe(
      "answer_settled",
    );
    expect(
      await errorCode(correct(token, key, { phone: "9" }, seen, world.owner)),
    ).toBe("answer_settled");
    await correct(token, key, { phone: "8" }, seen, world.viewer);
    expect(await rowOf(rowId)).toMatchObject({ phone: "8" });
  });

  it("asks what a link to a row asks of whoever made the form's", async () => {
    await hold(["rows.read", "rows.write", "views.manage", "publish"]);
    const { token } = await linkTo(FORM, {}, world.viewer);
    const sent = await answer(token);
    // Answered all the same: they may take answers, not give a row out.
    expect(sent.rowId).not.toBe("");
    expect(sent.correctable).toBe(false);
    expect(await errorCode(reopened(token, sent.key))).toBe("answer_settled");
    await hold(["rows.read", "rows.write", "publish", "data.export"]);
    expect((await answer(token)).correctable).toBe(true);
    expect(await reopened(token, sent.key)).toMatchObject({ phone: "0102" });
  });

  it("asks all that the form's link asks, as it is now", async () => {
    const password = "a long password";
    const { id, token } = await linkTo(FORM, { password });
    // The proof its password gives is this page's own.
    const page = stranger();
    const { access } = await page
      .call()
      .share.unlock({ token, password })
      .then((opened) => ({ access: opened.access ?? "" }));
    const { key, correctable } = await answer(token, { page, access });
    expect(correctable).toBe(true);
    expect(await reopened(token, key)).toBe("locked");
    // Nor does it say, before its password, which answers it was sent.
    expect(await reopened(token, randomUUID())).toBe("locked");
    expect(
      await errorCode(correct(token, key, { phone: "9" }, { phone: "0102" })),
    ).toBe("share_password_asked");
    expect(await reopened(token, key, { page, access })).toMatchObject({
      phone: "0102",
    });
    await catalog().revokeShare({ shareId: id });
    expect(await errorCode(reopened(token, key, { page, access }))).toBe(
      "unknown_share",
    );
  });

  it("shows the fields the form's link asks, and no other", async () => {
    // A form that names no field asks those its link knew when it was made.
    const { id, token } = await linkTo({ correctDays: 7 });
    const { id: fieldId } = await catalog().addColumn({
      tableId,
      name: "rating",
      label: "Rating",
      fieldType: "text",
    });
    const { key, rowId } = await answer(token);
    await world.owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: { rating: "Weak" } }],
    });
    const asked = async () =>
      Object.keys((await reopened(token, key)) ?? {}).sort();
    expect(await asked()).toEqual(["name", "note", "phone"]);
    // Whoever could not give the rows out has it show no other either.
    await hold(["rows.read", "rows.write", "views.manage", "publish"]);
    const show = (by: TestBrowser) =>
      errorCode(
        by.call().catalog.showFieldsOnShare({ shareId: id, fields: [fieldId] }),
      );
    const may = async (by: TestBrowser, viewId: string) =>
      (await by.call().catalog.shares({ viewId })).mayShowFields;
    const { viewId } = await world.db
      .selectFrom("delegatedAccesses")
      .select("viewId")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    expect(await show(world.viewer)).toBe("view_linked");
    expect(await may(world.viewer, viewId ?? "")).toBe(false);
    expect(await may(world.owner, viewId ?? "")).toBe(true);
    expect(await asked()).toEqual(["name", "note", "phone"]);
    expect(await show(world.owner)).toBe("ok");
    expect(await asked()).toEqual(["name", "note", "phone", "rating"]);
    // A form that corrects nothing shows a question, and no row's value.
    const blank = await linkTo({});
    expect(await may(world.viewer, blank.viewId)).toBe(true);
    await catalog().deleteColumn({ tableId, name: "rating" });
  });

  it("keeps to the fields the form names, one its table requires left out", async () => {
    const id = (
      await catalog().createTable({
        baseId: world.baseId,
        name: "Guests",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "email", label: "Email", fieldType: "email", required: true },
          { name: "verdict", label: "Verdict", fieldType: "text" },
        ],
      })
    ).id;
    const { id: viewId } = await catalog().createView({
      tableId: id,
      name: "Come along",
      viewType: "form",
      config: { form: { fields: [{ column: "name" }], correctDays: 7 } },
    });
    const { token } = await catalog().createShare({ viewId });
    const key = randomUUID();
    const values = { name: "Ada", email: "ada@example.org" };
    await stranger().call().share.submit({ token, values, key });
    expect(await reopened(token, key)).toEqual({ name: "Ada" });
    // Made to be required since, by someone who may not give rows out: a new
    // answer is asked it, and this one says nothing of what the team wrote.
    const { rows } = await world.owner
      .call()
      .rows.read({ tableId: id, limit: 10 });
    await world.owner.call().rows.updateMany({
      tableId: id,
      updates: [{ rowId: rows[0]?.id ?? "", values: { verdict: "Refused" } }],
    });
    await catalog().updateColumn({
      tableId: id,
      name: "verdict",
      required: true,
    });
    expect(
      (await stranger().call().share.open({ token })).columns.map(
        ({ name }) => name,
      ),
    ).toEqual(["name", "email", "verdict"]);
    expect(await reopened(token, key)).toEqual({ name: "Ada" });
    await correct(token, key, { name: "Ada L." }, { name: "Ada" });
    expect(await reopened(token, key)).toEqual({ name: "Ada L." });
  });

  it("takes again what it was sent, its reply lost", async () => {
    const { token } = await linkTo(FORM);
    const { key, rowId, name } = await answer(token);
    const seen = { phone: "0102" };
    for (const time of [1, 2]) {
      expect(
        await errorCode(correct(token, key, { phone: "0203" }, seen)),
        `the time ${String(time)}`,
      ).toBe("ok");
    }
    // Changed by the team since, it is not taken for what was sent.
    await world.owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: { phone: "0999" } }],
    });
    expect(await errorCode(correct(token, key, { phone: "0203" }, seen))).toBe(
      "row_conflict",
    );
    expect(await reopened(token, key)).toMatchObject({ name, phone: "0999" });
  });

  it.each([
    ["datetime", "2026-03-14T09:30:00.000Z", "2026-03-15T09:30:00.000Z"],
    ["json", '{"b":1,"a":2}', '{"b":1,"a":3}'],
    ["number", "12.5", "13.50"],
    ["boolean", true, false],
  ] as const)("takes again a %s it was sent", async (fieldType, was, now) => {
    const name = `of_${fieldType}`;
    await catalog().addColumn({ tableId, name, label: name, fieldType });
    const { token } = await linkTo({
      fields: [{ column: "name" }, { column: name }],
      correctDays: 7,
    });
    const key = randomUUID();
    const values = { name: `Of ${key}`, [name]: was };
    await stranger().call().share.submit({ token, values, key });
    const held = (await reopened(token, key))?.[name as never] as unknown;
    const seen = typeof held === "object" ? JSON.stringify(held) : held;
    const again = () =>
      errorCode(correct(token, key, { [name]: now }, { [name]: seen }));
    expect([await again(), await again()]).toEqual(["ok", "ok"]);
  });

  it("is refused, not half saved, where its row was locked meanwhile", async () => {
    const { token, viewId } = await linkTo(FORM);
    const { key, rowId, name } = await answer(token);
    const late = { name: "Late", phone: "0304" };
    const sent = () => errorCode(correct(token, key, late, { name }));
    // A question taken off the form, and the other left as it was.
    await catalog().updateView({
      viewId,
      patch: { form: { ...FORM, fields: [{ column: "name" }] } },
    });
    expect(await sent()).toBe("form_field_hidden");
    await catalog().updateView({ viewId, patch: { form: FORM } });
    for (const status of ["submitted", "locked"] as const) {
      await world.owner.call().rows.setStatus({ tableId, rowId, status });
    }
    expect(await sent()).toBe("form_field_hidden");
    expect(await rowOf(rowId)).toMatchObject({ name, phone: "0102" });
    // Nothing changed, there is nothing to refuse.
    expect(await errorCode(correct(token, key, {}, {}))).toBe("ok");
  });

  it("is not offered where nothing of it can be changed any more", async () => {
    const { token } = await linkTo(FORM);
    const { key, rowId, name } = await answer(token);
    const again = () =>
      stranger()
        .call()
        .share.submit({ token, values: { name, phone: "0102" }, key });
    expect((await again()).correctable).toBe(true);
    for (const status of ["submitted", "locked"] as const) {
      await world.owner.call().rows.setStatus({ tableId, rowId, status });
    }
    // The same answer, sent again because its reply was lost.
    expect((await again()).correctable).toBe(false);
  });

  it("takes a file and a chosen row on a form that is full", async () => {
    const make = async (name: string, columns: unknown[]) =>
      (
        await catalog().createTable({
          baseId: world.baseId,
          name,
          columns: columns as never,
        })
      ).id;
    const placesId = await make("Places", [
      { name: "name", label: "Name", fieldType: "text" },
    ]);
    const guestsId = await make("Walkers", [
      { name: "name", label: "Name", fieldType: "text" },
      { name: "papers", label: "Papers", fieldType: "attachment" },
    ]);
    await catalog().addRelation({
      tableId: guestsId,
      name: "place",
      label: "Place",
      kind: "many_to_many",
      targetTableId: placesId,
      twoWay: false,
    });
    // A link to one row, and to several.
    await catalog().addRelation({
      tableId: guestsId,
      name: "start",
      label: "Start",
      kind: "one_to_many",
      targetTableId: placesId,
      twoWay: false,
    });
    const place = await world.owner
      .call()
      .rows.insert({ tableId: placesId, values: { name: "Lyon" } });
    const { id: viewId } = await catalog().createView({
      tableId: guestsId,
      name: "Walk",
      viewType: "form",
      config: {
        form: {
          fields: [
            { column: "name" },
            { column: "papers" },
            { column: "place" },
            { column: "start" },
          ],
          maxAnswers: 1,
          correctDays: 1,
        },
      },
    });
    const { token } = await catalog().createShare({ viewId });
    const key = randomUUID();
    await stranger()
      .call()
      .share.submit({ token, values: { name: "Ada" }, key });
    const app = Fastify();
    await app.register(cookie);
    await registerAttachmentRoutes(app, {
      db: world.db,
      files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-correct-"))),
      encryptionKey: keyRing(randomBytes(32)),
      uploads: uploadSlots(4),
    });
    const send = (more: string) =>
      app.inject({
        method: "POST",
        url: `/api/shares/${token}/attachments?field=papers${more}`,
        headers: {
          "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        },
        payload: `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\nA note\r\n--${BOUNDARY}--\r\n`,
      });
    expect((await send("")).statusCode).toBe(404);
    expect((await send("&answer=not-a-key")).statusCode).toBe(404);
    const sent = await send(`&answer=${key}`);
    expect(sent.statusCode).toBe(200);
    const offered = (of: { answer?: string }) =>
      stranger()
        .call()
        .share.linkRows({ token, column: "place", search: "lyo", ...of });
    expect(await errorCode(offered({}))).toBe("form_full");
    expect((await offered({ answer: key })).rows).toEqual([
      { id: place.id, label: "Lyon" },
    ]);
    const papers = [sent.json<{ key: string }>().key];
    // Twice: the first reply was lost.
    const chosen = { place: [place.id], start: [place.id] };
    const nothing = { place: [], start: [] };
    for (const seen of [{ papers: [], ...nothing }, nothing]) {
      await correct(token, key, { papers, ...chosen }, seen);
    }
    const { rows: walkers } = await world.owner
      .call()
      .rows.read({ tableId: guestsId, limit: 10 });
    expect(walkers).toMatchObject([
      {
        name: "Ada",
        papers: [{ filename: "note.txt" }],
        place: [{ id: place.id }],
        start: [{ id: place.id }],
      },
    ]);
    await app.close();
  });

  it("is not opened on a row that is gone, or out of its maker's reach", async () => {
    const { token } = await linkTo(FORM);
    const { key, rowId } = await answer(token);
    await world.owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    expect(await errorCode(reopened(token, key))).toBe("answer_settled");
  });

  it("is nothing to a link that is not a form's, or is a row's own", async () => {
    const { token } = await linkTo(FORM);
    const { key, rowId } = await answer(token);
    const other = await answer(token);
    const { id: viewId } = await catalog().createView({
      tableId,
      name: "List",
      viewType: "grid",
    });
    const list = await catalog().createShare({ viewId });
    expect(
      await stranger().call().share.open({ token: list.token, answer: key }),
    ).toMatchObject({ row: null, view: { viewType: "grid" } });
    const form = await linkTo(FORM);
    const own = await catalog().createRowShare({ viewId: form.viewId, rowId });
    expect(await reopened(own.token, other.key)).toMatchObject({
      name: `Ada ${key}`,
    });
    // It is opened again as it is: it offers no other way to correct.
    const { correctable } = await stranger()
      .call()
      .share.submit({ token: own.token, values: {}, key: randomUUID() });
    expect(correctable).toBe(false);
  });

  it("keeps the form from who could not have given its rows out", async () => {
    await hold(["rows.read", "rows.write", "views.manage", "publish"]);
    const ask = (viewId: string, form: ViewConfigPatch["form"]) =>
      errorCode(
        world.viewer.call().catalog.updateView({ viewId, patch: { form } }),
      );
    const more = {
      fields: [{ column: "name" }, { column: "phone" }, { column: "note" }],
    };
    const { viewId } = await linkTo(FORM);
    expect(await ask(viewId, { ...FORM, ...more })).toBe("view_linked");
    // Without a correction the form gives nothing out: it is theirs to set.
    expect(await ask(viewId, { ...more, correctDays: null })).toBe("ok");
    expect(await ask(viewId, FORM)).toBe("view_linked");
    // Nor is it held before a link opens it.
    const { id } = await catalog().createView({
      tableId,
      name: "Not shared",
      viewType: "form",
      config: { form: FORM },
    });
    expect(await ask(id, { ...FORM, ...more })).toBe("ok");
  });
});
