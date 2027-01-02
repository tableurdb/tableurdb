import {
  Button,
  Input,
  Label,
  Loading,
  sectionHeading,
  Select,
  SkeletonSections,
  Spinner,
  Textarea,
  useReadOnly,
} from "@tableurdb/ui";
import {
  INSTANCE_LOGO_MAX_BYTES,
  INSTANCE_LOGO_TYPES,
  LOCALES,
  LOCALE_ENDONYMS,
  MAIL_INVITATION_KEYS,
  MAIL_SIGNATURE_KEYS,
  PRODUCT_NAME,
  isLocale,
  type InstanceSettings,
  type InstanceSettingsChange,
  type Locale,
} from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImageUp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { trpc, useTRPC } from "../../lib/trpc";
import { BrandMark } from "../brand/brand-mark";
import { instanceLogoUrl } from "../brand/instance-mark";
import { Refused } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { SavedHere, useSaving, type Saving } from "../shell/save-state";
import { settingsChanged } from "./settings-changed";
import { sayAndReport } from "../../lib/act";

/** A file's bytes as base64, the form the logo travels in. */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("unreadable file"));
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * How the instance presents itself (ADR 0072): its name, logo and note on
 * the screens, and the name, signature and invitation note of its mail.
 */
export function IdentityTab() {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const settings = useQuery(api.admin.settings.queryOptions());

  async function refresh() {
    await Promise.all(
      [api.admin.settings, api.auth.instance].map((procedure) =>
        queryClient.invalidateQueries({ queryKey: procedure.queryKey() }),
      ),
    );
  }
  const saving = useSaving();
  /** Saves one form's change, said beside its button. */
  function save(at: string, patch: InstanceSettingsChange) {
    return saving.save(at, async () => {
      await trpc.admin.updateSettings.mutate(patch);
      await refresh();
    });
  }

  if (unreadable(settings)) {
    return <LoadFailed error={settings.error} />;
  }
  if (!settings.data)
    return (
      <Loading>
        <SkeletonSections />
      </Loading>
    );
  const saved = settings.data;
  return (
    <div className="flex max-w-lg flex-col gap-8">
      <section
        className="flex flex-col gap-4"
        aria-labelledby="identity-screens"
      >
        <h2 id="identity-screens" className={sectionHeading()}>
          {t`On the screens`}
        </h2>
        <ScreensForm
          key={`${saved.instanceName ?? ""}\n${saved.signInMessage ?? ""}`}
          name={saved.instanceName}
          message={saved.signInMessage}
          onSave={(patch) => save("screens", patch)}
          status={<SavedHere saving={saving} at="screens" />}
        />
        <LogoSetting logo={saved.logo} onChanged={refresh} saving={saving} />
      </section>
      <section className="flex flex-col gap-4" aria-labelledby="identity-mail">
        <h2 id="identity-mail" className={sectionHeading()}>
          {t`In mail`}
        </h2>
        <MailForm
          key={[
            saved.mailSenderName,
            ...LOCALES.flatMap((locale) => [
              saved[MAIL_SIGNATURE_KEYS[locale]],
              saved[MAIL_INVITATION_KEYS[locale]],
            ]),
          ].join("\n")}
          saved={saved}
          onSave={(patch) => save("mail", patch)}
          status={<SavedHere saving={saving} at="mail" />}
        />
      </section>
    </div>
  );
}

/** A field with its label above and its hint below. */
function Field(props: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={props.id}>{props.label}</Label>
      {props.children}
      {props.hint ? (
        <p id={`${props.id}-hint`} className="text-xs text-muted-foreground">
          {props.hint}
        </p>
      ) : null}
    </div>
  );
}

