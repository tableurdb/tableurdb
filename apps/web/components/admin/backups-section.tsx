import { Button, Input, Loading, Select, SkeletonText } from "@tableurdb/ui";
import {
  type BackupFailure,
  type BackupSchedule,
  type InstanceSettings,
  type InstanceSettingsPatch,
  isAgeRecipient,
} from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, XCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import { intlLocale } from "../../lib/format";
import { useFormatBytes } from "../../lib/format-bytes";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { SavedHere, useSaving } from "../shell/save-state";

type Service = RouterOutputs["admin"]["backups"]["service"];
type Run = RouterOutputs["admin"]["backups"]["runs"][number];

/** What a first schedule starts from: the middle of the reader's night. */
const FIRST_HOUR = "02:00";

function useWhen(): (iso: string) => string {
  const { i18n } = useLingui();
  return (iso) =>
    new Date(iso).toLocaleString(intlLocale(i18n.locale), {
      dateStyle: "medium",
      timeStyle: "short",
    });
}

/**
 * The instance's backups: the ones it makes by itself through the backup
 * service (ADR 0197), and the last ones reported, whoever made them.
 */
export function BackupsSection() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const state = useQuery({
    ...api.admin.backups.queryOptions(),
    // Close to it while one is being made, then as the rest of the page.
    refetchInterval: (query) =>
      query.state.data?.service.asked || query.state.data?.service.runningSince
        ? 3_000
        : 60_000,
  });
  const settings = useQuery(api.admin.settings.queryOptions());
  const saving = useSaving();
  const refresh = () =>
    Promise.all(
      [api.admin.backups, api.admin.settings].map((procedure) =>
        queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
      ),
    );
  const save = (patch: InstanceSettingsPatch) =>
    saving.save("backups", async () => {
      await trpc.admin.updateSettings.mutate(patch);
      await refresh();
    });
  const service = state.data?.service;
  const busy =
    service !== undefined && (service.asked || service.runningSince !== null);
  return (
    <RuledSection
      status={<SavedHere saving={saving} at="backups" />}
      title={t`Backups`}
      description={t`The database, the files and the certificates, kept together. The encryption key of the instance is not in them: keep it apart, a backup's secrets stay sealed without it.`}
      className="text-sm"
    >
      {state.isLoading ? (
        <Loading>
          <SkeletonText />
        </Loading>
      ) : null}
      {state.isError ? <LoadFailed error={state.error} part /> : null}
      {service ? <ServiceLine service={service} /> : null}
      {service?.known && settings.data ? (
        <BackupChoices
          settings={settings.data}
          service={service}
          onSave={(patch) => void save(patch)}
        />
      ) : null}
      {service?.known ? (
        <div>
          <Button
            variant="outline"
            size="sm"
            disabled={!service.up || busy}
            onClick={() =>
              void saving.save("backups", async () => {
                await trpc.admin.backUpNow.mutate();
                await refresh();
              })
            }
          >
            {busy ? t`Backing up…` : t`Back up now`}
          </Button>
        </div>
      ) : null}
      {state.data ? <BackupRuns runs={state.data.runs} /> : null}
    </RuledSection>
  );
}

/** Whether backups are being made, and what keeps them from it. */
function ServiceLine({ service }: { service: Service }) {
  const { t } = useLingui();
  const when = useWhen();
  const formatBytes = useFormatBytes();
  if (!service.known) {
    return (
      <p className="text-muted-foreground">
        {t`No backup service runs beside this instance, so it makes no backup by itself. The operations guide says how to run one, and how a backup made by other means reports itself here.`}
      </p>
    );
  }
  if (!service.up) {
    return (
      <p role="status" className="text-danger">
        {t`The backup service has not answered since ${{ when: service.seenAt ? when(service.seenAt) : "" }}. No backup is made until it runs again.`}
      </p>
    );
  }
  const troubles = {
    folder: t`The folder backups go to cannot be written. The operations guide says who must own it.`,
    sign_in: t`The backup service has no password to read the database with. Start the whole stack again: it is made at the start.`,
  };
  return (
    <div role="status" className="flex flex-col gap-1">
      {service.trouble ? (
        <p className="text-danger">{troubles[service.trouble]}</p>
      ) : null}
      <p>
        {service.runningSince
          ? t`A backup is being made, since ${{ when: when(service.runningSince) }}.`
          : service.nextAt
            ? t`Next backup: ${{ when: when(service.nextAt) }}.`
            : t`No backup is scheduled.`}
      </p>
      {service.freeBytes === null ? null : (
        <p className="text-xs text-muted-foreground">
          {t`${{ size: formatBytes(service.freeBytes) }} free where they are kept.`}
        </p>
      )}
      {service.filesElsewhere ? (
        <p className="text-warning">
          {t`The files of this instance are in an object store outside its stack: its backups do not hold them. Keep that bucket by its service's own means.`}
        </p>
      ) : null}
    </div>
  );
}

