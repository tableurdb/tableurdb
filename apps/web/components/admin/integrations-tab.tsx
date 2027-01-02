/**
 * Operator SMTP, OIDC, SAML and GitHub (ADRs 0050, 0230). Secrets are written,
 * never shown. What the instance's environment sets is read here and changed
 * there (ADR 0083).
 */
import {
  Button,
  Checkbox,
  Input,
  Label,
  Loading,
  SkeletonSections,
  Textarea,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Cable, Mail, Shield } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { sayAndReport, useAct } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { typedOver } from "../shell/leave-guard-model";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import { SavedHere, useSaving } from "../shell/save-state";
import { CopyField } from "../shell/copy-field";
import { useConnectionForm } from "./connection-form";
import { GithubSection } from "./github-section";
import { needsTenant, OIDC_PRESETS, TENANT_PLACEHOLDER } from "./oidc-presets";
import { ProviderStep, useSourceLabel } from "./provider-parts";

/** The fields typed in a form: none yet. */
type Texts<Field extends string> = Partial<Record<Field, string>>;
type Trusts = { trustsAddresses?: boolean };

const SMTP_UNTOUCHED: Texts<
  "host" | "port" | "username" | "password" | "fromAddress" | "certificate"
> = {};
const OIDC_UNTOUCHED: Trusts &
  Texts<"issuer" | "clientId" | "clientSecret" | "certificate"> = {};
const SAML_UNTOUCHED: Trusts & Texts<"entryPoint" | "issuer" | "idpCert"> = {};
const SYSLOG_UNTOUCHED: Texts<"host" | "port" | "authority"> = {};
const SIEM_UNTOUCHED: Texts<"url" | "secret"> = {};

/**
 * A setting the instance's environment holds (ADR 0083): what is in force
 * is read here, and changed where the instance is installed. Its actions
 * are the ones that change nothing there.
 */
