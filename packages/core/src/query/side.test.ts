import { describe, expect, it } from "vitest";
import type { DialectName } from "./dialect";
import type { EngineColumn, EngineTable } from "./engine";
import {
  buildFormerKeys,
  buildSideColumn,
  buildSideCopy,
  buildSideDelete,
  buildSideEnsure,
  buildSideLock,
  buildSideTable,
  buildSideUpsert,
  type StoredColumn,
} from "./external-write";
import { sideColumnType } from "./field-sql";
import { readTableSql } from "./storage";

function column(
  name: string,
  fieldType: EngineColumn["fieldType"],
  type: string,
  side = false,
): StoredColumn {
  return {
    id: name,
    name,
    label: name,
    fieldType,
    config: {},
    physical: { name, type, zone: "UTC", ...(side ? { side: true } : {}) },
  };
}

function table(dialect: DialectName, columns: StoredColumn[]): EngineTable {
  return {
    id: "t",
    storage: "external",
    physicalName: "x_t",
    external: {
      sourceId: "s",
      dialect,
      schema: "erp",
      name: "customers",
      key: ["id"],
      side: { schema: "tableurdb_side", name: "tableurdb_t_1" },
    },
    columns,
  };
}

const id = column("id", "number", "int");
const name = column("name", "text", "varchar(100)");
const status = column(
  "tableurdb_status",
  "single_select",
  "varchar(200)",
  true,
);

