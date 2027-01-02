import {
  holdsSixDigits,
  labelSchema,
  mayBeBackupCode,
  NAME_CHARS,
  PASSWORD_CHARS,
  safeNext,
  type SignOnRefusal,
} from "@tableurdb/core";
import {
  Button,
  Input,
  Label,
  Loading,
  notice,
  Skeleton,
  textLink,
} from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Mail } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { signInWithPasskey } from "../../lib/webauthn";
import { useLingui } from "@lingui/react/macro";
import {
  codeSentBefore,
  reasonOf,
  refusedAs,
  useErrorText,
} from "../../lib/errors";
import { looksLikeAddress, useNeeds } from "../../lib/form-needs";
import { LoadFailed } from "../shell/load-failed";
import { AuthFrame } from "./auth-frame";
import { usePageTab } from "../../lib/page-tab";

type SignupPolicy = "open" | "invite" | "closed";

/**
 * What the sign-up page shows. Nothing until the instance's policy is
 * read, so that no form appears and then goes; a closed instance, or one
 * whose accounts come from single sign-on, a notice and no form, since
 * nothing typed in it could succeed (an invitation does not open a closed
 * instance); without email, the notice that says so.
 */
export function signupView(input: {
  policy: SignupPolicy | undefined;
  ssoOnly: boolean;
  needsMail: boolean;
}): "wait" | "closed" | "sso-only" | "needs-mail" | "form" {
  if (input.policy === undefined) return "wait";
  if (input.ssoOnly) return "sso-only";
  if (input.policy === "closed") return "closed";
  return input.needsMail ? "needs-mail" : "form";
}

/**
 * Whether the sign-in page offers to create an account: only once the
 * policy is read, and only where a sign-up can succeed.
 */
export function offersSignup(input: {
  policy: SignupPolicy | undefined;
  ssoOnly: boolean;
  needsMail: boolean;
}): boolean {
  return (
    input.policy !== undefined &&
    input.policy !== "closed" &&
    !input.ssoOnly &&
    !input.needsMail
  );
}

/**
 * The invitation a sign-up comes from, when the person followed its link:
 * that link reached the address, which needs no other proof (ADR 0058).
 */
export function invitationToken(next: string): string | undefined {
  return /^\/invite\/([A-Za-z0-9_-]{32,64})$/.exec(next)?.[1];
}

/** The address a form shows: what was typed, or the invitation's until then. */
export function startingAddress(
  typed: string | null,
  invited: string | undefined,
): string {
  return typed ?? invited ?? "";
}

/**
 * Whether a sign-up from this page would be refused for want of email:
 * without it, a sign-up of one's own cannot prove its address, and only an
 * invitation's link brings someone in (ADR 0058). The page says so at once
 * instead of offering a form that cannot succeed.
 */
export function signupNeedsMail(
  instanceNeedsMail: boolean | undefined,
  next: string,
): boolean {
  return instanceNeedsMail === true && invitationToken(next) === undefined;
}

/** Whether the instance has any single sign-on to offer. */
export function hasProvider(
  offered: { oidc: boolean; saml: boolean; github: boolean } | undefined,
): boolean {
  return Boolean(offered?.oidc || offered?.saml || offered?.github);
}

/** Where a single sign-on starts, told the page the person was going to. */
export function signOnStart(
  provider: "oidc" | "saml" | "github",
  next: string,
): string {
  const start = `/auth/${provider}/start`;
  return next === "/" ? start : `${start}?next=${encodeURIComponent(next)}`;
}

