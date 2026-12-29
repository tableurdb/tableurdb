import { describe, expect, it } from "vitest";
import {
  buildDuplicateComments,
  buildDuplicateJunction,
  buildDuplicateRows,
  buildDuplicateSelfLinks,
  buildDuplicateStates,
  buildDuplicateTexts,
  buildFilesHeld,
  buildFilesOfComments,
  buildFilesOfRows,
  buildLastNumber,
  buildPeopleOutside,
  buildSequenceAfter,
} from "./duplicate";
import {
  expectTablesChecked,
  outcome,
} from "./statement-builders.test-helpers";

const USER = "11111111-1111-4111-8111-111111111111";
const TABLE = "22222222-2222-4222-8222-222222222222";

describe("copying a table's rows in SQL", () => {
  it("copies a range by sequence number, keeping the number and the place", () => {
    const statement = buildDuplicateRows({
      from: "t_tasks",
      to: "t_copy",
      toTableId: TABLE,
      columns: [
        { from: "title", to: "title" },
        { from: "team", to: "team_2" },
      ],
      after: "5000",
      upto: "12000",
      limit: 5_000,
    });
    expect(statement.text).toContain(
      `insert into "t_copy" ("id", "tableurdb_seq", "tableurdb_position", "tableurdb_created_at", "tableurdb_updated_at", "tableurdb_created_by", "tableurdb_updated_by", "title", "team_2") select tableurdb_uuidv7(), s."tableurdb_seq", s."tableurdb_position", s."tableurdb_created_at", s."tableurdb_updated_at", s."tableurdb_created_by", s."tableurdb_updated_by", s."title", s."team" from "t_tasks" s where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= $2::bigint order by s."tableurdb_seq" limit $3`,
    );
    expect(statement.values).toEqual(["5000", "12000", 5_000]);
    expect(
      buildSequenceAfter({ table: "t_copy", last: "6001" }).values,
    ).toEqual(["t_copy", "6001"]);
  });

  it("reads the highest number a table gave, for what comes after", () => {
    expect(buildLastNumber("t_tasks")).toEqual({
      text: `select coalesce(max("tableurdb_seq"), 0)::text as "last" from "t_tasks"`,
      values: [],
    });
    expect(() => buildLastNumber('t"; drop table x; --')).toThrow();
  });

  it("points links at the copied rows through their numbers", () => {
    expect(
      buildDuplicateSelfLinks({
        from: "t_tasks",
        to: "t_copy",
        fromColumn: "parent",
        toColumn: "parent",
        after: "0",
        upto: "5000",
      }).text,
    ).toContain(
      `join "t_tasks" r on r."id" = s."parent" join "t_copy" t on t."tableurdb_seq" = r."tableurdb_seq"`,
    );
    const junction = buildDuplicateJunction({
      from: "t_tasks",
      to: "t_copy",
      fromJunction: "j_related",
      toJunction: "j_related_2",
      self: true,
      field: "related",
      userId: USER,
      tableId: TABLE,
      after: "0",
      upto: "5000",
    });
    expect(junction.text).toContain(`select d."id", t."id" from "j_related" j`);
    expect(junction.text).toContain(`insert into "audit_events"`);
    expect(junction.values).toEqual(["0", "5000", USER, TABLE, "related"]);
    const other = buildDuplicateJunction({
      from: "t_tasks",
      to: "t_copy",
      fromJunction: "j_helpers",
      toJunction: "j_helpers_2",
      self: false,
      field: "helpers",
      userId: USER,
      tableId: TABLE,
      after: "0",
      upto: "5000",
    });
    expect(other.text).toContain(`select d."id", j."right_id"`);
    expect(other.text).not.toContain(`r."tableurdb_seq"`);
  });

  it("keeps each row's dates and authors, and moves its status a step at a time", () => {
    const statement = buildDuplicateRows({
      from: "t_tasks",
      to: "t_copy",
      toTableId: TABLE,
      columns: [{ from: "title", to: "title" }],
      after: "0",
      upto: "10",
      limit: 10,
    });
    expect(statement.text).toContain(
      `("id", "tableurdb_seq", "tableurdb_position", "tableurdb_created_at", "tableurdb_updated_at", "tableurdb_created_by", "tableurdb_updated_by", "title") select tableurdb_uuidv7(), s."tableurdb_seq", s."tableurdb_position", s."tableurdb_created_at", s."tableurdb_updated_at", s."tableurdb_created_by", s."tableurdb_updated_by", s."title"`,
    );
  });

  it("reads the state of each copied row that left the first one", () => {
    const read = {
      from: "t_tasks",
      to: "t_copy",
      first: "draft",
      after: "0",
      upto: "10",
      limit: 1000,
    };
    expect(buildDuplicateStates(read)).toEqual({
      text: `select s."tableurdb_seq"::text as "seq", s."tableurdb_status" as "status" from "t_tasks" s join "t_copy" d on d."tableurdb_seq" = s."tableurdb_seq" where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= $2::bigint and s."tableurdb_status" <> $3 and d."tableurdb_updated_at" = s."tableurdb_updated_at" order by s."tableurdb_seq" limit $4`,
      values: ["0", "10", "draft", 1000],
    });
    for (const wrong of [
      { after: "x" },
      { upto: "-1" },
      { limit: 0 },
      { limit: 1001 },
      { to: 't"; drop table x; --' },
    ]) {
      expect(() => buildDuplicateStates({ ...read, ...wrong })).toThrow();
    }
  });

  it("keeps, of a column's people, those it is told may go", () => {
    const copy = {
      from: "t_tasks",
      to: "t_copy",
      toTableId: TABLE,
      columns: [
        { from: "title", to: "title" },
        { from: "who", to: "who", holdsPeople: true },
      ],
      after: "0",
      upto: "10",
      limit: 10,
    };
    // Into its own base everyone goes: the column as it is.
    const whole = buildDuplicateRows(copy);
    expect(whole.text).toContain(`s."title", s."who" from "t_tasks" s`);
    expect(whole.values).toEqual(["0", "10", 10]);
    const some = buildDuplicateRows({ ...copy, people: [USER] });
    expect(some.text).toContain(
      `s."title", nullif(array(select p.id from unnest(s."who") with ordinality as p(id, place) where p.id = any($4::uuid[]) order by p.place), '{}') from "t_tasks" s`,
    );
    expect(some.values).toEqual(["0", "10", 10, [USER]]);
    // Nothing is bound that no column asks for.
    expect(
      buildDuplicateRows({
        ...copy,
        columns: [{ from: "title", to: "title" }],
        people: [USER],
      }).values,
    ).toEqual(["0", "10", 10]);
    expect(
      buildPeopleOutside({
        table: "t_tasks",
        columns: ["who", "helper"],
        people: [USER],
      }),
    ).toEqual({
      text: `select count(distinct p.id)::int as "count" from "t_tasks" s, unnest(coalesce(s."who", '{}') || coalesce(s."helper", '{}')) as p(id) where not (p.id = any($1::uuid[]))`,
      values: [[USER]],
    });
  });

  it("names the files the copy has, by the keys they take there, and tells the others", () => {
    const copy = {
      from: "t_tasks",
      to: "t_copy",
      toTableId: TABLE,
      columns: [
        { from: "who", to: "who", holdsPeople: true },
        { from: "scans", to: "scans", holdsFiles: true },
        { from: "bills", to: "bills_2", holdsFiles: true },
      ],
      after: "0",
      upto: "10",
      limit: 10,
    };
    const statement = buildDuplicateRows({ ...copy, people: [USER] });
    expect(statement.values).toEqual(["0", "10", 10, TABLE, [USER]]);
    // The table and the key it had make it, so a file on two rows has one.
    const key = `'att' || translate(rtrim(encode(sha256(convert_to($4::uuid::text || ':' || f.key, 'UTF8')), 'base64'), '='), '+/', '-_')`;
    expect(statement.text).toContain(
      `nullif(array(select a."key" from unnest(s."scans") with ordinality as f(key, place) join "attachments" a on a."key" = ${key} and a."table_id" = $4::uuid order by f.place), '{}')`,
    );
    expect(statement.text).toContain(`p.id = any($5::uuid[])`);
    // Those of the rows the same statement copied, no others.
    expect(statement.text).toContain(
      `array(select distinct f.key from "t_tasks" s, unnest(coalesce(s."scans", '{}') || coalesce(s."bills", '{}')) as f(key) where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= c."last" and not exists (select from "attachments" a where a."key" = ${key} and a."table_id" = $4::uuid)) as "files"`,
    );
    // With no field of files, none is told, and the copy is not bound.
    const plain = buildDuplicateRows({
      ...copy,
      columns: [{ from: "title", to: "title" }],
    });
    expect(plain.text).toContain(`'{}'::text[] as "files"`);
    expect(plain.values).toEqual(["0", "10", 10]);
  });

  it("lists the files of the next rows, and the last of these", () => {
    const next = { after: "3", upto: "10", limit: 5, from: "t_tasks" };
    const listed = buildFilesOfRows({ ...next, columns: ["scans", "bills"] });
    expect(listed.values).toEqual(["3", "10", 5]);
    expect(listed.text).toContain(
      `coalesce(s."scans", '{}') || coalesce(s."bills", '{}') as "files" from "t_tasks" s where s."tableurdb_seq" > $1::bigint and s."tableurdb_seq" <= $2::bigint order by s."tableurdb_seq" limit $3`,
    );
    for (const wrong of [
      { from: 't"; drop table x; --' },
      { columns: ["a b"] },
      { columns: [] },
      { after: "1 or 1" },
      { upto: "x" },
      { limit: 0 },
      { limit: 1.5 },
    ]) {
      expect(() =>
        buildFilesOfRows({ ...next, columns: ["scans"], ...wrong }),
      ).toThrow();
    }
  });

  it("counts the files a copy would take: those of cells and of comments, each once", () => {
    const held = buildFilesHeld({
      table: "t_tasks",
      tableId: TABLE,
      toTableId: USER,
      columns: ["scans"],
    });
    expect(held.values).toEqual([TABLE, USER]);
    expect(held.text).toContain(`select unnest(s."scans") from "t_tasks" s`);
    expect(held.text).toContain(`c."deleted_at" is null`);
    for (const wrong of [
      { table: 't"; drop table x; --' },
      { columns: ["a b"] },
    ]) {
      expect(() =>
        buildFilesHeld({
          table: "t_tasks",
          tableId: TABLE,
          toTableId: USER,
          columns: ["scans"],
          ...wrong,
        }),
      ).toThrow();
    }
  });

  it("writes texts into the copied rows of the same numbers, bound as one value", () => {
    const rows = [
      { seq: "1", texts: ["Red", null] },
      { seq: "2", texts: [`'); drop table x; --`, "Blue, Green"] },
    ];
    expect(
      buildDuplicateTexts({ to: "t_copy", columns: ["team", "helpers"], rows }),
    ).toEqual({
      text: `update "t_copy" d set "team" = v."texts" ->> 0, "helpers" = v."texts" ->> 1 from jsonb_to_recordset($1::jsonb) as v("seq" bigint, "texts" jsonb) where d."tableurdb_seq" = v."seq"`,
      values: [JSON.stringify(rows)],
    });
  });

  it("refuses names that are not identifiers and numbers that are not sequence numbers", () => {
    expect(() =>
      buildDuplicateRows({
        from: 't"; drop table x; --',
        to: "t_copy",
        toTableId: TABLE,
        columns: [],
        after: "0",
        upto: "10",
        limit: 10,
      }),
    ).toThrow();
    expect(() =>
      buildDuplicateRows({
        from: "t_tasks",
        to: "t_copy",
        toTableId: TABLE,
        columns: [{ from: "title", to: "a b" }],
        after: "0",
        upto: "10",
        limit: 10,
      }),
    ).toThrow();
    expect(() =>
      buildDuplicateSelfLinks({
        from: "t_tasks",
        to: "t_copy",
        fromColumn: "parent",
        toColumn: "parent",
        after: "1 or 1=1",
        upto: "5000",
      }),
    ).toThrow();
    expect(() =>
      buildDuplicateRows({
        from: "t_tasks",
        to: "t_copy",
        toTableId: TABLE,
        columns: [],
        after: "0",
        upto: "10",
        limit: 0,
      }),
    ).toThrow("Invalid limit");
  });
});

