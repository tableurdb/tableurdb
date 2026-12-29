import {
  backupCodeTypedSchema,
  labelSchema,
  PASSWORD_CHARS,
  sixDigitsSchema,
  timeZoneInputSchema,
} from "@tableurdb/core";
import { z } from "zod";

/** A password to keep; the instance may ask for a longer one. */
export const newPasswordSchema = z.string().min(12).max(PASSWORD_CHARS);

/** One to compare with what is kept. */
export const givenPasswordSchema = z.string().min(1).max(PASSWORD_CHARS);

export const signupInputSchema = z.object({
  email: z.email().max(254),
  displayName: labelSchema,
  password: newPasswordSchema,
  /**
   * The invitation the person came from: its link reached this address,
   * which is then proved, and the account is made at once (ADR 0058).
   */
  invitation: z.string().max(100).optional(),
  /**
   * The token the instance's first account is made with, which its
   * operator asks for from the command line (ADR 0080). Read for that
   * account alone.
   */
  installToken: z.string().max(200).optional(),
  /** The zone of their browser, which the first account gives its instance. */
  timeZone: timeZoneInputSchema.optional(),
});

/**
 * Opening a sign-up's link: the password chosen at sign-up, again, or a
 * password and a name the mailbox's holder chooses there, whoever signed
 * up (ADR 0176).
 */
export const confirmSignupSchema = z.union([
  z.strictObject({
    token: z.string().max(100),
    password: givenPasswordSchema,
  }),
  z.strictObject({
    token: z.string().max(100),
    newPassword: newPasswordSchema,
    displayName: labelSchema,
  }),
]);

/** Proves the person before a second factor is replaced or a passkey added. */
export const factorProofSchema = z.object({
  password: givenPasswordSchema.optional(),
  factorCode: sixDigitsSchema.optional(),
});

export const totpConfirmSchema = factorProofSchema.extend({
  secret: z
    .string()
    .regex(/^[A-Z2-7]+$/)
    .min(16)
    .max(128),
  code: sixDigitsSchema,
});

export const totpCodeSchema = z.object({
  code: sixDigitsSchema,
});

export const emailOtpCodeSchema = z.object({
  code: sixDigitsSchema,
});

export const backupCodeSchema = z.object({ code: backupCodeTypedSchema });