export function AuthPage({
  mode,
  next: requested,
  secondStep = false,
  refused,
}: {
  mode: "login" | "signup";
  /** The `next` search parameter, unchecked. */
  next?: string;
  /** Back from single sign-on, with TableurDB's own second step to do. */
  secondStep?: boolean;
  /** Back from single sign-on refused, and why. */
  refused?: SignOnRefusal;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const navigate = useNavigate();
  const next = safeNext(requested);
  const queryClient = useQueryClient();
  const api = useTRPC();
  const session = useSession();
  const providers = useQuery(api.session.providers.queryOptions());
  const instance = useQuery(api.auth.instance.queryOptions());
  usePageTab(mode === "login" ? t`Sign in` : t`Create an account`);
  // Unread, the policy is unknown; if it cannot be read, the forms show
  // and the server decides, as before.
  const policy =
    instance.data?.signup ?? (instance.isError ? "open" : undefined);
  const ssoOnly = instance.data?.ssoOnly === true;
  // No account yet: this sign-up makes the instance's administrator, and
  // takes the token its operator asks for (ADR 0080).
  const firstAccount = instance.data?.firstAccount === true;
  // Come from an invitation, the form starts on the address it was sent
  // to: typed anew, one letter off made an account the invitation refused.
  const invitation = invitationToken(next);
  const invited = useQuery({
    ...api.auth.invitation.queryOptions({ token: invitation ?? "" }),
    enabled: invitation !== undefined,
    retry: false,
  });
  const [typedEmail, setEmail] = useState<string | null>(null);
  const email = startingAddress(typedEmail, invited.data?.email);
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [installToken, setInstallToken] = useState("");
  const [methods, setMethods] = useState<Array<"totp" | "webauthn" | "email">>(
    [],
  );
  /** Left the second step: the password form shows again. */
  const [leftSecond, setLeftSecond] = useState(false);
  const challenge = useQuery({
    ...api.auth.challenge.queryOptions(),
    enabled: secondStep,
  });
  const factors =
    methods.length > 0
      ? methods
      : secondStep &&
          !leftSecond &&
          challenge.data &&
          challenge.data.methods.length > 0
        ? challenge.data.methods
        : [];
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState("");
  /** A code by email: whether one was asked for, and what is typed. */
  const [emailSent, setEmailSent] = useState(false);
  const [mailCode, setMailCode] = useState("");
  /** Recovery path: hide TOTP/passkey and show the backup-code form alone. */
  const [useBackup, setUseBackup] = useState(false);
  const [error, setError] = useState("");
  const needs = useNeeds();
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);
  /**
   * The password form was asked for, by an administrator under single
   * sign-on alone or on the way back to it: the keyboard starts there.
   */
  const [passwordAsked, setPasswordAsked] = useState(false);
  const [sent, setSent] = useState(false);
  /** The address a sign-up's link was mailed to (ADR 0058). */
  const [awaiting, setAwaiting] = useState("");
  const finishing = useRef(false);
  const challengeGone =
    secondStep &&
    !leftSecond &&
    challenge.isSuccess &&
    (!challenge.data || challenge.data.methods.length === 0);
  // Why the last sign-in led back here is said over the first step alone: a
  // code asked for since, or a forgotten password, is another matter.
  const ledBack = challengeGone ? "challenge_expired" : refused;
  const shownError =
    needs.said ??
    (error ||
      (secondStep && challenge.isError ? errorText(challenge.error) : "") ||
      (ledBack && factors.length === 0 && !forgot
        ? errorText({ reason: { code: ledBack } })
        : ""));
  const minLength = instance.data?.passwordMinLength ?? 12;
  const needsMail = signupNeedsMail(instance.data?.signupNeedsMail, next);
  // The sign-in form never waits on the policy; the sign-up form does.
  const view =
    mode === "signup"
      ? signupView({
          policy,
          ssoOnly,
          needsMail,
        })
      : "form";

  // The other page's link, where that page can serve.
  const offersOther =
    mode === "login"
      ? offersSignup({ policy, ssoOnly, needsMail })
      : !firstAccount;

  // Under single sign-on alone, everyone but administrators signs in through
  // the organization: it comes first, and the password unfolds when asked.
  // A provider list that cannot be read, or is empty, leaves the form.
  const organizationLeads =
    mode === "login" && ssoOnly && hasProvider(providers.data);
  const passwordFolded =
    organizationLeads && !passwordAsked && typedEmail === null && !password;

  useEffect(() => {
    if (session.data && !finishing.current) {
      void navigate({ href: next, replace: true });
    }
  }, [session.data, next, navigate]);

  // Nobody can sign in where no account is: the page goes to the one that
  // makes the first. A sign-on refused stays, to say why.
  const startsHere = mode === "login" && firstAccount && !refused;
  useEffect(() => {
    if (startsHere) {
      void navigate({ to: "/signup", search: { next }, replace: true });
    }
  }, [startsHere, next, navigate]);

  async function finish() {
    finishing.current = true;
    await queryClient.invalidateQueries();
    // A new account starts with the first-run page: secure it, bring data.
    await (mode === "signup" && next === "/"
      ? navigate({ to: "/welcome", replace: true })
      : navigate({ href: next, replace: true }));
  }

  /**
   * Sends what a form holds. A refusal is said under it, and the keyboard
   * goes to `field`, the one to correct (named by the refusal, or always
   * the same): the button pressed was off while it was sent, and the
   * keyboard had fallen back to the top of the page.
   */
  async function run(
    action: () => Promise<void>,
    field?: string | ((cause: unknown) => string),
  ) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      // The server forgets a sign-in left at its second step too long, or
      // after too many wrong codes: none is taken any more, so the page
      // goes back to the first step and says why.
      const over = factors.length > 0 && refusedAs(cause, "unauthenticated");
      if (over) leaveSecondStep();
      setError(
        errorText(over ? { reason: { code: "challenge_expired" } } : cause),
      );
      const id = typeof field === "function" ? field(cause) : field;
      const corrected = id && !over ? document.getElementById(id) : null;
      if (corrected) corrected.focus();
    } finally {
      setBusy(false);
    }
  }

  function leaveSecondStep() {
    setLeftSecond(true);
    setMethods([]);
    setUseBackup(false);
    setCode("");
    setBackup("");
    setEmailSent(false);
    setMailCode("");
    needs.clear();
  }

  /** The field a refusal of the first step names, the password by default. */
  function refusedField(cause: unknown): string {
    if (refusedAs(cause, "install_token_invalid", "install_token_required")) {
      return "install-token";
    }
    if (!refusedAs(cause, "invalid_input")) return "password";
    const { detail } = reasonOf(cause);
    if (detail === "displayName") return "name";
    return detail === "email" ? "email" : "password";
  }

  /** Whether a second step's six digits are there, said by the page if not. */
  function sixDigitsMet(value: string, field: string): boolean {
    return needs.met([
      {
        missing: !holdsSixDigits(value),
        say: t`Enter the six digits of the code.`,
        field,
      },
    ]);
  }

  /** The address first: an empty field said by the page, not the browser. */
  function addressNeeds(field: string) {
    const address = email.trim();
    return [
      { missing: !address, say: t`Enter your email address.`, field },
      {
        missing: !looksLikeAddress(address),
        say: t`Enter an address such as name@example.com.`,
        field,
      },
    ];
  }

  function onSubmit(event: SubmitEvent) {
    event.preventDefault();
    const signup = mode === "signup";
    const ready = needs.met([
      ...addressNeeds("email"),
      {
        missing: signup && !displayName.trim(),
        say: t`Enter the name others will see.`,
        field: "name",
      },
      {
        missing: signup && !labelSchema.safeParse(displayName).success,
        say: t`A display name takes at most 80 characters, with a letter or a digit among them.`,
        field: "name",
      },
      {
        missing: signup && password.length > PASSWORD_CHARS,
        say: t`A password takes at most ${{ max: PASSWORD_CHARS }} characters.`,
        field: "password",
      },
      signup
        ? {
            missing: password.length < minLength,
            say: t`Choose a password of at least ${{ minLength }} characters.`,
            field: "password",
          }
        : {
            missing: !password,
            say: t`Enter your password.`,
            field: "password",
          },
      {
        missing: signup && firstAccount && !installToken.trim(),
        say: t`Enter the install token.`,
        field: "install-token",
      },
    ]);
    if (!ready) return;
    void run(async () => {
      if (mode === "signup") {
        const result = await trpc.auth.signup.mutate({
          email,
          password,
          displayName,
          ...(invitation ? { invitation } : {}),
          ...(firstAccount
            ? {
                installToken,
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              }
            : {}),
        });
        if (result.status === "verify") {
          setAwaiting(email);
          return;
        }
        await finish();
        return;
      }
      const result = await trpc.auth.login.mutate({ email, password });
      if (result.status === "mfa") {
        setMethods(result.methods);
        return;
      }
      await finish();
    }, refusedField);
  }

  const signOnVariant = organizationLeads ? "default" : "outline";
  const signOn = (
    <>
      {providers.isError ? <LoadFailed error={providers.error} part /> : null}
      {providers.data?.oidc ? (
        <Button variant={signOnVariant} asChild>
          <a href={signOnStart("oidc", next)}>
            {providers.data.saml
              ? t`Sign in with OIDC`
              : t`Sign in with your organization`}
          </a>
        </Button>
      ) : null}
      {providers.data?.saml ? (
        <Button variant={signOnVariant} asChild>
          <a href={signOnStart("saml", next)}>
            {providers.data.oidc
              ? t`Sign in with SAML`
              : t`Sign in with your organization`}
          </a>
        </Button>
      ) : null}
      {providers.data?.github ? (
        <Button variant={signOnVariant} asChild>
          <a href={signOnStart("github", next)}>{t`Sign in with GitHub`}</a>
        </Button>
      ) : null}
    </>
  );

  return (
    <AuthFrame>
      {awaiting ? (
        <div className="flex flex-col gap-3">
          <h1 className="text-display font-semibold">{t`Check your email`}</h1>
          <p role="status" className="text-sm">
            {t`A message is on its way to ${awaiting}. Open the link it holds to finish: it works for a day.`}
          </p>
          <Link className={textLink("text-sm")} to="/login">
            {t`Back to sign-in`}
          </Link>
        </div>
      ) : forgot ? (
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!needs.met(addressNeeds("forgot-email"))) return;
            void run(async () => {
              await trpc.auth.requestPasswordReset.mutate({ email });
              setSent(true);
            }, "forgot-email");
          }}
        >
          <h1 className="text-display font-semibold">{t`Forgot your password?`}</h1>
          {sent ? (
            <p role="status" className="text-sm">
              {t`If an account uses this address, a link to choose a new password is on its way. It works once, for an hour.`}
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {t`Enter your address: we send a link to choose a new password. Your second factor stays as it is.`}
              </p>
              <Label htmlFor="forgot-email">{t`Email`}</Label>
              <Input
                id="forgot-email"
                type="email"
                autoComplete="email"
                autoFocus
                required
                aria-invalid={needs.invalid("forgot-email")}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              <Button type="submit" disabled={busy}>
                {t`Send the link`}
              </Button>
            </>
          )}
          <button
            type="button"
            className={textLink("text-center text-sm")}
            onClick={() => {
              setForgot(false);
              setPasswordAsked(true);
              setSent(false);
              setError("");
              needs.clear();
            }}
          >
            {t`Back to sign-in`}
          </button>
        </form>
      ) : secondStep &&
        !leftSecond &&
        challenge.isPending &&
        factors.length === 0 ? (
        <Loading className="flex flex-col gap-3">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </Loading>
      ) : secondStep && !leftSecond && challenge.isError ? (
        <div className="flex flex-col gap-3">
          <h1 className="text-display font-semibold">{t`Second factor`}</h1>
          <Button type="button" onClick={() => void challenge.refetch()}>
            {t`Try again`}
          </Button>
        </div>
      ) : factors.length > 0 ? (
        useBackup ? (
          <form
            className="flex flex-col gap-3"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              const ready = needs.met([
                {
                  missing: !mayBeBackupCode(backup),
                  say: t`Enter one of your backup codes, whole.`,
                  field: "backup",
                },
              ]);
              if (!ready) return;
              void run(async () => {
                await trpc.auth.backup.verify.mutate({ code: backup });
                await finish();
              }, "backup");
            }}
          >
            <h1 className="text-display font-semibold">{t`Backup code`}</h1>
            <p className="text-sm text-muted-foreground">
              {t`Use one of the one-time codes you saved when you set up your second factor.`}
            </p>
            <Label htmlFor="backup">{t`Backup code`}</Label>
            <Input
              id="backup"
              autoComplete="off"
              autoFocus
              aria-invalid={needs.invalid("backup")}
              value={backup}
              onChange={(event) => setBackup(event.target.value)}
            />
            <Button type="submit" disabled={busy}>
              {t`Use the backup code`}
            </Button>
            <button
              type="button"
              className={textLink("text-center text-sm")}
              onClick={() => {
                setUseBackup(false);
                setBackup("");
                setError("");
                needs.clear();
              }}
            >
              {t`Back`}
            </button>
          </form>
        ) : (
          <div className="flex flex-col gap-4">
            <h1 className="text-display font-semibold">{t`Second factor`}</h1>
            {factors.includes("totp") ? (
              <form
                className="flex flex-col gap-2"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!sixDigitsMet(code, "totp")) return;
                  void run(async () => {
                    await trpc.auth.totp.verify.mutate({ code });
                    await finish();
                  }, "totp");
                }}
              >
                <Label htmlFor="totp">{t`Authenticator code`}</Label>
                <Input
                  id="totp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  aria-invalid={needs.invalid("totp")}
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                />
                <Button type="submit" disabled={busy}>
                  {t`Verify`}
                </Button>
              </form>
            ) : null}
            {factors.includes("email") ? (
              // Nothing is mailed until the person asks: the field for
              // the code comes with the code.
              <form
                className="flex flex-col gap-2"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  // Before a code is sent, Enter has nothing to verify.
                  if (!emailSent || !sixDigitsMet(mailCode, "email-otp")) {
                    return;
                  }
                  void run(async () => {
                    await trpc.auth.email.verify.mutate({ code: mailCode });
                    await finish();
                  }, "email-otp");
                }}
              >
                {emailSent ? (
                  <>
                    <p role="status" className="text-sm text-muted-foreground">
                      {t`A code was sent to your address. It works once, for ten minutes.`}
                    </p>
                    <Label htmlFor="email-otp">{t`Code received by email`}</Label>
                    <Input
                      id="email-otp"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoFocus
                      aria-invalid={needs.invalid("email-otp")}
                      value={mailCode}
                      onChange={(event) => setMailCode(event.target.value)}
                    />
                    <Button type="submit" disabled={busy}>
                      {t`Verify`}
                    </Button>
                  </>
                ) : null}
                <Button
                  type="button"
                  variant={
                    emailSent || factors.length > 1 ? "outline" : "default"
                  }
                  disabled={busy}
                  onClick={() => {
                    needs.clear();
                    void run(async () => {
                      try {
                        await trpc.auth.email.send.mutate();
                      } catch (cause) {
                        if (codeSentBefore(cause)) setEmailSent(true);
                        throw cause;
                      }
                      setEmailSent(true);
                      setMailCode("");
                    }, "email-otp");
                  }}
                >
                  <Mail className="h-4 w-4" aria-hidden />
                  {emailSent
                    ? t`Send another code`
                    : t`Send a code to my address`}
                </Button>
              </form>
            ) : null}
            {factors.includes("webauthn") ? (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  needs.clear();
                  void run(async () => {
                    await signInWithPasskey();
                    await finish();
                  });
                }}
              >
                <KeyRound className="h-4 w-4" aria-hidden />
                {t`Use a passkey`}
              </Button>
            ) : null}
            <button
              type="button"
              className={textLink("text-center text-sm")}
              onClick={() => {
                setUseBackup(true);
                setCode("");
                setError("");
                needs.clear();
              }}
            >
              {factors.includes("totp")
                ? t`Lost your authenticator? Use a backup code`
                : factors.includes("email")
                  ? t`Cannot get a code? Use a backup code`
                  : t`Cannot use your passkey? Use a backup code`}
            </button>
          </div>
        )
      ) : (
        <form className="flex flex-col gap-3" noValidate onSubmit={onSubmit}>
          <h1 className="text-display font-semibold">
            {mode === "login" ? t`Sign in` : t`Create an account`}
          </h1>
          {instance.data?.maintenance ? (
            <p role="status" className={notice("text-xs")}>
              {t`The instance is under maintenance: only administrators can sign in for now.`}
              {instance.data.banner ? (
                <span className="mt-1 block wrap-anywhere whitespace-pre-line">
                  {instance.data.banner}
                </span>
              ) : null}
            </p>
          ) : null}
          {organizationLeads ? signOn : null}
          {passwordFolded ? (
            <button
              type="button"
              className={textLink("text-center text-sm")}
              onClick={() => setPasswordAsked(true)}
            >
              {t`Administrator? Sign in with a password`}
            </button>
          ) : view === "wait" ? (
            <Loading className="flex flex-col gap-3">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-9" />
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-9" />
              <Skeleton className="h-9" />
            </Loading>
          ) : view !== "form" ? (
            <p role="status" className={notice()}>
              {view === "closed"
                ? t`Sign-up is closed on this instance. Ask an administrator for access.`
                : view === "sso-only"
                  ? t`Accounts on this instance come from your organization's sign-in: use it to get in.`
                  : t`This instance sends no email, so it cannot confirm a new address. Open the invitation link you were sent, or ask an administrator to add you.`}
            </p>
          ) : (
            <>
              <Label htmlFor="email">{t`Email`}</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                autoFocus={passwordAsked}
                required
                aria-invalid={needs.invalid("email")}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              {mode === "signup" ? (
                <>
                  <Label htmlFor="name">{t`Display name`}</Label>
                  <Input
                    id="name"
                    required
                    maxLength={NAME_CHARS}
                    aria-invalid={needs.invalid("name")}
                    autoComplete="name"
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                  />
                </>
              ) : null}
              <Label htmlFor="password">{t`Password`}</Label>
              <Input
                id="password"
                type="password"
                required
                aria-invalid={needs.invalid("password")}
                minLength={mode === "signup" ? minLength : undefined}
                autoComplete={
                  mode === "login" ? "current-password" : "new-password"
                }
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              {mode === "signup" ? (
                <p className="text-xs text-muted-foreground">
                  {t`At least ${{ minLength }} characters, and not a common password.`}
                </p>
              ) : null}
              {mode === "signup" && firstAccount ? (
                <>
                  <Label htmlFor="install-token">{t`Install token`}</Label>
                  <Input
                    id="install-token"
                    required
                    aria-invalid={needs.invalid("install-token")}
                    autoComplete="off"
                    spellCheck={false}
                    aria-describedby="install-token-help"
                    value={installToken}
                    onChange={(event) => setInstallToken(event.target.value)}
                  />
                  <p
                    id="install-token-help"
                    className="text-xs text-muted-foreground"
                  >
                    {t`This first account will administer the instance. Whoever runs it asks for the token where it runs, with the command tableurdb install-token: it works once, for an hour.`}
                  </p>
                </>
              ) : null}
              {mode === "login" && ssoOnly ? (
                <p className="text-xs text-muted-foreground">
                  {t`This instance uses single sign-on. A password works only for administrators.`}
                </p>
              ) : null}
              {mode === "login" && instance.data?.selfReset ? (
                <button
                  type="button"
                  className={textLink("self-end text-xs")}
                  onClick={() => {
                    setForgot(true);
                    setError("");
                    needs.clear();
                  }}
                >
                  {t`Forgot your password?`}
                </button>
              ) : null}
              {mode === "signup" && policy === "invite" ? (
                <p className={notice("text-xs")}>
                  {t`Sign-up is by invitation: use the address that received it.`}
                </p>
              ) : null}
              <Button
                type="submit"
                variant={organizationLeads ? "outline" : "default"}
                disabled={busy}
              >
                {mode === "login" ? t`Sign in` : t`Create an account`}
              </Button>
            </>
          )}
          {/* No account yet: none to sign in to, and a sign-on through the
              organization has no place to give the token. */}
          {organizationLeads || firstAccount ? null : signOn}
          <p className="text-center text-sm text-muted-foreground">
            {!offersOther ? null : mode === "login" ? (
              <Link className={textLink()} to="/signup" search={{ next }}>
                {t`No account yet? Create one`}
              </Link>
            ) : (
              <Link className={textLink()} to="/login" search={{ next }}>
                {t`Already have an account? Sign in`}
              </Link>
            )}
          </p>
        </form>
      )}
      {shownError ? (
        <p role="alert" className="mt-4 text-sm text-danger">
          {shownError}
        </p>
      ) : null}
    </AuthFrame>
  );
}
