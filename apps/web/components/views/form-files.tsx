import { type FileKind, MAX_CELL_FILES, offeredFiles } from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Paperclip } from "lucide-react";
import { useRef, useState } from "react";
import { useFilesTaken } from "../../lib/file-kinds";
import { useFileRefusal } from "../../lib/file-refusal";
import { useFormatBytes } from "../../lib/format-bytes";
import { useLargestFile } from "../../lib/largest-file";
import { filesThatFit, sendEach, type SentFile } from "../../lib/send-file";
import { AddFiles } from "../fields/add-files";
import { FilesLeftOut, FileToSend } from "../fields/file-to-send";

/**
 * An attachment field of a form: files are sent one by one as they are
 * chosen, and the answer names them. The form knows when files are on their
 * way (`busy`), and is not sent before they arrive. Named by the field's
 * label, described by its description.
 */
export function FormFiles({
  id,
  labelId,
  descriptionId,
  required,
  accepts,
  there,
  files,
  onChange,
  send,
  busy,
  onBusy,
}: {
  id: string;
  labelId: string;
  descriptionId?: string;
  required: boolean;
  /** The kinds of file the field takes; any when it says none. */
  accepts: readonly FileKind[] | undefined;
  /** The names of those the row holds already, which stay. */
  there: readonly string[];
  files: readonly SentFile[];
  onChange: (files: SentFile[]) => void;
  send: (file: File) => Promise<SentFile>;
  /** Files of this field are on their way. */
  busy: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useLingui();
  const place = useRef<HTMLDivElement>(null);
  const [leftOut, setLeftOut] = useState<readonly string[]>([]);
  const refusal = useFileRefusal("form");
  const taken = useFilesTaken(accepts);
  const largest = useLargestFile();
  const formatBytes = useFormatBytes();
  const describing = [
    ...(descriptionId === undefined ? [] : [descriptionId]),
    ...(taken === undefined ? [] : [`${id}-taken`]),
    ...(largest === undefined ? [] : [`${id}-largest`]),
  ];

  async function add(chosen: readonly File[]) {
    const { fit, left } = filesThatFit(
      chosen,
      there.length + files.length,
      MAX_CELL_FILES,
    );
    onBusy(true);
    setLeftOut([]);
    let kept = [...files];
    const refused = await sendEach(
      fit,
      send,
      (file) => {
        kept = [...kept, file];
        onChange(kept);
      },
      largest,
    );
    setLeftOut([
      ...(left > 0
        ? [
            plural(left, {
              one: `# file was not added: a cell holds ${MAX_CELL_FILES} at most`,
              other: `# files were not added: a cell holds ${MAX_CELL_FILES} at most`,
            }),
          ]
        : []),
      ...refused.map((file) => refusal(file)),
    ]);
    onBusy(false);
  }

  return (
    <div
      ref={place}
      id={id}
      role="group"
      aria-labelledby={labelId}
      aria-describedby={
        describing.length > 0 ? describing.join(" ") : undefined
      }
      className="flex flex-col gap-2"
    >
      {required ? <span className="sr-only">{t`Required`}</span> : null}
      {there.length + files.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {there.map((name, index) => (
            // Two files may have one name.
            <li key={index} className="flex min-w-0 items-center gap-2">
              <Paperclip className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {t`Already there`}
              </span>
            </li>
          ))}
          {files.map((file) => (
            <FileToSend
              key={file.key}
              file={file}
              busy={busy}
              onRemove={() => {
                onChange(files.filter((item) => item.key !== file.key));
                // Its button goes with it: the keyboard goes back to the other.
                place.current
                  ?.querySelector<HTMLElement>(":scope > button")
                  ?.focus();
              }}
            />
          ))}
        </ul>
      ) : null}
      <AddFiles
        variant="outline"
        className="self-start"
        accept={offeredFiles(accepts)}
        busy={busy}
        waits={busy || there.length + files.length >= MAX_CELL_FILES}
        onFiles={(chosen) => void add(chosen)}
      />
      {taken ? (
        <p id={`${id}-taken`} className="text-xs text-muted-foreground">
          {taken}
        </p>
      ) : null}
      {largest === undefined ? null : (
        <p id={`${id}-largest`} className="text-xs text-muted-foreground">
          {t`Each file weighs ${{ size: formatBytes(largest) }} at most`}
        </p>
      )}
      <FilesLeftOut lines={leftOut} />
    </div>
  );
}
