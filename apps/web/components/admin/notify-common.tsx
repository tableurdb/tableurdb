/**
 * What every integration of the notifications page shares: its fields as
 * typed, how it is saved, its test and its removal, and the words for
 * its provider and its schedules.
 */
import type { DeliveredEvent, InstanceEventType } from "@tableurdb/core";
import { Input, Label, Textarea } from "@tableurdb/ui";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { SecretWhole } from "../../lib/unheard";
import { ConfirmDialog } from "../shell/dialogs";
import { type Integration, splitFields, type Provider } from "./notify-model";

type Field = Provider["fields"][number];
type TestResult = RouterOutputs["admin"]["notify"]["test"];
type Saved = RouterOutputs["admin"]["notify"]["update"];

/** An integration as its form sends it. */
type Typed = {
  provider: Provider;
  name: string;
  events: InstanceEventType[];
  schedules: string[];
  values: Readonly<Record<string, string>>;
};

/** What is shown of one, which its form was opened on. */
type Shown = Pick<Integration, "name" | "events" | "schedules" | "config">;

/** A probe's card shown before there was any. */
const NONE: Shown = { name: "", events: [], schedules: [], config: {} };

const shownOf = ({ name, events, schedules, config }: Shown): Shown => ({
  name,
  events,
  schedules,
  config,
});

function asSent({ provider, name, events, schedules, values }: Typed) {
  return {
    name: name.trim(),
    events,
    schedules,
    ...splitFields(provider.fields, values),
  };
}

/**
 * Adds an integration, or changes the one named, with its fields as typed:
 * whole, in place of the one its form was opened on (ADR 0311), or of `any`.
 */
export function useSaveIntegration() {
  const [whole] = useState(() => new SecretWhole<Shown, Typed>(shownOf));
  return (
    id: string | null,
    opened: Integration | null,
    typed: Typed,
    any: boolean,
  ): Promise<Saved> => {
    if (id === null) {
      return trpc.admin.notify.create.mutate({
        provider: typed.provider.id,
        ...asSent(typed),
      });
    }
    return whole.save({
      opened: opened ?? NONE,
      sent: typed,
      any,
      read: async () => {
        const list = await trpc.admin.notify.list.query();
        return list.find((item) => item.id === id) ?? NONE;
      },
      write: (one, over) =>
        trpc.admin.notify.update.mutate({
          id,
          ...asSent(one),
          ...(over ? { opened: shownOf(over) } : {}),
        }),
    });
  };
}

/**
 * What a save, a switch or a removal tells besides its own result: that
 * the process must restart before traces follow it, or that they now go.
 */
export function useSavedNotice() {
  const { t } = useLingui();
  return (restartRequired: boolean, providerId?: string): string | null =>
    restartRequired
      ? t`Saved. Restart the process before traces use this endpoint.`
      : providerId === "otlp"
        ? t`Traces are being sent.`
        : null;
}

/** What a test sent, and what came back. */
export function useTestText() {
  const { t } = useLingui();
  return (result: TestResult): string => {
    const status =
      result.status === null ? "" : `HTTP ${String(result.status)}`;
    const detail = result.body;
    const failure = result.error ?? status;
    return result.ok
      ? t`Test sent. ${status} ${detail}`
      : t`Test failed. ${failure} ${detail}`;
  };
}

