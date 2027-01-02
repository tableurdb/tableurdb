/**
 * Imports that find rows by a field, into one table, go one after the
 * other, and one file is one import however often it is asked for: on a
 * real database, its queue and its staged files.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createDb, type Database, type JobRow } from "@tableurdb/db";
import { sql } from "kysely";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { whileHeld } from "./data/held-lock.js";
import { stageImport } from "./data/import-staging.js";
import { insertBase, insertTable } from "./data/schema-ops.js";
import { DiskStore } from "./files/index.js";
import { jobRunners } from "./job-runners.js";
import { cancelJob, claimJob, enqueueJob, runJob } from "./jobs.js";
import { recordingBus } from "./realtime/recording-bus.test-helpers.js";
import { createTestDatabase } from "./test-database.js";

const suffix = randomBytes(6).toString("hex");
const TITLES = Array.from({ length: 700 }, (_, i) => `B-${String(i + 1)}`);

describe("imports into one table", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let files: DiskStore;
  let owned: pg.Pool;
  let url = "";
  let folder = "";
  let owner = "";
  let baseId = "";
  let serial = 0;
  const { bus } = recordingBus();
  const log = () => undefined;
  const queue = () => ({ db, bus, files, log });

  async function shelf(): Promise<{ id: string; physical: string }> {
    serial += 1;
    const { id } = await insertTable(db, owner, {
      baseId,
      name: `Shelf ${String(serial)}`,
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    const { physicalName } = await db
      .selectFrom("dataTables")
      .select("physicalName")
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
    return { id, physical: physicalName };
  }

  async function staged(titles: readonly string[] = TITLES): Promise<string> {
    serial += 1;
    const path = join(folder, `titles-${String(serial)}.csv`);
    const text = `${["Title", ...titles].join("\n")}\n`;
    await writeFile(path, text);
    return stageImport(db, files, {
      userId: owner,
      filename: "titles.csv",
      path,
      size: Buffer.byteLength(text),
      shape: {
        format: "csv",
        headers: ["Title"],
        delimiter: ",",
        headerLine: 1,
        total: titles.length,
      },
    });
  }

  const ask = (tableId: string, importId: string, keyed = true) =>
    enqueueJob(queue(), {
      kind: "import",
      userId: owner,
      tableId,
      input: {
        importId,
        tableId,
        mapping: [{ source: 0, column: "title" }],
        addOptions: false,
        ...(keyed ? { upsertSource: 0 } : {}),
      },
    });

  /** A worker of the queue, taking the job up and running it to its end. */
  async function work({ id }: Pick<JobRow, "id">) {
    const job = await claimJob(db, id);
    if (!job) throw new Error("the job was not queued");
    return runJob(
      queue(),
      job,
      jobRunners(queue()).import,
      new AbortController().signal,
    );
  }

  const ended = (id: string) =>
    db
      .selectFrom("jobs")
      .select(["status", "result"])
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  const titlesIn = async (physical: string) =>
    (
      await sql<{ title: string }>`select title from ${sql.table(
        physical,
      )}`.execute(db)
    ).rows.map((row) => row.title);

  /** Another import by key into the table, for as long as `work` lasts. */
  const meanwhile = (tableId: string, doing: () => Promise<void>) =>
    whileHeld(db, `tableurdb_import:${tableId}`, doing);

  beforeAll(async () => {
    const created = await createTestDatabase("import_turn");
    db = created.db;
    owned = created.owner.pool;
    url = created.url;
    close = created.close;
    folder = await mkdtemp(join(tmpdir(), "import-turn-"));
    files = new DiskStore(await mkdtemp(join(tmpdir(), "import-turn-store-")));
    owner = (
      await db
        .insertInto("users")
        .values({ email: `owner-${suffix}@example.org`, displayName: "Olive" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    baseId = (await insertBase(db, owner, { name: "Library" })).id;
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("adds each row once when two find them by the same field at once", async () => {
    const { id, physical } = await shelf();
    const first = await ask(id, await staged());
    const second = await ask(id, await staged());
    await Promise.all([work(first), work(second)]);
    const kept = await titlesIn(physical);
    expect(kept).toHaveLength(TITLES.length);
    expect(new Set(kept).size).toBe(TITLES.length);
    const counts = [await ended(first.id), await ended(second.id)].map(
      ({ result }) => result as { inserted: number; unchanged: number },
    );
    expect(counts.map(({ inserted }) => inserted).sort()).toEqual([0, 700]);
    expect(counts.map(({ unchanged }) => unchanged).sort()).toEqual([0, 700]);
  });

  it("waits with no worker kept: the queue gives one table one at a time", async () => {
    const { id } = await shelf();
    await ask(id, await staged());
    await ask(id, await staged());
    await ask(id, await staged(), false);
    const { rows } = await sql<{ queue: string | null }>`
      select queue_name as queue from graphile_worker.jobs
       where queue_name = ${`import:${id}`} or
             (queue_name is null and task_identifier = 'product_job')
       order by id desc limit 3`.execute(db);
    expect(rows.map(({ queue: name }) => name)).toEqual([
      null,
      `import:${id}`,
      `import:${id}`,
    ]);
  });

  it("lets one that only adds rows go at once", async () => {
    const { id, physical } = await shelf();
    await meanwhile(id, async () => {
      const added = await ask(id, await staged(["One"]), false);
      await work(added);
      expect((await ended(added.id)).status).toBe("done");
    });
    expect(await titlesIn(physical)).toEqual(["One"]);
  });

  it("can be cancelled while it waits, and writes nothing then", async () => {
    const { id, physical } = await shelf();
    await meanwhile(id, async () => {
      const waiting = await ask(id, await staged(["One"]));
      const running = work(waiting);
      await expect
        .poll(async () => (await ended(waiting.id)).status)
        .toBe("running");
      await cancelJob(queue(), owner, waiting.id);
      await running;
      expect((await ended(waiting.id)).status).toBe("cancelled");
    });
    expect(await titlesIn(physical)).toEqual([]);
  });

  it("says what it wrote once the session that held its turn has ended", async () => {
    const { id } = await shelf();
    const key = `tableurdb_import:${id}`;
    const held = await whileHeld(db, key, async (conn) => {
      const { rows } = await sql<{ pid: number }>`
        select pg_backend_pid() as pid`.execute(conn);
      await owned.query("select pg_terminate_backend($1)", [rows[0]?.pid]);
      // The turn went with it.
      await expect
        .poll(() => whileHeld(db, key, () => Promise.resolve("next")))
        .toEqual({ result: "next" });
      return "written";
    });
    expect(held).toEqual({ result: "written" });
  });

  it("keeps its turn on a server that ends the sessions left idle", async () => {
    const { id } = await shelf();
    const key = `tableurdb_import:${id}`;
    const role = new URL(url).username;
    const named = `alter role ${role} in database "${new URL(url).pathname.slice(1)}"`;
    await owned.query(`${named} set idle_session_timeout = 200`);
    const later = createDb(url);
    try {
      await whileHeld(later.db, key, async () => {
        await sleep(1_000);
        expect(
          await whileHeld(db, key, () => Promise.resolve("next")),
        ).toBeUndefined();
      });
    } finally {
      await owned.query(`${named} reset idle_session_timeout`);
      await later.close();
    }
  });

  describe("asked again with the same file", () => {
    it("is the import it began, under way, ended, or asked twice at once", async () => {
      const { id, physical } = await shelf();
      const importId = await staged(["One", "Two"]);
      const both = await Promise.all([
        ask(id, importId, false),
        ask(id, importId, false),
      ]);
      const [first] = both;
      expect(both.map((job) => job.id)).toEqual([first.id, first.id]);
      await work(first);
      expect((await ask(id, importId, false)).id).toBe(first.id);
      expect(await titlesIn(physical)).toEqual(["One", "Two"]);
    });

    it("is another one once its author cancelled it", async () => {
      const { id } = await shelf();
      const importId = await staged(["One"]);
      const first = await ask(id, importId, false);
      await cancelJob(queue(), owner, first.id);
      expect((await ask(id, importId, false)).id).not.toBe(first.id);
    });
  });
});