function ScreensForm(props: {
  name: string | null;
  message: string | null;
  onSave: (patch: InstanceSettingsChange) => Promise<boolean>;
  status: ReactNode;
}) {
  const { t } = useLingui();
  const [name, setName] = useState(props.name ?? "");
  const [message, setMessage] = useState(props.message ?? "");
  const changed =
    name.trim() !== (props.name ?? "") ||
    message.trim() !== (props.message ?? "");
  const leave = useLeaveGuard(changed);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void props.onSave(
          settingsChanged(
            { instanceName: props.name, signInMessage: props.message },
            {
              instanceName: name.trim() || null,
              signInMessage: message.trim() || null,
            },
          ),
        );
      }}
    >
      {leave.guard}
      <Field
        id="identity-name"
        label={t`Name`}
        hint={t`Shown on the sign-in pages, at the top of the app, in the browser's tab, and in mail. Empty: ${PRODUCT_NAME}.`}
      >
        <Input
          id="identity-name"
          value={name}
          maxLength={80}
          placeholder={PRODUCT_NAME}
          aria-describedby="identity-name-hint"
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field
        id="identity-message"
        label={t`Note on the sign-in pages`}
        hint={t`Under the name, for everyone who opens the sign-in pages, before they sign in: who the instance is for, whom to ask for an account.`}
      >
        <Textarea
          id="identity-message"
          rows={3}
          maxLength={500}
          value={message}
          aria-describedby="identity-message-hint"
          onChange={(event) => setMessage(event.target.value)}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={!changed}>
          {t`Save the name and the note`}
        </Button>
        {props.status}
      </div>
    </form>
  );
}

