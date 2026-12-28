import { MAX_CELL_FILES } from "@tableurdb/core";
import { Button, Spinner } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Paperclip, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { useFormatBytes } from "../../lib/format-bytes";
import { useFileRefusal } from "../../lib/file-refusal";
import { filesThatFit, type SentFile } from "../../lib/send-file";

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
  const formatBytes = useFormatBytes();
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const refusal = useFileRefusal("form");

  async function add(list: FileList) {
    const { fit, left } = filesThatFit([...list], there.length + files.length);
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
    try {
      for (const file of fit) {
        try {
          kept = [...kept, await send(file)];
          onChange(kept);
        } catch (cause) {
          setProblem(refusal(cause, file.name));
        }
      }
    } finally {
      onBusy(false);
    }
  }

  return (
    <div
      id={id}
      role="group"
      aria-labelledby={labelId}
      aria-describedby={descriptionId}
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
            <li key={file.key} className="flex min-w-0 items-center gap-2">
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
                onClick={() =>
                  onChange(files.filter((item) => item.key !== file.key))
                }
              >
                <X className="h-4 w-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <input
        ref={input}
        type="file"
        multiple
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
      {problem ? (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
