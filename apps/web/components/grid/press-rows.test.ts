import type { FilterEvalContext } from "@tableurdb/core";
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it } from "vitest";
import type { CatalogColumn, RowItem } from "../../lib/types";
import {
  NONE_PRESSED,
  pressableButtons,
  pressEach,
  rowsActedOn,
  withPressed,
} from "./press-rows";

const reading: FilterEvalContext = {
  kinds: new Map([["state", "text"]]),
  timeZone: "UTC",
  weekStart: undefined,
  now: new Date("2026-03-04T10:00:00Z"),
};
const table = { reading, columns: [] };

const button = (name: string, action: "run_automation" | "open_url") =>
  ({
    name,
    fieldType: "button",
    config: { button: { label: name, action } },
  }) as unknown as CatalogColumn;

const row = (id: string, state: string) =>
  ({ id, state }) as unknown as RowItem;

describe("the buttons pressed on several rows", () => {
  const columns = [
    { name: "title", fieldType: "text", config: {} } as CatalogColumn,
    button("Approve", "run_automation"),
    button("Look up", "open_url"),
  ];

  it("are those that run automations, for who may run them", () => {
    const names = pressableButtons(columns, "editor").map(
      ({ column }) => column.name,
    );
    expect(names).toEqual(["Approve"]);
    expect(pressableButtons(columns, "viewer")).toEqual([]);
  });

  it("act on the rows that meet their condition", () => {
    const rows = [row("a", "ready"), row("b", "draft"), row("c", "ready")];
    const when = (column: string) => ({
      conjunction: "and" as const,
      conditions: [{ column, op: "is" as const, value: "ready" }],
    });
    expect(rowsActedOn(rows, when("state"), table)).toEqual({
      rowIds: ["a", "c"],
      unmet: 1,
      unread: false,
    });
    expect(rowsActedOn(rows, undefined, table).rowIds).toEqual(["a", "b", "c"]);
    expect(rowsActedOn(rows, when("gone"), table)).toEqual({
      rowIds: [],
      unmet: 0,
      unread: true,
    });
  });
});

describe("pressEach", () => {
  const rowIds = ["a", "b", "c", "d", "e"];
  const answer = (ids: readonly string[], paced = false) => ({
    rows: ids.map((rowId) => ({ rowId, status: "success" as const })),
    paced,
  });
  /** The usual page: nobody stops it, and a pause takes no time. */
  const page = {
    atOnce: 2,
    onStep: () => undefined,
    stopped: () => false,
    pause: () => Promise.resolve(),
  };

  it("asks again for the rows the server had no time for", async () => {
    const asked: string[][] = [];
    const steps: number[] = [];
    const { tally, refused } = await pressEach(rowIds, {
      ...page,
      atOnce: 3,
      press: (some) => {
        asked.push(some);
        // Two at most in the time of a request.
        return Promise.resolve(answer(some.slice(0, 2)));
      },
      onStep: ({ done }) => steps.push(done),
    });
    expect(asked).toEqual([["a", "b", "c"], ["c", "d", "e"], ["e"]]);
    expect(steps).toEqual([2, 4, 5]);
    expect(tally).toEqual({ ...NONE_PRESSED, done: 5, ran: 5 });
    expect(refused).toBeNull();
  });

  it("stops between two requests, and when none is answered for", async () => {
    let stopped = false;
    const { tally } = await pressEach(rowIds, {
      ...page,
      press: (some) => {
        stopped = true;
        return Promise.resolve(answer(some));
      },
      stopped: () => stopped,
    });
    expect(tally.done).toBe(2);
    const none = await pressEach(rowIds, {
      ...page,
      press: () => Promise.resolve(answer([])),
    });
    expect(none).toEqual({ tally: NONE_PRESSED, refused: null });
  });

  it("waits for the next minute once this one is full, and stops while it waits", async () => {
    const full = [answer(["a"], true), answer([], true)];
    const steps: Array<[number, boolean]> = [];
    let waited = 0;
    const { tally } = await pressEach(rowIds, {
      ...page,
      atOnce: 5,
      press: (some) => Promise.resolve(full.shift() ?? answer(some)),
      onStep: ({ done }, waiting) => steps.push([done, waiting]),
      pause: (ms) => {
        waited += ms;
        return Promise.resolve();
      },
    });
    expect(steps).toEqual([
      [1, true],
      [1, true],
      [5, false],
    ]);
    expect(waited).toBe(10_000);
    expect(tally.ran).toBe(5);

    let pauses = 0;
    const left = await pressEach(rowIds, {
      ...page,
      press: () => Promise.resolve(answer([], true)),
      stopped: () => pauses > 0,
      pause: () => {
        pauses += 1;
        return Promise.resolve();
      },
    });
    expect(pauses).toBe(1);
    expect(left.tally.done).toBe(0);
  });

  it("keeps what was done before a refusal, and counts apart the rows nobody answered for", async () => {
    const cut = (cause: Error) => {
      let calls = 0;
      return pressEach(rowIds, {
        ...page,
        press: (some) => {
          calls += 1;
          return calls === 1
            ? Promise.resolve(answer(some))
            : Promise.reject(cause);
        },
      });
    };
    const offline = new TRPCClientError("Failed to fetch");
    expect(await cut(offline)).toEqual({
      tally: { ...NONE_PRESSED, done: 2, ran: 2, unsure: 2 },
      refused: offline,
    });
    const refusal = TRPCClientError.from({
      error: {
        message: "Unused button",
        code: -32600,
        data: { reason: { code: "button_unused" } },
      },
    });
    expect(await cut(refusal)).toEqual({
      tally: { ...NONE_PRESSED, done: 2, ran: 2 },
      refused: refusal,
    });
  });
});

it("a tally keeps apart what ran, was left, was running and failed", () => {
  const once = withPressed(NONE_PRESSED, [
    { rowId: "a", status: "success", passed: 3 },
    { rowId: "b", status: "left" },
    { rowId: "c", status: "failed", error: "No recipient" },
  ]);
  expect(withPressed(once, [{ rowId: "d", status: "running" }])).toEqual({
    done: 4,
    ran: 1,
    // Rows, not actions.
    passed: 1,
    left: 1,
    running: 1,
    unsure: 0,
    failed: [{ rowId: "c", error: "No recipient" }],
  });
});
