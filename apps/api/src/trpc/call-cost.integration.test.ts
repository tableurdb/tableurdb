/**
 * What one call sends the database besides its own work, against a real
 * one: who calls is read once, their second factors with them, a table
 * its guard read is not read again and asks for relations only where it
 * has links, a page that ends short of its limit is its own count, and a
 * read's transaction opens with its time limit. Each statement is a
 * round trip, which a database across a network pays for.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { statementsOf } from "../sent-statements.test-helpers.js";
import { baseWorld, type BaseWorld } from "./base-world.test-helpers.js";

const reading = (table: string) => (text: string) =>
  new RegExp(`from "${table}"`).test(text);

/** A statement that opens a transaction, alone or with what follows it. */
const beginning = (text: string) => /^begin\b/i.test(text.trim());

describe("what a call costs", () => {
  let world: BaseWorld;
  let tableId = "";
  let rowId = "";

  beforeAll(async () => {
    world = await baseWorld("call_cost", "Ledger");
    tableId = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Entries",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    const { ids } = await world.owner.call().rows.insertMany({
      tableId,
      rows: Array.from({ length: 30 }, (_, index) => ({
        title: `entry ${String(index)}`,
      })),
    });
    rowId = ids[0] ?? "";
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("reads who calls once, and a table its guard read once", async () => {
    const read = await statementsOf(() =>
      world.viewer.call().rows.read({ tableId, limit: 100, withTotal: true }),
    );
    expect(read.filter(reading("sessions"))).toHaveLength(1);
    expect(read.filter(reading("data_tables"))).toHaveLength(1);
    const current = await statementsOf(() =>
      world.viewer.call().session.current(),
    );
    expect(current.filter(reading("sessions"))).toHaveLength(1);
    // A write's guard reads its table too, and what it writes with takes it.
    const written = await statementsOf(() =>
      world.owner.call().rows.updateMany({
        tableId,
        updates: [{ rowId, values: { title: "entry, corrected" } }],
      }),
    );
    expect(written.filter(reading("sessions"))).toHaveLength(1);
    expect(written.filter(reading("data_tables"))).toHaveLength(1);
  });

  it("reads a caller's second factors with who calls, and not again", async () => {
    // The policy's gate, and what the session says of its factors, each
    // asked the account's factors again: three statements a session.
    const naming = (text: string) => /totp_secrets/.test(text);
    for (const call of [
      () =>
        world.viewer.call().rows.read({ tableId, limit: 100, withTotal: true }),
      () => world.viewer.call().session.current(),
      () => world.owner.call().admin.siem.get(),
    ]) {
      const sent = await statementsOf(call);
      expect(sent.filter(naming)).toHaveLength(1);
      expect(sent.filter(naming).filter(reading("sessions"))).toHaveLength(1);
    }
    const { token } = await world.owner.call().auth.createToken({
      name: "Script",
    });
    const byToken = await statementsOf(() =>
      world.owner
        .call({ authorization: `Bearer ${token}` })
        .rows.read({ tableId, limit: 100, withTotal: true }),
    );
    expect(byToken.filter(naming)).toHaveLength(1);
    expect(
      byToken.filter(naming).filter(reading("delegated_accesses")),
    ).toHaveLength(1);
  });

  it("asks for a table's relations only where it has a link", async () => {
    const plain = await statementsOf(() =>
      world.viewer.call().rows.read({ tableId, limit: 100, withTotal: true }),
    );
    expect(plain.filter(reading("relations"))).toEqual([]);
    const linkedId = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Notes",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      })
    ).id;
    await world.owner.call().catalog.addRelation({
      tableId: linkedId,
      name: "entry",
      label: "Entry",
      kind: "one_to_many",
      targetTableId: tableId,
      twoWay: false,
    });
    const linked = await statementsOf(() =>
      world.viewer
        .call()
        .rows.read({ tableId: linkedId, limit: 100, withTotal: true }),
    );
    expect(linked.filter(reading("relations")).length).toBeGreaterThan(0);
  });

  it("counts a page that ends short of its limit by its rows", async () => {
    let answer: unknown;
    const short = await statementsOf(async () => {
      answer = await world.viewer
        .call()
        .rows.read({ tableId, limit: 100, withTotal: true });
    });
    expect(answer).toMatchObject({ total: 30, totalEstimated: false });
    expect(short.filter((text) => /count\(\*\)/.test(text))).toEqual([]);
    // A full page leaves rows after it, which only a count tells: in the
    // page's own transaction, where nothing follows it, so with no second
    // begin and no savepoint.
    const full = await statementsOf(async () => {
      answer = await world.viewer
        .call()
        .rows.read({ tableId, limit: 10, withTotal: true });
    });
    expect(answer).toMatchObject({ total: 30, totalEstimated: false });
    expect(full.filter((text) => /count\(\*\)/.test(text))).toHaveLength(1);
    expect(full.filter(beginning)).toHaveLength(1);
    expect(full.filter((text) => /savepoint/i.test(text))).toEqual([]);
  });

  it("opens a read's transaction with its time limit, in one message", async () => {
    const read = await statementsOf(() =>
      world.viewer.call().rows.read({ tableId, limit: 100, withTotal: true }),
    );
    expect(read.filter(beginning)).toEqual([
      "begin; set local statement_timeout = '15s'",
    ]);
    expect(read.filter((text) => /^set local/i.test(text.trim()))).toEqual([]);
    expect(read.filter((text) => /^commit$/i.test(text.trim()))).toHaveLength(
      1,
    );
  });
});
