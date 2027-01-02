import { Loading, SkeletonRows } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { intlLocale } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { useTrashDays } from "../../lib/trash";
import { type RouterOutputs, useTRPC } from "../../lib/trpc";
import type { CatalogColumn, CatalogTable } from "../../lib/types";
import { nextMain } from "../fields/field-draft";
import { isLinkField } from "../fields/field-meta";
import { circuitWord } from "../record/circuit-labels";
import { ConfirmDialog } from "../shell/dialogs";

type Uses = RouterOutputs["catalog"]["fieldUses"];

/**
 * Asks before a field goes to the trash, naming what goes with it, what
 * stops or changes without it, and the field that names the rows in its
 * place.
 */
export function DeleteFieldDialog({
  column,
  table,
  tables,
  onClose,
  onDelete,
}: {
  column: CatalogColumn;
  table: CatalogTable;
  tables: readonly CatalogTable[];
  onClose: () => void;
  onDelete: (column: CatalogColumn) => Promise<void>;
}) {
  const { t } = useLingui();
  const days = useTrashDays();
  const next = nextMain(table, column);
  const api = useTRPC();
  // Read each time it opens: a view or an automation may just have changed.
  const uses = useQuery({
    ...api.catalog.fieldUses.queryOptions({
      tableId: table.id,
      name: column.name,
    }),
    staleTime: 0,
    gcTime: 0,
  });
  const blocked =
    uses.data !== undefined &&
    uses.data.blocking.length + uses.data.blockingElsewhere > 0;
  return (
    <ConfirmDialog
      open
      danger
      blocked={blocked}
      onOpenChange={(open) => !open && onClose()}
      title={t`Delete the field “${{ name: column.label }}”?`}
      description={[
        isLinkField(column.fieldType)
          ? t`The field, and its inverse field if any, go to the base's trash for ${{ days }} days with their links.`
          : t`The field goes to the base's trash for ${{ days }} days with its values.`,
        ...(next
          ? [t`“${{ name: next.label }}” becomes the primary field.`]
          : []),
      ].join(" ")}
      confirmLabel={t`Delete`}
      onConfirm={() => onDelete(column)}
    >
      <div className="mb-4 max-h-60 overflow-y-auto text-sm">
        {uses.isPending ? (
          <Loading>
            <SkeletonRows rows={2} columns={1} />
          </Loading>
        ) : uses.data ? (
          blocked ? (
            <Blocking uses={uses.data} table={table} tables={tables} />
          ) : (
            <Affected uses={uses.data} />
          )
        ) : (
          <p>{t`What uses this field could not be read.`}</p>
        )}
      </div>
    </ConfirmDialog>
  );
}

/** Names in one sentence, each once, as the reader's language joins them. */
function useNames(): (names: readonly string[]) => string {
  const { locale } = useLocale();
  const list = new Intl.ListFormat(intlLocale(locale));
  return (names) => list.format(new Set(names));
}

/** The fields that read it, which must let go of it first. */
function Blocking({
  uses,
  table,
  tables,
}: {
  uses: Uses;
  table: CatalogTable;
  tables: readonly CatalogTable[];
}) {
  const { t } = useLingui();
  return (
    <>
      <p>{t`It cannot be deleted while other fields read it. Change or delete these first:`}</p>
      <ul className="mt-1 list-disc pl-5">
        {uses.blocking.map((field) => {
          const other = tables.find(
            (item) => item.id === field.tableId && item.id !== table.id,
          );
          return (
            <li key={`${field.tableId}:${field.name}`}>
              {other
                ? t`${{ field: field.label }}, in ${{ table: other.name }}`
                : field.label}
            </li>
          );
        })}
        {uses.blockingElsewhere > 0 ? (
          <li>
            {plural(uses.blockingElsewhere, {
              one: "# field of a table you do not read",
              other: "# fields of tables you do not read",
            })}
          </li>
        ) : null}
      </ul>
    </>
  );
}

/** What stops or changes once it is gone, and comes back with it. */
function Affected({ uses }: { uses: Uses }) {
  const { t, i18n } = useLingui();
  const names = useNames();
  const named = (list: ReadonlyArray<{ name: string }>) =>
    names(list.map((item) => item.name));
  const labels = (list: ReadonlyArray<{ label: string }>) =>
    names(list.map((item) => item.label));
  const words = (kind: "state" | "transition", list: Uses["steps"]) =>
    names(list.map((item) => circuitWord(i18n, kind, item)));
  const lines = [
    uses.views.length > 0
      ? t`Views and forms that use it: ${{ names: named(uses.views) }}`
      : null,
    uses.automations.length > 0
      ? t`Automations that will not run without it: ${{ names: named(uses.automations) }}`
      : null,
    uses.dashboards.length > 0
      ? t`Dashboards that show it: ${{ names: named(uses.dashboards) }}`
      : null,
    uses.choosing.length > 0
      ? t`Fields that choose linked rows by it: ${{ names: labels(uses.choosing) }}`
      : null,
    uses.buttons.length > 0
      ? t`Buttons whose condition names it, which will act on no row: ${{ names: labels(uses.buttons) }}`
      : null,
    uses.addresses.length > 0
      ? t`Buttons whose address it fills in, which will open without it: ${{ names: labels(uses.addresses) }}`
      : null,
    uses.steps.length > 0
      ? t`Steps that ask for its value, and will go without: ${{ names: words("transition", uses.steps) }}`
      : null,
    uses.states.length > 0
      ? t`States in which it can still be changed: ${{ names: words("state", uses.states) }}`
      : null,
    uses.templates.length > 0
      ? t`Row templates that fill it in: ${{ names: named(uses.templates) }}`
      : null,
    uses.webhooks > 0
      ? plural(uses.webhooks, {
          one: "# webhook that waits for it",
          other: "# webhooks that wait for it",
        })
      : null,
    uses.rules > 0
      ? plural(uses.rules, {
          one: "# access rule that chooses rows by it: whoever it limits may read none",
          other:
            "# access rules that choose rows by it: whoever they limit may read none",
        })
      : null,
    uses.elsewhere > 0
      ? plural(uses.elsewhere, {
          one: "# other thing you do not see",
          other: "# other things you do not see",
        })
      : null,
  ].filter((line) => line !== null);
  if (lines.length === 0) {
    return (
      <p className="text-muted-foreground">{t`Nothing else in the base uses it.`}</p>
    );
  }
  return (
    <>
      <p>{t`These use it, and stop or change until it is restored:`}</p>
      <ul className="mt-1 list-disc pl-5">
        {lines.map((line) => (
          <li key={line} className="break-words">
            {line}
          </li>
        ))}
      </ul>
    </>
  );
}
