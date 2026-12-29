import { AppError } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { pressInTurn, PRESSING_MS } from "./button-rows.js";

const ran = { status: "success" as const };

describe("a button pressed on several rows", () => {
  it("answers for the rows it had time for, and one at least", async () => {
    let at = 0;
    const slow = (rowId: string) => {
      at += PRESSING_MS / 2;
      return Promise.resolve(
        rowId === "b" ? [{ status: "running" as const }] : [ran],
      );
    };
    expect(await pressInTurn(["a", "b", "c", "d"], slow, () => at)).toEqual({
      rows: [
        { rowId: "a", status: "success" },
        { rowId: "b", status: "running" },
      ],
      paced: false,
    });
    const slower = () => {
      at += PRESSING_MS * 3;
      return Promise.resolve([ran]);
    };
    const late = await pressInTurn(["a", "b"], slower, () => at);
    expect(late.rows).toHaveLength(1);
  });

  it("says a row failed as soon as one of its automations did not run", async () => {
    for (const status of ["failed", "skipped"] as const) {
      const results = [ran, { status, error: "No row" }];
      const { rows } = await pressInTurn(["a"], () => Promise.resolve(results));
      expect(rows).toEqual([{ rowId: "a", status: "failed", error: "No row" }]);
    }
  });

  it("counts the actions passed over on a row that ran, and none on another", async () => {
    const press = (rowId: string) =>
      Promise.resolve(
        rowId === "a"
          ? [{ ...ran, passed: 2 }, ran, { ...ran, passed: 1 }]
          : [ran],
      );
    expect((await pressInTurn(["a", "b"], press)).rows).toEqual([
      { rowId: "a", status: "success", passed: 3 },
      { rowId: "b", status: "success" },
    ]);
  });

  it("stops at the row this minute has no place for, and does not answer for it", async () => {
    const press = (rowId: string) =>
      Promise.resolve([
        rowId === "a" ? ran : { status: "paced" as const, error: "Rate limit" },
      ]);
    expect(await pressInTurn(["a", "b", "c"], press)).toEqual({
      rows: [{ rowId: "a", status: "success" }],
      paced: true,
    });
    expect(await pressInTurn(["b", "c"], press)).toEqual({
      rows: [],
      paced: true,
    });
  });

  it("leaves a row it does not act on, and stops at a refusal of them all", async () => {
    const refused =
      (codes: Record<string, "button_inactive" | "button_unused">) =>
      (rowId: string) => {
        const code = codes[rowId];
        return code
          ? Promise.reject(new AppError(code))
          : Promise.resolve([ran]);
      };
    expect(
      await pressInTurn(
        ["a", "b", "c", "d"],
        refused({ a: "button_inactive", c: "button_unused" }),
      ),
    ).toEqual({
      rows: [
        { rowId: "a", status: "left" },
        { rowId: "b", status: "success" },
      ],
      paced: false,
    });
    // Asked for the rest, it is refused by its own name.
    await expect(
      pressInTurn(["c", "d"], refused({ c: "button_unused" })),
    ).rejects.toMatchObject({ code: "button_unused" });
  });
});
