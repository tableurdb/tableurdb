import {
  Button,
  Input,
  Label,
  Loading,
  notice,
  Select,
  SkeletonRows,
  textLink,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { intlLocale } from "../../lib/format";
import { useNeeds } from "../../lib/form-needs";
import { useLocale } from "../../lib/i18n";
import { trpc, useTRPC } from "../../lib/trpc";
import { ConfirmDialog, Refusal } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { LoadFailed } from "../shell/load-failed";
import { RuledSection } from "../shell/notebook-page";
import {
  attributeKeyOf,
  claimOf,
  firstNamed,
  SCIM_FIELDS,
  scimFieldOf,
  SIGN_ON_CLAIM,
  sourceOf,
  useScimFieldLabel,
} from "./attributes";
import { ownValue } from "@tableurdb/core";
import { sayAndReport } from "../../lib/act";

/**
 * The attributes an instance knows of a person (ADR 0142): what a row
 * rule may name as the reader's own, a ward or a department. Each
 * account's values are set on its page, or sent by the identity provider:
 * as it provisions the account, for an attribute bound to a field of
 * SCIM's enterprise extension, or as it signs the person in, for one bound
 * to a claim (ADR 0234).
 */
export function AttributesTab() {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const scimLabel = useScimFieldLabel();
  const { locale } = useLocale();
  const listed = useQuery(api.admin.attributes.list.queryOptions());
  const providers = useQuery(api.session.providers.queryOptions());
  const [label, setLabel] = useState("");
  const [scimField, setScimField] = useState("");
  const [claim, setClaim] = useState("");
  /** The claim being typed for an attribute of the list, by its key. */
  const [claims, setClaims] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<{
    key: string;
    label: string;
    holders: number;
    /** The names of the bases whose rules name it. */
    bases: string[];
  } | null>(null);
  const needs = useNeeds();
  // A claim's name typed and not kept is something to lose, as a new name is.
  const typing = Object.entries(claims).some(
    ([key, text]) =>
      text.trim() !==
      (listed.data?.attributes.find((attribute) => attribute.key === key)
        ?.claim ?? ""),
  );
  const leave = useLeaveGuard(
    label.trim() !== "" || scimField !== "" || typing,
  );

  if (unreadable(listed)) {
    return <LoadFailed error={listed.error} />;
  }
  if (!listed.data)
    return (
      <Loading>
        <SkeletonRows />
      </Loading>
    );

  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: api.admin.attributes.list.queryKey(),
    });

  async function add() {
    const name = label.trim();
    const key = attributeKeyOf(name);
    const ready = needs.met([
      {
        missing: !name,
        say: t`Give the attribute a name.`,
        field: "attribute-label",
      },
      {
        missing: name !== "" && key === null,
        say: t`Start the name with a letter from A to Z.`,
        field: "attribute-label",
      },
      {
        missing: scimField === SIGN_ON_CLAIM && claimOf(claim) === null,
        say: claimNeeded,
        field: "attribute-claim",
      },
    ]);
    if (!ready || key === null) return;
    const made = {
      key,
      label: name,
      scimField: scimFieldOf(scimField),
      claim: scimField === SIGN_ON_CLAIM ? claimOf(claim) : null,
    };
    setBusy(true);
    try {
      await trpc.admin.attributes.create.mutate(made);
      setLabel("");
      setScimField("");
      setClaim("");
      await refresh();
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
    setBusy(false);
  }

  const forget = (key: string) =>
    setClaims((typed) =>
      Object.fromEntries(Object.entries(typed).filter(([at]) => at !== key)),
    );

  /** Binds an attribute to a field of SCIM, to a claim, or to neither. */
  async function bind(
    attribute: { key: string; label: string },
    source: { field: string } | { claim: string },
  ) {
    const bound = {
      key: attribute.key,
      label: attribute.label,
      scimField: "field" in source ? scimFieldOf(source.field) : null,
      claim: "claim" in source ? source.claim : null,
    };
    try {
      await trpc.admin.attributes.update.mutate(bound);
      forget(attribute.key);
      await refresh();
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  /** A choice in an attribute's list: a claim is typed before it is kept. */
  function choose(
    attribute: { key: string; label: string; claim: string | null },
    value: string,
  ) {
    if (value === SIGN_ON_CLAIM) {
      setClaims({ ...claims, [attribute.key]: attribute.claim ?? "" });
      return;
    }
    void bind(attribute, { field: value });
  }

  /** Asked with what goes with it: the bases whose rules name it. */
  async function askRemoval(attribute: {
    key: string;
    label: string;
    holders: number;
  }) {
    try {
      const { bases } = await trpc.admin.attributes.ruledBases.query({
        key: attribute.key,
      });
      setRemoving({ ...attribute, bases: bases.map((base) => base.name) });
    } catch (cause) {
      sayAndReport(cause, errorText);
    }
  }

  /** What stops working with an attribute removed, base by base. */
  function closedWith(names: readonly string[]): string {
    const count = names.length;
    if (count === 0) return t`No rule names it.`;
    const { first, more } = firstNamed(names);
    const bases = new Intl.ListFormat(intlLocale(locale)).format(
      more === 0
        ? first
        : [...first, plural(more, { one: "# other", other: "# others" })],
    );
    return plural(count, {
      one: `A rule of the base ${bases} names it: that condition keeps no row from then on. Its owners are told.`,
      other: `Rules of the bases ${bases} name it: those conditions keep no row from then on. Their owners are told.`,
    });
  }

  // A claim comes with a sign-in through one of these two, never GitHub's.
  const unsent =
    providers.data !== undefined &&
    !providers.data.oidc &&
    !providers.data.saml &&
    (scimField === SIGN_ON_CLAIM ||
      Object.keys(claims).length > 0 ||
      listed.data.attributes.some((attribute) => attribute.claim !== null));

  const claimNeeded = t`Name the claim your identity provider sends: no space, 200 characters at most.`;
  const sources = (
    <>
      <option value="">{t`Not sent (set here)`}</option>
      {SCIM_FIELDS.map((field) => (
        <option key={field} value={field}>
          {scimLabel(field)}
        </option>
      ))}
      <option value={SIGN_ON_CLAIM}>{t`A claim at sign-in`}</option>
    </>
  );

  return (
    <div className="flex max-w-3xl flex-col gap-4 text-sm">
      <RuledSection
        title={t`Attributes of a person`}
        description={t`What a row rule may name as the reader's own: a ward, a branch, a department. Someone without a value reaches no row by such a rule. Each account's values are set on its page, or sent by your identity provider: as it provisions accounts (SCIM), for an attribute bound to one of its fields, or each time it signs a person in (OpenID Connect, SAML), for one bound to a claim.`}
      >
        {listed.data.attributes.length === 0 ? (
          <p className="text-muted-foreground">{t`No attribute yet.`}</p>
        ) : (
          <ul className="divide-y divide-border rounded-sm border border-border">
            {listed.data.attributes.map((attribute) => (
              <li
                key={attribute.key}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
              >
                {/* On a phone the name keeps its line, over what it is set by. */}
                <div className="min-w-0 flex-1 basis-32 max-md:basis-full">
                  <p className="font-medium break-words">{attribute.label}</p>
                  <p className="text-xs text-muted-foreground">
                    <code>{attribute.key}</code>
                    {" · "}
                    {plural(attribute.holders, {
                      one: "# account holds a value",
                      other: "# accounts hold a value",
                    })}
                  </p>
                </div>
                <Select
                  aria-label={t`Sent by the identity provider as`}
                  className="h-8 w-auto min-w-48 max-md:min-w-0 max-md:flex-1"
                  value={
                    ownValue(claims, attribute.key) === undefined
                      ? sourceOf(attribute)
                      : SIGN_ON_CLAIM
                  }
                  onChange={(event) => choose(attribute, event.target.value)}
                >
                  {sources}
                </Select>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t`Remove the attribute ${{ name: attribute.label }}`}
                  onClick={() => void askRemoval(attribute)}
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
                {attribute.claim !== null ||
                ownValue(claims, attribute.key) !== undefined ? (
                  <ClaimOfAttribute
                    id={`claim-${attribute.key}`}
                    name={attribute.label}
                    needed={claimNeeded}
                    kept={attribute.claim}
                    typed={ownValue(claims, attribute.key)}
                    onType={(text) =>
                      setClaims({ ...claims, [attribute.key]: text })
                    }
                    onKeep={(name) => bind(attribute, { claim: name })}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          {leave.guard}
          <div className="flex min-w-56 flex-1 flex-col gap-1">
            <Label htmlFor="attribute-label">{t`New attribute`}</Label>
            <Input
              id="attribute-label"
              placeholder={t`Ward`}
              maxLength={60}
              aria-invalid={needs.invalid("attribute-label")}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
            />
          </div>
          <Select
            aria-label={t`Sent by the identity provider as`}
            className="w-auto max-w-full min-w-48"
            value={scimField}
            onChange={(event) => setScimField(event.target.value)}
          >
            {sources}
          </Select>
          {scimField === SIGN_ON_CLAIM ? (
            <div className="flex min-w-48 flex-1 flex-col gap-1">
              <Label htmlFor="attribute-claim">{t`Claim's name`}</Label>
              <Input
                id="attribute-claim"
                placeholder="department"
                maxLength={200}
                spellCheck={false}
                autoCapitalize="none"
                aria-invalid={needs.invalid("attribute-claim")}
                aria-describedby="attribute-claim-hint"
                value={claim}
                onChange={(event) => setClaim(event.target.value)}
              />
            </div>
          ) : null}
          <Button type="submit" disabled={busy}>
            <Plus className="h-4 w-4" aria-hidden />
            {t`Add the attribute`}
          </Button>
        </form>
        {scimField === SIGN_ON_CLAIM ? (
          <ClaimHint id="attribute-claim-hint" />
        ) : null}
        <Refusal text={needs.said} />
        {unsent ? (
          <p className={notice()}>
            <Trans>
              No OpenID Connect or SAML provider is set up, so no claim is sent
              yet: set one up in{" "}
              <Link to="/admin/connections" className={textLink()}>
                Mail and sign-on
              </Link>
              .
            </Trans>
          </p>
        ) : null}
      </RuledSection>
      {removing ? (
        <ConfirmDialog
          open
          danger
          onOpenChange={(open) => !open && setRemoving(null)}
          title={t`Remove the attribute ${{ name: removing.label }}?`}
          description={
            removing.holders > 0
              ? `${t`Every account's values go with it.`} ${closedWith(removing.bases)}`
              : closedWith(removing.bases)
          }
          confirmLabel={t`Remove`}
          onConfirm={async () => {
            await trpc.admin.attributes.remove.mutate({ key: removing.key });
            setRemoving(null);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** What binding an attribute to a claim does, under the claim's field. */
function ClaimHint({ id }: { id: string }) {
  const { t } = useLingui();
  return (
    <p id={id} className="basis-full text-xs text-muted-foreground">
      {t`Each sign-in through your identity provider replaces the account's value with what this claim says, and takes the value away when the claim is missing.`}
    </p>
  );
}

/**
 * The claim an attribute of the list takes its values from: its name as
 * kept, changed in place, and kept again once it is one a provider sends.
 */
function ClaimOfAttribute(props: {
  /** The field's id, for what is said of it. */
  id: string;
  /** The attribute's name, for whoever hears the field. */
  name: string;
  /** What to say of a name no provider could send. */
  needed: string;
  kept: string | null;
  /** What is being typed, when it differs from what is kept. */
  typed: string | undefined;
  onType: (text: string) => void;
  onKeep: (claim: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const [busy, setBusy] = useState(false);
  const needs = useNeeds();
  const text = props.typed ?? props.kept ?? "";
  const name = claimOf(text);
  // Said until the name typed is one a provider could send.
  const refused = name === null ? needs.said : null;
  return (
    <form
      className="flex basis-full flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const ready = needs.met([
          { missing: name === null, say: props.needed, field: props.id },
        ]);
        if (!ready || name === null) return;
        setBusy(true);
        void props.onKeep(name).finally(() => setBusy(false));
      }}
    >
      <Input
        id={props.id}
        aria-label={t`Claim sent at sign-in for ${{ name: props.name }}`}
        aria-invalid={refused !== null || undefined}
        aria-describedby={`${props.id}-hint`}
        className="h-8 min-w-48 flex-1 font-mono text-xs"
        placeholder="department"
        maxLength={200}
        spellCheck={false}
        autoCapitalize="none"
        value={text}
        onChange={(event) => props.onType(event.target.value)}
      />
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={busy || (name !== null && name === props.kept)}
      >
        {t`Keep the claim`}
      </Button>
      <Refusal text={refused} className="mt-0 basis-full" />
      <ClaimHint id={`${props.id}-hint`} />
    </form>
  );
}