function LogoSetting(props: {
  logo: string | null;
  onChanged: () => Promise<void>;
  saving: Saving;
}) {
  const { t } = useLingui();
  const readOnly = useReadOnly();
  const busy = props.saving.marks.get("logo")?.status === "saving";
  const off = busy || readOnly;

  /** Changes the logo; how it went is said under its buttons. */
  function act(change: () => Promise<unknown>) {
    return props.saving.save("logo", async () => {
      await change();
      await props.onChanged();
    });
  }
  function upload(file: File) {
    return act(async () => {
      const known = (INSTANCE_LOGO_TYPES as readonly string[]).includes(
        file.type,
      );
      if (!known || file.size < 1 || file.size > INSTANCE_LOGO_MAX_BYTES) {
        throw new Refused(
          t`A logo is a PNG, JPEG, or WebP image of 256 KiB at most`,
        );
      }
      const data = await readBase64(file);
      await trpc.admin.setLogo.mutate({ data });
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <span id="identity-logo-label" className="text-sm font-medium">
        {t`Logo`}
      </span>
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md border border-border bg-card">
          {props.logo ? (
            <img
              src={instanceLogoUrl(props.logo)}
              alt={t`The logo in use`}
              className="h-8 w-8 object-contain"
            />
          ) : (
            <BrandMark className="h-8 w-8" title={PRODUCT_NAME} />
          )}
        </span>
        <label
          className={`inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm font-medium focus-within:outline-2 focus-within:outline-ring ${
            off
              ? "cursor-not-allowed opacity-60"
              : "cursor-pointer hover:bg-muted"
          }`}
        >
          {busy ? <Spinner /> : <ImageUp className="h-4 w-4" aria-hidden />}
          {props.logo ? t`Choose another image` : t`Choose an image`}
          <input
            type="file"
            accept={INSTANCE_LOGO_TYPES.join(",")}
            className="sr-only"
            disabled={off}
            aria-describedby="identity-logo-hint"
            onChange={(event) => {
              const chosen = event.target.files?.[0];
              if (chosen) void upload(chosen);
              event.target.value = "";
            }}
          />
        </label>
        <Button
          size="sm"
          variant="ghost"
          disabled={!props.logo || busy}
          onClick={() => void act(() => trpc.admin.removeLogo.mutate())}
        >
          {t`Remove the logo`}
        </Button>
      </div>
      <p id="identity-logo-hint" className="text-xs text-muted-foreground">
        {t`A PNG, JPEG, or WebP image of 256 KiB at most. It is drawn small, in a square, wherever the mark above is: a symbol reads better than a name written out.`}
      </p>
      <SavedHere saving={props.saving} at="logo" />
    </div>
  );
}

type MailTexts = Record<Locale, { signature: string; invitation: string }>;

function mailTextsOf(
  saved: Pick<
    InstanceSettings,
    (typeof MAIL_SIGNATURE_KEYS)[Locale] | (typeof MAIL_INVITATION_KEYS)[Locale]
  >,
): MailTexts {
  return Object.fromEntries(
    LOCALES.map((locale) => [
      locale,
      {
        signature: saved[MAIL_SIGNATURE_KEYS[locale]] ?? "",
        invitation: saved[MAIL_INVITATION_KEYS[locale]] ?? "",
      },
    ]),
  ) as MailTexts;
}

function MailForm(props: {
  saved: Pick<
    InstanceSettings,
    | "instanceName"
    | "mailSenderName"
    | (typeof MAIL_SIGNATURE_KEYS)[Locale]
    | (typeof MAIL_INVITATION_KEYS)[Locale]
  > & { smtpReady: boolean };
  onSave: (patch: InstanceSettingsChange) => Promise<boolean>;
  status: ReactNode;
}) {
  const { t, i18n } = useLingui();
  const errorText = useErrorText();
  const { saved } = props;
  const [sender, setSender] = useState(saved.mailSenderName ?? "");
  const [texts, setTexts] = useState(() => mailTextsOf(saved));
  const [shown, setShown] = useState<Locale>(
    isLocale(i18n.locale) ? i18n.locale : "en",
  );
  const [testing, setTesting] = useState(false);
  const changed =
    sender.trim() !== (saved.mailSenderName ?? "") ||
    LOCALES.some((locale) => {
      const signature = texts[locale].signature.trim();
      const invitation = texts[locale].invitation.trim();
      return (
        signature !== (saved[MAIL_SIGNATURE_KEYS[locale]] ?? "") ||
        invitation !== (saved[MAIL_INVITATION_KEYS[locale]] ?? "")
      );
    });
  const leave = useLeaveGuard(changed);
  function setText(
    locale: Locale,
    field: "signature" | "invitation",
    value: string,
  ) {
    setTexts((current) => ({
      ...current,
      [locale]: { ...current[locale], [field]: value },
    }));
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const typed: Partial<InstanceSettings> = {
          mailSenderName: sender.trim() || null,
        };
        for (const locale of LOCALES) {
          typed[MAIL_SIGNATURE_KEYS[locale]] =
            texts[locale].signature.trim() || null;
          typed[MAIL_INVITATION_KEYS[locale]] =
            texts[locale].invitation.trim() || null;
        }
        void props.onSave(settingsChanged(saved, typed));
      }}
    >
      {leave.guard}
      <Field
        id="identity-sender"
        label={t`Sender name`}
        hint={t`The name before the sender's address. Empty: the instance's name, and without one the address alone.`}
      >
        <Input
          id="identity-sender"
          value={sender}
          maxLength={80}
          placeholder={saved.instanceName ?? ""}
          aria-describedby="identity-sender-hint"
          onChange={(event) => setSender(event.target.value)}
        />
      </Field>
      <Field
        id="identity-mail-language"
        label={t`Language`}
        hint={t`The signature and the invitation note of this language. Saving keeps every language.`}
      >
        <Select
          id="identity-mail-language"
          value={shown}
          aria-describedby="identity-mail-language-hint"
          onChange={(event) => {
            const next = event.target.value;
            if (isLocale(next)) setShown(next);
          }}
        >
          {LOCALES.map((locale) => (
            <option key={locale} value={locale}>
              {LOCALE_ENDONYMS[locale]}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        id="identity-signature"
        label={t`Signature`}
        hint={t`Closes every mail the instance writes, in the language of the mail: who sends it, how to reach them. Mail an automation or a webhook sends keeps the text its author wrote.`}
      >
        <Textarea
          id="identity-signature"
          rows={3}
          maxLength={1000}
          value={texts[shown].signature}
          aria-describedby="identity-signature-hint"
          onChange={(event) => setText(shown, "signature", event.target.value)}
        />
      </Field>
      <Field
        id="identity-invitation"
        label={t`Note in invitations`}
        hint={t`Added to an invitation to a base, between the name of who invites and the link. The link and the day it expires are always there.`}
      >
        <Textarea
          id="identity-invitation"
          rows={3}
          maxLength={2000}
          value={texts[shown].invitation}
          aria-describedby="identity-invitation-hint"
          onChange={(event) => setText(shown, "invitation", event.target.value)}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={!changed}>
          {t`Save the mail settings`}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!saved.smtpReady || testing || changed}
          onClick={() =>
            void (async () => {
              setTesting(true);
              try {
                const sent = await trpc.admin.sendTestMail.mutate();
                toast.success(t`Test email sent to ${{ to: sent.to }}`);
              } catch (cause) {
                sayAndReport(cause, errorText);
              } finally {
                setTesting(false);
              }
            })()
          }
        >
          {t`Send me a test email`}
        </Button>
        {props.status}
      </div>
      {saved.smtpReady ? null : (
        <p className="text-xs text-muted-foreground">
          {t`The instance sends no email yet: set it up under Connections.`}
        </p>
      )}
    </form>
  );
}
