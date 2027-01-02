import { nameFromFile } from "../../lib/name-from-file";
import {
  carriesGuard,
  CELL_TEXT_LIMITS,
  type DayOrder,
  IMPORTED_TYPES,
  NAME_CHARS,
  type StrayValues,
} from "@tableurdb/core";
import {
  Button,
  Checkbox,
  Input,
  Label,
  Select,
  Spinner,
  Steps,
  TableScroll,
  getLocalTimeZone,
} from "@tableurdb/ui";
import { FileUp } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { toast } from "sonner";
import {
  useJobErrorText,
  jobPercent,
  useJobs,
  useTrackJob,
  type JobUpdate,
} from "../../lib/jobs";
import { trpc, type RouterOutputs } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import { FIELD_LABELS } from "../fields/field-meta";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { readingIn } from "../../lib/cell-reading";
import { refusedAs, useErrorText } from "../../lib/errors";
import { formatDate } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { raw } from "../../lib/known-text";
import { reach } from "../../lib/reach";
import { fileBody } from "../../lib/send-file";
import {
  type Choice,
  initialChoices,
  initialKey,
  keyKept,
  leftOut,
  namesTaken,
  wholeDayZone,
  writableColumns,
} from "./import-choices";
import {
  importedFields,
  importNotes,
  importReport,
  type ImportReport,
  importSentence,
  ImportTables,
  keptSentence,
  RefusedLines,
} from "./import-report";
import { FollowAddress } from "./follow-address";
import { pastedFile } from "./pasted-data";
import { Refusal, useRefusal } from "../shell/dialogs";
import { useLeaveGuard } from "../shell/leave-guard";
import { stepShown } from "../shell/steps-model";

type Preview = {
  importId: string;
  filename: string;
  format: string;
  /** A workbook's worksheets that are shown, and the one this was read from. */
  sheets?: string[];
  sheet?: string;
  headers: string[];
  sample: string[][];
  total: number;
  inferred: Array<{ fieldType: string; stray?: StrayValues }>;
  /** Cells whose number reads two ways until the file's mark is known. */
  ambiguousNumbers: number;
  /** Cells like `1.234`, refused if the file's mark is a comma. */
  ambiguousPoints: number;
  /** Cells whose date reads two ways until the file's order is known. */
  ambiguousDates: number;
  /** The longest cell of each column. */
  longest: number[];
  /** How its text was read, when it is a text file. */
  encoding: "utf-8" | "windows-1252" | "utf-16le" | "utf-16be";
  /** Cells of each column with the apostrophe an export puts before a formula. */
  guarded: number[];
  /** Cells that begin as a formula and carry none: no export wrote them. */
  bare: number;
  /** Formula cells with no stored value, which stay empty. */
  emptyFormulas: number;
  /** A calendar's: until when it is read, and its tasks left out. */
  calendar?: { until: string; tasks: number };
};

type Started = RouterOutputs["rows"]["importCommit"];

type ImportTarget =
  | { kind: "new"; baseId: string }
  | {
      kind: "existing";
      tableId: string;
      columns: readonly CatalogColumn[];
      canManage: boolean;
      /** A client's table: its foreign keys import as the key they hold. */
      external?: boolean;
    };

const ACCEPT = ".csv,.tsv,.txt,.json,.xlsx,.ics";

const IMPORT_STEPS = ["file", "fields", "preview", "result"] as const;
export type ImportStep = (typeof IMPORT_STEPS)[number];

/**
 * The type of a field the import makes. Where a few values alone kept the
 * column from a number or a date, it says so until another is chosen.
 */
function NewFieldType(props: {
  header: string;
  fieldType: string;
  guess: { fieldType: string; stray?: StrayValues } | undefined;
  onChange: (fieldType: string) => void;
}) {
  const { t } = useLingui();
  const hint = useId();
  const { guess } = props;
  const stray = guess?.fieldType === props.fieldType ? guess.stray : undefined;
  return (
    <div className="flex flex-col gap-1">
      <Select
        aria-label={t`Type of ${{ name: props.header }}`}
        aria-describedby={stray ? hint : undefined}
        className="h-7 min-w-32 text-xs"
        value={props.fieldType}
        onChange={(event) => props.onChange(event.target.value)}
      >
        {IMPORTED_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(FIELD_LABELS[type] ?? raw(type))}
          </option>
        ))}
      </Select>
      {stray ? (
        <p id={hint} className="max-w-48 text-warning">
          {strayText(stray)}
        </p>
      ) : null}
    </div>
  );
}

