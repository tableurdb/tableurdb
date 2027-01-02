import { createHash } from "node:crypto";
import { holdsAnyInstanceRole, isAdminOf } from "./instance-roles.js";
import {
  AppError,
  type Binding,
  can,
  effectiveTableRole,
  enrollmentGate,
  tableRules,
  takingOut,
  tokenGiven,
  roleFor,
} from "@tableurdb/core";
import { granted } from "../access/declaration.js";
import type { Database } from "@tableurdb/db";
import { readGateSettings } from "../settings.js";
import type { Acting } from "../data/acting-context.js";
import {
  findSession,
  findSessionUser,
  type SessionUser,
  withActingRights,
} from "./session.js";
import { findApiToken, namesApiToken, type TokenScope } from "./tokens.js";
import {
  openBasesOf,
  sessionBindings,
  withOpenBases,
} from "../data/emergency-access.js";
import { liveBase, liveTable } from "../data/live.js";
import { attributionsOf, attributionsOfOne } from "../data/attributions.js";
import {
  factorColumns,
  type FactorMethod,
  type Factors,
  factorsIn,
  readFactors,
} from "./factors.js";

type GridDecision = "ok" | "denied" | "enroll";

/**
 * What reaches an account now (ADR 0131): its attributions and its
 * groups', a made role's with what it gives now (ADR 0128).
 */
export async function loadBindings(
  db: Pick<Database, "selectFrom">,
  userId: string,
): Promise<Binding[]> {
  return attributionsOfOne(db, userId);
}

/**
 * Who calls, as far as the roles that reach a table go: a person's own
 * session (`actingAs`, the person an administrator acts as, ADR 0091), one
 * of their tokens as it was given, or what someone made that acts in their
 * name without them (a link, a feed, an automation, a webhook).
 */
export type Caller =
  | {
      session: {
        id: string;
        isAdmin: boolean;
        actingAs?: { id: string } | null;
      };
    }
  | { token: TokenScope; userId: string }
  | { author: string };

export type Reach = {
  /** The roles the account holds, as the policy of second factors counts them. */
  held: Binding[];
  /** The roles it reaches tables with. */
  bindings: Binding[];
};

/**
 * The roles a caller reaches tables with, written once for every way in
 * (ADR 0131). A session reads too the bases its administrator has open
 * (ADR 0074), but not while they act as someone, who has only their own
 * roles. A token keeps to the account's roles, narrowed to what it was
 * given. What someone made reaches nothing while their account is
 * disabled: it does nothing then, and stays.
 */
export async function reachOf(db: Database, caller: Caller): Promise<Reach> {
  if ("author" in caller) {
    const active = await db
      .selectFrom("users")
      .select("id")
      .where("id", "=", caller.author)
      .where("disabledAt", "is", null)
      .executeTakeFirst();
    const held = active ? await loadBindings(db, caller.author) : [];
    return { held, bindings: [...held] };
  }
  if ("token" in caller) {
    const held = await loadBindings(db, caller.userId);
    return { held, bindings: await scopeBindings(db, held, caller.token) };
  }
  const { session } = caller;
  const held = await loadBindings(db, session.actingAs?.id ?? session.id);
  return {
    held,
    bindings: session.actingAs
      ? [...held]
      : await sessionBindings(db, session, held),
  };
}

/**
 * The second factors an account's sign-in asks for. A code by email (ADR
 * 0085) is one for anyone who holds no role of Administration. For who
 * holds one it is asked only while they have no other (ADR 0163): the
 * policy does not count it, but without it their password alone would
 * open the account, and let another factor be set up. It stays listed
 * while mail is down: the second step is never skipped.
 */
function askedFactors({ own, email, administration }: Factors): FactorMethod[] {
  const asksEmail = email && (!administration || own.length === 0);
  return asksEmail ? [...own, "email"] : own;
}

/**
 * Whether the policy counts a second factor of the account's own: never a
 * code by email for who holds a role of Administration, since the mailbox
 * it reaches is the one a password is reset from.
 */
function countsFactor({ own, email, administration }: Factors): boolean {
  return own.length > 0 || (email && !administration);
}

/** The second factors an account's sign-in asks for (`askedFactors`). */
export async function factorMethods(
  db: Database,
  userId: string,
): Promise<FactorMethod[]> {
  return askedFactors(await readFactors(db, userId));
}

/** Those, and whether the policy counts one (`countsFactor`). */
export function factorStateOf(factors: Factors): {
  methods: FactorMethod[];
  enrolled: boolean;
} {
  return { methods: askedFactors(factors), enrolled: countsFactor(factors) };
}

/** The same, of an account whose factors no statement has read yet. */
export async function factorState(
  db: Database,
  userId: string,
): Promise<{ methods: FactorMethod[]; enrolled: boolean }> {
  return factorStateOf(await readFactors(db, userId));
}

