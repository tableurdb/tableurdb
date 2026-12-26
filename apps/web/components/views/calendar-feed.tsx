import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  Input,
  Loading,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Copy } from "lucide-react";
import { useState } from "react";
import { useCopy } from "../../lib/clipboard";
import { trpc, useTRPC } from "../../lib/trpc";
import { formatInstant } from "../../lib/format";
import { ConfirmDialog, Refusal, useRefusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";

/**
 * A private iCal address of a calendar view, for the person: a calendar
 * application subscribes to it. Its token shows once; renewing it stops
 * the old address, revoking stops it for good.
 */
export function CalendarFeedButton({ viewId }: { viewId: string }) {
  const { t, i18n } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const refusal = useRefusal();
  const copy = useCopy();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** What would cut the address calendars read: asked first. */
  const [asking, setAsking] = useState<"renew" | "revoke" | null>(null);
  const feed = useQuery({
    ...api.catalog.calendarFeed.queryOptions({ viewId }),
    enabled: open,
  });
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.calendarFeed.queryKey({ viewId }),
    });
  async function run(action: () => Promise<void>) {
    refusal.clear();
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (cause) {
      refusal.say(cause);
    } finally {
      setBusy(false);
    }
  }
  async function renew() {
    const created = await trpc.catalog.renewCalendarFeed.mutate({ viewId });
    setUrl(created.url);
  }
  async function revoke() {
    await trpc.catalog.revokeCalendarFeed.mutate({ viewId });
    setUrl(null);
  }
  const current = feed.data?.feed;
  const when = (date: Date | string | null | undefined) =>
    date ? formatInstant(date, i18n.locale) : "";
  return (
    <>
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        <CalendarPlus className="h-3.5 w-3.5" aria-hidden />
        <span className="max-md:sr-only">{t`Subscribe`}</span>
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setUrl(null);
            refusal.clear();
          }
        }}
      >
        <DialogContent
          title={t`Subscribe to this calendar`}
          description={t`A private address for your calendar application (Outlook, Google Calendar, Apple Calendar…). It shows what you can read of this view, from six months back to two years ahead. Keep it to yourself: whoever has it reads these rows.`}
        >
          <div className="flex flex-col gap-3 p-4 text-sm">
            {url ? (
              <>
                <p>{t`Copy this address now: it will not be shown again.`}</p>
                <div className="flex gap-2">
                  <Input
                    readOnly
                    aria-label={t`Calendar address`}
                    value={url}
                    onFocus={(event) => event.target.select()}
                  />
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label={t`Copy the address`}
                    onClick={() => copy(url, t`Address copied`)}
                  >
                    <Copy className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              </>
            ) : current ? (
              <p>
                {t`You have had an address since ${{ date: when(current.createdAt) }}.`}{" "}
                {current.lastUsedAt
                  ? t`Last read on ${{ date: when(current.lastUsedAt) }}.`
                  : t`It has not been read yet.`}
              </p>
            ) : feed.isError && !feed.data ? (
              <LoadFailed error={feed.error} part />
            ) : feed.isSuccess ? (
              <p>{t`You have no address for this view yet.`}</p>
            ) : (
              <Loading>
                <p className="text-sm text-muted-foreground">{t`Loading`}</p>
              </Loading>
            )}
          </div>
          <Refusal text={refusal.text} className="mx-4 mt-0" />
          <DialogFooter>
            {current ? (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => setAsking("revoke")}
              >
                {t`Revoke the calendar address`}
              </Button>
            ) : null}
            <Button
              variant={current ? "outline" : "default"}
              disabled={busy}
              onClick={() => {
                if (current) setAsking("renew");
                else void run(renew);
              }}
            >
              {current ? t`New address` : t`Create the address`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={asking !== null}
        danger
        onOpenChange={(next) => !next && setAsking(null)}
        title={
          asking === "renew"
            ? t`Replace this calendar address?`
            : t`Revoke this calendar address?`
        }
        description={t`The address given to your calendar application stops at once, and the calendars subscribed to it are no longer updated.`}
        confirmLabel={
          asking === "renew" ? t`New address` : t`Revoke the calendar address`
        }
        onConfirm={async () => {
          if (asking === "renew") await renew();
          else await revoke();
          await refresh();
        }}
      />
    </>
  );
}
