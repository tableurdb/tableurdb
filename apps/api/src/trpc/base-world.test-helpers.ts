import { randomBytes } from "node:crypto";
import type { Database } from "@tableurdb/db";
import { keyRing } from "../auth/key-ring.js";
import { withAudit } from "../data/audit-context.js";
import { bindRole } from "../data/members.js";
import type { Env } from "../env.js";
import { createTestDatabase } from "../test-database.js";
import {
  browserFactory,
  enrollTotp,
  signUpProved,
  type TestBrowser,
} from "./caller.test-helpers.js";

export const PASSWORD = "correct horse battery staple";

/** A migrated database with a base, its owner, and a viewer of it. */
export type BaseWorld = {
  db: Database;
  close: () => Promise<void>;
  /** The instance's first account, with a second factor: the base's owner. */
  owner: TestBrowser;
  ownerId: string;
  /** An account given the viewer's role on the base. */
  viewer: TestBrowser;
  viewerId: string;
  baseId: string;
};

/**
 * A base on a fresh database (`name` names the database), made by its
 * owner, who signed in first and has a second factor, and read by a
 * viewer: the world of a test of what a base's readers are given.
 */
export async function baseWorld(
  name: string,
  baseName: string,
  /** What its instance is set to besides: a mail server, say. */
  more: Partial<Env> = {},
): Promise<BaseWorld> {
  const { db, close } = await createTestDatabase(name);
  const env = {
    AUTH_ENCRYPTION_KEY: keyRing(randomBytes(32)),
    PUBLIC_URL: "https://grid.example.org",
    ...more,
  } as unknown as Env;
  const hub = {
    closeUser: () => 0,
    closeAllBut: () => 0,
    closeSession: () => 0,
  };
  const browser = browserFactory({ db: () => db, env, hub });
  const owner = browser();
  const viewer = browser();
  const suffix = randomBytes(6).toString("hex");
  await owner.signUpFirst({
    email: `owner-${suffix}@example.org`,
    displayName: "Olive Owner",
    password: PASSWORD,
  });
  await enrollTotp(owner);
  const ownerId = (
    await db
      .selectFrom("users")
      .select("id")
      .where("email", "=", `owner-${suffix}@example.org`)
      .executeTakeFirstOrThrow()
  ).id;
  const viewerId = await signUpProved(viewer, db, {
    email: `viewer-${suffix}@example.org`,
    displayName: "Vera Viewer",
    password: PASSWORD,
  });
  const baseId = (await owner.call().catalog.createBase({ name: baseName })).id;
  await withAudit(db, { userId: ownerId, source: "web" }, (tx) =>
    bindRole(tx, viewerId, "viewer", baseId),
  );
  return { db, close, owner, ownerId, viewer, viewerId, baseId };
}
