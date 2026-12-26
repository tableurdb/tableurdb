import {
  Button,
  Checkbox,
  Input,
  Label,
  Loading,
  SkeletonRows,
  textLink,
} from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { useNeeds } from "../../lib/form-needs";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog, Refusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { CopyField } from "../shell/copy-field";
import { TokenList } from "./token-list";
import { sayAndReport } from "../../lib/act";

const SCOPES = ["accounts", "invitations", "settings"] as const;
type Scope = (typeof SCOPES)[number];

/**
 * The administration API (ADR 0086): its address, and the tokens an
 * operator's script calls it with. A token is made for the scopes chosen
 * here, shown once, and revoked from the list. Making one asks for the
 * proof, as every change of Administration does.
 */
export function ApiTokensTab() {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  // A secret made once per click: a second, made while the first was on
  // its way, would live with a secret nobody was shown.
  const creating = useSubmitGuard();
  const listed = useQuery(api.admin.apiTokens.list.queryOptions());
  const [name, setName] = useState("");
  const [days, setDays] = useState("30");
  const [scopes, setScopes] = useState<ReadonlySet<Scope>>(new Set());
  const needs = useNeeds();
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(
    null,
  );
  const scopeLabels: Record<Scope, { label: string; hint: string }> = {
    accounts: {
      label: t`Accounts`,
      hint: t`Lists the accounts, and makes one. An account made with a token is never an administrator and has no role on a base.`,
    },
    invitations: {
      label: t`Invitations`,
      hint: t`Lists the invitations that wait for an answer.`,
    },
    settings: {
      label: t`Settings`,
      hint: t`Reads the settings, and changes those of the instance's running: maintenance, the banner, alerts, map tiles. Security is changed here only.`,
    },
  };

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.admin.apiTokens.list.queryKey(),
    });

  if (unreadable(listed)) {
    return <LoadFailed error={listed.error} />;
  }
  if (!listed.data)
    return (
      <Loading>
        <SkeletonRows />
      </Loading>
    );
  const { url, tokens: listedTokens } = listed.data;
  const document = `${url}/openapi.json`;
  return (
    <div className="flex max-w-3xl flex-col gap-4 text-sm">
      <RuledSection
        title={t`Administration API`}
        description={t`What a script of yours asks of Administration: list and make accounts, list invitations, read the settings and change those of the instance's running. A token gives no proof that it is you, so it does nothing that asks for one here.`}
      >
        <CopyField
          id="admin-api-url"
          label={t`Address of the API`}
          value={url}
          copyLabel={t`Copy the address of the API`}
          copied={t`Address copied`}
        />
        <p className="text-muted-foreground">
          {t`Its requests are described, in OpenAPI 3.1, at:`}{" "}
          <a
            className={textLink("break-all")}
            href={document}
            target="_blank"
            rel="noreferrer"
          >
            {document}
          </a>
        </p>
      </RuledSection>

      <RuledSection
        title={t`Tokens`}
        description={t`A token acts with the rights of the administrator who made it, and stops working if they are no longer an administrator.`}
      >
        <TokenList
          tokens={listedTokens}
          fresh={fresh}
          onFreshSeen={() => setFresh(null)}
          more={{
            label: t`May`,
            value: (token) =>
              token.scopes.map((scope) => scopeLabels[scope].label).join(", "),
          }}
          empty={t`No token yet. Make one below, for what your script has to do and nothing more.`}
          onRevoke={(token) => setRevoking({ id: token.id, name: token.name })}
        />
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const life = Number(days);
            const ready = needs.met([
              {
                missing: !name.trim(),
                say: t`Give the token a name.`,
                field: "admin-token-name",
              },
              {
                missing: !Number.isInteger(life) || life < 1 || life > 365,
                say: t`Give the days it lives, a whole number from 1 to 365.`,
                field: "admin-token-days",
              },
              {
                missing: scopes.size === 0,
                say: t`Tick what the token may do.`,
                field: `admin-token-scope-${SCOPES[0]}`,
              },
            ]);
            if (!ready) return;
            void creating.guard(async () => {
              try {
                const created = await trpc.admin.apiTokens.create.mutate({
                  name,
                  scopes: [...scopes],
                  days: Number(days),
                });
                setFresh(created.token);
                setName("");
                setScopes(new Set());
                await refresh();
              } catch (cause) {
                sayAndReport(cause, errorText);
              }
            });
          }}
        >
          <div className="flex flex-wrap gap-3">
            <div className="flex min-w-60 flex-1 flex-col gap-1">
              <Label htmlFor="admin-token-name">{t`Token name`}</Label>
              <Input
                id="admin-token-name"
                maxLength={80}
                required
                aria-invalid={needs.invalid("admin-token-name")}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="flex w-32 flex-col gap-1">
              <Label htmlFor="admin-token-days">{t`Days it lives`}</Label>
              <Input
                id="admin-token-days"
                type="number"
                inputMode="numeric"
                min={1}
                max={365}
                step={1}
                required
                aria-invalid={needs.invalid("admin-token-days")}
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
            </div>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">
              {t`What the token may do`}
            </legend>
            {SCOPES.map((scope) => (
              <label key={scope} className="flex items-start gap-2">
                <Checkbox
                  id={`admin-token-scope-${scope}`}
                  className="mt-0.5"
                  checked={scopes.has(scope)}
                  onChange={(event) => {
                    const next = new Set(scopes);
                    if (event.target.checked) next.add(scope);
                    else next.delete(scope);
                    setScopes(next);
                  }}
                />
                <span>
                  <span className="font-medium">
                    {scopeLabels[scope].label}
                  </span>
                  <span className="block text-muted-foreground">
                    {scopeLabels[scope].hint}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <Refusal text={needs.said} className="mt-0" />
          <Button type="submit" className="self-start" disabled={creating.busy}>
            {t`Make a token`}
          </Button>
        </form>
      </RuledSection>

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={t`Revoke “${{ name: revoking?.name ?? "" }}”?`}
        description={t`A script that calls the API with this token will be refused at once.`}
        confirmLabel={t`Revoke`}
        danger
        onConfirm={async () => {
          if (!revoking) return;
          await trpc.admin.apiTokens.revoke.mutate({ tokenId: revoking.id });
          await refresh();
        }}
      />
    </div>
  );
}
