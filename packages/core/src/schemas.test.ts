import { describe, expect, it } from "vitest";
import { AppError } from "./errors";
import {
  addCommentInputSchema,
  auditReadInputSchema,
  columnDefinitionSchema,
  columnFromAddInput,
  createApiTokenInputSchema,
  createWebhookInputSchema,
  importCommitInputSchema,
  MAX_COMMENT_FILES,
  moveRowsInputSchema,
  reorderTablesInputSchema,
  resolveChangeReason,
  resolveCommentInputSchema,
  rowIdSchema,
  rowsFindInputSchema,
  rowsReadInputSchema,
  trashInputSchema,
  setLinksInputSchema,
  TABLE_ACTIVITY_MAX,
  tableActivityInputSchema,
  updateCommentInputSchema,
  updateRowsInputSchema,
  updateWebhookInputSchema,
  REASON_CHARS,
  reasonSchema,
} from "./schemas";

const TABLE = "11111111-1111-4111-8111-111111111111";
const IMPORT = "abcdefghijklmnopqrstuvwxyz012345";

const BASE = "22222222-2222-4222-8222-222222222222";

describe("rowIdSchema", () => {
  it("takes any text a client's key may be, and no longer one", () => {
    for (const id of ["", "A-1", "B\r\n", "C\t1", "é", '["a",1]']) {
      expect(rowIdSchema.safeParse(id).success, JSON.stringify(id)).toBe(true);
    }
    expect(rowIdSchema.safeParse("x".repeat(1_000)).success).toBe(true);
    expect(rowIdSchema.safeParse("x".repeat(1_001)).success).toBe(false);
  });

  it("refuses the character no database keeps in a text", () => {
    for (const id of ["\0", "A\0", "A\n\0B"]) {
      expect(rowIdSchema.safeParse(id).success).toBe(false);
    }
  });
});

describe("rowsFindInputSchema", () => {
  it("accepts a word and refuses a single character", () => {
    expect(
      rowsFindInputSchema.safeParse({ baseId: BASE, search: "acme" }).success,
    ).toBe(true);
    expect(
      rowsFindInputSchema.parse({ baseId: BASE, search: "  acme  " }).search,
    ).toBe("acme");
    expect(
      rowsFindInputSchema.safeParse({ baseId: BASE, search: "a" }).success,
    ).toBe(false);
    expect(
      rowsFindInputSchema.safeParse({ baseId: BASE, search: "" }).success,
    ).toBe(false);
    expect(rowsFindInputSchema.safeParse({ search: "acme" }).success).toBe(
      true,
    );
  });
});

describe("trashInputSchema", () => {
  it("starts at the first deleted row, and refuses a negative offset", () => {
    expect(trashInputSchema.parse({ tableId: TABLE }).offset).toBe(0);
    expect(
      trashInputSchema.parse({ tableId: TABLE, limit: 2, offset: 2 }).offset,
    ).toBe(2);
    expect(
      trashInputSchema.safeParse({ tableId: TABLE, offset: -1 }).success,
    ).toBe(false);
  });
});

