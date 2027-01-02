import { useLingui } from "@lingui/react/macro";
import { Button } from "@tableurdb/ui";
import { Download } from "lucide-react";
import { useState } from "react";
import { sayAndReport } from "../../lib/act";
import { datedName, downloadCsv } from "../../lib/download";
import { useErrorText } from "../../lib/errors";
import { intlLocale } from "../../lib/format";
import { useLocale, useWhen } from "../../lib/i18n";

/** What a file left of its trail: where it ends, and the next one begins. */
type More = { next: string; at: string; events: number };

/**
 * A trail as CSV, as it is filtered: give it a key made of the filters. One
 * file holds so many events: when it stops before the trail does, the page
 * says where, and the same button goes on from there.
 */
export function TrailExport({
  name,
  read,
  className,
}: {
  /** The file's, before its date. */
  name: string;
  read: (cursor?: string) => Promise<{ csv: string; more: More | null }>;
  className?: string;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const when = useWhen();
  const { locale } = useLocale();
  const [more, setMore] = useState<More | null>(null);
  const [ended, setEnded] = useState(false);
  const [busy, setBusy] = useState(false);
  async function exportCsv() {
    // Twice at once would save the same events twice.
    if (busy) return;
    setBusy(true);
    const file = await read(more?.next).catch((cause: unknown) => {
      sayAndReport(cause, errorText);
      return null;
    });
    setBusy(false);
    if (!file) return;
    downloadCsv(datedName(name, "csv"), file.csv);
    setEnded(more !== null && file.more === null);
    setMore(file.more);
  }
  return (
    <>
      <Button
        reads
        size="sm"
        variant="outline"
        aria-busy={busy}
        className={className}
        onClick={() => void exportCsv()}
      >
        <Download className="h-4 w-4" aria-hidden />
        {more ? t`Export what follows` : t`Export as CSV`}
      </Button>
      {/* On a line of its own under the filters, which stay where they are. */}
      <p role="status" className="basis-full text-right text-xs empty:sr-only">
        {more
          ? t`The file ends after ${{ count: more.events.toLocaleString(intlLocale(locale)) }} events, at that of ${{ date: when.instant(more.at) }}: it is not the whole trail.`
          : ended
            ? t`The last file holds what was left: the whole trail is exported.`
            : null}
      </p>
    </>
  );
}
