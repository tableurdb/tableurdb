import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyRing } from "../auth/key-ring.js";
/**
 * What the API answers of a record is what its OpenAPI document says: a
 * program generated from the document reads every record, a client
 * table's among them, whose rows TableurDB did not make.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { storeAttachment } from "../attachments.js";
import { addRelation } from "../data/relations.js";
import { insertTable } from "../data/schema-ops.js";
import { DiskStore } from "../files/index.js";
import {
  clientSource,
  type ClientSource,
} from "../sources/client-source.test-helpers.js";
import {
  createRecords,
  getRecord,
  listRecords,
  openApiDocument,
  updateRecords,
} from "./operations.js";
import type { Actor, PublicApiDeps } from "./types.js";

type Json = Record<string, unknown>;

/** A schema of the document, its references put in their place. */
function resolved(document: Json, schema: unknown): unknown {
  if (Array.isArray(schema))
    return schema.map((one) => resolved(document, one));
  if (schema === null || typeof schema !== "object") return schema;
  const { $ref } = schema as { $ref?: string };
  if ($ref !== undefined) {
    const target = $ref
      .replace(/^#\//, "")
      .split("/")
      .reduce<unknown>((at, part) => (at as Json)[part], document);
    return resolved(document, target);
  }
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      resolved(document, value),
    ]),
  );
}

/** The schema a path's `get` answers 200 with, as a reader of values. */
function answerOf(document: Json, path: string) {
  const paths = document.paths as Record<string, { get: Json }>;
  const answer = (paths[path]?.get.responses as Record<string, Json>)["200"];
  const content = answer?.content as Record<string, { schema: unknown }>;
  return z.fromJSONSchema(
    resolved(document, content["application/json"]?.schema) as Parameters<
      typeof z.fromJSONSchema
    >[0],
  );
}

