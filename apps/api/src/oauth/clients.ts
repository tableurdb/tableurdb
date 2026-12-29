/**
 * The applications a person may allow: those an administrator registers
 * (ADR 0094), with a name, redirect URIs, a secret shown once; and those
 * that introduce themselves by an address, on a host an administrator
 * allowed (ADR 0276), which hold no secret. Revoking one stops new codes;
 * its grants are revoked with their refresh tokens.
 */
import { randomBytes } from "node:crypto";
import { AppError, applicationHost, isRedirectAddress } from "@tableurdb/core";
import type { Database, Tx } from "@tableurdb/db";
import { sql } from "kysely";
import { hashPassword } from "../auth/argon2.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import { inTurn } from "../auth/guess-turns.js";
import { revokeAccesses } from "../auth/tokens.js";
import { withAudit } from "../data/audit-context.js";
import { readGateSettings, readSettings } from "../settings.js";
import { type IntroducedApplication, readApplication } from "./applications.js";

function assertRedirectUris(uris: readonly string[]): string[] {
  const cleaned = [
    ...new Set(uris.map((uri) => uri.trim()).filter((uri) => uri.length > 0)),
  ];
  if (cleaned.length === 0 || cleaned.length > 20) {
    throw new AppError("invalid_input");
  }
  for (const uri of cleaned) {
    if (!isRedirectAddress(uri)) throw new AppError("invalid_input");
  }
  return cleaned;
}

/** Registers a client; returns the secret once. */
export async function registerOauthClient(
  db: Database,
  adminId: string,
  input: { name: string; redirectUris: readonly string[] },
): Promise<{ id: string; clientId: string; clientSecret: string }> {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 100) throw new AppError("invalid_input");
  const redirectUris = assertRedirectUris(input.redirectUris);
  const clientId = `tdbc_${randomBytes(24).toString("base64url")}`;
  const clientSecret = `tdbs_${randomBytes(32).toString("base64url")}`;
  const secretHash = await hashPassword(clientSecret);
  const row = await db.transaction().execute(async (tx) => {
    const inserted = await tx
      .insertInto("oauthClients")
      .values({
        clientId,
        name,
        secretHash,
        redirectUris: sql<string[]>`array[${sql.join(
          redirectUris.map((uri) => sql`${uri}`),
        )}]::text[]`,
        createdBy: adminId,
      })
      .returning(["id", "clientId"])
      .executeTakeFirstOrThrow();
    await recordAuthEvent(tx, {
      action: "settings_changed",
      userId: adminId,
      detail: "oauth_client",
    });
    return inserted;
  });
  return { id: row.id, clientId: row.clientId, clientSecret };
}

export async function listOauthClients(db: Database) {
  const rows = await db
    .selectFrom("oauthClients")
    .select([
      "id",
      "clientId",
      "name",
      "redirectUris",
      "createdAt",
      "revokedAt",
    ])
    .orderBy("createdAt", "desc")
    .execute();
  const { applicationHosts } = await readGateSettings(db);
  return (
    rows
      .map((row) => ({
        id: row.id,
        clientId: row.clientId,
        name: row.name,
        redirectUris: row.redirectUris,
        createdAt: row.createdAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
        /** The host it introduced itself from; null for one registered. */
        host: applicationHost(row.clientId),
      }))
      // One whose host is no longer allowed holds nothing, and may do nothing.
      .filter(
        (client) =>
          client.host === null ||
          client.revokedAt !== null ||
          applicationHosts.includes(client.host),
      )
  );
}

/**
 * Holds a client while the transaction gives it a grant, and says whether it
 * may have one: a revocation, or its host taken out, waits for the grant and
 * ends it with the others, or came first and refuses it. The hosts are read as
 * they are now, not as this process last knew them.
 */
export async function holdLiveClient(tx: Tx, id: string): Promise<boolean> {
  const client = await tx
    .selectFrom("oauthClients")
    .select(["clientId", "secretHash", "revokedAt"])
    .where("id", "=", id)
    .forShare()
    .executeTakeFirst();
  if (!client || client.revokedAt) return false;
  if (client.secretHash !== null) return true;
  const { applicationHosts } = await readSettings(tx);
  return applicationHosts.includes(applicationHost(client.clientId) ?? "");
}

/**
 * Ends what these clients were given, the codes not exchanged yet included:
 * an application allowed again later asks its people again.
 */
async function endGrantsOf(tx: Tx, clients: readonly string[]): Promise<void> {
  await tx
    .deleteFrom("oauthAuthorizationCodes")
    .where("clientId", "in", clients)
    .execute();
  await revokeAccesses(tx, (query) => query.where("clientId", "in", clients));
}

/** Stops the client and deletes every token it was granted. */
export async function revokeOauthClient(
  db: Database,
  adminId: string,
  clientRowId: string,
): Promise<void> {
  await withAudit(db, { userId: adminId, source: "web" }, async (tx) => {
    const client = await tx
      .selectFrom("oauthClients")
      .select(["id", "revokedAt"])
      .where("id", "=", clientRowId)
      .forUpdate()
      .executeTakeFirst();
    if (!client) throw new AppError("no_row");
    if (!client.revokedAt) {
      await tx
        .updateTable("oauthClients")
        .set({ revokedAt: new Date() })
        .where("id", "=", client.id)
        .execute();
    }
    // Every grant it held stops, and stays on the trail as revoked.
    await endGrantsOf(tx, [client.id]);
    await recordAuthEvent(tx, {
      action: "settings_changed",
      userId: adminId,
      detail: "oauth_client_revoked",
    });
  });
}