describe("side tables", () => {
  it("reads the client's table joined to its side table", () => {
    expect(readTableSql(table("postgres", [id, name, status]))).toBe(
      `(select t."id", t."name", s."tableurdb_status" from "erp"."customers" t left join "tableurdb_side"."tableurdb_t_1" s on s."id" = t."id")`,
    );
    // Without a side field, the client's table alone.
    expect(readTableSql(table("postgres", [id, name]))).toBe(
      `"erp"."customers"`,
    );
  });

  it("creates the side table keyed like the client's, then a column", () => {
    const pg = table("postgres", [id, name]);
    expect(buildSideTable(pg).text).toBe(
      `create table "tableurdb_side"."tableurdb_t_1" ("id" int not null, primary key ("id"))`,
    );
    expect(buildSideColumn(pg, "tableurdb_status", "single_select").text).toBe(
      `alter table "tableurdb_side"."tableurdb_t_1" add column "tableurdb_status" text null`,
    );
    expect(
      buildSideColumn(table("sqlserver", [id]), "tableurdb_n", "number").text,
    ).toBe(
      `alter table "tableurdb_side"."tableurdb_t_1" add "tableurdb_n" decimal(38,10) null`,
    );
    expect(sideColumnType("mysql", "datetime")).toBe("datetime(6)");
  });

  it("writes a row's side values, adding its side row if it has none", () => {
    const values = [{ column: status, value: "Actif" }];
    expect(
      buildSideUpsert(table("postgres", [id, status]), "7", values),
    ).toEqual({
      text: `insert into "tableurdb_side"."tableurdb_t_1" ("id", "tableurdb_status") values ($1, $2) on conflict ("id") do update set "tableurdb_status" = excluded."tableurdb_status"`,
      values: ["7", "Actif"],
    });
    expect(
      buildSideUpsert(table("mariadb", [id, status]), "7", values).text,
    ).toBe(
      `insert into "tableurdb_side"."tableurdb_t_1" ("id", "tableurdb_status") values ($1, $2) on duplicate key update "tableurdb_status" = values("tableurdb_status")`,
    );
    expect(
      buildSideUpsert(table("sqlserver", [id, status]), "7", values).text,
    ).toBe(
      `update "tableurdb_side"."tableurdb_t_1" set "tableurdb_status" = $2 where "id" = cast($1 as int); if @@rowcount = 0 insert into "tableurdb_side"."tableurdb_t_1" ("id", "tableurdb_status") values (cast($1 as int), $2)`,
    );
  });

  it("writes side email, url, phone, and rating", () => {
    const mail = column("tableurdb_mail", "email", "text", true);
    const site = column("tableurdb_url", "url", "text", true);
    const phone = column("tableurdb_phone", "phone", "text", true);
    const rate = column("tableurdb_rate", "rating", "integer", true);
    expect(
      buildSideUpsert(table("postgres", [id, mail, site, phone, rate]), "7", [
        { column: mail, value: "a@example.org" },
        { column: site, value: "https://example.com" },
        { column: phone, value: "+331" },
        { column: rate, value: 4 },
      ]),
    ).toEqual({
      text: `insert into "tableurdb_side"."tableurdb_t_1" ("id", "tableurdb_mail", "tableurdb_url", "tableurdb_phone", "tableurdb_rate") values ($1, $2, $3, $4, $5) on conflict ("id") do update set "tableurdb_mail" = excluded."tableurdb_mail", "tableurdb_url" = excluded."tableurdb_url", "tableurdb_phone" = excluded."tableurdb_phone", "tableurdb_rate" = excluded."tableurdb_rate"`,
      values: ["7", "a@example.org", "https://example.com", "+331", "4"],
    });
    const myRate = column("tableurdb_rate", "rating", "int", true);
    expect(
      buildSideUpsert(table("mysql", [id, mail, myRate]), "7", [
        { column: mail, value: "a@example.org" },
        { column: myRate, value: 3 },
      ]).values,
    ).toEqual(["7", "a@example.org", "3"]);
    expect(() =>
      buildSideUpsert(table("postgres", [id, mail]), "7", [
        { column: mail, value: 1 },
      ]),
    ).toThrow(/Invalid cell/);
  });

  it("writes a row's side values on Oracle by a merge", () => {
    expect(
      buildSideUpsert(table("oracle", [id, status]), "7", [
        { column: status, value: "Actif" },
      ]),
    ).toEqual({
      text: `merge into "tableurdb_side"."tableurdb_t_1" t using (select cast($1 as int) as "id", $2 as "tableurdb_status" from dual) src on (t."id" = src."id") when matched then update set t."tableurdb_status" = src."tableurdb_status" when not matched then insert ("id", "tableurdb_status") values (src."id", src."tableurdb_status")`,
      values: ["7", "Actif"],
    });
  });

  it("refuses a side write that sets nothing, or on a table without a side table", () => {
    expect(() =>
      buildSideUpsert(table("postgres", [id, status]), "7", []),
    ).toThrow(expect.objectContaining({ code: "no_columns" }));
    const { side: _side, ...bare } = table("postgres", [id, status])
      .external ?? {
      sourceId: "s",
      dialect: "postgres" as const,
      schema: "erp",
      name: "customers",
      key: ["id"],
    };
    expect(() =>
      buildSideUpsert(
        { ...table("postgres", [id, status]), external: bare },
        "7",
        [{ column: status, value: "Actif" }],
      ),
    ).toThrow(expect.objectContaining({ code: "internal_error" }));
  });

  it("adds Oracle's empty side rows in one block, each where it is missing", () => {
    expect(buildSideEnsure(table("oracle", [id]), ["1", "2"])).toEqual({
      text: `begin insert into "tableurdb_side"."tableurdb_t_1" ("id") select cast($2 as int) from dual where not exists (select 1 from "tableurdb_side"."tableurdb_t_1" where "id" = cast($1 as int)); insert into "tableurdb_side"."tableurdb_t_1" ("id") select cast($4 as int) from dual where not exists (select 1 from "tableurdb_side"."tableurdb_t_1" where "id" = cast($3 as int)); end;`,
      values: ["1", "1", "2", "2"],
    });
  });

  it("keys a side row by every key column of its client's row", () => {
    const a = column("a", "number", "int");
    const b = column("b", "text", "varchar(8)");
    const keyed = (dialect: DialectName): EngineTable => {
      const base = table(dialect, [a, b, status]);
      if (!base.external) throw new Error("external");
      return { ...base, external: { ...base.external, key: ["a", "b"] } };
    };
    const values = [{ column: status, value: "Actif" }];
    expect(buildSideTable(keyed("postgres")).text).toBe(
      `create table "tableurdb_side"."tableurdb_t_1" ("a" int not null, "b" varchar(8) not null, primary key ("a", "b"))`,
    );
    expect(buildSideUpsert(keyed("postgres"), '[1, "X"]', values)).toEqual({
      text: `insert into "tableurdb_side"."tableurdb_t_1" ("a", "b", "tableurdb_status") values ($1, $2, $3) on conflict ("a", "b") do update set "tableurdb_status" = excluded."tableurdb_status"`,
      values: ["1", "X", "Actif"],
    });
    expect(
      buildSideUpsert(keyed("sqlserver"), '{"k0": 1, "k1": "X"}', values).text,
    ).toBe(
      `update "tableurdb_side"."tableurdb_t_1" set "tableurdb_status" = $3 where "a" = cast($1 as int) and "b" = cast($2 as varchar(8)); if @@rowcount = 0 insert into "tableurdb_side"."tableurdb_t_1" ("a", "b", "tableurdb_status") values (cast($1 as int), cast($2 as varchar(8)), $3)`,
    );
    expect(buildSideUpsert(keyed("oracle"), '[1, "X"]', values).text).toBe(
      `merge into "tableurdb_side"."tableurdb_t_1" t using (select cast($1 as int) as "a", cast($2 as varchar(8)) as "b", $3 as "tableurdb_status" from dual) src on (t."a" = src."a" and t."b" = src."b") when matched then update set t."tableurdb_status" = src."tableurdb_status" when not matched then insert ("a", "b", "tableurdb_status") values (src."a", src."b", src."tableurdb_status")`,
    );
    expect(buildSideEnsure(keyed("mysql"), ['[1, "X"]'])).toEqual({
      text: `insert ignore into "tableurdb_side"."tableurdb_t_1" ("a", "b") values ($1, $2)`,
      values: ["1", "X"],
    });
    expect(buildSideEnsure(keyed("oracle"), ['[1, "X"]'])?.text).toBe(
      `begin insert into "tableurdb_side"."tableurdb_t_1" ("a", "b") select cast($3 as int), cast($4 as varchar(8)) from dual where not exists (select 1 from "tableurdb_side"."tableurdb_t_1" where "a" = cast($1 as int) and "b" = cast($2 as varchar(8))); end;`,
    );
  });

  it("locks side rows, adding empty ones where the engine needs a row to lock", () => {
    expect(buildSideEnsure(table("postgres", [id]), ["1", "2"])).toEqual({
      text: `insert into "tableurdb_side"."tableurdb_t_1" ("id") values ($1), ($2) on conflict do nothing`,
      values: ["1", "2"],
    });
    expect(buildSideEnsure(table("mysql", [id]), ["1"])?.text).toBe(
      `insert ignore into "tableurdb_side"."tableurdb_t_1" ("id") values ($1)`,
    );
    expect(buildSideEnsure(table("sqlserver", [id]), ["1"])).toBeNull();
    expect(buildSideLock(table("sqlserver", [id]), ["1"]).text).toBe(
      `select 1 as "locked" from "tableurdb_side"."tableurdb_t_1" with (updlock, holdlock, rowlock) where "id" in (cast($1 as int))`,
    );
    expect(buildSideDelete(table("postgres", [id]), ["1"]).text).toBe(
      `delete from "tableurdb_side"."tableurdb_t_1" where "id" in ($1)`,
    );
  });

  it("reads rows by the key they had and by the one they have", () => {
    const num = column("num", "number", "int");
    const keyed = (dialect: DialectName, key: string[], side: string) => {
      const made = table(dialect, [id, num, name]);
      if (!made.external) throw new Error("no external table");
      return {
        ...made,
        external: {
          ...made.external,
          key,
          side: { schema: "tableurdb_side", name: side },
        },
      };
    };
    const before = keyed("postgres", ["id"], "tableurdb_t_1");
    const now = keyed("postgres", ["num"], "tableurdb_t_1_2");
    expect(buildFormerKeys(before, now, ["1", "2"])).toEqual({
      text: `select ("id")::text as "former", ("num")::text as "row_id" from "erp"."customers" where "id" in ($1, $2)`,
      values: ["1", "2"],
    });
    // By the text of their ids, one that the key's type cannot hold fails
    // on no engine.
    expect(buildFormerKeys(before, now, ["1", "x"], true)).toEqual({
      text: `select ("id")::text as "former", ("num")::text as "row_id" from "erp"."customers" where ("id")::text = any(array(select jsonb_array_elements_text($1::text::jsonb)))`,
      values: [`["1","x"]`],
    });
    expect(buildSideCopy(before, now, ["tableurdb_status"])).toEqual({
      text: `insert into "tableurdb_side"."tableurdb_t_1_2" ("num", "tableurdb_status") select t."num", s."tableurdb_status" from "tableurdb_side"."tableurdb_t_1" s join "erp"."customers" t on t."id" = s."id"`,
      values: [],
    });
    const back = keyed("sqlserver", ["id"], "tableurdb_t_1_3");
    const several = keyed("sqlserver", ["num", "id"], "tableurdb_t_1_2");
    expect(buildSideCopy(several, back, []).text).toBe(
      `insert into "tableurdb_side"."tableurdb_t_1_3" ("id") select t."id" from "tableurdb_side"."tableurdb_t_1_2" s join "erp"."customers" t on t."num" = s."num" and t."id" = s."id"`,
    );
  });
});