describe("a record of the API", () => {
  let source: ClientSource;
  let deps: PublicApiDeps;
  let actor: Actor;

  beforeAll(async () => {
    source = await clientSource({
      name: "described",
      table: "samples",
      tables: (role) => [
        `create table samples (
          id integer primary key, label text, figure numeric, rate double precision,
          taken date, seen timestamptz, ok boolean, details jsonb, near real
        )`,
        `insert into samples values
          (1, 'North well', 8.40, 1e21, '2026-12-01', '2026-12-01T08:30:00Z', true, '{"a": [1]}', 1e-7),
          (2, null, null, null, null, null, null, null, null)`,
        `grant select, insert, update on samples to ${role}`,
      ],
      writes: { update: true, insert: true, delete: false },
    });
    deps = {
      db: source.db,
      bus: { publish: () => Promise.resolve() } as never,
      publicUrl: "https://grid.example.org",
      keys: keyRing(randomBytes(32)),
      log: () => undefined,
    };
    actor = {
      user: { id: source.actor } as Actor["user"],
      bindings: [{ role: "owner", scope: "base", scopeId: source.baseId }],
    };
  }, 120_000);

  afterAll(async () => {
    await source.close();
  });

  async function holds(tableId: string, count: number) {
    const document = (await openApiDocument(
      deps,
      actor,
      source.baseId,
    )) as unknown as Json;
    const list = await listRecords(deps, actor, tableId, {});
    const sent = JSON.parse(JSON.stringify(list)) as {
      records: Array<{ id: string }>;
    };
    expect(sent.records).toHaveLength(count);
    const described = answerOf(document, `/tables/${tableId}/records`);
    expect(described.safeParse(sent).error?.issues ?? []).toEqual([]);
    const one = answerOf(document, `/tables/${tableId}/records/{recordId}`);
    for (const { id } of sent.records) {
      const record = await getRecord(deps, actor, tableId, id);
      expect(
        one.safeParse(JSON.parse(JSON.stringify(record))).error?.issues ?? [],
      ).toEqual([]);
    }
  }

  it("of a client's table", () => holds(source.tableId, 2));

  it("of a table of TableurDB's own", async () => {
    const table = await insertTable(source.db, source.actor, {
      baseId: source.baseId,
      name: "Own",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "figure", label: "Figure", fieldType: "number" },
        { name: "taken", label: "Taken", fieldType: "date" },
        { name: "seen", label: "Seen", fieldType: "datetime" },
        { name: "ok", label: "Ok", fieldType: "boolean" },
        { name: "score", label: "Score", fieldType: "rating" },
        { name: "spent", label: "Spent", fieldType: "duration" },
        { name: "made", label: "Made", fieldType: "created_time" },
        { name: "maker", label: "Maker", fieldType: "created_by" },
        { name: "rank", label: "Rank", fieldType: "autonumber" },
      ],
    });
    await createRecords(deps, actor, table.id, {
      records: [
        {
          fields: {
            title: "North well",
            figure: "8.40",
            taken: "2026-12-01",
            seen: "2026-12-01T08:30:00Z",
            ok: true,
            score: 4,
            spent: 90,
          },
        },
        { fields: {} },
      ],
    });
    await holds(table.id, 2);
  });

  it("takes back what a read gave as what a change expects", async () => {
    const table = await insertTable(source.db, source.actor, {
      baseId: source.baseId,
      name: "Seen",
      columns: [
        { name: "title", label: "Title", fieldType: "text" },
        { name: "plans", label: "Plans", fieldType: "attachment" },
      ],
    });
    await addRelation(source.db, source.actor, {
      tableId: table.id,
      targetTableId: table.id,
      name: "near",
      label: "Near",
      kind: "many_to_many",
    });
    const plan = await storeAttachment(
      source.db,
      new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-api-"))),
      {
        tableId: table.id,
        userId: source.actor,
        filename: "plan.txt",
        bytes: Buffer.from("North is up"),
      },
    );
    const made = await createRecords(deps, actor, table.id, {
      records: [{ fields: { title: "A" } }, { fields: { title: "B" } }],
    });
    const [id = "", other = ""] = made.records.map((record) => record.id);
    const full = { title: "C", plans: [plan.key], near: [other] };
    const document = (await openApiDocument(
      deps,
      actor,
      source.baseId,
    )) as unknown as Json;
    const paths = document.paths as Record<string, Record<string, Json>>;
    const body = paths[`/tables/${table.id}/records`]?.patch
      ?.requestBody as Json;
    const content = body.content as Record<string, { schema: unknown }>;
    const taken = z.fromJSONSchema(
      resolved(document, content["application/json"]?.schema) as Parameters<
        typeof z.fromJSONSchema
      >[0],
    );
    const change = async (fields: Json, expected: Json) => {
      const sent = { records: [{ id, fields, expected }] };
      expect(taken.safeParse(sent).error?.issues ?? []).toEqual([]);
      return updateRecords(deps, actor, table.id, sent).then(
        () => "written",
        (error: unknown) => (error as { code?: string }).code,
      );
    };
    const read = async () =>
      (
        JSON.parse(
          JSON.stringify(await getRecord(deps, actor, table.id, id)),
        ) as { fields: Json }
      ).fields;
    expect(await change(full, { title: "A", plans: null, near: null })).toBe(
      "written",
    );
    const seen = await read();
    expect(seen).toMatchObject({
      plans: [{ key: plan.key, filename: "plan.txt" }],
      near: [{ id: other, label: "B" }],
    });
    expect(await change(full, seen)).toBe("written");
    expect(await change(full, full)).toBe("written");
    // Each field by itself, against what it no longer holds.
    for (const name of ["title", "plans", "near"] as const) {
      expect(
        await change({ [name]: null }, { [name]: name === "title" ? "A" : [] }),
        name,
      ).toBe("row_conflict");
    }
    expect(await read()).toEqual(seen);
  });
});
