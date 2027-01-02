import {
  HOST_NAME,
  isRedirectAddress,
  namesChanged,
  redirectAddresses,
  typedHosts,
} from "@tableurdb/core";
import {
  Button,
  Input,
  Label,
  Loading,
  SkeletonRows,
  TableScroll,
  Textarea,
} from "@tableurdb/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLingui } from "@lingui/react/macro";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { useNeeds } from "../../lib/form-needs";
import { useSubmitGuard } from "../../lib/submit-guard";
import { trpc, useTRPC } from "../../lib/trpc";
import { useWhen } from "../../lib/i18n";
import { ConfirmDialog, Refusal } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { adminCell, AdminTableHead } from "./admin-list";
import { type ListDraft, typedOn } from "./settings-changed";
import { CopyField } from "../shell/copy-field";
import { SavedHere, useSaving } from "../shell/save-state";
import { ShownOnce } from "../shell/shown-once";
import { sayAndReport } from "../../lib/act";

/**
 * The hosts whose applications introduce themselves (ADR 0276): an
 * administrator names them, and registers none of their applications.
 */
function ApplicationHosts() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const settings = useQuery(api.admin.settings.queryOptions());
  const [draft, setDraft] = useState<ListDraft | null>(null);
  const needs = useNeeds();
  const saving = useSaving();
  const saved = settings.data?.applicationHosts ?? [];
  const hosts = draft === null ? saved : typedHosts(draft.text);
  const leave = useLeaveGuard(hosts.join("\n") !== saved.join("\n"));
  if (unreadable(settings)) return <LoadFailed error={settings.error} />;
  return (
    <RuledSection
      status={<SavedHere saving={saving} at="hosts" />}
      title={t`Applications that introduce themselves`}
      description={t`An assistant such as Claude or Visual Studio Code says what it is at an address of its own. Nobody registers it here nor copies a secret: name the hosts you trust, and their applications may ask people for access.`}
    >
      {leave.guard}
      <form
        className="flex flex-col items-start gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          const wrong = hosts.find((host) => !HOST_NAME.test(host));
          const ready = needs.met([
            {
              missing: wrong !== undefined,
              say: t`${{ host: wrong ?? "" }} is not the name of a host: write it as app.example.org.`,
              field: "application-hosts",
            },
          ]);
          if (!ready) return;
          void saving
            .save("hosts", async () => {
              await trpc.admin.updateSettings.mutate({
                applicationHosts: namesChanged(draft?.was ?? saved, hosts),
              });
              await Promise.all(
                [api.admin.settings, api.admin.oauthClients.list].map(
                  (procedure) =>
                    queryClient.invalidateQueries({
                      queryKey: procedure.queryKey(),
                    }),
                ),
              );
            })
            .then((done) => done && setDraft(null));
        }}
      >
        <Label htmlFor="application-hosts">{t`Hosts allowed`}</Label>
        <Textarea
          id="application-hosts"
          rows={3}
          className="font-mono text-xs"
          aria-describedby="application-hosts-help"
          aria-invalid={needs.invalid("application-hosts")}
          placeholder={"claude.ai\nvscode.dev"}
          value={draft?.text ?? saved.join("\n")}
          onChange={(event) =>
            setDraft(typedOn(draft, saved, event.target.value))
          }
        />
        <p
          id="application-hosts-help"
          className="text-xs text-muted-foreground"
        >
          {t`One per line. Empty: none. Taking a host out ends the access people gave its applications.`}
        </p>
        <Refusal text={needs.said} className="mt-0" />
        <Button type="submit" size="sm" className="mt-1">
          {t`Save the hosts`}
        </Button>
      </form>
    </RuledSection>
  );
}

/**
 * Applications that ask a person for access (ADR 0094): an administrator
 * registers each one with its redirect URIs, the secret shown once; or
 * allows the hosts of those that introduce themselves (ADR 0276).
 */
