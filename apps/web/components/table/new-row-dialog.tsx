import { ownValue } from "@tableurdb/core";
import { sendFile, tableFileUrl } from "../../lib/send-file";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDraft,
  DialogFooter,
  getLocalTimeZone,
  Loading,
  SkeletonText,
  Spinner,
} from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useEffect, useState, type SubmitEvent } from "react";
import { useErrorText } from "../../lib/errors";
import { useSession } from "../../lib/session";
import { useTRPC } from "../../lib/trpc";
import type { CatalogColumn } from "../../lib/types";
import {
  answersHolding,
  isForwardLink,
  newRowDefaults,
  newRowFields,
} from "./new-row-fields";
import { useTable } from "./table-context";
import { AnswerFields } from "../views/answer-fields";
import { useAnswers } from "../views/use-answers";

/** One linked row, looked up by its label. */
function LinkInput(props: {
  column: CatalogColumn;
  value: string;
  onChange: (id: string) => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const api = useTRPC();
  const { table } = useTable();
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [label, setLabel] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const candidates = useQuery(
    api.rows.linkCandidates.queryOptions({
      tableId: table.id,
      column: props.column.name,
      search: debounced || undefined,
      limit: 8,
    }),
  );
  return (
    <div className="flex flex-col gap-1">
      <input
        id={`form-${props.column.name}`}
        className="h-9 rounded-md border border-border bg-card px-3 text-sm"
        placeholder={t`Search a linked row`}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {props.value ? (
        <p className="text-xs text-muted-foreground">
          {t`Chosen: ${{ label: label || props.value }}`}
        </p>
      ) : null}
      <ul
        className="flex max-h-32 flex-col overflow-y-auto rounded-md border border-border"
        aria-label={t`Suggested rows for ${{ field: props.column.label }}`}
      >
        {candidates.isLoading ? (
          <li className="p-2">
            <Loading>
              <SkeletonText lines={2} />
            </Loading>
          </li>
        ) : null}
        {candidates.isError && !candidates.data ? (
          <li className="p-2 text-xs text-danger">
            {errorText(candidates.error)}
          </li>
        ) : null}
        {!candidates.isLoading &&
        !candidates.isError &&
        (candidates.data?.rows.length ?? 0) === 0 ? (
          <li className="p-2 text-xs text-muted-foreground">
            {t`No matching row`}
          </li>
        ) : null}
        {(candidates.data?.rows ?? []).map((item) => (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={item.id === props.value}
              className="flex w-full items-center gap-2 px-2 py-1 text-left text-sm hover:bg-muted"
              onClick={() => {
                setLabel(item.label);
                props.onChange(item.id === props.value ? "" : item.id);
              }}
            >
              <span className="truncate">{item.label || "—"}</span>
              {item.id === props.value ? (
                <Check className="ml-auto h-4 w-4 text-primary" aria-hidden />
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * A new row filled before it is sent: a client's database checks it as a
 * whole (a required value, a linked row), and a table of TableurDB's own
 * with a required field refuses an empty row. A row either would refuse
 * is never tried. What is refused is said in a message, and the values
 * stay for another try.
 */
export function NewRowDialog(props: {
  open: boolean;
  columns: readonly CatalogColumn[];
  /** A client's table, whose database decides what a new row needs. */
  external: boolean;
  /** Values the view, a card, a day or a template already gives the row. */
  initial?: Readonly<Record<string, unknown>>;
  onClose: () => void;
  onCreate: (values: Record<string, unknown>) => Promise<string | undefined>;
}) {
  const { t } = useLingui();
  const { people, peopleFailed, locale, table } = useTable();
  const me = useSession().data?.id;
  // A client's database gives its own defaults, which it alone knows.
  const defaults = newRowDefaults(props.external ? [] : props.columns, {
    me: me !== undefined && people.has(me) ? me : null,
    timeZone: getLocalTimeZone(),
  });
  const asked = newRowFields(props.columns, props.external).map((column) => ({
    column,
    label: column.label,
    ...(defaults.later.has(column.name)
      ? { description: t`Left empty, it takes the moment the row is added.` }
      : {}),
    required: column.required && !defaults.later.has(column.name),
  }));
  const opens = answersHolding(
    props.columns,
    { ...defaults.shown, ...props.initial },
    locale,
  );
  const answers = useAnswers({
    given: {},
    opens,
    locale,
    oneRow: isForwardLink,
  });
  const [busy, setBusy] = useState(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    const out = answers.read(asked);
    if (!out) return;
    // Emptied by hand, a field stays empty: left out, it would take back
    // the value the dialog opened it on.
    for (const { column } of asked) {
      if (Object.hasOwn(opens, column.name) && !Object.hasOwn(out, column.name))
        out[column.name] = null;
    }
    setBusy(true);
    try {
      const id = await props.onCreate(out);
      if (id) {
        // The row appears in the grid: that is the confirmation.
        answers.clear();
        props.onClose();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        fullOnPhone
        title={t`New row`}
        description={
          props.external
            ? t`The row is added in the client's database, which checks the values. A field left empty takes the database's default.`
            : t`Fields marked with an asterisk need a value before the row is added.`
        }
      >
        <DialogDraft changed={answers.changed} />
        <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
          <AnswerFields
            asked={asked}
            answers={answers}
            people={people}
            peopleFailed={peopleFailed}
            send={(_column, file) => sendFile(tableFileUrl(table.id), file)}
            control={(column) =>
              isForwardLink(column) ? (
                <LinkInput
                  column={column}
                  value={String(ownValue(answers.values, column.name) ?? "")}
                  onChange={(id) => answers.answer(column.name, id)}
                />
              ) : null
            }
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={busy || answers.sending}>
              {busy ? <Spinner /> : null}
              {t`Add the row`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
