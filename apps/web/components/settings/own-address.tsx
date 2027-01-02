import { useLingui } from "@lingui/react/macro";
import { holdsSixDigits } from "@tableurdb/core";
import { Button, Input, Label } from "@tableurdb/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { codeSentBefore, refusedAs } from "../../lib/errors";
import { looksLikeAddress, useNeeds } from "../../lib/form-needs";
import { trpc, useTRPC } from "../../lib/trpc";
import { useRefusal } from "../shell/dialogs";
import { type MfaMethod, ownAccountProof } from "./second-factor-model";
import { StepForm } from "./step-form";

/** What stands under the address: it also says why a name is read only. */
export const OWN_ADDRESS_HINT = "profile-email-hint";

/** The step a move to another address is at: what it asks, then its code. */
type Step =
  | { at: "ask" }
  /** `to` is unknown when the code was sent before the page was loaded. */
  | { at: "code"; to: string | null };

/**
 * The address of one's own account, and how it moves (ADR 0270): the new
 * one with a proof, then the code mailed there. Where the person cannot
 * change it themselves, who can is said instead.
 */
export function OwnAddress(props: {
  user: {
    email: string;
    hasPassword: boolean;
    mfaMethods: readonly MfaMethod[];
  };
  onChanged: () => Promise<unknown>;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  // The server says who changes it: nothing is offered that it would refuse.
  const { data } = useQuery(api.auth.address.keeper.queryOptions());
  const keeper = data?.keeper;
  const needs = useNeeds();
  const refusal = useRefusal();
  const [asked, setStep] = useState<Step | null>(null);
  // An account no longer the person's to move leaves its form with it.
  const step = keeper === "person" ? asked : null;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [factorCode, setFactorCode] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  // What is under way: the answer of a step closed meanwhile opens nothing.
  const turn = useRef(0);
  const proof = ownAccountProof(props.user);

  function close() {
    turn.current += 1;
    setBusy(false);
    setStep(null);
    setEmail("");
    setPassword("");
    setFactorCode("");
    setCode("");
    needs.clear();
    refusal.clear();
    document.getElementById("address-change")?.focus();
  }

  /**
   * Sends one step, then goes on; or says what was refused, in the words of
   * this form.
   */
  async function send(
    call: () => Promise<unknown>,
    then: () => void,
    field: string,
  ) {
    turn.current += 1;
    const mine = turn.current;
    refusal.clear();
    setBusy(true);
    try {
      await call();
      if (mine !== turn.current) return;
      then();
    } catch (cause) {
      if (mine !== turn.current) return;
      // An authenticator's code proves once: it is asked again.
      setFactorCode("");
      const said = refusedAs(cause, "invalid_credentials")
        ? proof.code
          ? t`Wrong password or code`
          : t`Wrong password`
        : refusedAs(cause, "signup_domain_not_allowed")
          ? t`This instance takes only your organization's addresses.`
          : refusedAs(cause, "email_otp_hour_limit")
            ? t`Five codes were sent within the hour: ask for another later.`
            : refusedAs(cause, "email_otp_not_sent")
              ? t`The code could not be sent: check the address, or try again in a minute.`
              : null;
      if (said) refusal.show(said);
      else refusal.say(cause);
      if (codeSentBefore(cause)) setStep({ at: "code", to: null });
      // The button was off while it was sent: the keyboard goes back to
      // the field to correct.
      const wrongProof = refusedAs(cause, "invalid_credentials");
      document.getElementById(wrongProof ? "address-password" : field)?.focus();
    }
    setBusy(false);
  }

  function ask() {
    const to = email.trim().toLowerCase();
    const ready = needs.met([
      {
        missing: !looksLikeAddress(to),
        say: t`Enter the new address.`,
        field: "address-new",
      },
      {
        missing: to === props.user.email,
        say: t`This is already the address of your account.`,
        field: "address-new",
      },
      {
        missing: proof.password && !password,
        say: t`Enter your password.`,
        field: "address-password",
      },
      {
        missing: proof.code && factorCode.length < 6,
        say: t`Enter the code from your authenticator app, or a backup code.`,
        field: "address-factor",
      },
    ]);
    if (!ready) return;
    void send(
      () =>
        trpc.auth.address.begin.mutate({
          email: to,
          ...(proof.password ? { password } : {}),
          ...(proof.code ? { factorCode } : {}),
        }),
      () => {
        setFactorCode("");
        setCode("");
        setStep({ at: "code", to });
      },
      "address-new",
    );
  }

  function confirm() {
    const ready = needs.met([
      {
        missing: !holdsSixDigits(code),
        say: t`Enter the six digits of the code.`,
        field: "address-code",
      },
    ]);
    if (!ready) return;
    void send(
      async () => {
        await trpc.auth.address.confirm.mutate({ code });
        toast.success(t`The address of your account is changed.`);
        await props.onChanged();
      },
      close,
      "address-code",
    );
  }

  return (
    <div className="mt-3 flex max-w-md flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Label htmlFor="profile-email">{t`Email`}</Label>
        <div className="flex gap-2">
          <Input
            id="profile-email"
            readOnly
            value={props.user.email}
            aria-describedby={OWN_ADDRESS_HINT}
          />
          {keeper === "person" ? (
            <Button
              id="address-change"
              variant="outline"
              aria-expanded={step !== null}
              aria-label={t`Change the address`}
              onClick={() => (step ? close() : setStep({ at: "ask" }))}
            >
              {t`Change`}
            </Button>
          ) : null}
        </div>
        <p id={OWN_ADDRESS_HINT} className="text-xs text-muted-foreground">
          {keeper === "directory"
            ? t`Your organization's directory keeps your name and address: change them there.`
            : keeper === "administrator"
              ? t`An administrator changes the address.`
              : keeper === "operator"
                ? t`It is named in ADMIN_EMAILS: whoever runs this instance takes it out of there before you change it.`
                : t`You sign in with it, and it receives what the app mails you.`}
        </p>
      </div>
      {step?.at === "ask" ? (
        <StepForm
          said={needs.said ?? refusal.text}
          send={t`Send the code`}
          busy={busy}
          onSend={ask}
          onCancel={close}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="address-new">{t`New address`}</Label>
            <Input
              id="address-new"
              type="email"
              autoComplete="email"
              autoFocus
              maxLength={254}
              aria-describedby="address-new-hint"
              aria-invalid={needs.invalid("address-new")}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
            <p id="address-new-hint" className="text-xs text-muted-foreground">
              {t`It receives a code to give back here. The address you leave is told of the change.`}
            </p>
          </div>
          {proof.password ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="address-password">
                {t`Your password, to confirm it is you`}
              </Label>
              <Input
                id="address-password"
                type="password"
                autoComplete="current-password"
                aria-invalid={needs.invalid("address-password")}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          ) : null}
          {proof.code ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="address-factor">
                {t`Code from your authenticator app, or a backup code`}
              </Label>
              <Input
                id="address-factor"
                autoComplete="one-time-code"
                aria-invalid={needs.invalid("address-factor")}
                value={factorCode}
                onChange={(event) => setFactorCode(event.target.value)}
              />
            </div>
          ) : null}
          {proof.recentSignIn ? (
            <p className="text-xs text-muted-foreground">
              {t`Your sign-in is part of the proof: it must be less than ten minutes old.`}
            </p>
          ) : null}
        </StepForm>
      ) : null}
      {step?.at === "code" ? (
        <StepForm
          said={needs.said ?? refusal.text}
          send={t`Confirm the code`}
          busy={busy}
          onSend={confirm}
          onCancel={close}
          more={
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                needs.clear();
                refusal.clear();
                setStep({ at: "ask" });
              }}
            >
              {t`Send another code`}
            </Button>
          }
        >
          {step.to === null ? null : (
            <p role="status" className="text-sm text-muted-foreground">
              {t`A mail was sent to ${{ address: step.to }}. Its code works once, for ten minutes.`}
            </p>
          )}
          <div className="flex flex-col gap-1">
            <Label htmlFor="address-code">{t`Code received by email`}</Label>
            <Input
              id="address-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-invalid={needs.invalid("address-code")}
              autoFocus
              className="max-w-40 font-mono"
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </div>
        </StepForm>
      ) : null}
    </div>
  );
}
