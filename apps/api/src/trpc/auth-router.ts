import { isAdminOf } from "../auth/instance-roles.js";
import { z } from "zod";
import {
  acceptedLocale,
  AppError,
  APPLICATION_ADDRESS_MAX_LENGTH,
  createApiTokenInputSchema,
  isLocale,
  isTimeZone,
  labelSchema,
  LOCALES,
  revokeApiTokenInputSchema,
  instanceCallers,
  type Locale,
  resolveAttachmentMaxBytes,
  type SignInDetail,
  type SignInMethod,
} from "@tableurdb/core";
import { previewOauthClient } from "../oauth/clients.js";
import { issueAuthorizationCode } from "../oauth/flow.js";
import { issuerOf } from "../oauth/routes.js";
import { isCodeChallenge } from "../oauth/pkce.js";
import { tokenReach } from "../oauth/reach.js";
import { TRPCError } from "@trpc/server";
import {
  factorMethods,
  factorStateOf,
  loadBindings,
  mfaGate,
} from "../auth/access.js";
import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  verifyPassword,
} from "../auth/argon2.js";
import {
  backupCodesIfNone,
  backupCodesLeft,
  consumeBackupCode,
  dropCodesOfNoFactor,
  giveBackupCodes,
} from "../auth/backup-store.js";
import {
  assertCodeMayLeave,
  type AskedCode,
  clearEmailFactor,
  confirmEmailFactor,
  consumeEmailOtp,
  hasEmailFactor,
  issueEmailOtp,
  purposeOf,
} from "../auth/email-otp.js";
import {
  authenticationResponseSchema,
  registrationResponseSchema,
} from "../auth/ceremony.js";
import { passkeysEligible } from "../auth/relying-party.js";
import {
  MFA_ATTEMPT_LIMIT,
  MFA_COOKIE,
  createLoginChallenge,
  deleteLoginChallenge,
  failLoginChallenge,
  findLoginChallenge,
} from "../auth/challenge.js";
import { recordAuthEvent } from "../auth/auth-events.js";
import {
  clearFailures,
  countUnknownAddressFailure,
  currentLock,
  lockOf,
  type LockedAccount,
  unknownAddressLocked,
} from "../auth/lockout.js";
import { loginInputSchema } from "../auth/login.js";
import {
  newAddressSchema,
  ownAccountProofSchema,
  proveOwnAccount,
  sessionStartedAt,
} from "../auth/own-account-proof.js";
import {
  assertOwnAddressMoves,
  changeOwnAddress,
  ownAddressKeeper,
} from "../auth/own-address.js";
import { assertPasswordPolicy } from "../auth/password-policy.js";
import {
  profileManaged,
  renameOwnAccount,
  setOwnLocale,
} from "../auth/profile.js";
import {
  changePassword,
  createAskedResetLink,
  findResetLink,
  hasPassword,
  resetPassword,
} from "../auth/password-reset.js";
import {
  sendAddressMail,
  sendEmailOtpMail,
  sendResetLink,
  sendSecurityNotice,
  sendSignupMail,
  type SecurityMailDeps,
} from "../auth/security-mail.js";
import {
  createSignupRequest,
  accountFromSignup,
  findSignupRequest,
} from "../auth/signup-requests.js";
import {
  SESSION_COOKIE,
  SSO_AGAIN_COOKIE,
  createSession,
  type SessionUser,
  hashSessionToken,
  isSessionToken,
  revokeSession,
  sessionCookieOptions,
  ssoAgainOptions,
  withActingRights,
  type SignOn,
} from "../auth/session.js";
import {
  backupCodeSchema,
  confirmSignupSchema,
  emailOtpCodeSchema,
  signupInputSchema,
  factorProofSchema,
  givenPasswordSchema,
  newPasswordSchema,
  totpCodeSchema,
  totpConfirmSchema,
} from "../auth/signup.js";
import { proveFactorChange } from "../auth/factor-step-up.js";
import {
  compareProof,
  failedAttempt,
  type GivenProof,
  hasProof,
  ownPassword,
} from "../auth/proofs.js";
import { assertSignInAddressAllowed } from "../auth/sign-in-allowlist.js";
import { assertPasswordSignupAllowed } from "../auth/sso-only.js";
import { bindAfterProof } from "../auth/sso.js";
import {
  createApiToken,
  listApiTokens,
  revokeApiToken,
  tokenDays,
} from "../auth/tokens.js";
import { consumeTotpCode, saveTotpSecret } from "../auth/totp.js";
import {
  acceptedTotpStep,
  generateTotpSecret,
  totpUri,
} from "../auth/totp-code.js";
import {
  beginAuthentication,
  beginRegistration,
  finishAuthentication,
  finishRegistration,
  listPasskeys,
  removePasskey,
} from "../auth/webauthn.js";
import { hasAccounts, signupDecision } from "../admin.js";
import { readLogoVersion } from "../instance-logo.js";
import { resolveSmtp } from "../integrations/smtp.js";
import { smtpReady } from "../mail.js";
import { resolveLocale } from "../mail-i18n.js";
import { liveProviders } from "../integrations/sign-on.js";
import { readGateSettings, readSettings, writeSettings } from "../settings.js";
import { eraseAccount } from "../data/erasure.js";
import { useInstallToken } from "../auth/installation-token.js";
import type { Context } from "./context.js";
import {
  acceptInvitation,
  answerInvitation,
  invitationPreview,
  listInvitationsFor,
} from "../data/sharing.js";
import {
  callSession,
  extendSessionCookie,
  asking,
  requireUser,
  t,
} from "./init.js";
import { mapProcedureError } from "./map-error.js";
import { logFault } from "../http.js";

function clearCookie(ctx: Context, name: string): void {
  ctx.res.setCookie(name, "", sessionCookieOptions(new Date(0)));
}

/**
 * Why the instance would refuse, now, to make the account a sign-up's link
 * asks for: what `confirmSignup` checks, said before it is tried.
 */
async function signupRefusal(
  ctx: Context,
  email: string,
): Promise<
  | "password_sign_in_disabled"
  | "signup_closed"
  | "signup_domain_not_allowed"
  | null
> {
  const settings = await readSettings(ctx.db);
  if (settings.ssoOnly) return "password_sign_in_disabled";
  const decision = await signupDecision(ctx.db, email, ctx.env.ADMIN_EMAILS);
  return decision.allowed ? null : (decision.refusal ?? "signup_closed");
}

/** A code by email is no factor of who holds a role of Administration. */
function refuseRoleHolder(user: SessionUser): void {
  if (instanceCallers(user).length > 0) {
    throw new AppError("email_factor_administrator");
  }
}

