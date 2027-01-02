/**
 * Roles an administrator makes of the permissions of a base (ADR 0128):
 * a name and the acts it gives. An attribution (a person's or a group's,
 * ADR 0131) and an invitation keep one of the four in `role` or a made
 * role in `made_role_id`, never both; every read of what one gives goes
 * through `givenOf`.
 */
import {
  AppError,
  type Binding,
  type ColumnAccess,
  type ColumnAclEntry,
  filterGroupSchema,
  type FilterGroup,
  type Given,
  type Grant,
  madePermissions,
  mayGive,
  type MadeRole,
  type MadeRoleChange,
  type Permission,
  ROLES,
  type Role,
  ownValue,
  withNames,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { withAudit } from "./audit-context.js";
import { violatedUnique } from "./pg-error.js";

/** The columns of a made role a read joins as `m` beside what it reads. */
export const MADE_COLUMNS = [
  "m.id as madeId",
  "m.name as madeName",
  "m.permissions as madePermissions",
] as const;

export type GivenRow = {
  role: Role | null;
  madeId: string | null;
  madeName: string | null;
  madePermissions: string[] | null;
};

/** What a row gives: one of the four, or its made role as it stands now. */
export function givenOf(row: GivenRow): Given | null {
  if (row.role !== null) return row.role;
  if (row.madeId === null || row.madeName === null) return null;
  return {
    id: row.madeId,
    name: row.madeName,
    // The table's check keeps the list a valid one; anything else gives
    // nothing rather than a guess.
    permissions: madePermissions(row.madePermissions ?? []) ?? [],
  };
}

/** A filter no row passes. */
const NO_ROW: FilterGroup = { conjunction: "or", conditions: [] };

const ACCESSES: ReadonlySet<string> = new Set(["hide", "read", "write"]);

/** The rows a stored rule reaches: one that no longer parses, none. */
export function rowsOf(stored: unknown): FilterGroup | null {
  if (stored === null || stored === undefined) return null;
  const parsed = filterGroupSchema.safeParse(stored);
  return parsed.success ? parsed.data : NO_ROW;
}

/**
 * A field's entry in a stored rule: its access, or its access on some of
 * the rule's rows (ADR 0145).
 */
export type StoredFieldAccess =
  string | { access?: unknown; rows?: unknown } | null | undefined;

/** Each field's access a stored rule says: anything else hides it. */
export function fieldsOf(
  stored: Readonly<Record<string, StoredFieldAccess>> | null | undefined,
): Record<string, ColumnAccess> | null {
  if (!stored) return null;
  const fields: Record<string, ColumnAccess> = {};
  for (const [column, entry] of Object.entries(stored)) {
    const access =
      typeof entry === "object" && entry !== null ? entry.access : entry;
    fields[column] =
      typeof access === "string" && ACCESSES.has(access)
        ? (access as ColumnAccess)
        : "hide";
  }
  return fields;
}

/**
 * The rows of its own on which a stored rule shows each field it gives on
 * some of them only: a condition that no longer parses, on none.
 */
export function fieldRowsOf(
  stored: Readonly<Record<string, StoredFieldAccess>> | null | undefined,
): Record<string, FilterGroup> | null {
  if (!stored) return null;
  const rows: Record<string, FilterGroup> = {};
  for (const [column, entry] of Object.entries(stored)) {
    if (typeof entry !== "object" || entry === null) continue;
    rows[column] = rowsOf(entry.rows) ?? NO_ROW;
  }
  return Object.keys(rows).length > 0 ? rows : null;
}

/** A stored rule's fields as a rule lists them, by name. */
export function aclColumnsOf(
  stored: Readonly<Record<string, StoredFieldAccess>> | null | undefined,
): ColumnAclEntry[] | null {
  const fields = fieldsOf(stored);
  if (!fields) return null;
  const rows = fieldRowsOf(stored);
  return Object.entries(fields)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([column, access]) => {
      const where = ownValue(rows, column);
      return where && access !== "hide"
        ? { column, access, rows: where }
        : { column, access };
    });
}

/** A rule's fields as they are stored: none for a rule that names none. */
export function storedFieldAccess(
  columns: readonly ColumnAclEntry[] | undefined,
): Record<
  string,
  "hide" | "read" | "write" | { access: "read" | "write"; rows: FilterGroup }
> | null {
  if (!columns?.length) return null;
  return Object.fromEntries(
    columns.map((entry) => [
      entry.column,
      entry.rows && entry.access !== "hide"
        ? { access: entry.access, rows: entry.rows }
        : entry.access,
    ]),
  );
}

