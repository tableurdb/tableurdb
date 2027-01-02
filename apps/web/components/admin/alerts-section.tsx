import {
  Checkbox,
  Loading,
  notice,
  Select,
  SkeletonText,
  textLink,
} from "@tableurdb/ui";
import {
  ALERT_CHOICES,
  type AlertChoice,
  type AlertKind,
  type InstanceSettingsChange,
  sourceTrouble,
} from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC, type RouterOutputs } from "../../lib/trpc";
import { failedRead } from "../../lib/failed-read";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { SavedHere, useSaving } from "../shell/save-state";
import { BackupsSection } from "./backups-section";
import { NotificationDefaultsSection } from "./notification-defaults-section";
import { useWhen } from "../../lib/i18n";
import { sayAndReport } from "../../lib/act";

type Alert = RouterOutputs["admin"]["alerts"]["alerts"][number];

/** What an open alert says, in the reader's words. */
export function useAlertText(): (
  alert: Pick<Alert, "kind" | "detail">,
) => string {
  const { t } = useLingui();
  const { instant } = useWhen();
  const when = (value: string | number | null | undefined) =>
    typeof value === "string" ? instant(value) : null;
  const sourceText = (
    name: Alert["detail"][string] | undefined,
    code: typeof name,
  ) => {
    switch (sourceTrouble(code)) {
      case "silent":
        return t`The source ${{ name }} does not answer: its watched tables could not be read.`;
      case "host":
        return t`The host of the source ${{ name }} is not allowed: its watched tables could not be read. The operator must allow it.`;
      case "encryption":
        return t`No secure connection could be made to the source ${{ name }}: its watched tables could not be read. Check its certificate, and that it offers TLS.`;
      case "sign_in":
        return t`The source ${{ name }} refuses the sign-in: its watched tables could not be read. Check the account, its password, and the addresses it may come from.`;
      case "database":
        return t`The source ${{ name }} answers, without the database it reads: its watched tables could not be read.`;
      case "tables":
        return t`Watched tables of the source ${{ name }} could not be read: the source's page says why for each.`;
    }
  };
  return ({ kind, detail }) => {
    switch (kind) {
      case "backup_late": {
        const last = when(detail.lastGoodAt);
        return last
          ? t`No backup has succeeded for more than ${{ hours: detail.hours }} hours. The last that did: ${{ last }}.`
          : t`No backup has succeeded yet.`;
      }
      case "backup_failed":
        return t`The last backup failed, on ${{ when: when(detail.failedAt) ?? "" }}.`;
      case "storage_full":
        return t`The volume the files are on is ${{ percent: detail.percent }}% full.`;
      case "certificate_expiring":
        return t`The instance's certificate expires on ${{ when: when(detail.expiresAt) ?? "" }}.`;
      case "source_unreachable":
        return sourceText(detail.name, detail.code);
      case "failures":
        return plural(Number(detail.count ?? 0), {
          one: "# job, delivery, or automation run failed in the last 24 hours.",
          other:
            "# jobs, deliveries, and automation runs failed in the last 24 hours.",
        });
      case "indexes_waiting":
        return plural(Number(detail.count ?? 0), {
          one: "# index of a sorted view waits for the tables' owner: until then, that view of a large table is sorted without it. Run tableurdb database indexes as that role (under Compose: docker compose run --rm indexes).",
          other:
            "# indexes of sorted views wait for the tables' owner: until then, those views of large tables are sorted without them. Run tableurdb database indexes as that role (under Compose: docker compose run --rm indexes).",
        });
    }
  };
}

/**
 * The alerts open now, what administrators are told about (ROADMAP #25),
 * and the instance's backups. A scheduled task keeps the alerts in step:
 * this page reads them.
 */