describe("importCommitInputSchema", () => {
  it("accepts a mapping into an existing table with an upsert key", () => {
    const parsed = importCommitInputSchema.safeParse({
      importId: IMPORT,
      target: { kind: "existing", tableId: TABLE },
      mapping: [
        { source: 0, column: "ref" },
        { source: 1, create: { label: "Prix", fieldType: "number" } },
      ],
      upsertSource: 0,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.addOptions).toBe(true);
  });

  it("makes a field of a type a file fills, and of no other", () => {
    const making = (fieldType: string) =>
      importCommitInputSchema.safeParse({
        importId: IMPORT,
        target: { kind: "new", baseId: BASE, name: "T" },
        mapping: [{ source: 0, create: { label: "Extra", fieldType } }],
      }).success;
    for (const type of ["text", "number", "multi_select", "user", "json"]) {
      expect(making(type), type).toBe(true);
    }
    for (const type of [
      "attachment",
      "autonumber",
      "created_time",
      "last_modified_by",
      "row_id",
      "row_state",
      "formula",
      "button",
    ]) {
      expect(making(type), type).toBe(false);
    }
  });

  it("refuses repeated sources, existing columns in a new table, and a stray key", () => {
    const base = {
      importId: IMPORT,
      target: { kind: "existing", tableId: TABLE },
    };
    expect(
      importCommitInputSchema.safeParse({
        ...base,
        mapping: [
          { source: 0, column: "a" },
          { source: 0, column: "b" },
        ],
      }).success,
    ).toBe(false);
    expect(
      importCommitInputSchema.safeParse({
        importId: IMPORT,
        target: { kind: "new", baseId: TABLE, name: "T" },
        mapping: [{ source: 0, column: "a" }],
      }).success,
    ).toBe(false);
    expect(
      importCommitInputSchema.safeParse({
        ...base,
        mapping: [{ source: 0, column: "a" }],
        upsertSource: 3,
      }).success,
    ).toBe(false);
    expect(
      importCommitInputSchema.safeParse({
        ...base,
        mapping: [
          { source: 0, column: "a", create: { label: "A", fieldType: "text" } },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("resolveCommentInputSchema", () => {
  const commentId = "11111111-1111-4111-8111-111111111111";

  it("takes a thread and whether it is resolved", () => {
    expect(
      resolveCommentInputSchema.parse({ commentId, resolved: true }),
    ).toEqual({ commentId, resolved: true });
    expect(
      resolveCommentInputSchema.parse({ commentId, resolved: false }).resolved,
    ).toBe(false);
  });

  it("refuses what names no comment, says nothing, or says more", () => {
    for (const input of [
      { commentId: "not-an-id", resolved: true },
      { commentId },
      { commentId, resolved: "yes" },
      { commentId, resolved: true, by: commentId },
    ]) {
      expect(resolveCommentInputSchema.safeParse(input).success).toBe(false);
    }
  });
});

describe("what a comment holds", () => {
  const commentId = "11111111-1111-4111-8111-111111111111";
  const key = (n: number) => `att${String(n).padStart(24, "0")}`;
  const keys = (count: number) =>
    Array.from({ length: count }, (_, at) => key(at));
  const added = (said: object) =>
    addCommentInputSchema.safeParse({ tableId: TABLE, rowId: TABLE, ...said })
      .success;
  const changed = (said: object) =>
    updateCommentInputSchema.safeParse({ commentId, ...said }).success;

  it("is words, files, or both", () => {
    for (const said of [
      { body: "Why?" },
      { body: "", files: keys(1) },
      { body: "See", files: keys(MAX_COMMENT_FILES) },
    ]) {
      expect(added(said)).toBe(true);
      expect(changed(said)).toBe(true);
    }
  });

  it("is not nothing, nor too many files, one twice, or what is no key", () => {
    for (const said of [
      { body: " \n" },
      { body: "", files: [] },
      { body: "See", files: keys(MAX_COMMENT_FILES + 1) },
      { body: "See", files: [key(1), key(1)] },
      { body: "See", files: ["https://example.org/a.png"] },
    ]) {
      expect(added(said)).toBe(false);
      expect(changed(said)).toBe(false);
    }
  });
});

describe("where a page of a row's history starts", () => {
  const row = { tableId: TABLE, recordId: TABLE };
  const asked = (cursor: string) =>
    auditReadInputSchema.safeParse({ ...row, cursor }).success;

  it("accepts no place, a write order, or an instant with its event", () => {
    expect(auditReadInputSchema.safeParse(row).success).toBe(true);
    expect(asked("w1")).toBe(true);
    expect(asked("w999999999999999999")).toBe(true);
    expect(asked(`t2026-12-10T08:15:30.123456Z~${TABLE}`)).toBe(true);
  });

  it("refuses anything else", () => {
    for (const cursor of [
      "",
      "w",
      "w0",
      "w-1",
      "w1.5",
      // Past what the order's type holds.
      "w9223372036854775808",
      "w1 or true",
      "x1",
      "1",
      `2026-12-10T08:15:30.123456Z~${TABLE}`,
      // To the millisecond only: the events of one instant would be lost.
      `t2026-12-10T08:15:30.123Z~${TABLE}`,
      `t2026-12-10T08:15:30.123456+01:00~${TABLE}`,
      // A day, an hour, a year that do not exist.
      `t2026-02-30T08:15:30.123456Z~${TABLE}`,
      `t2026-12-10T24:15:30.123456Z~${TABLE}`,
      `t0000-12-10T08:15:30.123456Z~${TABLE}`,
      "t2026-12-10T08:15:30.123456Z",
      "t2026-12-10T08:15:30.123456Z~not-an-id",
      `t2026-12-10T08:15:30.123456Z~${TABLE}~`,
      `w1\nt2026-12-10T08:15:30.123456Z~${TABLE}`,
    ]) {
      expect(asked(cursor), cursor).toBe(false);
    }
  });
});

describe("tableActivityInputSchema", () => {
  it("accepts the tables a home page lists", () => {
    const tableIds = Array.from({ length: TABLE_ACTIVITY_MAX }, () => TABLE);
    expect(tableActivityInputSchema.safeParse({ tableIds }).success).toBe(true);
  });

  it("refuses more tables than a home page lists, or none", () => {
    const tableIds = Array.from(
      { length: TABLE_ACTIVITY_MAX + 1 },
      () => TABLE,
    );
    expect(tableActivityInputSchema.safeParse({ tableIds }).success).toBe(
      false,
    );
    expect(tableActivityInputSchema.safeParse({ tableIds: [] }).success).toBe(
      false,
    );
  });
});

describe("moveRowsInputSchema", () => {
  const tableId = "11111111-1111-4111-8111-111111111111";
  const row = "22222222-2222-4222-8222-222222222222";
  const other = "33333333-3333-4333-8333-333333333333";

  it("takes rows and the one row they go before or after", () => {
    expect(
      moveRowsInputSchema.parse({
        tableId,
        rowIds: [row],
        place: { before: other },
      }).place,
    ).toEqual({ before: other });
    expect(
      moveRowsInputSchema.parse({
        tableId,
        rowIds: [row],
        place: { after: other },
      }).place,
    ).toEqual({ after: other });
  });

  it("refuses a place on both sides, on none, or beside a client's key", () => {
    for (const place of [
      { before: other, after: other },
      {},
      { before: "42" },
    ]) {
      expect(
        moveRowsInputSchema.safeParse({ tableId, rowIds: [row], place })
          .success,
      ).toBe(false);
    }
    expect(
      moveRowsInputSchema.safeParse({
        tableId,
        rowIds: [],
        place: { after: other },
      }).success,
    ).toBe(false);
  });

  it("takes the change a move is taken back from, by its number", () => {
    const takes = (since: unknown) =>
      moveRowsInputSchema.safeParse({
        tableId,
        rowIds: [row],
        place: { after: other },
        since,
      }).success;
    expect(takes("742")).toBe(true);
    for (const since of ["0", "first", 742, "1".repeat(20)]) {
      expect(takes(since)).toBe(false);
    }
  });
});

describe("updateRowsInputSchema", () => {
  it("takes when the values of an undo were written, as their write answered it", () => {
    const takes = (asOf: unknown) =>
      updateRowsInputSchema.safeParse({
        tableId: TABLE,
        updates: [{ rowId: TABLE, values: { state: "Open" }, asOf }],
        undoes: true,
      }).success;
    for (const asOf of ["742", null, undefined]) expect(takes(asOf)).toBe(true);
    for (const asOf of ["-1", "then", 742, "1".repeat(20)]) {
      expect(takes(asOf)).toBe(false);
    }
  });
});

describe("the filter of a read", () => {
  const condition = { column: "amount", op: "gt", value: 10 };

  it("takes a group of conditions", () => {
    expect(
      rowsReadInputSchema.safeParse({
        tableId: TABLE,
        filter: { conjunction: "and", conditions: [condition] },
      }).success,
    ).toBe(true);
  });

  it("refuses the flat list an older page sent, rather than read every row", () => {
    const read = rowsReadInputSchema.safeParse({
      tableId: TABLE,
      filters: [condition],
    });
    expect(read.success).toBe(false);
    expect(read.error?.issues[0]?.path).toEqual(["filters"]);
  });
});

describe("the rows a read is kept to", () => {
  const among = (rowIds: string[]) =>
    rowsReadInputSchema.safeParse({ tableId: TABLE, rowIds }).success;

  it("are one or more, as many as a read gives", () => {
    expect(among([TABLE])).toBe(true);
    expect(among(Array.from({ length: 1000 }, (_, at) => String(at)))).toBe(
      true,
    );
  });

  it("are not none, nor more than that", () => {
    expect(among([])).toBe(false);
    expect(among(Array.from({ length: 1001 }, (_, at) => String(at)))).toBe(
      false,
    );
  });
});

describe("the time zone of a read", () => {
  it("takes what a browser reports, even a zone the server does not know", () => {
    for (const timeZone of ["Europe/Paris", "Etc/Unknown", "EST5EDT"]) {
      expect(
        rowsReadInputSchema.safeParse({ tableId: TABLE, timeZone }).success,
      ).toBe(true);
    }
  });

  it("refuses a text longer than a zone's name", () => {
    expect(
      rowsReadInputSchema.safeParse({
        tableId: TABLE,
        timeZone: "x".repeat(65),
      }).success,
    ).toBe(false);
  });
});

const codeOf = (run: () => unknown): unknown => {
  try {
    return run();
  } catch (error) {
    return error instanceof AppError ? error.code : error;
  }
};

describe("the reason a change gives", () => {
  const columns = [
    { name: "amount", requireReason: true },
    { name: "note", requireReason: false },
  ];
  const outcome = (
    touched: readonly string[] | "all",
    reason: string | undefined,
  ) => codeOf(() => resolveChangeReason(columns, touched, reason));

  it("asks for none where no field touched asks for one", () => {
    expect(outcome(["note"], undefined)).toBeNull();
    expect(outcome(["note"], "   ")).toBeNull();
    expect(outcome(["amounts"], undefined)).toBeNull();
    expect(outcome([], undefined)).toBeNull();
    expect(
      resolveChangeReason(
        [{ name: "note", requireReason: false }],
        "all",
        undefined,
      ),
    ).toBeNull();
  });

  it("asks for one where a field touched asks for it, every field when all are", () => {
    expect(outcome(["note", "amount"], undefined)).toBe("reason_required");
    expect(outcome("all", undefined)).toBe("reason_required");
    expect(outcome(["amount"], "")).toBe("reason_required");
    expect(outcome(["amount"], "   ")).toBe("reason_required");
    expect(outcome(["amount"], "  corrected  ")).toBe("corrected");
  });

  it("keeps one given where no field touched asks for one", () => {
    expect(outcome(["note"], " because ")).toBe("because");
    expect(outcome([], "because")).toBe("because");
    expect(outcome(["note"], "r".repeat(501))).toBe("invalid_reason");
  });

  it("keeps a reason up to 500 characters, the spaces around it left out", () => {
    expect(outcome(["amount"], ` ${"r".repeat(500)} `)).toBe("r".repeat(500));
    expect(outcome(["amount"], "r".repeat(501))).toBe("invalid_reason");
  });
});

describe("the bases an API token reaches", () => {
  const takes = (baseIds: unknown) =>
    createApiTokenInputSchema.safeParse({ name: "Script", baseIds }).success;

  it("takes the bases named, or none named for every base", () => {
    expect(takes([TABLE])).toBe(true);
    expect(takes(undefined)).toBe(true);
  });

  it("refuses a list that names none, rather than read it as no limit", () => {
    expect(takes([])).toBe(false);
  });
});

describe("a list put in order", () => {
  const takes = (length: number) =>
    reorderTablesInputSchema.safeParse({
      baseId: TABLE,
      order: Array.from({ length }, () => TABLE),
    }).success;

  it("holds the tables of several sources, and stops somewhere", () => {
    expect(takes(1)).toBe(true);
    expect(takes(10_000)).toBe(true);
    expect(takes(0)).toBe(false);
    expect(takes(10_001)).toBe(false);
  });
});

describe("a webhook's target and headers", () => {
  const base = {
    tableId: TABLE,
    kind: "http",
    target: "https://hooks.example.org/in",
    events: ["insert"],
  };
  const takes = (input: object) =>
    createWebhookInputSchema.safeParse({ ...base, ...input }).success;
  const updates = (input: object) =>
    updateWebhookInputSchema.safeParse({ webhookId: TABLE, ...input }).success;

  it("sends over HTTPS to an address that carries no credentials", () => {
    expect(takes({})).toBe(true);
    expect(takes({ target: "http://hooks.example.org/in" })).toBe(false);
    expect(takes({ target: "https://user:secret@hooks.example.org/in" })).toBe(
      false,
    );
    expect(takes({ target: "https://user@hooks.example.org/in" })).toBe(false);
    expect(takes({ target: "hooks.example.org/in" })).toBe(false);
  });

  it("mails an address, and sets no header on a mail", () => {
    expect(takes({ kind: "smtp", target: "ops@example.org" })).toBe(true);
    expect(
      takes({ kind: "smtp", target: "https://hooks.example.org/in" }),
    ).toBe(false);
    expect(
      takes({
        kind: "smtp",
        target: "ops@example.org",
        headers: { "X-Team": "ops" },
      }),
    ).toBe(false);
  });

  it("names each event once", () => {
    expect(takes({ events: ["insert", "update"] })).toBe(true);
    expect(takes({ events: ["insert", "insert"] })).toBe(false);
    expect(updates({ events: ["delete"] })).toBe(true);
    expect(updates({ events: ["delete", "delete"] })).toBe(false);
  });

  it("sets up to ten headers of its own, never one of transport, a proxy's, or the signature", () => {
    expect(
      takes({ headers: { "X-Team": "ops", Authorization: "Bearer t" } }),
    ).toBe(true);
    expect(takes({ headers: { [`X-${"a".repeat(62)}`]: "v" } })).toBe(true);
    for (const name of [
      "Host",
      "content-length",
      "Content-Type",
      "Connection",
      "Transfer-Encoding",
      "TE",
      "Upgrade",
      "Expect",
      "Proxy-Authorization",
      "X-TableurDB-Automation",
      "Webhook-Id",
      "webhook-timestamp",
      "webhook-signature",
      "X Team",
      "X:Team",
      "",
      `X-${"a".repeat(63)}`,
    ]) {
      expect(takes({ headers: { [name]: "v" } })).toBe(false);
    }
    expect(
      takes({ headers: { "X-Team": "ops\r\nHost: other.example.org" } }),
    ).toBe(false);
    expect(takes({ headers: { "X-Team": "v".repeat(1_000) } })).toBe(true);
    expect(takes({ headers: { "X-Team": "v".repeat(1_001) } })).toBe(false);
    const many = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [
          `X-H${String(index)}`,
          "v",
        ]),
      );
    expect(takes({ headers: many(10) })).toBe(true);
    expect(takes({ headers: many(11) })).toBe(false);
    expect(updates({ headers: { Host: "other.example.org" } })).toBe(false);
    expect(
      updates({ headers: { "X-Team": "ops", Host: "other.example.org" } }),
    ).toBe(false);
    expect(updates({ headers: null })).toBe(true);
  });
});

describe("the links a row is given", () => {
  const ROW = "22222222-2222-4222-8222-222222222222";
  const A = "33333333-3333-4333-8333-333333333333";
  const B = "44444444-4444-4444-8444-444444444444";
  const takes = (input: object) =>
    setLinksInputSchema.safeParse({
      tableId: TABLE,
      rowId: ROW,
      column: "client",
      ...input,
    }).success;

  it("takes the whole list or what changes in it, never both nor neither", () => {
    expect(takes({ targetIds: [A, B] })).toBe(true);
    expect(takes({ targetIds: [] })).toBe(true);
    expect(takes({ add: [A] })).toBe(true);
    expect(takes({ remove: [A] })).toBe(true);
    expect(takes({ add: [A], remove: [B] })).toBe(true);
    expect(takes({})).toBe(false);
    expect(takes({ targetIds: [A], add: [B] })).toBe(false);
    expect(takes({ targetIds: [A], remove: [B] })).toBe(false);
  });

  it("names each row once", () => {
    expect(takes({ targetIds: [A, A] })).toBe(false);
    expect(takes({ add: [A, A] })).toBe(false);
    expect(takes({ remove: [B, B] })).toBe(false);
    expect(takes({ add: [A], remove: [A] })).toBe(false);
  });
});

describe("a field added, described nested or flat", () => {
  it("takes the nested description as it is", () => {
    const column = { name: "amount", fieldType: "number" as const };
    expect(columnFromAddInput({ tableId: TABLE, column })).toBe(column);
  });

  it("reads a flat one, and refuses one with no type or neither name nor label", () => {
    expect(
      columnFromAddInput({
        tableId: TABLE,
        name: "amount",
        fieldType: "number",
      }),
    ).toMatchObject({ name: "amount", fieldType: "number" });
    expect(
      codeOf(() => columnFromAddInput({ tableId: TABLE, name: "amount" })),
    ).toBe("invalid_column");
    expect(
      codeOf(() => columnFromAddInput({ tableId: TABLE, fieldType: "number" })),
    ).toBe("invalid_column");
    expect(
      columnDefinitionSchema.safeParse({ fieldType: "text" }).success,
    ).toBe(false);
    expect(
      columnDefinitionSchema.safeParse({ label: "Amount", fieldType: "text" })
        .success,
    ).toBe(true);
  });
});

describe("the reason given with a change", () => {
  it("is kept up to its limit, trimmed", () => {
    expect(reasonSchema.parse(`  ${"a".repeat(REASON_CHARS)}  `)).toHaveLength(
      REASON_CHARS,
    );
    expect(REASON_CHARS).toBe(500);
  });

  it("is refused past it, and when it says nothing", () => {
    expect(reasonSchema.safeParse("a".repeat(REASON_CHARS + 1)).success).toBe(
      false,
    );
    expect(reasonSchema.safeParse("   ").success).toBe(false);
  });
});