describe("copying the comments of a table's rows", () => {
  const ids = {
    fromTableId: "11111111-1111-4111-8111-111111111111",
    toTableId: "22222222-2222-4222-8222-222222222222",
  };

  it("puts each range's comments on the rows of the same numbers", () => {
    const statement = buildDuplicateComments({
      from: "t_notes",
      to: "t_notes_copy",
      ...ids,
      withFiles: false,
      after: "0",
      upto: "5000",
    });
    expect(statement.values).toEqual([
      ids.fromTableId,
      ids.toTableId,
      "0",
      "5000",
    ]);
    expect(statement.text).toContain(
      `join "t_notes_copy" t on t."tableurdb_seq" = s."tableurdb_seq"`,
    );
    // A reply is put on the copy of what it answers.
    expect(statement.text).toContain(
      `left join source p on p."id" = c."parent_id"`,
    );
    // One on a field is put on the copy's field of that name, or nowhere.
    expect(statement.text).toContain(
      `left join "data_columns" g on g."table_id" = $2::uuid and g."name" = f."name"`,
    );
    expect(statement.text).toContain(
      `(c."column_id" is null or g."id" is not null)`,
    );
  });

  it("carries those of their files the copy has, and lets them go without", () => {
    const base = {
      from: "t_notes",
      to: "t_copy",
      ...ids,
      after: "0",
      upto: "9",
    };
    const carrying = buildDuplicateComments({ ...base, withFiles: true });
    expect(carrying.text).toContain(
      `c."copy_column", array(select a."key" from unnest(c."files")`,
    );
    const carried = `select array(select distinct f.key from source c, unnest(c."files") as f(key) where c."deleted_at" is null`;
    expect(carrying.text).toContain(
      `${carried} and not exists (select from "attachments" a where a."key" = 'att' ||`,
    );
    // Those to copy first, of the same comments.
    const listed = buildFilesOfComments(base);
    expect(listed.text.endsWith(`${carried}) as "files"`)).toBe(true);
    expect(listed.values).toEqual(carrying.values);
    const without = buildDuplicateComments({ ...base, withFiles: false });
    expect(without.text).not.toContain("sha256");
    expect(without.text).toMatch(/select '\{\}'::text\[\] as "files"$/);
  });

  it("refuses a name, a number, or a table id it cannot bind", () => {
    const base = {
      from: "t_notes",
      to: "t_copy",
      ...ids,
      withFiles: true,
      after: "0",
      upto: "9",
    };
    expect(() => buildDuplicateComments({ ...base, to: 'x"; drop' })).toThrow();
    expect(() => buildDuplicateComments({ ...base, upto: "9 or 1" })).toThrow();
    expect(() =>
      buildDuplicateComments({ ...base, toTableId: "not an id" }),
    ).toThrow();
  });
});

