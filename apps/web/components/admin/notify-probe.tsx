/**
 * A probe of the instance (metrics, errors, traces): one of a kind, set
 * on a card of its own, or by its operator where the instance runs.
 */
import {
  Button,
  Input,
  Label,
  Loading,
  SkeletonText,
  textLink,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC } from "../../lib/trpc";
import { RuledSection } from "../shell/notebook-page";
import {
  ProviderFieldInput,
  RemoveIntegrationDialog,
  useProviderHelp,
  useSavedNotice,
  useSaveIntegration,
  useTestText,
} from "./notify-common";
import { fieldTexts, type Integration, type Provider } from "./notify-model";
import { SavedMeanwhile, useRefusal } from "../shell/dialogs";

export function ProbeCard({
  provider,
  row,
  held,
  ready,
  title,
}: {
  provider: Provider;
  /** The probe saved on this page, if one is. */
  row: Integration | undefined;
  /** Set where the instance runs: this page does not change it. */
  held: boolean;
  /** Whether it is known yet if the probe is held. */
  ready: boolean;
  title: string;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  const providerHelp = useProviderHelp();
  const savedNotice = useSavedNotice();
  const saveIntegration = useSaveIntegration();
  const testText = useTestText();
  const [name, setName] = useState(row?.name ?? title);
  const [values, setValues] = useState(() => fieldTexts(provider.fields, row));
  const [busy, setBusy] = useState(false);
  const refusal = useRefusal();
  // The one the form shows, which someone else may have changed since.
  const [opened, setOpened] = useState(row);
  const [notice, setNotice] = useState<string | null>(null);
  const [remove, setRemove] = useState(false);

  /** Saves it over the one the form shows, or `over` any kept now. */
  function save(over = false) {
    setBusy(true);
    refusal.clear();
    return saveIntegration(
      row?.id ?? null,
      opened ?? null,
      { provider, name, events: [], schedules: [], values },
      over,
    )
      .then(async (saved) => {
        setNotice(savedNotice(saved.restartRequired, provider.id));
        setOpened(saved);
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
        const now = list.find((item) => item.provider === provider.id);
        setOpened(now);
        setName(now?.name ?? title);
        setValues(fieldTexts(provider.fields, now));
        refusal.clear();
      })
      .catch(refusal.say)
      .finally(() => setBusy(false));
  }

  function sendTest(id: string) {
    void trpc.admin.notify.test
      .mutate({ id })
      .then((result) => setNotice(testText(result)))
      .catch((error: unknown) => setNotice(errorText(error)));
  }

  return (
    <RuledSection title={title} description={providerHelp(provider.id)}>
      <p className="mb-3 text-xs text-muted-foreground">
        <a
          className={textLink()}
          href={provider.docsUrl}
          target="_blank"
          rel="noreferrer noopener"
        >
          {t`Documentation`}
        </a>
      </p>
      {!ready ? (
        <Loading>
          <SkeletonText lines={2} />
        </Loading>
      ) : held ? (
        <p className="text-xs text-muted-foreground">
          {row
            ? t`Its operator changes it where the instance is installed. What was saved on this page before is not used.`
            : t`Its operator changes it where the instance is installed.`}
        </p>
      ) : (
        <form
          className="flex max-w-lg flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={`probe-name-${provider.id}`}>{t`Name`}</Label>
            <Input
              id={`probe-name-${provider.id}`}
              required
              maxLength={80}
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          {provider.fields.map((field) => (
            <ProviderFieldInput
              key={field.key}
              field={field}
              value={values[field.key] ?? ""}
              kept={row?.secretsSet.includes(field.key) === true}
              onChange={(value) =>
                setValues((current) => ({ ...current, [field.key]: value }))
              }
            />
          ))}
          {row?.lastError ? (
            <p className="text-sm text-danger">{errorText(row.lastError)}</p>
          ) : null}
          {notice ? <p className="text-sm">{notice}</p> : null}
          <SavedMeanwhile
            refusal={refusal}
            busy={busy}
            onMine={() => save(true)}
            onTheirs={readTheirs}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {row ? t`Save changes` : t`Add integration`}
            </Button>
            {row && provider.id === "sentry" ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => sendTest(row.id)}
              >
                {t`Send a test`}
              </Button>
            ) : null}
            {row ? (
              <Button
                type="button"
                variant="danger"
                onClick={() => setRemove(true)}
              >
                {t`Remove`}
              </Button>
            ) : null}
          </div>
        </form>
      )}
      <RemoveIntegrationDialog
        id={remove && row ? row.id : null}
        onClose={() => setRemove(false)}
        onRemoved={(restartRequired) => {
          if (restartRequired) setNotice(savedNotice(true));
        }}
      />
    </RuledSection>
  );
}
