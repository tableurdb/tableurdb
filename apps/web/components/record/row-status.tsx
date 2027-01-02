import type { Locale, StatusCircuit, StatusTransition } from "@tableurdb/core";
import { stateByKey, ownValue } from "@tableurdb/core";
import { Button, cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { AlertTriangle, Lock, PenLine, Unlock } from "lucide-react";
import { cellDisplay, formatInstant } from "../../lib/format";
import { grants, type RowItem } from "../../lib/types";
import { useTable } from "../table/table-context";
import {
  allowedTransitions,
  firstSteps,
  statusSealed,
  statusShown,
} from "./row-status-model";
import { circuitWord } from "./circuit-labels";
import { useTableCircuit } from "./use-table-circuit";
import type { useTakeStep } from "./take-step";

const STATUS_LABELS: Record<string, MessageDescriptor> = {
  draft: msg`Draft`,
  submitted: msg`Submitted`,
  locked: msg`Locked`,
  signed: msg`Signed`,
};

/** Takes the steps of the row a panel shows. */
type Steps = ReturnType<typeof useTakeStep>;

/**
 * The steps out of the circuit's first state, for the menu of a row's panel
 * (`firstSteps`). None while the circuit is not read.
 */
export function useFirstSteps(
  row: RowItem | undefined,
  steps: Steps,
): Array<{ key: string; label: string; take: () => void }> {
  const { t, i18n } = useLingui();
  const table = useTable();
  const circuit = useTableCircuit(table.table.id).data;
  const submit = circuitWord(i18n, "transition", { key: "submit" });
  return firstSteps(row ?? {}, table.role, circuit).map((step) => ({
    key: step.key,
    // In a menu, "Submit" alone says too little; a name of the owner's own
    // is said as it is.
    label:
      step.key === "submit" && circuitWord(i18n, "transition", step) === submit
        ? t`Submit the row for review`
        : circuitWord(i18n, "transition", step),
    take: () => {
      if (row && circuit) void steps.take(row, circuit, step);
    },
  }));
}

/**
 * A row's status once its review has begun, and what moves it on through the
 * table's circuit. A draft is submitted from the panel's menu. On a client's
 * row, a seal locks values; drift since then shows here (ADR 0033). What a
 * step asks is drawn by the panel: a button goes as soon as the row or its
 * circuit changes, and its dialog would go with it, half written.
 */
export function RowStatus({ row, steps }: { row: RowItem; steps: Steps }) {
  const { t, i18n } = useLingui();
  const table = useTable();
  const circuitQuery = useTableCircuit(table.table.id);
  const circuit = circuitQuery.data;
  const status = row.tableurdb_status;
  if (!statusShown(row, circuit) || typeof status !== "string") return null;

  const current = circuit ? stateByKey(circuit, status) : undefined;
  const sealed = statusSealed(circuit, status);
  const external = table.table.external !== null;
  const drift = row.tableurdb_drift;
  const byName = new Map(
    table.table.columns.map((column) => [column.name, column]),
  );

  const badgeLabel = current
    ? circuitWord(i18n, "state", current)
    : i18n._(STATUS_LABELS[status] ?? msg`Draft`);
  const actions =
    circuit && table.role && grants(table.role, "rows.transition")
      ? allowedTransitions(circuit, status, table.role)
      : [];

  return (
    <section
      aria-label={t`Row status`}
      className="flex flex-col gap-2 border-b border-border px-4 py-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
            sealed
              ? "bg-primary/10 text-primary"
              : "bg-muted text-muted-foreground",
          )}
        >
          {sealed ? <Lock className="h-3.5 w-3.5" aria-hidden /> : null}
          {badgeLabel}
        </span>
        <div className="ml-auto flex flex-wrap gap-1">
          {circuit
            ? actions.map((transition) => (
                <TransitionAction
                  key={transition.key}
                  row={row}
                  circuit={circuit}
                  transition={transition}
                  drift={drift}
                  steps={steps}
                />
              ))
            : null}
        </div>
      </div>
      {row.tableurdb_signature ? (
        <p className="text-xs text-muted-foreground">
          {t`Signed by ${{ name: row.tableurdb_signature.displayName }} on ${{
            date: formatInstant(row.tableurdb_signature.signedAt, table.locale),
          }}: “${{ meaning: row.tableurdb_signature.meaning }}”`}
        </p>
      ) : null}
      {external && sealed && !drift ? (
        <p className="text-xs text-muted-foreground">
          {t`TableurDB refuses any change to this row. The client's database can still be changed by its other applications: TableurDB compares the row with its sealed values and warns if it changes.`}
        </p>
      ) : null}
      {drift ? (
        <DriftAlert
          drift={drift}
          byName={byName}
          table={table}
          locale={table.locale}
        />
      ) : null}
    </section>
  );
}

function TransitionAction(props: {
  row: RowItem;
  circuit: StatusCircuit;
  transition: StatusTransition;
  drift: RowItem["tableurdb_drift"];
  steps: Steps;
}) {
  const { i18n } = useLingui();
  const { steps } = props;
  const label = circuitWord(i18n, "transition", props.transition);
  const iconKey = props.transition.key;
  const disabled =
    steps.busy || (props.transition.key === "sign" && props.drift !== null);
  return (
    <Button
      size="xs"
      variant={props.transition.key === "unlock" ? "ghost" : "outline"}
      disabled={disabled}
      onClick={() =>
        void steps.take(props.row, props.circuit, props.transition)
      }
    >
      {iconKey === "lock" ? (
        <Lock className="h-3.5 w-3.5" aria-hidden />
      ) : iconKey === "unlock" ? (
        <Unlock className="h-3.5 w-3.5" aria-hidden />
      ) : iconKey === "sign" ? (
        <PenLine className="h-3.5 w-3.5" aria-hidden />
      ) : null}
      {label}
    </Button>
  );
}

function DriftAlert({
  drift,
  byName,
  table,
  locale,
}: {
  drift: NonNullable<RowItem["tableurdb_drift"]>;
  byName: Map<string, (typeof table.table.columns)[number]>;
  table: ReturnType<typeof useTable>;
  locale: Locale;
}) {
  const { t } = useLingui();
  return (
    <div
      role="alert"
      className="flex gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs"
    >
      <AlertTriangle
        className="mt-0.5 h-4 w-4 shrink-0 text-danger"
        aria-hidden
      />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium">
          {drift.missing
            ? t`This row has disappeared from the client's database since it was sealed.`
            : t`This row was changed outside TableurDB since it was sealed.`}
        </p>
        <p className="text-muted-foreground">
          {t`Found on ${{
            date: formatInstant(drift.at, locale),
          }}. Take it back out of this state, check it, then seal it again.`}
        </p>
        {drift.fields.length > 0 ? (
          <ul className="flex flex-col gap-0.5">
            {drift.fields.map((name) => {
              const column = byName.get(name);
              const sealed = ownValue(drift.sealed, name);
              return (
                <li key={name}>
                  <span className="font-medium">{column?.label ?? name}</span>
                  {t`: sealed value ${{
                    value: column
                      ? cellDisplay(sealed, column, locale, table.people) || "∅"
                      : JSON.stringify(sealed ?? null),
                  }}`}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