/**
 * Whether the policy wants this account to confirm a second factor before
 * working (ADR 0043). With `ssoMfa: "provider"`, an account that signs in
 * only through the identity provider counts as enrolled: its provider
 * asked for the second factor. `known` is the account's factors when the
 * statement that read the account read them too (its session's, its
 * token's): they are not asked again.
 */
export async function mfaGate(
  db: Database,
  user: { id: string },
  bindings: readonly Binding[],
  creatingBase = false,
  known?: Factors,
): Promise<"ok" | "enroll"> {
  const policy = await readGateSettings(db);
  const factors = known ?? (await readFactors(db, user.id));
  // A program has no second factor to give: its token is all it is known by.
  if (factors.program || countsFactor(factors)) return "ok";
  const providerFactor =
    policy.ssoMfa === "provider" &&
    !(await db
      .selectFrom("passwordHashes")
      .select("userId")
      .where("userId", "=", user.id)
      .executeTakeFirst());
  return enrollmentGate({
    bindings,
    factors: 0,
    creatingBase,
    administration: factors.administration,
    scope: policy.mfaScope,
    providerFactor,
  });
}

export async function assertEnrolled(
  db: Database,
  user: { id: string },
  bindings: readonly Binding[],
  creatingBase = false,
  known?: Factors,
): Promise<void> {
  if ((await mfaGate(db, user, bindings, creatingBase, known)) === "enroll") {
    throw new AppError("mfa_enrollment_required");
  }
}

/** During maintenance only administrators work (ADR 0042). */
export async function assertNotInMaintenance(
  db: Database,
  user: SessionUser,
): Promise<void> {
  if (!user.isAdmin && (await readGateSettings(db)).maintenance) {
    throw new AppError("instance_maintenance");
  }
}

/**
 * Of these ids, the bases outside the trash, each with its tables outside
 * the trash. A base's channel opens to a role on it or on one of those
 * tables, as a base is reached (`basesReached`): one in the trash says
 * nothing to anyone, as its pages do not.
 */
async function liveBasesAmong(
  db: Database,
  ids: readonly string[],
): Promise<Map<string, string[]>> {
  const bases = new Map<string, string[]>();
  if (ids.length === 0) return bases;
  const rows = await db
    .selectFrom("bases as b")
    .leftJoin("dataTables as t", (join) =>
      join.onRef("t.baseId", "=", "b.id").on(liveTable("t")),
    )
    .select(["b.id as baseId", "t.id as tableId"])
    .where("b.id", "in", [...ids])
    .where(liveBase("b"))
    .execute();
  for (const { baseId, tableId } of rows) {
    const tables = bases.get(baseId) ?? [];
    if (tableId !== null) tables.push(tableId);
    bases.set(baseId, tables);
  }
  return bases;
}

function opensBase(
  bindings: readonly Binding[],
  baseId: string,
  tables: readonly string[] | undefined,
): boolean {
  if (tables === undefined) return false;
  return (
    roleFor(bindings, "base", baseId) !== null ||
    tables.some((id) => roleFor(bindings, "table", id) !== null)
  );
}

/**
 * Whether an account may follow a socket's channel: a reading, always.
 * Channels are table ids (rows) or base ids (catalog changes). A
 * table uses its effective role; a base admits anyone with a role on it or
 * on one of its tables (`liveBasesAmong`).
 */
export async function authorizeGrid(
  db: Database,
  userId: string,
  channel: string,
): Promise<GridDecision> {
  const account = await db
    .selectFrom("users")
    .select([
      "id",
      isAdminOf("users.id").as("isAdmin"),
      ...factorColumns("users.id"),
    ])
    .where("id", "=", userId)
    .executeTakeFirst();
  if (!account) return "denied";
  // A socket is a person's own session: it follows the bases they have
  // open as an administrator, as their pages do.
  const { held, bindings } = await reachOf(db, { session: account });
  if (
    (await mfaGate(db, account, held, false, factorsIn(account))) === "enroll"
  ) {
    return "enroll";
  }
  if (!/^[0-9a-f-]{36}$/i.test(channel)) {
    return "denied";
  }
  // A user's own channel carries their notifications; nobody else may listen.
  if (channel.toLowerCase() === userId.toLowerCase()) {
    return "ok";
  }
  const table = await db
    .selectFrom("dataTables as t")
    .innerJoin("bases as b", "b.id", "t.baseId")
    .select(["t.id", "t.baseId"])
    .where("t.id", "=", channel)
    .where(liveTable("t"))
    .where(liveBase("b"))
    .executeTakeFirst();
  if (table) {
    return granted(
      effectiveTableRole(bindings, table.id, table.baseId),
      "rows.read",
    )
      ? "ok"
      : "denied";
  }
  const baseId = channel.toLowerCase();
  const bases = await liveBasesAmong(db, [baseId]);
  return opensBase(bindings, baseId, bases.get(baseId)) ? "ok" : "denied";
}