export function OauthClientsTab() {
  const { t } = useLingui();
  const date = useWhen().instant;
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  // A secret made once per click: a second, made while the first was on
  // its way, would live with a secret nobody was shown.
  const creating = useSubmitGuard();
  const listed = useQuery(api.admin.oauthClients.list.queryOptions());
  const [name, setName] = useState("");
  const [typed, setTyped] = useState("");
  const needs = useNeeds();
  const [fresh, setFresh] = useState<{
    clientId: string;
    clientSecret: string;
  } | null>(null);
  const [revoking, setRevoking] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.admin.oauthClients.list.queryKey(),
    });

  /** Lets a revoked application that introduces itself ask people again. */
  const letBack = (clientId: string) =>
    creating.guard(async () => {
      try {
        await trpc.admin.oauthClients.restore.mutate({ clientId });
        await refresh();
      } catch (cause) {
        sayAndReport(cause, errorText);
      }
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

  const live = listed.data.filter((client) => !client.revokedAt);
  const gone = listed.data.filter((client) => client.revokedAt);

  return (
    <div className="flex max-w-3xl flex-col gap-4 text-sm">
      <RuledSection
        title={t`Applications`}
        description={t`An application asks a person for access to bases they choose, then calls the API and MCP with a token. Register it here with the addresses it may send the person back to.`}
      >
        {live.length === 0 ? (
          <p className="text-muted-foreground">
            {t`No application yet. Register one below, or allow the host of one that introduces itself.`}
          </p>
        ) : (
          <TableScroll label={t`Applications`}>
            <table className="w-full text-left text-xs">
              <AdminTableHead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className={adminCell("font-medium")}>{t`Name`}</th>
                  <th className={adminCell("font-medium")}>{t`Client id`}</th>
                  <th
                    className={adminCell("font-medium")}
                  >{t`Redirect URIs`}</th>
                  <th className={adminCell("font-medium")}>{t`Created`}</th>
                  <th className={adminCell()} />
                </tr>
              </AdminTableHead>
              <tbody>
                {live.map((client) => (
                  <tr key={client.id} className="border-t border-border">
                    <td
                      className={adminCell(
                        "min-w-40 font-medium wrap-anywhere",
                      )}
                    >
                      {client.name}
                    </td>
                    <td className={adminCell("font-mono text-micro break-all")}>
                      {client.clientId}
                    </td>
                    <td className={adminCell("break-all")}>
                      {client.redirectUris.map((uri) => (
                        <span key={uri} className="block">
                          {uri}
                        </span>
                      ))}
                    </td>
                    <td className={adminCell("whitespace-nowrap")}>
                      {date(client.createdAt)}
                    </td>
                    <td className={adminCell("text-right")}>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t`Revoke ${{ name: client.name }}`}
                        onClick={() =>
                          setRevoking({ id: client.id, name: client.name })
                        }
                      >
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}

        {fresh ? (
          <ShownOnce
            key={fresh.clientId}
            say={t`Copy the client id and secret now. The secret is shown once.`}
          >
            <CopyField
              id="oauth-fresh-id"
              label={t`Client id`}
              value={fresh.clientId}
              copyLabel={t`Copy the client id`}
              copied={t`Client id copied`}
            />
            <CopyField
              id="oauth-fresh-secret"
              label={t`Client secret`}
              value={fresh.clientSecret}
              copyLabel={t`Copy the client secret`}
              copied={t`Client secret copied`}
            />
            <Button
              reads
              size="sm"
              variant="outline"
              className="self-start"
              onClick={() => setFresh(null)}
            >
              {t`Done`}
            </Button>
          </ShownOnce>
        ) : null}

        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const redirectUris = redirectAddresses(typed);
            const wrong = redirectUris.find((uri) => !isRedirectAddress(uri));
            const ready = needs.met([
              {
                missing: !name.trim(),
                say: t`Give the application a name.`,
                field: "oauth-client-name",
              },
              {
                missing: redirectUris.length === 0,
                say: t`Give the address it comes back to.`,
                field: "oauth-redirect",
              },
              {
                missing: wrong !== undefined,
                say: t`${{ address: wrong ?? "" }} cannot be used: an address starts with https://, or http:// on this machine (127.0.0.1, localhost), and holds no #, no account and no backslash.`,
                field: "oauth-redirect",
              },
            ]);
            if (!ready) return;
            void creating.guard(async () => {
              try {
                const created = await trpc.admin.oauthClients.create.mutate({
                  name: name.trim(),
                  redirectUris,
                });
                setFresh({
                  clientId: created.clientId,
                  clientSecret: created.clientSecret,
                });
                setName("");
                setTyped("");
                await refresh();
              } catch (cause) {
                sayAndReport(cause, errorText);
              }
            });
          }}
        >
          <div className="flex flex-col items-start gap-3">
            <div className="flex w-full flex-col gap-1">
              <Label htmlFor="oauth-client-name">{t`Name`}</Label>
              <Input
                id="oauth-client-name"
                aria-invalid={needs.invalid("oauth-client-name")}
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="flex w-full flex-col gap-1">
              <Label htmlFor="oauth-redirect">{t`Redirect URIs`}</Label>
              <Textarea
                id="oauth-redirect"
                aria-describedby="oauth-redirect-help"
                aria-invalid={needs.invalid("oauth-redirect")}
                placeholder="https://app.example.org/callback"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
              <p
                id="oauth-redirect-help"
                className="text-xs text-muted-foreground"
              >
                {t`One per line, as the application sends it. HTTPS, or http on 127.0.0.1 / localhost for development.`}
              </p>
            </div>
            <Refusal text={needs.said} className="mt-0" />
            <Button type="submit" disabled={creating.busy}>
              {t`Register`}
            </Button>
          </div>
        </form>
      </RuledSection>

      <ApplicationHosts />

      {gone.length > 0 ? (
        <RuledSection title={t`Revoked`}>
          <ul className="divide-y divide-border text-xs text-muted-foreground">
            {gone.map((client) => (
              <li
                key={client.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5"
              >
                <span className="font-medium wrap-anywhere text-foreground">
                  {client.name}
                </span>
                <span className="font-mono break-all">{client.clientId}</span>
                <span className="ml-auto">{date(client.revokedAt)}</span>
                {client.host === null ? null : (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={t`Let ${{ name: client.name }} ask again`}
                    onClick={() => void letBack(client.id)}
                  >
                    {t`Let it ask again`}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </RuledSection>
      ) : null}

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={t`Revoke “${{ name: revoking?.name ?? "" }}”?`}
        description={t`The application can no longer get new tokens. Tokens it already holds stop working.`}
        confirmLabel={t`Revoke`}
        danger
        onConfirm={async () => {
          if (!revoking) return;
          await trpc.admin.oauthClients.revoke.mutate({
            clientId: revoking.id,
          });
          await refresh();
        }}
      />
    </div>
  );
}