function HeldByEnvironment({
  values,
  saved,
  children,
}: {
  values: Array<[label: string, value: string | null]>;
  /** A configuration was saved on this page before: it is not used. */
  saved: boolean;
  children?: ReactNode;
}) {
  const { t } = useLingui();
  return (
    <div className="flex max-w-lg flex-col gap-3">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_minmax(0,1fr)]">
        {values.map(([label, value]) => (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-all">{value ?? "—"}</dd>
          </Fragment>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        {saved
          ? t`Its operator changes it where the instance is installed. What was saved on this page before is not used.`
          : t`Its operator changes it where the instance is installed.`}
      </p>
      {children ? <div className="flex flex-wrap gap-2">{children}</div> : null}
    </div>
  );
}

export function IntegrationsTab() {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-6">
      <p className="max-w-2xl text-sm text-muted-foreground">
        {t`Email and single sign-on for this instance. You can leave the environment empty at install and set these here; what the environment sets is shown here and changed there.`}
      </p>
      <SmtpSection />
      <OidcSection />
      <SamlSection />
      <GithubSection />
      <SiemSection />
      <SyslogSection />
    </div>
  );
}

function SmtpSection() {
  const { t } = useLingui();
  const sourceLabel = useSourceLabel();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const smtp = useQuery(api.admin.smtp.get.queryOptions());
  const form = useConnectionForm(smtp, trpc.admin.smtp, SMTP_UNTOUCHED);
  const { shown, typed } = form;
  const [clearAsk, setClearAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useSaving();
  const leave = useLeaveGuard(
    typedOver(
      [typed.host, shown?.host],
      [typed.port, shown?.port ?? 587],
      [typed.username, shown?.username],
      [typed.fromAddress, shown?.fromAddress],
      [typed.certificate, shown?.tlsCa],
      [typed.password, ""],
    ),
  );

  async function refresh() {
    await Promise.all(
      [api.admin.smtp.get, api.admin.settings].map((procedure) =>
        queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
      ),
    );
  }

  if (unreadable(smtp)) {
    return <LoadFailed error={smtp.error} />;
  }
  if (!shown)
    return (
      <Loading>
        <SkeletonSections sections={1} />
      </Loading>
    );

  const hostValue = typed.host ?? shown.host ?? "";
  const portValue = typed.port ?? String(shown.port ?? 587);
  const usernameValue = typed.username ?? shown.username ?? "";
  const fromValue = typed.fromAddress ?? shown.fromAddress ?? "";
  const password = typed.password ?? "";
  const certificateValue = typed.certificate ?? shown.tlsCa ?? "";

  /** Saves it over the one this page shows, or `over` whichever is kept now. */
  async function save(over = false) {
    setBusy(true);
    await saving.save("email", async () => {
      await form.save(
        {
          host: hostValue.trim(),
          port: Number(portValue) || 587,
          username: usernameValue.trim() || null,
          fromAddress: fromValue.trim(),
          ...(password ? { password } : {}),
          tlsCa: certificateValue.trim() || null,
        },
        over,
      );
      await refresh();
      form.forget();
    });
    setBusy(false);
  }

  const testMail = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={busy || !shown.ready}
      onClick={() =>
        void (async () => {
          setBusy(true);
          try {
            const sent = await trpc.admin.sendTestMail.mutate();
            toast.success(t`Test email sent to ${{ to: sent.to }}`);
          } catch (cause) {
            sayAndReport(cause, errorText);
          } finally {
            setBusy(false);
          }
        })()
      }
    >
      {t`Send me a test email`}
    </Button>
  );
  const clearSaved = shown.configured ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={() => setClearAsk(true)}
    >
      {t`Clear saved email`}
    </Button>
  ) : null;

  return (
    <RuledSection
      id="connection-smtp"
      title={t`Email (SMTP)`}
      description={sourceLabel(shown.source)}
    >
      {leave.guard}
      {shown.source === "env" ? (
        <HeldByEnvironment
          saved={shown.configured}
          values={[
            [t`Host`, shown.host],
            [t`Port`, shown.port === null ? null : String(shown.port)],
            [t`Username`, shown.username],
            [t`From address`, shown.fromAddress],
          ]}
        >
          {testMail}
          {clearSaved}
        </HeldByEnvironment>
      ) : (
        <form
          className="flex max-w-lg flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="smtp-host">{t`Host`}</Label>
            <Input
              id="smtp-host"
              required
              autoComplete="off"
              placeholder="smtp.example.org"
              value={hostValue}
              onChange={(event) => form.change({ host: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="smtp-port">{t`Port`}</Label>
            <Input
              id="smtp-port"
              type="number"
              min={1}
              max={65535}
              required
              value={portValue}
              onChange={(event) => form.change({ port: event.target.value })}
            />
            <p className="text-xs text-muted-foreground">
              {t`465 for TLS from the start, or 587 with STARTTLS.`}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="smtp-user">{t`Username`}</Label>
            <Input
              id="smtp-user"
              autoComplete="off"
              placeholder={t`Usually the full email address`}
              value={usernameValue}
              onChange={(event) =>
                form.change({ username: event.target.value })
              }
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="smtp-password">{t`Password`}</Label>
            <Input
              id="smtp-password"
              type="password"
              autoComplete="new-password"
              placeholder={
                shown.hasPassword
                  ? t`Leave blank to keep the current password`
                  : undefined
              }
              value={password}
              onChange={(event) =>
                form.change({ password: event.target.value })
              }
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="smtp-from">{t`From address`}</Label>
            <Input
              id="smtp-from"
              required
              autoComplete="off"
              placeholder="TableurDB <noreply@example.org>"
              value={fromValue}
              onChange={(event) =>
                form.change({ fromAddress: event.target.value })
              }
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="smtp-certificate">{t`Certificate (optional)`}</Label>
            <Textarea
              id="smtp-certificate"
              aria-describedby="smtp-certificate-help"
              className="min-h-24 font-mono text-xs"
              placeholder="-----BEGIN CERTIFICATE-----"
              value={certificateValue}
              onChange={(event) =>
                form.change({ certificate: event.target.value })
              }
            />
            <p
              id="smtp-certificate-help"
              className="text-xs text-muted-foreground"
            >
              {t`The relay's internal certificate authority, or its self-signed certificate. Without one, the system's authorities are trusted. Verification stays on.`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              <Mail className="h-4 w-4" aria-hidden />
              {t`Save and verify`}
            </Button>
            {testMail}
            {clearSaved}
            <SavedHere
              saving={saving}
              at="email"
              whole={{
                onMine: () => save(true),
                onTheirs: form.readTheirs,
              }}
            />
          </div>
        </form>
      )}
      <ConfirmDialog
        open={clearAsk}
        onOpenChange={setClearAsk}
        title={t`Clear saved email?`}
        description={t`The instance falls back to environment variables, if any.`}
        confirmLabel={t`Clear`}
        onConfirm={async () => {
          await trpc.admin.smtp.clear.mutate();
          await refresh();
          form.forget();
        }}
      />
    </RuledSection>
  );
}

function OidcSection() {
  const { t } = useLingui();
  const sourceLabel = useSourceLabel();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const oidc = useQuery(api.admin.oidc.get.queryOptions());
  const form = useConnectionForm(oidc, trpc.admin.oidc, OIDC_UNTOUCHED);
  const { shown, typed } = form;
  const [clearAsk, setClearAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useSaving();
  const leave = useLeaveGuard(
    typedOver(
      [typed.issuer, shown?.issuer],
      [typed.clientId, shown?.clientId],
      [typed.clientSecret, ""],
      [typed.trustsAddresses, shown?.trustsAddresses],
      [typed.certificate, shown?.tlsCa],
    ),
  );

  async function refresh() {
    await Promise.all(
      [api.admin.oidc.get, api.admin.settings, api.session.providers].map(
        (procedure) =>
          queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
      ),
    );
  }

  if (unreadable(oidc)) {
    return <LoadFailed error={oidc.error} />;
  }
  if (!shown)
    return (
      <Loading>
        <SkeletonSections sections={1} />
      </Loading>
    );

  const issuerValue = typed.issuer ?? shown.issuer ?? "";
  const clientIdValue = typed.clientId ?? shown.clientId ?? "";
  const clientSecret = typed.clientSecret ?? "";
  const trustsValue = typed.trustsAddresses ?? shown.trustsAddresses;
  const certificateValue = typed.certificate ?? shown.tlsCa ?? "";
  const tenantMissing = needsTenant(issuerValue);

  /** Saves it over the one this page shows, or `over` whichever is kept now. */
  async function save(over = false) {
    setBusy(true);
    await saving.save("oidc", async () => {
      await form.save(
        {
          issuer: issuerValue.trim(),
          clientId: clientIdValue.trim(),
          ...(clientSecret ? { clientSecret } : {}),
          trustsAddresses: trustsValue,
          tlsCa: certificateValue.trim() || null,
        },
        over,
      );
      await refresh();
      form.forget();
    });
    setBusy(false);
  }

  const clearSaved = shown.configured ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={() => setClearAsk(true)}
    >
      {t`Clear saved OIDC`}
    </Button>
  ) : null;

  return (
    <RuledSection
      id="connection-oidc"
      title={t`OpenID Connect`}
      description={sourceLabel(shown.source)}
    >
      {leave.guard}
      {shown.source === "env" ? (
        <HeldByEnvironment
          saved={shown.configured}
          values={[
            [t`Issuer URL`, shown.issuer],
            [t`Client ID`, shown.clientId],
            [t`Redirect URL`, shown.redirectUrl],
            [t`Back-channel logout URL`, shown.logoutUrl],
            [t`Sign-in address`, shown.startUrl],
            [
              t`Provider verifies addresses`,
              shown.trustsAddresses ? t`Yes` : t`No`,
            ],
            [t`Private authority`, shown.tlsCa ? t`Yes` : t`No`],
          ]}
        >
          {clearSaved}
        </HeldByEnvironment>
      ) : (
        <form
          className="flex max-w-lg flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <ProviderStep title={t`To give the provider`}>
            <CopyField
              id="oidc-redirect"
              label={t`Redirect URL`}
              value={shown.redirectUrl}
              copyLabel={t`Copy the redirect URL`}
              copied={t`Address copied`}
              help={t`Register this instance with the provider as a web application, with this address.`}
            />
            <CopyField
              id="oidc-logout"
              label={t`Back-channel logout URL`}
              value={shown.logoutUrl}
              copyLabel={t`Copy the back-channel logout URL`}
              copied={t`Address copied`}
              help={t`Optional: sessions here then end when they end at the provider.`}
            />
            <CopyField
              id="oidc-start"
              label={t`Sign-in address`}
              value={shown.startUrl}
              copyLabel={t`Copy the sign-in address`}
              copied={t`Address copied`}
              help={t`Optional: what the provider's own page of applications opens to sign someone in here.`}
            />
          </ProviderStep>
          <ProviderStep title={t`From the provider`}>
            <div className="flex flex-col gap-1">
              <Label htmlFor="oidc-issuer">{t`Issuer URL`}</Label>
              <Input
                id="oidc-issuer"
                required
                autoComplete="off"
                placeholder="https://login.example.org/"
                aria-describedby="oidc-issuer-help"
                value={issuerValue}
                onChange={(event) =>
                  form.change({ issuer: event.target.value })
                }
              />
              <div
                role="group"
                aria-label={t`Fill the issuer of a provider`}
                className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
              >
                {t`Fill it for`}
                {OIDC_PRESETS.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => form.change({ issuer: preset.issuer })}
                  >
                    {preset.name}
                  </Button>
                ))}
              </div>
              <p
                id="oidc-issuer-help"
                className="text-xs text-muted-foreground"
              >
                {tenantMissing
                  ? t`Replace ${{ placeholder: TENANT_PLACEHOLDER }} with your directory (tenant) ID: Microsoft has one issuer per directory.`
                  : t`Exactly as the provider writes it, its last slash included.`}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="oidc-client-id">{t`Client ID`}</Label>
              <Input
                id="oidc-client-id"
                required
                autoComplete="off"
                value={clientIdValue}
                onChange={(event) =>
                  form.change({ clientId: event.target.value })
                }
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="oidc-client-secret">{t`Client secret`}</Label>
              <Input
                id="oidc-client-secret"
                type="password"
                autoComplete="new-password"
                required={!shown.hasClientSecret}
                placeholder={
                  shown.hasClientSecret
                    ? t`Leave blank to keep the current secret`
                    : undefined
                }
                value={clientSecret}
                onChange={(event) =>
                  form.change({ clientSecret: event.target.value })
                }
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="oidc-certificate">{t`Certificate (optional)`}</Label>
              <Textarea
                id="oidc-certificate"
                aria-describedby="oidc-certificate-help"
                className="min-h-24 font-mono text-xs"
                placeholder="-----BEGIN CERTIFICATE-----"
                value={certificateValue}
                onChange={(event) =>
                  form.change({ certificate: event.target.value })
                }
              />
              <p
                id="oidc-certificate-help"
                className="text-xs text-muted-foreground"
              >
                {t`The internal certificate authority that signed the provider's certificate. Without one, the system's authorities are trusted. Verification stays on.`}
              </p>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={trustsValue}
                onChange={(event) =>
                  form.change({ trustsAddresses: event.target.checked })
                }
              />
              <span>
                {t`This identity provider verifies addresses`}
                <span className="block text-xs text-muted-foreground">
                  {t`For a provider that does not say whether an address is verified: without it, such an address makes no account and reaches none. An address it says is not verified is always refused. Leave it off if people can change their address at the provider without proving it.`}
                </span>
              </span>
            </label>
          </ProviderStep>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy || tenantMissing}>
              <Cable className="h-4 w-4" aria-hidden />
              {t`Save OIDC`}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || tenantMissing || !issuerValue.trim()}
              onClick={() =>
                void (async () => {
                  setBusy(true);
                  try {
                    await trpc.admin.oidc.test.mutate({
                      issuer: issuerValue.trim(),
                      tlsCa: certificateValue.trim() || null,
                    });
                    toast.success(t`OpenID discovery answered`);
                  } catch (cause) {
                    sayAndReport(cause, errorText);
                  } finally {
                    setBusy(false);
                  }
                })()
              }
            >
              {t`Test issuer`}
            </Button>
            {clearSaved}
            <SavedHere
              saving={saving}
              at="oidc"
              whole={{
                onMine: () => save(true),
                onTheirs: form.readTheirs,
              }}
            />
          </div>
        </form>
      )}
      <ConfirmDialog
        open={clearAsk}
        onOpenChange={setClearAsk}
        title={t`Clear saved OIDC?`}
        description={t`The instance falls back to environment variables, if any.`}
        confirmLabel={t`Clear`}
        onConfirm={async () => {
          await trpc.admin.oidc.clear.mutate();
          await refresh();
          form.forget();
        }}
      />
    </RuledSection>
  );
}

