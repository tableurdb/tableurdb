import { ownValue, readLongList } from "@tableurdb/core";
import { Avatar, Button, Loading, SkeletonText } from "@tableurdb/ui";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { sayAndReport } from "../../lib/act";
import { useErrorText } from "../../lib/errors";
import { attachmentList, cellDisplay, formatInstant } from "../../lib/format";
import { useLocale } from "../../lib/i18n";
import { raw } from "../../lib/known-text";
import { type RouterOutputs, trpc, useTRPC } from "../../lib/trpc";
import { type CatalogColumn, grants, type RowItem } from "../../lib/types";
import { rowStateWord } from "../fields/use-row-states";
import { changeSourceWord } from "../history/change-source";
import { LoadFailed } from "../shell/load-failed";
import { useTable } from "../table/table-context";
import { keepsHistory } from "./field-notes";
import { circuitWord } from "./circuit-labels";
import { linkedTitles } from "./history-links";
import { offersWholeRow } from "./put-back";
import { stepTaken } from "./row-status-model";
import { useTableCircuit } from "./use-table-circuit";

const SKIP = new Set([
  "id",
  "tableurdb_status",
  "tableurdb_seq",
  "tableurdb_position",
  "tableurdb_created_at",
  "tableurdb_updated_at",
  "tableurdb_created_by",
  "tableurdb_updated_by",
]);

const ACTION_LABELS: Record<string, MessageDescriptor> = {
  insert: msg`created the row`,
  update: msg({ message: "edited", context: "what someone did" }),
  delete: msg`deleted the row`,
  submit: msg`submitted`,
  lock: msg`locked`,
  unlock: msg`unlocked`,
  sign: msg`signed`,
  changed: msg`found a change made outside TableurDB`,
  restored: msg`found the sealed values back`,
  resealed: msg`renewed the seal after an update, the values unchanged`,
  remapped: msg`moved the row to another state when the table's circuit changed`,
  // On a client's row, whose trail keeps the step and not its two states.
  transition: msg`moved the row to another state`,
  replaced: msg`added the row under the key of one that was gone: what was kept for that one ends here`,
  rekeyed: msg`followed the row to its new key, the client's table having taken another`,
};

const MOVED = msg`moved the row`;

/** A step of the circuit, the four of the first one by their own key. */
const STEPS: ReadonlySet<string> = new Set([
  "transition",
  "submit",
  "lock",
  "unlock",
  "sign",
]);

/** One change of a row's history, of TableurDB's own row or of a client's. */
type HistoryEvent = RouterOutputs["rows"]["audit"]["events"][number];

/**
 * What was done to a row, the latest first: all of it, or what changed one
 * of its fields alone (`about`, ADR 0248).
 */
