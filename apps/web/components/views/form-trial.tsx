/**
 * A form tried by whoever sets it (ADR 0302): the page its visitors see, with
 * the settings of the screen, saved yet or not. What is sent is checked as an
 * answer is, and nothing of it is kept.
 */
import { entityHeading, SkeletonText } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { sendFile, tableFileUrl } from "../../lib/send-file";
import { trpc, useTRPC } from "../../lib/trpc";
import { type FormDoor, VisitorForm } from "../public/public-form";
import { useTable } from "../table/table-context";
import { FORM_TIME_ZONE } from "./form-answers";
import type { FormConfig } from "./form-view";

export function FormTrial({
  viewId,
  form,
}: {
  viewId: string;
  form: FormConfig;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const errorText = useErrorText();
  const { table } = useTable();
  const opened = useQuery({
    ...api.catalog.formToTry.queryOptions({ viewId, form }),
  });
  const door: FormDoor = {
    drafts: null,
    submit: ({ values }) =>
      trpc.catalog.tryAnswer.mutate({
        viewId,
        form,
        values: values as never,
        timeZone: FORM_TIME_ZONE,
      }),
    send: (column, file) => sendFile(tableFileUrl(table.id, column.name), file),
    links: {
      key: ["form-trial", viewId],
      read: async (column, asked) => {
        const { rows } = await trpc.catalog.tryLinkRows.query({
          viewId,
          form,
          column: column.name,
          ...asked,
        });
        return rows;
      },
    },
    refresh: () => void opened.refetch(),
    row: () => Promise.resolve(null),
    // A trial writes nothing: there is no answer to correct.
    correct: () => Promise.resolve(),
  };
  // What was read last stays while the form is read again, or cannot be:
  // what was typed in it is not lost for a setting that is refused.
  const [last, setLast] = useState(opened.data);
  if (opened.data && opened.data !== last) setLast(opened.data);
  const data = opened.data ?? last;
  return (
    <>
      <div
        role="status"
        className="mb-4 flex flex-col gap-1 rounded-sm border border-border bg-muted/40 p-3 text-sm"
      >
        <p>{t`This is the form a link you make now would show. What you send is checked like any answer, but no row is added and no automation runs.`}</p>
        {table.external ? (
          <p>{t`The client's database is not asked: its own rules, and those that say which rows you may write, may still refuse an answer.`}</p>
        ) : null}
        {data && data.window !== "open" ? (
          <p>{t`Its link takes no answer now: visitors are told so in place of the form.`}</p>
        ) : null}
      </div>
      {data ? (
        <>
          <h2 className={entityHeading()}>{data.form.title || data.name}</h2>
          {data.form.description ? (
            <p className="mt-2 text-sm whitespace-pre-line text-muted-foreground">
              {data.form.description}
            </p>
          ) : null}
          <VisitorForm
            door={door}
            columns={data.columns}
            form={
              // Closed, it says so above, and no longer until when.
              data.window === "open"
                ? data.form
                : { ...data.form, openUntil: undefined }
            }
            visitor={data.visitor}
            row={null}
          />
        </>
      ) : null}
      {opened.error ? (
        <p role="alert" className="mt-6 text-sm text-danger">
          {errorText(opened.error)}
        </p>
      ) : data ? null : (
        <SkeletonText className="mt-6" />
      )}
    </>
  );
}