/**
 * What a socket may hear of a channel it may read: `rows`, which rows moved;
 * `changes`, only that something did. A row rule or a hidden field leaves a
 * reader `changes`, since a row's id or a field's name would say what the
 * rule keeps from them. A channel that is no table carries no row.
 */
export type ChannelHearing = "rows" | "changes";

/**
 * What an account holds of a channel: what it hears there, and a print of
 * the roles that open it, their rules as this account reads them now. When
 * the print moves, a page of theirs may show what they no longer read, or
 * lack what they now do.
 */
export type ChannelRight = { hearing: ChannelHearing; print: string };

/** The roles come in no order: sorted, the same ones print the same. */
function rightsPrint(bindings: readonly Binding[]): string {
  const held = bindings
    .map((binding) => JSON.stringify(binding))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(held.join("\n")).digest("base64url");
}

const CHANNEL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Who, of these accounts, the policy asks to enrol a second factor first. */
async function accountsToEnrol(
  db: Database,
  accounts: ReadonlyArray<{ id: string; administration: boolean }>,
  bindingsOf: ReadonlyMap<string, readonly Binding[]>,
): Promise<Set<string>> {
  const ids = accounts.map((account) => account.id);
  const policy = await readGateSettings(db);
  const [totp, webauthn, email, passwords] = await Promise.all([
    db
      .selectFrom("totpSecrets")
      .select("userId")
      .where("userId", "in", ids)
      .where("confirmedAt", "is not", null)
      .execute(),
    db
      .selectFrom("webauthnCredentials")
      .select("userId")
      .where("userId", "in", ids)
      .execute(),
    db
      .selectFrom("emailFactors")
      .innerJoin("users", "users.id", "emailFactors.userId")
      .select("emailFactors.userId")
      .where("emailFactors.userId", "in", ids)
      .where((eb) => eb.not(holdsAnyInstanceRole("users.id")))
      .execute(),
    policy.ssoMfa === "provider"
      ? db
          .selectFrom("passwordHashes")
          .select("userId")
          .where("userId", "in", ids)
          .execute()
      : Promise.resolve([]),
  ]);
  const enrolled = new Set(
    [...totp, ...webauthn, ...email].map((row) => row.userId),
  );
  const withPassword = new Set(passwords.map((row) => row.userId));
  const refused = new Set<string>();
  for (const account of accounts) {
    const factors = enrolled.has(account.id) ? 1 : 0;
    const gate = enrollmentGate({
      bindings: bindingsOf.get(account.id) ?? [],
      factors,
      administration: account.administration,
      scope: policy.mfaScope,
      providerFactor:
        factors === 0 &&
        policy.ssoMfa === "provider" &&
        !withPassword.has(account.id),
    });
    if (gate === "enroll") refused.add(account.id);
  }
  return refused;
}

/**
 * For each account, the channels it may read now and its right to each:
 * what `authorizeGrid` answers for a read, for many sockets at once, in the
 * same few questions however many there are. A channel left out is refused.
 */
