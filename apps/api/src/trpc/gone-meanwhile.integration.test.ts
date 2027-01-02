/**
 * What someone else takes away while another page gives it, or has already
 * taken away: said by its name, or done, never an internal error.
 */
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withAudit } from "../data/audit-context.js";
import {
  type BaseWorld,
  baseWorld,
  PASSWORD,
} from "./base-world.test-helpers.js";
import { errorCode } from "./caller.test-helpers.js";

let world: BaseWorld;
let tableId = "";
let viewerEmail = "";
const call = () => world.owner.call();

beforeAll(async () => {
  world = await baseWorld("gone_meanwhile", "Shop");
  await call().admin.stepUp({ password: PASSWORD });
  const table = await call().catalog.createTable({
    baseId: world.baseId,
    name: "People",
    columns: [{ name: "name", label: "Name", fieldType: "text" }],
  });
  tableId = table.id;
  const viewer = await world.db
    .selectFrom("users")
    .select("email")
    .where("id", "=", world.viewerId)
    .executeTakeFirstOrThrow();
  viewerEmail = viewer.email;
}, 120_000);

afterAll(async () => {
  await world.close();
});

const newRole = () =>
  call().admin.roles.create({
    name: `Role ${randomUUID()}`,
    permissions: ["rows.read"],
  });
const newGroup = () =>
  call().admin.groups.create({ displayName: `Group ${randomUUID()}` });

describe("a role or a group deleted while it is given", () => {
  /** Its deletion is under way, and ends once what gives it waits for it. */
  const given = async (
    gone: "groups" | "madeRoles",
    id: string,
    give: () => Promise<unknown>,
  ) => {
    let asked: Promise<string> | undefined;
    await withAudit(
      world.db,
      { userId: world.ownerId, source: "web" },
      async (tx) => {
        await tx.deleteFrom(gone).where("id", "=", id).execute();
        asked = errorCode(give());
        await vi.waitFor(
          async () => {
            const { rows } = await sql`
              select 1 from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'
            `.execute(world.db);
            expect(rows).toHaveLength(1);
          },
          { timeout: 10_000, interval: 25 },
        );
      },
    );
    return asked;
  };

  it.each([
    [
      "to a member",
      (role: string) =>
        call().catalog.grant({
          baseId: world.baseId,
          email: viewerEmail,
          role,
        }),
    ],
    [
      "by an invitation",
      (role: string) =>
        call().catalog.invite({
          baseId: world.baseId,
          email: "nobody@example.org",
          role,
        }),
    ],
  ])("says that the role given %s no longer exists", async (_, give) => {
    const { id } = await newRole();
    expect(await given("madeRoles", id, () => give(id))).toBe("unknown_role");
  });

  it.each([
    [
      "given a role on a base",
      (groupId: string) =>
        call().catalog.setGroupRole({
          baseId: world.baseId,
          groupId,
          role: "editor",
        }),
    ],
    [
      "given a role on a table",
      (groupId: string) =>
        call().catalog.setTableRole({ tableId, groupId, role: "editor" }),
    ],
    [
      "given a member",
      (groupId: string) =>
        call().admin.groups.addMember({ groupId, userId: world.viewerId }),
    ],
  ])("says that the group %s no longer exists", async (_, give) => {
    const { id } = await newGroup();
    expect(await given("groups", id, () => give(id))).toBe("unknown_group");
  });
});

describe("what is asked to be taken away, and already is", () => {
  it("is done, for each kind of access", async () => {
    const token = await call().auth.createToken({ name: "Mine", days: 1 });
    const scim = await call().admin.scim.createToken({ name: "Directory" });
    const mine = () => call().auth.revokeToken({ tokenId: token.id });
    const directory = () => call().admin.scim.revokeToken({ tokenId: scim.id });
    for (const revoke of [
      mine,
      mine,
      () => call().admin.access.revoke({ id: token.id }),
      directory,
      directory,
    ]) {
      expect(await errorCode(revoke())).toBe("ok");
    }
  });

  it("is refused where there never was one", async () => {
    const id = randomUUID();
    expect(await errorCode(call().auth.revokeToken({ tokenId: id }))).toBe(
      "no_row",
    );
    expect(await errorCode(call().admin.access.revoke({ id }))).toBe("no_row");
    expect(
      await errorCode(call().admin.scim.revokeToken({ tokenId: id })),
    ).toBe("not_found");
  });
});