/** Bindings as the rules read them, from rows joined with their made role. */
export function bindingsFrom(
  rows: ReadonlyArray<
    GivenRow & {
      scope: string;
      scopeId: string | null;
      rowFilter?: unknown;
      fieldAccess?: Readonly<Record<string, StoredFieldAccess>> | null;
      viewIds?: readonly string[] | null;
    }
  >,
): Binding[] {
  const bindings: Binding[] = [];
  for (const row of rows) {
    // A role of Administration gives nothing on a base or a table.
    if (row.scope !== "base" && row.scope !== "table") continue;
    if (row.scopeId === null) continue;
    const role = givenOf(row);
    if (role === null) continue;
    const rows = rowsOf(row.rowFilter);
    const fields = fieldsOf(row.fieldAccess);
    const fieldRows = fieldRowsOf(row.fieldAccess);
    bindings.push({
      role,
      scope: row.scope,
      scopeId: row.scopeId,
      ...(rows ? { rows } : {}),
      ...(fields ? { fields } : {}),
      ...(fieldRows ? { fieldRows } : {}),
      ...(row.viewIds != null ? { views: row.viewIds } : {}),
    });
  }
  return bindings;
}

/** One of the four by its key, a made role by its id: what a list selects. */
export function givenKey(given: Given | null): string | null {
  if (given === null) return null;
  return typeof given === "string" ? given : given.id;
}

/** One of the four by its key, a made role by its name: what a notice says. */
export function givenName(given: Given): string {
  return typeof given === "string" ? given : given.name;
}

/** The columns that keep what is given. */
export type GivenColumns = { role: Role | null; madeRoleId: string | null };

export function givenColumns(given: Given): GivenColumns {
  return typeof given === "string"
    ? { role: given, madeRoleId: null }
    : { role: null, madeRoleId: given.id };
}

/**
 * What someone asks to give, refused when it gives more than the giver
 * holds on that base (ADR 0128).
 */
export async function givenBy(
  db: Pick<Database, "selectFrom">,
  giver: Grant,
  value: string,
): Promise<Given> {
  const given = await resolveGiven(db, value);
  assertMayTouch(giver, given);
  return given;
}

/**
 * Whoever changes or takes away someone's role must be able to give it:
 * a role beyond the giver's own is theirs only to see.
 */
export function assertMayTouch(giver: Grant, held: Given | null): void {
  if (held !== null && !mayGive(giver, held)) {
    throw new AppError("role_beyond_reach");
  }
}

/** A person's own role on a base or a table, without a group's. */
export async function ownGiven(
  db: Pick<Database, "selectFrom">,
  userId: string,
  scope: "base" | "table",
  scopeId: string,
): Promise<Given | null> {
  const row = await db
    .selectFrom("attributions as a")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select(["a.role", ...MADE_COLUMNS])
    .where("a.userId", "=", userId)
    .where("a.scope", "=", scope)
    .where("a.scopeId", "=", scopeId)
    .executeTakeFirst();
  return row ? givenOf(row) : null;
}

/** The role an invitation to a base offers, if it is one of the base's. */
export async function invitationGiven(
  db: Pick<Database, "selectFrom">,
  invitationId: string,
  baseId: string,
): Promise<Given | null> {
  const row = await db
    .selectFrom("invitations as i")
    .leftJoin("madeRoles as m", "m.id", "i.madeRoleId")
    .select(["i.role", ...MADE_COLUMNS])
    .where("i.id", "=", invitationId)
    .where("i.baseId", "=", baseId)
    .executeTakeFirst();
  return row ? givenOf(row) : null;
}

/** The role a group holds on a base or a table, if any. */
export async function groupGiven(
  db: Pick<Database, "selectFrom">,
  groupId: string,
  scope: "base" | "table",
  scopeId: string,
): Promise<Given | null> {
  const row = await db
    .selectFrom("attributions as a")
    .leftJoin("madeRoles as m", "m.id", "a.madeRoleId")
    .select(["a.role", ...MADE_COLUMNS])
    .where("a.groupId", "=", groupId)
    .where("a.scope", "=", scope)
    .where("a.scopeId", "=", scopeId)
    .executeTakeFirst();
  return row ? givenOf(row) : null;
}

/** What someone asks to give: one of the four, or a made role by its id. */
export async function resolveGiven(
  db: Pick<Database, "selectFrom">,
  value: string,
): Promise<Given> {
  if ((ROLES as readonly string[]).includes(value)) return value as Role;
  const made = await db
    .selectFrom("madeRoles")
    .select(["id", "name", "permissions"])
    .where("id", "=", value)
    .executeTakeFirst();
  if (!made) throw new AppError("unknown_role");
  return {
    id: made.id,
    name: made.name,
    permissions: madePermissions(made.permissions) ?? [],
  };
}

/** Every made role, by name: what a list of roles to give offers. */
export async function madeRoleChoices(db: Database): Promise<MadeRole[]> {
  const rows = await db
    .selectFrom("madeRoles")
    .select(["id", "name", "permissions"])
    .orderBy("name")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    permissions: madePermissions(row.permissions) ?? [],
  }));
}

export type MadeRoleListed = MadeRole & {
  /** Bindings, groups' roles and waiting invitations that hold it. */
  holders: number;
  updatedAt: Date;
};