describe("what a copy's statements refuse, field by field", () => {
  const builders = {
    comments: (change: object) =>
      buildDuplicateComments({
        from: "t_a",
        to: "t_b",
        fromTableId: TABLE,
        toTableId: USER,
        withFiles: true,
        after: "0",
        upto: "10",
        ...change,
      }),
    rows: (change: object) =>
      buildDuplicateRows({
        from: "t_a",
        to: "t_b",
        toTableId: TABLE,
        columns: [{ from: "title", to: "title" }],
        after: "0",
        upto: "10",
        limit: 10,
        ...change,
      }),
    sequence: (change: object) =>
      buildSequenceAfter({ table: "t_b", last: "10", ...change }),
    states: (change: object) =>
      buildDuplicateStates({
        from: "t_a",
        to: "t_b",
        first: "draft",
        after: "0",
        upto: "10",
        limit: 10,
        ...change,
      }),
    self: (change: object) =>
      buildDuplicateSelfLinks({
        from: "t_a",
        to: "t_b",
        fromColumn: "parent",
        toColumn: "parent",
        after: "0",
        upto: "10",
        ...change,
      }),
    junction: (change: object) =>
      buildDuplicateJunction({
        from: "t_a",
        to: "t_b",
        fromJunction: "j_a",
        toJunction: "j_b",
        self: false,
        field: "tags",
        userId: USER,
        tableId: TABLE,
        after: "0",
        upto: "10",
        ...change,
      }),
    texts: (change: object) =>
      buildDuplicateTexts({
        to: "t_b",
        columns: ["team"],
        rows: [{ seq: "1", texts: ["Red"] }],
        ...change,
      }),
    outside: (change: object) =>
      buildPeopleOutside({
        table: "t_a",
        columns: ["who"],
        people: [USER],
        ...change,
      }),
  };

  it("takes each statement as written, and refuses a table or a field it cannot name, by what it is", () => {
    expectTablesChecked(builders, {
      comments: ["from", "to"],
      rows: ["from", "to"],
      sequence: ["table"],
      states: ["from", "to"],
      self: ["from", "to"],
      junction: ["from", "to", "fromJunction", "toJunction"],
      texts: ["to"],
      outside: ["table"],
    });
    for (const run of [
      () => builders.rows({ columns: [{ from: "Title", to: "title" }] }),
      () => builders.rows({ columns: [{ from: "title", to: "a b" }] }),
      () => builders.self({ fromColumn: "a-b" }),
      () => builders.self({ toColumn: "A" }),
      () => builders.junction({ field: "a b" }),
      () => builders.texts({ columns: ["a b"] }),
      () => builders.outside({ columns: ["a b"] }),
    ]) {
      expect(outcome(run)).toBe("invalid_column_name");
    }
  });

  it("writes a text a field into each row, no more and no fewer", () => {
    for (const change of [
      { columns: [] },
      { columns: ["team", "helpers"] },
      { rows: [{ seq: "1", texts: ["Red", "Blue"] }] },
      { rows: [{ seq: "1 or 1=1", texts: ["Red"] }] },
    ]) {
      expect(outcome(() => builders.texts(change))).toBe("invalid_body");
    }
    expect(outcome(() => builders.texts({ rows: [] }))).toBe("ok");
    expect(outcome(() => builders.outside({ columns: [] }))).toBe(
      "invalid_body",
    );
  });

  it("refuses a row's number with anything before or after its digits", () => {
    for (const bad of ["1x", "x1", " 1", "-1", "1".repeat(20)]) {
      for (const [name, key] of [
        ["comments", "after"],
        ["comments", "upto"],
        ["rows", "after"],
        ["sequence", "last"],
        ["states", "after"],
        ["states", "upto"],
        ["self", "after"],
        ["self", "upto"],
        ["junction", "after"],
        ["junction", "upto"],
      ] as Array<[keyof typeof builders, string]>) {
        expect(
          outcome(() => builders[name]({ [key]: bad })),
          `${name}.${key} ${bad}`,
        ).toBe("invalid_body");
      }
    }
  });

  it("refuses a table's id that is not an id, whole", () => {
    for (const bad of [`x${TABLE}`, `${TABLE}x`]) {
      expect(outcome(() => builders.comments({ fromTableId: bad }))).toBe(
        "invalid_body",
      );
      expect(outcome(() => builders.comments({ toTableId: bad }))).toBe(
        "invalid_body",
      );
    }
  });

  it("copies at least one row at a time, and reads states within a page", () => {
    expect(outcome(() => builders.rows({ limit: 1 }))).toBe("ok");
    expect(outcome(() => builders.rows({ limit: 0 }))).toBe("invalid_limit");
    expect(outcome(() => builders.rows({ limit: 2.5 }))).toBe("invalid_limit");
    expect(outcome(() => builders.states({ limit: 1 }))).toBe("ok");
    expect(outcome(() => builders.states({ limit: 1000 }))).toBe("ok");
    expect(outcome(() => builders.states({ limit: 0 }))).toBe("invalid_limit");
    expect(outcome(() => builders.states({ limit: 1001 }))).toBe(
      "invalid_limit",
    );
  });

  it("names the rows a link points at, and binds the range it copies", () => {
    expect(builders.sequence({})).toEqual({
      text: "select tableurdb_set_row_number($1::text, $2::text)",
      values: ["t_b", "10"],
    });
    const self = builders.self({});
    expect(self.text).toContain('set "parent" = t."id"');
    expect(self.text).toContain('on r."id" = s."parent" join');
    expect(self.values).toEqual(["0", "10"]);
    const linked = builders.junction({ self: true });
    expect(linked.text).toContain(
      'join "t_a" r on r."id" = j."right_id" join "t_b" t on t."tableurdb_seq" = r."tableurdb_seq" where',
    );
    // A link to another table points at the same rows: it adds no join.
    expect(builders.junction({}).text).toContain(
      'join "t_b" d on d."tableurdb_seq" = s."tableurdb_seq" where',
    );
  });
});
