import { Button, Spinner } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { trpc } from "../../lib/trpc";
import { sayAndReport } from "../../lib/act";
import { useKeyHeldText } from "../table/key-held-text";

/** The links a refresh made plain, each by its table and its name. */
const linksOf = (links: ReadonlyArray<{ table: string; field: string }>) =>
  links.map(({ table, field }) => `${table}: ${field}`).join(", ");

/**
 * Reads a client's table again and brings its fields in line (ADR 0006):
 * new columns, changed types and lists of values, dropped columns. For
 * administrators, in the source's page and where a grid says the table
 * changed.
 */
export function RefreshFields(props: {
  tableId: string;
  onDone?: () => void;
  size?: "xs" | "sm";
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const keyHeld = useKeyHeldText();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function refresh() {
    setBusy(true);
    try {
      const result = await trpc.admin.sources.refreshTable.mutate({
        tableId: props.tableId,
      });
      const unlinked = linksOf(result.unlinked);
      const key = result.key?.now.join(", ") ?? "";
      const shown = result.key?.shown.join(", ") ?? "";
      const parts = [
        result.added.length > 0
          ? plural(result.added.length, {
              one: `# field added`,
              other: `# fields added`,
            })
          : null,
        result.changed.length > 0
          ? plural(result.changed.length, {
              one: `# field updated`,
              other: `# fields updated`,
            })
          : null,
        result.removed.length > 0
          ? plural(result.removed.length, {
              one: `# field removed (in the trash)`,
              other: `# fields removed (in the trash)`,
            })
          : null,
        result.unlinked.length > 0
          ? plural(result.unlinked.length, {
              one: `# link made a plain field: ${unlinked}`,
              other: `# links made plain fields: ${unlinked}`,
            })
          : null,
        result.key && !result.key.held && result.key.now.length > 0
          ? t`rows followed to their new key, ${key}`
          : null,
      ].filter((part): part is string => part !== null);
      const warning = result.key?.held
        ? keyHeld({ why: result.key.held, former: result.key.former })
        : shown !== ""
          ? t`A table's key is shown to whoever reads the table, and these fields, which a rule hides, are now in it: ${shown}.`
          : null;
      if (warning !== null) {
        // It says what to do, and the links that went: time to read both.
        toast.warning(warning, {
          description: parts.length > 0 ? parts.join(" · ") : undefined,
          duration: 20_000,
        });
      } else {
        toast.success(
          parts.length > 0 ? parts.join(" · ") : t`The fields were up to date`,
        );
      }
      await queryClient.invalidateQueries();
      props.onDone?.();
    } catch (cause) {
      sayAndReport(cause, errorText);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button
      variant="outline"
      size={props.size ?? "xs"}
      disabled={busy}
      onClick={() => void refresh()}
    >
      {busy ? <Spinner /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden />}
      {t`Refresh fields`}
    </Button>
  );
}
