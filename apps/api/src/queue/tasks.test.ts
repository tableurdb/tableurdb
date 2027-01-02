import type { RowEvent } from "@tableurdb/core";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { DiskStore } from "../files/index.js";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { unaskedDatabase } from "../unasked-database.test-helpers.js";
import { SIGN_IN_FEED_QUEUE, TASKS } from "./jobs.js";
import {
  consumerTasks,
  eachStep,
  INSTANCE_TASKS,
  taskGroups,
} from "./tasks.js";

const event: RowEvent = {
  tableId: "aaaaaaaa-0000-4000-8000-000000000001",
  event: "update",
  rowId: "aaaaaaaa-0000-4000-8000-000000000002",
  actorId: "aaaaaaaa-0000-4000-8000-000000000003",
  at: "2026-01-01T00:00:00.000Z",
};
const everyone = { webhooks: true, assignments: true, automations: true };

describe("the consumers of a row event", () => {
  it("queues one job per consumer the table has", () => {
    expect(consumerTasks(event, everyone)).toEqual([
      TASKS.webhooksEvent,
      TASKS.assignmentsEvent,
      TASKS.automationsEvent,
    ]);
    expect(
      consumerTasks(event, {
        ...everyone,
        assignments: false,
        webhooks: false,
      }),
    ).toEqual([TASKS.automationsEvent]);
  });

  it("queues nothing for a table nobody listens to, or one it does not know", () => {
    expect(
      consumerTasks(event, {
        webhooks: false,
        assignments: false,
        automations: false,
      }),
    ).toEqual([]);
    expect(consumerTasks(event, undefined)).toEqual([]);
  });

  it("keeps an event without a row, or a deletion, from those who need a row", () => {
    // An import stands for many rows: webhooks hear of it, and the runs that
    // wait for one of them.
    expect(
      consumerTasks(
        { ...event, event: "import", rowId: undefined, count: 3 },
        everyone,
      ),
    ).toEqual([TASKS.webhooksEvent, TASKS.automationsEvent]);
    // A client's key may be an empty text: that is a row.
    expect(consumerTasks({ ...event, rowId: "" }, everyone)).toHaveLength(3);
    // Nobody is put on a row that is deleted.
    expect(consumerTasks({ ...event, event: "delete" }, everyone)).toEqual([
      TASKS.webhooksEvent,
      TASKS.automationsEvent,
    ]);
  });
});

describe("the steps of a task", () => {
  it("each run, whatever became of the ones before", async () => {
    const ran: string[] = [];
    const logged: string[] = [];
    const away = new Error("the store is away");
    const steps = eachStep(
      {
        "first purge": () => Promise.resolve(ran.push("first")),
        "second purge": () => Promise.reject(away),
        "third purge": () => Promise.resolve(ran.push("third")),
      },
      (error, message) => {
        expect(error).toBe(away);
        logged.push(message);
      },
    );
    await expect(steps).rejects.toThrow("Failed: second purge");
    expect(ran).toEqual(["first", "third"]);
    expect(logged).toEqual(["second purge failed"]);
  });

  it("say nothing when all went well", async () => {
    const log = () => {
      throw new Error("nothing to say");
    };
    await expect(
      eachStep({ purge: () => Promise.resolve(3) }, log),
    ).resolves.toBeUndefined();
  });
});

const groupsOf = () =>
  taskGroups({
    db: unaskedDatabase(),
    bus: recordingBus().bus,
    env: {} as never,
    files: new DiskStore(tmpdir()),
    log: () => undefined,
  });

describe("the lanes", () => {
  it("keeps the instance's own tasks in a lane no base's work can fill", () => {
    const groups = groupsOf();
    const names = (index: number) => Object.keys(groups[index]?.tasks ?? {});
    const all = groups.flatMap((_, index) => names(index));
    expect(new Set(all).size, "a task in two lanes").toBe(all.length);
    // Its alerts, and the copy of its trails to collectors, among them; and
    // the mail nobody waits for, which a relay that answers nothing holds
    // ten seconds a try: never a worker of the tables' events.
    expect(names(1).sort()).toEqual([...INSTANCE_TASKS].sort());
    for (const task of [
      TASKS.alerts,
      TASKS.trailShip,
      TASKS.signInFeed,
      TASKS.personMail,
    ]) {
      expect(names(0)).not.toContain(task);
    }
    // A base's automations, webhooks and copies stay out of it.
    for (const task of [
      TASKS.automationsEvent,
      TASKS.automationRun,
      TASKS.automationSchedules,
      TASKS.webhooksEvent,
      TASKS.externalSync,
      TASKS.externalWatch,
    ]) {
      expect(names(0)).toContain(task);
      expect(names(1)).not.toContain(task);
    }
    // An import a schedule starts waits with those made by hand.
    expect(names(2)).toEqual([TASKS.productJob, TASKS.automationImport]);
    // Each schedule starts a task of its own lane.
    groups.forEach((group, index) => {
      for (const item of group.cron ?? []) {
        expect(names(index), item.identifier).toContain(item.task);
      }
    });
  });
});

describe("the schedules", () => {
  it("catch up what runs once a day or a week, and nothing else", () => {
    const groups = groupsOf();
    const schedules = groups.flatMap((group) => group.cron ?? []);
    expect(schedules.length).toBeGreaterThan(0);
    const day = 86_400_000;
    // Asked each hour, and sent on one of them alone: that one may be missed.
    const digests: Record<string, number> = {
      [TASKS.notificationDigestDaily]: day,
      [TASKS.notificationDigestWeekly]: 6 * day,
    };
    for (const { identifier, match, options, task } of schedules) {
      const [, hour, , , weekday] = String(match).split(" ");
      const missed = hour === "*" ? 0 : weekday === "*" ? day : 6 * day;
      expect(options?.backfillPeriod, identifier).toBe(digests[task] ?? missed);
    }
  });

  it("run one at a time the collectors' feed, in the queue an event asks it in, the looks at what runs wait for and at the figures watched, and who is told of an absent author", () => {
    const apart = groupsOf()
      .flatMap((group) => group.cron ?? [])
      .flatMap(({ task, options }) =>
        options?.queueName ? [[task, options.queueName]] : [],
      );
    // Each in its own: another task there would be held back with it.
    expect(apart).toEqual([
      [TASKS.automationWaits, TASKS.automationWaits],
      [TASKS.automationFigures, TASKS.automationFigures],
      [TASKS.authorsGone, TASKS.authorsGone],
      [TASKS.signInFeed, SIGN_IN_FEED_QUEUE],
    ]);
  });
});
