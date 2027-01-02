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
import { useConnectionForm } from "./connection-form";
import { ProviderStep, useSourceLabel } from "./provider-parts";

const UNTOUCHED: Partial<
  Record<"clientId" | "clientSecret" | "organization", string>
> = {};

export function GithubSection() {
  const { t } = useLingui();
  const sourceLabel = useSourceLabel();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const github = useQuery(api.admin.github.get.queryOptions());
  const form = useConnectionForm(github, trpc.admin.github, UNTOUCHED);
  const { shown, typed } = form;
  const [clearAsk, setClearAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useSaving();
  const leave = useLeaveGuard(
    typedOver(
      [typed.clientId, shown?.clientId],
      [typed.clientSecret, ""],
      [typed.organization, shown?.organization],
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
  if (!shown)
    return (
      <Loading>
        <SkeletonSections sections={1} />
      </Loading>
    );

  const { configured, hasClientSecret, callbackUrl } = shown;
  const clientIdValue = typed.clientId ?? shown.clientId ?? "";
  const clientSecret = typed.clientSecret ?? "";
  const organizationValue = typed.organization ?? shown.organization ?? "";

  /** Saves it over the one this page shows, or `over` whichever is kept now. */
  async function save(over = false) {
    setBusy(true);
    await saving.save("github", async () => {
      await form.save(
        {
          clientId: clientIdValue.trim(),
          ...(clientSecret ? { clientSecret } : {}),
          organization: organizationValue.trim() || null,
        },
        over,
      );
      await refresh();
      form.forget();
    });
    setBusy(false);
  }

  return (
    <RuledSection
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
              onChange={(event) =>
                form.change({ clientId: event.target.value })
              }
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
              onChange={(event) =>
                form.change({ clientSecret: event.target.value })
              }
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
              onChange={(event) =>
                form.change({ organization: event.target.value })
              }
            />
            <p
              id="github-organization-help"
              className="text-xs text-muted-foreground"
            >
              {t`Only its members sign in, asked at every sign-in; the organization must approve the application. Without one, anyone with a GitHub account may, within the sign-up rule of this instance.`}
            </p>
          </div>
        </ProviderStep>
        <div className="flex flex-wrap items-center gap-2">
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
          <SavedHere
            saving={saving}
            at="github"
            whole={{
              onMine: () => save(true),
              onTheirs: form.readTheirs,
            }}
          />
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
          form.forget();
        }}
      />
    </RuledSection>
  );
}
