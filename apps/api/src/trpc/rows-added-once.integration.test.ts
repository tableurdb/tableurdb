/**
 * Rows a page adds under a name it gave the addition: asked for again, its
 * answer lost, they are the ones already there (ADR 0247).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

describe("rows a page adds, asked for twice", () => {
  let world: BaseWorld;
  let tableId = "";
  const rows = [{ name: "Walls" }, { name: "Roof" }];
  const count = async () =>
    (await world.owner.call().rows.read({ tableId, limit: 100 })).rows.length;

  beforeAll(async () => {
    world = await baseWorld("added_once", "Plans");
    tableId = (
      await world.owner.call().catalog.createTable({
        baseId: world.baseId,
        name: "Plan",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  it("gives the rows of the first time, wherever they are asked for", async () => {
    const owner = world.owner.call().rows;
    const attempt = randomUUID();
    const first = await owner.insertMany({ tableId, rows, attempt });
    expect(first.ids).toHaveLength(2);
    const again = await owner.insertMany({
      tableId,
      rows,
      attempt,
      place: { before: first.ids[0] ?? "" },
    });
    expect(again.ids).toEqual(first.ids);
    expect(await count()).toBe(2);
  });

  it("adds as many as it is asked for otherwise", async () => {
    const owner = world.owner.call().rows;
    await owner.insertMany({ tableId, rows, attempt: randomUUID() });
    await owner.insertMany({ tableId, rows });
    expect(await count()).toBe(6);
  });

  it("refuses other rows under the same name, and a name that is none", async () => {
    const owner = world.owner.call().rows;
    const attempt = randomUUID();
    await owner.insertMany({ tableId, rows, attempt });
    const others = [{ name: "Doors" }];
    expect(
      await errorCode(owner.insertMany({ tableId, rows: others, attempt })),
    ).toBe("idempotency_key_reused");
    expect(
      await errorCode(
        owner.insertMany({ tableId, rows: others, attempt: "once" }),
      ),
    ).toBe("BAD_REQUEST");
    expect(await count()).toBe(8);
  });
});