/** Which values kept a column from the type of all the others. */
function strayText({ fieldType, count, of, first }: StrayValues): string {
  return fieldType === "number"
    ? plural(count, {
        one: `# of the ${of} values read is not a number: “${first}”`,
        other: `# of the ${of} values read are not numbers, such as “${first}”`,
      })
    : plural(count, {
        one: `# of the ${of} values read is not a date: “${first}”`,
        other: `# of the ${of} values read are not dates, such as “${first}”`,
      });
}

/** What a field the import makes is called, and whether that name is free. */
function NewFieldName(props: {
  choice: Choice;
  taken: boolean;
  onChange: (label: string) => void;
}) {
  const { t } = useLingui();
  const why = useId();
  return (
    <div className="flex flex-col gap-1">
      <Input
        aria-label={t`Field name`}
        aria-invalid={props.taken || undefined}
        aria-describedby={props.taken ? why : undefined}
        className="h-7 min-w-36 text-xs"
        value={props.choice.label}
        maxLength={100}
        disabled={props.choice.target !== "new"}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.taken ? (
        <p id={why} className="text-xs text-danger">
          {t`A field already has this name`}
        </p>
      ) : null}
    </div>
  );
}

/**
 * An import as a page of numbered steps, each at its own address: the
 * file, where its columns go, the rows as they will be read, and the
 * result. Leaving it while the rows are written hands the import over to
 * the jobs menu, which says when it ends.
 */