function SamlSection() {
  const { t } = useLingui();
  const sourceLabel = useSourceLabel();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const saml = useQuery(api.admin.saml.get.queryOptions());
  const form = useConnectionForm(saml, trpc.admin.saml, SAML_UNTOUCHED);
  const { shown, typed } = form;
  const [clearAsk, setClearAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useSaving();
  const leave = useLeaveGuard(
    typedOver(
      [typed.entryPoint, shown?.entryPoint],
      [typed.issuer, shown?.issuer ?? shown?.suggestedIssuer],
      [typed.idpCert, ""],
      [typed.trustsAddresses, shown?.trustsAddresses],
    ),
  );

  async function refresh() {
    await Promise.all(
      [api.admin.saml.get, api.admin.settings, api.session.providers].map(
        (procedure) =>
          queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
      ),
    );
  }

  if (unreadable(saml)) {
    return <LoadFailed error={saml.error} />;
  }
  if (!shown)
    return (
      <Loading>
        <SkeletonSections sections={1} />
      </Loading>
    );

  const entryValue = typed.entryPoint ?? shown.entryPoint ?? "";
  const issuerValue = typed.issuer ?? shown.issuer ?? shown.suggestedIssuer;
  const trustsValue = typed.trustsAddresses ?? shown.trustsAddresses;
  // The certificate saved is never sent back: the field starts empty.
  const certValue = typed.idpCert ?? "";

  /** Saves it over the one this page shows, or `over` whichever is kept now. */
  async function save(over = false) {
    setBusy(true);
    await saving.save("saml", async () => {
      const cert = certValue.trim();
      if (!cert && !shown?.hasIdpCert) {
        toast.error(t`Paste the identity provider certificate`);
        return;
      }
      await form.save(
        {
          entryPoint: entryValue.trim(),
          issuer: issuerValue.trim(),
          ...(cert ? { idpCert: cert } : {}),
          trustsAddresses: trustsValue,
        },
        over,
      );
      await refresh();
      form.forget();
    });
    setBusy(false);
  }

  const clearSaved = shown.configured ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={() => setClearAsk(true)}
    >
      {t`Clear saved SAML`}
    </Button>
  ) : null;

  return (
    <RuledSection
      id="connection-saml"
      title={t`SAML`}
      description={sourceLabel(shown.source)}
    >
      {leave.guard}
      {shown.source === "env" ? (
        <HeldByEnvironment
          saved={shown.configured}
          values={[
            [t`Entry point (SSO URL)`, shown.entryPoint],
            [t`Entity ID of this instance`, shown.issuer],
            [t`ACS URL`, shown.callbackUrl],
            [t`Sign-in address`, shown.startUrl],
            [
              t`Provider verifies addresses`,
              shown.trustsAddresses ? t`Yes` : t`No`,
            ],
          ]}
        >
          {clearSaved}
        </HeldByEnvironment>
      ) : (
        <form
          className="flex max-w-lg flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <ProviderStep title={t`To give the provider`}>
            <CopyField
              id="saml-acs"
              label={t`ACS URL`}
              value={shown.callbackUrl}
              copyLabel={t`Copy the ACS URL`}
              copied={t`Address copied`}
              help={t`Where the provider posts its answer. This instance does not sign its requests: the provider must take them unsigned.`}
            />
            <div className="flex flex-col gap-1">
              <Label htmlFor="saml-issuer">{t`Entity ID of this instance`}</Label>
              <Input
                id="saml-issuer"
                required
                autoComplete="off"
                aria-describedby="saml-issuer-help"
                value={issuerValue}
                onChange={(event) =>
                  form.change({ issuer: event.target.value })
                }
              />
              <p
                id="saml-issuer-help"
                className="text-xs text-muted-foreground"
              >
                {t`The name this instance goes by at the provider, the same on both sides. It is also the audience of the provider's answers.`}
              </p>
            </div>
            <CopyField
              id="saml-start"
              label={t`Sign-in address`}
              value={shown.startUrl}
              copyLabel={t`Copy the sign-in address`}
              copied={t`Address copied`}
              help={t`Optional: what the provider's own page of applications opens to sign someone in here.`}
            />
          </ProviderStep>
          <ProviderStep title={t`From the provider`}>
            <div className="flex flex-col gap-1">
              <Label htmlFor="saml-entry">{t`Entry point (SSO URL)`}</Label>
              <Input
                id="saml-entry"
                required
                autoComplete="off"
                placeholder="https://idp.example.org/sso"
                value={entryValue}
                onChange={(event) =>
                  form.change({ entryPoint: event.target.value })
                }
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="saml-cert">{t`Signing certificate`}</Label>
              <Textarea
                id="saml-cert"
                rows={4}
                className="font-mono text-xs"
                aria-describedby="saml-cert-help"
                required={!shown.hasIdpCert}
                placeholder={
                  shown.hasIdpCert
                    ? t`Leave blank to keep the current certificate`
                    : "-----BEGIN CERTIFICATE-----"
                }
                value={certValue}
                onChange={(event) =>
                  form.change({ idpCert: event.target.value })
                }
              />
              <p id="saml-cert-help" className="text-xs text-muted-foreground">
                {t`As a PEM file, or as the provider's metadata writes it. While the provider changes it, paste the old one and the new one, both as PEM.`}
              </p>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={trustsValue}
                onChange={(event) =>
                  form.change({ trustsAddresses: event.target.checked })
                }
              />
              <span>
                {t`This identity provider verifies addresses`}
                <span className="block text-xs text-muted-foreground">
                  {t`A first sign-in then makes an account, or reaches the one with the same address. Without it, it does neither. Leave it off if people can change their address at the provider without proving it.`}
                </span>
              </span>
            </label>
          </ProviderStep>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              <Shield className="h-4 w-4" aria-hidden />
              {t`Save SAML`}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !certValue.trim()}
              onClick={() =>
                void (async () => {
                  setBusy(true);
                  try {
                    await trpc.admin.saml.test.mutate({
                      idpCert: certValue.trim(),
                    });
                    toast.success(t`Certificate is valid`);
                  } catch (cause) {
                    sayAndReport(cause, errorText);
                  } finally {
                    setBusy(false);
                  }
                })()
              }
            >
              {t`Test certificate`}
            </Button>
            {clearSaved}
            <SavedHere
              saving={saving}
              at="saml"
              whole={{
                onMine: () => save(true),
                onTheirs: form.readTheirs,
              }}
            />
          </div>
        </form>
      )}
      <ConfirmDialog
        open={clearAsk}
        onOpenChange={setClearAsk}
        title={t`Clear saved SAML?`}
        description={t`The instance falls back to environment variables, if any.`}
        confirmLabel={t`Clear`}
        onConfirm={async () => {
          await trpc.admin.saml.clear.mutate();
          await refresh();
          form.forget();
        }}
      />
    </RuledSection>
  );
}

