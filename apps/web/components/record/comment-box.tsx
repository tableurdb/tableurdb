import { MAX_COMMENT_FILES } from "@tableurdb/core";
import { plural } from "@lingui/core/macro";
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
import { AddFiles } from "../fields/add-files";
import { FilesLeftOut, FileToSend } from "../fields/file-to-send";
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
  const place = useRef<HTMLDivElement>(null);
  const refusal = useFileRefusal("cell");
  const largest = useLargestFile();
  const { count, leftOut } = coming;

  async function add(chosen: readonly File[]) {
    if (chosen.length === 0) return;
    const { fit, left } = filesThatFit(
      chosen,
      files.length + count,
      MAX_COMMENT_FILES,
    );
    const over =
      left > 0
        ? [
            plural(left, {
              one: `# file was not added: a comment carries ${MAX_COMMENT_FILES} at most`,
              other: `# files were not added: a comment carries ${MAX_COMMENT_FILES} at most`,
            }),
          ]
        : [];
    // What was said of files still on their way stays beside what comes.
    onComing((now) => ({
      count: now.count + fit.length,
      leftOut: now.count > 0 ? now.leftOut : [],
    }));
    const refused = await sendEach(
      fit,
      (file) => sendFile(commentFileUrl(tableId), file),
      (file) => {
        onFiles((now) => [...now, file]);
        onComing((now) => ({ ...now, count: now.count - 1 }));
      },
      largest,
    );
    const lines = [...over, ...refused.map((file) => refusal(file))];
    if (lines.length > 0) {
      onComing((now) => ({
        count: now.count - refused.length,
        leftOut: [...now.leftOut, ...lines],
      }));
    }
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
      <FilesLeftOut lines={leftOut} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <AddFiles
          icon={Paperclip}
          variant="ghost"
          busy={count > 0}
          waits={files.length + count >= MAX_COMMENT_FILES}
          onFiles={(chosen) => void add(chosen)}
        />
        <div className="flex gap-1">{children}</div>
      </div>
    </div>
  );
}
