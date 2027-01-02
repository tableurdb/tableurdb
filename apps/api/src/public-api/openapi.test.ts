import { describe, expect, it } from "vitest";
import { filterNote } from "@tableurdb/core";
import { buildOpenApi, EVERY_WRITE, takesWrites } from "./openapi.js";
import { listQuerySchema } from "./types.js";

const ID = "11111111-2222-4333-8444-555555555555";
const OTHER = "11111111-2222-4333-8444-666666666666";

type Field = Record<string, unknown>;
type Described = { properties: Record<string, Field>; required?: string[] };

/** A column as the catalog describes one its reader may write. */
const column = (more: Field) =>
  ({
    kind: "text",
    config: {},
    description: null,
    access: "write",
    insertable: true,
    required: false,
    ...more,
  }) as never;

const build = (
  tables: Parameters<typeof buildOpenApi>[1],
  url = "https://grid.example.org",
) => buildOpenApi({ id: "base-1", name: "CRM" }, tables, url);

const schemaOf = (document: ReturnType<typeof build>, name: string) =>
  document.components.schemas[name] as Described;

/** Every value of the document, with the key that holds it. */
function* within(value: unknown, key = ""): Generator<[string, unknown]> {
  yield [key, value];
  if (typeof value !== "object" || value === null) return;
  for (const [name, inner] of Object.entries(value)) yield* within(inner, name);
}

const columns = [
  column({ name: "title", label: "Title", fieldType: "text" }),
  column({
    name: "status",
    label: "Status",
    fieldType: "single_select",
    config: { options: [{ name: "Open" }, { name: "Done" }] },
  }),
  column({
    name: "total",
    label: "Total",
    fieldType: "formula",
    kind: "number",
    description: "Price × qty",
  }),
  column({
    name: "client",
    label: "Client",
    fieldType: "relation_one_to_many",
    kind: "links",
  }),
];

/** A path's methods, without the address a file's path stands at. */
const methodsOf = ({ servers: _servers, ...methods }: { servers?: unknown }) =>
  methods;

