import {
  AppError,
  byName,
  MAX_ROW_TEMPLATES,
  NAME_CHARS,
  partsChanged,
} from "@tableurdb/core";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  Input,
  Label,
  Loading,
  SkeletonRows,
  Spinner,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import { useState, type SubmitEvent } from "react";
import { toast } from "sonner";
import { useNeeds } from "../../lib/form-needs";
import { trpc, useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { AnswerFields } from "../views/answer-fields";
import { useAnswers } from "../views/use-answers";
import { ConfirmDialog, Refusal, useAction } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";
import { answersHolding } from "./new-row-fields";
import { templateFields, valuesOfTemplate } from "./row-template-model";
import { useTable } from "./table-context";

/** A template being written: a new one, or one already there. */
export type TemplateDraft = {
  id?: string;
  name: string;
  values: Readonly<Record<string, unknown>>;
};

/** What a new row of the table may start from, as this person sees it. */
export function useRowTemplates(tableId: string, enabled: boolean) {
  const api = useTRPC();
  return useQuery(
    api.catalog.rowTemplates.queryOptions({ tableId }, { enabled }),
  );
}

/** A template's name and values, new or changed. */
function TemplateForm(props: {
  draft: TemplateDraft;
  columns: readonly CatalogColumn[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { people, peopleFailed, locale, table } = useTable();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const { draft } = props;
  const [name, setName] = useState(draft.name);
  const [busy, setBusy] = useState(false);
  const needs = useNeeds();
  const { run, refusal } = useAction();
  const asked = templateFields(props.columns).map((column) => ({
    column,
    label: column.label,
    required: false,
  }));
  const answers = useAnswers({
    given: {},
    opens: answersHolding(props.columns, draft.values, locale),
    locale,
  });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const named = needs.met([
      {
        missing: !name.trim(),
        say: t`Give the template a name.`,
        field: "row-template-name",
      },
    ]);
    if (!named) return;
    const values = answers.read(asked) as
      Record<string, string | number | boolean | string[] | null> | undefined;
    if (!values) return;
    setBusy(true);
    const done = await run(() =>
      draft.id
        ? trpc.catalog.updateRowTemplate.mutate({
            templateId: draft.id,
            // What was not touched is not sent: someone else may have set it.
            ...(name.trim() === draft.name ? {} : { name: name.trim() }),
            values: partsChanged(
              byName(),
              valuesOfTemplate(draft.values, props.columns),
              values,
            ) as typeof values,
          })
        : trpc.catalog.createRowTemplate.mutate({
            tableId: table.id,
            name: name.trim(),
            values,
          }),
    );
    setBusy(false);
    if (!done) return;
    toast.success(t`Template saved`);
    await queryClient.invalidateQueries({
      queryKey: api.catalog.rowTemplates.queryKey({ tableId: table.id }),
    });
    props.onClose();
  }

  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
      <DialogDraft changed={answers.changed || name !== draft.name} />
      <div className="flex flex-col gap-1">
        <Label htmlFor="row-template-name">{t`Template name`}</Label>
        <Input
          id="row-template-name"
          autoFocus
          aria-invalid={needs.invalid("row-template-name")}
          maxLength={NAME_CHARS}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <AnswerFields
        asked={asked}
        answers={answers}
        people={people}
        peopleFailed={peopleFailed}
        // No template holds a file: none of its fields sends one.
        send={() => Promise.reject(new AppError("invalid_attachment"))}
      />
      <Refusal text={needs.said ?? refusal} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={props.onClose}>
          {t`Cancel`}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? <Spinner /> : null}
          {t`Save the template`}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Writes what a new row of the table may start from (ADR 0228), for
 * everyone who adds rows there.
 */
export function RowTemplateDialog(props: {
  draft: TemplateDraft;
  columns: readonly CatalogColumn[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent
        fullOnPhone
        title={props.draft.id ? t`Edit the template` : t`New row template`}
        description={t`A row added from it starts with these values. Everyone who adds rows to this table can use it. Files and links are not kept.`}
      >
        <TemplateForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

/** The table's templates, each to change or delete, and one to add. */
export function RowTemplatesDialog(props: {
  onEdit: (draft: TemplateDraft) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { table } = useTable();
  const templates = useRowTemplates(table.id, true);
  const [deleting, setDeleting] = useState<{ id: string; name: string }>();
  const listed = templates.data?.templates ?? [];
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent
        title={t`Row templates`}
        description={t`What a new row can start from. Everyone who adds rows to this table can use them.`}
      >
        {templates.isLoading ? (
          <Loading>
            <SkeletonRows />
          </Loading>
        ) : null}
        {templates.error ? <LoadFailed error={templates.error} part /> : null}
        <ul className="flex max-h-80 flex-col divide-y divide-border overflow-y-auto">
          {listed.map((template) => (
            <li
              key={template.id}
              className="flex items-center gap-1 py-1 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">{template.name}</span>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t`Edit ${{ name: template.name }}`}
                onClick={() => props.onEdit(template)}
              >
                <Pencil className="h-4 w-4" aria-hidden />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t`Delete ${{ name: template.name }}`}
                onClick={() => setDeleting(template)}
              >
                <Trash2 className="h-4 w-4" aria-hidden />
              </Button>
            </li>
          ))}
          {templates.data && listed.length === 0 ? (
            <li className="py-4 text-sm text-muted-foreground">
              {t`No template yet. Write one here, or save a row as a template from its menu.`}
            </li>
          ) : null}
        </ul>
        <DialogFooter>
          <Button variant="ghost" onClick={props.onClose}>
            {t`Close`}
          </Button>
          <Button
            disabled={!templates.data || listed.length >= MAX_ROW_TEMPLATES}
            onClick={() => props.onEdit({ name: "", values: {} })}
          >
            {t`New template`}
          </Button>
        </DialogFooter>
        {deleting ? (
          <ConfirmDialog
            open
            onOpenChange={(open) => !open && setDeleting(undefined)}
            title={t`Delete the template "${{ name: deleting.name }}"?`}
            description={t`The rows already added from it stay as they are.`}
            confirmLabel={t`Delete`}
            danger
            onConfirm={async () => {
              await trpc.catalog.deleteRowTemplate.mutate({
                templateId: deleting.id,
              });
              await templates.refetch();
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
