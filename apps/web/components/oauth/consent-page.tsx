import { isLoopbackAddress, isRegisteredRedirect } from "@tableurdb/core";
import { Button, Checkbox, Loading, SkeletonText } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { useNeeds } from "../../lib/form-needs";
import { useSession } from "../../lib/session";
import { trpc, useTRPC } from "../../lib/trpc";
import { Refusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { NotebookPage } from "../shell/notebook-page";
import { sayAndReport } from "../../lib/act";

export type OauthConsentSearch = {
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  state?: string;
  /** Why nothing may be allowed: what was asked is not given here. */
  refused?: string;
};

/**
 * The host an answer goes back to, when the address asked for is one the
 * application registered; null otherwise.
 */
export function returnAddressHost(
  asked: string,
  registered: readonly string[],
): string | null {
  if (!isRegisteredRedirect(asked, registered)) return null;
  return new URL(asked).host;
}

/**
 * The address the person's answer is sent to: what it is, the application's
 * own `state`, and whose answer it is (RFC 9207), for an application that
 * asks several instances.
 */
export function answerAddress(
  redirectUri: string,
  answer: { code: string } | { error: string },
  said: { state: string | undefined; issuer: string },
): string {
  const back = new URL(redirectUri);
  for (const [name, value] of Object.entries(answer)) {
    back.searchParams.set(name, value);
  }
  if (said.state) back.searchParams.set("state", said.state);
  back.searchParams.set("iss", said.issuer);
  return back.toString();
}

/**
 * A person allows an application access to bases they choose (ADR 0094),
 * one an administrator registered or one that introduces itself by an
 * address (ADR 0276). The application sent them here with client_id,
 * redirect_uri, code_challenge, and state; after consent they go back with
 * a code.
 */
export function OauthConsentPage({ search }: { search: OauthConsentSearch }) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const needs = useNeeds();
  const session = useSession();
  const api = useTRPC();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [readOnly, setReadOnly] = useState(true);
  const [allowDelete, setAllowDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const clientId = search.client_id;
  const redirectUri = search.redirect_uri;
  const codeChallenge = search.code_challenge;
  const state = search.state;

  const client = useQuery({
    ...api.auth.oauthClient.queryOptions({ clientId }),
    enabled: Boolean(session.data && clientId),
  });

  // An application holds a token: the bases a token reaches something of,
  // as the server will check them.
  const reach = useQuery({
    ...api.auth.oauthReach.queryOptions(),
    enabled: Boolean(session.data),
  });
  const bases = reach.data?.bases ?? [];
  const clientName = client.data?.name ?? clientId;

  if (!session.data || client.isLoading || reach.isLoading) {
    return (
      <NotebookPage title={t`Allow access`}>
        <Loading>
          <SkeletonText lines={4} />
        </Loading>
      </NotebookPage>
    );
  }

  if (!clientId || !redirectUri || !codeChallenge) {
    return (
      <NotebookPage title={t`Allow access`}>
        <p className="text-sm text-muted-foreground">
          {t`This link is incomplete. Open it again from the application.`}
        </p>
      </NotebookPage>
    );
  }

  if (reach.isError) {
    return (
      <NotebookPage title={t`Allow access`}>
        <LoadFailed error={reach.error} />
      </NotebookPage>
    );
  }

  if (client.isError) {
    return (
      <NotebookPage title={t`Allow access`}>
        <LoadFailed error={client.error} />
      </NotebookPage>
    );
  }

  if (!client.data) {
    return (
      <NotebookPage title={t`Allow access`}>
        <p className="text-sm text-muted-foreground">
          {t`This application is unknown or no longer allowed.`}
        </p>
      </NotebookPage>
    );
  }
  const { host: introducedBy, issuer } = client.data;

  // Both answers send the person to this address: it is one the
  // application registered, or the page sends them nowhere.
  const returnHost = returnAddressHost(redirectUri, client.data.redirectUris);
  if (returnHost === null) {
    return (
      <NotebookPage title={t`Allow access`}>
        <p className="text-sm text-muted-foreground">
          {t`This link names an address the application did not register. Open it again from the application.`}
        </p>
      </NotebookPage>
    );
  }

  if (search.refused !== undefined) {
    return (
      <NotebookPage title={t`Allow access`}>
        <div className="flex max-w-lg flex-col items-start gap-4 text-sm wrap-anywhere">
          <p>
            {search.refused === "invalid_target"
              ? t`${{ name: clientName }} asks for access to another server than this one. Nothing is allowed: check the address you gave it.`
              : t`${{ name: clientName }} asks for access in a way this server does not give. Nothing is allowed.`}
          </p>
          <Button
            variant="outline"
            onClick={() => {
              window.location.assign(
                answerAddress(
                  redirectUri,
                  { error: search.refused ?? "" },
                  { state, issuer },
                ),
              );
            }}
          >
            {t`Go back to ${{ host: returnHost }}`}
          </Button>
        </div>
      </NotebookPage>
    );
  }

  return (
    <NotebookPage
      title={t`Allow access`}
      description={t`${{ name: clientName }} asks to reach bases you choose, through the API and MCP. Your answer is sent to ${{ host: returnHost }}.`}
    >
      <div className="flex max-w-lg flex-col gap-4 text-sm wrap-anywhere">
        {introducedBy === null ? null : (
          <p>{t`It introduces itself from ${{ host: introducedBy }}, a host your administrator allowed.`}</p>
        )}
        {isLoopbackAddress(redirectUri) ? (
          <p>{t`Your answer goes to a program on this computer. Allow it only if you have just asked that program to connect.`}</p>
        ) : null}
        {bases.length === 0 ? (
          <p className="text-muted-foreground">
            {t`You have no base to share yet.`}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {bases.map((base) => (
              <li key={base.id} className="flex items-center gap-2 py-2">
                <Checkbox
                  checked={chosen.has(base.id)}
                  onChange={(event) => {
                    const on = event.target.checked;
                    setChosen((current) => {
                      const next = new Set(current);
                      if (on) next.add(base.id);
                      else next.delete(base.id);
                      return next;
                    });
                  }}
                  aria-label={base.name}
                  aria-describedby={`reach-${base.id}`}
                />
                <span className="flex min-w-0 flex-col">
                  <span>{base.name}</span>
                  <span
                    id={`reach-${base.id}`}
                    className="text-xs text-muted-foreground"
                  >
                    {base.tables === null
                      ? t`The whole base`
                      : t`Only these tables: ${{ tables: base.tables.map((table) => table.name).join(", ") }}`}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2">
            <Checkbox
              checked={readOnly}
              onChange={(event) => {
                setReadOnly(event.target.checked);
                if (event.target.checked) setAllowDelete(false);
              }}
            />
            <span>{t`Read only`}</span>
          </label>
          {readOnly ? null : (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={allowDelete}
                onChange={(event) => setAllowDelete(event.target.checked)}
              />
              <span>{t`Allow deleting rows`}</span>
            </label>
          )}
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={() => {
              window.location.assign(
                answerAddress(
                  redirectUri,
                  { error: "access_denied" },
                  { state, issuer },
                ),
              );
            }}
          >
            {t`Deny`}
          </Button>
          <Button
            disabled={busy || bases.length === 0}
            onClick={() => {
              const ready = needs.met([
                {
                  missing: chosen.size === 0,
                  say: t`Choose at least one base, or deny the access.`,
                },
              ]);
              if (!ready) return;
              void (async () => {
                setBusy(true);
                try {
                  const { code } = await trpc.auth.oauthConsent.mutate({
                    clientId,
                    redirectUri,
                    codeChallenge,
                    baseIds: [...chosen],
                    readOnly,
                    allowDelete,
                  });
                  window.location.assign(
                    answerAddress(redirectUri, { code }, { state, issuer }),
                  );
                } catch (cause) {
                  // Revoked since the page was read: the page says so itself.
                  const now = await client.refetch();
                  if (now.data !== null) sayAndReport(cause, errorText);
                  setBusy(false);
                }
              })();
            }}
          >
            {t`Allow`}
          </Button>
        </div>
        <Refusal text={needs.said} className="mt-0" />
      </div>
    </NotebookPage>
  );
}