/**
 * The syslog collector (ADR 0084): the one the instance's environment
 * names, shown here, else the one saved here (ADR 0105).
 */
function SyslogSection() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const syslog = useQuery(api.admin.syslog.get.queryOptions());
  const form = useConnectionForm(syslog, trpc.admin.syslog, SYSLOG_UNTOUCHED);
  const { shown, typed } = form;
  const [clearAsk, setClearAsk] = useState(false);
  // One change at a time; a refusal is said, and the page stays usable.
  const { busy, run } = useAct();
  const saving = useSaving();
  const stored = shown?.configured ? shown : null;
  const leave = useLeaveGuard(
    typedOver(
      [typed.host, stored?.host],
      [typed.port, stored?.port ?? 6514],
      [typed.authority, ""],
    ),
  );

  if (unreadable(syslog)) {
    return <LoadFailed error={syslog.error} />;
  }
  if (!shown)
    return (
      <Loading>
        <SkeletonSections sections={1} />
      </Loading>
    );
  const data = shown;

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.admin.syslog.get.queryKey(),
    });
  const sendTest = () =>
    run(async () => {
      await trpc.admin.syslog.test.mutate();
      toast.success(t`Test event sent`);
    });
  const testButton = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => void sendTest()}
    >
      {t`Send test event`}
    </Button>
  );
  const clearButton = (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={() => setClearAsk(true)}
    >
      {t`Remove the saved collector`}
    </Button>
  );
  const held = data.configured && data.source === "environment";
  const savedHost = data.configured && !held ? data.host : "";
  const savedPort = data.configured && !held ? String(data.port) : "6514";
  const hostValue = typed.host ?? savedHost;
  const portValue = typed.port ?? savedPort;
  const authority = typed.authority ?? "";
  const keepsAuthority = data.configured && !held && data.ownAuthority;

  /** Saves it over the one this page shows, or `over` whichever is kept now. */
  const save = (over = false) =>
    run(async () => {
      await saving.save("syslog", async () => {
        await form.save(
          {
            host: hostValue.trim(),
            port: Number(portValue),
            ...(authority.trim() ? { ca: authority.trim() } : {}),
          },
          over,
        );
        await refresh();
        form.forget();
      });
    });

  return (
    <RuledSection
      id="connection-syslog"
      title={t`Syslog collector`}
      description={t`The same events, as syslog over TLS, to a collector of your network.`}
    >
      {leave.guard}
      {data.configured && held ? (
        <HeldByEnvironment
          saved={data.saved}
          values={[
            [t`Host`, data.host],
            [t`Port`, String(data.port)],
            [
              t`Certificate verified against`,
              data.ownAuthority
                ? t`The system's authorities, and one given with the instance`
                : t`The system's authorities`,
            ],
          ]}
        >
          {testButton}
          {data.saved ? clearButton : null}
        </HeldByEnvironment>
      ) : (
        <form
          className="flex max-w-lg flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor="syslog-host">{t`Host`}</Label>
            <Input
              id="syslog-host"
              required
              autoComplete="off"
              placeholder="logs.example.org"
              value={hostValue}
              onChange={(event) => form.change({ host: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="syslog-port">{t`Port`}</Label>
            <Input
              id="syslog-port"
              type="number"
              required
              min={1}
              max={65535}
              className="w-32"
              value={portValue}
              onChange={(event) => form.change({ port: event.target.value })}
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="syslog-authority">
              {t`Certificate authority (PEM), if the system does not know the collector's`}
            </Label>
            <Textarea
              id="syslog-authority"
              rows={4}
              placeholder={
                keepsAuthority
                  ? t`Leave blank to keep the current certificate`
                  : "-----BEGIN CERTIFICATE-----"
              }
              value={authority}
              onChange={(event) =>
                form.change({ authority: event.target.value })
              }
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t`Saved once the collector took a test event, over TLS with its certificate verified. An address of a private network is refused unless private networks are allowed, under Notifications.`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              <Cable className="h-4 w-4" aria-hidden />
              {t`Save syslog collector`}
            </Button>
            {data.configured ? testButton : null}
            {data.saved ? clearButton : null}
            <SavedHere
              saving={saving}
              at="syslog"
              whole={{
                onMine: () => save(true),
                onTheirs: form.readTheirs,
              }}
            />
          </div>
        </form>
      )}
      <ConfirmDialog
        open={clearAsk}
        onOpenChange={setClearAsk}
        title={t`Remove the saved collector?`}
        description={t`Events stop going to it. One the instance's environment names stays in force.`}
        confirmLabel={t`Remove`}
        onConfirm={async () => {
          await trpc.admin.syslog.clear.mutate();
          await refresh();
          form.forget();
        }}
      />
    </RuledSection>
  );
}

function SiemSection() {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const siem = useQuery(api.admin.siem.get.queryOptions());
  const form = useConnectionForm(siem, trpc.admin.siem, SIEM_UNTOUCHED);
  const { shown, typed } = form;
  const [clearAsk, setClearAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useSaving();
  const leave = useLeaveGuard(
    typedOver([typed.url, shown?.url], [typed.secret, ""]),
  );

  async function refresh() {
    await queryClient.invalidateQueries({
      queryKey: api.admin.siem.get.queryKey(),
    });
  }

  if (unreadable(siem)) {
    return <LoadFailed error={siem.error} />;
  }
  if (!shown)
    return (
      <Loading>
        <SkeletonSections sections={1} />
      </Loading>
    );

  const urlValue = typed.url ?? shown.url ?? "";
  const secret = typed.secret ?? "";

  /** Saves it over the one this page shows, or `over` whichever is kept now. */
  async function save(over = false) {
    setBusy(true);
    await saving.save("siem", async () => {
      await form.save(
        { url: urlValue.trim(), ...(secret ? { secret } : {}) },
        over,
      );
      await refresh();
      form.forget();
    });
    setBusy(false);
  }

  return (
    <RuledSection
      id="connection-siem"
      title={t`SIEM webhook`}
      description={t`Optional HTTPS endpoint that receives selected sign-in and administration events. The body never includes an email, password, or token. An address of a private network is refused unless private networks are allowed, under Notifications.`}
    >
      {leave.guard}
      <form
        className="flex max-w-lg flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="flex flex-col gap-1">
          <Label htmlFor="siem-url">{t`HTTPS URL`}</Label>
          <Input
            id="siem-url"
            required
            autoComplete="off"
            placeholder="https://siem.example.org/hooks/tableurdb"
            value={urlValue}
            onChange={(event) => form.change({ url: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="siem-secret">{t`Signing secret`}</Label>
          <Input
            id="siem-secret"
            type="password"
            autoComplete="new-password"
            required={!shown.hasSecret}
            minLength={16}
            placeholder={
              shown.hasSecret
                ? t`Leave blank to keep the current secret`
                : undefined
            }
            value={secret}
            onChange={(event) => form.change({ secret: event.target.value })}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={busy}>
            <Cable className="h-4 w-4" aria-hidden />
            {t`Save SIEM webhook`}
          </Button>
          {shown.configured ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void (async () => {
                    setBusy(true);
                    try {
                      await trpc.admin.siem.test.mutate();
                      toast.success(t`Test event sent`);
                    } catch (cause) {
                      sayAndReport(cause, errorText);
                    } finally {
                      setBusy(false);
                    }
                  })()
                }
              >
                {t`Send test event`}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setClearAsk(true)}
              >
                {t`Clear SIEM webhook`}
              </Button>
            </>
          ) : null}
          <SavedHere
            saving={saving}
            at="siem"
            whole={{
              onMine: () => save(true),
              onTheirs: form.readTheirs,
            }}
          />
        </div>
      </form>
      <ConfirmDialog
        open={clearAsk}
        onOpenChange={setClearAsk}
        title={t`Clear SIEM webhook?`}
        description={t`No further auth events are posted until you configure it again.`}
        confirmLabel={t`Clear`}
        onConfirm={async () => {
          await trpc.admin.siem.clear.mutate();
          await refresh();
          form.forget();
        }}
      />
    </RuledSection>
  );
}
