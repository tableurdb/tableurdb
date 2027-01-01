import { cn } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Paperclip } from "lucide-react";
import type { AttachmentValue } from "../../lib/format";
import { InBrackets, spaced } from "./told-apart";

/** Files side by side: a picture by its thumbnail, any other by its name. */
export function FileChips({
  files,
  large,
  wraps,
  inName,
  onOpenFile,
}: {
  files: readonly AttachmentValue[];
  /** Pictures large enough to be read, rather than of a line's height. */
  large: boolean;
  /** On several lines, rather than cut at the end of one. */
  wraps: boolean;
  /** Their names are a part of a longer one: a whole line's of a list. */
  inName: boolean;
  onOpenFile: ((index: number) => void) | undefined;
}) {
  const { t } = useLingui();
  return (
    <span className={cn("flex gap-1", wraps ? "flex-wrap" : "overflow-hidden")}>
      {spaced(
        files.map((file, index) => {
          // In a narrow cell a name is cut; a picture keeps its size.
          const whole = file.thumb ? "shrink-0" : undefined;
          const item = file.thumb ? (
            <img
              src={`/api/attachments/${file.key}/thumb`}
              alt={file.filename}
              title={file.filename}
              loading="lazy"
              // What it is drawn in is pressed and moved: cells chosen, a card.
              draggable={false}
              className={cn(
                "rounded border border-border object-cover",
                large ? "h-16 w-16" : "h-6 w-6",
              )}
            />
          ) : (
            <span
              title={file.filename}
              className="inline-flex max-w-40 items-center gap-1 rounded border border-border bg-muted px-1.5 text-xs leading-5"
            >
              <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="truncate">{file.filename}</span>
            </span>
          );
          return onOpenFile ? (
            <button
              // A lookup brings a file once for each row that holds it.
              key={index}
              type="button"
              className={cn(
                "rounded hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring",
                whole,
              )}
              aria-label={t`Preview: ${{ name: file.filename }}`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenFile(index);
              }}
            >
              {item}
            </button>
          ) : (
            <span key={index} className={whole}>
              {inName && file.thumb ? <InBrackets>{item}</InBrackets> : item}
            </span>
          );
        }),
      )}
    </span>
  );
}
