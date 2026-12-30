import { type FileKind, MAX_CELL_FILES, offeredFiles } from "@tableurdb/core";
import { Button, Spinner } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Paperclip, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { useFilesTaken } from "../../lib/file-kinds";
import { useFileRefusal } from "../../lib/file-refusal";
import { useFormatBytes } from "../../lib/format-bytes";
import { useLargestFile } from "../../lib/largest-file";
import { filesThatFit, sendEach, type SentFile } from "../../lib/send-file";
import { FileToSend } from "../fields/file-to-send";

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
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const refusal = useFileRefusal("form");
  const taken = useFilesTaken(accepts);
  const largest = useLargestFile();
  const formatBytes = useFormatBytes();
  const describing = [
    ...(descriptionId === undefined ? [] : [descriptionId]),
    ...(taken === undefined ? [] : [`${id}-taken`]),
    ...(largest === undefined ? [] : [`${id}-largest`]),
  ];

  async function add(list: FileList) {
    const { fit, left } = filesThatFit(
      [...list],
      there.length + files.length,
      MAX_CELL_FILES,
    );
    onBusy(true);
    setProblem(
      left > 0
        ? plural(left, {
            one: `# file was not added: a cell holds ${MAX_CELL_FILES} at most`,
            other: `# files were not added: a cell holds ${MAX_CELL_FILES} at most`,
          })
        : "",
    );
    let kept = [...files];
    await sendEach(
      fit,
      send,
      {
        sent: (file) => {
          kept = [...kept, file];
          onChange(kept);
        },
        refused: (cause, name) => setProblem(refusal(cause, name)),
      },
      largest,
    );
    onBusy(false);
  }

  return (
    <div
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
              onRemove={() =>
                onChange(files.filter((item) => item.key !== file.key))
              }
            />
          ))}
        </ul>
      ) : null}
      <input
        ref={input}
        type="file"
        multiple
        accept={offeredFiles(accepts)}
        className="hidden"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          if (event.target.files?.length) void add(event.target.files);
          event.target.value = "";
        }}
      />
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        disabled={busy || there.length + files.length >= MAX_CELL_FILES}
        onClick={() => input.current?.click()}
      >
        {busy ? <Spinner /> : <Plus className="h-4 w-4" aria-hidden />}
        {t`Add a file`}
      </Button>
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
      {problem ? (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
