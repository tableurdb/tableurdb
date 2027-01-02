/**
 * What an erased account leaves in the notices other people were sent.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";
import { eraseAccount } from "./erasure.js";

const suffix = randomBytes(4).toString("hex");

describe("the notices about an erased account", () => {
  let db: Database;
  let close: (() => Promise<void>) | undefined;

  const person = async (displayName: string) =>
    (
      await db
        .insertInto("users")
        .values({
          email: `${displayName.toLowerCase()}-${suffix}@example.org`,
          displayName,
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;

  beforeAll(async () => {
    ({ db, close } = await createTestDatabase("erasure"));
  }, 120_000);

  afterAll(async () => {
    await close?.();
  });

  it("stay, without the name, in the app and in the digest", async () => {
    const reader = await person("Reader");
    const leaving = await person("Leaving");
    const staying = await person("Staying");
    const about = (
      name: string,
      userId: string,
    ): Array<{
      kind: "account_locked" | "role_ending" | "acting_as_bases";
      data: Record<string, string>;
    }> => [
      { kind: "account_locked", data: { name, userId } },
      {
        kind: "role_ending",
        data: { scope: "base", base: "Lab", role: "editor", name },
      },
      {
        kind: "acting_as_bases",
        data: { person: name, bases: "Lab", reason: "Support" },
      },
    ];
    for (const [name, id] of [
      ["Leaving", leaving],
      ["Staying", staying],
    ] as const) {
      await db
        .insertInto("notifications")
        .values(about(name, id).map((item) => ({ userId: reader, ...item })))
        .execute();
      await db
        .insertInto("notificationDigestItems")
        .values({
          userId: reader,
          event: "account_locked",
          period: "weekly",
          payload: { name, userId: id, subject: `${name}'s account is locked` },
        })
        .execute();
    }
    // A role they gave: the subject its mail had names them, whom it went
    // to does not.
    const link = "https://grid.example.org/b/1/settings";
    await db
      .insertInto("notificationDigestItems")
      .values({
        userId: reader,
        event: "role_given",
        period: "weekly",
        payload: {
          base: "Lab",
          name: "Staying",
          link,
          subject: 'Leaving gave Staying a role on "Lab"',
          actorId: leaving,
        },
      })
      .execute();
    // An automation of that name is not the person.
    await db
      .insertInto("notifications")
      .values({
        userId: reader,
        kind: "automation",
        data: { name: "Leaving", message: "Done" },
      })
      .execute();

    await eraseAccount(db, leaving, undefined);

    const kept = await db
      .selectFrom("notifications")
      .select(["kind", "data"])
      .where("userId", "=", reader)
      .execute();
    // Written together, they have no order of their own.
    expect(kept).toHaveLength(7);
    expect(kept).toEqual(
      expect.arrayContaining([
        { kind: "account_locked", data: {} },
        {
          kind: "role_ending",
          data: { scope: "base", base: "Lab", role: "editor" },
        },
        { kind: "acting_as_bases", data: { bases: "Lab", reason: "Support" } },
        ...about("Staying", staying),
        { kind: "automation", data: { name: "Leaving", message: "Done" } },
      ]),
    );
    const digest = await db
      .selectFrom("notificationDigestItems")
      .select("payload")
      .where("userId", "=", reader)
      .orderBy("createdAt")
      .execute();
    expect(digest.map((item) => item.payload)).toEqual([
      {},
      {
        name: "Staying",
        userId: staying,
        subject: "Staying's account is locked",
      },
      { base: "Lab", link, actorId: leaving },
    ]);
  });
});