/** Every made role, by name, with how many hold it. */
export async function listMadeRoles(db: Database): Promise<MadeRoleListed[]> {
  const rows = await db
    .selectFrom("madeRoles as m")
    .select((eb) => [
      "m.id",
      "m.name",
      "m.permissions",
      "m.updatedAt",
      eb
        .selectFrom("attributions as a")
        .select(eb.fn.countAll<string>().as("n"))
        .whereRef("a.madeRoleId", "=", "m.id")
        .as("bindings"),
      eb
        .selectFrom("invitations as i")
        .select(eb.fn.countAll<string>().as("n"))
        .whereRef("i.madeRoleId", "=", "m.id")
        .where("i.acceptedAt", "is", null)
        .where("i.expiresAt", ">", new Date())
        .as("waiting"),
    ])
    .orderBy("m.name")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    permissions: madePermissions(row.permissions) ?? [],
    updatedAt: row.updatedAt,
    holders: Number(row.bindings ?? 0) + Number(row.waiting ?? 0),
  }));
}

function checked(permissions: readonly Permission[]): Permission[] {
  const kept = madePermissions(permissions);
  if (!kept) throw new AppError("invalid_permissions");
  return kept;
}

/** Two makers who chose one name at once: the second hears it is taken. */
function nameTaken(error: unknown): never {
  if (violatedUnique(error) === "made_roles_name") {
    throw new AppError("role_name_taken", { cause: error });
  }
  throw error;
}

/** Makes a role, under the administrator's name on the change trail. */
export async function createMadeRole(
  db: Database,
  actorId: string,
  input: { name: string; permissions: readonly Permission[] },
): Promise<MadeRole> {
  const permissions = checked(input.permissions);
  return withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    await assertNameFree(tx, input.name, null);
    const made = await tx
      .insertInto("madeRoles")
      .values({ name: input.name, permissions, createdBy: actorId })
      .returning(["id", "name"])
      .executeTakeFirstOrThrow()
      .catch(nameTaken);
    return { id: made.id, name: made.name, permissions };
  });
}

/**
 * Renames a role or changes what it gives: everyone who holds it holds
 * the new set at once. Each permission stands by itself: one that is not
 * named stays as it is, whoever set it (ADR 0311).
 */
export async function updateMadeRole(
  db: Database,
  actorId: string,
  input: MadeRoleChange,
): Promise<MadeRole> {
  return withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    const held = await tx
      .selectFrom("madeRoles")
      .select(["name", "permissions"])
      .where("id", "=", input.id)
      .forUpdate()
      .executeTakeFirst();
    if (!held) throw new AppError("unknown_role");
    const given = madePermissions(held.permissions) ?? [];
    const permissions = input.permissions
      ? checked(withNames(given, input.permissions))
      : given;
    const name = input.name ?? held.name;
    if (name !== held.name) await assertNameFree(tx, name, input.id);
    await tx
      .updateTable("madeRoles")
      .set({ name, permissions, updatedAt: new Date() })
      .where("id", "=", input.id)
      .execute()
      .catch(nameTaken);
    return { id: input.id, name, permissions };
  });
}

/**
 * Deletes a role nobody holds and no invitation waits with. Invitations
 * taken or expired that named it go with it.
 */
export async function deleteMadeRole(
  db: Database,
  actorId: string,
  id: string,
): Promise<void> {
  await withAudit(db, { userId: actorId, source: "web" }, async (tx) => {
    const role = await tx
      .selectFrom("madeRoles")
      .select("id")
      .where("id", "=", id)
      .forUpdate()
      .executeTakeFirst();
    if (!role) throw new AppError("unknown_role");
    const [bound, waiting] = await Promise.all([
      tx
        .selectFrom("attributions")
        .select("id")
        .where("madeRoleId", "=", id)
        .limit(1)
        .executeTakeFirst(),
      tx
        .selectFrom("invitations")
        .select("id")
        .where("madeRoleId", "=", id)
        .where("acceptedAt", "is", null)
        .where("expiresAt", ">", new Date())
        .limit(1)
        .executeTakeFirst(),
    ]);
    if (bound || waiting) throw new AppError("role_in_use");
    await tx.deleteFrom("madeRoles").where("id", "=", id).execute();
  });
}

async function assertNameFree(
  tx: Pick<Database, "selectFrom">,
  name: string,
  except: string | null,
): Promise<void> {
  // The four keep their names too, as the API gives them.
  if ((ROLES as readonly string[]).includes(name.toLowerCase())) {
    throw new AppError("role_name_taken");
  }
  let query = tx
    .selectFrom("madeRoles")
    .select("id")
    .where((eb) => eb(eb.fn("lower", ["name"]), "=", name.toLowerCase()));
  if (except) query = query.where("id", "<>", except);
  if (await query.executeTakeFirst()) throw new AppError("role_name_taken");
}
