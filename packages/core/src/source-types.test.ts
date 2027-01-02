import { describe, expect, it } from "vitest";
import type { FieldType } from "./field-types";
import {
  checkChoices,
  instantDigitsOf,
  mapMysqlType,
  mapOracleType,
  mapPostgresType,
  mapSqlServerType,
  mysqlEnumValues,
  checksFlag,
  withChoices,
  type MappedField,
} from "./source-types";

describe("PostgreSQL types", () => {
  it("maps the types TableurDB reads exactly to their fields", () => {
    expect(mapPostgresType({ type: "numeric(12,2)" })).toEqual({
      fieldType: "number",
      readOnly: false,
    });
    expect(mapPostgresType({ type: "bigint" }).fieldType).toBe("number");
    expect(mapPostgresType({ type: "character varying(80)" }).fieldType).toBe(
      "text",
    );
    expect(mapPostgresType({ type: "text" }).fieldType).toBe("long_text");
    expect(
      mapPostgresType({ type: "timestamp with time zone" }).fieldType,
    ).toBe("datetime");
    expect(
      mapPostgresType({ type: "status", enumValues: ["draft", "paid"] }),
    ).toEqual({
      fieldType: "single_select",
      readOnly: false,
      options: ["draft", "paid"],
    });
  });

  it("shows everything else as read-only text", () => {
    for (const type of [
      "jsonb",
      "integer[]",
      "geometry",
      "xml",
      "interval",
      "bytea",
    ]) {
      expect(mapPostgresType({ type }).readOnly, type).toBe(true);
    }
    expect(mapPostgresType({ type: "text[]", category: "A" })).toEqual({
      fieldType: "long_text",
      readOnly: true,
    });
  });
});

describe("MySQL and MariaDB columns", () => {
  it("maps their types to fields", () => {
    expect(mapMysqlType({ type: "tinyint(1)" }).fieldType).toBe("boolean");
    expect(mapMysqlType({ type: "tinyint(4)" }).fieldType).toBe("number");
    expect(mapMysqlType({ type: "bigint unsigned" }).fieldType).toBe("number");
    expect(mapMysqlType({ type: "decimal(14,2)" }).fieldType).toBe("number");
    expect(mapMysqlType({ type: "varchar(120)" }).fieldType).toBe("text");
    expect(mapMysqlType({ type: "mediumtext" }).fieldType).toBe("long_text");
    expect(mapMysqlType({ type: "datetime(3)" }).fieldType).toBe("datetime");
    expect(mapMysqlType({ type: "timestamp" }).fieldType).toBe("datetime");
    expect(mapMysqlType({ type: "date" }).fieldType).toBe("date");
  });

  it("reads an enumeration's labels, quotes and all", () => {
    expect(mysqlEnumValues("enum('draft','it''s','a,b')")).toEqual([
      "draft",
      "it's",
      "a,b",
    ]);
    expect(mapMysqlType({ type: "enum('draft','sent')" })).toEqual({
      fieldType: "single_select",
      readOnly: false,
      options: ["draft", "sent"],
    });
  });

  it("shows everything else as read-only text", () => {
    for (const type of [
      "json",
      "set('a','b')",
      "time",
      "bit(8)",
      "blob",
      "point",
    ]) {
      expect(mapMysqlType({ type }).readOnly, type).toBe(true);
    }
  });
});

describe("Oracle columns", () => {
  it("maps their types to fields", () => {
    expect(
      mapOracleType({ type: "NUMBER(1)", flagChecked: true }).fieldType,
    ).toBe("boolean");
    expect(mapOracleType({ type: "NUMBER(1)" }).fieldType).toBe("number");
    expect(mapOracleType({ type: "NUMBER(14,2)" }).fieldType).toBe("number");
    expect(mapOracleType({ type: "VARCHAR2(120)" }).fieldType).toBe("text");
    expect(mapOracleType({ type: "CLOB" }).fieldType).toBe("long_text");
    expect(
      mapOracleType({ type: "TIMESTAMP(6) WITH TIME ZONE" }).fieldType,
    ).toBe("datetime");
    expect(mapOracleType({ type: "DATE" }).fieldType).toBe("date");
    expect(mapOracleType({ type: "BOOLEAN" }).fieldType).toBe("boolean");
    expect(mapOracleType({ type: "JSON" }).readOnly).toBe(true);
  });

  it("keeps binaries and intervals read-only", () => {
    expect(mapOracleType({ type: "BLOB" })).toEqual({
      fieldType: "text",
      readOnly: true,
    });
    expect(mapOracleType({ type: "RAW" }).readOnly).toBe(true);
    expect(
      mapOracleType({ type: "INTERVAL DAY(2) TO SECOND(6)" }).readOnly,
    ).toBe(true);
  });
});

