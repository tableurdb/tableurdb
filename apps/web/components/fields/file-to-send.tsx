import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Paperclip, X } from "lucide-react";
import { useFormatBytes } from "../../lib/format-bytes";
import type { SentFile } from "../../lib/send-file";

/**
 * What became of the files that were not kept, one a line. Drawn once all are
 * known, so that it is read out once.
 */
export function FilesLeftOut({ lines }: { lines: readonly string[] }) {
  return lines.length > 0 ? (
    <div role="alert" className="text-xs text-danger">
      {lines.map((line, index) => (
        // Two files may have one name.
        <p key={index}>{line}</p>
      ))}
    </div>
  ) : null;
}

/** One file sent ahead of what will name it, which may still go without it. */
export function FileToSend({
  file,
  busy,
  onRemove,
}: {
  file: SentFile;
  /** Others are on their way: none is taken out meanwhile. */
  busy: boolean;
  onRemove: () => void;
}) {
  const { t } = useLingui();
  const formatBytes = useFormatBytes();
  return (
    <li className="flex min-w-0 items-center gap-2">
      <Paperclip className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{file.filename}</span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {formatBytes(file.size)}
      </span>
      <Button
        size="icon"
        variant="ghost"
        aria-label={t`Remove ${{ name: file.filename }}`}
        disabled={busy}
        onClick={onRemove}
      >
        <X className="h-4 w-4" aria-hidden />
      </Button>
    </li>
  );
}
