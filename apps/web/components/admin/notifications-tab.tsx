/**
 * Notification channels (ADR 0092). The form is the provider's fields:
 * a secret is written and never shown again.
 */
import { Checkbox, Loading, SkeletonRows } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { ChannelTable } from "./notify-channels";
import { useProviderLabel } from "./notify-common";
import { IntegrationForm } from "./notify-form";
import { draftOf, newDraft } from "./notify-model";
import { ProbeCard } from "./notify-probe";
import { sayAndReport } from "../../lib/act";

const PROBES = ["metrics", "sentry", "otlp"] as const;

export function NotificationsTab() {
  const { t } = useLingui();
  const api = useTRPC();
  const providers = useQuery(api.admin.notify.providers.queryOptions());
  const list = useQuery(api.admin.notify.list.queryOptions());
  const environment = useQuery(api.admin.notify.environment.queryOptions());
  const automations = useQuery(api.admin.notify.schedules.queryOptions());
  const providerLabel = useProviderLabel();
  const [draft, setDraft] = useState(newDraft);

  // What the channels are and what is scheduled: none of it is shown
  // empty or off for a read that failed.
  const failed = [providers, list, environment, automations].find(
    (read) => read.isError && !read.data,
  );
  if (failed) return <LoadFailed error={failed.error} />;
  if (!providers.data || !list.data || !automations.data)
    return (
      <Loading>
        <SkeletonRows />
      </Loading>
    );

  const kinds = providers.data;
  const channels = list.data.filter((row) => {
    const kind = kinds.find((item) => item.id === row.provider);
    return kind?.family === "channel" || kind?.family === "heartbeat";
  });
  const scheduled = automations.data;
  const editing = list.data.find((row) => row.id === draft.editing);

  return (
    <div>
      <RuledSection
        title={t`Notifications`}
        description={t`Channels hear failures as they happen. Heartbeats ping a monitor when a chosen schedule runs. A secret is stored encrypted and is not shown again.`}
      >
        <IntegrationForm
          providers={kinds}
          draft={draft}
          onDraft={setDraft}
          kept={editing?.secretsSet ?? []}
          scheduled={scheduled}
        />
      </RuledSection>
      <PrivateNetworks />
      <RuledSection
        id="notifications-channels"
        title={t`Channels and heartbeats`}
        description={t`The last error is a short reason, never a secret. Send a test pings a heartbeat once, without waiting for its schedule.`}
      >
        <ChannelTable
          channels={channels}
          providers={kinds}
          scheduled={scheduled}
          onEdit={(row) => {
            setDraft(draftOf(row, kinds));
            // The form is at the top of the page, the channel's line below.
            requestAnimationFrame(() =>
              document.getElementById("notify-name")?.focus(),
            );
          }}
          onRemoved={(id) =>
            setDraft((current) =>
              current.editing === id ? newDraft() : current,
            )
          }
        />
      </RuledSection>
      {PROBES.map((id) => {
        const probe = kinds.find((item) => item.id === id);
        if (!probe) return null;
        const held =
          (id === "metrics" && environment.data?.metrics === true) ||
          (id === "otlp" && environment.data?.traces === true);
        return (
          <ProbeCard
            key={id}
            provider={probe}
            row={list.data.find((item) => item.provider === id)}
            held={held}
            ready={id === "sentry" || environment.isFetched}
            title={providerLabel(id, probe.label)}
          />
        );
      })}
    </div>
  );
}

/** Private networks are a relaxation of the instance (ADR 0140). */
function PrivateNetworks() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  const relaxations = useQuery(api.admin.relaxations.list.queryOptions());
  const [asking, setAsking] = useState(false);
  const allowed = (relaxations.data ?? []).some(
    (relaxation) => relaxation.key === "notify.private_networks",
  );

  async function allow(next: boolean) {
    const key = "notify.private_networks";
    await (next
      ? trpc.admin.relaxations.relax.mutate({ key })
      : trpc.admin.relaxations.end.mutate({ key }));
    await queryClient.invalidateQueries({
      queryKey: api.admin.relaxations.pathKey(),
    });
  }

  return (
    <RuledSection
      id="notifications-private"
      title={t`Private networks`}
      description={t`Off, a channel can only call a public HTTPS address. On, it may also call a private address, still over HTTPS. Loopback and cloud metadata stay blocked.`}
    >
      {relaxations.isError && !relaxations.data ? (
        <LoadFailed error={relaxations.error} part />
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={allowed}
              disabled={!relaxations.data}
              onChange={(event) => {
                if (event.target.checked) {
                  setAsking(true);
                  return;
                }
                void allow(false).catch((error: unknown) =>
                  sayAndReport(error, errorText),
                );
              }}
            />
            {t`Allow private networks`}
          </label>
          {allowed ? (
            <p className="text-xs text-warning">
              {t`Relaxed: listed with the instance's other relaxed requirements, under`}{" "}
              <Link to="/admin/security/relaxed" className="underline">
                {t`Security › Relaxed requirements`}
              </Link>
              .
            </p>
          ) : null}
        </>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t`Allow private networks?`}
        description={t`Channels, heartbeats and collectors may then call an HTTPS address of the networks around this instance, which an address typed here can reach as the server does. Loopback and cloud metadata stay refused.`}
        confirmLabel={t`Allow private networks`}
        danger
        onConfirm={() => allow(true)}
      />
    </RuledSection>
  );
}
