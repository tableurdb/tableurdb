import { partHeading } from "@tableurdb/ui";
import type { AutomationTrigger } from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { useErrorText } from "../../lib/errors";
import { useWhen } from "../../lib/i18n";
import type { RouterOutputs } from "../../lib/trpc";
import { ScriptLog, useStepName } from "./automation-runs";
import { RowLink } from "./row-link";
import { loopSizes, stepPlaceAndKind } from "./run-steps";
import { useTableFrame } from "./table-page";

export type Trial = RouterOutputs["automations"]["try"];
type Would = NonNullable<Trial["steps"][number]["would"]>;

/** Brings the trial into view once, as it comes under the buttons that asked for it. */
const showOnce = (node: HTMLElement | null) =>
  node?.scrollIntoView({ block: "nearest" });

/**
 * What a trial would have done, step by step, on which row, and how far it
 * went. Drawn anew at each trial: its caller gives it a key of its own.
 */
export function TrialResult(props: {
  trial: Trial;
  trigger: AutomationTrigger["type"];
  /** Whether the automation on screen is no longer the one tried. */
  changed: boolean;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const stepName = useStepName();
  const table = useTableFrame();
  const { trial, trigger } = props;
  const sizes = loopSizes(trial.steps);
  const { failed } = trial;
  return (
    <section
      ref={showOnce}
      aria-label={t`Trial`}
      className="flex flex-col gap-2 border-t border-rule pt-4"
    >
      <h3 className={partHeading()}>{t`Trial: nothing was written or sent`}</h3>
      {trial.row ? (
        <p>
          {trial.row.meets
            ? t`On this row:`
            : trigger === "commented"
              ? t`No comment to try on yet, so its texts are empty. The row:`
              : t`No row meets the condition now, so it was tried on this one:`}{" "}
          <RowLink
            baseId={table.baseId}
            tableId={table.table.id}
            row={trial.row}
          />
        </p>
      ) : null}
      {trigger === "row_deleted" && trial.row ? (
        <p className="text-muted-foreground">
          {t`The row is still there: it was tried as if just deleted.`}
        </p>
      ) : null}
      {trial.figure ? (
        <p>
          {trial.figure.shown === ""
            ? t`There is no figure now, as no row gives one: it was tried as if it had passed the value.`
            : trial.figure.past
              ? t`The figure is ${{ figure: trial.figure.shown }} now, past the value.`
              : t`The figure is ${{ figure: trial.figure.shown }} now, not past the value: it was tried as if it were.`}
        </p>
      ) : null}
      {trigger === "webhook" ? (
        <p className="text-muted-foreground">
          {t`No call was received: the values its body would give are empty.`}
        </p>
      ) : null}
      <p className={trial.status === "failed" ? "text-danger" : undefined}>
        {trial.status === "success"
          ? failed > 0
            ? plural(failed, {
                one: "# action would fail, and the automation would go on.",
                other: "# actions would fail, and the automation would go on.",
              })
            : t`Every step would succeed.`
          : trial.steps.length > 0
            ? t`It would stop at the step that fails.`
            : errorText(trial.error ?? "")}
      </p>
      {trial.steps.length > 0 ? (
        <ol aria-label={t`Steps of the trial`} className="flex flex-col gap-3">
          {trial.steps.map((step, index) => (
            <li
              key={`${step.type}:${String(index)}`}
              className="flex flex-col gap-1"
            >
              <p className="font-medium">
                {stepName(step.type, sizes)}
                {step.ok ? null : (
                  <span className="text-danger">{` · ${t`Failed`}`}</span>
                )}
              </p>
              {step.row ? (
                <p className="text-xs">
                  <RowLink
                    baseId={table.baseId}
                    tableId={step.row.tableId}
                    row={{ id: step.row.id, title: step.row.title ?? null }}
                  />
                </p>
              ) : null}
              {step.error ? (
                <p className="text-xs text-danger">{errorText(step.error)}</p>
              ) : null}
              {step.would ? (
                <WouldDo type={step.type} would={step.would} />
              ) : null}
              <ScriptLog steps={[step]} />
            </li>
          ))}
        </ol>
      ) : null}
      {trial.more > 0 ? (
        <p className="text-muted-foreground">
          {plural(trial.more, {
            one: "# more step is not listed here.",
            other: "# more steps are not listed here.",
          })}
        </p>
      ) : null}
      {props.changed ? (
        <p className="text-warning">
          {t`The automation has changed since this trial.`}
        </p>
      ) : null}
    </section>
  );
}

/** What one step would have written, sent or called, line by line. */
function WouldDo({ type, would }: { type: string; would: Would }) {
  const { t } = useLingui();
  const { kind, detail } = stepPlaceAndKind(type);
  const when = useWhen();
  const lines: Array<{ label: string; value: ReactNode }> = [
    ...(would.automation === undefined
      ? []
      : [{ label: t`Automation`, value: would.automation }]),
    ...(would.table === undefined
      ? []
      : [{ label: t`Table`, value: would.table }]),
    ...(would.form === undefined
      ? []
      : [{ label: t`Form`, value: would.form }]),
    ...(would.address === undefined
      ? []
      : [
          {
            label: t`Address`,
            value: would.method
              ? `${would.method} ${would.address}`
              : would.address,
          },
        ]),
    ...(would.headers?.length
      ? [
          {
            label: t`HTTP headers (their names)`,
            value: would.headers.join(", "),
          },
        ]
      : []),
    ...(would.to === undefined
      ? []
      : [{ label: t`Recipients`, value: would.to.join(", ") || t`nobody` }]),
    ...(would.cc === undefined
      ? []
      : [{ label: t`Copy to`, value: would.cc.join(", ") }]),
    ...(would.replyTo === undefined
      ? []
      : [{ label: t`Replies go to`, value: would.replyTo }]),
    ...(would.subject === undefined
      ? []
      : [
          {
            label: kind === "send_email" ? t`Subject` : t`Title`,
            value: would.subject,
          },
        ]),
    ...(would.text === undefined
      ? []
      : [
          {
            label:
              kind === "call_webhook"
                ? t`Request body`
                : kind === "answer"
                  ? t`Answer`
                  : t`Message`,
            value: would.text,
          },
        ]),
    ...(would.until === undefined
      ? []
      : [
          {
            label: detail === "most" ? t`Goes on at the latest` : t`Goes on`,
            value: when.instant(would.until),
          },
        ]),
    ...(would.files === undefined
      ? []
      : [{ label: t`Files attached`, value: would.files.join(", ") }]),
    ...(would.values ?? []).map(({ field, value }) => ({
      label: field,
      value,
    })),
  ];
  return (
    <>
      <WouldList lines={lines} />
      {would.made ? (
        <p className="text-xs text-muted-foreground">
          {t`Called for real, since GET only reads.`}
        </p>
      ) : null}
      {would.gives ? (
        <>
          <p className="text-xs">{t`The actions after it can write:`}</p>
          <WouldList
            lines={would.gives.map(({ key, value }) => ({
              label: <code>{`{{${key}}}`}</code>,
              value,
            }))}
          />
        </>
      ) : null}
    </>
  );
}

/** What a step holds or gives, each with its name. */
function WouldList(props: {
  lines: Array<{ label: ReactNode; value: ReactNode }>;
}) {
  const { t } = useLingui();
  return (
    <dl className="grid grid-cols-1 gap-x-3 gap-y-1 border-l-2 border-rule pl-3 text-xs sm:grid-cols-[10rem_minmax(0,1fr)]">
      {props.lines.map((line, index) => (
        <div key={index} className="contents">
          <dt className="break-words text-muted-foreground">{line.label}</dt>
          <dd className="break-words whitespace-pre-wrap">
            {line.value || (
              <span className="text-muted-foreground">{t`empty`}</span>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
