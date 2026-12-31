import { keysIn, renderTemplate, type ButtonConfig } from "@tableurdb/core";
import { cn } from "@tableurdb/ui";
import { toast } from "sonner";
import { cellDisplay } from "../../lib/format";
import { trpc } from "../../lib/trpc";
import { type CatalogColumn, grants, type RowItem } from "../../lib/types";
import { namesStates } from "../table/filter-values";
import { type TableContextValue, useTable } from "../table/table-context";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useErrorText } from "../../lib/errors";
import { sayAndReport } from "../../lib/act";
import { buttonState, pressOutcome } from "./button-state";

/** What a button field is set to be, or undefined for any other field. */
export function buttonOf(column: CatalogColumn): ButtonConfig | undefined {
  return (column.config as { button?: ButtonConfig }).button;
}

/** The URL a button opens for a row, or null unless it is http(s). */
export function buttonUrl(
  template: string,
  values: Readonly<Record<string, string>>,
): string | null {
  const encoded = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      encodeURIComponent(value),
    ]),
  );
  try {
    const url = new URL(renderTemplate(template, encoded));
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/**
 * What a row gives a button's address: each field as its cell says it, and a
 * state by its key. What reads the address knows the key, which stays the same
 * whoever presses the button and whatever the state is called.
 */
export function addressValues(
  row: RowItem,
  table: Pick<TableContextValue, "table" | "columns" | "locale" | "people">,
): Record<string, string> {
  const values: Record<string, string> = {
    record_id: row.id,
    table: table.table.name,
  };
  for (const item of table.columns) {
    const value: unknown = row[item.name as keyof RowItem];
    values[item.name] = namesStates(item)
      ? keysIn(value).join(", ")
      : cellDisplay(value, item, table.locale, table.people);
  }
  return values;
}

/** Opens a button's address, filled from a row; false when it is no address. */
function openAddress(
  template: string,
  row: RowItem,
  table: TableContextValue,
): boolean {
  const url = buttonUrl(template, addressValues(row, table));
  if (!url) return false;
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}

/**
 * A button cell: opens its URL for the row, or runs the automations behind
 * it. Where it does not act, it says why when it is pressed, to a finger and
 * a keyboard as to a mouse.
 */
export function ButtonCell({
  column,
  row,
}: {
  column: CatalogColumn;
  row: RowItem;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const table = useTable();
  const config = buttonOf(column);
  if (!config) return null;
  const { label, url, confirm: question } = config;
  const runs = config.action === "run_automation";
  /** Why it does not act now, or null: its condition may be on the hour. */
  function whyRefused(): string | null {
    if (runs && !grants(table.role, "rows.write")) {
      return t`Your role does not let you run this automation.`;
    }
    switch (buttonState(config?.when, row, table.reading, table.columns)) {
      case "acts":
        return null;
      case "unmet":
        return t`This row does not meet the button’s condition.`;
      case "unread":
        return t`The button’s condition names a field that is gone or has changed: whoever manages the table can set it again.`;
    }
  }

  const refused = whyRefused();

  /** Throws what the server refused; says the rest itself. */
  async function act() {
    if (!runs) {
      if (!openAddress(url ?? "", row, table)) toast.error(t`Invalid link`);
      return;
    }
    const { results } = await trpc.automations.pressButton.mutate({
      tableId: table.table.id,
      rowId: row.id,
      column: column.name,
      timeZone: table.reading.timeZone,
    });
    const outcome = pressOutcome(results);
    if (outcome === "running") toast.info(t`Already running`);
    else if ("ran" in outcome) {
      const { passed } = outcome;
      if (passed === 0) toast.success(t`The button's automations ran`);
      else {
        toast.info(
          plural(passed, {
            one: "The button's automations ran, but # action failed",
            other: "The button's automations ran, but # actions failed",
          }),
        );
      }
    } else {
      const { error } = outcome;
      toast.error(t`Failed: ${{ error: error ? errorText(error) : "—" }}`);
    }
  }

  function press() {
    // Read again: the page may have been open since before the hour came.
    const reason = whyRefused();
    if (reason !== null) {
      toast.info(reason);
    } else if (question) {
      table.askFirst({ label, question, act });
    } else {
      act().catch((cause: unknown) => sayAndReport(cause, errorText));
    }
  }

  return (
    <button
      type="button"
      aria-disabled={refused !== null || undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        press();
      }}
      className={cn(
        `opt-${config.color ?? "blue"}`,
        "max-w-full truncate rounded-md border border-border/60 px-2.5 py-1 text-xs font-semibold ring-1 ring-foreground/10 hover:brightness-95 aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:brightness-100",
      )}
      aria-label={
        refused !== null
          ? t`${{ label }}: ${{ reason: refused }}`
          : runs
            ? t`Run ${{ label }}`
            : t`Open link: ${{ label }}`
      }
    >
      {label}
    </button>
  );
}
