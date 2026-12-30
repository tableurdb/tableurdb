/**
 * The editors of an automation's call to another, and of its answer to
 * whoever called it (ADR 0249).
 */
import type { AutomationStep } from "@tableurdb/core";
import { Input, Label, Select, Textarea } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { createContext, use, useId } from "react";
import { useErrorText } from "../../lib/errors";
import { useTRPC } from "../../lib/trpc";
import { WithValues } from "./with-values";
import { PartMissing, usePart } from "./automation-part";
import { useTableFrame } from "./table-page";

type StepOf<Type extends AutomationStep["type"]> = Extract<
  AutomationStep,
  { type: Type }
>;

/** The automation being edited, once it is saved: it never calls itself. */
export const Editing = createContext<string | undefined>(undefined);

/** Which automation to call, among those another may start on `tableId`. */
export function CallEditor(props: {
  at: string;
  action: StepOf<"call_automation">;
  /** The table of the rows it is called about. */
  tableId: string;
  onChange: (action: StepOf<"call_automation">) => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const table = useTableFrame();
  const own = use(Editing);
  const { at, action, tableId } = props;
  const part = usePart(at, "called");
  const list = useQuery(api.automations.list.queryOptions({ tableId }));
  const choices = (list.data?.automations ?? []).filter(
    (item) => item.trigger.type === "called" && item.id !== own,
  );
  const chosen = choices.find((item) => item.id === action.automationId);
  const name = table.tables.find((item) => item.id === tableId)?.name ?? "";
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={t`Automation to call`}
          {...part.props}
          className="h-8 w-72 max-w-full text-xs"
          value={action.automationId}
          onChange={(event) =>
            props.onChange({ ...action, automationId: event.target.value })
          }
        >
          {action.automationId === "" ? (
            <option value="">{t`Choose an automation`}</option>
          ) : chosen ? null : (
            <option value={action.automationId}>
              {list.isSuccess ? t`No longer there` : "…"}
            </option>
          )}
          {choices.map((item) => (
            <option key={item.id} value={item.id}>
              {item.enabled
                ? item.name
                : t`${{ name: item.name }} (switched off)`}
            </option>
          ))}
        </Select>
        {chosen ? (
          <Link
            to="/b/$baseId/t/$tableId/automations/{-$automationId}"
            params={{
              baseId: table.baseId,
              tableId,
              automationId: chosen.id,
            }}
            className="inline-flex min-h-6 items-center text-primary underline"
          >
            {t`Open it`}
          </Link>
        ) : null}
      </div>
      <PartMissing at={at} part="called" />
      {list.isError ? (
        <p className="text-danger">{errorText(list.error)}</p>
      ) : null}
      <p className="text-muted-foreground">
        {list.isSuccess && choices.length === 0
          ? t`No automation of “${{ table: name }}” can be called yet: make one there, with the trigger “Another automation calls it”.`
          : t`It runs about the same row, in its own turn, with the access of whoever made it. This automation goes on without waiting for it.`}
      </p>
    </div>
  );
}

/** What the caller is answered: a status, and a text or some JSON. */
export function AnswerEditor(props: {
  at: string;
  action: StepOf<"answer">;
  onChange: (action: StepOf<"answer">) => void;
}) {
  const { t } = useLingui();
  const { at, action } = props;
  const status = usePart(at, "status");
  const help = useId();
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex items-center gap-2">
        <Label htmlFor={status.id} className="text-xs">{t`Status`}</Label>
        <Input
          {...status.props}
          type="number"
          className="h-8 w-20 text-xs"
          min={200}
          max={599}
          value={Number.isNaN(action.status) ? "" : action.status}
          onChange={(event) =>
            props.onChange({ ...action, status: event.target.valueAsNumber })
          }
        />
      </div>
      <PartMissing at={at} part="status" />
      <WithValues name={t`Answer`}>
        <Textarea
          aria-label={t`Answer`}
          aria-describedby={help}
          className="min-h-16 font-mono text-xs"
          value={action.body}
          onChange={(event) =>
            props.onChange({ ...action, body: event.target.value })
          }
        />
      </WithValues>
      <p id={help} className="text-muted-foreground">
        {t`The caller waits 30 seconds at most.`}{" "}
        {t`Sent as JSON when it is some, as plain text otherwise:`}{" "}
        <code>{'{"hello":"{{body_name}}"}'}</code>
      </p>
    </div>
  );
}