export function ImportPage(props: {
  target: ImportTarget;
  /** The step the address asks for. */
  step: ImportStep | undefined;
  /** Whether the reader may make automations on the table. */
  mayFollow: boolean;
  onStep: (step: ImportStep) => void;
  /** Called once the import is queued: a new table already exists then. */
  onStarted?: (started: Started) => void;
  /** Called when the rows are in. */
  onDone?: () => void;
  /** Leaves for the table: the new one, once the import made it. */
  onFinish: (tableId?: string) => void;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const jobError = useJobErrorText();
  const errorText = useErrorText();
  const refusal = useRefusal();
  const { watch } = useJobs();
  const trackJob = useTrackJob();
  /** The job this page still shows; cleared once the jobs menu follows it. */
  const shown = useRef<string | null>(null);
  /** The table the import made, for a new one. */
  const [made, setMade] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  /** The first row is data, as the person said: no row names the columns. */
  const [noHeader, setNoHeader] = useState(false);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [tableName, setTableName] = useState("");
  const [keyChosen, setKeyChosen] = useState("");
  const [addOptions, setAddOptions] = useState(true);
  const [stripTextGuard, setStripTextGuard] = useState(false);
  const [decimalMark, setDecimalMark] = useState<"" | "." | ",">("");
  const [dayOrder, setDayOrder] = useState<"" | DayOrder>("");
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<ImportReport | null>(null);
  /** The job that keeps the lines it refused, while it does. */
  const [refusedIn, setRefusedIn] = useState<string | null>(null);
  /** The field each column of the file went to, once it is in. */
  const [fields, setFields] = useState<
    Array<{ header: string; column: string }>
  >([]);
  const [running, setRunning] = useState<{
    jobId: string;
    update: JobUpdate | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pasted, setPasted] = useState("");
  const [link, setLink] = useState("");
  /** The address the file was read from, and the sheet asked of it. */
  const [from, setFrom] = useState<{ url: string; sheet?: string } | null>(
    null,
  );
  const [dragging, setDragging] = useState(false);

  const { target } = props;
  const writable = useMemo(
    () =>
      target.kind === "existing"
        ? writableColumns(target.columns, target.external === true)
        : [],
    [target],
  );
  const usedTargets = choices.map((choice) => choice.target);
  /** What a new field is called: the file's own name for one left blank. */
  const nameOf = (choice: Choice, source: number) =>
    choice.label.trim() || t`Field ${{ position: source + 1 }}`;
  const taken = namesTaken(
    choices,
    target.kind === "existing" ? target.columns : [],
    nameOf,
  );
  const mapped = choices.flatMap((choice, source) =>
    choice.target ? [{ choice, source }] : [],
  );
  const upsertSource = keyKept(keyChosen, choices);
  const fieldTypeOf = (choice: Choice) =>
    choice.target === "new"
      ? choice.fieldType
      : writable.find((column) => column.name === choice.target)?.fieldType;
  /** Cells going to a text field with an export's apostrophe in front. */
  const guardedInText = mapped.reduce((sum, { choice, source }) => {
    const fieldType = fieldTypeOf(choice);
    return fieldType === "text" || fieldType === "long_text"
      ? sum + (preview?.guarded[source] ?? 0)
      : sum;
  }, 0);
  /** Mapped columns holding a value longer than their field keeps. */
  const tooLong = mapped.filter(({ choice, source }) => {
    const fieldType = fieldTypeOf(choice);
    const limit =
      fieldType === "text" || fieldType === "long_text"
        ? CELL_TEXT_LIMITS[fieldType]
        : undefined;
    return limit !== undefined && (preview?.longest[source] ?? 0) > limit;
  }).length;
  // Where the comma is the decimal mark, a point can group thousands:
  // `1.234` alone is worth asking.
  const reading = readingIn(locale);
  const asksDecimal =
    preview !== null &&
    (preview.ambiguousNumbers > 0 ||
      (reading.decimalMark === "," && preview.ambiguousPoints > 0));
  const needsReason =
    target.kind === "existing" &&
    mapped.some(({ choice }) =>
      target.columns.some(
        (column) => column.name === choice.target && column.requireReason,
      ),
    );

  const midnightIn = preview
    ? wholeDayZone(preview, choices, writable)
    : undefined;

  function reset() {
    shown.current = null;
    refusal.clear();
    setPreview(null);
    setNoHeader(false);
    setChoices([]);
    setResult(null);
    setRunning(null);
    setKeyChosen("");
    setDecimalMark("");
    setDayOrder("");
    setStripTextGuard(false);
    setReason("");
    setPasted("");
    setLink("");
    setFrom(null);
    setFields([]);
  }

  // A file read and not yet imported is lost if the page is left.
  const leave = useLeaveGuard(preview !== null && !running && !result);
  // Left while its rows are written, the import goes on: the jobs menu
  // says when it ends.
  const handOver = useRef<() => void>(() => undefined);
  useEffect(() => {
    handOver.current = () => {
      const jobId = shown.current;
      if (!jobId) return;
      shown.current = null;
      void trackJob(jobId, {
        label: t`Importing…`,
        onDone: (job) => {
          props.onDone?.();
          const done = importReport(job.result);
          return {
            message: [importSentence(done), ...importNotes(done)].join(" "),
          };
        },
        onFailed: keptSentence,
      });
    };
  });
  useEffect(() => () => handOver.current(), []);

  /** Sends a file, or the link to one, and gives what the server read. */
  async function ask(
    path: "/api/import/preview" | "/api/import/link" | "/api/import/again",
    init: RequestInit,
    /** What an unreadable answer means here, when it is not the file's. */
    unreadable?: string,
  ): Promise<Preview | undefined> {
    refusal.clear();
    setBusy(true);
    try {
      const query =
        target.kind === "new"
          ? `baseId=${encodeURIComponent(target.baseId)}`
          : `tableId=${encodeURIComponent(target.tableId)}`;
      const response = await reach(`${path}?${query}`, {
        method: "POST",
        ...init,
      });
      const json: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        refusal.show(
          response.status === 413
            ? t`File too large (256 MB, 64 MB for Excel, 20 MB for JSON or a calendar).`
            : unreadable !== undefined &&
                refusedAs(
                  json,
                  "invalid_import",
                  "import_file_empty",
                  "import_too_many_columns",
                )
              ? unreadable
              : errorText(json),
        );
        return undefined;
      }
      return json as Preview;
    } catch (cause) {
      refusal.say(cause);
      return undefined;
    } finally {
      setBusy(false);
    }
  }

  /** Shows what was read, each column sent where its name says. */
  function show(parsed: Preview) {
    const first = initialChoices(
      parsed,
      target.kind === "existing" ? writable : null,
    );
    setPreview(parsed);
    setKeyChosen(target.kind === "existing" ? initialKey(parsed, first) : "");
    setChoices(first);
    // An export puts the apostrophe before every such text, so a file
    // where none goes without came from one: its texts are given back.
    setStripTextGuard(carriesGuard(parsed.format) && parsed.bare === 0);
  }

  async function read(
    path: "/api/import/preview" | "/api/import/link",
    init: RequestInit,
  ) {
    const parsed = await ask(path, init);
    if (!parsed) return;
    show(parsed);
    setNoHeader(false);
    props.onStep("fields");
    // English is written both ways; the other languages put the day first.
    setDayOrder(reading.dayOrder ?? "");
    setTableName(nameFromFile(parsed.filename));
  }

  /** Reads the same file as the person says it is: a sheet, a header or none. */
  async function readAgain(said: { sheet?: string; noHeader: boolean }) {
    if (!preview || busy) return;
    const parsed = await ask(
      "/api/import/again",
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ importId: preview.importId, ...said }),
      },
      // The file was read once already: the sheet asked for is the reason.
      said.sheet !== undefined && said.sheet !== preview.sheet
        ? t`“${{ name: said.sheet }}” cannot be imported: the sheet is empty, or has more than 200 columns.`
        : undefined,
    );
    if (!parsed) return;
    show(parsed);
    setNoHeader(said.noHeader);
    if (said.sheet !== undefined) {
      setFrom((current) => current && { ...current, sheet: said.sheet });
    }
  }

  function upload(file: File) {
    setFrom(null);
    return read("/api/import/preview", { body: fileBody(file) });
  }

  function readLink() {
    setFrom({ url: link.trim() });
    return read("/api/import/link", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: link.trim() }),
    });
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void upload(file);
  }

  function update(index: number, patch: Partial<Choice>) {
    setChoices((current) =>
      current.map((choice, at) =>
        at === index ? { ...choice, ...patch } : choice,
      ),
    );
  }

  async function commit() {
    if (!preview) return;
    refusal.clear();
    setBusy(true);
    try {
      const mapping = mapped.map(({ choice, source }) =>
        choice.target === "new"
          ? {
              source,
              create: {
                label: nameOf(choice, source),
                fieldType: choice.fieldType as (typeof IMPORTED_TYPES)[number],
              },
            }
          : { source, column: choice.target },
      );
      const started = await trpc.rows.importCommit.mutate({
        importId: preview.importId,
        target:
          target.kind === "new"
            ? { kind: "new", baseId: target.baseId, name: tableName.trim() }
            : { kind: "existing", tableId: target.tableId },
        mapping,
        upsertSource: upsertSource === "" ? undefined : Number(upsertSource),
        addOptions,
        reason: reason.trim() || undefined,
        decimalMark: decimalMark === "" ? undefined : decimalMark,
        dayOrder: dayOrder === "" ? undefined : dayOrder,
        timeZone: getLocalTimeZone(),
        stripTextGuard: guardedInText > 0 && stripTextGuard,
      });
      props.onStarted?.(started);
      if ("tableId" in started) setMade(started.tableId);
      shown.current = started.jobId;
      props.onStep("result");
      setRunning({ jobId: started.jobId, update: null });
      setBusy(false);
      const job = await watch(started.jobId, (update) =>
        setRunning((current) =>
          current?.jobId === started.jobId ? { ...current, update } : current,
        ),
      );
      // Closed meanwhile: the toast that took over reports the end.
      if (shown.current !== started.jobId) return;
      setRunning(null);
      if (job.status === "done") {
        setResult(importReport(job.result));
        setRefusedIn(job.download ? job.id : null);
        setFields(
          importedFields(
            job.result,
            mapped.map(({ source }) => preview.headers[source] ?? ""),
          ),
        );
        props.onDone?.();
      } else if (job.status === "cancelled") {
        toast.message(
          t`Import cancelled: ${plural(job.done, { one: "the # row already written is kept", other: "the # rows already written are kept" })}.`,
        );
        props.onDone?.();
        reset();
        props.onStep("file");
      } else {
        const kept = keptSentence(job);
        refusal.show(kept ? `${jobError(job)} ${kept}` : jobError(job));
        if (kept) props.onDone?.();
        setPreview(null);
      }
    } catch (cause) {
      setRunning(null);
      refusal.say(cause);
    } finally {
      setBusy(false);
    }
  }

  /** Why a column that has a field of its name is left out, when it is. */
  const skippedWhy = (header: string): string | undefined => {
    const named =
      target.kind === "existing" ? leftOut(header, target.columns) : undefined;
    return named === "calculated"
      ? t`Calculated: not imported`
      : named === "link"
        ? t`Links: not imported`
        : named === "file"
          ? t`Files: not imported`
          : named === "read"
            ? t`Read only: not imported`
            : undefined;
  };
  const title = target.kind === "new" ? t`Import a new table` : t`Import rows`;
  const reachable = (step: ImportStep) =>
    step === "file"
      ? running === null
      : step === "result"
        ? running !== null || result !== null
        : preview !== null && running === null && result === null;
  const current = stepShown(IMPORT_STEPS, props.step, reachable);
  const destination = (choice: Choice, source: number) =>
    choice.target === "new"
      ? nameOf(choice, source)
      : (writable.find((column) => column.name === choice.target)?.label ??
        choice.target);
  const ready =
    mapped.length > 0 &&
    taken.size === 0 &&
    (target.kind !== "new" || tableName.trim() !== "");

  return (
    <div className="flex flex-col gap-6">
      {leave.guard}
      <Steps
        label={t`Steps of the import`}
        steps={[
          { id: "file", label: t`File` },
          { id: "fields", label: t`Fields` },
          { id: "preview", label: t`Preview` },
          { id: "result", label: t`Result` },
        ]}
        current={current}
        reachable={reachable}
        onStep={props.onStep}
      />
      <h2 className="sr-only">{title}</h2>
      {current === "result" && running ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>
            {running.update && jobPercent(running.update) !== null
              ? t`Importing: ${{ done: running.update.done }} of ${{ total: running.update.total ?? 0 }} rows.`
              : running.update?.status === "running"
                ? t`Preparing the import…`
                : t`Import queued…`}
          </p>
          <div
            className="h-2 contrast-edge overflow-hidden rounded bg-muted"
            role="progressbar"
            aria-label={t`Import progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={
              running.update
                ? (jobPercent(running.update) ?? undefined)
                : undefined
            }
          >
            <div
              className="h-full bg-primary transition-[width]"
              style={{
                width: `${running.update ? (jobPercent(running.update) ?? 5) : 5}%`,
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t`You can leave this page: the import goes on and stays in the jobs menu.`}
          </p>
          <Refusal text={refusal.text} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                trpc.jobs.cancel
                  .mutate({ jobId: running.jobId })
                  .catch((cause: unknown) => refusal.say(cause));
              }}
            >
              {t`Cancel the import`}
            </Button>
            <Button onClick={() => props.onFinish(made ?? undefined)}>
              {t`Continue in the background`}
            </Button>
          </div>
        </div>
      ) : current === "result" && result ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>{importSentence(result)}</p>
          {importNotes(result).map((note) => (
            <p key={note} role="status" className="text-xs text-warning">
              {note}
            </p>
          ))}
          <ImportTables result={result} />
          {refusedIn && result.refused ? (
            <RefusedLines
              jobId={refusedIn}
              refused={result.refused}
              className="self-start"
            />
          ) : null}
          {props.mayFollow && from && !noHeader && made ? (
            <FollowAddress
              tableId={made}
              address={from}
              fields={fields}
              header={
                // A calendar's last column names each of its dates.
                upsertSource === ""
                  ? preview?.format === "ics"
                    ? preview.headers.at(-1)
                    : undefined
                  : preview?.headers[Number(upsertSource)]
              }
              reading={{
                addOptions,
                locale,
                ...(decimalMark === "" ? {} : { decimalMark }),
                ...(dayOrder === "" ? {} : { dayOrder }),
                ...(guardedInText > 0 && stripTextGuard
                  ? { stripTextGuard }
                  : {}),
              }}
            />
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                reset();
                props.onStep("file");
              }}
            >
              {t`Import another file`}
            </Button>
            <Button onClick={() => props.onFinish(made ?? undefined)}>
              {t`Open the table`}
            </Button>
          </div>
        </div>
      ) : current === "file" || !preview ? (
        <div className="flex flex-col gap-3">
          <label
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            className={`flex cursor-pointer flex-col items-center gap-2 rounded-sm border-2 border-dashed px-6 py-10 text-center text-sm focus-within:outline-2 focus-within:outline-ring ${
              dragging ? "border-primary bg-accent" : "border-border"
            }`}
          >
            {busy ? (
              <Spinner />
            ) : (
              <FileUp className="h-8 w-8 text-muted-foreground" aria-hidden />
            )}
            <span className="font-medium">
              {t`Drop a file or click to choose one`}
            </span>
            <span className="text-xs text-muted-foreground">
              {t`CSV, TSV, JSON, or Excel (.xlsx), whose first row names the columns, or a calendar (.ics), read as one row per date.`}
            </span>
            <input
              type="file"
              accept={ACCEPT}
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
                event.target.value = "";
              }}
            />
          </label>
          <Refusal text={refusal.text} />
          <form
            noValidate
            className="mt-3 flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (link.trim()) void readLink();
            }}
          >
            <Label htmlFor="import-link">{t`Or import from a link`}</Label>
            <div className="flex gap-2">
              <Input
                id="import-link"
                type="url"
                inputMode="url"
                className="min-w-0 flex-1"
                placeholder="https://"
                aria-describedby="import-link-hint"
                maxLength={2000}
                value={link}
                onChange={(event) => setLink(event.target.value)}
              />
              <Button
                type="submit"
                variant="outline"
                disabled={busy || !link.trim()}
              >
                {t`Read the link`}
              </Button>
            </div>
            <span
              id="import-link-hint"
              className="text-xs text-muted-foreground"
            >
              {t`A public HTTPS address that downloads the file. A share link from Google Sheets (the sheet it shows), Google Drive, Dropbox, SharePoint, GitHub, or GitLab works too, once the file is shared with anyone who has the link. It is read now; once its rows are in, the table can follow it.`}
            </span>
          </form>
          <div className="mt-3 flex flex-col gap-2">
            <Label htmlFor="import-paste">
              {t`Or paste rows copied from a spreadsheet`}
            </Label>
            <textarea
              id="import-paste"
              rows={4}
              className="w-full resize-y rounded-md border border-border bg-card px-3 py-2 font-mono text-xs focus-visible:outline-2 focus-visible:outline-ring"
              placeholder={t`The first line names the columns.`}
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
            />
            <Button
              variant="outline"
              className="self-end"
              disabled={busy || !pasted.trim()}
              onClick={() => {
                const file = pastedFile(pasted, t`Pasted data`);
                if (file) void upload(file);
              }}
            >
              {t`Use the pasted data`}
            </Button>
          </div>
        </div>
      ) : current === "fields" ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted-foreground">
            {t`${{ file: preview.filename }}: ${plural(preview.total, { one: "# row found", other: "# rows found" })}.`}
          </p>
          {preview.calendar ? (
            <p className="text-xs text-muted-foreground">
              {t`Events that repeat are read up to ${{ day: formatDate(preview.calendar.until, locale) }}.`}
              {preview.calendar.tasks > 0
                ? ` ${plural(preview.calendar.tasks, {
                    one: "The file also holds # task: it is no event, and is left out.",
                    other:
                      "The file also holds # tasks: they are no events, and are left out.",
                  })}`
                : ""}
            </p>
          ) : null}
          {(preview.sheets?.length ?? 0) > 1 ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="import-sheet">{t`Sheet`}</Label>
              <Select
                id="import-sheet"
                value={preview.sheet}
                onChange={(event) =>
                  void readAgain({ sheet: event.target.value, noHeader })
                }
              >
                {preview.sheets?.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          {preview.format === "json" || preview.format === "ics" ? null : (
            <label className="flex items-center gap-2">
              <Checkbox
                checked={!noHeader}
                onChange={(event) =>
                  void readAgain({
                    sheet: preview.sheet,
                    noHeader: !event.target.checked,
                  })
                }
              />
              {t`The first row names the columns`}
            </label>
          )}
          {target.kind === "new" ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="import-table-name">{t`Table name`}</Label>
              <Input
                id="import-table-name"
                value={tableName}
                maxLength={NAME_CHARS}
                onChange={(event) => setTableName(event.target.value)}
              />
            </div>
          ) : null}
          <TableScroll
            label={t`Fields`}
            className="rounded-sm border border-border"
          >
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted text-left">
                <tr>
                  <th className="px-2 py-1.5">{t`File column`}</th>
                  <th className="px-2 py-1.5">{t`Destination`}</th>
                  <th className="px-2 py-1.5">{t`Type`}</th>
                </tr>
              </thead>
              <tbody>
                {preview.headers.map((header, index) => {
                  const choice = choices[index];
                  if (!choice) return null;
                  const examples = preview.sample
                    .slice(0, 3)
                    .map((cells) => cells[index] ?? "")
                    .filter((value) => value !== "")
                    .join(" · ");
                  return (
                    <tr
                      key={index}
                      className="border-t border-border align-top"
                    >
                      <td className="px-2 py-1.5">
                        <div className="font-medium">{header}</div>
                        <div className="max-w-56 truncate text-muted-foreground">
                          {examples || "—"}
                        </div>
                      </td>
                      <td className="px-2 py-1.5">
                        {target.kind === "new" ? (
                          <div className="flex items-center gap-2">
                            <Checkbox
                              aria-label={t`Import ${{ name: header }}`}
                              checked={choice.target === "new"}
                              onChange={(event) =>
                                update(index, {
                                  target: event.target.checked ? "new" : "",
                                })
                              }
                            />
                            <NewFieldName
                              choice={choice}
                              taken={taken.has(index)}
                              onChange={(label) => update(index, { label })}
                            />
                          </div>
                        ) : (
                          <div className="flex flex-col gap-1">
                            <Select
                              aria-label={t`Destination of ${{ name: header }}`}
                              className="h-7 min-w-36 text-xs"
                              value={choice.target}
                              onChange={(event) =>
                                update(index, { target: event.target.value })
                              }
                            >
                              <option value="">{t`Skip`}</option>
                              {writable.map((column) => (
                                <option
                                  key={column.name}
                                  value={column.name}
                                  disabled={
                                    choice.target !== column.name &&
                                    usedTargets.includes(column.name)
                                  }
                                >
                                  {column.label}
                                </option>
                              ))}
                              {target.canManage ? (
                                <option value="new">{t`New field`}</option>
                              ) : null}
                            </Select>
                            {choice.target === "new" ? (
                              <NewFieldName
                                choice={choice}
                                taken={taken.has(index)}
                                onChange={(label) => update(index, { label })}
                              />
                            ) : null}
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-1.5">
                        {choice.target === "new" ? (
                          <NewFieldType
                            header={header}
                            fieldType={choice.fieldType}
                            guess={preview.inferred[index]}
                            onChange={(fieldType) =>
                              update(index, { fieldType })
                            }
                          />
                        ) : (
                          <span className="text-muted-foreground">
                            {choice.target
                              ? t(
                                  FIELD_LABELS[
                                    writable.find(
                                      (c) => c.name === choice.target,
                                    )?.fieldType ?? ""
                                  ] ?? raw(""),
                                )
                              : (skippedWhy(header) ?? "—")}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
          <Refusal text={refusal.text} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                reset();
                props.onStep("file");
              }}
            >
              {t`Choose another file`}
            </Button>
            <Button
              onClick={() => props.onStep("preview")}
              disabled={!ready}
              aria-describedby={!ready ? "import-preview-reason" : undefined}
            >
              {t`See the preview`}
            </Button>
            {!ready ? (
              <p
                id="import-preview-reason"
                className="basis-full text-right text-xs text-muted-foreground"
              >
                {mapped.length === 0
                  ? t`Map at least one field to continue.`
                  : taken.size > 0
                    ? t`Give each new field a name of its own to continue.`
                    : t`Name the table to continue.`}
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted-foreground">
            {t`The file's first rows, each value as the file holds it, under the field it goes to.`}
          </p>
          <TableScroll
            label={t`The first rows of the file`}
            className="rounded-sm border border-border"
          >
            <table className="w-full text-xs">
              <caption className="sr-only">{t`The first rows of the file`}</caption>
              <thead className="bg-muted text-left">
                <tr>
                  {mapped.map(({ choice, source }) => (
                    <th
                      key={source}
                      scope="col"
                      className="px-2 py-1.5 whitespace-nowrap"
                    >
                      {destination(choice, source)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.sample.map((cells, row) => (
                  <tr key={row} className="border-t border-border">
                    {mapped.map(({ source }) => (
                      <td
                        key={source}
                        className="max-w-64 truncate px-2 py-1.5"
                      >
                        {cells[source] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          {asksDecimal ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="import-decimal">
                {t`What separates the decimals in this file?`}
              </Label>
              <Select
                id="import-decimal"
                value={decimalMark}
                onChange={(event) =>
                  setDecimalMark(event.target.value as "" | "." | ",")
                }
              >
                <option value="">{t`Not said: refuse 1,234, and read 1.234 with a decimal point`}</option>
                <option value=".">{t`A point: 1,234 is one thousand two hundred and thirty-four`}</option>
                <option value=",">{t`A comma: 1,234 is one point two three four`}</option>
              </Select>
              {preview.ambiguousNumbers > 0 ? (
                <p className="text-xs text-muted-foreground">
                  {plural(preview.ambiguousNumbers, {
                    one: "# value can be read in two ways, such as 1,234.",
                    other: "# values can be read in two ways, such as 1,234.",
                  })}
                </p>
              ) : null}
            </div>
          ) : null}
          {decimalMark === "," && preview.ambiguousPoints > 0 ? (
            <p role="status" className="text-xs text-warning">
              {plural(preview.ambiguousPoints, {
                one: "With a comma for decimals, # value such as 1.234 reads two ways and will be refused: write it 1234 or 1,234.",
                other:
                  "With a comma for decimals, # values such as 1.234 read two ways and will be refused: write them 1234 or 1,234.",
              })}
            </p>
          ) : null}
          {preview.ambiguousDates > 0 ? (
            <div className="flex flex-col gap-1">
              <Label htmlFor="import-day-order">
                {t`What comes first in this file's dates?`}
              </Label>
              <Select
                id="import-day-order"
                value={dayOrder}
                onChange={(event) =>
                  setDayOrder(event.target.value as "" | DayOrder)
                }
              >
                <option value="">{t`Not said: refuse these dates`}</option>
                <option value="day-first">{t`The day: 03/04/2026 is 3 April`}</option>
                <option value="month-first">{t`The month: 03/04/2026 is 4 March`}</option>
              </Select>
              <p className="text-xs text-muted-foreground">
                {plural(preview.ambiguousDates, {
                  one: "# date can be read in two ways, such as 03/04/2026. A field with its own date format follows it.",
                  other:
                    "# dates can be read in two ways, such as 03/04/2026. A field with its own date format follows it.",
                })}
              </p>
            </div>
          ) : null}
          {midnightIn ? (
            <p className="text-xs text-muted-foreground">
              {t`Events of whole days are kept at midnight, in this time zone: ${{ zone: midnightIn }}.`}
            </p>
          ) : null}
          {preview.encoding === "windows-1252" ? (
            <p role="status" className="text-xs text-warning">
              {t`This file is not in UTF-8: it is read as Windows-1252. Check its accents in the examples above.`}
            </p>
          ) : null}
          {preview.emptyFormulas > 0 ? (
            <p role="status" className="text-xs text-warning">
              {plural(preview.emptyFormulas, {
                one: "# formula has no stored value: its cell will stay empty.",
                other:
                  "# formulas have no stored value: their cells will stay empty.",
              })}
            </p>
          ) : null}
          {guardedInText > 0 ? (
            <label className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={stripTextGuard}
                onChange={(event) => setStripTextGuard(event.target.checked)}
              />
              {plural(guardedInText, {
                one: "Remove the apostrophe before =, +, - or @ in # text value (a CSV export adds it)",
                other:
                  "Remove the apostrophe before =, +, - or @ in # text values (a CSV export adds it)",
              })}
            </label>
          ) : null}
          {tooLong > 0 ? (
            <p role="status" className="text-xs text-warning">
              {t`Some values are longer than their field holds (4,000 characters for a text, 20,000 for a long text): their rows will be refused and listed, nothing is cut.`}
            </p>
          ) : null}
          {target.kind === "existing" ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor="import-upsert">{t`Existing rows`}</Label>
                <Select
                  id="import-upsert"
                  value={upsertSource}
                  onChange={(event) => setKeyChosen(event.target.value)}
                >
                  <option value="">{t`Add every row`}</option>
                  {mapped.map(({ source }) => (
                    <option key={source} value={String(source)}>
                      {t`Update when “${{ name: preview.headers[source] ?? "" }}” matches`}
                    </option>
                  ))}
                </Select>
              </div>
              {target.canManage ? (
                <label className="flex items-center gap-2 text-xs">
                  <Checkbox
                    checked={addOptions}
                    onChange={(event) => setAddOptions(event.target.checked)}
                  />
                  {t`Add missing select options`}
                </label>
              ) : null}
              {needsReason ? (
                <div className="flex flex-col gap-1">
                  <Label htmlFor="import-reason">
                    {t`Reason for the change`}
                  </Label>
                  <Input
                    id="import-reason"
                    value={reason}
                    maxLength={500}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          {needsReason && !reason.trim() ? (
            <p className="text-xs text-muted-foreground">
              {t`Give a reason to import.`}
            </p>
          ) : null}
          <Refusal text={refusal.text} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => props.onStep("fields")}
              disabled={busy}
            >
              {t`Back to the fields`}
            </Button>
            <Button
              onClick={() => void commit()}
              disabled={busy || !ready || (needsReason && !reason.trim())}
            >
              {busy ? <Spinner /> : null}
              {t`Import ${plural(preview.total, { one: "# row", other: "# rows" })}`}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