export function AlertsSection() {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const alertText = useAlertText();
  const state = useQuery({
    ...api.admin.alerts.queryOptions(),
    refetchInterval: 60_000,
  });
  const settings = useQuery(api.admin.settings.queryOptions());
  const choices = useQuery(api.admin.alertChoices.get.queryOptions());
  const spared = new Set<AlertChoice>(choices.data?.spared ?? []);
  const when = useWhen().instant;
  const saving = useSaving();
  const save = (patch: InstanceSettingsChange) =>
    saving.save("alerts", async () => {
      await trpc.admin.updateSettings.mutate(patch);
      await queryClient.invalidateQueries({
        queryKey: api.admin.settings.queryKey(),
      });
    });
  /**
   * The asker's own choice: told of a kind, or spared it. The box follows
   * the click at once, and the server's answer after it.
   */
  const tell = async (kind: AlertChoice, receive: boolean) => {
    // The key the list is kept under, whole: a part of it matches for a
    // reload, not for a write.
    const key = api.admin.alertChoices.get.queryOptions().queryKey;
    queryClient.setQueryData(key, (known) =>
      known
        ? {
            spared: receive
              ? known.spared.filter((item) => item !== kind)
              : [...known.spared, kind],
          }
        : known,
    );
    try {
      await trpc.admin.alertChoices.set.mutate({ kind, receive });
    } catch (error) {
      sayAndReport(error, errorText);
    } finally {
      await queryClient.invalidateQueries({ queryKey: key });
    }
  };
  const kinds: Record<AlertKind, string> = {
    backup_late: t`Backup late`,
    backup_failed: t`Backup failed`,
    storage_full: t`Storage nearly full`,
    certificate_expiring: t`Certificate close to expiry`,
    source_unreachable: t`A source cannot be read`,
    failures: t`Failures piling up`,
    indexes_waiting: t`Indexes waiting for the tables' owner`,
  };
  /** A threshold chosen in a list, whose first choice turns the alert off. */
  const threshold = (
    key:
      | "alertBackupHours"
      | "alertStoragePercent"
      | "alertCertificateDays"
      | "alertFailures",
    label: string,
    choices: ReadonlyArray<[value: number, text: string]>,
  ) => {
    const value = settings.data?.[key] ?? 0;
    return (
      <li className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={`alert-${key}`}>{label}</label>
        <Select
          id={`alert-${key}`}
          className="w-44"
          value={value}
          onChange={(event) => void save({ [key]: Number(event.target.value) })}
        >
          <option value={0}>{t`Never`}</option>
          {choices.map(([choice, text]) => (
            <option key={choice} value={choice}>
              {text}
            </option>
          ))}
          {value !== 0 && !choices.some(([choice]) => choice === value) ? (
            <option value={value}>{String(value)}</option>
          ) : null}
        </Select>
      </li>
    );
  };
  const failed = failedRead([state]);
  if (failed && !failed.kept) {
    return <LoadFailed error={failed.error} />;
  }
  const alerts = state.data?.alerts ?? [];
  return (
    <>
      <RuledSection
        status={<SavedHere saving={saving} at="alerts" />}
        title={t`Alerts`}
        description={t`What administrators are told about: here, on the first page of Administration, and by email when it is set up, once a day at most while an alert stays open. An alert closes by itself once its cause is gone.`}
        className="text-sm"
      >
        {state.isLoading ? (
          <Loading>
            <SkeletonText />
          </Loading>
        ) : null}
        {failed ? <LoadFailed error={failed.error} part /> : null}
        {state.data && alerts.length === 0 ? (
          <p className="text-muted-foreground">{t`No alert is open.`}</p>
        ) : null}
        {alerts.length > 0 ? (
          <ul className="flex flex-col gap-1.5">
            {alerts.map((alert) => (
              <li key={alert.id} className={notice()}>
                <span className="font-medium">{kinds[alert.kind]}</span>
                <span className="block">{alertText(alert)}</span>
                <span className="block text-xs text-muted-foreground">
                  {t`Open since ${{ when: when(alert.openedAt) }}`}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        {settings.data ? (
          <ul className="mt-2 flex flex-col gap-2">
            {threshold("alertBackupHours", t`No backup has succeeded for`, [
              [12, t`12 hours`],
              [24, t`24 hours`],
              [36, t`36 hours`],
              [72, t`3 days`],
              [168, t`7 days`],
            ])}
            {threshold(
              "alertStoragePercent",
              t`The volume the files are on is full at`,
              [
                [70, "70%"],
                [80, "80%"],
                [90, "90%"],
                [95, "95%"],
              ],
            )}
            {threshold(
              "alertCertificateDays",
              t`The certificate expires within`,
              [
                [7, t`7 days`],
                [14, t`14 days`],
                [30, t`30 days`],
              ],
            )}
            {threshold(
              "alertFailures",
              t`Jobs, webhooks, and automations failed in 24 hours`,
              [
                [10, t`10 times`],
                [50, t`50 times`],
                [200, t`200 times`],
              ],
            )}
            <li>
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={settings.data.alertSources}
                  onChange={(event) =>
                    void save({ alertSources: event.target.checked })
                  }
                />
                {t`A source's watched tables cannot be read`}
              </label>
            </li>
          </ul>
        ) : null}
        {choices.data ? (
          <fieldset className="mt-3 flex flex-col gap-1.5">
            <legend className="font-medium">{t`Tell me about`}</legend>
            <p className="text-xs text-muted-foreground">
              {t`Your own choice, by email and in your notifications: the other administrators keep theirs, and every alert still shows here.`}
            </p>
            {ALERT_CHOICES.map((kind) => (
              <label key={kind} className="flex items-center gap-2">
                <Checkbox
                  checked={!spared.has(kind)}
                  onChange={(event) => void tell(kind, event.target.checked)}
                />
                {kinds[kind]}
              </label>
            ))}
            <p className="text-xs text-muted-foreground">
              {t`An account that locks: whether you hear of it, and how, is one of your notification preferences.`}{" "}
              <Link to="/settings" className={textLink()}>
                {t`Open your preferences`}
              </Link>
            </p>
          </fieldset>
        ) : null}
      </RuledSection>

      <NotificationDefaultsSection />

      <BackupsSection />
    </>
  );
}