/** A token acts for its owner. It does not change the account itself. */
function refuseApiToken(ctx: Context): void {
  if (ctx.tokenScope) throw new AppError("access_denied");
}

/**
 * Replacing an authenticator or registering a passkey. A proof left out
 * guesses nothing: a first factor, which asks none, is added even while
 * the account is locked.
 */
async function assertFactorChange(
  ctx: Context,
  userId: string,
  kind: "totp" | "passkey" | "email",
  given: GivenProof,
): Promise<void> {
  refuseApiToken(ctx);
  const compare = () =>
    proveFactorChange(ctx.db, ctx.env.AUTH_ENCRYPTION_KEY, userId, kind, given);
  const found = hasProof(given)
    ? await compareProof(ctx, userId, "second_factor", given, compare)
    : await compare();
  if (found !== "ok") throw new AppError("invalid_credentials");
}

/** A refused sign-in: logged, and kept in the sign-in trail (ADR 0042). */
async function signInFailed(
  ctx: Context,
  method: SignInMethod,
  userId: string | null,
  detail: SignInDetail,
): Promise<void> {
  ctx.req.log.warn("authentication failed");
  await recordAuthEvent(ctx.db, {
    action: "login_failure",
    userId,
    method,
    detail,
    ip: ctx.req.ip,
  });
}

/**
 * Mails a code the account asked for, and says until when it works.
 * Refused where mail is not set up, and when a code was sent for the same
 * thing in the last minute, or five in the last hour: before the proof is
 * taken, which would be spent on a mail that does not leave.
 */
async function sendCode(
  ctx: Context,
  userId: string,
  asked: AskedCode,
  prove: () => Promise<void>,
  send: (issued: { code: string; expiresAt: Date }) => Promise<boolean>,
): Promise<{ expiresAt: string }> {
  if (!smtpReady((await resolveSmtp(ctx.db, ctx.env)).config)) {
    throw new AppError("smtp_not_configured");
  }
  await assertCodeMayLeave(ctx.db, userId, purposeOf(asked));
  await prove();
  const issued = await issueEmailOtp(
    ctx.db,
    userId,
    asked,
    ctx.env.AUTH_ENCRYPTION_KEY,
  );
  let sent = false;
  try {
    sent = await send(issued);
  } catch (error) {
    ctx.req.log.warn({ err: error }, "code by email not sent");
  }
  if (!sent) throw new AppError("email_otp_not_sent");
  return { expiresAt: issued.expiresAt.toISOString() };
}

/** Mails the account a code for its second factor, once `prove` passes. */
function sendFactorCode(
  ctx: Context,
  userId: string,
  purpose: "enroll" | "login",
  prove: () => Promise<void> = async () => {},
): Promise<{ expiresAt: string }> {
  return sendCode(ctx, userId, purpose, prove, (issued) =>
    sendEmailOtpMail(mailDeps(ctx), userId, { ...issued, purpose }),
  );
}

/**
 * Refuses what is not proved to come from the account's holder, before what
 * a borrowed session must not do: `proveOwnAccount` says what it asks.
 */
async function assertOwnAccount(
  ctx: Context,
  userId: string,
  purpose: "own_account" | "own_address",
  given: GivenProof,
): Promise<void> {
  const proved = await compareProof(ctx, userId, purpose, given, async () =>
    proveOwnAccount(ctx.db, ctx.env.AUTH_ENCRYPTION_KEY, {
      userId,
      startedAt: await sessionStartedAt(
        ctx.db,
        ctx.req.cookies[SESSION_COOKIE],
      ),
      proof: given,
    }),
  );
  if (proved === "stale") throw new AppError("fresh_sign_in_required");
  if (proved !== "ok") throw new AppError("invalid_credentials");
}

function mailDeps(ctx: Context): SecurityMailDeps {
  return { db: ctx.db, env: ctx.env, log: ctx.req.log };
}

/**
 * Mails the link a person asked for, if the address has an enabled account
 * that keeps a password here, or may set its first: what follows the
 * answer, whoever the address is.
 */
async function mailAskedReset(ctx: Context, email: string): Promise<void> {
  const ip = ctx.req.ip;
  const account = await ctx.db
    .selectFrom("users as u")
    .select("u.id")
    .where("u.email", "=", email)
    .where("u.disabledAt", "is", null)
    .executeTakeFirst();
  const link = account && (await createAskedResetLink(ctx.db, account.id));
  if (!link) return;
  await recordAuthEvent(ctx.db, {
    action: "password_reset_requested",
    userId: account.id,
    method: "password",
    detail: "self_service",
    ip,
  });
  await sendResetLink(mailDeps(ctx), account.id, { ...link, byAdmin: false });
}

/**
 * A second factor added to one's own account, or its backup codes made
 * again (ADR 0157): on the sign-in trail, and told by mail, since a
 * borrowed session could add one.
 */
async function factorAdded(
  ctx: Context,
  userId: string,
  method: "totp" | "webauthn" | "email" | "backup",
): Promise<void> {
  await recordAuthEvent(ctx.db, {
    action: "factor_added",
    userId,
    actorId: userId,
    method,
    detail: "self_service",
    ip: ctx.req.ip,
  });
  await sendSecurityNotice(mailDeps(ctx), userId, {
    kind: "factor_added",
    method,
  });
}

/**
 * A locked account is refused before its password or code is looked at,
 * so a lock tells nothing of whether the guess was right.
 */
async function refuseLocked(
  ctx: Context,
  account: LockedAccount,
  method: SignInMethod,
  answer: "account_locked" | "password_sign_in_disabled",
): Promise<void> {
  const lock = await currentLock(
    ctx.db,
    account,
    await readGateSettings(ctx.db),
  );
  if (lock.locked) {
    await signInFailed(ctx, method, account.id, "account_locked");
    throw new AppError(answer);
  }
}

/**
 * The session of a sign-in. A first binding that waited for this proof is
 * written with it, in one transaction: neither exists without the other.
 */
async function openSession(
  ctx: Context,
  userId: string,
  signOn?: SignOn | null,
): Promise<Awaited<ReturnType<typeof createSession>>> {
  const binding = signOn?.binding;
  if (!signOn || !binding) return createSession(ctx.db, userId, signOn);
  const live = await liveProviders(ctx.db, ctx.env);
  const session = await ctx.db.transaction().execute(async (tx) => {
    await bindAfterProof(tx, signOn.provider, binding, userId, live);
    return createSession(tx, userId, signOn);
  });
  await sendSecurityNotice(mailDeps(ctx), userId, { kind: "sso_linked" });
  return session;
}