/** When they are made, how long they are kept, and for whom they are sealed. */
function BackupChoices({
  settings,
  service,
  onSave,
}: {
  settings: Pick<
    InstanceSettings,
    "backupSchedule" | "backupKeepDays" | "backupRecipient"
  >;
  service: Service;
  onSave: (patch: InstanceSettingsPatch) => void;
}) {
  const { t, i18n } = useLingui();
  const schedule = settings.backupSchedule;
  const change = (part: Partial<BackupSchedule>) => {
    onSave({
      backupSchedule: {
        every: "day",
        at: FIRST_HOUR,
        weekday: 0,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...schedule,
        ...part,
      },
    });
  };
  // The 4th of January 1970 was a Sunday, day 0.
  const days = Array.from({ length: 7 }, (_, day) =>
    new Date(Date.UTC(1970, 0, 4 + day)).toLocaleDateString(
      intlLocale(i18n.locale),
      { weekday: "long", timeZone: "UTC" },
    ),
  );
  const keep: Array<[days: number, text: string]> = [
    [7, t`7 days`],
    [30, t`30 days`],
    [90, t`90 days`],
    [365, t`A year`],
    [0, t`Always`],
  ];
  const kept = service.fixedKeepDays ?? settings.backupKeepDays;
  if (!keep.some(([choice]) => choice === kept)) {
    keep.unshift([kept, t`${{ days: kept }} days`]);
  }
  return (
    <ul className="flex flex-col gap-2">
      <Choice label={t`Back up`} htmlFor="backups-every">
        <Select
          id="backups-every"
          className="w-44"
          value={schedule?.every ?? "never"}
          onChange={(event) => {
            const every = event.target.value;
            if (every === "day" || every === "week") change({ every });
            else onSave({ backupSchedule: null });
          }}
        >
          <option value="never">{t`Only when asked`}</option>
          <option value="day">{t`Every day`}</option>
          <option value="week">{t`Every week`}</option>
        </Select>
      </Choice>
      {schedule?.every === "week" ? (
        <Choice label={t`Day`} htmlFor="backups-weekday">
          <Select
            id="backups-weekday"
            className="w-44"
            value={schedule.weekday}
            onChange={(event) =>
              change({ weekday: Number(event.target.value) })
            }
          >
            {days.map((day, index) => (
              <option key={day} value={index}>
                {day}
              </option>
            ))}
          </Select>
        </Choice>
      ) : null}
      {schedule ? (
        <Choice label={t`Time`} htmlFor="backups-at" hint={schedule.timeZone}>
          <Input
            key={schedule.at}
            id="backups-at"
            type="time"
            required
            className="w-44"
            defaultValue={schedule.at}
            onBlur={(event) => {
              const at = event.target.value;
              if (at && at !== schedule.at) change({ at });
            }}
          />
        </Choice>
      ) : null}
      <Choice
        label={t`Keep each one for`}
        htmlFor="backups-keep"
        hint={
          service.fixedKeepDays === null
            ? undefined
            : t`Set by the operator, in BACKUP_KEEP_DAYS.`
        }
      >
        <Select
          id="backups-keep"
          className="w-44"
          disabled={service.fixedKeepDays !== null}
          value={kept}
          onChange={(event) =>
            onSave({ backupKeepDays: Number(event.target.value) })
          }
        >
          {keep.map(([choice, text]) => (
            <option key={choice} value={choice}>
              {text}
            </option>
          ))}
        </Select>
      </Choice>
      <RecipientChoice
        key={settings.backupRecipient ?? ""}
        recipient={settings.backupRecipient}
        fixed={service.fixedRecipient}
        onSave={onSave}
      />
    </ul>
  );
}

