/**
 * A review of who has access (ADR 0150), on a migrated database: its lines
 * are the roles held when it starts; each is answered by whoever could
 * change the role, never by its holder; removing takes the role away on
 * the trails; a role changed since asks nothing; a closed review takes no
 * answer; whoever has lines to answer is told, and again before the end.
 */
import { randomBytes } from "node:crypto";
import { AppError, programAddress } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setInstanceAttribution } from "../auth/instance-roles.js";
import { keyRing } from "../auth/key-ring.js";
import { fakeSmtp, mailText } from "../mail.test-helpers.js";
import { queuedMail } from "../notify/person-mail.test-helpers.js";
import {
  addLocalGroupMember,
  createLocalGroup,
  deleteLocalGroup,
  setGroupRole,
} from "../scim/groups.js";
import { createTestDatabase } from "../test-database.js";
import {
  remindReviews,
  startReviewsAgain,
  tellReviewStarted,
} from "./access-review-notices.js";
import {
  answerLine,
  closeReview,
  findLine,
  lineGiven,
  mayAnswerAsManager,
  readLines,
  readManagedReview,
  readReview,
  reviewCsv,
  reviewsToAnswer,
  reviewsToStartAgain,
  setReviewRepeat,
  startReview,
  startReviewAgain,
  whoAnswers,
} from "./access-reviews.js";
import { attributionsOfOne } from "./attributions.js";
import { withAudit } from "./audit-context.js";
import { eraseAccount } from "./erasure.js";
import { createMadeRole } from "./made-roles.js";
import { setMemberRole } from "./members.js";
import { insertBase, insertTable } from "./schema-ops.js";
import { setTableRole } from "./sharing.js";
import { giveOnTableOnly } from "./sharing.test-helpers.js";
import { trashBase } from "./trash.js";

const suffix = randomBytes(6).toString("hex");
const DAY = 86_400_000;
const inDays = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString();

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