describe("buildOpenApi", () => {
  it("says a field's own rules: a text's length and mask, a number's bounds", () => {
    const document = build([
      {
        id: ID,
        name: "Patients",
        columns: [
          column({
            name: "code",
            label: "Code",
            fieldType: "text",
            config: { mask: "AA-####", maxLength: 7 },
            required: true,
          }),
          column({
            name: "age",
            label: "Age",
            fieldType: "number",
            kind: "number",
            config: { min: "0", max: "130" },
          }),
          column({
            name: "born",
            label: "Born",
            fieldType: "date",
            config: { min: "1900-01-01", max: "2026-12-31" },
          }),
          column({ name: "note", label: "Note", fieldType: "text" }),
          column({
            name: "of_age",
            label: "Of age",
            fieldType: "formula",
            kind: "boolean",
            config: { check: true },
          }),
          column({
            name: "minor",
            label: "Minor",
            fieldType: "formula",
            kind: "boolean",
          }),
        ],
      },
    ]);
    const written = schemaOf(document, "PatientsInput").properties;
    expect(written.code).toEqual({
      description: "Code. Required",
      type: "string",
      maxLength: 7,
      pattern: "^[A-Za-z][A-Za-z]-[0-9][0-9][0-9][0-9]$",
    });
    expect(written.age?.description).toMatch(/^Age\. .*Takes 0 – 130$/);
    expect(written.born?.description).toBe(
      "Born. Takes 1900-01-01 – 2026-12-31",
    );
    expect(written.born).toMatchObject({
      type: ["string", "null"],
      format: "date",
    });
    // Null empties a field, save one a record must fill.
    expect(written.note).toEqual({
      description: "Note",
      type: ["string", "null"],
    });
    // What was written before a rule was set is read as it is.
    const read = schemaOf(document, "PatientsFields").properties;
    expect(read.code).toEqual({ description: "Code", type: "string" });
    expect(read.age?.description).toBe("Age");
    // A formula that is a rule of the records says so; another does not.
    expect(read.of_age?.description).toBe(
      "Of age. A rule of the records: a write that leaves it false is refused",
    );
    expect(read.minor?.description).toBe("Minor");
  });

  it("describes what a read gives apart from what a write takes", () => {
    const document = build([{ id: ID, name: "Deals", columns }]);
    expect(document.openapi).toBe("3.1.0");
    expect(document.servers[0]?.url).toBe("https://grid.example.org/api/v1");
    const read = schemaOf(document, "DealsFields").properties;
    const written = schemaOf(document, "DealsInput").properties;
    // A list that gains an option must not make its records unreadable to
    // a program written before: only a write is held to the options.
    expect(read.status).toEqual({ description: "Status", type: "string" });
    expect(written.status).toEqual({
      description: "Status",
      type: ["string", "null"],
      enum: ["Open", "Done", null],
    });
    // A computed number is exact: decimal text, never a JSON float. Nobody
    // writes it.
    expect(read.total).toMatchObject({
      type: "string",
      format: "decimal",
      description: "Price × qty",
    });
    expect(Object.keys(written)).toEqual(["title", "status", "client"]);
    expect(read.client).toMatchObject({
      type: "array",
      items: { $ref: "#/components/schemas/Link" },
    });
    expect(written.client).toMatchObject({
      type: ["array", "null"],
      items: { type: "string", format: "uuid" },
    });
    expect(Object.keys(document.paths)).toEqual([
      "/bases",
      "/bases/base-1/tables",
      "/bases/base-1/openapi.json",
      `/tables/${ID}/records`,
      `/tables/${ID}/records/matching/update`,
      `/tables/${ID}/records/matching/delete`,
      `/tables/${ID}/records/query`,
      `/tables/${ID}/summary`,
      `/tables/${ID}/summary/query`,
      `/tables/${ID}/changes`,
      `/tables/${ID}/changes/{change}/undo`,
      `/tables/${ID}/records/{recordId}`,
      `/tables/${ID}/records/{recordId}/comments`,
      `/tables/${ID}/comments/{commentId}/resolve`,
      `/tables/${ID}/records/{recordId}/transition`,
      "/api/attachments",
      "/api/attachments/{key}",
    ]);
  });

  it("promises no change to undo where a write may have written nothing", () => {
    const document = build([{ id: ID, name: "Deals", columns }]);
    for (const name of ["Written", "Saved", "Deleted"]) {
      const { required, properties } = schemaOf(document, name);
      expect(required).toEqual(["records"]);
      expect(properties.change).toMatchObject({ type: "string" });
    }
    // Every other key of an answer is always there.
    expect(schemaOf(document, "Undone").required).toEqual([
      "records",
      "linksNotRestored",
      "valuesCleared",
    ]);
  });

  it("holds a read to nothing a later setting may change", () => {
    const document = build([{ id: ID, name: "Deals", columns }]);
    for (const name of ["DealsFields", "DealsRecord", "DealsPage", "ApiError"])
      for (const [key] of within(schemaOf(document, name))) {
        expect(["enum", "readOnly", "maxLength"], name).not.toContain(key);
      }
    // The codes are still told, as examples.
    expect(schemaOf(document, "ApiError").properties.code?.examples).toContain(
      "row_conflict",
    );
  });

  it("writes every pattern from the text's start, where some clients look", () => {
    const document = build([
      {
        id: ID,
        name: "Deals",
        columns: [
          ...columns,
          column({ name: "at", label: "At", fieldType: "datetime" }),
          column({ name: "price", label: "Price", fieldType: "number" }),
        ],
      },
    ]);
    const patterns = [...within(document)].filter(([key]) => key === "pattern");
    expect(patterns.length).toBeGreaterThan(3);
    for (const [, pattern] of patterns) expect(pattern).toMatch(/^\^/);
    const at = schemaOf(document, "DealsInput").properties.at;
    const zone = new RegExp(String(at?.pattern));
    expect(zone.test("2026-12-14T09:30:00Z")).toBe(true);
    expect(zone.test("2026-12-14T09:30:00")).toBe(false);
  });

  it("names each operation and schema once, and nothing it does not hold", () => {
    const document = build([
      { id: ID, name: "Purchase orders", columns },
      { id: OTHER, name: "Bases", columns, external: true },
    ]);
    const operations = Object.values(document.paths).flatMap((methods) =>
      Object.values(
        methodsOf(methods) as Record<
          string,
          { operationId: string; responses: Record<string, Field> }
        >,
      ),
    );
    const names = operations.map((operation) => operation.operationId);
    expect(names).toEqual([
      "listBases",
      "listTables",
      "getOpenApi",
      "listPurchaseOrdersRecords",
      "createPurchaseOrdersRecords",
      "updatePurchaseOrdersRecords",
      "deletePurchaseOrdersRecords",
      "updateMatchingPurchaseOrdersRecords",
      "deleteMatchingPurchaseOrdersRecords",
      "queryPurchaseOrdersRecords",
      "summarizePurchaseOrdersRecords",
      "queryPurchaseOrdersSummary",
      "listPurchaseOrdersChanges",
      "undoPurchaseOrdersChange",
      "getPurchaseOrdersRecord",
      "listPurchaseOrdersComments",
      "commentPurchaseOrdersRecord",
      "resolvePurchaseOrdersComment",
      "transitionPurchaseOrdersRecord",
      "listBasesRecords",
      "createBasesRecords",
      "updateBasesRecords",
      "deleteBasesRecords",
      "updateMatchingBasesRecords",
      "deleteMatchingBasesRecords",
      "queryBasesRecords",
      "summarizeBasesRecords",
      "queryBasesSummary",
      "getBasesRecord",
      "listBasesComments",
      "commentBasesRecord",
      "resolveBasesComment",
      "transitionBasesRecord",
      "sendFile",
      "getFile",
    ]);
    // Every answer says what it holds, a refusal too; Node's 431 is bare.
    const meant = (answer: Field | undefined) =>
      typeof answer?.$ref === "string"
        ? (document.components.responses[answer.$ref.split("/").pop() ?? ""] ??
          {})
        : (answer ?? {});
    for (const operation of operations)
      for (const [status, answer] of Object.entries(operation.responses)) {
        expect("content" in meant(answer), operation.operationId + status).toBe(
          status !== "431",
        );
      }
    // The instance may be unable to answer any of them for now.
    expect(
      operations.filter((operation) => !("503" in operation.responses)),
    ).toEqual([]);
    // A generator refuses two groups of one name.
    const tags = document.tags.map((tag) => tag.name);
    expect(tags).toEqual([
      "Base catalog",
      "PurchaseOrders",
      "Bases",
      "Files of records",
    ]);
    const held = JSON.parse(JSON.stringify(document)) as Field;
    const refs = [...within(held)].filter(([key]) => key === "$ref");
    for (const [, named] of refs) {
      const found = String(named)
        .split("/")
        .slice(1)
        .reduce<unknown>((at, key) => (at as Field | undefined)?.[key], held);
      expect(found, String(named)).toBeDefined();
    }
  });

  it("names a client's records by their key, which is no UUID", () => {
    const document = build([
      { id: ID, name: "Orders", columns, external: true },
    ]);
    const links = schemaOf(document, "OrdersFields").properties.client;
    expect(links?.items).toEqual({ $ref: "#/components/schemas/ClientLink" });
    const written = schemaOf(document, "OrdersInput").properties.client;
    expect(written?.items).toEqual({ type: "string" });
    for (const name of ["ClientLink", "ClientWritten", "OrdersRecord"])
      for (const [key, value] of within(schemaOf(document, name))) {
        if (key === "format") expect(value, name).not.toBe("uuid");
      }
  });

  it("offers the writes a client's table takes, and no other", () => {
    const offered = (writes: typeof EVERY_WRITE, fields = columns) => {
      const document = build([
        { id: ID, name: "Orders", columns: fields, external: true, writes },
      ]);
      return [
        Object.keys(document.paths[`/tables/${ID}/records`] ?? {}),
        Object.keys(document.components.schemas).filter((name) =>
          /^Orders(Input|New|Creation|Change|Update)$/.test(name),
        ),
      ];
    };
    const closed = { adds: false, changes: false, removes: false };
    expect(offered(closed)).toEqual([["get"], []]);
    expect(offered({ ...closed, removes: true })).toEqual([
      ["get", "delete"],
      [],
    ]);
    expect(offered({ ...closed, adds: true })).toEqual([
      ["get", "post"],
      ["OrdersInput", "OrdersNew", "OrdersCreation"],
    ]);
    // Open to changes, with no field that takes one.
    const seen = column({
      name: "seen",
      label: "Seen",
      fieldType: "text",
      access: "read",
      insertable: false,
    });
    expect(offered({ ...closed, changes: true }, [seen])).toEqual([
      ["get"],
      [],
    ]);
    expect(offered({ ...closed, changes: true })).toEqual([
      ["get", "patch"],
      ["OrdersInput", "OrdersChange", "OrdersUpdate"],
    ]);
    // A link is the key of the row that holds it: the other side lists it.
    const link = (direction: string) =>
      column({
        name: "orders",
        label: "Orders",
        fieldType: "relation_one_to_many",
        kind: "links",
        relation: { kind: "one_to_many", direction },
      });
    const changes = { ...closed, changes: true, external: true };
    expect(offered(changes, [link("inverse")])).toEqual([["get"], []]);
    expect(offered(changes, [link("forward")])[0]).toEqual(["get", "patch"]);
  });

  it("offers a write by key where a field keeps each value once and its caller may write it", () => {
    const code = { name: "code", label: "Code", fieldType: "text" };
    const paths = (more: object, table: object = {}) => {
      const document = build([
        {
          id: "t",
          name: "Stock",
          columns: [...columns, column({ ...code, ...more })],
          ...table,
        },
      ]);
      const path = document.paths["/tables/t/records/by-key"];
      return path ? schemaOf(document, "StockSave") : undefined;
    };
    expect(paths({ isUnique: true })).toMatchObject({
      required: ["key", "records"],
      properties: {
        key: {
          description: expect.stringContaining("once: code.") as string,
          examples: ["code"],
        },
      },
    });
    expect(paths({ isUnique: false })).toBeUndefined();
    expect(paths({ isUnique: true, access: "read" })).toBeUndefined();
    expect(paths({ isUnique: true }, { external: true })).toBeUndefined();
  });

  it("leaves out of a write what its caller sees and may not change", () => {
    const readOnly = { access: "read", insertable: false };
    const onceOnly = { access: "read", insertable: true };
    const table = [
      column({ name: "seen", label: "Seen", fieldType: "text", ...readOnly }),
      column({ name: "once", label: "Once", fieldType: "text", ...onceOnly }),
      column({ name: "free", label: "Free", fieldType: "text" }),
    ];
    const taken = (writes = EVERY_WRITE) =>
      table.map((field) => takesWrites(field, writes));
    expect(taken()).toEqual([false, true, true]);
    expect(taken({ ...EVERY_WRITE, adds: false })).toEqual([
      false,
      false,
      true,
    ]);
    expect(taken({ adds: false, changes: false, removes: true })).toEqual([
      false,
      false,
      false,
    ]);
    const document = build([{ id: ID, name: "Deals", columns: table }]);
    const written = schemaOf(document, "DealsInput").properties;
    expect(Object.keys(written)).toEqual(["once", "free"]);
    expect(written.once?.description).toBe(
      "Once. Written on a new record only",
    );
    expect(Object.keys(schemaOf(document, "DealsFields").properties)).toEqual([
      "seen",
      "once",
      "free",
    ]);
  });

  it("describes a table's changes, and leaves them out of a client's table", () => {
    const document = build([{ id: ID, name: "Deals", columns }]);
    const operation = (
      document.paths[`/tables/${ID}/changes`] as {
        get: {
          parameters: Array<{ name: string; in: string }>;
          responses: Record<string, { $ref?: string }>;
        };
      }
    ).get;
    expect(operation.parameters.map((parameter) => parameter.name)).toEqual([
      "since",
      "limit",
      "fieldKey",
    ]);
    expect(operation.responses["410"]).toEqual({
      $ref: "#/components/responses/ChangesLost",
    });
    expect(
      Object.keys(
        (document.components.schemas.DealsChanges as { properties: object })
          .properties,
      ),
    ).toEqual(["records", "gone", "next", "more"]);
    const client = build([{ id: ID, name: "Deals", columns, external: true }]);
    expect(Object.keys(client.paths)).not.toContain(`/tables/${ID}/changes`);
  });

  it("describes the figures of a table, a client's too, each parameter in its own words", () => {
    for (const external of [false, true]) {
      const document = build([{ id: ID, name: "Deals", columns, external }]);
      const { parameters, responses } = (
        document.paths[`/tables/${ID}/summary`] as {
          get: {
            parameters: Array<{ $ref: string }>;
            responses: Record<string, unknown>;
          };
        }
      ).get;
      const components = document.components.parameters as Record<
        string,
        { name: string; description?: string }
      >;
      const meant = (list: Array<{ $ref: string }>) =>
        list.map(({ $ref }) => components[$ref.split("/").pop() ?? ""]);
      expect(meant(parameters).map((parameter) => parameter?.name)).toEqual([
        "groupBy",
        "measures",
        "sort",
        "limit",
        "offset",
        "view",
        "filter",
        "search",
        "fieldKey",
        "timeZone",
      ]);
      expect(responses["200"]).toMatchObject({
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/Summary" },
          },
        },
      });
      // A list's sort says what it always said, beside a summary's.
      expect(components.sort?.description).not.toBe(
        components.summarySort?.description,
      );
    }
  });

  it("takes in a body what a read takes in its query, and nothing beside", () => {
    const document = build([{ id: ID, name: "Orders", columns }]);
    const { parameters, schemas } = document.components;
    const asked = schemas.RecordQuery as Described & Field;
    expect(asked.additionalProperties).toBe(false);
    expect(asked.required).toBeUndefined();
    expect(Object.keys(asked.properties)).toEqual(
      Object.keys(listQuerySchema.shape),
    );
    const limit = parameters.limit as { schema: Field };
    expect(asked.properties.limit).toMatchObject(limit.schema);
    // The one that differs: the group itself is taken too.
    expect(asked.properties.filter?.anyOf).toMatchObject([
      { type: "string", maxLength: 20_000 },
      { type: "object" },
    ]);
  });

  it("tells how a file is sent and read, and which tables have a field for one", () => {
    const files = column({
      name: "scan",
      label: "Scan",
      fieldType: "attachment",
      kind: "files",
    });
    const seen = column({
      name: "scan",
      label: "Scan",
      fieldType: "attachment",
      kind: "files",
      access: "read",
      insertable: false,
    });
    const paths = (tables: Parameters<typeof build>[0]) =>
      build(tables).paths as Record<
        string,
        Record<string, Record<string, unknown>>
      >;
    const of = (tables: Parameters<typeof build>[0]) =>
      Object.keys(paths(tables)).filter((path) => path.startsWith("/api/"));
    const deals = { id: ID, name: "Deals", columns: [files] };
    const other = { id: OTHER, name: "Notes", columns };
    expect(of([deals, other])).toEqual([
      "/api/attachments",
      "/api/attachments/{key}",
    ]);
    // Beside the API's own address, which is the document's.
    const sending = paths([deals, other])["/api/attachments"] ?? {};
    expect(sending.servers).toEqual([{ url: "https://grid.example.org" }]);
    const [table] = sending.post?.parameters as Array<{ description: string }>;
    expect(table?.description).toContain(`${ID} (Deals)`);
    expect(table?.description).not.toContain(OTHER);
    expect(sending.post?.responses).toMatchObject({
      "200": {
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/SentFile" },
          },
        },
      },
    });
    // A file is answered with the type it has, whichever it is.
    expect(
      paths([deals])["/api/attachments/{key}"]?.get?.responses,
    ).toMatchObject({ "200": { content: { "*/*": {} } } });
    // A comment on any record carries files, in a base without such a field.
    for (const table of [{ ...deals, columns: [seen] }, other]) {
      expect(of([table])).toEqual([
        "/api/attachments",
        "/api/attachments/{key}",
      ]);
      const [asked] = (paths([table])["/api/attachments"]?.post?.parameters ??
        []) as Array<{ description: string }>;
      expect(asked?.description).not.toContain(table.id);
    }
    expect(of([])).toEqual([]);
  });

  it("says that any request may be too long for the server to read", () => {
    const document = build([{ id: ID, name: "Deals", columns }]);
    const operations = Object.entries(document.paths).flatMap(
      ([path, methods]) =>
        Object.entries(
          methodsOf(methods) as Record<string, { responses: object }>,
        ).map(
          ([method, operation]) => [`${method} ${path}`, operation] as const,
        ),
    );
    expect(operations).toHaveLength(21);
    // Node answers 431 before the route is read: every operation meets it.
    expect(
      operations
        .filter(([, operation]) => !("431" in operation.responses))
        .map(([name]) => name),
    ).toEqual([]);
  });

  it("names a table's states and steps, as its circuit holds them", () => {
    const document = build([
      {
        id: ID,
        name: "Deals",
        columns,
        circuit: {
          states: ["draft", "in_review", "approved"],
          steps: ["submit", "approve", "reject"],
        },
      },
    ]);
    const json = JSON.stringify(document);
    expect(json).toContain("may gain others: draft, in_review, approved");
    expect(json).toContain('"enum":["submit","approve","reject"]');
    // Without one, the compliance circuit's words, as the database's.
    const plain = JSON.stringify(build([{ id: ID, name: "Deals", columns }]));
    expect(plain).toContain("others: draft, submitted, locked, signed");
  });

  it("describes the routes of the base alone when it has no readable table", () => {
    expect(
      Object.keys(
        buildOpenApi({ id: "b", name: "Empty" }, [], "http://localhost:4000")
          .paths,
      ),
    ).toEqual(["/bases", "/bases/b/tables", "/bases/b/openapi.json"]);
  });

  it("writes a list's parameters from the schema the list is read with", () => {
    type Parameter = {
      name: string;
      in: string;
      description?: string;
      schema: Record<string, unknown>;
    };
    const document = build([{ id: ID, name: "Deals", columns }]);
    const records = document.paths[
      "/tables/11111111-2222-4333-8444-555555555555/records"
    ] as Record<
      string,
      {
        parameters: Array<Parameter & { $ref?: string }>;
        requestBody?: unknown;
      }
    >;
    // Told once for every table, and named from each.
    const said = document.components.parameters as Record<string, Parameter>;
    const meant = (parameter: Parameter & { $ref?: string }) =>
      parameter.$ref
        ? (said[parameter.$ref.replace("#/components/parameters/", "")] ??
          parameter)
        : parameter;
    const listed = (records.get?.parameters ?? []).map(meant);
    // Every name the server reads, and no other: `timeZone` was read
    // and not said.
    expect(listed.map((parameter) => parameter.name).sort()).toEqual(
      Object.keys(listQuerySchema.shape).sort(),
    );
    expect(listed.every((parameter) => parameter.in === "query")).toBe(true);
    const named = (name: string) =>
      listed.find((parameter) => parameter.name === name)?.schema;
    expect(named("limit")).toEqual({
      type: "integer",
      minimum: 1,
      maximum: 1000,
      default: 100,
    });
    expect(named("offset")).toMatchObject({ type: "integer", minimum: 0 });
    expect(named("search")).toMatchObject({ minLength: 1, maxLength: 200 });
    expect(named("sort")).toMatchObject({ minLength: 1 });
    expect(named("fieldKey")).toMatchObject({ enum: ["name", "label"] });
    expect(said.filter?.description).toBe(filterNote());
    // A write says the reason a field may ask for, and holds a record.
    for (const method of ["post", "patch", "delete"]) {
      expect(
        records[method]?.parameters
          .map(meant)
          .find((parameter) => parameter.in === "header")?.name,
      ).toBe("X-Reason");
    }
    // A creation alone may be named, so that it is sent again without fear.
    expect(
      Object.entries(records)
        .filter(([, { parameters }]) =>
          parameters.map(meant).some(({ name }) => name === "Idempotency-Key"),
        )
        .map(([method]) => method),
    ).toEqual(["post"]);
    const comments = document.paths[
      "/tables/11111111-2222-4333-8444-555555555555/records/{recordId}/comments"
    ] as typeof records;
    expect(
      comments.post?.parameters.map(meant).map(({ name }) => name),
    ).toContain("Idempotency-Key");
    expect(schemaOf(document, "DealsCreation").properties.records).toEqual({
      type: "array",
      items: { $ref: "#/components/schemas/DealsNew" },
      minItems: 1,
      maxItems: 100,
    });
    // The ids a deletion names are the table's own: UUIDs, 100 at most, or
    // a JSON array.
    const deletion = records.delete?.parameters.find(
      (parameter) => parameter.name === "records",
    )?.schema as { pattern?: string } | undefined;
    const ids = new RegExp(deletion?.pattern ?? "(?!)");
    const id = "11111111-2222-4333-8444-555555555555";
    const list = (count: number) =>
      Array.from({ length: count }, () => id).join(",");
    for (const value of [id, list(100), JSON.stringify([id])]) {
      expect(ids.test(value), value).toBe(true);
    }
    for (const value of ["", "0", "abc", `${id},`, `${id},0`, list(101)]) {
      expect(ids.test(value), value).toBe(false);
    }
    // One record takes the key its fields are named by, as the list does.
    const one = document.paths[
      "/tables/11111111-2222-4333-8444-555555555555/records/{recordId}"
    ] as Record<string, { parameters: Parameter[] }>;
    expect(
      one.get?.parameters.map((parameter) => meant(parameter).name),
    ).toEqual(["recordId", "fieldKey"]);
  });
});
