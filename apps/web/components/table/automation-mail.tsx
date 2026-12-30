/** The mail an automation sends: who it goes to, who answers, and its text. */
import { useLingui } from "@lingui/react/macro";
import type { AutomationAction } from "@tableurdb/core";
import { Input, Label, Textarea } from "@tableurdb/ui";
import type { ReactNode } from "react";
import type { CatalogColumn } from "../../lib/types";
import { PartMissing, usePart } from "./automation-part";
import { RowFields } from "./automation-row-fields";
import { WithValues } from "./with-values";

type MailStep = Extract<AutomationAction, { type: "send_email" }>;

/**
 * A control beside its name, which stays once the control is filled: three
 * lines of addresses say nothing of which is which.
 */
function Line(props: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-2 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)]">
      <Label htmlFor={props.id} className="sm:pt-2">
        {props.label}
      </Label>
      <div className="flex min-w-0 flex-col gap-1">{props.children}</div>
    </div>
  );
}

export function MailStepEditor({
  at,
  action,
  columns,
  rowless,
  onChange,
}: {
  at: string;
  action: MailStep;
  /** The fields of the rows the step is about, and whether it has a row. */
  columns: readonly CatalogColumn[];
  rowless: boolean;
  onChange: (action: MailStep) => void;
}) {
  const { t } = useLingui();
  const to = usePart(at, "to");
  const cc = usePart(at, "cc");
  const replyTo = usePart(at, "replyTo");
  const subject = usePart(at, "subject");
  const body = usePart(at, "message");
  return (
    <div className="flex flex-col gap-2">
      <Line id={to.id} label={t`Recipients`}>
        <WithValues name={t`Recipients`}>
          <Input
            {...to.props}
            placeholder={t`Separated by commas`}
            className="h-8 text-xs"
            value={action.to}
            onChange={(event) =>
              onChange({ ...action, to: event.target.value })
            }
          />
        </WithValues>
        <PartMissing
          at={at}
          part="to"
          wrong={
            action.to.trim()
              ? t`One of these is not an email address.`
              : undefined
          }
        />
      </Line>
      <Line id={cc.id} label={t`Copy to`}>
        <WithValues name={t`Copy to`}>
          <Input
            {...cc.props}
            placeholder={t`Optional, separated by commas`}
            className="h-8 text-xs"
            value={action.cc ?? ""}
            onChange={(event) =>
              onChange({ ...action, cc: event.target.value || undefined })
            }
          />
        </WithValues>
        <PartMissing at={at} part="cc" />
      </Line>
      <Line id={replyTo.id} label={t`Replies go to`}>
        <WithValues name={t`Replies go to`}>
          <Input
            {...replyTo.props}
            placeholder={t`Optional: the instance's own address when empty`}
            className="h-8 text-xs"
            value={action.replyTo ?? ""}
            onChange={(event) =>
              onChange({ ...action, replyTo: event.target.value || undefined })
            }
          />
        </WithValues>
        <PartMissing at={at} part="replyTo" />
      </Line>
      <Line id={subject.id} label={t`Subject`}>
        <WithValues name={t`Subject`}>
          <Input
            {...subject.props}
            className="h-8 text-xs"
            value={action.subject}
            onChange={(event) =>
              onChange({ ...action, subject: event.target.value })
            }
          />
        </WithValues>
        <PartMissing at={at} part="subject" />
      </Line>
      <Line id={body.id} label={t`Message`}>
        <WithValues name={t`Message`}>
          <Textarea
            {...body.props}
            className="min-h-20 text-xs"
            value={action.body}
            onChange={(event) =>
              onChange({ ...action, body: event.target.value })
            }
          />
        </WithValues>
      </Line>
      <RowFields
        holding="files"
        legend={t`Attach the files the row holds in`}
        columns={columns}
        rowless={rowless}
        named={action.attachments ?? []}
        onChange={(named) => {
          const { attachments: _attachments, ...rest } = action;
          onChange(named.length > 0 ? { ...rest, attachments: named } : rest);
        }}
      />
    </div>
  );
}
