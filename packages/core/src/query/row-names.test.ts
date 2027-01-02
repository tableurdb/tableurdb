import { describe, expect, it } from "vitest";
import type { EngineTable, ExternalRelation } from "./engine";
import { SqlParams } from "./params";
import { keyHeldSql, neverHeld, rowsNamedSql } from "./row-names";

type Dialect = ExternalRelation["dialect"];

/** A client's table keyed by columns of these types. */
function keyed(dialect: Dialect, ...types: string[]): EngineTable {
  return {
    id: "t",
    storage: "external",
    physicalName: "t",
    external: {
      sourceId: "s",
      dialect,
      schema: "erp",
      name: "t",
      key: types.map((_, index) => `k${String(index)}`),
    },
    columns: types.map((type, index) => ({
      id: String(index),
      name: `f${String(index)}`,
      label: `F${String(index)}`,
      fieldType: "text",
      config: {},
      physical: { name: `k${String(index)}`, type, zone: "UTC" },
    })),
  };
}

function named(table: EngineTable, ids: readonly string[]) {
  const params = new SqlParams();
  const key = (table.external?.key ?? []).map((name) => `r."${name}"`);
  const sql = rowsNamedSql(table, { id: `q."id"`, key }, ids, params);
  return { sql, values: params.values };
}

/** Whether the read asks the key itself, or the id's text alone. */
const byKey = (table: EngineTable, ids: readonly string[]) =>
  named(table, ids).sql.includes(`r."k0"`);

describe("the rows of a client's table that ids name", () => {
  it("asks the key in its own type, and the id's text beside it", () => {
    expect(named(keyed("postgres", "integer"), ["7", "8"])).toEqual({
      sql: `(r."k0" in ($2, $3) and q."id" = any(array(select jsonb_array_elements_text($1::text::jsonb))))`,
      values: ['["7","8"]', "7", "8"],
    });
    expect(named(keyed("mysql", "int unsigned"), ["7"]).sql).toBe(
      `(r."k0" in ($1) and q."id" in ($1))`,
    );
  });

  it("asks bytes by the hexadecimal an id gives of them", () => {
    expect(named(keyed("mysql", "binary(2)"), ["0x9F3C"])).toEqual({
      sql: `(r."k0" in (unhex($2)) and q."id" in ($1))`,
      values: ["0x9F3C", "9F3C"],
    });
    expect(named(keyed("sqlserver", "binary(2)"), ["0x9F3C"])).toEqual({
      sql: `(r."k0" in (convert(varbinary(8000), $1, 1)) and q."id" in ($1))`,
      values: ["0x9F3C"],
    });
    // A text of theirs that no character set may take is asked as an id.
    expect(byKey(keyed("mariadb", "varbinary(9)"), ["é"])).toBe(false);
  });

  it("binds each value once where an engine counts its parameters", () => {
    const { sql, values } = named(keyed("sqlserver", "varchar(9)"), ["a", "b"]);
    expect(sql).toBe(
      `(r."k0" in (cast($1 as varchar(9)), cast($2 as varchar(9))) and q."id" in ($1, $2))`,
    );
    expect(values).toEqual(["a", "b"]);
  });

  it("binds a value once a type where a parameter has only one", () => {
    const { sql, values } = named(
      keyed("postgres", "integer", "varchar(10)", "integer"),
      ['[1, "1", 2]', '[2, "1", 1]'],
    );
    expect(sql).toContain(
      `((r."k0" = $2 and r."k1" = $3 and r."k2" = $4) or (r."k0" = $4 and r."k1" = $3 and r."k2" = $2))`,
    );
    expect(values.slice(1)).toEqual(["1", "1", "2"]);
  });

  it("asks each column of a key of several", () => {
    const { sql, values } = named(keyed("mysql", "int", "varchar(10)"), [
      '[1, "x"]',
      '[2, "y"]',
    ]);
    expect(sql).toBe(
      `(((r."k0" = $3 and r."k1" = $4) or (r."k0" = $5 and r."k1" = $6)) and q."id" in ($1, $2))`,
    );
    expect(values).toEqual(['[1, "x"]', '[2, "y"]', "1", "x", "2", "y"]);
    // Too many of them for one statement: the text alone.
    const many = Array.from({ length: 251 }, (_, at) => `[${String(at)}, "x"]`);
    expect(byKey(keyed("mysql", "int", "varchar(10)"), many)).toBe(false);
    expect(byKey(keyed("mysql", "int", "varchar(10)"), many.slice(1))).toBe(
      true,
    );
  });

  it.each<[Dialect, string, string]>([
    ["postgres", "integer", "-2147483647"],
    ["postgres", "bigint", "9223372036854775807"],
    ["postgres", "uuid", "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"],
    ["postgres", "numeric(10,0)", "9999999999"],
    ["postgres", "character varying(8)", "é'x"],
    ["mysql", "varchar(9)", "it's 1%"],
    ["mariadb", "bigint(20) unsigned", "12"],
    ["sqlserver", "tinyint", "0"],
    ["sqlserver", "uniqueidentifier", "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11"],
    ["sqlserver", "nvarchar(max)", "Ω"],
    ["oracle", "number", "31"],
    ["oracle", "number(12,2)", "1234567890"],
    ["oracle", "varchar2(4)", "A-12"],
  ])("%s: a %s can hold %s", (dialect, type, id) => {
    expect(byKey(keyed(dialect, type), [id])).toBe(true);
  });

  it.each<[Dialect, string, string]>([
    // Refused or rounded by a cast, or written otherwise than an id is.
    ["postgres", "integer", "2147483648"],
    ["postgres", "integer", "abc"],
    ["postgres", "integer", "07"],
    ["postgres", "integer", " 7"],
    ["postgres", "integer", "-0"],
    ["postgres", "bigint", "9223372036854775808"],
    ["postgres", "uuid", "a0eebc99"],
    ["postgres", "numeric", "1.50"],
    ["postgres", "date", "2026-01-02"],
    ["postgres", "constructor", "1"],
    ["postgres", "timestamp(3) without time zone", "2026-01-02 03:04:05"],
    ["sqlserver", "tinyint", "-5"],
    ["sqlserver", "decimal(10,2)", "123456789"],
    ["oracle", "number(4)", "12345"],
    // Out of a column's character set, or longer than it in bytes.
    ["mysql", "varchar(9)", "\u{1f600}"],
    ["mariadb", "varchar(9)", "Ω"],
    ["oracle", "varchar2(4)", "éàü"],
    ["oracle", "varchar2(4)", "ABCDE"],
  ])("%s: a %s is not asked for %s", (dialect, type, id) => {
    expect(byKey(keyed(dialect, type), [id])).toBe(false);
    // One of them is enough: the others are read by their text too.
    expect(byKey(keyed(dialect, type), ["1", id])).toBe(false);
  });

  it("asks the text alone of an id no key can have, a copy and a view", () => {
    const pair = keyed("postgres", "integer", "integer");
    for (const id of ["7", "[1]", "[1,2,3]", "[1,null]", "{", '["a",2]']) {
      expect(byKey(pair, [id]), id).toBe(false);
    }
    const table = keyed("postgres", "integer");
    const { external } = table;
    if (!external) throw new Error("external table expected");
    expect(
      byKey({ ...table, external: { ...external, synced: true } }, ["7"]),
    ).toBe(false);
    expect(byKey({ ...table, external: { ...external, key: [] } }, ["7"])).toBe(
      false,
    );
    expect(named(table, []).sql).not.toContain(`r."k0"`);
  });
});

