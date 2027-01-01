/**
 * An answer to a public form, through the real router on a migrated database:
 * written once however often its page sends it, and asked for what the form
 * requires by the same rule on the page and here.
 */
import { randomUUID } from "node:crypto";
import type { CellValue, ViewConfig } from "@tableurdb/core";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attachmentsApp } from "../attachments-app.test-helpers.js";
import { type BaseWorld, baseWorld } from "../trpc/base-world.test-helpers.js";
import { errorCode, plainBrowsers } from "../trpc/caller.test-helpers.js";

type Answer = Record<string, CellValue>;
type Sent = { given: Record<string, string> };
const BOUNDARY = "----tableurdb-once";

describe("an answer to a public form", () => {
  let world: BaseWorld;
  let app: FastifyInstance;
  let tableId = "";
  const catalog = () => world.owner.call().catalog;

  /** A form of the table, and its link. */
  async function linkTo(
    form: NonNullable<ViewConfig["form"]>,
    more: { signedInOnly?: boolean } = {},
  ) {
    const { id: viewId } = await catalog().createView({
      tableId,
      name: `Form ${randomUUID()}`,
      viewType: "form",
      config: { form: { successMessage: "Kept as {{record_id}}", ...form } },
    });
    const { token } = await catalog().createShare({ viewId, ...more });
    return { viewId, token };
  }
  const submit = (
    token: string,
    values: Answer,
    key?: string,
    page = plainBrowsers(() => world.db)(),
  ) =>
    page.call().share.submit({
      token,
      values,
      ...(key === undefined ? {} : { key }),
    }) as Promise<Sent>;
  const named = async (name: string) =>
    (await world.owner.call().rows.read({ tableId, limit: 1000 })).rows.filter(
      (row) => (row as Record<string, unknown>).name === name,
    );

  beforeAll(async () => {
    world = await baseWorld("answers_once", "Registrations");
    tableId = (
      await catalog().createTable({
        baseId: world.baseId,
        name: "People",
        columns: [
          { name: "name", label: "Name", fieldType: "text" },
          { name: "terms", label: "Terms", fieldType: "boolean" },
          {
            name: "comes",
            label: "Comes",
            fieldType: "boolean",
            config: { appearance: "yes_no" },
          },
          { name: "papers", label: "Papers", fieldType: "attachment" },
        ],
      })
    ).id;
    app = await attachmentsApp(world.db);
  }, 120_000);
  afterAll(async () => {
    await app.close();
    await world.close();
  });

  describe("to a form parted in sections", () => {
    const form: NonNullable<ViewConfig["form"]> = {
      fields: [
        { column: "name", required: true },
        { column: "comes" },
        {
          section: "a1",
          title: "Your papers",
          page: true,
          showIf: {
            conjunction: "and",
            conditions: [{ column: "comes", op: "is", value: true }],
          },
        },
        { column: "terms", required: true },
      ],
    };

    it("asks what a section holds only where it shows", async () => {
      const { token } = await linkTo(form);
      await submit(token, { name: "Sol", comes: false });
      expect(await named("Sol")).toHaveLength(1);
      expect(await errorCode(submit(token, { name: "Tim", comes: true }))).toBe(
        "value_required",
      );
      await submit(token, { name: "Tim", comes: true, terms: true });
      expect(await named("Tim")).toHaveLength(1);
    });

    it("refuses an answer to what its section hides, which would be lost", async () => {
      const { token } = await linkTo(form);
      expect(
        await errorCode(
          submit(token, { name: "Una", comes: false, terms: true }),
        ),
      ).toBe("form_field_hidden");
      expect(await named("Una")).toEqual([]);
    });
  });

  it("says which field holds a value that another row has", async () => {
    await catalog().addColumn({
      tableId,
      name: "badge",
      label: "Badge",
      fieldType: "text",
      unique: true,
    });
    const { token } = await linkTo({
      fields: [{ column: "name" }, { column: "badge" }],
    });
    await submit(token, { name: "Vic", badge: "B-1" });
    await expect(
      submit(token, { name: "Wes", badge: "B-1" }),
    ).rejects.toMatchObject({
      cause: { code: "value_duplicate", detail: "Badge", field: "badge" },
    });
  });

  it("says which field no longer takes what was answered", async () => {
    // Its author lowered what the field takes while a visitor filled it in.
    await catalog().addColumn({
      tableId,
      name: "guests",
      label: "Guests",
      fieldType: "number",
      config: { max: "10" },
    });
    const { viewId, token } = await linkTo({
      fields: [{ column: "name" }, { column: "guests" }],
    });
    await expect(
      submit(token, { name: "Ola", guests: 40 }),
    ).rejects.toMatchObject({
      cause: { code: "invalid_cell", field: "guests" },
    });
    expect(await named("Ola")).toEqual([]);
    // Nor of a row it completes.
    await submit(token, { name: "Pia", guests: 4 });
    const [row] = await named("Pia");
    const own = await catalog().createRowShare({
      viewId,
      rowId: String(row?.id),
    });
    await expect(submit(own.token, { guests: 40 })).rejects.toMatchObject({
      cause: { code: "invalid_cell", field: "guests" },
    });
  });

  describe("that ends by what was answered", () => {
    const when = (column: string, value: boolean) => ({
      conjunction: "and" as const,
      conditions: [{ column, op: "is" as const, value }],
    });
    const form: NonNullable<ViewConfig["form"]> = {
      successMessage: "Thank you",
      fields: [
        { column: "name" },
        { column: "comes" },
        { column: "terms", showIf: when("comes", true) },
      ],
      endings: [
        {
          ending: "a1",
          showIf: when("terms", true),
          successMessage: "See you there: {{record_id}}",
          redirectUrl: "https://example.org/map",
        },
        { ending: "b2", showIf: when("comes", false) },
      ],
    };

    it("says the ending its answers meet, and what that one puts in", async () => {
      const { token } = await linkTo(form);
      const met = await submit(token, {
        name: "Xan",
        comes: true,
        terms: true,
      });
      expect(met).toMatchObject({
        ending: {
          successMessage: "See you there: {{record_id}}",
          redirectUrl: "https://example.org/map",
        },
      });
      expect(met.given.record_id).toBeTruthy();
      expect(await submit(token, { name: "Xan", comes: false })).toEqual({
        ok: true,
        given: {},
        ending: {},
        correctable: false,
      });
      expect(await submit(token, { name: "Xan", comes: true })).toEqual({
        ok: true,
        given: {},
        ending: null,
        correctable: false,
      });
    });

    it("says it again to an answer sent again", async () => {
      const { token } = await linkTo(form);
      const key = randomUUID();
      const answer = { name: "Yan", comes: true, terms: true };
      const first = await submit(token, answer, key);
      expect(await submit(token, answer, key)).toEqual(first);
      expect(await named("Yan")).toHaveLength(1);
    });

    it("never says one that reads a field its link does not ask", async () => {
      const { token } = await linkTo({
        fields: [{ column: "comes" }, { column: "name", hidden: true }],
        endings: [
          {
            ending: "a1",
            // Read without its second half, it would be met.
            showIf: {
              conjunction: "and",
              conditions: [
                { column: "comes", op: "is", value: true },
                { column: "name", op: "is", value: "Zoe" },
              ],
            },
          },
        ],
      });
      expect(await submit(token, { comes: true })).toMatchObject({
        ending: null,
      });
    });
  });

  describe("sent again because its reply was lost", () => {
    it("is written once, and told the same", async () => {
      const { token } = await linkTo({});
      const key = randomUUID();
      const first = await submit(token, { name: "Ada" }, key);
      expect(first.given.record_id).toBeTruthy();
      expect(await submit(token, { name: "Ada" }, key)).toEqual(first);
      expect(await named("Ada")).toHaveLength(1);
    });

    it("is written once when both arrive together", async () => {
      const { token } = await linkTo({});
      const key = randomUUID();
      const all = await Promise.all(
        [1, 2, 3].map(() => submit(token, { name: "Bea" }, key)),
      );
      expect(new Set(all.map(({ given }) => given.record_id)).size).toBe(1);
      expect(await named("Bea")).toHaveLength(1);
    });

    it("is another answer under another key, on another link, or without one", async () => {
      const [one, two] = [await linkTo({}), await linkTo({})];
      const key = randomUUID();
      await submit(one.token, { name: "Cleo" }, key);
      await submit(one.token, { name: "Cleo" }, randomUUID());
      await submit(two.token, { name: "Cleo" }, key);
      await submit(one.token, { name: "Cleo" });
      await submit(one.token, { name: "Cleo" });
      expect(await named("Cleo")).toHaveLength(5);
    });

    it("is one for each person of a link kept to those signed in", async () => {
      const { token } = await linkTo({}, { signedInOnly: true });
      const key = randomUUID();
      await submit(token, { name: "Dora" }, key, world.owner);
      await submit(token, { name: "Dora" }, key, world.viewer);
      await submit(token, { name: "Dora" }, key, world.viewer);
      expect(await named("Dora")).toHaveLength(2);
    });

    it("says that it had arrived, once it was changed since", async () => {
      const { token } = await linkTo({});
      const key = randomUUID();
      await submit(token, { name: "Edda" }, key);
      expect(await errorCode(submit(token, { name: "Edda B." }, key))).toBe(
        "idempotency_key_reused",
      );
      expect(await named("Edda B.")).toEqual([]);
      await submit(token, { name: "Edda B." }, randomUUID());
      expect(await named("Edda B.")).toHaveLength(1);
    });

    it("keeps its key when it was refused, and is written once corrected", async () => {
      const { token } = await linkTo({
        fields: [{ column: "name", required: true }, { column: "terms" }],
      });
      const key = randomUUID();
      expect(await errorCode(submit(token, { terms: true }, key))).toBe(
        "value_required",
      );
      await submit(token, { name: "Fay", terms: true }, key);
      expect(await named("Fay")).toHaveLength(1);
    });

    it("is told taken though the form closed meanwhile, and no other is", async () => {
      const { token, viewId } = await linkTo({});
      const key = randomUUID();
      const first = await submit(token, { name: "Gil" }, key);
      await catalog().updateView({
        viewId,
        patch: {
          form: {
            successMessage: "Kept as {{record_id}}",
            openUntil: new Date(Date.now() - 1_000).toISOString(),
          },
        },
      });
      expect(await submit(token, { name: "Gil" }, key)).toEqual(first);
      expect(
        await errorCode(submit(token, { name: "Gil" }, randomUUID())),
      ).toBe("form_closed");
      expect(await named("Gil")).toHaveLength(1);
    });

    it("keeps the file it was given, claimed the first time", async () => {
      const { token } = await linkTo({});
      const sent = await app.inject({
        method: "POST",
        url: `/api/shares/${token}/attachments?field=papers`,
        headers: {
          "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        },
        payload: `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\nA note\r\n--${BOUNDARY}--\r\n`,
      });
      const file = sent.json<{ key: string }>().key;
      const key = randomUUID();
      const answer = { name: "Hana", papers: [file] };
      const first = await submit(token, answer, key);
      expect(await submit(token, answer, key)).toEqual(first);
      expect(await named("Hana")).toHaveLength(1);
      // Without its key, a file already given is nobody's to send again.
      expect(await errorCode(submit(token, answer))).toBe("invalid_attachment");
    });
  });

  describe("asked for what the form requires", () => {
    it("ticks the box it must, however it was left unticked", async () => {
      const { token } = await linkTo({
        fields: [
          { column: "name" },
          { column: "terms", required: true, label: "I accept the terms" },
        ],
      });
      const unticked: Answer[] = [
        { name: "Ida" },
        { name: "Ida", terms: false },
        { name: "Ida", terms: "false" },
      ];
      for (const values of unticked) {
        await expect(submit(token, values)).rejects.toMatchObject({
          cause: {
            code: "value_required",
            detail: "I accept the terms",
            field: "terms",
          },
        });
      }
      await submit(token, { name: "Ida", terms: true });
      expect(await named("Ida")).toHaveLength(1);
    });

    it("may say No where a field shows Yes and No, and must say one", async () => {
      const { token } = await linkTo({
        fields: [{ column: "name" }, { column: "comes", required: true }],
      });
      expect(await errorCode(submit(token, { name: "Jo" }))).toBe(
        "value_required",
      );
      await submit(token, { name: "Jo", comes: false });
      expect(await named("Jo")).toEqual([
        expect.objectContaining({ comes: false }),
      ]);
    });

    it("must tick the box of a row it completes, which was not", async () => {
      const { viewId } = await linkTo({
        fields: [{ column: "name" }, { column: "terms", required: true }],
      });
      const { id: rowId } = await world.owner
        .call()
        .rows.insert({ tableId, values: { name: "Kay", terms: false } });
      const { token } = await catalog().createRowShare({ viewId, rowId });
      expect(await errorCode(submit(token, { name: "Kay L." }))).toBe(
        "value_required",
      );
      await submit(token, { name: "Kay L.", terms: true });
      expect(await named("Kay L.")).toEqual([
        expect.objectContaining({ terms: true }),
      ]);
    });

    it("answers a field whose condition reads one the form leaves out", async () => {
      const { token } = await linkTo({
        fields: [
          { column: "terms", hidden: true },
          {
            column: "name",
            required: true,
            showIf: {
              conjunction: "and",
              conditions: [{ column: "terms", op: "is", value: true }],
            },
          },
        ],
      });
      expect(await errorCode(submit(token, {}))).toBe("value_required");
      await submit(token, { name: "Lou" });
      expect(await named("Lou")).toHaveLength(1);
    });
  });
});