export async function gridChannelRights(
  db: Database,
  wanted: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<Map<string, Map<string, ChannelRight>>> {
  const answers = new Map<string, Map<string, ChannelRight>>();
  const userIds = [...wanted.keys()];
  if (userIds.length === 0) return answers;
  const channels = [
    ...new Set(
      [...wanted.values()].flatMap((held) =>
        [...held]
          .filter((channel) => CHANNEL_ID.test(channel))
          .map((channel) => channel.toLowerCase()),
      ),
    ),
  ];
  const [accounts, held, tables, liveBases] = await Promise.all([
    db
      .selectFrom("users")
      .select([
        "id",
        isAdminOf("users.id").as("isAdmin"),
        holdsAnyInstanceRole("users.id").as("administration"),
      ])
      .where("id", "in", userIds)
      .execute(),
    attributionsOf(db, userIds),
    channels.length === 0
      ? Promise.resolve([])
      : db
          .selectFrom("dataTables as t")
          .innerJoin("bases as b", "b.id", "t.baseId")
          .select(["t.id", "t.baseId"])
          .where("t.id", "in", channels)
          .where(liveTable("t"))
          .where(liveBase("b"))
          .execute(),
    liveBasesAmong(db, channels),
  ]);
  if (accounts.length === 0) return answers;
  const [refused, open] = await Promise.all([
    accountsToEnrol(db, accounts, held),
    openBasesOf(
      db,
      accounts.filter((account) => account.isAdmin).map(({ id }) => id),
    ),
  ]);
  const baseOf = new Map(tables.map((table) => [table.id, table.baseId]));
  for (const account of accounts) {
    const rights = new Map<string, ChannelRight>();
    answers.set(account.id, rights);
    if (refused.has(account.id)) continue;
    const own = withOpenBases(
      held.get(account.id) ?? [],
      open.get(account.id) ?? [],
    );
    for (const asked of wanted.get(account.id) ?? []) {
      if (!CHANNEL_ID.test(asked)) continue;
      const channel = asked.toLowerCase();
      if (channel === account.id.toLowerCase()) {
        // Their notices name what each of their roles shows them.
        rights.set(asked, { hearing: "changes", print: rightsPrint(own) });
        continue;
      }
      const baseId = baseOf.get(channel);
      if (baseId !== undefined) {
        if (!can(own, "rows.read", "table", channel, baseId)) continue;
        rights.set(asked, {
          hearing: tableRules(own, channel, baseId)?.narrows
            ? "changes"
            : "rows",
          print: rightsPrint(
            own.filter(({ scopeId }) => [channel, baseId].includes(scopeId)),
          ),
        });
        continue;
      }
      const inside = liveBases.get(channel);
      if (opensBase(own, channel, inside)) {
        const opening = new Set([channel, ...(inside ?? [])]);
        rights.set(asked, {
          hearing: "changes",
          print: rightsPrint(own.filter(({ scopeId }) => opening.has(scopeId))),
        });
      }
    }
  }
  return answers;
}

/**
 * Narrows bindings to what an API token allows: its bases only, the roles
 * that let a token in, and viewer rights when it is read-only (of a made
 * role, those it gives).
 */
async function scopeBindings(
  db: Database,
  bindings: readonly Binding[],
  scope: TokenScope,
): Promise<Binding[]> {
  let list = [...bindings];
  if (scope.baseIds) {
    const allowed = new Set(scope.baseIds);
    const tableIds = list
      .filter((binding) => binding.scope === "table")
      .map((binding) => binding.scopeId);
    const baseOfTable = new Map(
      tableIds.length === 0
        ? []
        : (
            await db
              .selectFrom("dataTables")
              .select(["id", "baseId"])
              .where("id", "in", tableIds)
              .execute()
          ).map((row) => [row.id, row.baseId] as const),
    );
    list = list.filter((binding) =>
      binding.scope === "base"
        ? allowed.has(binding.scopeId)
        : binding.scope === "table"
          ? allowed.has(baseOfTable.get(binding.scopeId) ?? "")
          : false,
    );
  }
  // A token reaches only what a role lets a token reach (`api.access`);
  // one that does not gives it nothing, and takes nothing from another.
  list = list.filter((binding) => tokenGiven(binding.role));
  // No more than it was entrusted (ADR 0131, §5): a read-only token a
  // viewer's part of each role, one kept from deleting all but deleting.
  const { entrusted } = scope;
  if (entrusted !== null) {
    list = list.map((binding) => ({ ...binding, entrusted }));
  }
  return list;
}

/**
 * The roles rows are read through: a token takes out what it reads, and
 * reads through those that let rows out, no other (ADR 0179).
 */
export function readingBindings(
  scope: TokenScope | undefined,
  bindings: Binding[],
): Binding[] {
  return scope ? takingOut(bindings) : bindings;
}

/** Who a request acts as: a session may, an API token never does (ADR 0091). */
export async function actingOf(
  db: Database,
  authorization: string | undefined,
  cookie: string | undefined,
): Promise<Acting | null> {
  if (namesApiToken(authorization)) return null;
  const user = await findSessionUser(db, cookie);
  return user?.actingAs
    ? { actorId: user.id, personId: user.actingAs.id }
    : null;
}

/** User and effective bindings of a plain HTTP request (cookie or bearer token), MFA gate included. */
export async function requestActor(
  db: Database,
  headers: { authorization?: string },
  cookie: string | undefined,
): Promise<{
  user: SessionUser;
  bindings: Binding[];
  scope?: TokenScope;
} | null> {
  const bearer = await findApiToken(db, headers.authorization);
  if (!bearer && namesApiToken(headers.authorization)) return null;
  const caller = bearer ?? (await findSession(db, cookie));
  if (!caller) {
    return null;
  }
  const { user } = caller;
  await assertNotInMaintenance(db, user);
  const { held, bindings } = await reachOf(
    db,
    bearer ? { token: bearer.scope, userId: user.id } : { session: user },
  );
  await assertEnrolled(db, user, held, false, caller.factors);
  return {
    user: withActingRights(user),
    bindings,
    scope: bearer?.scope,
  };
}
