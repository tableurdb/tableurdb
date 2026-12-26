import {
  Button,
  Input,
  Label,
  Loading,
  notice,
  SkeletonRows,
} from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, Trash2 } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useCopy } from "../../lib/clipboard";
import { mayRead, useCatalog, useSession } from "../../lib/session";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog, Refusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { Arrival } from "../shell/arrival";
import { DrawnTogether } from "../shell/drawn-together";
import { NotebookPage, RuledSection } from "../shell/notebook-page";
import { NotificationPreferences } from "./notification-preferences";
import { PasswordForm } from "./password-form";
import { ProfileForm } from "./profile-form";
import { SecondFactorSetup } from "./second-factor";
import { useLingui } from "@lingui/react/macro";
import { useAct } from "../../lib/act";
import { onceDialogCloses } from "../../lib/dialog-focus";
import { refusedAs } from "../../lib/errors";
import { type Need, useNeeds } from "../../lib/form-needs";
import { useWhen } from "../../lib/i18n";

export function AccountSettings() {
  const { t } = useLingui();
  const copy = useCopy();
  const navigate = useNavigate();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const session = useSession();
  const tokens = useQuery(api.auth.tokens.queryOptions());
  // Until the second factor the policy asks for is set up, the server
  // answers about the account alone: nothing else is asked of it.
  const reads = mayRead(session.data);
  const [tokenName, setTokenName] = useState("");
  const needs = useNeeds();
  const [tokenBases, setTokenBases] = useState<string[]>([]);
  // A new token reads only unless asked, and one that writes does not
  // delete unless asked (ADR 0079).
  const [tokenReadOnly, setTokenReadOnly] = useState(true);
  const [tokenAllowDelete, setTokenAllowDelete] = useState(false);
  const catalog = useCatalog();
  const [newToken, setNewToken] = useState("");
  const [tokenDays, setTokenDays] = useState("");
  const instance = useQuery(api.auth.instance.queryOptions());
  const tokenMaxDays = instance.data?.tokenMaxDays ?? 365;
  const minLength = instance.data?.passwordMinLength ?? 12;
  const [erasePassword, setErasePassword] = useState("");
  const [eraseCode, setEraseCode] = useState("");
  const eraseNeeds = useNeeds();
  const [confirmErase, setConfirmErase] = useState(false);
  // The token about to be revoked, once that is confirmed.
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(
    null,
  );
  const when = useWhen();
  const user = session.data;
  // A secret made once per click: a second, made while the first was on
  // its way, would live with a secret nobody was shown.
  const creatingToken = useSubmitGuard();

  const { run } = useAct();

  if (!user) return null;

  // What deleting the account asks, as the server does: the password and
  // the authenticator's code when the account has them, a recent sign-in
  // where neither can be asked (a passkey, a code by email, which a
  // sign-in alone checks).
  const eraseAsksCode = user.mfaMethods.includes("totp");
  const eraseAsksSignIn =
    !user.hasPassword ||
    ((user.mfaMethods.includes("webauthn") ||
      user.mfaMethods.includes("email")) &&
      !eraseAsksCode);
  // The server does not say which of the two was wrong.
  const wrongProof: Need = {
    missing: true,
    say: !eraseAsksCode
      ? t`Wrong password`
      : user.hasPassword
        ? t`Wrong password or code`
        : t`Wrong code`,
    field: user.hasPassword ? "erase-password" : "erase-code",
  };

  return (
    <NotebookPage
      title={t`Account settings`}
      description={t`What only you can change. Rights on a base are set in that base.`}
    >
      {user.mfaRequired && !user.mfaEnrolled ? (
        <p role="alert" className={notice("mt-2")}>
          {t`Your organization asks for a second factor on this account: set one up below to go on.`}
        </p>
      ) : null}
      {/* The sections, each its own reads, shown once they came; the
          request above them is said at once. */}
      <DrawnTogether>
        <RuledSection title={t`Profile`}>
          <ProfileForm
            displayName={user.displayName}
            email={user.email}
            nameManaged={user.nameManaged}
          />
        </RuledSection>
        {reads ? <NotificationPreferences /> : null}
        {user.hasPassword ? (
          <RuledSection
            title={t`Password`}
            description={t`At least ${{ minLength }} characters, and not a common password. Changing it signs you out everywhere else.`}
          >
            <PasswordForm minLength={minLength} />
          </RuledSection>
        ) : null}
        <RuledSection
          title={t`Second factor`}
          description={t`An authenticator app, a passkey, or a code by email, asked at each sign-in after your password.`}
        >
          <p className="flex items-center gap-2 text-sm">
            <ShieldCheck
              className={
                user.mfaEnrolled
                  ? "h-4 w-4 text-primary"
                  : "h-4 w-4 text-muted-foreground"
              }
              aria-hidden
            />
            {user.mfaEnrolled ? t`Second factor enabled` : t`No second factor`}
          </p>
          <SecondFactorSetup />
        </RuledSection>
        <Arrival id="api-tokens">
          <RuledSection
            title={t`API tokens`}
            description={t`A token acts with your rights, on the REST API and on MCP. It is shown once and lives the days you choose, ${{ max: tokenMaxDays }} at most on this instance. A read-only token is enough to explore; one that writes deletes rows only if you allow it.`}
          >
            {user.canCreateTokens ? (
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const named = needs.met([
                    {
                      missing: !tokenName.trim(),
                      say: t`Give the token a name.`,
                      field: "token-name",
                    },
                  ]);
                  if (!named) return;
                  void creatingToken.guard(() =>
                    run(async () => {
                      const created = await trpc.auth.createToken.mutate({
                        name: tokenName,
                        baseIds: tokenBases.length > 0 ? tokenBases : undefined,
                        readOnly: tokenReadOnly,
                        allowDelete: tokenReadOnly
                          ? undefined
                          : tokenAllowDelete,
                        days: tokenDays ? Number(tokenDays) : undefined,
                      });
                      setNewToken(created.token);
                      setTokenName("");
                      setTokenDays("");
                      setTokenBases([]);
                      setTokenReadOnly(true);
                      setTokenAllowDelete(false);
                      await queryClient.invalidateQueries({
                        queryKey: api.auth.tokens.queryKey(),
                      });
                    }),
                  );
                }}
              >
                <div className="flex flex-col gap-1">
                  <Label htmlFor="token-name">{t`Token name`}</Label>
                  <Input
                    id="token-name"
                    aria-invalid={needs.invalid("token-name")}
                    placeholder={t`Token name`}
                    value={tokenName}
                    onChange={(event) => setTokenName(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="token-days">{t`Days`}</Label>
                  <Input
                    id="token-days"
                    type="number"
                    className="w-28"
                    placeholder={t`${{ days: Math.min(30, tokenMaxDays) }} days`}
                    min={1}
                    max={tokenMaxDays}
                    value={tokenDays}
                    onChange={(event) => setTokenDays(event.target.value)}
                  />
                </div>
                <Button type="submit" disabled={creatingToken.busy}>
                  {t`Create`}
                </Button>
                <div className="flex w-full flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <span>{t`Reachable bases:`}</span>
                  {catalog.isError && !catalog.data ? (
                    <LoadFailed error={catalog.error} part />
                  ) : tokenBases.length === 0 ? (
                    <span>{t`All bases`}</span>
                  ) : null}
                  {(catalog.data ?? []).map((base) => (
                    <label key={base.id} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={tokenBases.includes(base.id)}
                        onChange={(event) =>
                          setTokenBases((current) =>
                            event.target.checked
                              ? [...current, base.id]
                              : current.filter((id) => id !== base.id),
                          )
                        }
                      />
                      {base.name}
                    </label>
                  ))}
                  <label className="ml-auto flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={tokenReadOnly}
                      onChange={(event) => {
                        setTokenReadOnly(event.target.checked);
                        if (event.target.checked) setTokenAllowDelete(false);
                      }}
                    />
                    {t`Read only`}
                  </label>
                  {tokenReadOnly ? null : (
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={tokenAllowDelete}
                        onChange={(event) =>
                          setTokenAllowDelete(event.target.checked)
                        }
                      />
                      {t`Allow deleting rows`}
                    </label>
                  )}
                </div>
                <Refusal text={needs.said} className="mt-0 basis-full" />
              </form>
            ) : (
              <p role="status" className={notice()}>
                {t`On this instance, only administrators create API tokens. The tokens below stop working while it is so.`}
              </p>
            )}
            {newToken ? (
              <div className="flex items-center gap-2 rounded-md border border-primary/40 bg-accent/40 p-2">
                <code className="flex-1 truncate text-xs">{newToken}</code>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => copy(newToken)}
                >
                  {t`Copy`}
                </Button>
              </div>
            ) : null}
            {tokens.isError && !tokens.data ? (
              <LoadFailed error={tokens.error} part />
            ) : null}
            {tokens.isLoading ? (
              <Loading>
                <SkeletonRows rows={2} />
              </Loading>
            ) : null}
            {tokens.data && tokens.data.tokens.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t`No token yet.`}</p>
            ) : null}
            <ul className="divide-y divide-border text-sm">
              {(tokens.data?.tokens ?? []).map((token) => (
                <li
                  key={token.id}
                  className="flex items-center justify-between py-2"
                >
                  <span>
                    {token.name}
                    <span className="ml-2 inline-flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                      <span>
                        {t`expires on ${{ date: when.day(token.expiresAt) }}`}
                      </span>
                      <span>
                        {token.baseIds
                          ? (catalog.data ?? [])
                              .filter((base) =>
                                token.baseIds?.includes(base.id),
                              )
                              .map((base) => base.name)
                              .join(", ") || "—"
                          : t`All bases`}
                      </span>
                      {token.readOnly ? <span>{t`Read only`}</span> : null}
                      {!token.readOnly && !token.allowDelete ? (
                        <span>{t`No deletes`}</span>
                      ) : null}
                      <span>
                        {token.lastUsedAt
                          ? t`last used ${{ date: when.day(token.lastUsedAt) }}`
                          : t`never used`}
                      </span>
                    </span>
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={t`Revoke ${{ name: token.name }}`}
                    onClick={() =>
                      setRevoking({ id: token.id, name: token.name })
                    }
                  >
                    {t`Revoke`}
                  </Button>
                </li>
              ))}
            </ul>
          </RuledSection>
        </Arrival>
        <RuledSection
          title={t`Delete account`}
          description={t`Removes your sign-in and attributes your audit history and comments to a deleted account. Values you entered in bases stay until a manager deletes those rows. A base you alone own needs another owner first, and the only administrator cannot leave.`}
        >
          <div className="flex flex-wrap gap-2">
            {user.hasPassword ? (
              <Input
                id="erase-password"
                type="password"
                className="w-56"
                aria-label={t`Password`}
                aria-invalid={eraseNeeds.invalid("erase-password")}
                placeholder={t`Password`}
                value={erasePassword}
                onChange={(event) => setErasePassword(event.target.value)}
              />
            ) : null}
            {eraseAsksCode ? (
              <Input
                id="erase-code"
                className="w-56"
                autoComplete="one-time-code"
                aria-label={t`Code from your authenticator app, or a backup code`}
                aria-invalid={eraseNeeds.invalid("erase-code")}
                placeholder={t`Authenticator or backup code`}
                value={eraseCode}
                onChange={(event) => setEraseCode(event.target.value)}
              />
            ) : null}
            <Button
              variant="danger"
              onClick={() => {
                if (
                  !eraseNeeds.met([
                    {
                      missing: user.hasPassword && erasePassword.length === 0,
                      say: t`Enter your password.`,
                      field: "erase-password",
                    },
                    {
                      missing: eraseAsksCode && eraseCode.length < 6,
                      say: t`Enter the code from your authenticator app, or a backup code.`,
                      field: "erase-code",
                    },
                  ])
                ) {
                  return;
                }
                setConfirmErase(true);
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              {t`Delete`}
            </Button>
          </div>
          <Refusal text={eraseNeeds.said} />
          {eraseAsksSignIn ? (
            <p className="text-xs text-muted-foreground">
              {t`Your sign-in is the proof here: sign out, sign in again, and delete within ten minutes.`}
            </p>
          ) : null}
        </RuledSection>
        {revoking ? (
          <ConfirmDialog
            open
            danger
            onOpenChange={(open) => !open && setRevoking(null)}
            title={t`Revoke ${{ name: revoking.name }}?`}
            description={t`Whatever uses this token is refused from now on. A token is not made again: you can make another.`}
            confirmLabel={t`Revoke`}
            onConfirm={async () => {
              await trpc.auth.revokeToken.mutate({ tokenId: revoking.id });
              await queryClient.invalidateQueries({
                queryKey: api.auth.tokens.queryKey(),
              });
            }}
          />
        ) : null}
        <ConfirmDialog
          open={confirmErase}
          onOpenChange={setConfirmErase}
          danger
          title={t`Permanently delete your account?`}
          description={t`This cannot be undone. Your email and factors are removed. Comments stay under “Erased account”. Row values in bases are not wiped.`}
          confirmLabel={t`Delete`}
          onConfirm={() =>
            trpc.auth.erase
              .mutate({
                ...(user.hasPassword ? { password: erasePassword } : {}),
                ...(eraseAsksCode ? { factorCode: eraseCode } : {}),
              })
              .then(
                () => {
                  queryClient.clear();
                  return navigate({ to: "/login", replace: true });
                },
                (cause: unknown) => {
                  if (!refusedAs(cause, "invalid_credentials")) throw cause;
                  // Corrected on the page: the dialog closes, and what is
                  // wrong is said there once it has given the keyboard back.
                  onceDialogCloses(() => {
                    eraseNeeds.met([wrongProof]);
                  });
                },
              )
          }
        />
      </DrawnTogether>
    </NotebookPage>
  );
}