/**
 * Lets an application that introduces itself ask people again. One an
 * administrator registered is registered again instead, with a new secret.
 */
export async function restoreApplication(
  db: Database,
  adminId: string,
  clientRowId: string,
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    const restored = await tx
      .updateTable("oauthClients")
      .set({ revokedAt: null })
      .where("id", "=", clientRowId)
      .where("secretHash", "is", null)
      .where("revokedAt", "is not", null)
      .returning("id")
      .executeTakeFirst();
    if (!restored) throw new AppError("no_row");
    await recordAuthEvent(tx, {
      action: "settings_changed",
      userId: adminId,
      detail: "oauth_client_restored",
    });
  });
}

/**
 * Ends what was granted to applications whose host is no longer allowed.
 * They ask nobody again and renew nothing from then on: `findLiveOauthClient`
 * reads the hosts each time.
 */
export async function endApplicationsBeyond(
  db: Database,
  adminId: string,
  hosts: readonly string[],
): Promise<void> {
  await withAudit(db, { userId: adminId, source: "web" }, async (tx) => {
    const introduced = await tx
      .selectFrom("oauthClients")
      .select(["id", "clientId"])
      .where("secretHash", "is", null)
      .execute();
    const ended = introduced
      .filter(
        ({ clientId }) => !hosts.includes(applicationHost(clientId) ?? ""),
      )
      .map(({ id }) => id);
    if (ended.length === 0) return;
    // After whoever holds one of them for a grant (`holdLiveClient`).
    await tx
      .selectFrom("oauthClients")
      .select("id")
      .where("id", "in", ended)
      .orderBy("id")
      .forUpdate()
      .execute();
    await endGrantsOf(tx, ended);
  });
}

/** An application as the page that asks a person to allow it shows it. */
export type AskingApplication = {
  name: string;
  redirectUris: string[];
  /** The host it introduces itself from; null for one registered. */
  host: string | null;
};

/**
 * The application a person is asked to allow, or null when there is none of
 * that id. One that introduces itself is asked what it is, once its host is
 * known to be allowed: nobody has the instance call another. A person's
 * questions are asked one after the other, and a few at most wait, so that
 * nobody has the instance send that host requests by the hundred.
 */
export async function previewOauthClient(
  db: Database,
  userId: string,
  clientId: string,
): Promise<AskingApplication | null> {
  const host = applicationHost(clientId);
  if (host === null) {
    const client = await findLiveOauthClient(db, clientId);
    if (!client) return null;
    return { name: client.name, redirectUris: client.redirectUris, host };
  }
  const { applicationHosts } = await readGateSettings(db);
  if (!applicationHosts.includes(host)) {
    throw new AppError("application_host_refused", host);
  }
  const row = await db
    .selectFrom("oauthClients")
    .select("revokedAt")
    .where("clientId", "=", clientId)
    .executeTakeFirst();
  if (row?.revokedAt) return null;
  const { name, redirectUris } = await inTurn(`application ${userId}`, () =>
    readApplication(clientId, host),
  );
  return { name, redirectUris, host };
}

/**
 * Keeps an application a person allows, as it described itself then: its
 * grants name it. Null when an administrator revoked it meanwhile.
 */
export async function keepApplication(
  db: Database | Tx,
  application: IntroducedApplication,
): Promise<string | null> {
  const redirectUris = sql<string[]>`array[${sql.join(
    application.redirectUris.map((uri) => sql`${uri}`),
  )}]::text[]`;
  const row = await db
    .insertInto("oauthClients")
    .values({
      clientId: application.clientId,
      name: application.name,
      secretHash: null,
      redirectUris,
    })
    .onConflict((conflict) =>
      conflict
        .column("clientId")
        .doUpdateSet({ name: application.name, redirectUris })
        .where("oauthClients.revokedAt", "is", null),
    )
    .returning("id")
    .executeTakeFirst();
  return row?.id ?? null;
}

/**
 * A live client by its public client_id, or null: not revoked, and for one
 * that introduces itself, on a host still allowed.
 */
export async function findLiveOauthClient(
  db: Database,
  clientId: string,
): Promise<{
  id: string;
  clientId: string;
  name: string;
  /** Null for an application that introduces itself, which holds no secret. */
  secretHash: string | null;
  redirectUris: string[];
} | null> {
  const row = await db
    .selectFrom("oauthClients")
    .select([
      "id",
      "clientId",
      "name",
      "secretHash",
      "redirectUris",
      "revokedAt",
    ])
    .where("clientId", "=", clientId)
    .executeTakeFirst();
  if (!row || row.revokedAt) return null;
  if (row.secretHash === null) {
    const { applicationHosts } = await readGateSettings(db);
    const host = applicationHost(row.clientId);
    if (host === null || !applicationHosts.includes(host)) return null;
  }
  return {
    id: row.id,
    clientId: row.clientId,
    name: row.name,
    secretHash: row.secretHash,
    redirectUris: row.redirectUris,
  };
}