describe("a review of who has access", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  let smtp: Awaited<ReturnType<typeof fakeSmtp>>;
  let mails: ReturnType<typeof queuedMail>;
  const ids = {
    owner: "",
    nina: "",
    rita: "",
    lola: "",
    gil: "",
    tom: "",
    ada: "",
    bob: "",
    audrey: "",
  };
  const bases = { ward: "", lab: "", old: "" };
  let tableId = "";
  let groupId = "";
  let reviewId = "";
  const at = (name: string) => `${name}-${suffix}@example.org`;
  const deps = () => ({
    db,
    bus: { publish: async () => undefined },
    smtp: {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: smtp.port,
      SMTP_FROM: "grid@example.org",
    },
    webOrigin: "https://grid.example.org/",
    log: () => undefined,
    keys: keyRing(randomBytes(32)),
  });
  const actor = async (who: keyof typeof ids) => ({
    id: ids[who],
    bindings: await attributionsOfOne(db, ids[who]),
  });
  /** The line of a review that copied someone's role on a base. */
  const lineOf = async (
    review: string,
    who: keyof typeof ids,
    baseId: string | null,
  ) => {
    const row = await db
      .selectFrom("accessReviewLines")
      .select("id")
      .where("reviewId", "=", review)
      .where("userId", "=", ids[who])
      .where((eb) =>
        baseId === null ? eb("baseId", "is", null) : eb("baseId", "=", baseId),
      )
      .executeTakeFirstOrThrow();
    const line = await findLine(db, row.id);
    if (!line) throw new Error("no line");
    return line;
  };
  const answer = async (
    who: keyof typeof ids,
    line: Awaited<ReturnType<typeof lineOf>>,
    given: "keep" | "remove",
    note?: string,
  ) =>
    code(
      answerLine(db, ids[who], line, {
        lineId: line.id,
        answer: given,
        ...(note ? { note } : {}),
      }),
    );
  const held = (attributionId: string) =>
    db
      .selectFrom("attributions")
      .select("id")
      .where("id", "=", attributionId)
      .executeTakeFirst();
  const bell = (who: keyof typeof ids) =>
    db
      .selectFrom("notifications")
      .select("data")
      .where("userId", "=", ids[who])
      .where("kind", "=", "access_review")
      .orderBy("createdAt", "asc")
      .execute()
      .then((rows) => rows.map((row) => row.data));

  beforeAll(async () => {
    const created = await createTestDatabase("access_reviews");
    db = created.db;
    close = created.close;
    smtp = await fakeSmtp();
    mails = queuedMail(created, () => deps().smtp);
    smtp.sentBy(mails.run);
    for (const name of Object.keys(ids) as Array<keyof typeof ids>) {
      ids[name] = (
        await db
          .insertInto("users")
          .values({ email: at(name), displayName: name })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    }
    bases.ward = (await insertBase(db, ids.owner, { name: "Ward" })).id;
    bases.lab = (await insertBase(db, ids.owner, { name: "Lab" })).id;
    bases.old = (await insertBase(db, ids.owner, { name: "Old" })).id;
    tableId = (
      await insertTable(db, ids.owner, {
        baseId: bases.ward,
        name: "Patients",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      })
    ).id;
    const give = (who: keyof typeof ids, baseId: string, role: "viewer") =>
      setMemberRole(db, ids.owner, { baseId, userId: ids[who], role });
    await give("nina", bases.ward, "viewer");
    await setMemberRole(db, ids.owner, {
      baseId: bases.ward,
      userId: ids.rita,
      role: "reader",
    });
    // Lola manages the members with less than a viewer holds.
    const lead = await createMadeRole(db, ids.owner, {
      name: `Lead ${suffix}`,
      permissions: [
        "rows.read",
        "rows.comment",
        "api.access",
        "members.manage",
      ],
    });
    await setMemberRole(db, ids.owner, {
      baseId: bases.ward,
      userId: ids.lola,
      role: lead,
    });
    await giveOnTableOnly(db, ids.owner, tableId, ids.gil, "editor");
    groupId = (
      await createLocalGroup(db, ids.owner, {
        displayName: "Night",
        description: null,
      })
    ).id;
    await setGroupRole(db, ids.owner, {
      baseId: bases.ward,
      groupId,
      role: "viewer",
    });
    await give("tom", bases.lab, "viewer");
    await give("tom", bases.old, "viewer");
    await trashBase(db, ids.owner, bases.old);
    await withAudit(db, { userId: ids.ada, source: "test" }, async (tx) => {
      for (const admin of ["ada", "bob"] as const) {
        await setInstanceAttribution(tx, {
          userId: ids[admin],
          role: "administrator",
          held: true,
        });
      }
      await setInstanceAttribution(tx, {
        userId: ids.audrey,
        role: "auditor",
        held: true,
        givenBy: ids.ada,
      });
    });
  }, 120_000);

  afterAll(async () => {
    await smtp.close();
    await mails.close();
    await close?.();
  });

  it("copies the roles it covers, and refuses a review of nothing to come", async () => {
    const started = await startReview(db, ids.ada, {
      name: "Q4",
      dueAt: inDays(30),
      baseIds: null,
      administration: true,
    });
    reviewId = started.id;
    // Ward: the owner, nina, rita, lola, the group, gil on a table; Lab:
    // the owner and tom; the auditor. Not the administrators, not a base
    // in the trash.
    expect(started.lines).toBe(9);
    const all = await readLines(
      db,
      { reviewId, show: "all", limit: 100 },
      ids.ada,
    );
    expect(all.next).toBeNull();
    expect(
      all.lines.map((line) => [
        line.base,
        line.table,
        line.person ?? line.group,
        line.role ?? line.madeRole ?? line.instanceRole,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ["Ward", null, "owner", "owner"],
        ["Ward", null, "nina", "viewer"],
        ["Ward", null, "Night", "viewer"],
        ["Ward", null, "lola", `Lead ${suffix}`],
        ["Ward", "Patients", "gil", "editor"],
        ["Lab", null, "tom", "viewer"],
        [null, null, "audrey", "auditor"],
      ]),
    );
    expect(all.lines.at(-1)?.instanceRole).toBe("auditor");
    expect(all.lines.every((line) => line.now === "same")).toBe(true);
    // Lab alone, without the roles of Administration.
    expect(
      (
        await startReview(db, ids.ada, {
          name: "Lab only",
          dueAt: inDays(30),
          baseIds: [bases.lab],
          administration: false,
        })
      ).lines,
    ).toBe(2);
    expect(
      await code(
        startReview(db, ids.ada, {
          name: "Past",
          dueAt: inDays(-1),
          baseIds: null,
          administration: true,
        }),
      ),
    ).toBe("end_in_past");
    expect(
      await code(
        startReview(db, ids.ada, {
          name: "Trashed",
          dueAt: inDays(3),
          baseIds: [bases.old],
          administration: false,
        }),
      ),
    ).toBe("unknown_base");
    await db
      .deleteFrom("accessReviews")
      .where("name", "=", "Lab only")
      .execute();
  });

  it("asks each line of whoever could change it, never of its holder", async () => {
    const owner = await reviewsToAnswer(db, await actor("owner"));
    // Everyone's but the owner's own: five on Ward, tom on Lab.
    expect(owner).toEqual([
      expect.objectContaining({ id: reviewId, name: "Q4", toAnswer: 6 }),
    ]);
    // Lola may give a reader's role, not a viewer's nor an editor's.
    const lola = await readManagedReview(db, await actor("lola"), {
      reviewId,
      show: "to_answer",
      limit: 100,
    });
    expect(lola.lines.map((line) => line.person)).toEqual(["rita"]);
    expect(lola.toAnswer).toBe(1);
    // Nina manages nothing: the review is not hers to read.
    expect(
      await code(
        readManagedReview(db, await actor("nina"), {
          reviewId,
          show: "all",
          limit: 100,
        }),
      ),
    ).toBe("access_denied");
    const own = await lineOf(reviewId, "owner", bases.ward);
    const ownerBindings = await attributionsOfOne(db, ids.owner);
    expect(mayAnswerAsManager(ownerBindings, own, ids.owner)).toBe(false);
    const tom = await lineOf(reviewId, "tom", bases.lab);
    expect(mayAnswerAsManager(ownerBindings, tom, ids.owner)).toBe(true);
    expect(
      mayAnswerAsManager(
        await attributionsOfOne(db, ids.lola),
        await lineOf(reviewId, "nina", bases.ward),
        ids.lola,
      ),
    ).toBe(false);
    expect(lineGiven(own)).toBe("owner");
    expect(await answer("owner", own, "keep")).toBe("review_own_role");
  });

  it("tells apart what no manager of a base may answer, an administrator's alone", async () => {
    const alone = async (review: string, page: { after?: number } = {}) => {
      const read = await readLines(
        db,
        { reviewId: review, show: "administrators", limit: 2, ...page },
        ids.ada,
      );
      return {
        next: read.next,
        lines: read.lines.map((line) => [line.base, line.person]),
      };
    };
    // Each base's one owner, and the role of Administration, by pages.
    const first = await alone(reviewId);
    expect(first.lines).toEqual([
      ["Lab", "owner"],
      ["Ward", "owner"],
    ]);
    expect(await alone(reviewId, { after: first.next ?? 0 })).toEqual({
      next: null,
      lines: [[null, "audrey"]],
    });
    // A base in the trash asks nothing of its managers: all of it is left.
    const attic = await insertBase(db, ids.owner, { name: "Attic" });
    await setMemberRole(db, ids.owner, {
      baseId: attic.id,
      userId: ids.tom,
      role: "viewer",
    });
    const review = await startReview(db, ids.ada, {
      name: "Attic",
      dueAt: inDays(30),
      baseIds: [attic.id],
      administration: false,
    });
    expect((await alone(review.id)).lines).toEqual([["Attic", "owner"]]);
    await trashBase(db, ids.owner, attic.id);
    expect((await alone(review.id)).lines).toHaveLength(2);
    await closeReview(db, ids.ada, review.id);
    await db.deleteFrom("accessReviews").where("id", "=", review.id).execute();
  });

  it("keeps a role, and removes one as its own page would", async () => {
    const nina = await lineOf(reviewId, "nina", bases.ward);
    expect(await answer("owner", nina, "keep", "Night shift")).toBe("ok");
    const kept = await db
      .selectFrom("accessReviewLines")
      .select(["answer", "answeredBy", "note"])
      .where("id", "=", nina.id)
      .executeTakeFirstOrThrow();
    expect(kept).toEqual({
      answer: "keep",
      answeredBy: ids.owner,
      note: "Night shift",
    });
    expect(await held(nina.attributionId)).toBeDefined();
    const tom = await lineOf(reviewId, "tom", bases.lab);
    expect(await answer("owner", tom, "remove", "Left the lab")).toBe("ok");
    expect(await held(tom.attributionId)).toBeUndefined();
    // On the change trail under the reviewer's name, the review its reason.
    const trail = await db
      .selectFrom("auditEvents")
      .select(["source", "userId", "action"])
      .where("reason", "=", "Access review: Q4")
      .execute();
    expect(trail).toContainEqual(
      expect.objectContaining({ source: "review", userId: ids.owner }),
    );
    // A role removed is gone: nothing more to answer.
    expect(await answer("owner", tom, "keep")).toBe("review_line_changed");
    // A role kept may still be removed while the review is open.
    expect(
      await answer(
        "owner",
        await lineOf(reviewId, "nina", bases.ward),
        "remove",
      ),
    ).toBe("ok");
    expect(await held(nina.attributionId)).toBeUndefined();
    expect((await reviewsToAnswer(db, await actor("owner")))[0]?.toAnswer).toBe(
      4,
    );
  });

  it("says a role changed since, and asks nothing of it", async () => {
    await setMemberRole(db, ids.owner, {
      baseId: bases.ward,
      userId: ids.rita,
      role: "commenter",
    });
    const rita = await lineOf(reviewId, "rita", bases.ward);
    expect(rita.roleNow).toBe("changed");
    expect(await answer("owner", rita, "keep")).toBe("review_line_changed");
    // Lola had rita's line only: it is answered by nobody now.
    expect(await reviewsToAnswer(db, await actor("lola"))).toEqual([]);
  });

  it("asks nobody to answer for a group's role they are in", async () => {
    const before = (await reviewsToAnswer(db, await actor("owner")))[0]
      ?.toAnswer;
    await withAudit(db, { userId: ids.ada, source: "test" }, (tx) =>
      tx
        .insertInto("groupMembers")
        .values({ groupId, userId: ids.owner })
        .execute(),
    );
    expect((await reviewsToAnswer(db, await actor("owner")))[0]?.toAnswer).toBe(
      (before ?? 0) - 1,
    );
    const night = await findLine(
      db,
      (
        await db
          .selectFrom("accessReviewLines")
          .select("id")
          .where("reviewId", "=", reviewId)
          .where("groupId", "=", groupId)
          .executeTakeFirstOrThrow()
      ).id,
    );
    if (!night) throw new Error("no line");
    expect(await answer("owner", night, "keep")).toBe("review_own_role");
    // Lola could not give that role either: an administrator's to answer.
    expect((await whoAnswers(db, reviewId)).alone).toContain(night.id);
    // A program among a base's owners answers for nobody (ADR 0269).
    const program = await db
      .insertInto("users")
      .values({
        email: programAddress("Ward feed", suffix),
        displayName: "Ward feed",
        program: true,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const machines = await createLocalGroup(db, ids.owner, {
      displayName: "Machines",
      description: null,
    });
    await addLocalGroupMember(db, ids.owner, {
      groupId: machines.id,
      userId: program.id,
    });
    await setGroupRole(db, ids.owner, {
      baseId: bases.ward,
      groupId: machines.id,
      role: "owner",
    });
    const { managers, alone } = await whoAnswers(db, reviewId);
    expect([...managers.keys()]).not.toContain(program.id);
    expect(alone).toContain(night.id);
    await deleteLocalGroup(db, ids.owner, machines.id);
    const listed = await readLines(
      db,
      { reviewId, show: "all", limit: 100 },
      ids.owner,
    );
    expect(listed.lines.find((line) => line.group === "Night")?.own).toBe(true);
    await withAudit(db, { userId: ids.ada, source: "test" }, (tx) =>
      tx
        .deleteFrom("groupMembers")
        .where("groupId", "=", groupId)
        .where("userId", "=", ids.owner)
        .execute(),
    );
  });

  it("keeps a base's owner, and removes a role of Administration on both trails", async () => {
    const owner = await lineOf(reviewId, "owner", bases.ward);
    expect(await answer("ada", owner, "remove")).toBe("invalid_owner");
    expect(await held(owner.attributionId)).toBeDefined();
    const auditor = await lineOf(reviewId, "audrey", null);
    expect(await answer("ada", auditor, "remove")).toBe("ok");
    expect(await held(auditor.attributionId)).toBeUndefined();
    expect(
      await db
        .selectFrom("authEvents")
        .select(["actorId", "detail"])
        .where("userId", "=", ids.audrey)
        .where("action", "=", "account_updated")
        .execute(),
    ).toContainEqual({ actorId: ids.ada, detail: "auditor_revoked" });
  });

  it("tells whoever has lines to answer, and again before its last day", async () => {
    const soon = await startReview(db, ids.ada, {
      name: "Ward soon",
      dueAt: inDays(5),
      baseIds: [bases.ward],
      administration: false,
    });
    await tellReviewStarted(
      deps(),
      { id: soon.id, name: "Ward soon", dueAt: new Date(inDays(5)) },
      ids.ada,
    );
    // The owner answers on the review's page; the other administrator in
    // Administration; whoever started it is not told.
    expect(await bell("owner")).toEqual([
      expect.objectContaining({
        reviewId: soon.id,
        review: "Ward soon",
        to: "manager",
        when: "started",
        count: "4",
      }),
    ]);
    expect(await bell("bob")).toEqual([
      expect.objectContaining({
        to: "administrator",
        count: "5",
        // The owner's own role: nobody else could give it.
        alone: "1",
      }),
    ]);
    expect(await bell("ada")).toEqual([]);
    const mail = mailText(await smtp.next(at("owner")));
    expect(mail).toContain(
      '4 roles to review for the access review "Ward soon"',
    );
    expect(mail).toContain(`https://grid.example.org/reviews/${soon.id}`);
    // Not yet within three days of its end; then told again once.
    expect(await remindReviews(deps())).toBe(0);
    const later = new Date(Date.now() + 3 * DAY);
    expect(await remindReviews(deps(), later)).toBe(1);
    expect(await remindReviews(deps(), later)).toBe(0);
    expect(await bell("owner")).toContainEqual(
      expect.objectContaining({ reviewId: soon.id, when: "reminder" }),
    );
    // A review whose last day is that near: its start is its reminder.
    const near = await startReview(db, ids.ada, {
      name: "Ward tomorrow",
      dueAt: inDays(1),
      baseIds: [bases.ward],
      administration: false,
    });
    expect(await remindReviews(deps())).toBe(0);
    await db.deleteFrom("accessReviews").where("id", "=", near.id).execute();
  });

  it("closes, keeps the evidence, and takes no answer after", async () => {
    await closeReview(db, ids.ada, reviewId);
    // Where each role stood at the close stays: gil's role, unanswered,
    // taken away after the close, is still "not reviewed".
    await setTableRole(
      db,
      ids.owner,
      { id: tableId, baseId: bases.ward },
      { userId: ids.gil },
      null,
    );
    const gil = await lineOf(reviewId, "gil", bases.ward);
    expect(await answer("owner", gil, "keep")).toBe("review_closed");
    expect(await code(closeReview(db, ids.ada, reviewId))).toBe(
      "review_closed",
    );
    expect(
      (await reviewsToAnswer(db, await actor("owner"))).map((r) => r.name),
    ).toEqual(["Ward soon"]);
    const csv = await reviewCsv(db, reviewId);
    const [header, ...rows] = csv.trim().split("\r\n");
    expect(header).toBe(
      "review,base,table,email,displayName,group,role,endsAt,now,answer,answeredBy,answeredAt,note,reviewStartedBy,reviewStartedAt,reviewDueAt,reviewClosedBy,reviewClosedAt",
    );
    expect(rows).toHaveLength(9);
    expect(rows.find((row) => row.includes(at("tom")))).toMatch(
      new RegExp(
        `^Q4,Lab,,${at("tom")},tom,,viewer,,gone,remove,${at("owner")},[^,]+,Left the lab,${at("ada")},[^,]+Z,[^,]+Z,${at("ada")},[^,]+Z$`,
      ),
    );
    expect(rows.find((row) => row.includes(at("gil")))).toContain(
      ",editor,,same,,,,",
    );
  });

  it("leaves an erased person's line without their name", async () => {
    await eraseAccount(db, ids.tom, undefined);
    const lines = await readLines(
      db,
      { reviewId, show: "answered", limit: 100 },
      ids.ada,
    );
    const removed = lines.lines.find((line) => line.base === "Lab");
    expect(removed).toEqual(
      expect.objectContaining({
        userId: null,
        person: null,
        email: null,
        answer: "remove",
        role: "viewer",
      }),
    );
  });
});

describe("a review that starts again by itself", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;
  const ids = { owner: "", nina: "", ada: "", audrey: "" };
  const bases = { ward: "", lab: "", gone: "" };
  const deps = () => ({
    db,
    bus: { publish: async () => undefined },
    // No mail set up: the app alone tells.
    smtp: {},
    webOrigin: "https://grid.example.org/",
    log: () => undefined,
    keys: keyRing(randomBytes(32)),
  });
  /** When a review starts again: so many months after its start. */
  const due = async (reviewId: string, months: number) =>
    (
      await sql<{ at: Date }>`
        select started_at + make_interval(months => ${months}) as at
        from access_reviews where id = ${reviewId}::uuid
      `.execute(db)
    ).rows[0]?.at ?? new Date(Number.NaN);
  const row = (reviewId: string) =>
    db
      .selectFrom("accessReviews")
      .selectAll()
      .where("id", "=", reviewId)
      .executeTakeFirstOrThrow();
  const next = (reviewId: string) =>
    db
      .selectFrom("accessReviews")
      .selectAll()
      .where("repeatOf", "=", reviewId)
      .executeTakeFirst();
  const linesOf = (reviewId: string) =>
    db
      .selectFrom("accessReviewLines")
      .select(["scope", "baseId", "userId", "nowAtClose"])
      .where("reviewId", "=", reviewId)
      .orderBy("place")
      .execute();
  const start = (
    baseIds: string[] | null,
    repeatMonths: 1 | 3 | null,
    administration = false,
  ) =>
    startReview(db, ids.ada, {
      name: "Quarterly",
      dueAt: inDays(10),
      baseIds,
      administration,
      repeatMonths,
    });
  const audits = (held: boolean) =>
    withAudit(db, { userId: ids.ada, source: "test" }, (tx) =>
      setInstanceAttribution(tx, {
        userId: ids.audrey,
        role: "auditor",
        held,
        givenBy: ids.ada,
      }),
    );

  beforeAll(async () => {
    const created = await createTestDatabase("access_reviews_again");
    db = created.db;
    close = created.close;
    for (const name of Object.keys(ids) as Array<keyof typeof ids>) {
      ids[name] = (
        await db
          .insertInto("users")
          .values({
            email: `again-${name}-${suffix}@example.org`,
            displayName: name,
          })
          .returning("id")
          .executeTakeFirstOrThrow()
      ).id;
    }
    for (const name of Object.keys(bases) as Array<keyof typeof bases>) {
      bases[name] = (await insertBase(db, ids.owner, { name })).id;
      await setMemberRole(db, ids.owner, {
        baseId: bases[name],
        userId: ids.nina,
        role: "viewer",
      });
    }
    await withAudit(db, { userId: ids.ada, source: "test" }, (tx) =>
      setInstanceAttribution(tx, {
        userId: ids.ada,
        role: "administrator",
        held: true,
      }),
    );
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("starts so many months after its start, once, and closes the one before", async () => {
    const first = await start(null, 3);
    const at = await due(first.id, 3);
    expect(await reviewsToStartAgain(db, new Date())).toEqual([]);
    expect(await reviewsToStartAgain(db, new Date(at.getTime() - DAY))).toEqual(
      [],
    );
    expect(await startReviewsAgain(deps(), new Date(at.getTime() - DAY))).toBe(
      0,
    );
    expect(await next(first.id)).toBeUndefined();

    expect(await startReviewsAgain(deps(), at)).toBe(1);
    const before = await row(first.id);
    const again = await next(first.id);
    // The same review, in nobody's name, with as long to answer.
    expect(again).toMatchObject({
      name: "Quarterly",
      baseIds: null,
      administration: false,
      startedBy: null,
      startedAt: at,
      repeatMonths: 3,
      closedAt: null,
    });
    expect(
      (again?.dueAt.getTime() ?? 0) - (again?.startedAt.getTime() ?? 0),
    ).toBe(before.dueAt.getTime() - before.startedAt.getTime());
    expect(await linesOf(again?.id ?? "")).toHaveLength(first.lines);
    // The one before is closed by nobody, its roles kept where they stood.
    expect(before).toMatchObject({ closedAt: at, closedBy: null });
    expect(
      new Set((await linesOf(first.id)).map((line) => line.nowAtClose)),
    ).toEqual(new Set(["same"]));
    expect(await readReview(db, first.id)).toMatchObject({
      repeatMonths: 3,
      repeatedAs: again?.id,
      startsAgainAt: null,
    });
    expect(await readReview(db, again?.id ?? "")).toMatchObject({
      repeatOf: first.id,
      repeatedAs: null,
      startsAgainAt: (await due(again?.id ?? "", 3)).toISOString(),
    });

    // Asked again, at once or by another pass: nothing more starts.
    expect(await reviewsToStartAgain(db, at)).toEqual([]);
    expect(await startReviewsAgain(deps(), at)).toBe(0);
    expect(await startReviewAgain(db, first.id, at)).toBeNull();
    expect(
      await db
        .selectFrom("accessReviews")
        .select("id")
        .where("repeatOf", "=", first.id)
        .execute(),
    ).toHaveLength(1);

    // Whoever has lines to answer is told, as for one started by hand.
    const told = await db
      .selectFrom("notifications")
      .select(["userId", "data"])
      .where("kind", "=", "access_review")
      .execute();
    const toldOfIt = told.filter(
      (notice) => (notice.data as { reviewId?: string }).reviewId === again?.id,
    );
    // Nobody started it: the administrator who set it is told as the others.
    expect(new Set(toldOfIt.map((notice) => notice.userId))).toEqual(
      new Set([ids.owner, ids.ada]),
    );
    expect(toldOfIt).toMatchObject([
      { data: { when: "started" } },
      { data: { when: "started" } },
    ]);
    await setReviewRepeat(db, again?.id ?? "", null);
  });

  it("leaves a closed review closed as it was, and starts from it all the same", async () => {
    const first = await start([bases.ward], 1);
    await closeReview(db, ids.ada, first.id);
    const closed = await row(first.id);
    const at = await due(first.id, 1);
    expect(await startReviewAgain(db, first.id, at)).toMatchObject({
      name: "Quarterly",
    });
    expect(await row(first.id)).toMatchObject({
      closedAt: closed.closedAt,
      closedBy: ids.ada,
    });
    await setReviewRepeat(db, (await next(first.id))?.id ?? "", null);
  });

  it("sets the pace on the latest review alone", async () => {
    const first = await start([bases.ward], 1);
    await startReviewAgain(db, first.id, await due(first.id, 1));
    const again = (await next(first.id))?.id ?? "";
    expect(await code(setReviewRepeat(db, first.id, 3))).toBe(
      "review_repeated",
    );
    expect(await code(setReviewRepeat(db, ids.ada, 3))).toBe("no_row");
    await setReviewRepeat(db, again, 3);
    expect((await row(again)).repeatMonths).toBe(3);
    expect((await row(first.id)).repeatMonths).toBe(1);
    // No longer: nothing starts from it, however late.
    await setReviewRepeat(db, again, null);
    const late = await due(again, 12);
    expect(await reviewsToStartAgain(db, late)).not.toContain(again);
    expect(await startReviewAgain(db, again, late)).toBeNull();
    expect(await next(again)).toBeUndefined();
  });

  it("covers the bases still there, and stops once none is left", async () => {
    const first = await start([bases.ward, bases.gone], 1);
    const only = await start([bases.gone], 1);
    await trashBase(db, ids.owner, bases.gone);
    await startReviewAgain(db, first.id, await due(first.id, 1));
    const again = await next(first.id);
    expect(again?.baseIds).toEqual([bases.ward]);
    expect(
      new Set((await linesOf(again?.id ?? "")).map((line) => line.baseId)),
    ).toEqual(new Set([bases.ward]));
    await setReviewRepeat(db, again?.id ?? "", null);

    // Nothing left of what it covered: it stays as it is and repeats no more.
    expect(
      await startReviewAgain(db, only.id, await due(only.id, 1)),
    ).toBeNull();
    expect(await next(only.id)).toBeUndefined();
    expect(await row(only.id)).toMatchObject({
      repeatMonths: null,
      closedAt: null,
    });
  });

  it("keeps to the roles of Administration when its bases went, and waits while there is none", async () => {
    await audits(true);
    const first = await start([bases.lab], 1, true);
    await trashBase(db, ids.owner, bases.lab);
    await audits(false);
    const at = await due(first.id, 1);
    // No role to review now: nothing is kept, the one before stays open.
    const reviews = async () =>
      (await db.selectFrom("accessReviews").select("id").execute()).length;
    const count = await reviews();
    expect(await startReviewAgain(db, first.id, at)).toBeNull();
    expect(await reviews()).toBe(count);
    expect(await row(first.id)).toMatchObject({
      repeatMonths: 1,
      closedAt: null,
    });
    expect(await reviewsToStartAgain(db, at)).toContain(first.id);

    await audits(true);
    expect(await startReviewAgain(db, first.id, at)).not.toBeNull();
    const again = await next(first.id);
    expect(again?.baseIds).toEqual([]);
    expect(await linesOf(again?.id ?? "")).toMatchObject([
      { scope: "instance", baseId: null, userId: ids.audrey },
    ]);
    expect((await row(first.id)).closedAt).toEqual(at);
  });
});