describe("SQL Server columns", () => {
  it("maps their types to fields", () => {
    expect(mapSqlServerType({ type: "bit" }).fieldType).toBe("boolean");
    expect(mapSqlServerType({ type: "decimal(14,2)" }).fieldType).toBe(
      "number",
    );
    expect(mapSqlServerType({ type: "money" }).fieldType).toBe("number");
    expect(mapSqlServerType({ type: "nvarchar(120)" }).fieldType).toBe("text");
    expect(mapSqlServerType({ type: "nvarchar(max)" }).fieldType).toBe(
      "long_text",
    );
    expect(mapSqlServerType({ type: "datetime2(3)" }).fieldType).toBe(
      "datetime",
    );
    expect(mapSqlServerType({ type: "datetimeoffset(7)" }).fieldType).toBe(
      "datetime",
    );
    expect(mapSqlServerType({ type: "date" }).fieldType).toBe("date");
  });

  it("shows everything else as read-only text", () => {
    for (const type of [
      "uniqueidentifier",
      "time(7)",
      "varbinary(max)",
      "xml",
      "geography",
      "timestamp",
    ]) {
      expect(mapSqlServerType({ type }).readOnly, type).toBe(true);
    }
  });
});

describe("an Oracle check that keeps a column to 0 and 1", () => {
  it("reads the ways an engine prints it", () => {
    for (const check of [
      '"PAID" IN (0, 1)',
      "paid in (1,0)",
      '("PAID"=0 OR "PAID"=1)',
      '"PAID" BETWEEN 0 AND 1',
    ]) {
      expect(checksFlag(check, "PAID"), check).toBe(true);
    }
  });

  it("refuses any other check", () => {
    for (const check of [
      '"PAID" IN (0, 1, 2)',
      '"OTHER" IN (0, 1)',
      '"PAID" > 0',
      '"PAID" IN (0, 1) OR "OTHER" = 1',
      null,
    ]) {
      expect(checksFlag(check, "PAID"), String(check)).toBe(false);
    }
  });
});

// Each type an engine names, and the field it becomes: one TableurDB
// writes back as it read it, anything else read-only.
const writable = (fieldType: FieldType): MappedField => ({
  fieldType,
  readOnly: false,
});
const readOnly = (fieldType: FieldType): MappedField => ({
  fieldType,
  readOnly: true,
});

describe("every type a PostgreSQL column may have", () => {
  it.each([
    ["smallint", "number"],
    ["integer", "number"],
    ["bigint", "number"],
    ["numeric(12,2)", "number"],
    ["real", "number"],
    ["double precision", "number"],
    ["text", "long_text"],
    ["character varying(80)", "text"],
    ["character(2)", "text"],
    ["citext", "text"],
    ["name", "text"],
    ["uuid", "text"],
    ["boolean", "boolean"],
    ["date", "date"],
    ["timestamp(3) without time zone", "datetime"],
    ["timestamp with time zone", "datetime"],
    [" Integer ", "number"],
  ] as const)("%s is a field of type %s", (type, fieldType) => {
    expect(mapPostgresType({ type })).toEqual(writable(fieldType));
  });

  it("reads JSON as long text and an array of any kind as read-only", () => {
    expect(mapPostgresType({ type: "json" })).toEqual(readOnly("long_text"));
    expect(mapPostgresType({ type: "jsonb" })).toEqual(readOnly("long_text"));
    expect(mapPostgresType({ type: "int2vector", category: "A" })).toEqual(
      readOnly("long_text"),
    );
    expect(mapPostgresType({ type: "integer[]" })).toEqual(
      readOnly("long_text"),
    );
    expect(mapPostgresType({ type: "integer[] " })).toEqual(readOnly("text"));
    expect(mapPostgresType({ type: "text", enumValues: [] })).toEqual(
      writable("long_text"),
    );
  });
});

