import { labelSchema, NAME_CHARS, PASSWORD_CHARS } from "@tableurdb/core";
import {
  Button,
  Input,
  Label,
  Loading,
  SkeletonText,
  textLink,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { refusedAs, useErrorText } from "../../lib/errors";
import { newPasswordNeeds, useNeeds } from "../../lib/form-needs";
import { usePageTab } from "../../lib/page-tab";
import { trpc, useTRPC } from "../../lib/trpc";
import { forgetPage } from "../shell/forget-page";
import { LoadFailed } from "../shell/load-failed";
import { offersSignup } from "./auth-page";
import { AuthFrame } from "./auth-frame";

/**
 * Opening the link a sign-up mailed (ADR 0058). The address is proved by
 * the link, the person by the password chosen at sign-up: the account is
 * made then, and the person signed in. Whoever holds the mailbox may
 * instead choose a password and a name here (ADR 0176): a sign-up someone
 * else made with the address does not keep its holder out. A link the
 * instance's policy now refuses says so at once.
 */
export function ConfirmSignupPage({ token }: { token: string }) {
  const { t } = useLingui();
  const errorText = useErrorText();
  usePageTab(t`Confirm your address`);
  const api = useTRPC();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const link = useQuery({
    ...api.auth.signupLink.queryOptions({ token }),
    retry: false,
    // Used, it is no fault to tell whoever has just made their account by it.
    staleTime: "static",
  });
  const instance = useQuery(api.auth.instance.queryOptions());
  const mayCreate =
    instance.data !== undefined &&
    offersSignup({
      policy: instance.data.signup,
      ssoOnly: instance.data.ssoOnly,
      needsMail: instance.data.signupNeedsMail,
    });
  const [choosing, setChoosing] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const needs = useNeeds();
  const shownError = needs.said ?? error;
  const email = link.data?.valid ? link.data.email : "";
  const minLength = link.data?.valid ? link.data.passwordMinLength : 12;
  return (
    <AuthFrame>
      <h1 className="mb-6 text-display font-semibold">{t`Confirm your address`}</h1>
      {link.isLoading ? (
        <Loading>
          <SkeletonText />
        </Loading>
      ) : null}
      {link.isError ? <LoadFailed error={link.error} /> : null}
      {link.data && !link.data.valid ? (
        <div className="flex flex-col gap-3">
          <p role="alert" className="text-sm">
            {mayCreate
              ? t`This link no longer works: it was used, it expired, or the account exists already. Sign in, or create an account again.`
              : t`This link no longer works: it was used, it expired, or the account exists already. Sign in.`}
          </p>
          <Link className={textLink("text-sm")} to="/login">
            {t`Back to sign-in`}
          </Link>
          {mayCreate ? (
            <Link className={textLink("text-sm")} to="/signup">
              {t`Create an account`}
            </Link>
          ) : null}
        </div>
      ) : link.data?.valid && link.data.refusal ? (
        // The policy holds when the account is made: the link says why it
        // would now be refused before a password is asked for nothing.
        <div className="flex flex-col gap-3">
          <p role="alert" className="text-sm">
            {link.data.refusal === "signup_closed"
              ? t`Sign-up has closed on this instance since you asked, so this link can no longer create your account. An administrator can create it for you.`
              : link.data.refusal === "signup_domain_not_allowed"
                ? t`This instance now takes sign-ups only from its organization's addresses, so this link can no longer create your account. An administrator can create it for you.`
                : t`Accounts on this instance now come from your organization's sign-in, so this link can no longer create one. Sign in with it.`}
          </p>
          <Link className={textLink("text-sm")} to="/login">
            {t`Back to sign-in`}
          </Link>
        </div>
      ) : link.data?.valid ? (
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            setError("");
            const ready = needs.met(
              choosing
                ? [
                    {
                      missing: !name.trim(),
                      say: t`Enter the name others will see.`,
                      field: "confirm-name",
                    },
                    {
                      missing: !labelSchema.safeParse(name).success,
                      say: t`A display name takes at most 80 characters, with a letter or a digit among them.`,
                      field: "confirm-name",
                    },
                    ...newPasswordNeeds({
                      password,
                      again,
                      minLength,
                      fields: {
                        password: "confirm-new-password",
                        again: "confirm-again",
                      },
                      say: {
                        short: t`Choose a password of at least ${{ minLength }} characters.`,
                        long: t`A password takes at most ${{ max: PASSWORD_CHARS }} characters.`,
                        differ: t`The two passwords differ.`,
                      },
                    }),
                  ]
                : [
                    {
                      missing: !password,
                      say: t`Enter your password.`,
                      field: "confirm-password",
                    },
                  ],
            );
            if (!ready) return;
            setBusy(true);
            trpc.auth.confirmSignup
              .mutate(
                choosing
                  ? { token, newPassword: password, displayName: name }
                  : { token, password },
              )
              .then(async () => {
                // The link may be opened where somebody else was signed in.
                forgetPage(queryClient);
                await navigate({ to: "/welcome", replace: true });
              })
              .catch((cause: unknown) => {
                // The sign-in's sentence names an address nobody typed.
                setError(
                  refusedAs(cause, "invalid_credentials")
                    ? t`This is not the password given when signing up.`
                    : errorText(cause),
                );
                // The button was off while it was sent: the keyboard goes
                // back to the password.
                document
                  .getElementById(
                    choosing ? "confirm-new-password" : "confirm-password",
                  )
                  ?.focus();
              })
              .finally(() => setBusy(false));
          }}
        >
          {choosing ? (
            <>
              <p className="text-sm">
                {t`To create the account of ${email}, choose its display name and password. Any password given when signing up is not kept.`}
              </p>
              <Label htmlFor="confirm-name">{t`Display name`}</Label>
              <Input
                id="confirm-name"
                autoComplete="name"
                aria-invalid={needs.invalid("confirm-name")}
                maxLength={NAME_CHARS}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <Label htmlFor="confirm-new-password">{t`New password`}</Label>
              <Input
                id="confirm-new-password"
                type="password"
                autoComplete="new-password"
                aria-invalid={needs.invalid("confirm-new-password")}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <Label htmlFor="confirm-again">{t`New password, again`}</Label>
              <Input
                id="confirm-again"
                type="password"
                autoComplete="new-password"
                aria-invalid={needs.invalid("confirm-again")}
                value={again}
                onChange={(event) => setAgain(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {t`At least ${{ minLength }} characters, and not a common password.`}
              </p>
            </>
          ) : (
            <>
              <p className="text-sm">
                {t`To create the account of ${email}, enter the password you chose when signing up.`}
              </p>
              <Label htmlFor="confirm-password">{t`Password`}</Label>
              <Input
                id="confirm-password"
                type="password"
                autoComplete="current-password"
                aria-invalid={needs.invalid("confirm-password")}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </>
          )}
          <Button type="submit" disabled={busy}>
            {t`Create my account`}
          </Button>
          <button
            type="button"
            className={textLink("self-start text-sm")}
            onClick={() => {
              setChoosing(!choosing);
              setPassword("");
              setAgain("");
              setError("");
              needs.clear();
            }}
          >
            {choosing
              ? t`Enter the password given when signing up instead`
              : t`Signed up by someone else, or forgot that password? Choose one here`}
          </button>
        </form>
      ) : null}
      {shownError ? (
        <p role="alert" className="mt-4 text-sm text-danger">
          {shownError}
        </p>
      ) : null}
    </AuthFrame>
  );
}
