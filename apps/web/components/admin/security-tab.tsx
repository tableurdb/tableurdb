import { type InstanceSettingsChange, namesChanged } from "@tableurdb/core";
import {
  Button,
  Label,
  Loading,
  Select,
  SkeletonSections,
  Textarea,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { unreadable } from "../../lib/failed-reads";
import { intlLocale } from "../../lib/format";
import { ConfirmDialog } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { SavedHere, useSaving } from "../shell/save-state";
import { trpc, useTRPC } from "../../lib/trpc";
import { AccessReport } from "./access-report";
import { EmergencySection } from "./emergency-section";
import { type ListDraft, typedOn } from "./settings-changed";

/**
 * A choice among values, with the current one kept when it is not among
 * them (set through the API, say).
 */
function Choice<T extends string | number>(props: {
  id: string;
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T) => void;
  hint?: string;
}) {
  const options = props.options.some(([value]) => value === props.value)
    ? props.options
    : [...props.options, [props.value, String(props.value)] as const];
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Select
        id={props.id}
        className="max-w-md"
        value={String(props.value)}
        onChange={(event) => {
          const picked = options.find(
            ([value]) => String(value) === event.target.value,
          );
          if (picked) props.onChange(picked[0]);
        }}
      >
        {options.map(([value, label]) => (
          <option key={String(value)} value={String(value)}>
            {label}
          </option>
        ))}
      </Select>
      {props.hint ? (
        <p className="text-xs text-muted-foreground">{props.hint}</p>
      ) : null}
    </div>
  );
}

/**
 * The instance's security policy (ADR 0043): simple defaults an
 * administrator may change, never past the floors the API keeps.
 */
/** How far the change trail's copy at the collectors went (ADR 0120). */
function TrailCopyStatus() {
  const { t, i18n } = useLingui();
  const api = useTRPC();
  const status = useQuery({
    ...api.admin.trailShipping.status.queryOptions(),
    refetchInterval: 60_000,
  });
  if (unreadable(status)) {
    return <LoadFailed error={status.error} />;
  }
  const data = status.data;
  if (!data)
    return (
      <Loading>
        <SkeletonSections />
      </Loading>
    );
  const waiting = data.waiting ?? 0;
  // The count stops at a bound: past it, the page says "more than".
  const waitingText = data.waitingMore
    ? plural(waiting, {
        one: "More than # change not sent yet.",
        other: "More than # changes not sent yet.",
      })
    : plural(waiting, {
        one: "# change not sent yet.",
        other: "# changes not sent yet.",
      });
  const when = (iso: string) =>
    new Date(iso).toLocaleString(intlLocale(i18n.locale), {
      dateStyle: "long",
      timeStyle: "short",
    });
  let said: string;
  if (!data.collector) {
    said = t`No collector is set: changes wait until one is, in Connections.`;
  } else if (!data.indexed) {
    said = t`Waiting for the trail's index, which a long trail gets after the start: run tableurdb database indexes as the tables' owner.`;
  } else if (data.failedAt) {
    const failed = when(data.failedAt);
    said = t`The last send failed, ${failed}. It is tried again every minute.`;
  } else if (data.shippedAt) {
    const sent = when(data.shippedAt);
    const batch = data.batch;
    said = t`Last batch sent ${sent}, number ${batch}.`;
  } else {
    said = t`The whole trail is sent first, its oldest change first, then each change within a minute.`;
  }
  return (
    <p className="max-w-2xl text-sm text-muted-foreground" role="status">
      {said}
      {waiting > 0 ? ` ${waitingText}` : ""}
    </p>
  );
}

