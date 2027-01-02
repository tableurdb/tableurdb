import {
  AppError,
  indexName,
  type EngineTable,
  type ErrorCode,
  ownValue,
} from "@tableurdb/core";
import { DatabaseUnreachable } from "@tableurdb/db";

/**
 * A foreign key refused the change: `23503`, or `23001` from PostgreSQL 18
 * on for an ON DELETE / ON UPDATE RESTRICT key.
 */
export function isForeignKeyViolation(error: unknown): boolean {
  const code = postgresCode(error);
  return code === "23503" || code === "23001";
}

export function postgresCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }
  if ("code" in error && typeof error.code === "string") {
    return error.code;
  }
  if ("cause" in error) {
    return postgresCode(error.cause);
  }
  return undefined;
}

function errorText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if ("message" in current && typeof current.message === "string") {
      parts.push(current.message);
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return parts.join("\n");
}

function constraintName(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  if ("constraint" in error && typeof error.constraint === "string") {
    return error.constraint;
  }
  if ("cause" in error) return constraintName(error.cause);
  return undefined;
}

/** The index or constraint a unique violation names, when it is one. */
export function violatedUnique(error: unknown): string | undefined {
  return postgresCode(error) === "23505" ? constraintName(error) : undefined;
}

/**
 * A text longer than the index of a field of unique values holds, some 2,700
 * bytes once compressed. PostgreSQL names the index, or no index at all for
 * a text far past it.
 */
export function tooLongForUnique(error: unknown): boolean {
  if (postgresCode(error) !== "54000") return false;
  const index = constraintName(error);
  return index ? index.startsWith("uq_") : /index row/.test(errorText(error));
}

/** The field of `table` whose index of unique values refused a write. */
export function refusedUnique(
  table: EngineTable,
  error: unknown,
): EngineTable["columns"][number] | undefined {
  const index = tooLongForUnique(error)
    ? constraintName(error)
    : violatedUnique(error);
  return table.columns.find(
    (item) => indexName(table.physicalName, item.name, "uq") === index,
  );
}

/**
 * A value another row of `table` already holds, in a field that keeps each
 * value once, or one too long to be kept so: said as that, naming the field,
 * which a caller may have found by what it was writing. PostgreSQL names an
 * index, which tells a person nothing, and the other transports' own message
 * speaks of making a field unique. Any other error is given back as it is.
 */
export function valueTaken(
  table: EngineTable,
  error: unknown,
  column = refusedUnique(table, error),
): unknown {
  const code = tooLongForUnique(error)
    ? "unique_value_too_long"
    : column && "value_duplicate";
  if (!code) return error;
  const refusal = new AppError(code, column?.label, { cause: error });
  // A form says it under the field, on the step that asks it.
  refusal.field = column?.name;
  return refusal;
}

/** What these keys lead to is deleted by whoever manages it, at any time. */
const LEADS_TO: Record<string, ErrorCode> = {
  role_bindings_made_role_id_fkey: "unknown_role",
  invitations_made_role_id_fkey: "unknown_role",
  status_transition_grants_made_role_id_fkey: "unknown_role",
  role_bindings_group_id_fkey: "unknown_group",
  group_members_group_id_fkey: "unknown_group",
};

/**
 * What was read a moment before it was written down, and deleted in between,
 * as a request that came a moment later would be told.
 */
function goneSinceRead(error: unknown): AppError | null {
  if (!isForeignKeyViolation(error)) return null;
  const code = ownValue(LEADS_TO, constraintName(error) ?? "");
  return code ? new AppError(code, { cause: error }) : null;
}

/**
 * What PostgreSQL says when another change was in the way: a lock waited for
 * past `lock_timeout`, a deadlock, two transactions that crossed.
 */
const HELD_UP = new Set(["55P03", "40P01", "40001"]);

/**
 * What TableurDB's own database did to a request, when a person can be
 * told: it gave no connection (`database_unreachable`), was held up by another
 * change for too long (`database_busy`), had no room left
 * on its disk to write (`database_full`, SQLSTATE 53100), was given a
 * text too long for a field of unique values, where no caller named the
 * field (`unique_value_too_long`), or a role or a group deleted meanwhile.
 * Whichever it is, nothing was done. What the driver said rides along as its
 * cause, for the log only.
 */
export function databaseFailure(error: unknown): AppError | null {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    if (current instanceof DatabaseUnreachable) {
      return new AppError("database_unreachable", { cause: current });
    }
    const code = "code" in current ? current.code : undefined;
    if (code === "53100") {
      return new AppError("database_full", { cause: current });
    }
    if (typeof code === "string" && HELD_UP.has(code)) {
      return new AppError("database_busy", { cause: current });
    }
    seen.add(current);
    current = "cause" in current ? current.cause : undefined;
  }
  return tooLongForUnique(error)
    ? new AppError("unique_value_too_long", { cause: error })
    : goneSinceRead(error);
}

/**
 * A failure its caller is told of by its code, whichever door it came in
 * by: a public error, or what TableurDB's database did (`databaseFailure`).
 * Null for anything else, which is the server's own fault.
 */
export function publicFailure(error: unknown): AppError | null {
  return error instanceof AppError ? error : databaseFailure(error);
}

/**
 * A unique violation as a public error. The constraint name only: the
 * conflicting value stays out of the client and the log.
 */
export function uniqueViolation(error: unknown): AppError | null {
  if (postgresCode(error) !== "23505") return null;
  return new AppError("duplicate_values", constraintName(error));
}

/** Maps trigger failures to the stable messages the HTTP layer already knows. */
export function rethrowAuditError(error: unknown): never {
  // A unique violation goes on as PostgreSQL raised it: each caller names
  // its own (a table, a source, an account that already exists). The one
  // nobody named becomes a public error where the request ends.
  if (postgresCode(error) === "23505") {
    throw error;
  }
  // Refused by the application already: with which record of the batch.
  if (error instanceof AppError) throw error;
  const text = errorText(error);
  if (text.includes("Row locked")) {
    throw new AppError("row_locked", { cause: error });
  }
  if (text.includes("State holds rows")) {
    throw new AppError("state_holds_rows", { cause: error });
  }
  if (text.includes("Acting gives no role")) {
    throw new AppError("acting_gives_no_role", { cause: error });
  }
  if (text.includes("Table converting")) {
    throw new AppError("table_converting", { cause: error });
  }
  if (text.includes("Invalid status")) {
    throw new AppError("invalid_status", { cause: error });
  }
  if (text.includes("Audit context required")) {
    throw new Error("Audit context required", { cause: error });
  }
  if (text.includes("Audit immutable")) {
    throw new Error("Audit immutable", { cause: error });
  }
  throw error;
}
