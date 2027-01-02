import { safeNext } from "@tableurdb/core";
import { Button, Input, Loading, notice, SkeletonRows } from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, Trash2 } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { mayRead, useCatalog, useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog, Refusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { Arrival } from "../shell/arrival";
import { DrawnTogether } from "../shell/drawn-together";
import { NotebookPage, RuledSection } from "../shell/notebook-page";
import { NotificationPreferences } from "./notification-preferences";
import { OwnAddress } from "./own-address";
import { PasswordForm } from "./password-form";
import { ProfileForm } from "./profile-form";
import { SecondFactorSetup } from "./second-factor";
import { offersEmailCode, ownAccountProof } from "./second-factor-model";
import { TokenForm } from "./token-form";
import { useLingui } from "@lingui/react/macro";
import { onceDialogCloses } from "../../lib/dialog-focus";
import { refusedAs } from "../../lib/errors";
import { type Need, useNeeds } from "../../lib/form-needs";
import { useWhen } from "../../lib/i18n";

export function AccountSettings({
  next,
}: {
  /** The page asked for, when the policy sent here for a second factor. */
  next?: string | undefined;
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const session = useSession();
  const tokens = useQuery(api.auth.tokens.queryOptions());
  // Until the second factor the policy asks for is set up, the server
  // answers about the account alone: nothing else is asked of it.
  const reads = mayRead(session.data);
  const catalog = useCatalog();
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
  const readTokens = () =>
    queryClient.invalidateQueries({ queryKey: api.auth.tokens.queryKey() });

  if (!user) return null;

  // What deleting the account asks, as the server does.
  const { code: eraseAsksCode, recentSignIn: eraseAsksSignIn } =
    ownAccountProof(user);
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
            nameManaged={user.nameManaged}
          />
          <OwnAddress
            user={user}
            onChanged={() =>
              Promise.all(
                [
                  api.session.current.queryKey(),
                  api.auth.address.keeper.queryKey(),
                ].map((queryKey) =>
                  queryClient.invalidateQueries({ queryKey }),
                ),
              )
            }
          />
        </RuledSection>
        {reads ? (
          <Arrival id="notifications">
            <NotificationPreferences />
          </Arrival>
        ) : null}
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
          description={
            offersEmailCode(instance.data?.mailReady, user)
              ? t`An authenticator app, a passkey, or a code by email, asked at each sign-in after your password.`
              : t`An authenticator app, or a passkey, asked at each sign-in after your password.`
          }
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
          <SecondFactorSetup
            onDone={() => {
              if (next === undefined) return;
              void navigate({ href: safeNext(next), replace: true });
            }}
          />
        </RuledSection>
        <Arrival id="api-tokens">
          <RuledSection
            title={t`API tokens`}
            description={t`A token acts with your rights, on the REST API and on MCP. It is shown once and lives the days you choose, ${{ max: tokenMaxDays }} at most on this instance. A read-only token is enough to explore; one that writes deletes rows only if you allow it.`}
          >
            {user.canCreateTokens ? (
              <TokenForm
                bases={catalog.data ?? []}
                basesError={
                  catalog.isError && !catalog.data ? catalog.error : undefined
                }
                maxDays={tokenMaxDays}
                onMake={async (asked) => {
                  const { token } = await trpc.auth.createToken.mutate(asked);
                  await readTokens();
                  return token;
                }}
              />
            ) : (
              <p role="status" className={notice()}>
                {t`On this instance, only administrators create API tokens. The tokens below stop working while it is so.`}
              </p>
            )}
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
              await readTokens();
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
