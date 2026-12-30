import {
  AppError,
  invalidInputFromZod,
  namedRefusal,
  publicError,
  type ErrorCode,
} from "@tableurdb/core";
import { TRPCError } from "@trpc/server";
import { databaseFailure, uniqueViolation } from "../data/pg-error.js";

type TRPCCode = ConstructorParameters<typeof TRPCError>[0]["code"];

const TRPC_CODES: Partial<Record<number, TRPCCode>> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  412: "PRECONDITION_FAILED",
  429: "TOO_MANY_REQUESTS",
  499: "CLIENT_CLOSED_REQUEST",
  500: "INTERNAL_SERVER_ERROR",
  503: "SERVICE_UNAVAILABLE",
};

/** Refusals worth a warning in the log: someone was stopped, nothing broke. */
const REFUSALS = new Set<ErrorCode>([
  "access_denied",
  "view_linked",
  "dashboard_linked",
  "dashboard_sent",
  "view_limits",
  "account_disabled",
  "signup_closed",
  "mfa_enrollment_required",
  "invalid_credentials",
  "invalid_code",
  "webauthn_rejected",
  "challenge_expired",
  "row_locked",
]);

/** A public error as tRPC sends it; the error itself rides along as cause. */
export function toTRPCError(error: AppError): TRPCError {
  return new TRPCError({
    code: TRPC_CODES[error.status] ?? "BAD_REQUEST",
    message: error.message,
    cause: error,
  });
}

/**
 * The status of a response whose every call failed with one public error
 * that tRPC has no code for: tRPC would send it as 400, where a write the
 * database refused for want of room is 507 (`database_full`). Anything
 * else keeps tRPC's own: a status it names, a batch where a call went
 * through or failed otherwise, an answer streamed before its end.
 */
export function procedureStatus({
  errors,
  info,
  eagerGeneration,
}: {
  errors: readonly TRPCError[];
  info: { calls: readonly unknown[] } | undefined;
  eagerGeneration?: boolean;
}): { status?: number } {
  const calls = info?.calls.length ?? 0;
  if (eagerGeneration || calls === 0 || errors.length !== calls) return {};
  const statuses = new Set(
    errors.map((error) =>
      error.cause instanceof AppError ? error.cause.status : undefined,
    ),
  );
  const [status, ...others] = statuses;
  if (others.length > 0 || status === undefined) return {};
  return TRPC_CODES[status] === undefined ? { status } : {};
}

/**
 * What a tRPC client learns about a failure (ADR 0013): the public error's
 * code and detail, or a transport code when there is none.
 */
export function describeTRPCError(error: TRPCError) {
  if (error.cause instanceof AppError) return publicError(error.cause);
  const named = namedRefusal(error.cause);
  if (named) return publicError(named);
  if (error.code === "BAD_REQUEST") {
    return publicError(invalidInputFromZod(error.cause));
  }
  const code: ErrorCode =
    error.code === "INTERNAL_SERVER_ERROR"
      ? "internal_error"
      : error.code === "UNAUTHORIZED"
        ? "unauthenticated"
        : error.code === "NOT_FOUND"
          ? "not_found"
          : "request_rejected";
  return publicError(new AppError(code));
}

type ProcedureLog = { warn: (message: string) => void };

export function mapProcedureError(error: unknown, log: ProcedureLog): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof AppError) {
    if (REFUSALS.has(error.code)) log.warn(error.code.replaceAll("_", " "));
    throw toTRPCError(error);
  }
  const duplicate = uniqueViolation(error);
  if (duplicate) throw toTRPCError(duplicate);
  const failure = databaseFailure(error);
  if (failure) throw toTRPCError(failure);
  // Its cause rides along for the log, which the server writes once for
  // every procedure (`onError`); the client is told of none of it.
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Internal error",
    cause: error,
  });
}
