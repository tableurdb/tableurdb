import type { Database } from "@tableurdb/db";
import { sql } from "kysely";
import { holdsAnyInstanceRole } from "./instance-roles.js";

export type FactorMethod = "totp" | "webauthn" | "email";

/**
 * The second factors an account set up, and whether it holds a role of
 * Administration: what its sign-in asks and what the policy counts are
 * both read from these (`askedFactors`, `countsFactor`).
 */
export type Factors = {
  own: FactorMethod[];
  email: boolean;
  administration: boolean;
  /** A program's account: it signs in nowhere, so sets up none (ADR 0269). */
  program: boolean;
};

type FactorRow = {
  factorTotp: boolean;
  factorWebauthn: boolean;
  factorEmail: boolean;
  factorAdministration: boolean;
  factorProgram: boolean;
};

/**
 * The factors of the account `userRef` names, as columns of the statement
 * that reads the account: a call that reads who it is for reads them
 * there, and asks nothing more to know whether the policy lets it work.
 */
export function factorColumns(userRef: string) {
  const user = sql.ref(userRef);
  return [
    sql<boolean>`exists (select 1 from totp_secrets ft where ft.user_id = ${user} and ft.confirmed_at is not null)`.as(
      "factorTotp",
    ),
    sql<boolean>`exists (select 1 from webauthn_credentials fw where fw.user_id = ${user})`.as(
      "factorWebauthn",
    ),
    sql<boolean>`exists (select 1 from email_factors fe where fe.user_id = ${user})`.as(
      "factorEmail",
    ),
    holdsAnyInstanceRole(userRef).as("factorAdministration"),
    sql<boolean>`exists (select 1 from users fp where fp.id = ${user} and fp.program)`.as(
      "factorProgram",
    ),
  ] as const;
}

/** The factors a row read with `factorColumns` holds; none without a row. */
export function factorsIn(row: FactorRow | undefined): Factors {
  const own: FactorMethod[] = [];
  if (row?.factorTotp) own.push("totp");
  if (row?.factorWebauthn) own.push("webauthn");
  return {
    own,
    email: Boolean(row?.factorEmail),
    administration: Boolean(row?.factorAdministration),
    program: Boolean(row?.factorProgram),
  };
}

/** The second factors an account set up, read in one query. */
export async function readFactors(
  db: Database,
  userId: string,
): Promise<Factors> {
  return factorsIn(
    await db
      .selectFrom("users as u")
      .select(factorColumns("u.id"))
      .where("u.id", "=", userId)
      .executeTakeFirst(),
  );
}
