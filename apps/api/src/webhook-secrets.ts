/**
 * What a webhook's calls are signed with (ADR 0287). One that is given a new
 * secret may go on signing with the one before for a while, beside it: whoever
 * checks its calls takes either until they have been given the new one, and no
 * call is refused in between.
 */
import { AppError, ceilingOf, type SecretKeptHours } from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { decryptSecret, encryptSecret } from "./auth/crypto.js";
import type { KeyRing } from "./auth/key-ring.js";
import { withAudit } from "./data/audit-context.js";
import { newSigningSecret } from "./outbound/index.js";

/** The webhook whose secrets are changed, refused when it signs nothing. */
async function signingHook(db: Database, webhookId: string) {
  const hook = await db
    .selectFrom("webhooks")
    .select(["tableId", "kind"])
    .where("id", "=", webhookId)
    .executeTakeFirst();
  if (!hook) throw new AppError("unknown_webhook");
  // A mail is not signed: it has no secret.
  if (hook.kind !== "http") throw new AppError("invalid_webhook");
  return hook;
}

/**
 * Changes a webhook's secrets, and has the trail say so. It holds the webhook
 * meanwhile, so that two who ask at once are told of two secrets that sign.
 */
async function changeSecrets(
  db: Database,
  asked: { actorId: string; webhookId: string; reason: string },
  change: (tx: Database) => Promise<void>,
): Promise<void> {
  const { tableId } = await signingHook(db, asked.webhookId);
  const { actorId: userId, reason } = asked;
  await withAudit(
    db,
    { userId, tableId, source: "web", reason },
    async (tx) => {
      // Named, and left as it is: the trail follows a webhook's settings,
      // never its secret, and tells of a change to one alone.
      await tx
        .updateTable("webhooks")
        .set((eb) => ({ active: eb.ref("active") }))
        .where("id", "=", asked.webhookId)
        .execute();
      await change(tx);
    },
  );
}

/** Each former secret of a webhook signs nothing more. */
async function dropFormer(db: Database, webhookId: string): Promise<void> {
  await db
    .deleteFrom("webhookFormerSecrets")
    .where("webhookId", "=", webhookId)
    .execute();
}

/**
 * A new secret to sign a webhook's calls with, shown once. The one before
 * signs beside it for as many hours as asked; with none it signs nothing from
 * then on, nor does any other of before, a call that waits to be tried again
 * included: that is for one somebody else has read. It changes nobody's reach,
 * so whose rows are sent stays as it was.
 */
export async function renewWebhookSecret(
  db: Database,
  key: KeyRing,
  actorId: string,
  webhookId: string,
  keptHours: SecretKeptHours = 0,
): Promise<string> {
  const secret = newSigningSecret();
  const sealed = encryptSecret(secret, key, "webhook");
  const reason =
    keptHours === 0
      ? "New signing secret"
      : "New signing secret, the one before kept a while";
  await changeSecrets(db, { actorId, webhookId, reason }, async (tx) => {
    if (keptHours === 0) await dropFormer(tx, webhookId);
    else {
      await tx
        .insertInto("webhookFormerSecrets")
        .columns(["webhookId", "secretCiphertext", "secretNonce", "signsUntil"])
        .expression((eb) =>
          eb
            .selectFrom("webhooks")
            .select([
              "id",
              "secretCiphertext",
              "secretNonce",
              sql<Date>`now() + make_interval(hours => ${keptHours})`.as(
                "signsUntil",
              ),
            ])
            .where("id", "=", webhookId),
        )
        .execute();
      // The oldest goes past the most that sign at once.
      await tx
        .deleteFrom("webhookFormerSecrets")
        .where("id", "in", (eb) =>
          eb
            .selectFrom("webhookFormerSecrets")
            .select("id")
            .where("webhookId", "=", webhookId)
            .orderBy("id", "desc")
            .offset(ceilingOf("webhook.former_secrets")),
        )
        .execute();
    }
    await tx
      .updateTable("webhooks")
      .set({
        secretCiphertext: sealed.ciphertext,
        secretNonce: sealed.nonce,
      })
      .where("id", "=", webhookId)
      .execute();
  });
  return secret;
}

/** Has a webhook sign with its own secret alone from now on. */
export async function stopFormerSecrets(
  db: Database,
  actorId: string,
  webhookId: string,
): Promise<void> {
  const reason = "Former signing secrets stopped";
  await changeSecrets(db, { actorId, webhookId, reason }, (tx) =>
    dropFormer(tx, webhookId),
  );
}

/**
 * What a webhook signs with now: its secret, and the former ones that still
 * sign beside it, the last one first. Read together, as a call leaves: one
 * renewed in between would be missing from both.
 */
export async function signingSecrets(
  db: Database,
  key: KeyRing,
  webhookId: string,
): Promise<{ secret: string; former: string[] }> {
  const [own, ...former] = await db
    .selectFrom("webhooks")
    .select([
      "secretCiphertext",
      "secretNonce",
      sql<string | null>`null`.as("id"),
    ])
    .where("id", "=", webhookId)
    .unionAll((eb) =>
      eb
        .selectFrom("webhookFormerSecrets")
        .select(["secretCiphertext", "secretNonce", "id"])
        .where("webhookId", "=", webhookId)
        .where("signsUntil", ">", sql<Date>`now()`),
    )
    .orderBy("id", (order) => order.desc().nullsFirst())
    .execute();
  if (!own) throw new AppError("unknown_webhook");
  const open = (one: { secretCiphertext: Buffer; secretNonce: Buffer }) =>
    decryptSecret(one.secretCiphertext, one.secretNonce, key, "webhook");
  return { secret: open(own), former: former.map(open) };
}

/** Forgets the secrets whose time is up. */
export async function purgeFormerSecrets(db: Database): Promise<void> {
  await db
    .deleteFrom("webhookFormerSecrets")
    .where("signsUntil", "<=", sql<Date>`now()`)
    .execute();
}
