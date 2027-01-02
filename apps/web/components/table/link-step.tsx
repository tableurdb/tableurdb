import { LINK_KEY, type AutomationStep } from "@tableurdb/core";
import { Label, notice, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useErrorText } from "../../lib/errors";
import { useTRPC } from "../../lib/trpc";
import { PartMissing, usePart } from "./automation-part";
import { LinkLives } from "./link-lives";
import { SignedInOnly } from "./signed-in-only";

type LinkStep = Extract<AutomationStep, { type: "make_link" }>;

/**
 * The step that makes a link by which its row is completed (ADR 0267): the
 * form it opens, how long, and what the texts after it call it.
 */
export function LinkStepEditor(props: {
  at: string;
  action: LinkStep;
  /** The table whose row it opens: a loop's own, or the automation's. */
  tableId: string;
  onChange: (action: LinkStep) => void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const errorText = useErrorText();
  const { action, at } = props;
  const form = usePart(at, "form");
  const views = useQuery(
    api.catalog.views.queryOptions({ tableId: props.tableId }),
  );
  // The instance's rule for public links (ADR 0043).
  const instance = useQuery(api.auth.instance.queryOptions());
  const rule = instance.data?.publicLinks;
  // A form of one's own is nobody else's to open.
  const forms = (views.data?.views ?? []).filter(
    (view) => view.viewType === "form" && !view.personal,
  );
  const chosen = forms.find((view) => view.id === action.viewId);
  const life = `${form.id}-days`;
  return (
    <div className="flex flex-col gap-2 text-xs">
      <p className="text-muted-foreground">
        {t`Whoever has the link opens this form filled in with what the row holds, and their answer changes the row, under your name. ${{ key: `{{${LINK_KEY}}}` }} puts its address in the texts of the actions after this one.`}
      </p>
      {rule === "off" || rule === "password" ? (
        <p role="status" className={notice()}>
          {rule === "off"
            ? t`An administrator turned public links off on this instance. Links made before no longer open.`
            : t`This instance asks a password of every public link, and an automation has none to give.`}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor={form.id}>{t`Form`}</Label>
          <Select
            {...form.props}
            className="h-8 w-56 text-xs"
            value={action.viewId}
            onChange={(event) =>
              props.onChange({ ...action, viewId: event.target.value })
            }
          >
            {action.viewId === "" ? (
              <option value="">{t`Choose a form`}</option>
            ) : chosen ? null : (
              <option value={action.viewId}>
                {views.isSuccess ? t`No longer there` : "…"}
              </option>
            )}
            {forms.map((view) => (
              <option key={view.id} value={view.id}>
                {view.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex max-w-full flex-col gap-1">
          <Label htmlFor={life}>{t`Expiry`}</Label>
          <Select
            id={life}
            className="h-8 w-auto max-w-full min-w-56 text-xs"
            value={String(action.days ?? "")}
            onChange={(event) => {
              const { days: _days, ...rest } = action;
              props.onChange(
                event.target.value
                  ? { ...rest, days: Number(event.target.value) }
                  : rest,
              );
            }}
          >
            <LinkLives />
          </Select>
        </div>
      </div>
      <PartMissing
        at={at}
        part="form"
        {...(views.data && forms.length === 0
          ? {
              wrong: t`This table has no form yet: add a form view with the fields to have filled in.`,
            }
          : {})}
      />
      {chosen && !chosen.config.form?.fields?.length ? (
        <p role="status" className={notice()}>
          {errorText({ code: "form_asks_all" })}
        </p>
      ) : null}
      <SignedInOnly
        checked={action.signedInOnly === true}
        askedBy={rule === "signed_in" ? "instance" : null}
        form
        onChange={(checked) => {
          const { signedInOnly: _only, ...rest } = action;
          props.onChange(checked ? { ...rest, signedInOnly: true } : rest);
        }}
      />
    </div>
  );
}
