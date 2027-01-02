/**
 * The form that adds a channel or a heartbeat, or changes one: the
 * provider's fields, and what it follows (events, or schedules).
 */
import {
  folded,
  INSTANCE_EVENT_TYPES,
  type InstanceEventType,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  textLink,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useTRPC } from "../../lib/trpc";
import {
  ProviderFieldInput,
  useEventLabel,
  useProviderHelp,
  useProviderLabel,
  useSavedNotice,
  useSaveIntegration,
  useSystemSchedules,
} from "./notify-common";
import {
  chooseProvider,
  draftOf,
  newDraft,
  type IntegrationDraft,
  type Provider,
  type ScheduledAutomation,
} from "./notify-model";
import { SavedMeanwhile, useRefusal } from "../shell/dialogs";

export function IntegrationForm(props: {
  providers: readonly Provider[];
  draft: IntegrationDraft;
  onDraft: (change: (draft: IntegrationDraft) => IntegrationDraft) => void;
  /** The secrets stored for the integration being changed. */
  kept: readonly string[];
  scheduled: readonly ScheduledAutomation[];
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const providerHelp = useProviderHelp();
  const providerLabel = useProviderLabel();
  const savedNotice = useSavedNotice();
  const saveIntegration = useSaveIntegration();
  const [busy, setBusy] = useState(false);
  const refusal = useRefusal();
  const { draft, onDraft } = props;
  const { addable, chosen: provider } = chooseProvider(
    props.providers,
    draft.providerId,
  );
  const editing = draft.editing !== null;

  /** Saves it over the one the form opened on, or `over` any kept now. */
  function save(over = false) {
    if (!provider) return;
    setBusy(true);
    refusal.clear();
    return saveIntegration(
      draft.editing,
      draft.opened,
      {
        provider,
        name: draft.name,
        events: draft.events,
        schedules: provider.subscribes ? [] : draft.schedules,
        values: draft.values,
      },
      over,
    )
      .then(async (saved) => {
        const notice = savedNotice(saved.restartRequired, provider.id);
        if (notice) toast.message(notice);
        onDraft(newDraft);
        await queryClient.invalidateQueries({
          queryKey: api.admin.notify.list.queryKey(),
        });
      })
      .catch(refusal.say)
      .finally(() => setBusy(false));
  }

  /** Drops what is typed for what is kept now. */
  function readTheirs() {
    setBusy(true);
    return queryClient
      .query({ ...api.admin.notify.list.queryOptions(), staleTime: 0 })
      .then((list) => {
        const row = list.find((item) => item.id === draft.editing);
        onDraft(() => (row ? draftOf(row, props.providers) : newDraft()));
        refusal.clear();
      })
      .catch(refusal.say)
      .finally(() => setBusy(false));
  }

  return (
    <form
      className="flex max-w-lg flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor="notify-provider">{t`Provider`}</Label>
        <Select
          id="notify-provider"
          value={provider?.id ?? ""}
          disabled={editing}
          onChange={(event) => {
            const providerId = event.target.value;
            onDraft((current) => ({
              ...current,
              providerId,
              values: {},
              schedules: [],
              scheduleFilter: "",
            }));
          }}
        >
          <optgroup label={t`Channels`}>
            {addable
              .filter((item) => item.family === "channel")
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {providerLabel(item.id, item.label)}
                </option>
              ))}
          </optgroup>
          <optgroup label={t`Heartbeats`}>
            {addable
              .filter((item) => item.family === "heartbeat")
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {providerLabel(item.id, item.label)}
                </option>
              ))}
          </optgroup>
        </Select>
        {provider ? (
          <p className="text-xs text-muted-foreground">
            {providerHelp(provider.id)}{" "}
            <a
              className={textLink()}
              href={provider.docsUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              {t`Documentation`}
            </a>
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor="notify-name">{t`Name`}</Label>
        <Input
          id="notify-name"
          required
          maxLength={80}
          autoComplete="off"
          value={draft.name}
          onChange={(event) => {
            const name = event.target.value;
            onDraft((current) => ({ ...current, name }));
          }}
        />
      </div>
      {provider?.fields.map((field) => (
        <ProviderFieldInput
          key={field.key}
          field={field}
          value={draft.values[field.key] ?? ""}
          kept={props.kept.includes(field.key)}
          onChange={(value) =>
            onDraft((current) => ({
              ...current,
              values: { ...current.values, [field.key]: value },
            }))
          }
        />
      ))}
      {provider?.family === "heartbeat" ? (
        <HeartbeatSchedules
          schedules={draft.schedules}
          filter={draft.scheduleFilter}
          scheduled={props.scheduled}
          onSchedules={(change) =>
            onDraft((current) => ({
              ...current,
              schedules: change(current.schedules),
            }))
          }
          onFilter={(scheduleFilter) =>
            onDraft((current) => ({ ...current, scheduleFilter }))
          }
        />
      ) : null}
      {provider?.subscribes ? (
        <EventChoices
          events={draft.events}
          onEvents={(change) =>
            onDraft((current) => ({
              ...current,
              events: change(current.events),
            }))
          }
        />
      ) : null}
      <SavedMeanwhile
        refusal={refusal}
        busy={busy}
        onMine={() => save(true)}
        onTheirs={readTheirs}
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !provider}>
          {editing ? t`Save changes` : t`Add integration`}
        </Button>
        {editing ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              refusal.clear();
              onDraft(newDraft);
            }}
          >
            {t`Cancel`}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** Adds an item to a list, or takes it away. */
function toggled<T>(list: readonly T[], item: T, on: boolean): T[] {
  return on ? [...list, item] : list.filter((other) => other !== item);
}

/** The schedules a heartbeat pings its monitor on: the instance's jobs, and its scheduled automations. */
function HeartbeatSchedules(props: {
  schedules: readonly string[];
  filter: string;
  scheduled: readonly ScheduledAutomation[];
  onSchedules: (change: (schedules: string[]) => string[]) => void;
  onFilter: (filter: string) => void;
}) {
  const { t } = useLingui();
  const systemSchedules = useSystemSchedules();
  const { schedules, scheduled } = props;
  const needle = folded(props.filter.trim());
  const toggle = (id: string, on: boolean) =>
    props.onSchedules((current) => toggled(current, id, on));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-xs font-medium text-muted-foreground">
        {t`Schedules`}
      </legend>
      <p className="text-xs text-muted-foreground">
        {t`The monitor is pinged only when a selected schedule runs. After saving, use Send a test on the row below to check the address now.`}
      </p>
      <div className="flex flex-col gap-1 rounded-sm border border-border p-2">
        <p className="text-xs font-medium text-muted-foreground">
          {t`System jobs`}
        </p>
        {systemSchedules.map((job) => (
          <label key={job.id} className="flex items-start gap-2 text-sm">
            <Checkbox
              className="mt-0.5"
              checked={schedules.includes(job.id)}
              onChange={(event) => toggle(job.id, event.target.checked)}
            />
            <span>
              {job.label}
              <span className="block text-xs text-muted-foreground">
                {job.when}
              </span>
            </span>
          </label>
        ))}
      </div>
      {scheduled.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-sm border border-border p-2">
          <p className="text-xs font-medium text-muted-foreground">
            {t`Scheduled automations`}
          </p>
          {scheduled.length > 8 ? (
            <Input
              type="search"
              value={props.filter}
              placeholder={t`Filter by name`}
              autoComplete="off"
              onChange={(event) => props.onFilter(event.target.value)}
            />
          ) : null}
          <div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {scheduled
              .filter((item) => !needle || folded(item.name).includes(needle))
              .map((item) => (
                <label
                  key={item.id}
                  className="flex items-center gap-2 text-sm"
                >
                  <Checkbox
                    checked={schedules.includes(item.id)}
                    onChange={(event) => toggle(item.id, event.target.checked)}
                  />
                  {item.name}
                </label>
              ))}
          </div>
        </div>
      ) : null}
      {schedules.length === 0 ? (
        <p className="text-sm text-warning">
          {t`Choose at least one schedule, or the monitor will never be pinged by a job.`}
        </p>
      ) : null}
    </fieldset>
  );
}

/** The instance's events a channel hears. */
function EventChoices(props: {
  events: readonly InstanceEventType[];
  onEvents: (
    change: (events: InstanceEventType[]) => InstanceEventType[],
  ) => void;
}) {
  const { t } = useLingui();
  const eventLabel = useEventLabel();
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-xs font-medium text-muted-foreground">
        {t`Events`}
      </legend>
      {INSTANCE_EVENT_TYPES.map((type) => (
        <label key={type} className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={props.events.includes(type)}
            onChange={(event) => {
              const on = event.target.checked;
              props.onEvents((current) => toggled(current, type, on));
            }}
          />
          {eventLabel(type)}
        </label>
      ))}
    </fieldset>
  );
}
