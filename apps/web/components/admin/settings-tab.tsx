import {
  Button,
  Checkbox,
  Input,
  Label,
  Loading,
  Select,
  SkeletonSections,
  SkeletonText,
  Textarea,
} from "@tableurdb/ui";
import {
  LOCALES,
  LOCALE_ENDONYMS,
  isTimeZone,
  namesChanged,
  WEEK_STARTS,
  type InstanceSettings,
  type InstanceSettingsChange,
  type Locale,
  type WeekStart,
} from "@tableurdb/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { unreadable } from "../../lib/failed-reads";
import { inTurn } from "../../lib/in-turn";
import { timeZonesWith } from "../../lib/time-zones";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { typedOver } from "../shell/leave-guard-model";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { SavedHere, useSaving } from "../shell/save-state";
import { type ListDraft, settingsChanged, typedOn } from "./settings-changed";
import { useLingui } from "@lingui/react/macro";

/** The zone of whoever sets the instance up: often the one it is for. */
const BROWSER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function SettingsTab() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const settings = useQuery(api.admin.settings.queryOptions());
  const operator = useQuery(api.admin.operatorSettings.queryOptions());
  const [banner, setBanner] = useState<string | null>(null);
  const [domains, setDomains] = useState<ListDraft | null>(null);
  const [run] = useState(inTurn);
  const [zone, setZone] = useState<string | null>(null);
  const [maintenance, setMaintenance] = useState<boolean | null>(null);
  const weekStarts: Record<WeekStart, string> = {
    monday: t`Monday`,
    sunday: t`Sunday`,
    saturday: t`Saturday`,
  };
  const saving = useSaving();
  const leave = useLeaveGuard(
    typedOver(
      [banner, settings.data?.banner],
      [domains?.text ?? null, settings.data?.signupDomains.join(", ")],
      [zone, settings.data?.defaultTimeZone],
    ),
  );
  /** Saves a change, said under the title of the section `at` names. */
  function save(at: string, patch: InstanceSettingsChange) {
    return saving.save(at, async () => {
      await trpc.admin.updateSettings.mutate(patch);
      await Promise.all(
        [api.admin.settings, api.auth.instance].map((procedure) =>
          queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
        ),
      );
    });
  }
  /** Refuses a kind of files, or takes it, whatever is said of the others. */
  const refuse = (
    kind: InstanceSettings["attachmentRefusedKinds"][number],
    refused: boolean,
  ) =>
    run(() =>
      save("files", { attachmentRefusedKinds: { [kind]: refused || null } }),
    );
  if (unreadable(settings)) {
    return <LoadFailed error={settings.error} />;
  }
  if (!settings.data)
    return (
      <Loading>
        <SkeletonSections />
      </Loading>
    );
  const bannerText = banner ?? settings.data.banner ?? "";
  const savedDomains = settings.data.signupDomains;
  const domainsText = domains?.text ?? savedDomains.join(", ");
  const savedZone = settings.data.defaultTimeZone;
  const timeZone = zone ?? savedZone;
  const storage = operator.data?.storage;
  // The largest attachment: the environment's when it sets one (ADR 0083).
  const heldBytes = operator.data?.attachmentMaxBytes ?? null;
  const shownBytes = heldBytes ?? settings.data.attachmentMaxBytes;
  const storageSummary = !storage
    ? null
    : storage.driver === "disk"
      ? `${t`Local folder`} · ${storage.path}`
      : [
          t`Object storage (S3)`,
          storage.endpointHost,
          storage.region,
          storage.bucket,
          storage.encryption,
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    // Ruled sections, as Security and Connections are: a field's hint
    // right under it, its button after.
    <div className="flex max-w-3xl flex-col">
      {leave.guard}
      <RuledSection
        status={<SavedHere saving={saving} at="maintenance" />}
        title={t`Maintenance`}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-maintenance" className="sr-only">
            {t`Maintenance`}
          </Label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              id="setting-maintenance"
              checked={settings.data.maintenance}
              onChange={(event) => setMaintenance(event.target.checked)}
            />
            {t`Only administrators can sign in and work`}
          </label>
          <p className="text-xs text-muted-foreground">
            {t`For an upgrade or a restore. Turning it on signs everyone else out; their API tokens stop working until it is off.`}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-banner">{t`Announcement`}</Label>
          <Textarea
            id="setting-banner"
            rows={2}
            maxLength={500}
            placeholder={t`Shown at the top of the app to everyone signed in`}
            value={bannerText}
            onChange={(event) => setBanner(event.target.value)}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={bannerText.trim() === (settings.data.banner ?? "")}
              onClick={() =>
                void save("maintenance", {
                  banner: bannerText.trim() || null,
                }).then((saved) => saved && setBanner(null))
              }
            >
              {t`Publish`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!settings.data.banner}
              onClick={() =>
                void save("maintenance", { banner: null }).then(
                  (saved) => saved && setBanner(null),
                )
              }
            >
              {t`Remove`}
            </Button>
          </div>
        </div>
      </RuledSection>
      <RuledSection
        status={<SavedHere saving={saving} at="accounts" />}
        title={t`Accounts`}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-signup">{t`Sign-ups`}</Label>
          <Select
            id="setting-signup"
            value={settings.data.signup}
            onChange={(event) =>
              void save("accounts", {
                signup: event.target.value as "open" | "invite" | "closed",
              })
            }
          >
            <option value="open">{t`Open to anyone`}</option>
            <option value="invite">{t`By invitation to a base`}</option>
            <option value="closed">{t`Closed`}</option>
          </Select>
          <p className="text-xs text-muted-foreground">
            {t`Open: anyone can create an account from the sign-in page. Closed: only administrators create accounts and send a reset link (Accounts). By invitation: a pending base invitation is required. SSO for new accounts follows the same rule. Existing accounts are not affected.`}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-domains">{t`Sign-up domains`}</Label>
          <Input
            id="setting-domains"
            placeholder="example.org, example.com"
            value={domainsText}
            onChange={(event) =>
              setDomains(typedOn(domains, savedDomains, event.target.value))
            }
          />
          <p className="text-xs text-muted-foreground">
            {t`Only addresses of these domains can create an account on their own, by sign-up or SSO. Empty: any address. An owner's invitation still lets anyone in.`}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={
                domains === null || domainsText === savedDomains.join(", ")
              }
              onClick={() =>
                void save("accounts", {
                  signupDomains: namesChanged(
                    domains?.was ?? savedDomains,
                    domainsText
                      .split(/[\s,;]+/)
                      .map((domain) => domain.trim())
                      .filter(Boolean),
                  ),
                }).then((saved) => saved && setDomains(null))
              }
            >
              {t`Save`}
            </Button>
          </div>
        </div>
      </RuledSection>
      <RuledSection
        status={<SavedHere saving={saving} at="language" />}
        title={t`Language, time zone and week`}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-locale">{t`Default language`}</Label>
          <Select
            id="setting-locale"
            value={settings.data.defaultLocale}
            onChange={(event) =>
              void save("language", {
                defaultLocale: event.target.value as Locale,
              })
            }
          >
            {LOCALES.map((value) => (
              <option key={value} value={value}>
                {LOCALE_ENDONYMS[value]}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted-foreground">
            {t`For mail to someone whose language is not known yet, and for people whose browser asks for another language, until they pick their own language.`}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-time-zone">{t`Time zone`}</Label>
          <Select
            id="setting-time-zone"
            aria-describedby="setting-time-zone-hint"
            value={timeZone}
            // Kept once chosen, not on the way through a list of hundreds.
            onChange={(event) => setZone(event.target.value)}
          >
            {timeZonesWith(timeZone).map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </Select>
          <p
            id="setting-time-zone-hint"
            className="text-xs text-muted-foreground"
          >
            {t`The time the instance's mail tells, and what "today" is for an automation, a subscribed calendar, or a row a program adds. On screen, everyone reads the time of their own browser.`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={timeZone === savedZone}
              onClick={() =>
                void save("language", { defaultTimeZone: timeZone }).then(
                  (saved) => saved && setZone(null),
                )
              }
            >
              {t`Save`}
            </Button>
            {isTimeZone(BROWSER_ZONE) && BROWSER_ZONE !== savedZone ? (
              <Button
                size="sm"
                variant="outline"
                // On a phone its words take two lines.
                onClick={() => setZone(BROWSER_ZONE)}
              >
                {t`Take this browser's: ${{ zone: BROWSER_ZONE }}`}
              </Button>
            ) : null}
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-week-start">{t`A week starts on`}</Label>
          <Select
            id="setting-week-start"
            aria-describedby="setting-week-start-hint"
            value={settings.data.weekStart}
            onChange={(event) =>
              void save("language", {
                weekStart: event.target.value as WeekStart,
              })
            }
          >
            {WEEK_STARTS.map((value) => (
              <option key={value} value={value}>
                {weekStarts[value]}
              </option>
            ))}
          </Select>
          <p
            id="setting-week-start-hint"
            className="text-xs text-muted-foreground"
          >
            {t`For everyone: calendars, conditions such as "this week", charts and groups by week, and what the API answers. Week numbers stay those of ISO 8601, from Monday.`}
          </p>
        </div>
      </RuledSection>
      <RuledSection
        status={<SavedHere saving={saving} at="files" />}
        title={t`Files`}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-attachment-mb">{t`Largest attachment`}</Label>
          <div className="flex items-center gap-2">
            <Input
              id="setting-attachment-mb"
              type="number"
              className="w-28"
              min={1}
              max={500}
              placeholder="20"
              aria-describedby="setting-attachment-mb-hint"
              // The environment's ceiling is read here and changed there.
              disabled={heldBytes != null}
              defaultValue={
                shownBytes != null
                  ? String(Math.round(shownBytes / (1024 * 1024)))
                  : ""
              }
              key={String(shownBytes)}
              onBlur={(event) => {
                const raw = event.target.value.trim();
                if (!raw) {
                  if (settings.data.attachmentMaxBytes != null) {
                    void save("files", { attachmentMaxBytes: null });
                  }
                  return;
                }
                const mb = Number(raw);
                if (!Number.isFinite(mb) || mb < 1 || mb > 500) {
                  // Out of bounds: the field shows what is saved again.
                  event.target.value = event.target.defaultValue;
                  return;
                }
                const bytes = Math.round(mb * 1024 * 1024);
                if (bytes !== settings.data.attachmentMaxBytes) {
                  void save("files", { attachmentMaxBytes: bytes });
                }
              }}
            />
            <span className="text-sm text-muted-foreground">{t`MiB`}</span>
          </div>
          <p
            id="setting-attachment-mb-hint"
            className="text-xs text-muted-foreground"
          >
            {heldBytes != null
              ? t`Set in the instance's environment: its operator changes it where the instance is installed.`
              : t`Empty uses 20 MiB. Between 1 and 500.`}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="setting-attachment-refused-ext">
            {t`Refused file extensions`}
          </Label>
          <Textarea
            id="setting-attachment-refused-ext"
            rows={3}
            className="font-mono text-sm"
            aria-describedby="setting-attachment-refused-ext-hint"
            defaultValue={settings.data.attachmentRefusedExtensions.join("\n")}
            key={settings.data.attachmentRefusedExtensions.join(",")}
            onBlur={(event) => {
              const next = event.target.value
                .split(/[\n,]+/)
                .map((entry) => entry.trim())
                .filter(Boolean);
              const current = settings.data.attachmentRefusedExtensions;
              if (
                next.length === current.length &&
                next.every((entry, index) => entry === current[index])
              ) {
                return;
              }
              void save("files", {
                attachmentRefusedExtensions: namesChanged(current, next),
              });
            }}
          />
          <p
            id="setting-attachment-refused-ext-hint"
            className="text-xs text-muted-foreground"
          >
            {t`One per line (for example .exe). Empty: every extension is taken. Checked with the file name.`}
          </p>
        </div>
        <fieldset
          className="flex flex-col gap-1"
          aria-describedby="setting-attachment-refused-kinds-hint"
        >
          <legend className="text-sm font-medium">
            {t`Refused whatever their name`}
          </legend>
          {(
            [
              ["program", t`Programs (Windows, Linux, macOS)`],
              ["script", t`Scripts that start with #!`],
              ["page", t`Web pages and SVG images`],
            ] as const
          ).map(([kind, label]) => (
            <label key={kind} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={settings.data.attachmentRefusedKinds.includes(kind)}
                onChange={(event) => void refuse(kind, event.target.checked)}
              />
              {label}
            </label>
          ))}
          <p
            id="setting-attachment-refused-kinds-hint"
            className="text-xs text-muted-foreground"
          >
            {t`Told by the file's first bytes, so renaming it does not help. Nothing ticked: every kind is taken.`}
          </p>
        </fieldset>
      </RuledSection>
      <RuledSection
        status={<SavedHere saving={saving} at="maps" />}
        title={t`Maps`}
      >
        <MapTilesSetting
          key={`${settings.data.mapTileUrl ?? ""}\n${settings.data.mapTileCredit ?? ""}`}
          url={settings.data.mapTileUrl}
          credit={settings.data.mapTileCredit}
          onSave={(patch) => save("maps", patch)}
        />
      </RuledSection>
      <RuledSection
        title={t`Set where the instance is installed`}
        className="border-b-0"
      >
        {unreadable(operator) ? (
          <LoadFailed error={operator.error} />
        ) : !operator.data ? (
          <Loading>
            <SkeletonText lines={3} />
          </Loading>
        ) : (
          <dl className="grid grid-cols-[9rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{t`Public address`}</dt>
            <dd className="break-all">{operator.data.publicUrl}</dd>
            <dt className="text-muted-foreground">{t`File storage`}</dt>
            <dd className="break-all">{storageSummary}</dd>
            <dt className="text-muted-foreground">{t`Trusted proxies`}</dt>
            <dd className="break-all">
              {operator.data.trustedProxies.length === 0
                ? t`None: a request's address is its client's`
                : operator.data.trustedProxies.join(", ")}
            </dd>
            {operator.data.proxyPlaintext ? (
              <>
                <dt className="text-muted-foreground">{t`From the proxy`}</dt>
                <dd>{t`Without TLS, where the proxy is on this machine or a private network`}</dd>
              </>
            ) : null}
            {operator.data.outboundProxy ? (
              <>
                <dt className="text-muted-foreground">{t`Calls go out by`}</dt>
                <dd className="break-all">
                  {operator.data.outboundProxy.except.length === 0
                    ? operator.data.outboundProxy.host
                    : t`${{ proxy: operator.data.outboundProxy.host }}, except to ${{ hosts: operator.data.outboundProxy.except.join(", ") }}`}
                </dd>
              </>
            ) : null}
          </dl>
        )}
        <p className="text-xs text-muted-foreground">
          {t`What the operator fixed in the instance's environment: it changes there, with a restart. Passwords and keys are never shown.`}
        </p>
      </RuledSection>
      {maintenance !== null ? (
        <ConfirmDialog
          open
          danger={maintenance}
          onOpenChange={(open) => !open && setMaintenance(null)}
          title={
            maintenance ? t`Turn maintenance on?` : t`Turn maintenance off?`
          }
          description={
            maintenance
              ? t`Everyone but administrators is signed out now, and cannot sign in until you turn it off.`
              : t`Everyone can sign in again.`
          }
          confirmLabel={maintenance ? t`Turn on` : t`Turn off`}
          onConfirm={() => save("maintenance", { maintenance })}
        />
      ) : null}
    </div>
  );
}

/**
 * Where map views draw their basemap from (ADR 0068): one tile server an
 * administrator names, and the credit it asks for. Empty, the default,
 * keeps the plain projection and asks nothing of any server.
 */
function MapTilesSetting(props: {
  url: string | null;
  credit: string | null;
  onSave: (patch: InstanceSettingsChange) => Promise<boolean>;
}) {
  const { t } = useLingui();
  const [url, setUrl] = useState(props.url ?? "");
  const [credit, setCredit] = useState(props.credit ?? "");
  const changed =
    url.trim() !== (props.url ?? "") || credit.trim() !== (props.credit ?? "");
  const leave = useLeaveGuard(changed);
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        void props.onSave(
          settingsChanged(
            { mapTileUrl: props.url, mapTileCredit: props.credit },
            {
              mapTileUrl: url.trim() || null,
              mapTileCredit: credit.trim() || null,
            },
          ),
        );
      }}
    >
      {leave.guard}
      <Label htmlFor="setting-map-tiles">{t`Map tiles`}</Label>
      <Input
        id="setting-map-tiles"
        value={url}
        placeholder="https://tiles.example.org/{z}/{x}/{y}.png"
        aria-describedby="setting-map-tiles-hint"
        onChange={(event) => setUrl(event.target.value)}
      />
      <p id="setting-map-tiles-hint" className="text-xs text-muted-foreground">
        {t`The address of the tile server map views draw their background from: it starts with https:// and holds ${"{z}"}, ${"{x}"}, and ${"{y}"}. Empty, maps keep their plain background. Each tile shown tells that server which places people look at; pages open before the change show it once reloaded.`}
      </p>
      <Label htmlFor="setting-map-credit" className="mt-1">
        {t`Credit shown on maps`}
      </Label>
      <Input
        id="setting-map-credit"
        value={credit}
        maxLength={200}
        placeholder="© OpenStreetMap contributors"
        aria-describedby="setting-map-credit-hint"
        onChange={(event) => setCredit(event.target.value)}
      />
      <p id="setting-map-credit-hint" className="text-xs text-muted-foreground">
        {t`What the tile server's terms ask you to show, such as the name of who made the map.`}
      </p>
      <Button
        type="submit"
        size="sm"
        className="self-start"
        disabled={!changed}
      >
        {t`Save the map tiles`}
      </Button>
    </form>
  );
}
