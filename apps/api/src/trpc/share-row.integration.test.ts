/**
 * A link that completes a row (ADR 0266), through the real router and the
 * files' route on a migrated database: what it gives of the row, what an
 * answer writes there and in whose eyes, and when it stops.
 */
import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { attachmentsApp } from "../attachments-app.test-helpers.js";
import { definitionOf } from "@tableurdb/core";
import { withAudit } from "../data/audit-context.js";
import { openShare } from "../data/open-share.js";
import { createMadeRole } from "../data/made-roles.js";
import { narrowOn } from "../data/rules.test-helpers.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { writeAnswer } from "../services/form-answers.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  joinBase,
  plainBrowsers,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";
const BOUNDARY = "----tableurdb-one-row";

describe("a link that completes a row", () => {
  let world: BaseWorld;
  let app: FastifyInstance;
  let nobody: TestBrowser;
  /** Writes, publishes and exports: rules may narrow what they do. */
  let editor: TestBrowser;
  let editorId = "";
  let tableId = "";
  let placesId = "";
  let formId = "";
  let rowId = "";
  const places: Record<string, string> = {};

  const visitor = () => nobody.call().share;
  const catalog = () => world.owner.call().catalog;
  const makeLink = async (more: object = {}) =>
    catalog().createRowShare({ viewId: formId, rowId, ...more });
  const stored = async () => {
    const read = await world.owner
      .call()
      .rows.get({ tableId, rowIds: [rowId] });
    return { ...read.rows[0] } as Record<string, unknown>;
  };
  const serve = (targetIds: string[]) =>
    world.owner
      .call()
      .rows.setLinks({ tableId, rowId, column: "served", targetIds });
  const count = async () =>
    (await world.owner.call().rows.read({ tableId, limit: 1000 })).rows.length;
  const linked = (value: unknown) =>
    (value as { label: string }[]).map((one) => one.label).sort();

  beforeAll(async () => {
    world = await baseWorld("share_one_row", "Suppliers");
    const browsers = plainBrowsers(() => world.db);
    nobody = browsers();
    editor = browsers();
    editorId = await signUpProved(editor, world.db, {
      email: `eddie-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Eddie Editor",
      password: PASSWORD,
    });
    await joinBase(world.db, {
      baseId: world.baseId,
      userId: editorId,
      role: "editor",
    });
    placesId = (
      await catalog().createTable({
        baseId: world.baseId,
        name: "Places",
        columns: [{ name: "city", label: "City", fieldType: "text" }],
      })
    ).id;
    for (const city of ["Lyon", "Nantes", "Reims"]) {
      const made = await world.owner
        .call()
        .rows.insert({ tableId: placesId, values: { city } });
      places[city] = made.id;
    }
    tableId = (
      await catalog().createTable({
        baseId: world.baseId,
        name: "Suppliers",
        columns: [
          { name: "company", label: "Company", fieldType: "text" },
          { name: "phone", label: "Phone", fieldType: "text" },
          { name: "due", label: "Due", fieldType: "date" },
          { name: "agreed", label: "Agreed", fieldType: "boolean" },
          { name: "remark", label: "Remark", fieldType: "text" },
          { name: "papers", label: "Papers", fieldType: "attachment" },
          { name: "secret", label: "Secret", fieldType: "text" },
        ],
      })
    ).id;
    await catalog().addColumn({
      tableId,
      name: "buyer",
      label: "Buyer",
      fieldType: "user",
    });
    await catalog().addRelation({
      tableId,
      name: "served",
      label: "Served",
      kind: "many_to_many",
      targetTableId: placesId,
      twoWay: true,
    });
    formId = (
      await catalog().createView({
        tableId,
        name: "Your details",
        viewType: "form",
        config: {
          form: {
            fields: [
              { column: "company", required: true },
              { column: "phone" },
              { column: "due" },
              { column: "agreed" },
              {
                column: "remark",
                showIf: {
                  conjunction: "and",
                  conditions: [{ column: "agreed", op: "is", value: true }],
                },
              },
              { column: "papers" },
              { column: "buyer" },
              { column: "served" },
            ],
          },
        },
      })
    ).id;
    app = await attachmentsApp(world.db);
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await world.close();
  });

  beforeEach(async () => {
    rowId = (
      await world.owner.call().rows.insert({
        tableId,
        values: {
          company: "Acme",
          due: "2027-01-31",
          secret: "margin 40%",
          remark: "kept",
          buyer: [world.ownerId],
        },
      })
    ).id;
    await serve([places.Lyon ?? ""]);
  });

  it("opens on what the row holds in the fields its form asks, and nothing else", async () => {
    const { token } = await makeLink();
    const opened = await visitor().open({ token });
    expect(opened.row?.values).toEqual({
      company: "Acme",
      phone: null,
      due: "2027-01-31",
      agreed: null,
      remark: "kept",
      served: [expect.objectContaining({ label: "Lyon" })],
    });
    expect(opened.row?.files).toEqual({ papers: [] });
    const sent = JSON.stringify(opened);
    expect(sent).not.toContain("margin 40%");
    expect(sent).not.toContain(world.ownerId);
    // It is one row's: it lists none.
    expect(await errorCode(visitor().rows({ token }))).toBe("unknown_share");
    // The form's own link says nothing of any row.
    const plain = await catalog().createShare({ viewId: formId });
    expect((await visitor().open({ token: plain.token })).row).toBeNull();
  });

  it("does not add what the table requires to what its form asks", async () => {
    // A new row lacks it, and has it asked; this one holds it already, and
    // its form's author did not say that a stranger reads it.
    const { id: codesId } = await catalog().createTable({
      baseId: world.baseId,
      name: "Contracts",
      columns: [
        { name: "code", label: "Code", fieldType: "text", required: true },
        { name: "rate", label: "Rate", fieldType: "text", required: true },
        { name: "phone", label: "Phone", fieldType: "text" },
      ],
    });
    const { id: contract } = await world.owner.call().rows.insert({
      tableId: codesId,
      values: { code: "C-17", rate: "margin 40%", phone: "1" },
    });
    const { id: viewId } = await catalog().createView({
      tableId: codesId,
      name: "Contact",
      viewType: "form",
      config: {
        form: {
          fields: [
            { column: "phone" },
            { column: "code" },
            { column: "rate", hidden: true },
          ],
        },
      },
    });
    const { token } = await catalog().createRowShare({
      viewId,
      rowId: contract,
    });
    const opened = await visitor().open({ token });
    expect(opened.row?.values).toEqual({ phone: "1", code: "C-17" });
    expect(JSON.stringify(opened)).not.toContain("margin 40%");
    const send = (values: Record<string, string | null>) =>
      errorCode(visitor().submit({ token, values }));
    expect(await send({ phone: "2" })).toBe("ok");
    expect(await send({ code: null })).toBe("value_required");
    // Nor what it comes to require later, in a form that asks every field.
    const { id: every } = await catalog().createView({
      tableId: codesId,
      name: "All of it",
      viewType: "form",
    });
    const all = await catalog().createRowShare({
      viewId: every,
      rowId: contract,
    });
    await catalog().addColumn({
      tableId: codesId,
      name: "floor",
      label: "Floor",
      fieldType: "text",
    });
    await world.owner.call().rows.updateMany({
      tableId: codesId,
      updates: [{ rowId: contract, values: { floor: "30%" } }],
    });
    await catalog().updateColumn({
      tableId: codesId,
      name: "floor",
      required: true,
    });
    expect(
      Object.keys(
        (await visitor().open({ token: all.token })).row?.values ?? {},
      ),
    ).not.toContain("floor");
    // The form's own link still asks a new row for all it needs.
    const plain = await catalog().createShare({ viewId });
    expect(
      (await visitor().open({ token: plain.token })).columns.map(
        ({ name }) => name,
      ),
    ).toEqual(["phone", "code", "rate", "floor"]);
  });

  it("writes what was changed on that row, and adds none", async () => {
    const { id, token } = await makeLink();
    const before = await count();
    await visitor().submit({
      token,
      values: { phone: "01 02 03 04 05", due: null },
      seen: { phone: null, due: "2027-01-31" },
    });
    expect(await count()).toBe(before);
    expect(await stored()).toMatchObject({
      company: "Acme",
      phone: "01 02 03 04 05",
      due: null,
      secret: "margin 40%",
      remark: "kept",
    });
    const trail = await world.db
      .selectFrom("auditEvents")
      .select(["userId", "source", "reason", "action"])
      .where("recordId", "=", rowId)
      .orderBy("occurredAt", "desc")
      .orderBy("id", "desc")
      .executeTakeFirstOrThrow();
    expect(trail).toMatchObject({
      userId: world.ownerId,
      source: `form:${id}`,
      reason: "Your details",
    });
  });

  it("tells its visitor the row's own numbers where the form's texts name them, and nothing else", async () => {
    const { id: requestsId } = await catalog().createTable({
      baseId: world.baseId,
      name: "Requests",
      columns: [
        { name: "subject", label: "Subject", fieldType: "text" },
        { name: "margin", label: "Margin", fieldType: "text" },
        { name: "no", label: "No.", fieldType: "autonumber" },
      ],
    });
    const { id: viewId } = await catalog().createView({
      tableId: requestsId,
      name: "Your request",
      viewType: "form",
      config: { form: { fields: [{ column: "subject" }] } },
    });
    const { token } = await catalog().createShare({ viewId });
    const say = (texts: { successMessage?: string; redirectUrl?: string }) =>
      catalog().updateView({
        viewId,
        patch: { form: { fields: [{ column: "subject" }], ...texts } },
      });
    const send = async (link: string, subject: string) =>
      (await visitor().submit({ token: link, values: { subject } })).given;
    const all = async () =>
      (await world.owner.call().rows.read({ tableId: requestsId, limit: 10 }))
        .rows as Record<string, unknown>[];
    // Texts that name neither are told neither.
    expect(await send(token, "One")).toEqual({});
    await say({ successMessage: "{{subject}}: {{margin}}" });
    expect(await send(token, "Two")).toEqual({});
    await say({
      successMessage: "Request no. {{no}}",
      redirectUrl: "https://example.org/pay?request={{record_id}}",
    });
    const given = await send(token, "Three");
    const made = (await all()).find((row) => row.subject === "Three");
    expect(given).toEqual({ no: String(made?.no), record_id: made?.id });

    // By a link that completes a row, that row's, changed or not.
    const { token: one } = await catalog().createRowShare({
      viewId,
      rowId: String(made?.id),
    });
    expect((await visitor().submit({ token: one, values: {} })).given).toEqual(
      given,
    );
    // As whoever made the link reads it: a number hidden from them is not told.
    const theirs = await editor.call().catalog.createShare({ viewId });
    expect(await send(theirs.token, "Four")).toHaveProperty("no");
    await narrowOn(world.db, world.ownerId, {
      tableId: requestsId,
      userId: editorId,
      columns: [{ column: "no", access: "hide" }],
      rowFilter: null,
    });
    expect(Object.keys(await send(theirs.token, "Five"))).toEqual([
      "record_id",
    ]);
  });

  it("refuses what another changed since the page was read", async () => {
    const { token } = await makeLink();
    await world.owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: { phone: "ours" } }],
    });
    const send = (seen: string | null) =>
      visitor().submit({
        token,
        values: { phone: "theirs" },
        seen: { phone: seen },
      });
    expect(await errorCode(send(null))).toBe("row_conflict");
    expect((await stored()).phone).toBe("ours");
    await send("ours");
    expect((await stored()).phone).toBe("theirs");
  });

  it("asks what the form requires of the row as the answer leaves it", async () => {
    const { token } = await makeLink();
    const send = (values: Record<string, string | boolean | null>) =>
      visitor().submit({ token, values });
    expect(await errorCode(send({ company: "" }))).toBe("value_required");
    // What the row says already need not be said again.
    expect(await errorCode(send({ phone: "1" }))).toBe("ok");
    // A field its answers hide takes nothing, and keeps what it held.
    expect(await errorCode(send({ remark: "lost" }))).toBe("form_field_hidden");
    await send({ agreed: true, remark: "seen" });
    expect((await stored()).remark).toBe("seen");
    await send({ agreed: false });
    expect((await stored()).remark).toBe("seen");
  });

  it("takes no field its form does not ask", async () => {
    const { token } = await makeLink();
    // One the table does not have is refused in the same words.
    for (const name of ["secret", "buyer", "nowhere"]) {
      expect(
        await errorCode(
          visitor().submit({
            token,
            values: { [name]: "guessed", phone: "2" },
          }),
        ),
        name,
      ).toBe("form_field_hidden");
    }
    expect(await stored()).toMatchObject({
      secret: "margin 40%",
      buyer: [world.ownerId],
    });
    expect((await stored()).phone).not.toBe("2");
  });

  it("moves the links its visitor changed, and leaves the others", async () => {
    const { token } = await makeLink();
    const { Lyon = "", Nantes = "", Reims = "" } = places;
    // Someone adds one meanwhile: the answer does not take it away.
    await serve([Lyon, Reims]);
    await visitor().submit({
      token,
      values: { served: [Nantes] },
      seen: { served: [Lyon] },
    });
    expect(linked((await stored()).served)).toEqual(["Nantes", "Reims"]);
    expect(
      await errorCode(
        visitor().submit({
          token,
          values: { served: [rowId] },
          seen: { served: [Nantes, Reims] },
        }),
      ),
    ).toBe("link_outside_selection");
  });

  it("moves one of the many links a row holds", async () => {
    const { ids } = await world.owner.call().rows.insertMany({
      tableId: placesId,
      rows: Array.from({ length: 120 }, (_, index) => ({
        city: `Town ${String(index)}`,
      })),
    });
    await serve(ids);
    const { token } = await makeLink();
    const { row } = await visitor().open({ token });
    const seen = (row?.values.served as { id: string }[]).map(({ id }) => id);
    expect(seen).toHaveLength(120);
    await visitor().submit({
      token,
      values: { served: seen.filter((id) => id !== ids[7]) },
      seen: { served: seen },
    });
    const left = (await stored()).served as { id: string }[];
    expect(left).toHaveLength(119);
    expect(left.map(({ id }) => id)).not.toContain(ids[7]);
  });

  it("refuses the second of two answers that meet, a link of one row included", async () => {
    await catalog().addRelation({
      tableId,
      name: "based",
      label: "Based in",
      kind: "one_to_many",
      targetTableId: placesId,
      twoWay: false,
    });
    const view = await catalog().createView({
      tableId,
      name: "Where",
      viewType: "form",
      config: {
        form: { fields: [{ column: "phone" }, { column: "based" }] },
      },
    });
    const { token } = await catalog().createRowShare({
      viewId: view.id,
      rowId,
    });
    const deps = {
      db: world.db,
      bus: recordingBus().bus,
      log: () => undefined,
    };
    // Both read the row before either writes it.
    const read = async () => {
      const opened = await openShare(
        {
          db: world.db,
          encryptionKey: keyRing(randomBytes(32)),
          visitor: () => Promise.resolve(null),
        },
        { token },
        "rows.write",
      );
      return (values: Record<string, unknown>) =>
        errorCode(writeAnswer(deps, opened, { values, seen: { based: null } }));
    };
    const [first, second] = [await read(), await read()];
    expect(await first({ based: [places.Lyon] })).toBe("ok");
    expect(await second({ based: [places.Reims] })).toBe("row_conflict");
    expect(linked((await stored()).based)).toEqual(["Lyon"]);
  });

  it("adds files beside those there, which it names and does not open", async () => {
    const { token } = await makeLink();
    const send = async (link: string, name: string) => {
      const answer = await app.inject({
        method: "POST",
        url: `/api/shares/${link}/attachments?field=papers`,
        headers: {
          "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        },
        payload: `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${BOUNDARY}--\r\n`,
      });
      expect(answer.statusCode).toBe(200);
      return answer.json<{ key: string }>().key;
    };
    const first = await send(token, "first.txt");
    await visitor().submit({ token, values: { papers: [first] } });
    const opened = await visitor().open({ token });
    expect(opened.row?.files).toEqual({ papers: ["first.txt"] });
    expect(JSON.stringify(opened)).not.toContain(first);
    const second = await send(token, "second.txt");
    await visitor().submit({ token, values: { papers: [second] } });
    expect((await stored()).papers).toHaveLength(2);
    // Emptied, it takes none away: its visitor cannot open them.
    await visitor().submit({ token, values: { papers: [] } });
    expect((await stored()).papers).toHaveLength(2);
    // A file sent by another link is not this one's to claim.
    const other = await send((await makeLink()).token, "other.txt");
    expect(
      await errorCode(visitor().submit({ token, values: { papers: [other] } })),
    ).toBe("invalid_attachment");
  });

  it("is listed on its row with the others once its form is in the trash", async () => {
    const { id: viewId } = await catalog().createView({
      tableId,
      name: "A passing form",
      viewType: "form",
    });
    const made = [
      await makeLink(),
      await catalog().createRowShare({ viewId, rowId }),
    ];
    const ids = made.map(({ id }) => id);
    await catalog().deleteView({ viewId });
    const { shares } = await catalog().rowShares({ tableId, rowId });
    const listed = shares.filter(({ id }) => ids.includes(id));
    expect(listed.map(({ form }) => form).sort()).toEqual([
      "A passing form",
      "Your details",
    ]);
    // Nobody opens it: no field is said to wait for it.
    expect(listed.find(({ id }) => id === made[1]?.id)?.waiting).toEqual([]);
    await catalog().revokeShare({ shareId: ids[0] ?? "" });
  });

  it("is listed on its row, with its last answer, and not on its form", async () => {
    const { id, token } = await makeLink();
    const listed = async () =>
      (await catalog().rowShares({ tableId, rowId })).shares;
    expect(await listed()).toMatchObject([
      { id, form: "Your details", answeredAt: null, revoked: false },
    ]);
    // Sent as it was, an answer says that the row is right.
    await visitor().submit({ token, values: {} });
    expect((await listed())[0]?.answeredAt).not.toBeNull();
    const ofForm = await catalog().shares({ viewId: formId });
    expect(ofForm.shares.map((share) => share.id)).not.toContain(id);
    expect(ofForm.rowLinks).toBeGreaterThan(0);
    await catalog().revokeShare({ shareId: id });
    expect(await errorCode(visitor().open({ token }))).toBe("unknown_share");
    // It is sent to someone: no site frames it, and nothing is copied.
    const { id: next } = await makeLink();
    expect(
      await errorCode(
        catalog().changeShare({
          shareId: next,
          embedOrigins: ["https://portal.example.com"],
        }),
      ),
    ).toBe("invalid_input");
    expect(
      await errorCode(
        catalog().changeShare({ shareId: next, expiresInDays: 3 }),
      ),
    ).toBe("ok");
  });

  it("says nothing of its row before its password", async () => {
    const { token } = await makeLink({ password: "a link password" });
    const opened = await visitor().open({ token });
    expect(opened).toMatchObject({ locked: true, row: null });
    expect(await errorCode(visitor().submit({ token, values: {} }))).toBe(
      "share_password_asked",
    );
    const { access } = await visitor().unlock({
      token,
      password: "a link password",
    });
    const unlocked = await visitor().open({ token, access: access ?? "" });
    expect(unlocked.row?.values.company).toBe("Acme");
  });

  it("stops with its row, and comes back with it", async () => {
    const { token } = await makeLink();
    await world.owner.call().rows.deleteMany({ tableId, rowIds: [rowId] });
    expect(await errorCode(visitor().open({ token }))).toBe("unknown_share");
    expect(await errorCode(visitor().submit({ token, values: {} }))).toBe(
      "unknown_share",
    );
    expect(await errorCode(makeLink())).toBe("no_row");
    await world.owner.call().rows.restore({ tableId, rowIds: [rowId] });
    expect((await visitor().open({ token })).row).not.toBeNull();
  });

  it("asks nothing that the row's state holds", async () => {
    const drawn = definitionOf(await catalog().getCircuit({ tableId }));
    const heldTo = (fields: string[]) =>
      catalog().saveCircuit({
        tableId,
        circuit: {
          ...drawn,
          states: drawn.states
            .filter(({ key }) => key === "draft" || key === "submitted")
            .map((state) =>
              state.key === "submitted"
                ? {
                    ...state,
                    writable: fields.length > 0,
                    writableFields: fields.length > 0 ? fields : null,
                  }
                : state,
            ),
          steps: drawn.steps.filter((step) => step.key === "submit"),
        },
      });
    await heldTo(["phone"]);
    const { token } = await makeLink();
    await world.owner
      .call()
      .rows.transition({ tableId, rowId, transitionKey: "submit" });
    const asked = async () => {
      const opened = await visitor().open({ token });
      return [opened.columns.map((column) => column.name), opened.row?.values];
    };
    expect(await asked()).toEqual([["phone"], { phone: null }]);
    // Told as saved, what it no longer asks would be lost without a word.
    const refused = async (values: Record<string, string>) =>
      errorCode(visitor().submit({ token, values }));
    expect(await refused({ phone: "3", company: "No" })).toBe(
      "form_field_hidden",
    );
    expect((await stored()).phone).toBeNull();
    await visitor().submit({ token, values: { phone: "3" } });
    expect(await stored()).toMatchObject({ phone: "3", company: "Acme" });
    await heldTo([]);
    expect(await asked()).toEqual([[], {}]);
    expect(await refused({ phone: "late" })).toBe("form_field_hidden");
    expect((await stored()).phone).toBe("3");
    expect(await errorCode(makeLink())).toBe("row_locked");
  });

  it("holds to its maker's rules and rights, as they are now", async () => {
    const made = await editor
      .call()
      .catalog.createRowShare({ viewId: formId, rowId });
    const { token } = made;
    const opened = async () => (await visitor().open({ token })).row?.values;
    expect(await opened()).toMatchObject({ company: "Acme" });
    const narrow = (rules: Partial<Parameters<typeof narrowOn>[2]>) =>
      narrowOn(world.db, world.ownerId, {
        tableId,
        userId: editorId,
        columns: [],
        rowFilter: null,
        ...rules,
      });
    await narrow({
      columns: [
        { column: "due", access: "hide" },
        { column: "company", access: "read" },
      ],
    });
    const narrowed = await opened();
    expect(Object.keys(narrowed ?? {})).not.toContain("due");
    expect(Object.keys(narrowed ?? {})).not.toContain("company");
    expect(
      await errorCode(
        visitor().submit({ token, values: { company: "Taken" } }),
      ),
    ).toBe("form_field_hidden");
    expect((await stored()).company).toBe("Acme");
    await narrow({
      rowFilter: {
        conjunction: "and",
        conditions: [{ column: "company", op: "is", value: "Other" }],
      },
    });
    expect(await errorCode(visitor().open({ token }))).toBe("unknown_share");
    expect(
      await errorCode(
        editor.call().catalog.createRowShare({ viewId: formId, rowId }),
      ),
    ).toBe("no_row");
  });

  it("is made by who may write the row, publish and export, on a shared form", async () => {
    expect(
      await errorCode(
        world.viewer.call().catalog.createRowShare({ viewId: formId, rowId }),
      ),
    ).toBe("access_denied");
    expect(
      await errorCode(
        world.viewer.call().catalog.rowShares({ tableId, rowId }),
      ),
    ).toBe("access_denied");
    const grid = await catalog().createView({
      tableId,
      name: "List",
      viewType: "grid",
    });
    expect(
      await errorCode(catalog().createRowShare({ viewId: grid.id, rowId })),
    ).toBe("invalid_view");
    expect(
      await errorCode(
        catalog().createRowShare({ viewId: formId, rowId: places.Lyon ?? "" }),
      ),
    ).toBe("no_row");
  });

  it("keeps its form from who could not have made it", async () => {
    // They publish, and take nothing out: a field they had the form ask
    // would show what the row holds there.
    const role = await createMadeRole(world.db, world.ownerId, {
      name: "Form keeper",
      permissions: ["rows.read", "rows.write", "publish", "views.manage"],
    });
    const keeper = world.viewer;
    await withAudit(
      world.db,
      { userId: world.ownerId, source: "web" },
      async (tx) => {
        await tx
          .updateTable("attributions")
          .set({ role: null, madeRoleId: role.id })
          .where("userId", "=", world.viewerId)
          .where("scopeId", "=", world.baseId)
          .execute();
      },
    );
    const { id: viewId } = await catalog().createView({
      tableId,
      name: "Another form",
      viewType: "form",
      config: { form: { fields: [{ column: "phone" }] } },
    });
    const ask = () =>
      keeper.call().catalog.updateView({
        viewId,
        patch: {
          form: { fields: [{ column: "phone" }, { column: "secret" }] },
        },
      });
    const { id } = await catalog().createRowShare({ viewId, rowId });
    expect(await errorCode(ask())).toBe("view_linked");
    await catalog().revokeShare({ shareId: id });
    expect(await errorCode(ask())).toBe("ok");

    // Nor do they have a row's link show a field its table gained since: it
    // comes with what the row holds. The form's own link shows a question.
    const { id: openId } = await catalog().createView({
      tableId,
      name: "All of it",
      viewType: "form",
    });
    const own = await catalog().createRowShare({ viewId: openId, rowId });
    const blank = await catalog().createShare({ viewId: openId });
    await catalog().addColumn({
      tableId,
      name: "margin",
      label: "Margin",
      fieldType: "text",
    });
    await world.owner.call().rows.updateMany({
      tableId,
      updates: [{ rowId, values: { margin: "40%" } }],
    });
    const { id: fieldId } = await world.db
      .selectFrom("dataColumns")
      .select("id")
      .where("tableId", "=", tableId)
      .where("name", "=", "margin")
      .executeTakeFirstOrThrow();
    const show = (by: TestBrowser, shareId: string) =>
      errorCode(
        by.call().catalog.showFieldsOnShare({ shareId, fields: [fieldId] }),
      );
    const values = async () =>
      (await visitor().open({ token: own.token })).row?.values;
    // Each link of the row says what it leaves out, and who may show it.
    const said = async (by: TestBrowser) => {
      const { shares, mayShowFields } = await by
        .call()
        .catalog.rowShares({ tableId, rowId });
      const link = shares.find(({ id }) => id === own.id);
      return { waiting: link?.waiting.map(({ id }) => id), mayShowFields };
    };
    expect(await said(world.owner)).toEqual({
      waiting: [fieldId],
      mayShowFields: true,
    });
    expect(await said(keeper)).toMatchObject({ mayShowFields: false });
    expect(await show(keeper, own.id)).toBe("view_linked");
    expect(await values()).not.toHaveProperty("margin");
    expect(await show(keeper, blank.id)).toBe("ok");
    expect(await show(world.owner, own.id)).toBe("ok");
    expect(await values()).toMatchObject({ margin: "40%" });
    expect(await said(world.owner)).toMatchObject({ waiting: [] });
    // What no link of a row asks is not said to be missing from it.
    await catalog().addColumn({
      tableId,
      name: "minder",
      label: "Minder",
      fieldType: "user",
    });
    expect(await said(world.owner)).toMatchObject({ waiting: [] });
  });
});
