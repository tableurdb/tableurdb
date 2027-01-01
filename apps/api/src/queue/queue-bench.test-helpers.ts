import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "@tableurdb/db";
import type { TaskList } from "graphile-worker";
import type pg from "pg";
import { type Env, readEnv } from "../env.js";
import type { SmtpConfig } from "../mail.js";
import { DiskStore } from "../files/index.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { applicationPool } from "../test-database.js";
import { runJobs } from "./run-once.test-helpers.js";
import { taskGroups } from "./tasks.js";

/**
 * The queue of a test's database, as the server runs it with that key: its
 * jobs are done when `work` is called, by nobody else.
 */
export async function queueBench(input: {
  db: Database;
  url: string;
  key: Env["AUTH_ENCRYPTION_KEY"];
  /** The relay its mails go through; none when left out. */
  mail?: Partial<SmtpConfig>;
  /** Told of what its tasks log. */
  log?: (error: unknown, message: string) => void;
}): Promise<{ pool: pg.Pool; tasks: TaskList; work: () => Promise<void> }> {
  const pool = applicationPool(input.url, 4);
  const groups = taskGroups({
    db: input.db,
    bus: recordingBus().bus,
    env: {
      ...readEnv({
        DATABASE_URL: input.url,
        AUTH_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
        PUBLIC_URL: "https://grid.example.org",
      }),
      AUTH_ENCRYPTION_KEY: input.key,
      ...input.mail,
    },
    files: new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-"))),
    log: input.log ?? (() => undefined),
  });
  const tasks = Object.assign(
    {},
    ...groups.map((group) => group.tasks),
  ) as TaskList;
  return { pool, tasks, work: () => runJobs(pool, tasks) };
}