describe("a text asked for as a row's name", () => {
  it.each([
    ["integer", "abc"],
    ["bigint unsigned", "1.5"],
    ["int", ""],
    ["numeric(10,2)", "12,5"],
    ["uuid", "7"],
    ["uniqueidentifier", "a0eebc99"],
  ])("names no row whose key is a %s: %j", (type, value) => {
    expect(neverHeld(type, value)).toBe(true);
  });

  it.each([
    ["integer", "-7"],
    // Longer than the type holds now: the column may have been a wider one.
    ["smallint", "70000"],
    ["numeric(10,2)", "12.50"],
    ["numeric", "NaN"],
    ["uuid", "A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11"],
    ["text", ""],
    ["date", "yesterday"],
    [null, "abc"],
  ])("may name one whose key is a %s: %j", (type, value) => {
    expect(neverHeld(type, value)).toBe(false);
  });
});

describe("a foreign key that holds one of some keys", () => {
  const table = keyed("sqlserver", "int");

  it("is compared in its own type", () => {
    const params = new SqlParams();
    expect(keyHeldSql(table, "k0", `q."l"`, ["7", "8"], params)).toBe(
      `q."l" in (cast($1 as int), cast($2 as int))`,
    );
    expect(params.values).toEqual(["7", "8"]);
  });

  it("is left out where it cannot hold them, or is not known", () => {
    const params = new SqlParams();
    expect(keyHeldSql(table, "k0", `q."l"`, ["7", "x"], params)).toBeNull();
    expect(keyHeldSql(table, "k0", `q."l"`, [], params)).toBeNull();
    expect(keyHeldSql(table, "gone", `q."l"`, ["7"], params)).toBeNull();
    expect(params.values).toEqual([]);
  });
});