describe("every type a MySQL or MariaDB column may have", () => {
  it.each([
    ["tinyint", "number"],
    ["smallint(6)", "number"],
    ["mediumint", "number"],
    ["int(11)", "number"],
    ["integer", "number"],
    ["bigint(20) unsigned", "number"],
    ["decimal(14,2)", "number"],
    ["numeric", "number"],
    ["float", "number"],
    ["double", "number"],
    ["real", "number"],
    ["year(4)", "number"],
    ["char(2)", "text"],
    ["varchar(120)", "text"],
    ["tinytext", "long_text"],
    ["text", "long_text"],
    ["mediumtext", "long_text"],
    ["longtext", "long_text"],
    ["date", "date"],
    ["datetime(3)", "datetime"],
    ["timestamp", "datetime"],
    ["tinyint(1)", "boolean"],
    [" TINYINT(1) UNSIGNED ", "boolean"],
    ["tinyint(1)  unsigned", "boolean"],
    ["tinyint(1) zerofill", "number"],
  ] as const)("%s is a field of type %s", (type, fieldType) => {
    expect(mapMysqlType({ type })).toEqual(writable(fieldType));
  });

  it("reads JSON as long text, and what only looks like a known type as text", () => {
    expect(mapMysqlType({ type: "json" })).toEqual(readOnly("long_text"));
    expect(mapMysqlType({ type: "enum()" })).toEqual(readOnly("text"));
    expect(mapMysqlType({ type: "xtinyint(1)" })).toEqual(readOnly("text"));
  });

  it("reads an enumeration only as the whole type, trimmed", () => {
    expect(mysqlEnumValues(" enum('a','b') ")).toEqual(["a", "b"]);
    expect(mysqlEnumValues("ENUM('a')")).toEqual(["a"]);
    expect(mysqlEnumValues("myenum('a')")).toBeUndefined();
    expect(mysqlEnumValues("enum('a')x")).toBeUndefined();
    expect(mysqlEnumValues("enum('a\\'b')")).toEqual(["a'b"]);
  });
});

describe("every type an Oracle column may have", () => {
  it.each([
    ["NUMBER(14,2)", "number"],
    ["FLOAT(126)", "number"],
    ["BINARY_FLOAT", "number"],
    ["BINARY_DOUBLE", "number"],
    ["CHAR(2)", "text"],
    ["NCHAR(2)", "text"],
    ["VARCHAR2(120)", "text"],
    ["NVARCHAR2(120)", "text"],
    ["CLOB", "long_text"],
    ["NCLOB", "long_text"],
    ["DATE", "date"],
    ["TIMESTAMP(6)", "datetime"],
    ["TIMESTAMP(6) WITH TIME ZONE", "datetime"],
    ["TIMESTAMP(6) WITH LOCAL TIME ZONE", "datetime"],
    ["BOOLEAN", "boolean"],
    ["NUMBER(1)", "number"],
    ["NUMBER(10)", "number"],
  ] as const)("%s is a field of type %s", (type, fieldType) => {
    expect(mapOracleType({ type })).toEqual(writable(fieldType));
  });

  it("takes NUMBER(1) as a flag only when a check says so, and only that type", () => {
    expect(mapOracleType({ type: " number(1) ", flagChecked: true })).toEqual(
      writable("boolean"),
    );
    expect(mapOracleType({ type: "NUMBER(10)", flagChecked: true })).toEqual(
      writable("number"),
    );
    expect(mapOracleType({ type: "NUMBER(1)x", flagChecked: true })).toEqual(
      writable("number"),
    );
    expect(mapOracleType({ type: "XNUMBER(1)", flagChecked: true })).toEqual(
      readOnly("text"),
    );
    expect(mapOracleType({ type: "JSON" })).toEqual(readOnly("long_text"));
  });
});

