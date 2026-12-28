import {
  MAX_AUTOMATIC_POINTS,
  MAX_RESTORE_POINTS,
  type RestorePoint,
  type RestoreSchedule,
} from "@tableurdb/core";
import {
  Button,
  Input,
  Label,
  Loading,
  Select,
  SkeletonRows,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArchiveArrowDown, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { formatDate } from "../../lib/format";
import { useFormatBytes } from "../../lib/format-bytes";
import { useLocale } from "../../lib/i18n";
import { useTrackJob } from "../../lib/jobs";
import { useLastChoice } from "../../lib/use-last-choice";
import { useSnapshotGaps } from "../../lib/snapshot-report";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { ConfirmDialog } from "../shell/dialogs";
import { RuledSection } from "../shell/notebook-page";
import { useInvalidateCatalog } from "../shell/sidebar";
import { LoadFailed } from "../shell/load-failed";
import { SavedHere, useSaving } from "../shell/save-state";
import { Choice, ScheduleChoices } from "../shell/schedule-choices";
import { sayAndReport } from "../../lib/act";

type Schedule = RouterOutputs["catalog"]["restorePoints"]["schedule"];

/** How many of its own a base keeps at first: a week of nights. */
const FIRST_KEEP = 7;

/**
 * A base's restore points (ADR 0077): the whole base kept on the instance
 * for a time, read back as a new base beside it when something went wrong.
 */
export function RestorePoints({
  baseId,
  hasTables,
  restores,
}: {
  baseId: string;
  hasTables: boolean;
  /** Whether its rows may come back in a new base: an export. */
  restores: boolean;
}) {
  const { t } = useLingui();
  const formatBytes = useFormatBytes();
  const { locale } = useLocale();
  const errorText = useErrorText();
  const snapshotGaps = useSnapshotGaps();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const invalidate = useInvalidateCatalog();
  const navigate = useNavigate();
  const track = useTrackJob();
  const listed = useQuery({
    ...api.catalog.restorePoints.queryOptions({ baseId }),
    refetchInterval: (query) =>
      query.state.data?.schedule?.running ? 5_000 : false,
  });
  const saving = useSaving();
  const [note, setNote] = useState("");
  const [making, setMaking] = useState(false);
  const [removing, setRemoving] = useState<RestorePoint | null>(null);
  const points = listed.data?.points ?? [];
  const full =
    points.filter((point) => !point.automatic).length >= MAX_RESTORE_POINTS;
  const when = (point: RestorePoint) =>
    formatDate(point.createdAt, locale, undefined, true);

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.catalog.restorePoints.queryKey({ baseId }),
    });

  const plan = (schedule: RestoreSchedule | null) =>
    saving.save("schedule", async () => {
      await trpc.catalog.setRestoreSchedule.mutate({ baseId, schedule });
      await refresh();
    });

  async function make() {
    setMaking(true);
    try {
      const { jobId } = await trpc.catalog.makeRestorePoint.mutate({
        baseId,
        note: note.trim() || undefined,
      });
      setNote("");
      await track(jobId, {
        label: t`Making a restore point…`,
        onDone: () => ({ message: t`Restore point made` }),
      });
      await refresh();
    } catch (cause) {
      sayAndReport(cause, errorText);
    } finally {
      setMaking(false);
    }
  }

  async function restore(point: RestorePoint) {
    let jobId: string;
    try {
      ({ jobId } = await trpc.catalog.restoreBase.mutate({
        restorePointId: point.id,
      }));
    } catch (cause) {
      sayAndReport(cause, errorText);
      return;
    }
    await track(jobId, {
      label: t`Restoring the base as it was on ${{ date: when(point) }}…`,
      onDone: (job) => {
        void invalidate();
        const restored = job.result?.baseId;
        const gaps = snapshotGaps(job.result);
        if (gaps.length > 0) toast.warning(gaps.join(" · "));
        return {
          message: t`Base restored, beside this one`,
          action:
            typeof restored === "string"
              ? {
                  label: t`Open`,
                  onClick: () =>
                    void navigate({
                      to: "/b/$baseId",
                      params: { baseId: restored },
                    }),
                }
              : undefined,
        };
      },
    });
  }

  return (
    <RuledSection
      status={<SavedHere saving={saving} at="schedule" />}
      title={t`Restore points`}
      description={
        listed.data
          ? t`The base as it is now, its rows with their dates, authors, and statuses, its files, views, dashboards, status circuits, and members, kept on this instance for ${{ days: listed.data.keepDays }} days. Restoring one makes a new base beside this one: this base is not changed. A signed row comes back without its signature, and stays as closed to changes as it was.`
          : undefined
      }
    >
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void make();
        }}
      >
        <div className="flex min-w-60 flex-1 flex-col gap-1">
          <Label htmlFor="restore-point-note">{t`Note (optional)`}</Label>
          <Input
            id="restore-point-note"
            maxLength={200}
            value={note}
            placeholder={t`Before the yearly import`}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={making || full || !hasTables}
        >
          <ArchiveArrowDown className="h-4 w-4" aria-hidden />
          {t`Make a restore point`}
        </Button>
      </form>
      {!hasTables ? (
        <p className="text-sm text-muted-foreground">
          {t`Add at least one table before making a restore point.`}
        </p>
      ) : full ? (
        <p className="text-sm text-muted-foreground">
          {t`A base keeps ${{ count: MAX_RESTORE_POINTS }} restore points at most: delete one to make another.`}
        </p>
      ) : null}
      {listed.data && (hasTables || listed.data.schedule) ? (
        <ByItself schedule={listed.data.schedule} onSave={plan} />
      ) : null}
      {listed.isLoading ? (
        <Loading>
          <SkeletonRows />
        </Loading>
      ) : null}
      {listed.isError && !listed.data ? (
        <LoadFailed error={listed.error} part />
      ) : null}
      {listed.data && points.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t`No restore point yet.`}
        </p>
      ) : null}
      {points.length > 0 ? (
        <ul className="divide-y divide-border">
          {points.map((point) => (
            <li
              key={point.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm"
            >
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate font-medium">
                  {when(point)}
                  {point.note ? ` · ${point.note}` : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {[
                    point.automatic ? t`Made by itself` : point.createdBy?.name,
                    plural(point.rows, { one: "# row", other: "# rows" }),
                    formatBytes(point.size),
                    t`kept until ${{ date: formatDate(point.expiresAt, locale) }}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              {restores ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void restore(point)}
                >
                  {t`Restore as a new base`}
                </Button>
              ) : null}
              <Button
                size="icon"
                variant="ghost"
                aria-label={t`Delete the restore point of ${{ date: when(point) }}`}
                onClick={() => setRemoving(point)}
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t`Delete this restore point?`}
        description={
          removing
            ? t`The base as it was on ${{ date: when(removing) }} can no longer be restored. The base itself is not changed.`
            : ""
        }
        confirmLabel={t`Delete`}
        danger
        onConfirm={async () => {
          if (!removing) return;
          await trpc.catalog.deleteRestorePoint.mutate({
            restorePointId: removing.id,
          });
          await refresh();
        }}
      />
    </RuledSection>
  );
}

/** When the base makes a point by itself (ADR 0263), and how the last went. */
function ByItself({
  schedule,
  onSave,
}: {
  schedule: Schedule;
  onSave: (schedule: RestoreSchedule | null) => Promise<unknown>;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const errorText = useErrorText();
  const when = (at: string) => formatDate(at, locale, undefined, true);
  const [chosen, choose] = useLastChoice<RestoreSchedule | null>(
    schedule && {
      every: schedule.every,
      at: schedule.at,
      weekday: schedule.weekday,
      timeZone: schedule.timeZone,
      keep: schedule.keep,
    },
    onSave,
  );
  const last = schedule?.last;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <ul className="flex flex-col gap-2">
        <ScheduleChoices
          id="restore-points-every"
          label={t`Make one by itself`}
          schedule={chosen}
          onChange={(next) =>
            choose(next && { ...next, keep: chosen?.keep ?? FIRST_KEEP })
          }
        />
        {chosen ? (
          <Choice
            label={t`Keep the last`}
            htmlFor="restore-points-keep"
            hint={t`Those made by hand are kept beside them.`}
          >
            <Select
              id="restore-points-keep"
              className="w-44"
              value={chosen.keep}
              onChange={(event) =>
                choose({ ...chosen, keep: Number(event.target.value) })
              }
            >
              {Array.from({ length: MAX_AUTOMATIC_POINTS }, (_, index) => (
                <option key={index} value={index + 1}>
                  {index + 1}
                </option>
              ))}
            </Select>
          </Choice>
        ) : null}
      </ul>
      {chosen && schedule ? (
        <p role="status" className="text-xs text-muted-foreground">
          {schedule.running
            ? t`One is being made now.`
            : t`Next one: ${{ date: when(schedule.nextAt) }}. None is made when nothing has changed since the last.`}
          {last?.outcome === "unchanged" ? (
            <span className="block">
              {t`Nothing had changed on ${{ date: when(last.at) }}.`}
            </span>
          ) : null}
          {last?.outcome === "failed" ? (
            <span className="block text-danger">
              {t`None could be made on ${{ date: when(last.at) }}: ${{ error: errorText({ code: last.error ?? "internal_error" }) }}`}
            </span>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