export function RowHistory({
  row,
  about,
  onRead,
}: {
  row: RowItem;
  about: CatalogColumn | undefined;
  /** Told once the list is drawn: the panel then shows it whole. */
  onRead: () => void;
}) {
  const { t, i18n } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  const table = useTable();
  const circuit = useTableCircuit(table.table.id);
  const { locale } = useLocale();
  // The latest changes first; each earlier page is asked for from where
  // the one before it ended.
  const kept = !about || keepsHistory(about);
  const audit = useInfiniteQuery(
    api.rows.audit.infiniteQueryOptions(
      {
        tableId: table.table.id,
        recordId: row.id,
        ...(about ? { field: about.name } : {}),
      },
      { getNextPageParam: (page) => page.next ?? undefined, enabled: kept },
    ),
  );
  const read = audit.data !== undefined || !kept;
  const told = useEffectEvent(onRead);
  useEffect(() => {
    if (read) told();
  }, [read]);
  const events = (audit.data?.pages ?? []).flatMap<HistoryEvent>(
    (page) => page.events,
  );
  async function putBack(eventId: string, field?: string) {
    const asked = {
      tableId: table.table.id,
      recordId: row.id,
      eventId,
      ...(field ? { field } : {}),
      seen: row,
    };
    try {
      await trpc.rows.revert.mutate(asked);
      await queryClient.invalidateQueries({
        queryKey: api.rows.audit.infiniteQueryKey({
          tableId: table.table.id,
          recordId: row.id,
        }),
      });
    } catch (cause) {
      sayAndReport(cause, errorText);
      await audit.refetch();
    }
  }
  const byName = new Map(
    table.table.columns.map((column) => [column.name, column]),
  );
  const named = Object.assign(
    {},
    ...(audit.data?.pages ?? []).map((page) => page.linked),
  ) as Record<string, string>;
  // Linked rows as the history writes them: by their titles, those it cannot
  // name counted, never by their ids. A client's rows are named while they
  // are linked: nothing is asked of its database for the others.
  const linkNames = (key: string, value: unknown) => {
    const links = linkedTitles(value, row[key as keyof RowItem], named);
    if (!links) return undefined;
    const unnamed = table.table.external
      ? plural(links.unnamed, {
          one: "# row no longer linked",
          other: "# rows no longer linked",
        })
      : plural(links.unnamed, {
          one: "# row deleted or not shared with you",
          other: "# rows deleted or not shared with you",
        });
    return [...links.titles, ...(links.unnamed > 0 ? [unnamed] : [])].join(
      ", ",
    );
  };
  // A list too long to be kept whole: its length, and what changed in it.
  const linkText = (key: string, value: unknown) => {
    const long = readLongList(value);
    if (!long) return linkNames(key, value);
    const removed = linkNames(key, long.removed);
    const added = linkNames(key, long.added);
    return [
      plural(long.count, { one: "# linked row", other: "# linked rows" }),
      ...(removed ? [t`removed: ${{ rows: removed }}`] : []),
      ...(added ? [t`added: ${{ rows: added }}`] : []),
    ].join(" · ");
  };
  const show = (key: string, value: unknown) => {
    const column = byName.get(key);
    if (!column) return JSON.stringify(value ?? null);
    const links =
      column.fieldType === "relation_one_to_many" ||
      column.fieldType === "relation_many_to_many"
        ? linkText(key, value)
        : undefined;
    const kept = column.fieldType === "attachment" ? attachmentList(value) : [];
    const text =
      links !== undefined
        ? links || "∅"
        : kept.length > 0
          ? kept
              .map(({ key: stored, filename }) =>
                // Deleted for good since, its name with it.
                filename === stored ? t`a file no longer kept` : filename,
              )
              .join(", ")
          : cellDisplay(value, column, locale, table.people) || "∅";
    return text.length > 280 ? `${text.slice(0, 280)}…` : text;
  };
  // A step by the words the circuit has for it: its two states where the
  // trail keeps them, and its name. One never renamed, on a client's row
  // whose states are not kept, reads as it always did (`ACTION_LABELS`).
  const stepSaid = (event: { action: string; from: unknown; to: unknown }) => {
    const taken = stepTaken(circuit.data, event);
    const step = taken && circuitWord(i18n, "transition", taken);
    const { from, to } = event;
    if (typeof from === "string" && typeof to === "string") {
      const states = {
        from: rowStateWord(table.states, from, i18n),
        to: rowStateWord(table.states, to, i18n),
      };
      return step
        ? t`moved the row from ${{ from: states.from }} to ${{ to: states.to }}: ${{ step }}`
        : t`moved the row from ${{ from: states.from }} to ${{ to: states.to }}`;
    }
    const shipped = circuitWord(i18n, "transition", { key: event.action });
    return step && step !== shipped
      ? t`moved the row to another state: ${{ step }}`
      : null;
  };
  // Whether one field of a change can be put back alone.
  const puttable = (key: string) => {
    const column = byName.get(key);
    return (
      grants(table.role, "rows.write") &&
      column !== undefined &&
      column.access !== "read" &&
      column.fieldType !== "formula" &&
      column.fieldType !== "lookup" &&
      column.fieldType !== "rollup" &&
      column.fieldType !== "relation_many_to_many"
    );
  };
  if (!kept) {
    return (
      <p className="text-sm text-muted-foreground">
        {t`TableurDB works this field out: it keeps no history of its own.`}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {audit.isPending ? (
        <li>
          <Loading>
            <SkeletonText lines={3} />
          </Loading>
        </li>
      ) : audit.isError && !audit.data ? (
        <li>
          <LoadFailed error={audit.error} part />
        </li>
      ) : events.length === 0 ? (
        <li className="text-sm text-muted-foreground">{t`No changes yet.`}</li>
      ) : null}
      {events.map((event, index) => {
        const before = (event.oldValue ?? {}) as Record<string, unknown>;
        const after = (event.newValue ?? {}) as Record<string, unknown>;
        const changed = [
          ...new Set([...Object.keys(before), ...Object.keys(after)]),
        ].filter(
          (key) =>
            (!about || key === about.name) &&
            !SKIP.has(key) &&
            !key.startsWith("tableurdb_tmp_") &&
            JSON.stringify(ownValue(before, key) ?? null) !==
              JSON.stringify(ownValue(after, key) ?? null),
        );
        // Only its place changed: the row was moved, not edited.
        const moved =
          event.action === "update" &&
          changed.length === 0 &&
          JSON.stringify(before.tableurdb_position ?? null) !==
            JSON.stringify(after.tableurdb_position ?? null);
        const moves = STEPS.has(event.action)
          ? stepSaid({
              action: event.action,
              from: before.tableurdb_status,
              to: after.tableurdb_status,
            })
          : null;
        const eventId =
          "id" in event && typeof event.id === "string" ? event.id : null;
        const rowPuttable =
          !about &&
          eventId !== null &&
          event.action === "update" &&
          grants(table.role, "rows.write") &&
          offersWholeRow({
            changed,
            typeOf: (key) => byName.get(key)?.fieldType,
            puttable,
          });
        return (
          <li key={index} className="flex gap-2 text-sm">
            <Avatar name={event.displayName ?? "TableurDB"} />
            <div className="min-w-0 flex-1">
              <p className="text-xs">
                <span className="font-medium">
                  {event.actingName
                    ? t`${event.displayName ?? "TableurDB"}, acting as ${event.actingName}`
                    : (event.displayName ?? "TableurDB")}
                </span>{" "}
                {moves ??
                  t(
                    moved
                      ? MOVED
                      : (ACTION_LABELS[event.action] ?? raw(event.action)),
                  )}{" "}
                <span className="text-muted-foreground">
                  {formatInstant(event.occurredAt, locale)}
                  {event.source &&
                  event.source !== "web" &&
                  event.source !== "check"
                    ? ` · ${changeSourceWord(event.source, t)}`
                    : ""}
                </span>
              </p>
              {event.state === "pending" || event.state === "unverified" ? (
                <p className="text-xs text-muted-foreground">
                  {event.state === "pending"
                    ? t`Pending: the client's database has not confirmed this change yet.`
                    : t`Unverified: the row has changed since, in the client's database.`}
                </p>
              ) : null}
              {event.fingerprint ? (
                <p
                  className="font-mono text-micro text-muted-foreground"
                  title={event.fingerprint}
                >
                  {t`SHA-256 fingerprint: ${{ short: event.fingerprint.slice(0, 16) }}…`}
                </p>
              ) : null}
              {event.missing ? (
                <p className="text-xs text-danger">
                  {t`The row has disappeared from the client's database.`}
                </p>
              ) : null}
              {event.reason ? (
                <p className="text-xs text-muted-foreground">
                  {t`Reason: ${{ reason: event.reason }}`}
                </p>
              ) : null}
              {"comments" in event && event.comments.length > 0 ? (
                <ul
                  aria-label={t`Comments of the row that had this key`}
                  className="mt-1 flex flex-col gap-1"
                >
                  {event.comments.map((comment, place) => (
                    <li
                      key={place}
                      className="rounded bg-muted px-2 py-1 text-xs"
                    >
                      <span className="font-medium">{comment.displayName}</span>{" "}
                      <span className="text-muted-foreground">
                        {formatInstant(comment.createdAt, locale)}
                      </span>
                      <p className="whitespace-pre-wrap break-words">
                        {comment.body}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : null}
              {event.action === "update" ||
              event.action === "changed" ||
              // One field's history starts with what its row was made with.
              (about && event.action === "insert") ? (
                <ul className="mt-1 flex flex-col gap-1">
                  {changed.map((key) => {
                    const column = byName.get(key);
                    const valuePuttable =
                      eventId !== null &&
                      event.action === "update" &&
                      puttable(key);
                    return (
                      <li
                        key={key}
                        className="rounded bg-muted px-2 py-1 text-xs"
                      >
                        <span className="font-medium">
                          {t`${{ field: column?.label ?? key }}:`}
                        </span>{" "}
                        <span className="text-danger line-through">
                          {show(key, ownValue(before, key))}
                        </span>{" "}
                        →{" "}
                        <span className="text-primary">
                          {show(key, ownValue(after, key))}
                        </span>
                        {valuePuttable ? (
                          <Button
                            size="xs"
                            variant="ghost"
                            className="ml-1 min-h-6 px-1"
                            onClick={() => void putBack(eventId, key)}
                          >
                            {t`Put this value back`}
                          </Button>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {rowPuttable ? (
                <Button
                  size="xs"
                  variant="ghost"
                  className="mt-1 min-h-6 px-1"
                  onClick={() => void putBack(eventId)}
                >
                  {t`Put the row back`}
                </Button>
              ) : null}
            </div>
          </li>
        );
      })}
      {audit.isFetchNextPageError ? (
        <li>
          <LoadFailed error={audit.error} part />
        </li>
      ) : audit.hasNextPage ? (
        <li>
          <Button
            reads
            size="sm"
            variant="outline"
            disabled={audit.isFetchingNextPage}
            onClick={() => void audit.fetchNextPage()}
          >
            {audit.isFetchingNextPage
              ? t`Loading earlier changes…`
              : t`Show earlier changes`}
          </Button>
        </li>
      ) : audit.data?.pages.at(-1)?.cut ? (
        <li className="text-xs text-muted-foreground">
          {t`Earlier changes are kept, but not shown here.`}
        </li>
      ) : null}
    </ul>
  );
}