describe("every type a SQL Server column may have", () => {
  it.each([
    ["tinyint", "number"],
    ["smallint", "number"],
    ["int", "number"],
    ["bigint", "number"],
    ["decimal(14,2)", "number"],
    ["numeric(9,0)", "number"],
    ["money", "number"],
    ["smallmoney", "number"],
    ["float", "number"],
    ["real", "number"],
    ["char(2)", "text"],
    ["varchar(120)", "text"],
    ["nchar(2)", "text"],
    ["nvarchar(120)", "text"],
    ["text", "long_text"],
    ["ntext", "long_text"],
    ["bit", "boolean"],
    ["date", "date"],
    ["datetime", "datetime"],
    ["datetime2(3)", "datetime"],
    ["smalldatetime", "datetime"],
    ["datetimeoffset(7)", "datetime"],
    ["varchar(max)", "long_text"],
    [" NVARCHAR(MAX) ", "long_text"],
    ["varchar(max)x", "text"],
  ] as const)("%s is a field of type %s", (type, fieldType) => {
    expect(mapSqlServerType({ type })).toEqual(writable(fieldType));
  });

  it("reads what only ends like a long text as read-only text", () => {
    expect(mapSqlServerType({ type: "xvarchar(max)" })).toEqual(
      readOnly("text"),
    );
  });

  it("keeps seven decimals of a second where the column does", () => {
    for (const type of [
      "datetime",
      "datetime2",
      "datetime2(7)",
      " DATETIMEOFFSET(7) ",
    ]) {
      expect(instantDigitsOf({ type }, "sqlserver"), type).toBe(7);
    }
    for (const type of [
      "datetime2(3)",
      "smalldatetime",
      "xdatetime",
      "xdatetime2",
      "datetime2(7)x",
    ]) {
      expect(instantDigitsOf({ type }, "sqlserver"), type).toBeUndefined();
    }
    expect(instantDigitsOf(undefined, "sqlserver")).toBeUndefined();
    // The same name is another type elsewhere, of six decimals at most.
    expect(instantDigitsOf({ type: "datetime" }, "mysql")).toBeUndefined();
  });
});

describe("the bounds of what a check may list", () => {
  it("reads a check of 4,000 characters at most", () => {
    const check = (length: number) =>
      `status IN ('${"a".repeat(length - "status IN ('')".length)}')`;
    expect(check(4_000)).toHaveLength(4_000);
    expect(checkChoices(check(4_000), "status")).toHaveLength(1);
    expect(checkChoices(check(4_001), "status")).toBeNull();
  });

  it("takes a quote a backslash escapes, and a check that lists nothing as none", () => {
    expect(checkChoices("status = 'it\\'s'", "status")).toEqual(["it's"]);
    expect(checkChoices("status IN ()", "status")).toBeNull();
  });

  it("reads a column whose name a pattern would take as its own syntax", () => {
    expect(checkChoices("([a(b]='x' OR [a(b]='y')", "a(b")).toEqual(["x", "y"]);
  });

  it("reads a flag's check of 200 characters at most, either way round", () => {
    expect(checksFlag('"PAID" = 1 OR "PAID" = 0', "PAID")).toBe(true);
    const padded = (length: number) =>
      `"PAID" IN (0, 1)${" ".repeat(length - '"PAID" IN (0, 1)'.length)}`;
    expect(checksFlag(padded(200), "PAID")).toBe(true);
    expect(checksFlag(padded(201), "PAID")).toBe(false);
  });

  it("makes a select of 1 to 200 choices, of a text or a long text", () => {
    const choices = (count: number) =>
      Array.from({ length: count }, (_, n) => `c${String(n)}`);
    for (const fieldType of ["text", "long_text"] as const) {
      expect(withChoices(readOnly(fieldType), choices(200))).toEqual({
        fieldType: "single_select",
        readOnly: true,
        options: choices(200),
      });
      expect(withChoices(writable(fieldType), choices(201))).toEqual(
        writable(fieldType),
      );
      expect(withChoices(writable(fieldType), [])).toEqual(writable(fieldType));
      expect(withChoices(writable(fieldType), null)).toEqual(
        writable(fieldType),
      );
    }
  });
});
