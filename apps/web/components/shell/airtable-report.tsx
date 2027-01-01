import type { AirtableNote } from "@tableurdb/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

/** What did not come over from Airtable as it was, in a sentence each. */
const AIRTABLE_NOTE_TEXT: Record<AirtableNote, MessageDescriptor> = {
  attachments_as_names: msg`attachments carried over by name: the files are not copied`,
  files_past_cell: msg`files left in Airtable: a cell holds 20 at most here`,
  files_too_large: msg`files left in Airtable: larger than this instance takes`,
  files_refused: msg`files left in Airtable: of a kind this instance refuses`,
  files_no_room: msg`files left in Airtable: a storage quota has no room for them`,
  files_unread: msg`files left in Airtable: they could not be read`,
  people_as_text: msg`people carried over as text (name and address)`,
  rollup_as_values: msg`rollup carried over as values: Airtable's API does not give its calculation`,
  formula_as_values: msg`formula carried over as values: it reads a field or a function that does not work the same here`,
  lookup_as_values: msg`lookup carried over as values`,
  system_as_values: msg`created time, modified time, or number carried over as values`,
  unknown_as_text: msg`type without an equivalent carried over as text`,
  select_as_text: msg`choices carried over as text: none, more than 200, or one longer than 80 characters`,
  values_as_text: msg`carried over as text: a value is not of its type (a link without https://, for example)`,
  values_as_numbers: msg`carried over as numbers: a value is not of its type (a negative duration, for example)`,
  text_cut: msg`texts cut to their first 20,000 characters`,
  button_skipped: msg`button not carried over`,
  view_settings: msg`view filters, sorts, and hidden fields not carried over: Airtable's API does not give them`,
  view_skipped: msg`view not carried over: its type has no equivalent`,
  table_skipped: msg`table not carried over: a base holds 100 tables at most here`,
};

type Item = {
  table?: unknown;
  field?: unknown;
  view?: unknown;
  note?: unknown;
  count?: unknown;
  files?: unknown;
};

/** The files a note names, and how many more it counts. */
function filesOf(item: Item): { names: string; more: number } | null {
  const named = (Array.isArray(item.files) ? item.files : []).filter(
    (name): name is string => typeof name === "string",
  );
  if (named.length === 0) return null;
  const count = typeof item.count === "number" ? item.count : named.length;
  return { names: named.join(", "), more: Math.max(0, count - named.length) };
}

/** The import's report, as a list a person reads before using the base. */
export function AirtableReport({ report }: { report: unknown }) {
  const { t } = useLingui();
  const items = (Array.isArray(report) ? report : []) as Item[];
  if (items.length === 0) return null;
  return (
    <details className="mt-1 text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        {plural(items.length, {
          one: "# point to check",
          other: "# points to check",
        })}
      </summary>
      <ul
        tabIndex={0} // NOSONAR: scrollable list takes the keyboard
        className="mt-1 max-h-48 list-disc overflow-y-auto pl-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {items.map((item, index) => {
          const where = [item.table, item.field ?? item.view]
            .filter((part): part is string => typeof part === "string")
            .join(" › ");
          const note: MessageDescriptor | undefined =
            typeof item.note === "string" && item.note in AIRTABLE_NOTE_TEXT
              ? AIRTABLE_NOTE_TEXT[item.note as AirtableNote]
              : undefined;
          const files = filesOf(item);
          return (
            <li key={index}>
              {where ? <span className="font-medium">{where} : </span> : null}
              {note ? t(note) : JSON.stringify(item.note)}
              {files ? (
                <span className="block break-words text-muted-foreground">
                  {files.names}
                  {files.more > 0
                    ? ` ${plural(files.more, { one: "and # more", other: "and # more" })}`
                    : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
