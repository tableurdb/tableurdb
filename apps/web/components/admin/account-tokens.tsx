import { Button, partHeading } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useWhen } from "../../lib/i18n";
import { trpc, useTRPC } from "../../lib/trpc";
import { TokenForm } from "../settings/token-form";
import { ConfirmDialog } from "../shell/dialogs";
import { useRefreshAccount } from "./refresh-account";

type Token = {
  id: string;
  name: string;
  readOnly: boolean;
  allowDelete: boolean;
  baseIds: string[] | null;
  expiresAt: string;
  lastUsedAt: string | null;
};

/**
 * An account's API tokens on its page of Administration, each revoked from
 * its line. A person makes their own; a program's are made here, and shown
 * once (ADR 0269).
 */
export function AccountTokens({
  userId,
  tokens,
  bases,
  makes,
  canChange,
}: {
  userId: string;
  tokens: readonly Token[];
  /** The bases the account reaches, which a token may be kept to. */
  bases: ReadonlyArray<{ id: string; name: string }>;
  /** Whether tokens are made here: a program's, by an administrator. */
  makes: boolean;
  canChange: boolean;
}) {
  const { t } = useLingui();
  const when = useWhen();
  const api = useTRPC();
  const refresh = useRefreshAccount();
  const instance = useQuery({
    ...api.auth.instance.queryOptions(),
    enabled: makes,
  });
  const [revoking, setRevoking] = useState<Token | null>(null);
  const names = new Map(bases.map((base) => [base.id, base.name]));
  const reach = (token: Token) =>
    token.baseIds === null
      ? t`All bases`
      : token.baseIds.map((id) => names.get(id) ?? "—").join(", ");
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h3 className={partHeading()}>{t`API tokens`}</h3>
      {tokens.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {makes
            ? t`No API token: the program does nothing until it has one.`
            : t`No API token.`}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-sm border border-border text-xs">
          {tokens.map((token) => (
            <li
              key={token.id}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
            >
              <span className="min-w-0">
                <span className="font-medium break-words">{token.name}</span>
                <span className="flex flex-wrap gap-x-3 text-muted-foreground">
                  <span>{reach(token)}</span>
                  {token.readOnly ? (
                    <span>{t`Read only`}</span>
                  ) : token.allowDelete ? null : (
                    <span>{t`No deletes`}</span>
                  )}
                  <span>
                    {t`expires on ${{ date: when.day(token.expiresAt) }}`}
                  </span>
                  <span>
                    {token.lastUsedAt
                      ? t`last used ${{ date: when.day(token.lastUsedAt) }}`
                      : t`never used`}
                  </span>
                </span>
              </span>
              {canChange ? (
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={t`Revoke ${{ name: token.name }}`}
                  onClick={() => setRevoking(token)}
                >
                  {t`Revoke`}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {makes ? (
        <TokenForm
          bases={[...names].map(([id, name]) => ({ id, name }))}
          maxDays={instance.data?.tokenMaxDays ?? 365}
          onMake={async (asked) => {
            const { token } = await trpc.admin.createProgramToken.mutate({
              ...asked,
              userId,
            });
            await refresh();
            return token;
          }}
        />
      ) : null}
      {revoking ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRevoking(null)}
          title={t`Revoke ${{ name: revoking.name }}?`}
          description={t`Whatever uses this token is refused from now on. A token is not made again: you can make another.`}
          confirmLabel={t`Revoke`}
          onConfirm={async () => {
            await trpc.admin.access.revoke.mutate({ id: revoking.id });
            await refresh();
          }}
        />
      ) : null}
    </section>
  );
}
