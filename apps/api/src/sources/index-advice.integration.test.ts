/**
 * The indexes of a client's PostgreSQL as its source reads them: which find
 * a row by a key, and that the one advised is taken once it is made.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { indexAdvice } from "./index-advice.js";
import { introspectPostgres } from "./postgres-schema.js";

describe("the indexes of a client's PostgreSQL", () => {
  const suffix = randomBytes(4).toString("hex");
  const database = `indexes_${suffix}`;
  const reader = `indexes_reader_${suffix}`;
  const server = new URL(inject("adminUrl"));
  let dba: pg.Client | undefined;
  let client: pg.Client | undefined;

  beforeAll(async () => {
    dba = new pg.Client({ connectionString: server.href });
    await dba.connect();
    await dba.query(`create role ${reader} login password 'readerpass'`);
    await dba.query(`create database ${database}`);
    client = new pg.Client({
      connectionString: Object.assign(new URL(server), {
        pathname: `/${database}`,
      }).href,
    });
    await client.connect();
  }, 60_000);

  afterAll(async () => {
    await client?.end();
    await dba?.query(`drop database if exists ${database} with (force)`);
    await dba?.query(`drop role if exists ${reader}`);
    await dba?.end();
  });

  async function read(name: string) {
    const { tables } = await introspectPostgres(
      {
        engine: "postgres",
        host: server.hostname,
        port: Number(server.port),
        database,
        username: reader,
        password: "readerpass",
        tlsCa: null,
        allowPlaintext: true,
        queryTimeoutMs: 15_000,
      },
      { allowPlaintext: true },
      { only: [{ schema: "public", name }] },
    );
    const [table] = tables;
    if (!table) throw new Error("no table");
    return {
      indexes: table.indexes.map((index) => index.join()).sort(),
      advice: indexAdvice(
        "postgres",
        { ...table, estimatedRows: null },
        { linked: () => true },
      ),
    };
  }

  it("takes those that find a row by a key, and no other", async () => {
    await client?.query(`
      create table owners (id int primary key);
      create table "Holds ""x""" (
        id int primary key, a int references owners, b int, c int, "D e" int,
        f int, g text, h int[]
      );
      create index on "Holds ""x""" (b, c) include (f);
      create index on "Holds ""x""" (c, b) where c is not null;
      create index on "Holds ""x""" ("D e") where "D e" is not null;
      create index on "Holds ""x""" (f) where b is not null;
      create index on "Holds ""x""" (f) where f > 3;
      create index unfinished on "Holds ""x""" (f);
      -- What a build given up half way leaves behind.
      update pg_index set indisvalid = false
        where indexrelid = 'unfinished'::regclass;
      create index on "Holds ""x""" (lower(g), a);
      create index on "Holds ""x""" using hash (g);
      create index on "Holds ""x""" using gin (h);
      grant select on "Holds ""x""" to ${reader};
    `);
    const before = await read(`Holds "x"`);
    expect(before.indexes).toEqual([",a", "D e", "b,c", "c,b", "g", "id"]);
    expect(before.advice.map((one) => one.columns)).toEqual([["a"]]);
    await client?.query(before.advice[0]?.statement ?? "");
    const after = await read(`Holds "x"`);
    expect(after.indexes).toContain("a");
    expect(after.advice).toEqual([]);
  });

  it("advises what a table cut into partitions takes", async () => {
    await client?.query(`
      create table sites (id int primary key);
      create table readings (at date not null, site_id int references sites)
        partition by range (at);
      create table readings_2026 partition of readings
        for values from ('2026-01-01') to ('2027-01-01');
      grant select on readings to ${reader};
    `);
    const { advice } = await read("readings");
    expect(advice).toHaveLength(1);
    await client?.query(advice[0]?.statement ?? "");
    expect((await read("readings")).advice).toEqual([]);
  });
});