/** The ranges of a list, one a line or between commas. */
function rangesIn(text: string): string[] {
  return text
    .split(/[\n,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function SecurityTab() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const settings = useQuery(api.admin.settings.queryOptions());
  const [allowlistDraft, setAllowlistDraft] = useState<ListDraft | null>(null);
  const [offerEnd, setOfferEnd] = useState(false);
  const allowed = settings.data?.signInAllowlist ?? [];
  const typedRanges =
    allowlistDraft === null ? allowed : rangesIn(allowlistDraft.text);
  const leave = useLeaveGuard(typedRanges.join("\n") !== allowed.join("\n"));
  async function endPasswordAccess(): Promise<boolean> {
    const ended = await trpc.admin.endPasswordAccess.mutate();
    toast.success(
      t`Sessions ended: ${{ sessions: ended.sessions }}. API tokens revoked: ${{ tokens: ended.tokens }}.`,
    );
    return true;
  }
  const saving = useSaving();
  /** Saves a change, said under the title of the section `at` names. */
  function save(at: string, patch: InstanceSettingsChange): Promise<boolean> {
    return saving.save(at, async () => {
      await trpc.admin.updateSettings.mutate(patch);
      await Promise.all(
        [api.admin.settings, api.auth.instance, api.session.current].map(
          (procedure) =>
            queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
        ),
      );
    });
  }
  const data = settings.data;
  if (unreadable(settings)) return <LoadFailed error={settings.error} />;
  if (!data)
    return (
      <Loading>
        <SkeletonSections />
      </Loading>
    );
  const minutes = (value: number) =>
    value < 60
      ? t`${{ value }} minutes`
      : value === 60
        ? t`1 hour`
        : value % 60 === 0
          ? t`${{ value: value / 60 }} hours`
          : t`${{ value }} minutes`;
  const hours = (value: number) =>
    value === 1
      ? t`1 hour`
      : value === 24
        ? t`1 day`
        : value % 24 === 0
          ? t`${{ value: value / 24 }} days`
          : t`${{ value }} hours`;
  const days = (value: number) =>
    value === 1 ? t`1 day` : t`${{ value }} days`;
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      {leave.guard}
      {offerEnd ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setOfferEnd(false)}
          title={t`End password access now?`}
          description={t`People already signed in with a password stay signed in until their session ends, and their API tokens keep working. You can end those sessions and revoke the API tokens of everyone but administrators: scripts and integrations that use them stop working. Programs keep theirs.`}
          confirmLabel={t`End sessions and revoke tokens`}
          onConfirm={endPasswordAccess}
        />
      ) : null}
      <p className="text-sm text-muted-foreground">
        {t`Each choice starts at a value that suits most organizations. Change it to follow your own rules: the limits that protect accounts cannot be turned off.`}
      </p>

      <RuledSection
        status={<SavedHere saving={saving} at="section-1" />}
        title={t`Second factor`}
        description={t`Anyone who holds a role of Administration always needs an authenticator app or a passkey; base owners include anyone creating a base. A person without a second factor is asked to set it up before going on.`}
      >
        <Choice
          id="policy-mfa-scope"
          label={t`Who needs a second factor`}
          value={data.mfaScope}
          options={[
            ["admins", t`Roles of Administration only`],
            ["owners", t`Roles of Administration and base owners`],
            ["everyone", t`Everyone`],
          ]}
          onChange={(mfaScope) => void save("section-1", { mfaScope })}
        />
        {data.ssoReady ? (
          <Choice
            id="policy-sso-mfa"
            label={t`After single sign-on`}
            value={data.ssoMfa}
            options={[
              ["local", t`Ask for TableurDB's own second factor too`],
              ["provider", t`Trust the identity provider's second factor`],
            ]}
            onChange={(ssoMfa) => void save("section-1", { ssoMfa })}
            hint={t`Trust it only if your identity provider requires a second factor of everyone. An account that signs in only through it then needs none here, unless the provider says it asked for one factor. Administrators always keep their own.`}
          />
        ) : null}
        {data.ssoReady ? (
          <Choice
            id="policy-sso-only"
            label={t`Who may sign in with a password`}
            value={data.ssoOnly ? "sso" : "password"}
            options={[
              ["password", t`Anyone with a password`],
              ["sso", t`Single sign-on only (administrators keep a password)`],
            ]}
            onChange={(value) => {
              const turningOn = value === "sso" && !data.ssoOnly;
              void save("section-1", { ssoOnly: value === "sso" }).then(
                (saved) => {
                  if (saved && turningOn) setOfferEnd(true);
                },
              );
            }}
            hint={t`When single sign-on only is on, other people use the identity provider. Administrators keep a password so the instance is not locked out if the provider fails.`}
          />
        ) : null}
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-2" />}
        title={t`Failed sign-ins`}
        description={t`Wrong passwords and wrong second-factor codes count, per account, whatever the address they come from. A success starts the count over. The person is told by email.`}
      >
        <Choice
          id="policy-lockout-threshold"
          label={t`Lock an account after`}
          value={data.lockoutThreshold}
          options={[3, 5, 10, 15, 20].map(
            (value) =>
              [value, t`${{ value }} failed attempts in a row`] as const,
          )}
          onChange={(lockoutThreshold) =>
            void save("section-2", { lockoutThreshold })
          }
        />
        <Choice
          id="policy-lockout-minutes"
          label={t`For`}
          value={data.lockoutMinutes}
          options={[
            ...[5, 15, 30, 60, 240, 1440].map(
              (value) => [value, minutes(value)] as const,
            ),
            [0, t`Until an administrator unlocks it`] as const,
          ]}
          onChange={(lockoutMinutes) =>
            void save("section-2", { lockoutMinutes })
          }
          hint={t`Locking until an administrator acts lets anyone who knows an address lock its account. An administrator is never locked for more than an hour.`}
        />
        <Choice
          id="policy-lock-alerts"
          label={t`Tell administrators`}
          value={data.lockAlerts ? "on" : "off"}
          options={[
            ["on", t`Yes, in the app and by email`],
            ["off", t`No`],
          ]}
          onChange={(value) =>
            void save("section-2", { lockAlerts: value === "on" })
          }
          hint={t`Past ten locks within an hour, one last alert says so; the sign-in trail keeps them all.`}
        />
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-3" />}
        title={t`Accounts and access`}
        description={t`Who may create what, whom owners may invite, and what happens to accounts nobody uses.`}
      >
        <Choice
          id="policy-base-creation"
          label={t`Who can create bases`}
          value={data.baseCreation}
          options={[
            ["everyone", t`Everyone`],
            ["admins", t`Only administrators`],
          ]}
          onChange={(baseCreation) => void save("section-3", { baseCreation })}
          hint={t`Bases already made stay with their owners.`}
        />
        <Choice
          id="policy-api-tokens"
          label={t`Who can create API tokens`}
          value={data.apiTokens}
          options={[
            ["everyone", t`Everyone`],
            ["admins", t`Only administrators`],
          ]}
          onChange={(apiTokens) => void save("section-3", { apiTokens })}
          hint={t`While only administrators may, the tokens others made stop working, and work again if you change your mind.`}
        />
        <Choice
          id="policy-invitations"
          label={t`Whom owners can invite`}
          value={data.invitations}
          options={[
            ["anyone", t`Any address`],
            ["domains", t`Only addresses of the sign-up domains`],
          ]}
          onChange={(invitations) => void save("section-3", { invitations })}
          hint={
            data.signupDomains.length === 0
              ? t`No sign-up domains are set (Instance, Settings): until some are, any address can be invited.`
              : t`Domains: ${{ domains: data.signupDomains.join(", ") }}. Invitations already sent to other addresses stop working, and so does adding such an account to a base.`
          }
        />
        <Choice
          id="policy-inactive-days"
          label={t`Disable accounts nobody uses`}
          value={data.inactiveDays}
          options={[
            [0, t`Never`],
            ...[30, 60, 90, 180, 365].map(
              (value) =>
                [value, t`After ${{ value }} days without activity`] as const,
            ),
          ]}
          onChange={(inactiveDays) => void save("section-3", { inactiveDays })}
          hint={
            data.smtpReady
              ? t`A sign-in or a token in use counts as activity. The person is warned by email a week before. Administrators and accounts managed by your identity provider (SCIM) are never disabled; an administrator can enable an account again.`
              : t`A sign-in or a token in use counts as activity. Email is not set up: accounts are disabled without warning. Administrators and accounts managed by your identity provider (SCIM) are never disabled; an administrator can enable an account again.`
          }
        />
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-4" />}
        title={t`Sessions`}
        description={t`A session ends after a while without activity, and at its lifetime in any case. A shorter choice applies to sessions already open.`}
      >
        <Choice
          id="policy-session-idle"
          label={t`End a session after this long without activity`}
          value={data.sessionIdleMinutes}
          options={[5, 15, 30, 60, 120, 240, 480].map(
            (value) => [value, minutes(value)] as const,
          )}
          onChange={(sessionIdleMinutes) =>
            void save("section-4", { sessionIdleMinutes })
          }
        />
        <Choice
          id="policy-session-max"
          label={t`End it in any case after`}
          value={data.sessionMaxHours}
          options={[1, 4, 8, 12, 24, 72, 168].map(
            (value) => [value, hours(value)] as const,
          )}
          onChange={(sessionMaxHours) =>
            void save("section-4", { sessionMaxHours })
          }
        />
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-5" />}
        title={t`Sign-in addresses`}
        description={t`Limit interactive sign-in (password, single sign-on, passkeys) to these client addresses. Empty means any. API tokens, SCIM, and metrics are not gated here. Behind a reverse proxy, set TABLEURDB_TRUSTED_PROXIES so the real client address is used.`}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="policy-signin-allowlist">{t`Allowed CIDR ranges`}</Label>
          <Textarea
            id="policy-signin-allowlist"
            rows={4}
            className="max-w-md font-mono text-xs"
            placeholder={"192.0.2.0/24\n2001:db8::/32"}
            value={allowlistDraft?.text ?? allowed.join("\n")}
            onChange={(event) =>
              setAllowlistDraft(
                typedOn(allowlistDraft, allowed, event.target.value),
              )
            }
          />
          <Button
            type="button"
            size="sm"
            className="self-start"
            onClick={() =>
              void save("section-5", {
                signInAllowlist: namesChanged(
                  allowlistDraft?.was ?? allowed,
                  typedRanges,
                ),
              }).then((saved) => saved && setAllowlistDraft(null))
            }
          >
            {t`Save allowlist`}
          </Button>
        </div>
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-6" />}
        title={t`Passwords`}
        description={t`A longer password is the strongest rule: TableurDB asks for no mix of characters, and never for a change on a schedule.`}
      >
        <Choice
          id="policy-password-length"
          label={t`Minimum length`}
          value={data.passwordMinLength}
          options={[12, 14, 16, 20, 24].map(
            (value) => [value, t`${{ value }} characters`] as const,
          )}
          onChange={(passwordMinLength) =>
            void save("section-6", { passwordMinLength })
          }
          hint={t`New and changed passwords follow it; existing ones keep working.`}
        />
        <Choice
          id="policy-password-reset"
          label={t`Who can start a password reset`}
          value={data.passwordReset}
          options={[
            ["self", t`The person, with a link sent by email`],
            ["admin", t`Only an administrator`],
          ]}
          onChange={(passwordReset) =>
            void save("section-6", { passwordReset })
          }
          hint={
            data.smtpReady
              ? t`A link works once: an hour when the person asks, a day when an administrator sends it. Second factors stay in place.`
              : t`Email is not set up: only an administrator can send a link, which they pass on themselves.`
          }
        />
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-7" />}
        title={t`API tokens and public links`}
        description={t`What people may open to scripts and to anyone with a link.`}
      >
        <Choice
          id="policy-token-days"
          label={t`A token, a link or a feed lives at most`}
          value={data.tokenMaxDays}
          options={[7, 30, 90, 180, 365].map(
            (value) => [value, days(value)] as const,
          )}
          onChange={(tokenMaxDays) => void save("section-7", { tokenMaxDays })}
          hint={t`A new link or feed lives this long unless a shorter time is chosen. A shorter choice also ends the tokens already made that are older.`}
        />
        <Choice
          id="policy-public-links"
          label={t`Public links`}
          value={data.publicLinks}
          options={[
            ["allowed", t`Allowed`],
            ["password", t`Only with a password`],
            ["signed_in", t`Only for signed-in people`],
            ["off", t`Off`],
          ]}
          onChange={(publicLinks) => void save("section-7", { publicLinks })}
          hint={t`Links that no longer fit stop opening at once, and open again if you change your mind.`}
        />
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-8" />}
        title={t`Automations`}
        description={t`What an automation may run on this instance besides its own actions.`}
      >
        <Choice
          id="policy-automation-scripts"
          label={t`Scripts in automations`}
          value={data.automationScripts ? "on" : "off"}
          options={[
            ["off", t`Off`],
            ["on", t`Allowed`],
          ]}
          onChange={(value) =>
            void save("section-8", { automationScripts: value === "on" })
          }
          hint={t`A script is code a table's manager writes. It runs apart from the instance, opens no file and no connection of its own, and is stopped after 10 seconds or at 64 MiB of memory. It reads and writes rows with its author's access, and calls public HTTPS addresses through the instance, as a webhook does. Turning scripts off stops those already written at once.`}
        />
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-9" />}
        title={t`Sign-in trail`}
        description={t`Sign-ins, failures, and what administrators changed, with the address. The CNIL recommends keeping such logs six months to a year.`}
      >
        <Choice
          id="policy-auth-retention"
          label={t`Keep events for`}
          value={data.authRetentionDays}
          options={[
            [180, t`6 months`],
            [270, t`9 months`],
            [365, t`1 year`],
          ]}
          onChange={(authRetentionDays) =>
            void save("section-9", { authRetentionDays })
          }
        />
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-10" />}
        title={t`Change trail`}
        description={t`Every write to a row, with its values before and after, and every change to a base's structure and roles. Kept for ever unless you choose otherwise: what is older is then deleted once a day, and the trail says so.`}
      >
        <Choice
          id="policy-audit-retention"
          label={t`Keep changes for`}
          value={data.auditRetentionDays}
          options={[
            [0, t`For ever`],
            [365, t`1 year`],
            [730, t`2 years`],
            [1095, t`3 years`],
            [1825, t`5 years`],
            [3650, t`10 years`],
          ]}
          onChange={(auditRetentionDays) =>
            void save("section-10", { auditRetentionDays })
          }
          hint={t`A year at least: the trash restores a deleted row from this trail. What a shorter choice deletes cannot be brought back, and what was said of such a row goes with it; signatures are never deleted.`}
        />
        <Choice
          id="policy-trail-to-collector"
          label={t`Send to the collectors`}
          value={data.trailToCollector ? "on" : "off"}
          options={[
            ["on", t`Yes: what each change is, never its values`],
            ["off", t`No`],
          ]}
          onChange={(value) =>
            void save("section-10", { trailToCollector: value === "on" })
          }
          hint={t`The collectors of the sign-in trail (Connections) also get each change's id, time and authors, and a digest of what it holds under this instance's key. What they keep is out of this database's reach: tableurdb trail verify compares it with this trail and names what was rewritten here.`}
        />
        {data.trailToCollector ? <TrailCopyStatus /> : null}
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-11" />}
        title={t`Trash`}
        description={t`Deleted bases, tables, fields, views, and dashboards wait there with their data, and so do rows deleted from a source's tables, until they are purged for good.`}
      >
        <Choice
          id="policy-trash-days"
          label={t`Keep deleted items for`}
          value={data.trashDays}
          options={[7, 14, 30, 60, 90, 180, 365].map(
            (value) => [value, days(value)] as const,
          )}
          onChange={(trashDays) => void save("section-11", { trashDays })}
          hint={t`A shorter choice also purges, at the next nightly purge, what was deleted before it.`}
        />
      </RuledSection>

      <RuledSection
        status={<SavedHere saving={saving} at="section-12" />}
        title={t`Restore points`}
        description={t`A base's manager keeps the whole base on the instance before a risky change, and restores it as a new base if it goes wrong. Each one takes room in the files' store.`}
      >
        <Choice
          id="policy-restore-point-days"
          label={t`Keep restore points for`}
          value={data.restorePointDays}
          options={[1, 7, 14, 30, 60, 90, 180, 365].map(
            (value) => [value, days(value)] as const,
          )}
          onChange={(restorePointDays) =>
            void save("section-12", { restorePointDays })
          }
          hint={t`A shorter length also brings forward the end of the points already made; a longer one applies to those made after it. Points that have ended are deleted at the nightly purge.`}
        />
      </RuledSection>
    </div>
  );
}

/**
 * What to do at once in an emergency, the security policy, and who has
 * access beside it (ROADMAP #24, #49).
 */
export function SecurityPage() {
  return (
    <div className="flex flex-col gap-6">
      <div className="max-w-2xl">
        <EmergencySection />
      </div>
      <SecurityTab />
      <AccessReport />
    </div>
  );
}