async function issueSession(
  ctx: Context,
  userId: string,
  method: SignInMethod,
  /** The provider a second step finishes the sign-in of; none for a password. */
  signOn?: SignOn | null,
): Promise<void> {
  let session: Awaited<ReturnType<typeof createSession>>;
  try {
    session = await openSession(ctx, userId, signOn);
  } catch (error) {
    if (
      error instanceof AppError &&
      (error.code === "account_disabled" ||
        error.code === "instance_maintenance")
    ) {
      await signInFailed(ctx, method, userId, error.code);
    }
    if (
      error instanceof AppError &&
      (error.code === "sso_account_linked" ||
        error.code === "challenge_expired")
    ) {
      clearCookie(ctx, MFA_COOKIE);
      await signInFailed(ctx, method, userId, error.code);
    }
    if (
      error instanceof AppError &&
      error.code === "password_sign_in_disabled"
    ) {
      clearCookie(ctx, MFA_COOKIE);
      await signInFailed(ctx, method, userId, "invalid_credentials");
    }
    throw error;
  }
  clearCookie(ctx, MFA_COOKIE);
  // The session this browser had is replaced: it would stay open behind it.
  await revokeSession(ctx.db, ctx.req.cookies[SESSION_COOKIE]);
  ctx.res.setCookie(
    SESSION_COOKIE,
    session.token,
    sessionCookieOptions(session.expiresAt),
  );
  await clearFailures(ctx.db, userId);
  await recordAuthEvent(ctx.db, {
    action: "login_success",
    userId,
    method,
    ip: ctx.req.ip,
  });
}

async function requireChallenge(ctx: Context) {
  const challenge = await findLoginChallenge(
    ctx.db,
    ctx.req.cookies[MFA_COOKIE],
  );
  if (!challenge || challenge.attempts >= MFA_ATTEMPT_LIMIT) {
    if (challenge) {
      await deleteLoginChallenge(ctx.db, challenge.id);
    }
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }
  const settings = await readGateSettings(ctx.db);
  // The list of sign-in addresses holds at every step (ADR 0055): a
  // sign-in begun on an allowed network is not finished from another, and
  // a list made narrower meanwhile holds. The challenge stays, for the
  // person back on an allowed network.
  assertSignInAddressAllowed(settings.signInAllowlist, ctx.req.ip);
  const lock = await lockOf(ctx.db, challenge.userId, settings);
  if (lock.locked) {
    await deleteLoginChallenge(ctx.db, challenge.id);
    clearCookie(ctx, MFA_COOKIE);
    await signInFailed(ctx, "password", challenge.userId, "account_locked");
    throw new AppError("account_locked");
  }
  return challenge;
}

/** The address an invitation's link was sent to, while it is live. */
async function invitedAddress(
  ctx: Context,
  token: string,
): Promise<string | null> {
  try {
    return (await invitationPreview(ctx.db, token)).email;
  } catch (error) {
    if (error instanceof AppError && error.code === "invalid_invitation") {
      return null;
    }
    throw error;
  }
}

/** The page's language, which the app sends, when TableurDB speaks it. */
function pageLocale(ctx: Context): Locale | null {
  const header = ctx.req.headers["accept-language"];
  return (
    acceptedLocale(Array.isArray(header) ? header.join(",") : header) ?? null
  );
}

/** An application's id: one of ours, or the address it introduces itself by. */
const applicationIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(APPLICATION_ADDRESS_MAX_LENGTH);