function Choice(props: {
  label: string;
  htmlFor: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2">
      <label htmlFor={props.htmlFor}>
        {props.label}
        {props.hint ? (
          <span className="block text-xs text-muted-foreground">
            {props.hint}
          </span>
        ) : null}
      </label>
      {props.children}
    </li>
  );
}

/** The public key backups are encrypted to, its sum checked as it is typed. */
function RecipientChoice({
  recipient,
  fixed,
  onSave,
}: {
  recipient: string | null;
  fixed: string | null;
  onSave: (patch: InstanceSettingsPatch) => void;
}) {
  const { t } = useLingui();
  const [typed, setTyped] = useState(recipient ?? "");
  const value = typed.trim();
  const wrong = value !== "" && !isAgeRecipient(value);
  const changed = fixed === null && value !== (recipient ?? "");
  const leave = useLeaveGuard(changed);
  return (
    <li>
      <form
        className="flex flex-col gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (!wrong) onSave({ backupRecipient: value || null });
        }}
      >
        {leave.guard}
        <label htmlFor="backups-key">{t`Encrypt them to this age key`}</label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="backups-key"
            className="min-w-0 flex-1 font-mono text-xs"
            placeholder="age1…"
            autoComplete="off"
            spellCheck={false}
            disabled={fixed !== null}
            aria-invalid={wrong}
            aria-describedby="backups-hint"
            value={fixed ?? typed}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
          />
          <Button type="submit" variant="outline" disabled={wrong || !changed}>
            {t`Save`}
          </Button>
        </div>
        <p
          id="backups-hint"
          className={
            wrong ? "text-xs text-danger" : "text-xs text-muted-foreground"
          }
        >
          {fixed !== null
            ? t`Set by the operator, in BACKUP_AGE_RECIPIENT.`
            : wrong
              ? t`This is not a whole age public key: one starts with age1, and a character is missing, added or changed.`
              : t`The public key age-keygen prints. Keep the private one away from this server: without it, nobody reads these backups back. Empty, they are not encrypted.`}
        </p>
      </form>
    </li>
  );
}

function BackupRuns({ runs }: { runs: readonly Run[] }) {
  const { t } = useLingui();
  const when = useWhen();
  const formatBytes = useFormatBytes();
  const failures: Record<BackupFailure, string> = {
    folder: t`The folder backups go to could not be written.`,
    room: t`Too little room was left where backups are kept.`,
    database: t`The database could not be read to its end: the backup service's log says why.`,
    files: t`The files could not be read to their end: the backup service's log says why.`,
    interrupted: t`The backup service stopped before its end.`,
    other: t`The backup service's log says why.`,
  };
  const origins: Record<Run["origin"], string | null> = {
    script: t`reported`,
    schedule: t`scheduled`,
    person: t`asked for`,
  };
  if (runs.length === 0) {
    return <p className="text-muted-foreground">{t`No backup yet.`}</p>;
  }
  return (
    <ul
      aria-label={t`Last backups`}
      className="divide-y divide-border rounded-sm border border-border"
    >
      {runs.map((run) => (
        <li
          key={run.id}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
        >
          {run.succeeded ? (
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-primary"
              aria-hidden
            />
          ) : (
            <XCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden />
          )}
          <span className="min-w-0 flex-1">
            {run.succeeded ? t`Succeeded` : t`Failed`} · {when(run.finishedAt)}
            {run.failure ? (
              <span className="block text-xs text-danger">
                {failures[run.failure]}
              </span>
            ) : null}
            <span className="block truncate font-mono text-xs text-muted-foreground">
              {run.name}
            </span>
          </span>
          <span className="text-xs text-muted-foreground">
            {[
              run.bytes === null ? null : formatBytes(run.bytes),
              run.encrypted ? t`encrypted` : null,
              origins[run.origin],
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </li>
      ))}
    </ul>
  );
}
