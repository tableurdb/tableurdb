/** Sign-in with a GitHub account, as Administration sets it (ADR 0230). */
import { Button, Input, Label, Loading, SkeletonSections } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cable } from "lucide-react";
import { useState } from "react";
import { unreadable } from "../../lib/failed-reads";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { typedOver } from "../shell/leave-guard-model";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { SavedHere, useSaving } from "../shell/save-state";
import { CopyField } from "../shell/copy-field";
import { ProviderStep, useSourceLabel } from "./provider-parts";

export function GithubSection() {
  const { t } = useLingui();
  const sourceLabel = useSourceLabel();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const github = useQuery(api.admin.github.get.queryOptions());
  const [clientId, setClientId] = useState<string | null>(null);
  const [clientSecret, setClientSecret] = useState("");
  const [organization, setOrganization] = useState<string | null>(null);
  const [clearAsk, setClearAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useSaving();
  const leave = useLeaveGuard(
    typedOver(
      [clientId, github.data?.clientId],
      [clientSecret, ""],
      [organization, github.data?.organization],
    ),
  );

  async function refresh() {
    await Promise.all(
      [api.admin.github.get, api.admin.settings, api.session.providers].map(
        (procedure) =>
          queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
      ),
    );
  }

  if (unreadable(github)) {
    return <LoadFailed error={github.error} />;
  }
  if (!github.data)
    return (
      <Loading>
        <SkeletonSections sections={1} />
      </Loading>
    );

  const { configured, hasClientSecret, callbackUrl } = github.data;
  const clientIdValue = clientId ?? github.data.clientId ?? "";
  const organizationValue = organization ?? github.data.organization ?? "";

  function forget() {
    setClientSecret("");
    setClientId(null);
    setOrganization(null);
  }
  /** Saves it over the one this page shows, or `over` whichever is kept now. */
  async function save(over = false) {
    setBusy(true);
    await saving.save("github", async () => {
      await trpc.admin.github.update.mutate({
        ...(over ? {} : { opened: github.data?.updatedAt }),
        clientId: clientIdValue.trim(),
        ...(clientSecret ? { clientSecret } : {}),
        organization: organizationValue.trim() || null,
      });
      forget();
      await refresh();
    });
    setBusy(false);
  }

  return (
    <RuledSection
      status={
        <SavedHere
          saving={saving}
          at="github"
          whole={{
            onMine: () => save(true),
            onTheirs: async () => {
              await github.refetch({ throwOnError: true });
              forget();
            },
          }}
        />
      }
      title="GitHub"
      description={sourceLabel(configured ? "database" : "none")}
    >
      {leave.guard}
      <form
        className="flex max-w-lg flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ProviderStep title={t`To give GitHub`}>
          <CopyField
            id="github-callback"
            label={t`Authorization callback URL`}
            value={callbackUrl}
            copyLabel={t`Copy the callback URL`}
            copied={t`Address copied`}
            help={t`At GitHub, in the settings of your account or your organization, register an OAuth app with this address.`}
          />
        </ProviderStep>
        <ProviderStep title={t`From GitHub`}>
          <div className="flex flex-col gap-1">
            <Label htmlFor="github-client-id">{t`Client ID`}</Label>
            <Input
              id="github-client-id"
              required
              autoComplete="off"
              value={clientIdValue}
              onChange={(event) => setClientId(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="github-client-secret">{t`Client secret`}</Label>
            <Input
              id="github-client-secret"
              type="password"
              autoComplete="new-password"
              required={!hasClientSecret}
              placeholder={
                hasClientSecret
                  ? t`Leave blank to keep the current secret`
                  : undefined
              }
              value={clientSecret}
              onChange={(event) => setClientSecret(event.target.value)}
            />
          </div>
        </ProviderStep>
        <ProviderStep title={t`Who may sign in`}>
          <div className="flex flex-col gap-1">
            <Label htmlFor="github-organization">{t`Organization (optional)`}</Label>
            <Input
              id="github-organization"
              autoComplete="off"
              placeholder="example-org"
              aria-describedby="github-organization-help"
              value={organizationValue}
              onChange={(event) => setOrganization(event.target.value)}
            />
            <p
              id="github-organization-help"
              className="text-xs text-muted-foreground"
            >
              {t`Only its members sign in, asked at every sign-in; the organization must approve the application. Without one, anyone with a GitHub account may, within the sign-up rule of this instance.`}
            </p>
          </div>
        </ProviderStep>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={busy}>
            <Cable className="h-4 w-4" aria-hidden />
            {t`Check and save GitHub`}
          </Button>
          {configured ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setClearAsk(true)}
            >
              {t`Clear saved GitHub`}
            </Button>
          ) : null}
        </div>
      </form>
      <ConfirmDialog
        open={clearAsk}
        onOpenChange={setClearAsk}
        title={t`Clear saved GitHub?`}
        description={t`Nobody signs in with GitHub any more. The accounts and their open sessions stay.`}
        confirmLabel={t`Clear`}
        onConfirm={async () => {
          await trpc.admin.github.clear.mutate();
          await refresh();
        }}
      />
    </RuledSection>
  );
}