export const authRouter = t.router({
  /**
   * Public: how sign-up works here, the default language, and what the
   * sign-in page and the app tell everyone (maintenance, the banner).
   */
  instance: asking({ exception: "signIn" }).query(async ({ ctx }) => {
    const settings = await readSettings(ctx.db);
    const mailReady = smtpReady((await resolveSmtp(ctx.db, ctx.env)).config);
    const accounts = await hasAccounts(ctx.db);
    return {
      // What a sign-up meets: the first account sets the instance up,
      // whatever the policy says (`signupAllowed`).
      signup: accounts ? settings.signup : ("open" as const),
      // No account yet: the form asks for the operator's token (ADR 0080).
      firstAccount: !accounts,
      defaultLocale: settings.defaultLocale,
      maintenance: settings.maintenance,
      banner: settings.banner,
      // How the instance presents itself (ADR 0072): its name and logo
      // wherever the product's would be, its note on the sign-in pages.
      instanceName: settings.instanceName,
      signInMessage: settings.signInMessage,
      logo: await readLogoVersion(ctx.db),
      // What the forms need to say (ADR 0043); never the lock's limits.
      passwordMinLength: settings.passwordMinLength,
      ssoOnly: settings.ssoOnly,
      selfReset:
        !settings.ssoOnly && settings.passwordReset === "self" && mailReady,
      // Past the first account, a sign-up proves its address by a link
      // mailed to it, or comes from an invitation's link (ADR 0058): with
      // no email, a sign-up of one's own is refused, and the page says so
      // before anything is typed.
      signupNeedsMail: !mailReady && accounts,
      /** Whether mail is set up: a code by email can be chosen (ADR 0085). */
      mailReady,
      publicLinks: settings.publicLinks,
      // Whether an automation may run a script here (ADR 0099).
      automationScripts: settings.automationScripts,
      tokenMaxDays: settings.tokenMaxDays,
      // What delete dialogs tell: how long the trash keeps things.
      trashDays: settings.trashDays,
      // The basemap of map views, and the credit it asks for (ADR 0068).
      mapTileUrl: settings.mapTileUrl,
      mapTileCredit: settings.mapTileCredit,
      // The day a week starts on, for everyone (ADR 0275).
      weekStart: settings.weekStart,
      // WebAuthn RP ID needs a hostname in PUBLIC_URL (ADR 0029).
      passkeysEligible: passkeysEligible(ctx.env.PUBLIC_URL),
    };
  }),
  /**
   * A password sign-up (ADR 0058). The first account, and one that comes
   * from an invitation to this very address, are made at once. Any other
   * waits for its address to be proved: a link is mailed to it, and the
   * answer is the same whether or not the address already has an account.
   */
  signup: asking({ exception: "signIn" })
    .input(signupInputSchema)
    .mutation(async ({ ctx, input }) => {
      const settings = await readSettings(ctx.db);
      assertSignInAddressAllowed(settings.signInAllowlist, ctx.req.ip);
      assertPasswordSignupAllowed(settings);
      const email = input.email.toLowerCase();
      const decision = await signupDecision(
        ctx.db,
        email,
        ctx.env.ADMIN_EMAILS,
      );
      if (!decision.allowed) {
        ctx.req.log.warn("signup refused by policy");
        throw new AppError(decision.refusal ?? "signup_closed");
      }
      assertPasswordPolicy(input.password, settings, email);
      const passwordHash = await hashPassword(input.password);
      // The first account administers the instance: it takes the token
      // only its operator can ask for (ADR 0080), once everything else
      // about the sign-up holds, so that a mistyped password costs none.
      if (decision.firstAccount) {
        await useInstallToken(ctx.db, input.installToken);
      }
      if (
        decision.firstAccount ||
        (input.invitation !== undefined &&
          (await invitedAddress(ctx, input.invitation)) === email)
      ) {
        const userId = await accountFromSignup(ctx.db, {
          email,
          displayName: input.displayName,
          passwordHash,
          isAdmin: decision.isAdmin,
          locale: pageLocale(ctx),
        });
        // The instance keeps the time of whoever sets it up (ADR 0273).
        const { timeZone } = input;
        if (decision.firstAccount && timeZone && isTimeZone(timeZone)) {
          await writeSettings(
            ctx.db,
            userId,
            { defaultTimeZone: timeZone },
            ctx.req.ip,
          );
        }
        await issueSession(ctx, userId, "signup");
        return { status: "session" as const };
      }
      if (!smtpReady((await resolveSmtp(ctx.db, ctx.env)).config)) {
        throw new AppError("signup_needs_mail");
      }
      const locale = resolveLocale(pageLocale(ctx), settings.defaultLocale);
      const existing = await ctx.db
        .selectFrom("users")
        .select("id")
        .where("email", "=", email)
        .executeTakeFirst();
      // Kept for an address that has an account too, though its link goes
      // nowhere: it counts what the mailbox gets, and takes the same time.
      const link = await createSignupRequest(ctx.db, {
        email,
        displayName: input.displayName,
        passwordHash,
      });
      // Not awaited: how long the mail takes tells nothing of the address.
      if (link) {
        void sendSignupMail(
          mailDeps(ctx),
          existing
            ? { to: email, locale, kind: "exists" }
            : { to: email, locale, kind: "link", ...link },
        ).catch((error: unknown) => {
          logFault(ctx.req, error, "sign-up mail failed");
        });
      }
      return { status: "verify" as const };
    }),
  /**
   * Public: whether a sign-up's link still works, and for which address.
   * The policy holds when the account is made: a link whose sign-up the
   * instance would now refuse (sign-up closed since, the address's domain
   * no longer taken, password sign-in off) says why before a password is
   * asked for nothing. Only the mailbox that got the link reads it, and
   * the length a password chosen there must have.
   */
  signupLink: asking({ exception: "signIn" })
    .input(z.object({ token: z.string().max(100) }))
    .query(async ({ ctx, input }) => {
      const request = await findSignupRequest(ctx.db, input.token);
      if (!request) return { valid: false as const };
      return {
        valid: true as const,
        email: request.email,
        passwordMinLength: (await readSettings(ctx.db)).passwordMinLength,
        refusal: await signupRefusal(ctx, request.email),
      };
    }),
  /**
   * Public: opens a sign-up's link. The password chosen at sign-up proves
   * the person who opens it made the sign-up; or the mailbox's holder
   * chooses a password and a name there (ADR 0176), so that sign-ups
   * someone else made with the address never keep its holder out, and
   * their password is never the account's. The account is made, every
   * other request for the address goes, and the person is signed in.
   */
  confirmSignup: asking({ exception: "signIn" })
    .input(confirmSignupSchema)
    .mutation(async ({ ctx, input }) => {
      const settings = await readSettings(ctx.db);
      assertSignInAddressAllowed(settings.signInAllowlist, ctx.req.ip);
      assertPasswordSignupAllowed(settings);
      const request = await findSignupRequest(ctx.db, input.token);
      if (!request) throw new AppError("invalid_signup_link");
      let { displayName, passwordHash } = request;
      if ("newPassword" in input) {
        // The link proves the mailbox, as a reset link does: its holder
        // sets the password, and none chosen at sign-up is kept.
        assertPasswordPolicy(input.newPassword, settings, request.email);
        passwordHash = await hashPassword(input.newPassword);
        displayName = input.displayName;
      } else if (
        !(await verifyPassword(request.passwordHash, input.password))
      ) {
        throw new AppError("invalid_credentials");
      }
      // The policy may have changed since: it holds when the account is made.
      const decision = await signupDecision(
        ctx.db,
        request.email,
        ctx.env.ADMIN_EMAILS,
      );
      if (!decision.allowed) {
        throw new AppError(decision.refusal ?? "signup_closed");
      }
      const userId = await accountFromSignup(ctx.db, {
        email: request.email,
        displayName,
        passwordHash,
        isAdmin: decision.isAdmin,
        locale: pageLocale(ctx),
      });
      await issueSession(ctx, userId, "signup");
      return { status: "session" as const };
    }),
  login: asking({ exception: "signIn" })
    .input(loginInputSchema)
    .mutation(async ({ ctx, input }) => {
      const settings = await readGateSettings(ctx.db);
      assertSignInAddressAllowed(settings.signInAllowlist, ctx.req.ip);
      const user = await ctx.db
        .selectFrom("users as u")
        .innerJoin("passwordHashes as p", "p.userId", "u.id")
        .select([
          "u.id",
          "p.hash",
          "u.disabledAt",
          isAdminOf("u.id").as("isAdmin"),
          "u.lockedAt",
        ])
        .where("u.email", "=", input.email.toLowerCase())
        .executeTakeFirst();
      const passwordOk = await verifyPassword(
        user?.hash ?? DUMMY_PASSWORD_HASH,
        input.password,
      );
      // Under single sign-on only, a password opens nothing for a person: the
      // same answer whether it is right, wrong, or the account does not exist,
      // and nothing to count toward a lock.
      if (settings.ssoOnly && !user?.isAdmin) {
        await signInFailed(
          ctx,
          "password",
          user?.id ?? null,
          "invalid_credentials",
        );
        throw new AppError("password_sign_in_disabled");
      }
      // Under single sign-on only, the lock answers as every address does
      // (ADR 0114): only an administrator's password is still asked, so a
      // lock would tell which addresses administer the instance. The trail
      // keeps that it was the lock.
      if (user) {
        await refuseLocked(
          ctx,
          user,
          "password",
          settings.ssoOnly ? "password_sign_in_disabled" : "account_locked",
        );
      }
      // An address with no account locks as an account does, so that the
      // lock tells nothing of whether it has one. The trail keeps what
      // happened: a sign-in that failed on an address nobody has.
      if (
        !user &&
        (await unknownAddressLocked(
          ctx.db,
          ctx.env.AUTH_ENCRYPTION_KEY,
          input.email,
          settings,
        ))
      ) {
        await signInFailed(ctx, "password", null, "invalid_credentials");
        throw new AppError("account_locked");
      }
      if (!user || !passwordOk) {
        await signInFailed(
          ctx,
          "password",
          user?.id ?? null,
          "invalid_credentials",
        );
        if (user) await failedAttempt(ctx, user.id);
        else {
          await countUnknownAddressFailure(
            ctx.db,
            ctx.env.AUTH_ENCRYPTION_KEY,
            input.email,
            settings,
          );
        }
        // An administrator's mistyped password answers as anyone's does here:
        // another answer would tell which addresses administer the instance.
        throw new AppError(
          settings.ssoOnly
            ? "password_sign_in_disabled"
            : "invalid_credentials",
        );
      }
      if (user.disabledAt) {
        await signInFailed(ctx, "password", user.id, "account_disabled");
        throw new AppError("account_disabled");
      }
      const methods = await factorMethods(ctx.db, user.id);
      if (methods.length > 0) {
        const challenge = await createLoginChallenge(ctx.db, user.id);
        await revokeSession(ctx.db, ctx.req.cookies[SESSION_COOKIE]);
        clearCookie(ctx, SESSION_COOKIE);
        ctx.res.setCookie(
          MFA_COOKIE,
          challenge.token,
          sessionCookieOptions(challenge.expiresAt),
        );
        return { status: "mfa" as const, methods };
      }
      await issueSession(ctx, user.id, "password");
      return { status: "session" as const, methods };
    }),
  logout: asking({ exception: "signIn" }).mutation(async ({ ctx }) => {
    const token = ctx.req.cookies[SESSION_COOKIE];
    const ended = await revokeSession(ctx.db, token);
    if (ended) {
      await recordAuthEvent(ctx.db, {
        action: "logout",
        userId: ended.userId,
        ip: ctx.req.ip,
      });
      if (isSessionToken(token)) {
        ctx.hub.closeSession(hashSessionToken(token));
      }
      // The provider's own session stays open: the next sign-on from this
      // browser asks it to authenticate the person again.
      if (ended.signOn) {
        ctx.res.setCookie(SSO_AGAIN_COOKIE, "1", ssoAgainOptions());
      }
    }
    clearCookie(ctx, SESSION_COOKIE);
    clearCookie(ctx, MFA_COOKIE);
    return { ok: true as const };
  }),
  totp: t.router({
    begin: asking({ exception: "ownAccount" }).mutation(async ({ ctx }) => {
      const user = await requireUser(ctx);
      refuseApiToken(ctx);
      const secret = generateTotpSecret();
      return { secret, otpauthUrl: totpUri(secret, user.displayName) };
    }),
    confirm: asking({ exception: "ownAccount" })
      .input(totpConfirmSchema)
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        await assertFactorChange(ctx, user.id, "totp", input);
        const step = acceptedTotpStep(input.secret, input.code);
        if (step === null) {
          ctx.req.log.warn("authentication failed");
          throw new AppError("invalid_code");
        }
        await saveTotpSecret(
          ctx.db,
          user.id,
          input.secret,
          ctx.env.AUTH_ENCRYPTION_KEY,
          step,
        );
        await factorAdded(ctx, user.id, "totp");
        return {
          backupCodes: await giveBackupCodes(
            ctx.db,
            user.id,
            ctx.env.AUTH_ENCRYPTION_KEY,
          ),
        };
      }),
    verify: asking({ exception: "secondFactor" })
      .input(totpCodeSchema)
      .mutation(async ({ ctx, input }) => {
        const challenge = await requireChallenge(ctx);
        // A code is taken once, so one replayed in parallel cannot open
        // two sessions.
        const accepted = await consumeTotpCode(
          ctx.db,
          challenge.userId,
          input.code,
          ctx.env.AUTH_ENCRYPTION_KEY,
        );
        if (!accepted) {
          await failLoginChallenge(ctx.db, challenge.id);
          await signInFailed(ctx, "totp", challenge.userId, "mfa_failed");
          await failedAttempt(ctx, challenge.userId);
          throw new AppError("invalid_code");
        }
        await deleteLoginChallenge(ctx.db, challenge.id);
        await issueSession(ctx, challenge.userId, "totp", challenge.signOn);
        return { status: "session" as const };
      }),
  }),
  backup: t.router({
    /** How many of the account's codes still work. */
    left: asking({ exception: "ownAccount" }).query(async ({ ctx }) => {
      const user = await requireUser(ctx);
      refuseApiToken(ctx);
      return { left: await backupCodesLeft(ctx.db, user.id) };
    }),
    /**
     * New codes in place of those the account has: used one by one, lost,
     * or hashed under a key about to go. They open the second step as a
     * factor does, and ask the proof a passkey asks.
     */
    remake: asking({ exception: "ownAccount" })
      .input(factorProofSchema)
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        await assertFactorChange(ctx, user.id, "passkey", input);
        // They stand in for a factor: with none, there is nothing to pass.
        if ((await factorMethods(ctx.db, user.id)).length === 0) {
          throw new AppError("not_found");
        }
        const backupCodes = await giveBackupCodes(
          ctx.db,
          user.id,
          ctx.env.AUTH_ENCRYPTION_KEY,
        );
        await factorAdded(ctx, user.id, "backup");
        return { backupCodes };
      }),
    verify: asking({ exception: "secondFactor" })
      .input(backupCodeSchema)
      .mutation(async ({ ctx, input }) => {
        const challenge = await requireChallenge(ctx);
        const ok = await consumeBackupCode(
          ctx.db,
          challenge.userId,
          input.code,
          ctx.env.AUTH_ENCRYPTION_KEY,
        );
        if (!ok) {
          await failLoginChallenge(ctx.db, challenge.id);
          await signInFailed(ctx, "backup", challenge.userId, "mfa_failed");
          await failedAttempt(ctx, challenge.userId);
          throw new AppError("invalid_code");
        }
        await deleteLoginChallenge(ctx.db, challenge.id);
        await issueSession(ctx, challenge.userId, "backup", challenge.signOn);
        return { status: "session" as const };
      }),
  }),
  /**
   * A code by email as a second factor (ADR 0085): chosen from the
   * account's settings, then sent and taken at sign-in. Refused to who
   * holds a role of Administration: what they chose before is asked
   * only until they have another (`askedFactors`).
   */
  email: t.router({
    // The proof a change of factor asks is given here, where the code
    // leaves: only an enrolment begun with it has a code to confirm.
    begin: asking({ exception: "ownAccount" })
      .input(factorProofSchema.optional())
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        refuseApiToken(ctx);
        refuseRoleHolder(user);
        return sendFactorCode(ctx, user.id, "enroll", () =>
          assertFactorChange(ctx, user.id, "email", input ?? {}),
        );
      }),
    confirm: asking({ exception: "ownAccount" })
      .input(emailOtpCodeSchema)
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        refuseApiToken(ctx);
        refuseRoleHolder(user);
        if (
          !(await consumeEmailOtp(
            ctx.db,
            user.id,
            "enroll",
            input.code,
            ctx.env.AUTH_ENCRYPTION_KEY,
          ))
        ) {
          throw new AppError("email_otp_invalid");
        }
        await confirmEmailFactor(ctx.db, user.id);
        await factorAdded(ctx, user.id, "email");
        return {
          backupCodes: await backupCodesIfNone(
            ctx.db,
            user.id,
            ctx.env.AUTH_ENCRYPTION_KEY,
          ),
        };
      }),
    disable: asking({ exception: "ownAccount" })
      .input(factorProofSchema)
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        refuseApiToken(ctx);
        if (!(await hasEmailFactor(ctx.db, user.id))) {
          return { ok: true as const };
        }
        await assertFactorChange(ctx, user.id, "email", input);
        // As a passkey removed by its account is.
        await ctx.db.transaction().execute(async (tx) => {
          await clearEmailFactor(tx, user.id);
          await dropCodesOfNoFactor(tx, user.id);
          await recordAuthEvent(tx, {
            action: "factors_cleared",
            userId: user.id,
            actorId: user.id,
            method: "email",
            detail: "self_service",
            ip: ctx.req.ip,
          });
        });
        return { ok: true as const };
      }),
    send: asking({ exception: "secondFactor" }).mutation(async ({ ctx }) => {
      const challenge = await requireChallenge(ctx);
      const methods = await factorMethods(ctx.db, challenge.userId);
      if (!methods.includes("email")) {
        throw new TRPCError({ code: "UNAUTHORIZED" });
      }
      return sendFactorCode(ctx, challenge.userId, "login");
    }),
    verify: asking({ exception: "secondFactor" })
      .input(emailOtpCodeSchema)
      .mutation(async ({ ctx, input }) => {
        const challenge = await requireChallenge(ctx);
        const methods = await factorMethods(ctx.db, challenge.userId);
        const ok =
          methods.includes("email") &&
          (await consumeEmailOtp(
            ctx.db,
            challenge.userId,
            "login",
            input.code,
            ctx.env.AUTH_ENCRYPTION_KEY,
          ));
        if (!ok) {
          await failLoginChallenge(ctx.db, challenge.id);
          await signInFailed(ctx, "email", challenge.userId, "mfa_failed");
          await failedAttempt(ctx, challenge.userId);
          throw new AppError("email_otp_invalid");
        }
        await deleteLoginChallenge(ctx.db, challenge.id);
        await issueSession(ctx, challenge.userId, "email", challenge.signOn);
        return { status: "session" as const };
      }),
  }),
  webauthn: t.router({
    registerBegin: asking({ exception: "ownAccount" })
      .input(factorProofSchema.optional())
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        try {
          await assertFactorChange(ctx, user.id, "passkey", input ?? {});
          return await beginRegistration(ctx.db, ctx.env, user);
        } catch (error) {
          mapProcedureError(error, ctx.req.log);
        }
      }),
    registerFinish: asking({ exception: "ownAccount" })
      .input(registrationResponseSchema)
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        try {
          // The proof was given to begin: only a ceremony begun with it
          // left a challenge to finish, and that challenge is taken once.
          refuseApiToken(ctx);
          await finishRegistration(ctx.db, ctx.env, user.id, input);
          await factorAdded(ctx, user.id, "webauthn");
          return {
            backupCodes: await backupCodesIfNone(
              ctx.db,
              user.id,
              ctx.env.AUTH_ENCRYPTION_KEY,
            ),
          };
        } catch (error) {
          mapProcedureError(error, ctx.req.log);
        }
      }),
    list: asking({ exception: "ownAccount" }).query(async ({ ctx }) => {
      const user = await requireUser(ctx);
      refuseApiToken(ctx);
      return listPasskeys(ctx.db, user.id);
    }),
    remove: asking({ exception: "ownAccount" })
      .input(factorProofSchema.extend({ id: z.uuid() }))
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        const { id, ...proof } = input;
        await assertFactorChange(ctx, user.id, "passkey", proof);
        await removePasskey(ctx.db, user.id, id, ctx.req.ip);
        return { ok: true as const };
      }),
    authenticateBegin: asking({ exception: "secondFactor" }).mutation(
      async ({ ctx }) => {
        const challenge = await requireChallenge(ctx);
        try {
          return await beginAuthentication(ctx.db, ctx.env, challenge.userId);
        } catch (error) {
          mapProcedureError(error, ctx.req.log);
        }
      },
    ),
    authenticateFinish: asking({ exception: "secondFactor" })
      .input(authenticationResponseSchema)
      .mutation(async ({ ctx, input }) => {
        const challenge = await requireChallenge(ctx);
        try {
          await finishAuthentication(ctx.db, ctx.env, challenge.userId, input);
        } catch (error) {
          await failLoginChallenge(ctx.db, challenge.id);
          await signInFailed(ctx, "webauthn", challenge.userId, "mfa_failed");
          await failedAttempt(ctx, challenge.userId);
          mapProcedureError(error, ctx.req.log);
        }
        await deleteLoginChallenge(ctx.db, challenge.id);
        try {
          await issueSession(
            ctx,
            challenge.userId,
            "webauthn",
            challenge.signOn,
          );
          return { status: "session" as const };
        } catch (error) {
          mapProcedureError(error, ctx.req.log);
        }
      }),
  }),
  /**
   * The second step under way, for a sign-in that started elsewhere (single
   * sign-on): the factors it may use, or null.
   */
  challenge: asking({ exception: "signIn" }).query(async ({ ctx }) => {
    const challenge = await findLoginChallenge(
      ctx.db,
      ctx.req.cookies[MFA_COOKIE],
    );
    if (!challenge || challenge.attempts >= MFA_ATTEMPT_LIMIT) return null;
    return { methods: await factorMethods(ctx.db, challenge.userId) };
  }),
  /** The person changes their own password; their other sessions end. */
  changePassword: asking({ exception: "ownAccount" })
    .input(
      z.object({
        current: givenPasswordSchema,
        password: newPasswordSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        // A token acts for its owner, never as them: no password change.
        if (ctx.tokenScope) throw new AppError("access_denied");
        const given = { password: input.current };
        const found = await compareProof(
          ctx,
          user.id,
          "own_password",
          given,
          () => ownPassword(ctx, user.id, given.password),
        );
        // The current password is always given: only an account that has
        // none leaves it out.
        if (found === "missing") throw new AppError("sso_account");
        if (found !== "ok") throw new AppError("invalid_credentials");
        if (input.password === input.current) {
          throw new AppError("password_unchanged");
        }
        assertPasswordPolicy(
          input.password,
          await readSettings(ctx.db),
          user.email,
        );
        const token = ctx.req.cookies[SESSION_COOKIE];
        const keepSessionHash = isSessionToken(token)
          ? hashSessionToken(token)
          : undefined;
        await changePassword(ctx.db, {
          userId: user.id,
          password: input.password,
          keepSessionHash,
        });
        // Other devices lost their sessions: cut their sockets. This tab
        // keeps its cookie, so its socket reconnects and is authorized again.
        ctx.hub.closeUser(user.id);
        await recordAuthEvent(ctx.db, {
          action: "password_changed",
          userId: user.id,
          method: "password",
          ip: ctx.req.ip,
        });
        await sendSecurityNotice(mailDeps(ctx), user.id, {
          kind: "password_changed",
        });
        return { ok: true as const };
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  /**
   * The name the signed-in person goes by; an identity provider that
   * provisions the account keeps it.
   */
  rename: asking({ exception: "ownAccount" })
    .input(z.object({ displayName: labelSchema }).strict())
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        refuseApiToken(ctx);
        const changed = await renameOwnAccount(ctx.db, {
          userId: user.id,
          displayName: input.displayName,
          ip: ctx.req.ip,
        });
        if (changed) ctx.req.log.info({ actor: user.id }, "account renamed");
        return { ok: true as const };
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  /**
   * The address of one's own account (ADR 0270): a code is mailed to the
   * new one, and the account moves once it is given back. Whether another
   * account has that address is said to its mailbox, never to who asks.
   */
  address: t.router({
    /** Who changes it: the page offers it to the person, or says who does. */
    keeper: asking({ exception: "ownAccount" }).query(async ({ ctx }) => {
      const user = await requireUser(ctx);
      return { keeper: await ownAddressKeeper(ctx.db, ctx.env, user.id) };
    }),
    begin: asking({ exception: "ownAccount" })
      .input(newAddressSchema)
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        refuseApiToken(ctx);
        const newAddress = input.email.toLowerCase();
        await assertOwnAddressMoves(ctx.db, ctx.env, {
          userId: user.id,
          newAddress,
        });
        return sendCode(
          ctx,
          user.id,
          { newAddress },
          () => assertOwnAccount(ctx, user.id, "own_address", input),
          async (issued) => {
            const other = await ctx.db
              .selectFrom("users")
              .select("id")
              .where("email", "=", newAddress)
              .where("id", "<>", user.id)
              .executeTakeFirst();
            return sendAddressMail(mailDeps(ctx), user.id, {
              to: newAddress,
              code: other ? null : issued,
            });
          },
        );
      }),
    confirm: asking({ exception: "ownAccount" })
      .input(emailOtpCodeSchema)
      .mutation(async ({ ctx, input }) => {
        const user = await requireUser(ctx);
        refuseApiToken(ctx);
        const changed = await changeOwnAddress(ctx.db, ctx.env, {
          userId: user.id,
          code: input.code,
          ip: ctx.req.ip,
        });
        if (changed) {
          ctx.req.log.info({ actor: user.id }, "account address changed");
        }
        return { ok: true as const };
      }),
  }),
  /**
   * The language the person reads the app in, which the app says once it
   * knows the session (ADR 0219): mail to them is written in it.
   */
  setLanguage: asking({ exception: "ownAccount" })
    .input(z.object({ locale: z.enum(LOCALES) }).strict())
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      refuseApiToken(ctx);
      await setOwnLocale(ctx.db, { userId: user.id, locale: input.locale });
      return { ok: true as const };
    }),
  /**
   * Public: mails a reset link when the instance lets people ask for one.
   * The answer is the same whether the address has an account or not, and
   * is given before the address is looked up: how long it takes tells
   * nothing either.
   */
  requestPasswordReset: asking({ exception: "signIn" })
    .input(z.object({ email: z.email().max(254) }))
    .mutation(async ({ ctx, input }) => {
      const settings = await readSettings(ctx.db);
      if (
        settings.ssoOnly ||
        settings.passwordReset !== "self" ||
        !smtpReady((await resolveSmtp(ctx.db, ctx.env)).config)
      ) {
        throw new AppError("password_reset_disabled");
      }
      void mailAskedReset(ctx, input.email.toLowerCase()).catch(
        (error: unknown) => {
          logFault(ctx.req, error, "reset mail failed");
        },
      );
      return { ok: true as const };
    }),
  /**
   * Public: whether a reset link still works, whether it gives an account
   * its first password, and the length to choose.
   */
  resetLink: asking({ exception: "signIn" })
    .input(z.object({ token: z.string().max(100) }))
    .query(async ({ ctx, input }) => {
      const [link, settings] = await Promise.all([
        findResetLink(ctx.db, input.token),
        readSettings(ctx.db),
      ]);
      return {
        valid: link !== null,
        first: link?.first ?? false,
        passwordMinLength: settings.passwordMinLength,
      };
    }),
  /** Public: sets the new password a link allows, once. */
  resetPassword: asking({ exception: "signIn" })
    .input(
      z.object({
        token: z.string().max(100),
        password: newPasswordSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        const done = await resetPassword(
          ctx.db,
          input.token,
          input.password,
          await readSettings(ctx.db),
        );
        ctx.hub.closeUser(done.userId);
        await recordAuthEvent(ctx.db, {
          action: "password_reset",
          userId: done.userId,
          method: "password",
          detail: done.byAdmin ? "admin_reset" : "self_service",
          ip: ctx.req.ip,
        });
        await sendSecurityNotice(mailDeps(ctx), done.userId, {
          kind: "password_changed",
        });
        // Someone else's, when the link was opened where they are signed in.
        await revokeSession(ctx.db, ctx.req.cookies[SESSION_COOKIE]);
        clearCookie(ctx, SESSION_COOKIE);
        clearCookie(ctx, MFA_COOKIE);
        return { ok: true as const };
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  erase: asking({ exception: "ownAccount" })
    .input(ownAccountProofSchema)
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        // A token acts for its holder on rows, never on the account.
        refuseApiToken(ctx);
        await assertOwnAccount(ctx, user.id, "own_account", input);
        await eraseAccount(ctx.db, user.id, ctx.env.ADMIN_EMAILS);
        ctx.hub.closeUser(user.id);
        clearCookie(ctx, SESSION_COOKIE);
        clearCookie(ctx, MFA_COOKIE);
        return { ok: true as const };
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  tokens: asking({ exception: "ownAccount" }).query(async ({ ctx }) => {
    const user = await requireUser(ctx);
    return { tokens: await listApiTokens(ctx.db, user.id) };
  }),
  createToken: asking({ exception: "ownAccount" })
    .input(createApiTokenInputSchema)
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        refuseApiToken(ctx);
        const policy = await readGateSettings(ctx.db);
        if (policy.apiTokens === "admins" && !user.isAdmin) {
          throw new AppError("api_tokens_restricted");
        }
        return await createApiToken(ctx.db, user.id, input.name, {
          baseIds: input.baseIds,
          readOnly: input.readOnly,
          allowDelete: input.allowDelete,
          days: tokenDays(input.days, policy),
        });
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  revokeToken: asking({ exception: "ownAccount" })
    .input(revokeApiTokenInputSchema)
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        refuseApiToken(ctx);
        await revokeApiToken(ctx.db, user.id, input.tokenId);
        return { ok: true as const };
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  /**
   * The application a person is asked to allow, for the consent page, and
   * the name the instance signs its answer with (RFC 9207).
   */
  oauthClient: asking({ exception: "ownAccount" })
    .input(z.object({ clientId: applicationIdSchema }).strict())
    .query(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        refuseApiToken(ctx);
        const client = await previewOauthClient(
          ctx.db,
          user.id,
          input.clientId,
        );
        return client && { ...client, issuer: issuerOf(ctx.env.PUBLIC_URL) };
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  /**
   * The bases an application may be given, and what its token reaches in
   * each (the whole base, or some of its tables): what the consent checks.
   */
  oauthReach: asking({
    exception: "ownAccount",
    filters: ["rows.read", "api.access"],
  }).query(async ({ ctx }) => {
    const user = await requireUser(ctx);
    try {
      refuseApiToken(ctx);
      return { bases: await tokenReach(ctx.db, user.id) };
    } catch (error) {
      mapProcedureError(error, ctx.req.log);
    }
  }),
  /**
   * Consent for an OAuth client (ADR 0094): issues a one-time code the
   * application exchanges at /oauth/token. Session only; never a bearer.
   */
  oauthConsent: asking({
    exception: "ownAccount",
    also: ["rows.read", "api.access"],
  })
    .input(
      z
        .object({
          clientId: applicationIdSchema,
          redirectUri: z.string().trim().min(1).max(2_000),
          codeChallenge: z.string().trim().min(43).max(128),
          baseIds: z.array(z.uuid()).min(1).max(100),
          readOnly: z.boolean().optional(),
          allowDelete: z.boolean().optional(),
        })
        .strict(),
    )
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        refuseApiToken(ctx);
        if (!isCodeChallenge(input.codeChallenge)) {
          throw new AppError("invalid_input");
        }
        const policy = await readGateSettings(ctx.db);
        if (policy.apiTokens === "admins" && !user.isAdmin) {
          throw new AppError("api_tokens_restricted");
        }
        return await issueAuthorizationCode(ctx.db, user.id, input);
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  invitation: asking({ exception: "invitation" })
    .input(z.object({ token: z.string().max(100) }))
    .query(async ({ ctx, input }) => {
      try {
        return await invitationPreview(ctx.db, input.token);
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  /** The invitations waiting for the signed-in account's address. */
  pendingInvitations: asking({ exception: "ownAccount" }).query(
    async ({ ctx }) => {
      const user = await requireUser(ctx);
      try {
        const rows = await listInvitationsFor(ctx.db, user.email);
        return {
          invitations: rows.map((row) => ({
            id: row.id,
            role: row.role,
            baseName: row.baseName,
            invitedBy: row.invitedBy,
            expiresAt: row.expiresAt.toISOString(),
          })),
        };
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    },
  ),
  /** Accepts or declines one of them: no link is needed for one's own. */
  answerInvitation: asking({ exception: "ownAccount" })
    .input(z.object({ invitationId: z.uuid(), accept: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        const joined = await answerInvitation(
          ctx.db,
          user,
          input.invitationId,
          input.accept,
        );
        return { baseId: joined?.baseId ?? null };
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
  acceptInvitation: asking({ exception: "ownAccount" })
    .input(z.object({ token: z.string().max(100) }))
    .mutation(async ({ ctx, input }) => {
      const user = await requireUser(ctx);
      try {
        return await acceptInvitation(ctx.db, user, input.token);
      } catch (error) {
        mapProcedureError(error, ctx.req.log);
      }
    }),
});

export const sessionRouter = t.router({
  providers: asking({ exception: "signIn" }).query(async ({ ctx }) => {
    const live = await liveProviders(ctx.db, ctx.env);
    return {
      oidc: live.has("oidc"),
      saml: live.has("saml"),
      github: live.has("github"),
    };
  }),
  current: asking({ exception: "signIn" }).query(async ({ ctx }) => {
    const session = await callSession(ctx);
    if (!session) {
      return null;
    }
    const { user, factors } = session;
    await extendSessionCookie(ctx, session);
    const { methods, enrolled } = factorStateOf(factors);
    const bindings = await loadBindings(ctx.db, user.id);
    const policy = await readGateSettings(ctx.db);
    const account = await ctx.db
      .selectFrom("users")
      .select(["scimUserName", "deprovisionedAt", "locale"])
      .where("id", "=", user.id)
      .executeTakeFirstOrThrow();
    return {
      ...user,
      /** An identity provider keeps the account's name: not renamed here. */
      nameManaged: profileManaged(account),
      /** The language mail to it is written in, once the app has said it. */
      locale:
        account.locale !== null && isLocale(account.locale)
          ? account.locale
          : null,
      /** Whether it has a second factor the policy counts. */
      mfaEnrolled: enrolled,
      /** Which second factors its sign-in asks for. */
      mfaMethods: methods,
      // What the policy asks of this account (ADR 0043): a factor before
      // working at all, and one before creating a base.
      mfaRequired:
        (await mfaGate(ctx.db, user, bindings, false, factors)) === "enroll",
      mfaForBases:
        (await mfaGate(ctx.db, user, [], true, factors)) === "enroll",
      hasPassword: await hasPassword(ctx.db, user.id),
      // What the policy lets this account create (ADR 0044).
      canCreateBases:
        withActingRights(user).isAdmin || policy.baseCreation === "everyone",
      canCreateTokens:
        withActingRights(user).isAdmin || policy.apiTokens === "everyone",
      /** The most bytes a file it sends may weigh. */
      largestFile: resolveAttachmentMaxBytes(
        policy,
        ctx.env.ATTACHMENT_MAX_BYTES,
      ),
    };
  }),
});
