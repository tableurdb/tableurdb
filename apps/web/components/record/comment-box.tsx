import { MAX_COMMENT_FILES } from "@tableurdb/core";
import { Button, Spinner } from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Paperclip } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  type SyntheticEvent,
  useRef,
} from "react";
import { useFileRefusal } from "../../lib/file-refusal";
import { useLargestFile } from "../../lib/largest-file";
import { filesPasted } from "../../lib/pasted-files";
import type { People } from "../../lib/people";
import {
  commentFileUrl,
  filesThatFit,
  sendEach,
  sendFile,
  type SentFile,
} from "../../lib/send-file";
import { FileToSend } from "../fields/file-to-send";
import type { FilesComing, FilesComingChange } from "./comment-files";
import { MentionTextarea } from "./mention-input";

/**
 * Where a comment is written: its words, and the files it will carry (ADR
 * 0272), chosen, dropped, or pasted as a picture of the screen is. Each is sent
 * as it comes; whoever holds the draft knows how many are on their way
 * (`coming`), and does not send the comment before they arrive.
 */
export function CommentBox({
  tableId,
  people,
  body,
  onBody,
  files,
  onFiles,
  coming,
  onComing,
  children,
  ...box
}: {
  tableId: string;
  people: People;
  body: string;
  onBody: (body: string) => void;
  files: readonly SentFile[];
  /** What becomes of the files, from what they are when it happens. */
  onFiles: (
    change: (files: readonly SentFile[]) => readonly SentFile[],
  ) => void;
  /** Files on their way: more may be added meanwhile. */
  coming: FilesComing;
  onComing: (change: FilesComingChange) => void;
  /** What sends the comment, or leaves it. */
  children: ReactNode;
} & Pick<
  ComponentProps<"textarea">,
  "id" | "aria-label" | "className" | "placeholder"
>) {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  const place = useRef<HTMLDivElement>(null);
  const refusal = useFileRefusal("cell");
  const largest = useLargestFile();
  const { count, problem } = coming;
  const busy = count > 0;

  async function add(chosen: readonly File[]) {
    if (chosen.length === 0) return;
    const { fit, left } = filesThatFit(
      chosen,
      files.length + count,
      MAX_COMMENT_FILES,
    );
    const over =
      left > 0
        ? plural(left, {
            one: `# file was not added: a comment carries ${MAX_COMMENT_FILES} at most`,
            other: `# files were not added: a comment carries ${MAX_COMMENT_FILES} at most`,
          })
        : "";
    onComing((now) => ({ count: now.count + fit.length, problem: over }));
    await sendEach(
      fit,
      (file) => sendFile(commentFileUrl(tableId), file),
      {
        sent: (file) => {
          onFiles((now) => [...now, file]);
          onComing((now) => ({ ...now, count: now.count - 1 }));
        },
        refused: (cause, name) => {
          const why = refusal(cause, name);
          onComing((now) => ({ count: now.count - 1, problem: why }));
        },
      },
      largest,
    );
  }

  const take = (event: SyntheticEvent, chosen: readonly File[]) => {
    if (chosen.length === 0) return;
    event.preventDefault();
    void add(chosen);
  };

  return (
    <div
      ref={place}
      className="flex flex-col gap-1.5"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => take(event, [...event.dataTransfer.files])}
    >
      <MentionTextarea
        {...box}
        people={people}
        value={body}
        onValueChange={onBody}
        onPaste={(event) => take(event, filesPasted(event.clipboardData))}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {files.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {files.map((file) => (
            <FileToSend
              key={file.key}
              file={file}
              busy={false}
              onRemove={() => {
                onFiles((now) => now.filter((item) => item.key !== file.key));
                // Its button goes with it: the keyboard goes back to the words.
                place.current?.querySelector("textarea")?.focus();
              }}
            />
          ))}
        </ul>
      ) : null}
      {problem ? (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      ) : null}
      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        tabIndex={-1}
        aria-hidden
        onChange={(event) => {
          void add([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={files.length + count >= MAX_COMMENT_FILES}
          onClick={() => input.current?.click()}
        >
          {busy ? <Spinner /> : <Paperclip className="h-4 w-4" aria-hidden />}
          {t`Add a file`}
        </Button>
        <div className="flex gap-1">{children}</div>
      </div>
    </div>
  );
}
