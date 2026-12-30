/**
 * The runs of an automation, read a page at a time (ADR 0101): none missed or
 * given twice where many start together, and those that failed, whole or in
 * part, found among thousands that did not.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applicationPool } from "../test-database.js";
import { adminBench } from "./admin-bench.test-helpers.js";
import { errorCode, type TestBrowser } from "./caller.test-helpers.js";

const PASSWORD = "correct horse battery staple";

type Status = "success" | "failed" | "skipped" | "waiting";
type Step = { type: string; ok: boolean; error?: string; again?: number };

const DONE: Step = { type: "1.update_record", ok: true };
const REFUSED: Step = { type: "2.call_webhook", ok: false, error: "HTTP 503" };

describe("the history of an automation", () => {
  const { start } = adminBench("automation_history", PASSWORD);
  let close: (() => Promise<void>) | undefined;
  let pool: pg.Pool;
  let owner: TestBrowser;
  let tableId = "";

  beforeAll(async () => {
    const bench = await start();
    ({ close, admin: owner } = bench);
    pool = applicationPool(bench.url, 2);
    const base = await owner.call().catalog.createBase({ name: "Desk" });
    const table = await owner.call().catalog.createTable({
      baseId: base.id,
      name: "Orders",
      columns: [{ name: "note", label: "Note", fieldType: "text" }],
    });
    tableId = table.id;
  }, 180_000);

  afterAll(async () => {
    await pool.end();
    await close?.();
  });

  const automation = async () => {
    const { id } = await owner.call().automations.create({
      tableId,
      name: "Stamp",
      enabled: false,
      trigger: { type: "row_created" },
      actions: [{ type: "update_record", values: { note: "Seen" } }],
    });
    return id;
  };
  /** A run that ended, or waits until `resumeAt`, as the log keeps it. */
  const logged = async (
    automationId: string,
    startedAt: string,
    status: Status = "success",
    steps: Step[] = [DONE],
    resumeAt?: string,
  ) => {
    const { rows } = await pool.query<{ id: string }>(
      `insert into automation_runs
         (automation_id, trigger, status, steps, started_at, finished_at)
       values ($1, 'schedule', $2::text::automation_run_status, $3,
         $4::timestamptz, case when $2::text = 'waiting' then null
              else $4::timestamptz + interval '3 seconds' end)
       returning id`,
      [automationId, status, JSON.stringify(steps), startedAt],
    );
    const id = rows[0]?.id ?? "";
    if (resumeAt !== undefined) {
      await pool.query(
        `insert into automation_waits
           (run_id, automation_id, step_id, resume_at, context_ciphertext,
            context_nonce)
         values ($1, $2, gen_random_uuid(), $3, '\\x00', '\\x00')`,
        [id, automationId, resumeAt],
      );
    }
    return id;
  };
  type Only = "waiting" | "left" | "failed" | "in_part";
  const page = (automationId: string, asked: object = {}) =>
    owner.call().automations.runs({ automationId, ...asked });
  /** The whole list, two at a time. */
  const walked = async (automationId: string, only?: Only) => {
    const ids: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 20; pages += 1) {
      const { runs, next } = await page(automationId, {
        limit: 2,
        only,
        cursor,
      });
      ids.push(...runs.map((run) => run.id));
      if (next === null) return ids;
      expect(runs).toHaveLength(2);
      cursor = next;
    }
    throw new Error("The list never ends");
  };

  it("is read to its end two at a time, those started together included", async () => {
    const id = await automation();
    const together = "2026-12-20T10:00:00.123456Z";
    for (const at of [
      "2026-12-20T09:00:00Z",
      together,
      together,
      together,
      "2026-12-20T10:00:00.123457Z",
      "2026-12-20T11:00:00Z",
    ]) {
      await logged(id, at);
    }
    // Another automation's stay with it.
    await logged(await automation(), together);
    const whole = await page(id);
    expect(whole.next).toBeNull();
    expect(whole.runs).toHaveLength(6);
    expect(whole.runs[0]?.startedAt).toBe("2026-12-20T11:00:00.000Z");
    expect(whole.runs.at(-1)?.startedAt).toBe("2026-12-20T09:00:00.000Z");
    expect(await walked(id)).toEqual(whole.runs.map((run) => run.id));
    // A page that ends on the last one says that nothing comes after it.
    expect((await page(id, { limit: 6 })).next).toBeNull();
    expect((await page(id, { limit: 5 })).next).not.toBeNull();
  });

  it("gives those that failed alone, and those that went on after a failure", async () => {
    const id = await automation();
    const at = (hour: number) =>
      `2026-12-20T${String(hour).padStart(2, "0")}:00:00Z`;
    await logged(id, at(1));
    const failed = [
      await logged(id, at(2), "failed", [DONE, REFUSED]),
      await logged(id, at(3), "failed", []),
      await logged(id, at(4), "failed", [REFUSED]),
    ];
    const inPart = [
      await logged(id, at(5), "success", [DONE, REFUSED, DONE]),
      await logged(id, at(6), "success", [REFUSED, REFUSED, DONE]),
      // One of the two was done again since, and the other was passed over.
      await logged(id, at(7), "success", [
        REFUSED,
        REFUSED,
        { type: "2.taken_up", ok: true, again: 1 },
        DONE,
      ]),
    ];
    // What had failed was done again: nothing was passed over.
    await logged(id, at(8), "success", [
      DONE,
      REFUSED,
      { type: "2.taken_up", ok: true, again: 1 },
      DONE,
    ]);
    await logged(id, at(9), "skipped", []);
    await logged(id, at(10), "waiting", [REFUSED, DONE], at(23));
    expect(await walked(id, "failed")).toEqual([...failed].reverse());
    expect(await walked(id, "in_part")).toEqual([...inPart].reverse());
    expect(await walked(id)).toHaveLength(10);
  });

  it("gives those that wait alone, the first to go on first", async () => {
    const id = await automation();
    const soon = "2030-01-01T00:00:00.000001Z";
    const waiting = [
      await logged(id, "2026-12-20T05:00:00Z", "waiting", [DONE], soon),
      await logged(id, "2026-12-20T04:00:00Z", "waiting", [DONE], soon),
      await logged(id, "2026-12-20T03:00:00Z", "waiting", [DONE], soon),
    ].sort();
    const last = await logged(
      id,
      "2026-12-20T06:00:00Z",
      "waiting",
      [DONE],
      "2030-01-02T00:00:00Z",
    );
    await logged(id, "2026-12-20T07:00:00Z");
    expect(await walked(id, "waiting")).toEqual([...waiting, last]);
  });

  it("refuses a place that is none, and a list it does not know", async () => {
    const id = await automation();
    const asked = (what: object) => errorCode(page(id, what));
    expect(await asked({ cursor: "2026-12-20T05:00:00Z" })).toBe("BAD_REQUEST");
    expect(await asked({ only: "slow" })).toBe("BAD_REQUEST");
    expect(await asked({ only: "failed" })).toBe("ok");
  });
});
