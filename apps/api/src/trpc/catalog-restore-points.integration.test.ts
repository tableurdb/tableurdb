/**
 * A base's restore points (ADR 0077) through the real router on a migrated
 * database, their jobs run as the worker runs them: made in the
 * background, listed to the base's managers, read back into a new base,
 * and deleted with their file.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import { restorePointKey } from "../data/restore-points.js";
import type { Env } from "../env.js";
import { DiskStore } from "../files/index.js";
import { jobRunners } from "../job-runners.js";
import { claimJob, runJob } from "../jobs.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { readSettings } from "../settings.js";
import { type BaseWorld, baseWorld } from "./base-world.test-helpers.js";
import {
  errorCode,
  plainBrowsers,
  signUpProved,
  TEST_IP,
  type TestBrowser,
} from "./caller.test-helpers.js";
import type { Context } from "./context.js";
import { appRouter } from "./router.js";

const NOWHERE = "00000000-0000-4000-8000-000000000001";

describe("a base's restore points", () => {
  let world: BaseWorld;
  let files: DiskStore;
  let stranger: TestBrowser;
  const bus = recordingBus().bus;
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
  } as unknown as Env;

  /**
   * A browser's calls with the file store its jobs write to: a restore
   * point's file is removed by the request that deletes it.
   */
  const withStore = (browser: TestBrowser) => {
    const ctx: Context = {
      db: world.db,
      bus,
      req: {
        cookies: browser.jar,
        headers: {},
        ip: TEST_IP,
        log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
      } as unknown as FastifyRequest,
      res: {
        setCookie: (name: string, value: string) => {
          browser.jar[name] = value;
        },
      } as unknown as FastifyReply,
      env,
      files,
      hub: { closeUser: () => 0, closeAllBut: () => 0, closeSession: () => 0 },
      sources: { allows: () => false, allowedHosts: [], allowPlaintext: false },
      tls: () => null,
    };
    return appRouter.createCaller(ctx);
  };
  const owner = () => withStore(world.owner);

  /** Runs a queued job to its end, as the worker does. */
  async function run(jobId: string) {
    const job = await claimJob(world.db, jobId);
    if (!job) throw new Error("the job is not queued");
    const deps = { db: world.db, bus, files, log: () => undefined };
    const finished = await runJob(
      deps,
      job,
      jobRunners(deps)[job.kind],
      new AbortController().signal,
    );
    return finished;
  }

  /** A restore point of the base, made and listed. */
  async function madePoint(note?: string) {
    const { jobId } = await owner().catalog.makeRestorePoint({
      baseId: world.baseId,
      ...(note ? { note } : {}),
    });
    expect((await run(jobId))?.status).toBe("done");
    const { points } = await owner().catalog.restorePoints({
      baseId: world.baseId,
    });
    const [newest] = points;
    if (!newest) throw new Error("no restore point");
    return newest;
  }

  beforeAll(async () => {
    world = await baseWorld("catalog_restore_points", "Ventes");
    files = new DiskStore(await mkdtemp(join(tmpdir(), "tableurdb-files-")));
    stranger = plainBrowsers(() => world.db)();
    await signUpProved(stranger, world.db, {
      email: `stranger-${randomBytes(6).toString("hex")}@example.org`,
      displayName: "Sam Stranger",
      password: "correct horse battery staple",
    });
    const { id: tableId } = await owner().catalog.createTable({
      baseId: world.baseId,
      name: "Clients",
      columns: [{ name: "name", label: "Name", fieldType: "text" }],
    });
    await owner().rows.insertMany({
      tableId,
      rows: [{ name: "Acme" }, { name: "Globex" }],
    });
  }, 120_000);

  afterAll(async () => {
    await world.close();
  });

  describe("made and listed", () => {
    it("makes a point in the background, then lists it newest first with how long it is kept", async () => {
      const { jobId } = await owner().catalog.makeRestorePoint({
        baseId: world.baseId,
        note: "Before the import",
      });
      // Nothing is listed until its job has run.
      expect(
        (await owner().catalog.restorePoints({ baseId: world.baseId })).points,
      ).toEqual([]);
      expect((await run(jobId))?.status).toBe("done");
      const later = await madePoint("After the import");
      const listed = await owner().catalog.restorePoints({
        baseId: world.baseId,
      });
      expect(listed.keepDays).toBe(
        (await readSettings(world.db)).restorePointDays,
      );
      expect(listed.points.map((point) => point.note)).toEqual([
        "After the import",
        "Before the import",
      ]);
      expect(listed.points[0]).toMatchObject({
        id: later.id,
        rows: 2,
        createdBy: { id: world.ownerId, name: "Olive Owner" },
      });
      expect(await files.open(restorePointKey(later.id))).toBeDefined();
    });

    it("are neither made nor listed by someone who does not manage the base", async () => {
      for (const who of [world.viewer, stranger]) {
        expect(
          await errorCode(
            who.call().catalog.makeRestorePoint({ baseId: world.baseId }),
          ),
        ).toBe("access_denied");
        expect(
          await errorCode(
            who.call().catalog.restorePoints({ baseId: world.baseId }),
          ),
        ).toBe("access_denied");
      }
    });
  });

  describe("made by the base itself", () => {
    const schedule = {
      every: "week" as const,
      at: "03:30",
      weekday: 1,
      timeZone: "Europe/Paris",
      keep: 4,
    };

    it("are asked for, changed and stopped by who manages the base", async () => {
      const set = (chosen: typeof schedule | null) =>
        owner().catalog.setRestoreSchedule({
          baseId: world.baseId,
          schedule: chosen,
        });
      const read = async () =>
        (await owner().catalog.restorePoints({ baseId: world.baseId }))
          .schedule;
      expect(await read()).toBeNull();
      await set(schedule);
      expect(await read()).toMatchObject({
        ...schedule,
        running: false,
        last: null,
      });
      await set({ ...schedule, keep: 2 });
      expect((await read())?.keep).toBe(2);
      await set(null);
      expect(await read()).toBeNull();
    });

    it("are not asked for by someone who does not manage it", async () => {
      for (const who of [world.viewer, stranger]) {
        expect(
          await errorCode(
            who
              .call()
              .catalog.setRestoreSchedule({ baseId: world.baseId, schedule }),
          ),
        ).toBe("access_denied");
      }
      const { schedule: kept } = await owner().catalog.restorePoints({
        baseId: world.baseId,
      });
      expect(kept).toBeNull();
    });
  });

  describe("read back", () => {
    it("makes a new base of a point, owned by who asked, with its rows", async () => {
      const point = await madePoint();
      const { jobId } = await owner().catalog.restoreBase({
        restorePointId: point.id,
      });
      const finished = await run(jobId);
      expect(finished?.status).toBe("done");
      const restored = (finished?.result as { baseId: string }).baseId;
      const base = (await owner().catalog.list()).find(
        (item) => item.id === restored,
      );
      expect(base).toMatchObject({ name: "Ventes (restored)", role: "owner" });
      const tableId = base?.tables[0]?.id ?? "";
      const { rows } = await owner().rows.read({ tableId, limit: 10 });
      expect(rows.map((row) => row.name).sort()).toEqual(["Acme", "Globex"]);
    });

    it("takes the name it is given", async () => {
      const point = await madePoint();
      const { jobId } = await owner().catalog.restoreBase({
        restorePointId: point.id,
        name: "Ventes, December",
      });
      const finished = await run(jobId);
      const restored = (finished?.result as { baseId: string }).baseId;
      expect(
        (await owner().catalog.list()).find((item) => item.id === restored)
          ?.name,
      ).toBe("Ventes, December");
    });

    it("goes back where its base is, with the roles of that workspace's teams", async () => {
      const { catalog } = owner();
      const { id: elsewhere } = await catalog.createWorkspace({
        name: "Elsewhere",
      });
      const { id: baseId } = await catalog.createBase({
        name: "Teamed",
        workspaceId: elsewhere,
      });
      await catalog.createTable({
        baseId,
        name: "Items",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      });
      const team = await catalog.createTeam({
        workspaceId: elsewhere,
        name: "Crew",
      });
      await catalog.setGroupRole({ baseId, groupId: team.id, role: "editor" });
      await run((await catalog.makeRestorePoint({ baseId })).jobId);
      const [point] = (await catalog.restorePoints({ baseId })).points;
      const restored = async () => {
        const finished = await run(
          (await catalog.restoreBase({ restorePointId: point?.id ?? "" }))
            .jobId,
        );
        expect(finished?.status).toBe("done");
        const made = (finished?.result as { baseId: string }).baseId;
        const base = (await catalog.list()).find((item) => item.id === made);
        const { roles } = await catalog.groupRoles({ baseId: made });
        return {
          workspaceId: base?.workspaceId,
          teams: roles.map((role) => [role.displayName, role.role]),
        };
      };
      expect(await restored()).toEqual({
        workspaceId: elsewhere,
        teams: [["Crew", "editor"]],
      });
      // Moved since: a team left behind gets no role where it does not reach.
      const { id: target } = await catalog.createWorkspace({ name: "Target" });
      await catalog.moveBase({ baseId, workspaceId: target });
      expect(await restored()).toEqual({ workspaceId: target, teams: [] });
    });

    it("is refused to a member who does not manage the base, and answered to a stranger as a point that is not there", async () => {
      const point = await madePoint();
      expect(
        await errorCode(
          world.viewer.call().catalog.restoreBase({ restorePointId: point.id }),
        ),
      ).toBe("access_denied");
      for (const id of [point.id, NOWHERE]) {
        expect(
          await errorCode(
            stranger.call().catalog.restoreBase({ restorePointId: id }),
          ),
        ).toBe("unknown_restore_point");
      }
      expect(
        await errorCode(
          owner().catalog.restoreBase({ restorePointId: NOWHERE }),
        ),
      ).toBe("unknown_restore_point");
    });
  });

  describe("deleted", () => {
    it("goes from the list with its file, and cannot be deleted twice", async () => {
      const point = await madePoint("To delete");
      expect(await files.open(restorePointKey(point.id))).toBeDefined();
      expect(
        await owner().catalog.deleteRestorePoint({ restorePointId: point.id }),
      ).toEqual({ ok: true });
      const { points } = await owner().catalog.restorePoints({
        baseId: world.baseId,
      });
      expect(points.map((item) => item.id)).not.toContain(point.id);
      expect(await files.open(restorePointKey(point.id))).toBeUndefined();
      expect(
        await errorCode(
          owner().catalog.deleteRestorePoint({ restorePointId: point.id }),
        ),
      ).toBe("unknown_restore_point");
    });

    it("is refused to a member who does not manage the base, and answered to a stranger as a point that is not there", async () => {
      const point = await madePoint("Kept");
      expect(
        await errorCode(
          world.viewer
            .call()
            .catalog.deleteRestorePoint({ restorePointId: point.id }),
        ),
      ).toBe("access_denied");
      for (const id of [point.id, NOWHERE]) {
        expect(
          await errorCode(
            stranger.call().catalog.deleteRestorePoint({ restorePointId: id }),
          ),
        ).toBe("unknown_restore_point");
      }
      const { points } = await owner().catalog.restorePoints({
        baseId: world.baseId,
      });
      expect(points.map((item) => item.id)).toContain(point.id);
      expect(await files.open(restorePointKey(point.id))).toBeDefined();
    });
  });
});
