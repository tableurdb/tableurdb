import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  Input,
  Label,
  Loading,
  Select,
  SkeletonRows,
  TableScroll,
  textLink,
  Tooltip,
} from "@tableurdb/ui";
import {
  isEmail,
  SECRET_KEPT_HOURS,
  type SecretKeptHours,
  SENT_AGAIN_DAYS,
  WEBHOOK_EVENTS,
  webhookTargetFits,
} from "@tableurdb/core";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { History, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { sortRows } from "../../lib/sort-rows";
import { useColumnSort } from "../sort-header";
import { toast } from "sonner";
import { trpc, useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { countConditions, FilterBuilder } from "../table/filter-builder";
import { useHeaderWords } from "../table/header-words";
import { RowLink } from "../table/row-link";
import { Earlier } from "../history/earlier";
import { ConfirmDialog, Refusal, useRefusal } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { CopyField } from "../shell/copy-field";
import { LoadFailed } from "../shell/load-failed";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { sayAndReport, useAct } from "../../lib/act";
import { refusedAs, useErrorText } from "../../lib/errors";
import { useNeeds } from "../../lib/form-needs";
import { useWhen } from "../../lib/i18n";
import { WEBHOOKS_GUIDE_URL } from "../../lib/source-address";
import { deliveryOutcome } from "./webhook-deliveries";
import { useEventLabel } from "./webhook-event-label";
import {
  draftHeaderRefusal,
  draftHeaders,
  type Hook,
  webhookChanges,
  webhookDraft,
  type WebhookDraft,
  webhookTyped,
} from "./webhook-form-model";
import { WebhookHeaders } from "./webhook-headers";
import type { People } from "../../lib/people";

type SentAgainDays = (typeof SENT_AGAIN_DAYS)[number];

/** How many deliveries of a webhook stand in its line. */
function InLine(props: { waiting: number }) {
  const { t } = useLingui();
  if (props.waiting === 0) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {plural(props.waiting, {
        one: "# delivery in line",
        other: "# deliveries in line",
      })}
      {" · "}
      {t`sent one after the other, ten a second at most`}
    </p>
  );
}

/** Sends again together what a webhook gave up, as far back as is chosen. */
function SendAgainTogether(props: {
  webhookId: string;
  active: boolean;
  givenUp: ReadonlyArray<{ days: SentAgainDays; count: number }>;
  onSent: () => Promise<unknown>;
}) {
  const { t } = useLingui();
  const [days, setDays] = useState<SentAgainDays>(SENT_AGAIN_DAYS[2]);
  const { run, busy } = useAct(props.onSent);
  const countOf = (span: SentAgainDays) =>
    props.givenUp.find((each) => each.days === span)?.count ?? 0;
  const count = countOf(days);
  const spans: Record<SentAgainDays, string> = {
    2: t`Of the last 2 days (${{ count: countOf(2) }})`,
    7: t`Of the last 7 days (${{ count: countOf(7) }})`,
    30: t`All those kept (${{ count: countOf(30) }})`,
  };
  if (countOf(30) === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        aria-label={t`Failed deliveries to send again`}
        className="w-auto"
        value={days}
        onChange={(event) => {
          const chosen = Number(event.target.value);
          setDays(SENT_AGAIN_DAYS.find((span) => span === chosen) ?? 30);
        }}
      >
        {SENT_AGAIN_DAYS.map((span) => (
          <option key={span} value={span}>
            {spans[span]}
          </option>
        ))}
      </Select>
      <Button
        size="sm"
        variant="outline"
        disabled={!props.active || busy || count === 0}
        onClick={() =>
          void run(async () => {
            const { queued } = await trpc.catalog.retryDeliveries.mutate({
              webhookId: props.webhookId,
              days,
            });
            toast.success(
              plural(queued, {
                one: "# delivery queued again",
                other: "# deliveries queued again",
              }),
            );
          })
        }
      >
        {plural(count, {
          one: "Send again the # that failed",
          other: "Send again the # that failed",
        })}
      </Button>
      {props.active ? null : (
        <p className="text-xs text-muted-foreground">
          {t`Turn the webhook on to send them again.`}
        </p>
      )}
    </div>
  );
}

function DeliveriesDialog(props: {
  webhookId: string;
  active: boolean;
  /** Opened on those that failed. */
  failed: boolean;
  baseId: string;
  tableId: string;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const when = useWhen();
  const errorText = useErrorText();
  const refusal = useRefusal();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const eventLabel = useEventLabel();
  const [failed, setFailed] = useState(props.failed);
  const options = api.catalog.webhookDeliveries.queryOptions({
    webhookId: props.webhookId,
    limit: 50,
    ...(failed ? { failed } : {}),
  });
  // A delivery is written a moment after its row, then tried, and tried
  // again when it fails: the log is read again while it is open.
  const deliveries = useQuery({
    ...options,
    refetchInterval: 5_000,
    placeholderData: keepPreviousData,
  });
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.webhookDeliveries.queryKey(),
    });
  const columns = useColumnSort<
    "date" | "row" | "event" | "result" | "attempts"
  >();
  const rows = sortRows(
    deliveries.data?.deliveries ?? [],
    columns.sort,
    (delivery, key) => {
      if (key === "date") return delivery.createdAt;
      if (key === "row") return delivery.row?.title;
      if (key === "event") return delivery.event;
      if (key === "result") return delivery.status;
      return delivery.attempts;
    },
    (delivery) => delivery.id,
  );
  const outcomeText = (delivery: (typeof rows)[number]) => {
    const error = delivery.error ? errorText(delivery.error) : "—";
    switch (deliveryOutcome(delivery)) {
      case "sent":
        return t`Sent (${{ status: delivery.responseStatus ?? "—" }})`;
      case "waiting":
        return t`Waiting to be sent`;
      case "retry":
        return t`Retry scheduled (${{ error }})`;
      case "failed":
        return t`Failed (${{ error }})`;
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent
        title={t`Delivery log`}
        description={t`Deliveries are kept for 30 days. One that fails is tried again for a day, then given up.`}
        wide
      >
        {deliveries.isLoading ? (
          <Loading>
            <SkeletonRows />
          </Loading>
        ) : null}
        {deliveries.isError && !deliveries.data ? (
          <LoadFailed error={deliveries.error} part />
        ) : null}
        {deliveries.data ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <label className="flex min-h-6 items-center gap-1.5 text-sm">
              <Checkbox
                checked={failed}
                onChange={(event) => setFailed(event.target.checked)}
              />
              {t`Failed only`}
            </label>
            <SendAgainTogether
              webhookId={props.webhookId}
              active={props.active}
              givenUp={deliveries.data.givenUp}
              onSent={refresh}
            />
            <InLine waiting={deliveries.data.waiting} />
          </div>
        ) : null}
        {deliveries.data ? (
          <TableScroll label={t`Delivery log`} both className="max-h-[56vh]">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted text-left">
                <tr>
                  {columns.header("date", t`Date`, "px-2 py-1")}
                  {columns.header("row", t`Row`, "px-2 py-1")}
                  {columns.header("event", t`Event`, "px-2 py-1")}
                  {columns.header("result", t`Result`, "px-2 py-1")}
                  {columns.header("attempts", t`Attempts`, "px-2 py-1")}
                  <th className="px-2 py-1" />
                </tr>
              </thead>
              <tbody>
                {rows.map((delivery) => (
                  <tr key={delivery.id} className="border-t border-border">
                    <td className="px-2 py-1 whitespace-nowrap">
                      {when.instant(delivery.createdAt)}
                    </td>
                    <td className="max-w-48 px-2 py-1">
                      {delivery.row ? (
                        <RowLink
                          baseId={props.baseId}
                          tableId={props.tableId}
                          row={delivery.row}
                        />
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-2 py-1">{eventLabel(delivery.event)}</td>
                    <td className="px-2 py-1">
                      {outcomeText(delivery)}
                      {delivery.nextAttemptAt ? (
                        <span className="block text-muted-foreground">
                          {t`Next try: ${{ date: when.instant(delivery.nextAttemptAt) }}`}
                        </span>
                      ) : null}
                      {delivery.inLine ? (
                        <span className="block text-muted-foreground">
                          {t`In line, after those that happened before it`}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-2 py-1 tabular-nums">
                      {delivery.attempts}
                    </td>
                    <td className="px-2 py-1 text-right">
                      {delivery.status === "failed" && delivery.retryable ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            refusal.clear();
                            try {
                              await trpc.catalog.retryDelivery.mutate({
                                deliveryId: delivery.id,
                              });
                              toast.success(t`Delivery queued again`);
                              await refresh();
                            } catch (cause) {
                              refusal.say(cause);
                            }
                          }}
                        >
                          {t`Send again`}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {deliveries.data.deliveries.length === 0 ? (
              <p className="p-3 text-sm text-muted-foreground">
                {failed ? t`No failed delivery.` : t`No deliveries yet.`}
              </p>
            ) : null}
          </TableScroll>
        ) : null}
        <Refusal text={refusal.text} />
        <DialogFooter>
          <Button onClick={props.onClose}>{t`Close`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Makes a webhook, or sends what changed in one; answers a new one's secret. */
async function sendWebhook(
  tableId: string,
  hook: Hook | null,
  draft: WebhookDraft,
  newId: string,
): Promise<string> {
  if (hook) {
    const changes = webhookChanges(hook, draft);
    if (Object.keys(changes).length > 0) {
      await trpc.catalog.updateWebhook.mutate({
        webhookId: hook.id,
        ...changes,
      });
    }
    return "";
  }
  const created = await trpc.catalog.createWebhook.mutate({
    id: newId,
    tableId,
    name: draft.name.trim() || undefined,
    kind: draft.kind,
    target: draft.target.trim(),
    events: draft.events,
    watchColumns: draft.watch.length > 0 ? draft.watch : undefined,
    filter: countConditions(draft.filter) > 0 ? draft.filter : undefined,
    includeValues: draft.includeValues,
    headers: draftHeaders(draft),
  });
  // A mail carries no signature: its secret would sign nothing.
  return draft.kind === "http" ? created.secret : "";
}

/** What a webhook's calls are signed with, shown once: made, or made anew. */
function SigningSecret(props: { secret: string; onDone: () => void }) {
  const { t } = useLingui();
  const id = useId();
  return (
    <section
      aria-label={t`Signing secret`}
      className="flex flex-col gap-2 rounded-md border border-primary/40 bg-primary/5 p-3"
    >
      <p>
        {t`Here is the secret this webhook's calls are signed with. Copy it now: it will not be shown again.`}{" "}
        <a
          className={textLink()}
          href={WEBHOOKS_GUIDE_URL}
          target="_blank"
          rel="noreferrer noopener"
        >
          {t`How to check a call`}
        </a>
      </p>
      <CopyField
        id={id}
        label={t`Signing secret`}
        value={props.secret}
        copyLabel={t`Copy the secret`}
        copied={t`Secret copied`}
      />
      <div className="flex justify-end">
        <Button size="sm" onClick={props.onDone}>
          {t`Done`}
        </Button>
      </div>
    </section>
  );
}

/** Asks for another secret, and for how long the one it replaces still signs. */
function RenewSecret(props: {
  hook: { id: string; label: string };
  onClose: () => void;
  onMade: (secret: string) => Promise<unknown>;
}) {
  const { t } = useLingui();
  const id = useId();
  const [hours, setHours] = useState<SecretKeptHours>(SECRET_KEPT_HOURS[0]);
  const spans: Record<SecretKeptHours, string> = {
    24: t`Signs beside the new one for 24 hours`,
    168: t`Signs beside the new one for 7 days`,
    0: t`Signs nothing more, at once`,
  };
  return (
    <ConfirmDialog
      open
      danger={hours === 0}
      onOpenChange={(open) => !open && props.onClose()}
      title={t`Make a new secret for “${{ name: props.hook.label }}”?`}
      description={t`Whoever checks its calls has to be given the new one.`}
      confirmLabel={t`New secret`}
      onConfirm={async () => {
        const { secret } = await trpc.catalog.renewWebhookSecret.mutate({
          webhookId: props.hook.id,
          keptHours: hours,
        });
        await props.onMade(secret);
      }}
    >
      <div className="mb-3 flex flex-col gap-1 text-sm">
        <label htmlFor={id}>{t`The secret it has`}</label>
        <Select
          id={id}
          aria-describedby={`${id}-means`}
          value={hours}
          onChange={(event) => {
            const chosen = Number(event.target.value);
            setHours(SECRET_KEPT_HOURS.find((span) => span === chosen) ?? 0);
          }}
        >
          {SECRET_KEPT_HOURS.map((span) => (
            <option key={span} value={span}>
              {spans[span]}
            </option>
          ))}
        </Select>
        <p id={`${id}-means`} className="text-xs text-muted-foreground">
          {hours === 0
            ? t`For one that somebody else has read. Its calls are refused until the new one is in place.`
            : t`Its calls carry both signatures: either secret checks them, and none is refused meanwhile.`}
        </p>
      </div>
    </ConfirmDialog>
  );
}

/** A new webhook, or one to change: its channel then stays what it is. */
function WebhookForm(props: {
  tableId: string;
  hook: Hook | null;
  columns: readonly CatalogColumn[];
  people: People;
  /** With the secret a new one's calls are signed with; none by email. */
  onSaved: (secret: string) => void;
  onCancel: () => void;
  /** Asks for another secret: for a webhook that signs its calls. */
  onRenew?: (() => void) | undefined;
}) {
  const { t } = useLingui();
  const eventLabel = useEventLabel();
  const api = useTRPC();
  const refusal = useRefusal();
  // As it opened, whatever the list reads since: what someone else set
  // meanwhile would be sent back as it was, as if typed here.
  const [hook] = useState(props.hook);
  const instance = useQuery(api.auth.instance.queryOptions());
  const [opened] = useState(() =>
    webhookDraft(hook, new Set(props.columns.map((column) => column.name))),
  );
  const [draft, setDraft] = useState(opened);
  // A new one is named here: saved again, its answer lost, it is the same.
  const [newId] = useState(() => crypto.randomUUID());
  const leave = useLeaveGuard(webhookTyped(hook, opened, draft));
  const change = (part: Partial<WebhookDraft>) =>
    setDraft((current) => ({ ...current, ...part }));
  // Said only once read: until then, or if that read fails, the server
  // answers for itself.
  const mailMissing = !hook && instance.data?.mailReady === false;
  const noMail = t`Email is not set up on this instance: an administrator sets it up in Administration, Connections.`;
  const [busy, setBusy] = useState(false);
  const needs = useNeeds();
  const headerWords = useHeaderWords();
  const refusedHeader = draftHeaderRefusal(draft);
  const id = (part: string) => `hook-${part}-${hook?.id ?? props.tableId}`;
  const headerId = (line: number) => id(`header-${String(line)}`);
  // What is wrong with the address is said under it, not at the form's end.
  const targetSaid = needs.invalid(id("target")) ? needs.said : null;
  const targetMeans =
    draft.kind === "http" || targetSaid !== null
      ? id("target-means")
      : undefined;

  async function save() {
    refusal.clear();
    const ready = needs.met([
      {
        missing: !draft.target.trim(),
        say:
          draft.kind === "http"
            ? t`Give the HTTPS address it calls.`
            : t`Give the address it writes to.`,
        field: id("target"),
      },
      {
        missing:
          draft.kind === "http" &&
          !webhookTargetFits("http", draft.target.trim()),
        say: t`Give a whole address that starts with https://, without a user name or a password in it.`,
        field: id("target"),
      },
      {
        missing: draft.kind === "smtp" && !isEmail(draft.target.trim()),
        say: t`This is not an email address.`,
        field: id("target"),
      },
      {
        missing: draft.events.length === 0,
        say: t`Tick at least one event.`,
        field: id(`event-${WEBHOOK_EVENTS[0]}`),
      },
      {
        missing: draft.kind === "smtp" && mailMissing,
        say: noMail,
        field: id("kind"),
      },
      {
        missing: refusedHeader !== null,
        say: refusedHeader ? headerWords[refusedHeader.why] : "",
        field: headerId(refusedHeader?.line ?? 0),
      },
    ]);
    if (!ready) return;
    setBusy(true);
    try {
      const secret = await sendWebhook(props.tableId, hook, draft, newId);
      setBusy(false);
      props.onSaved(secret);
    } catch (cause) {
      setBusy(false);
      refusal.say(cause);
    }
  }

  return (
    <form
      aria-label={hook ? t`Change the webhook` : t`New webhook`}
      className="flex flex-col gap-3 rounded-sm border border-dashed border-border p-3"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {leave.guard}
      <div className="flex flex-wrap items-start gap-2">
        <div className="flex flex-col gap-1">
          <Label htmlFor={id("name")}>{t`Name`}</Label>
          <Input
            id={id("name")}
            className="w-40"
            value={draft.name}
            maxLength={100}
            onChange={(event) => change({ name: event.target.value })}
          />
        </div>
        {hook ? null : (
          <div className="flex flex-col gap-1">
            <Label htmlFor={id("kind")}>{t`Channel`}</Label>
            <Select
              id={id("kind")}
              className="w-28"
              value={draft.kind}
              onChange={(event) => {
                change({
                  kind: event.target.value === "smtp" ? "smtp" : "http",
                });
                // What was said was of the other channel's address.
                needs.clear();
                refusal.clear();
              }}
            >
              <option value="http">HTTPS</option>
              <option value="smtp" disabled={mailMissing}>
                {t`Email`}
              </option>
            </Select>
            {mailMissing ? (
              <p className="max-w-56 text-xs text-muted-foreground">{noMail}</p>
            ) : null}
          </div>
        )}
        <div className="flex min-w-56 flex-1 flex-col gap-1">
          <Label htmlFor={id("target")}>{t`Target`}</Label>
          <Input
            id={id("target")}
            aria-invalid={needs.invalid(id("target"))}
            aria-describedby={targetMeans}
            placeholder={
              draft.kind === "http"
                ? "https://example.com/hook"
                : "ops@example.com"
            }
            value={draft.target}
            onChange={(event) => change({ target: event.target.value })}
          />
          {targetMeans ? (
            <div id={targetMeans} className="text-xs">
              {targetSaid === null ? (
                <p className="text-muted-foreground">
                  {t`HTTPS only. Example: https://hooks.example.com/tableurdb`}
                </p>
              ) : (
                <Refusal text={targetSaid} className="mt-0 text-xs" />
              )}
            </div>
          ) : null}
        </div>
      </div>
      <fieldset className="flex flex-wrap gap-3 text-xs">
        <legend className="mb-1 text-xs font-medium text-muted-foreground">
          {t`Events`}
        </legend>
        {WEBHOOK_EVENTS.map((item) => (
          <label key={item} className="flex items-center gap-1">
            <Checkbox
              id={id(`event-${item}`)}
              checked={draft.events.includes(item)}
              onChange={(event) =>
                change({
                  events: event.target.checked
                    ? [...draft.events, item]
                    : draft.events.filter((value) => value !== item),
                })
              }
            />
            {eventLabel(item)}
          </label>
        ))}
      </fieldset>
      {draft.events.includes("update") ? (
        <fieldset className="flex flex-wrap gap-3 text-xs">
          <legend className="mb-1 text-xs font-medium text-muted-foreground">
            {t`Watched fields (none checked: all)`}
          </legend>
          {props.columns.map((column) => (
            <label key={column.name} className="flex items-center gap-1">
              <Checkbox
                checked={draft.watch.includes(column.name)}
                onChange={(event) =>
                  change({
                    watch: event.target.checked
                      ? [...draft.watch, column.name]
                      : draft.watch.filter((value) => value !== column.name),
                  })
                }
              />
              {column.label}
            </label>
          ))}
          {draft.watch
            .filter((name) => !props.columns.some((c) => c.name === name))
            .map((name) => (
              <label key={name} className="flex items-center gap-1 text-danger">
                <Checkbox
                  checked
                  onChange={() =>
                    change({
                      watch: draft.watch.filter((kept) => kept !== name),
                    })
                  }
                />
                {t`Deleted field`}
              </label>
            ))}
        </fieldset>
      ) : null}
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">
          {t`Row condition (creations, updates, statuses, comments)`}
        </span>
        {hook?.filterBroken ? (
          <p className="text-xs text-danger">
            {t`What named that field was taken out of the condition: set it again before saving, or every row is sent.`}
          </p>
        ) : null}
        <FilterBuilder
          group={draft.filter}
          columns={props.columns}
          people={props.people}
          onChange={(filter) => change({ filter })}
        />
      </div>
      <label className="flex items-center gap-2 text-xs">
        <Checkbox
          checked={draft.includeValues}
          onChange={(event) => change({ includeValues: event.target.checked })}
        />
        {t`Include the row's values and what a comment says, read with your access`}
      </label>
      {hook?.hasHeaders ? (
        <label className="flex items-center gap-2 text-xs">
          <Checkbox
            checked={draft.keepHeaders}
            onChange={(event) => change({ keepHeaders: event.target.checked })}
          />
          {t`Keep the HTTP headers it has`}
        </label>
      ) : null}
      {draft.kind === "http" && !draft.keepHeaders ? (
        <WebhookHeaders
          lines={draft.headers}
          fieldId={headerId}
          invalid={needs.invalid}
          onChange={(headers) => change({ headers })}
        />
      ) : null}
      {props.onRenew ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{t`Its calls are signed with a secret, shown once.`}</span>
          <Button size="xs" variant="outline" onClick={props.onRenew}>
            {t`New secret`}
          </Button>
        </div>
      ) : null}
      <Refusal
        text={targetSaid === null ? (needs.said ?? refusal.text) : null}
        className="mt-0"
      />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {hook ? null : <Plus className="h-4 w-4" aria-hidden />}
          {hook ? t`Save` : t`Add webhook`}
        </Button>
        <Button size="sm" variant="ghost" onClick={props.onCancel}>
          {t`Cancel`}
        </Button>
      </div>
    </form>
  );
}

/** Webhooks of one table: list, switch, test, log, creation and change. */
export function WebhooksPanel(props: {
  baseId: string;
  tableId: string;
  columns: readonly CatalogColumn[];
  people: People;
}) {
  const { t } = useLingui();
  const when = useWhen();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const eventLabel = useEventLabel();
  const hooks = useQuery(
    api.catalog.webhooks.queryOptions({ tableId: props.tableId }),
  );
  // Those that name a field hidden from the reader: counted, never shown.
  const withheld = hooks.data?.withheld ?? 0;
  // A secret just made, under the webhook it signs for, or, for a new one,
  // where its form was.
  const [made, setMade] = useState<{ secret: string; hook: string | null }>();
  const [renewing, setRenewing] = useState<{ id: string; label: string }>();
  const [stopping, setStopping] = useState<{ id: string; label: string }>();
  const [journal, setJournal] = useState<{
    hook: string;
    failed: boolean;
  } | null>(null);
  const [adding, setAdding] = useState(false);
  const [openEarlier, setOpenEarlier] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // The webhook about to be deleted, once its deletion is confirmed.
  const [removing, setRemoving] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const labels = useMemo(
    () => new Map(props.columns.map((column) => [column.name, column.label])),
    [props.columns],
  );
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.webhooks.queryKey({ tableId: props.tableId }),
    });
  const { run: act } = useAct(refresh);
  /** What a test that arrived says: a webhook that finds no row tells of none. */
  const testSent = (result: { status: number | null; withRow: boolean }) => {
    const status = result.status ?? "—";
    return result.withRow
      ? t`Test sent (${status}), about the first row this webhook tells of`
      : t`Test sent (${status}), about no row: this webhook finds none to tell of`;
  };
  return (
    <div className="flex flex-col gap-2">
      {hooks.isError && !hooks.data ? (
        <LoadFailed error={hooks.error} part />
      ) : null}
      {hooks.isLoading ? (
        <Loading>
          <SkeletonRows rows={2} />
        </Loading>
      ) : null}
      {hooks.data &&
      hooks.data.webhooks.length === 0 &&
      hooks.data.withheld === 0 ? (
        <p className="text-sm text-muted-foreground">{t`No webhook yet.`}</p>
      ) : null}
      {withheld > 0 ? (
        <p className="text-sm text-muted-foreground">
          {plural(withheld, {
            one: "# webhook names fields you do not see: someone who sees them manages it.",
            other:
              "# webhooks name fields you do not see: someone who sees them manages them.",
          })}
        </p>
      ) : null}
      <ul className="divide-y divide-border text-sm">
        {(hooks.data?.webhooks ?? []).map((hook) => (
          <li key={hook.id} className="flex flex-col gap-1 py-2">
            <div className="flex items-center gap-2 max-md:flex-wrap">
              <span className="flex min-w-0 flex-1 items-center gap-2 max-md:basis-full">
                <span className="rounded bg-muted px-1.5 text-xs">
                  {hook.kind === "smtp" ? t`Email` : "HTTPS"}
                </span>
                <span className="min-w-0 truncate">
                  {hook.name ? (
                    <strong className="mr-1">{hook.name}</strong>
                  ) : null}
                  <span className="text-muted-foreground">{hook.target}</span>
                </span>
              </span>
              {hooks.data?.earlier ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    setOpenEarlier(openEarlier === hook.id ? null : hook.id)
                  }
                >
                  {t`Earlier`}
                </Button>
              ) : null}
              <label className="flex items-center gap-1 text-xs">
                <Checkbox
                  checked={hook.active}
                  onChange={(event) =>
                    void act(() =>
                      trpc.catalog.updateWebhook.mutate({
                        webhookId: hook.id,
                        active: event.target.checked,
                      }),
                    )
                  }
                />
                {t({ message: "Active", context: "webhook" })}
              </label>
              <Tooltip content={t`Send a test`}>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Send a test`}
                  onClick={async () => {
                    try {
                      const result = await trpc.catalog.testWebhook.mutate({
                        webhookId: hook.id,
                      });
                      if (result.ok) toast.success(testSent(result));
                      else
                        toast.error(
                          t`Test failed: ${{ error: result.error ? errorText(result.error) : "—" }}`,
                        );
                    } catch (cause) {
                      sayAndReport(cause, errorText);
                      // Deleted meanwhile, perhaps.
                      await refresh();
                    }
                  }}
                >
                  <Send className="h-4 w-4" aria-hidden />
                </Button>
              </Tooltip>
              <Tooltip content={t`Change`}>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Change`}
                  aria-expanded={editing === hook.id}
                  onClick={() =>
                    setEditing(editing === hook.id ? null : hook.id)
                  }
                >
                  <Pencil className="h-4 w-4" aria-hidden />
                </Button>
              </Tooltip>
              <Tooltip content={t`Delivery log`}>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Delivery log`}
                  onClick={() => setJournal({ hook: hook.id, failed: false })}
                >
                  <History className="h-4 w-4" aria-hidden />
                </Button>
              </Tooltip>
              <Tooltip content={t`Delete`}>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Delete`}
                  onClick={() =>
                    setRemoving({
                      id: hook.id,
                      label: hook.name || hook.target,
                    })
                  }
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </Tooltip>
            </div>
            <p className="text-xs text-muted-foreground">
              {hook.events.map(eventLabel).join(", ")}
              {hook.watchColumns?.length
                ? ` · ${t`when changed: ${{
                    fields: hook.watchColumns
                      .map((name) => labels.get(name) ?? t`Deleted field`)
                      .join(", "),
                  }}`}`
                : ""}
              {hook.filter ? ` · ${t`with a condition`}` : ""}
              {hook.hasHeaders ? ` · ${t`custom headers`}` : ""}
              {!hook.includeValues ? ` · ${t`without values`}` : ""}
              {hook.createdBy
                ? ` · ${t`created by ${{ name: hook.createdBy }}`}`
                : ""}
            </p>
            {hook.authorGone ? (
              <p className="text-xs text-danger">
                {t`Whoever made it no longer has the rights it needs: it sends no row. Change it, or save it as it is: it sends what you read.`}
              </p>
            ) : null}
            {hook.filterBroken ? (
              <p className="text-xs text-danger">
                {t`Its condition names a field that was deleted or changed: it sends nothing until it is set again.`}
              </p>
            ) : null}
            {!hook.active && hook.disabledReason ? (
              <p className="text-xs text-danger">
                {hook.disabledReason === "gone"
                  ? t`Turned off: its address says it is gone.`
                  : hook.failingSince
                    ? t`Turned off: nothing had got through since ${{ date: when.instant(hook.failingSince) }}.`
                    : t`Turned off after repeated failures.`}
              </p>
            ) : hook.failingSince ? (
              <p className="text-xs text-warning">
                {t`Nothing has got through since ${{ date: when.instant(hook.failingSince) }}: its calls wait, and are tried again.`}
              </p>
            ) : null}
            <InLine waiting={hook.waiting} />
            {hook.failed > 0 ? (
              <button
                type="button"
                className={textLink("min-h-6 self-start text-xs")}
                onClick={() => setJournal({ hook: hook.id, failed: true })}
              >
                {plural(hook.failed, {
                  one: "# delivery failed: look, and send it again",
                  other: "# deliveries failed: look, and send them again",
                })}
              </button>
            ) : null}
            {hook.formerSignsUntil ? (
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                {t`Its calls carry the signature of its former secret too, until ${{ date: when.instant(hook.formerSignsUntil) }}.`}
                <button
                  type="button"
                  className={textLink("min-h-6")}
                  onClick={() =>
                    setStopping({
                      id: hook.id,
                      label: hook.name || hook.target,
                    })
                  }
                >
                  {t`Stop it now`}
                </button>
              </p>
            ) : null}
            {made?.hook === hook.id ? (
              <SigningSecret
                secret={made.secret}
                onDone={() => setMade(undefined)}
              />
            ) : null}
            {editing === hook.id ? (
              <WebhookForm
                tableId={props.tableId}
                hook={hook}
                columns={props.columns}
                people={props.people}
                onSaved={() => {
                  setEditing(null);
                  void refresh();
                }}
                onCancel={() => {
                  setEditing(null);
                  void refresh();
                }}
                onRenew={
                  hook.kind === "http"
                    ? () =>
                        setRenewing({
                          id: hook.id,
                          label: hook.name || hook.target,
                        })
                    : undefined
                }
              />
            ) : null}
            {openEarlier === hook.id && hooks.data?.earlier ? (
              <Earlier
                kind="webhook"
                id={hook.id}
                tableId={props.tableId}
                seen={() => ({
                  name: hook.name,
                  active: hook.active,
                  events: hook.events,
                  filter: hook.filter,
                  watchColumns: hook.watchColumns,
                  includeValues: hook.includeValues,
                  target: hook.target,
                })}
                onReverted={() => void refresh()}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {made && made.hook === null ? (
        <SigningSecret secret={made.secret} onDone={() => setMade(undefined)} />
      ) : null}
      {adding ? (
        <WebhookForm
          tableId={props.tableId}
          hook={null}
          columns={props.columns}
          people={props.people}
          onSaved={(secret) => {
            setMade(secret ? { secret, hook: null } : undefined);
            setAdding(false);
            void refresh();
          }}
          onCancel={() => {
            setAdding(false);
            // It may have been made, its answer lost.
            void refresh();
          }}
        />
      ) : (
        <div>
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" aria-hidden />
            {t`New webhook`}
          </Button>
        </div>
      )}
      {journal ? (
        <DeliveriesDialog
          webhookId={journal.hook}
          failed={journal.failed}
          active={
            hooks.data?.webhooks.find(({ id }) => id === journal.hook)
              ?.active ?? false
          }
          baseId={props.baseId}
          tableId={props.tableId}
          onClose={() => {
            setJournal(null);
            void refresh();
          }}
        />
      ) : null}
      {renewing ? (
        <RenewSecret
          hook={renewing}
          onClose={() => setRenewing(undefined)}
          onMade={(secret) => {
            setMade({ secret, hook: renewing.id });
            return refresh();
          }}
        />
      ) : null}
      {stopping ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setStopping(undefined)}
          title={t`Stop the former secret of “${{ name: stopping.label }}”?`}
          description={t`Its calls are signed with the new one alone from now on: whoever still checks them with the former one refuses them.`}
          confirmLabel={t`Stop it now`}
          onConfirm={async () => {
            await trpc.catalog.stopFormerSecrets.mutate({
              webhookId: stopping.id,
            });
            await refresh();
          }}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Delete the webhook “${{ name: removing.label }}”?`}
          description={t`It stops at once, and its delivery log goes with it. A deleted webhook cannot be brought back.`}
          confirmLabel={t`Delete`}
          onConfirm={async () => {
            try {
              await trpc.catalog.deleteWebhook.mutate({
                webhookId: removing.id,
              });
            } catch (cause) {
              // Someone else has just deleted it: it is done.
              if (!refusedAs(cause, "unknown_webhook")) throw cause;
            }
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}