/** Asks before an integration goes, and says whether the process must restart. */
export function RemoveIntegrationDialog(props: {
  /** The integration to remove; null keeps the dialog closed. */
  id: string | null;
  onClose: () => void;
  onRemoved: (restartRequired: boolean) => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const { id } = props;
  return (
    <ConfirmDialog
      open={id !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      title={t`Remove this integration?`}
      description={t`It stops receiving events. Past deliveries are kept until they expire.`}
      confirmLabel={t`Remove`}
      danger
      onConfirm={async () => {
        if (id === null) return;
        const removed = await trpc.admin.notify.delete.mutate({ id });
        props.onRemoved(removed.restartRequired);
        await queryClient.invalidateQueries({
          queryKey: api.admin.notify.list.queryKey(),
        });
      }}
    />
  );
}

export function useProviderLabel() {
  const { t } = useLingui();
  return (id: string, fallback: string): string => {
    if (id === "webhook") return t`Webhook`;
    if (id === "smtp") return t`Email`;
    if (id === "heartbeat") return t`Heartbeat URL`;
    if (id === "metrics") return t`Metrics`;
    if (id === "sentry") return t`Errors`;
    if (id === "otlp") return t`Traces`;
    return fallback;
  };
}

export function useProviderHelp() {
  const { t } = useLingui();
  return (id: string): string => {
    if (id === "webhook") {
      return t`TableurDB POSTs the event as JSON and signs the call as Standard Webhooks asks: its webhook-signature header says it comes from here.`;
    }
    if (id === "ntfy") {
      return t`Publishes the message to a topic. The topic is a secret. An optional token is sent as a bearer.`;
    }
    if (id === "gotify") {
      return t`Posts a message to your Gotify server with the application token.`;
    }
    if (id === "apprise") {
      return t`Posts to an Apprise API. The destination URLs are a secret and are sent in the body.`;
    }
    if (id === "smtp") {
      return t`Sends to these addresses through the mail relay configured under Connections.`;
    }
    if (id === "healthchecks") {
      return t`Pings a Healthchecks address: /start when a job starts, the address itself when it succeeds, /fail when it fails.`;
    }
    if (id === "uptime-kuma") {
      return t`Calls the push address of an Uptime Kuma monitor when a job ends: up when it succeeds, down when it fails.`;
    }
    if (id === "heartbeat") {
      return t`Calls one address when a job starts, one when it succeeds, and one when it fails.`;
    }
    if (id === "matrix") {
      return t`Sends a text message to a room with an access token.`;
    }
    if (id === "mattermost" || id === "rocketchat") {
      return t`Posts the message to an incoming webhook. The address is a secret.`;
    }
    if (id === "zulip") {
      return t`Posts the message to Zulip's Slack-compatible incoming webhook. The address contains the key and is a secret.`;
    }
    if (id === "alertmanager") {
      return t`Posts an alert to the Alertmanager API. A source that stops answering and a backup that fails stay up until the source answers or a backup succeeds.`;
    }
    if (id === "metrics") {
      return t`Opens /metrics for a bearer token. The environment token wins when it is set.`;
    }
    if (id === "sentry") {
      return t`Sends internal errors to a Sentry-compatible DSN. No restart is required.`;
    }
    if (id === "otlp") {
      return t`Sends traces to an OTLP HTTP collector. A restart is asked for only when a live reload fails.`;
    }
    return "";
  };
}

/** What a delivery carried, in the words the form offers it with. */
const EVENT_LABELS: Record<DeliveredEvent, MessageDescriptor> = {
  test: msg`Test`,
  "heartbeat.start": msg`Started`,
  "heartbeat.success": msg`Succeeded`,
  "heartbeat.fail": msg`Failed`,
  "job.failed": msg`A background job failed`,
  "job.succeeded": msg`A background job finished`,
  "backup.failed": msg`A backup failed`,
  "backup.succeeded": msg`A backup finished`,
  "import.failed": msg`An import failed`,
  "datasource.unreachable": msg`A source is unreachable`,
  "datasource.recovered": msg`A source is reachable again`,
  "migration.failed": msg`A database migration failed`,
  "disk.low": msg`Disk space is low`,
  "auth.login_failed_burst": msg`An account was locked after failed sign-ins`,
  "user.created": msg`An account was created`,
  "user.deleted": msg`An account was deleted`,
  "integration.failing": msg`An integration is failing`,
};

export function useEventLabel() {
  const { i18n } = useLingui();
  return (type: DeliveredEvent): string => i18n._(EVENT_LABELS[type]);
}

/** The instance's own jobs a heartbeat may follow, and when each runs. */
export function useSystemSchedules() {
  const { t } = useLingui();
  return [
    { id: "purge", label: t`Hourly purge`, when: t`Every hour` },
    { id: "audit_purge", label: t`Change trail purge`, when: t`Once a day` },
    { id: "trash_purge", label: t`Trash purge`, when: t`Once a day` },
    { id: "file_sweep", label: t`File sweep`, when: t`Once a day` },
    {
      id: "backup",
      label: t`Backup report`,
      when: t`When a backup is reported`,
    },
  ];
}

function useFieldLabel() {
  const { t } = useLingui();
  return (key: string): string => {
    switch (key) {
      case "url":
        return t`Address`;
      case "secret":
        return t`Signing secret`;
      case "headers":
        return t`Headers`;
      case "server":
        return t`Server`;
      case "topic":
        return t`Topic`;
      case "token":
        return t`Token`;
      case "recipients":
        return t`Recipients`;
      case "urls":
        return t`Destination URLs`;
      case "username":
        return t`Username`;
      case "password":
        return t`Password`;
      case "homeserver":
        return t`Homeserver`;
      case "roomId":
        return t`Room`;
      case "accessToken":
        return t`Access token`;
      case "webhookUrl":
        return t`Webhook address`;
      case "pingUrl":
        return t`Ping address`;
      case "pushUrl":
        return t`Push address`;
      case "startUrl":
        return t`Start address`;
      case "successUrl":
        return t`Success address`;
      case "failUrl":
        return t`Failure address`;
      case "dsn":
        return t`DSN`;
      case "endpoint":
        return t`Collector address`;
      default:
        return key;
    }
  };
}

/** One field of a provider; a secret already stored may be left blank. */
export function ProviderFieldInput({
  field,
  value,
  kept,
  onChange,
}: {
  field: Field;
  value: string;
  /** A secret is stored for it: left blank, it stays. */
  kept: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  const fieldLabel = useFieldLabel();
  // The page shows several of these forms, and two may hold the same field.
  const id = useId();
  const placeholder = kept
    ? t`Leave blank to keep the current value`
    : field.kind === "headers"
      ? t`Name: value`
      : undefined;
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{fieldLabel(field.key)}</Label>
      {field.kind === "headers" || field.kind === "strings" ? (
        <Textarea
          id={id}
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          id={id}
          type={
            field.secret
              ? "password"
              : field.kind === "number"
                ? "number"
                : "text"
          }
          required={field.required && !kept}
          value={value}
          placeholder={placeholder}
          autoComplete={field.secret ? "new-password" : "off"}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {field.kind === "url" ? (
        <p className="text-xs text-muted-foreground">
          {t`HTTPS only. Example: https://hooks.example.com/tableurdb`}
        </p>
      ) : null}
    </div>
  );
}
