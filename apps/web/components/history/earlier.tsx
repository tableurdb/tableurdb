import type { EarlierChange } from "@tableurdb/core";
import { Button, Loading, SkeletonText, TableScroll } from "@tableurdb/ui";
import { Plural, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useErrorText } from "../../lib/errors";
import { unreadable } from "../../lib/failed-reads";
import { LoadFailed } from "../shell/load-failed";
import { useLocale } from "../../lib/i18n";
import { trpc, useTRPC } from "../../lib/trpc";
import { formatInstant } from "../../lib/format";
import { changeShown } from "./change-shown";
import { useSettingWords } from "./setting-words";
import { sayAndReport } from "../../lib/act";

type Change = Pick<
  EarlierChange,
  "field" | "before" | "after" | "parts" | "partsLeft" | "canRevert"
>;

type EarlierEvent = {
  id: string;
  occurredAt: string;
  displayName: string | null;
  actingName?: string | null;
  verb: "created" | "edited" | "removed";
  source: string | null;
  changes: Change[];
  canRevertAll: boolean;
};

/** A value before and after; a new one, or one that went, alone. */
function Shown(props: {
  verb: EarlierEvent["verb"];
  change: { before: string; after: string };
}) {
  const { before, after } = changeShown(props.verb, props.change);
  return (
    <>
      {before !== undefined ? (
        <span className="text-danger line-through">{before}</span>
      ) : null}
      {before !== undefined && after !== undefined ? " → " : null}
      {after !== undefined ? (
        <span className="text-primary">{after}</span>
      ) : null}
    </>
  );
}

/** The same list on a row, a base, a view, a dashboard, and the rest. */
function EarlierList(props: {
  events: readonly EarlierEvent[];
  /** What the whole-event button says. A row says it puts the row back. */
  allLabel?: string;
  tableId?: string | undefined;
  baseId?: string | undefined;
  /** The field whose settings these are, when they are one's. */
  columnId?: string | undefined;
  onRevert: (eventId: string, field?: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const label = useFieldLabel();
  const words = useSettingWords(props.tableId, {
    baseId: props.baseId,
    columnId: props.columnId,
    changes: props.events.flatMap((event) => event.changes),
  });
  // A creation has nothing before, and a removal nothing after.
  const said = (path: readonly string[], text: string, table?: string) =>
    text === "" ? "" : words.value(path, text, table);
  if (props.events.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">{t`Nothing earlier yet.`}</p>
    );
  }
  async function revert(eventId: string, field?: string) {
    setBusy(field ? `${eventId}:${field}` : eventId);
    try {
      await props.onRevert(eventId, field);
    } finally {
      setBusy(null);
    }
  }
  return (
    <TableScroll label={t`Earlier`} both className="max-h-64">
      <ul className="flex flex-col gap-3">
        {props.events.map((event) => (
          <li key={event.id} className="text-sm">
            <p className="text-xs">
              <span className="font-medium">
                {event.actingName
                  ? t`${event.displayName ?? "TableurDB"}, acting as ${event.actingName}`
                  : (event.displayName ?? "TableurDB")}
              </span>{" "}
              {event.verb === "created"
                ? t({ message: "created", context: "what someone did" })
                : event.verb === "removed"
                  ? t({ message: "removed", context: "what someone did" })
                  : t({ message: "edited", context: "what someone did" })}{" "}
              <span className="text-muted-foreground">
                {formatInstant(event.occurredAt, locale)}
                {event.source === "revert" ? ` · ${t`put back`}` : ""}
              </span>
            </p>
            {event.changes.length > 0 ? (
              <ul className="mt-1 flex flex-col gap-1">
                {event.changes.map((change) => {
                  return (
                    <li
                      key={change.field}
                      className="rounded bg-muted px-2 py-1 text-xs"
                    >
                      <span className="font-medium">
                        {t`${{ field: label(change.field) }}:`}
                      </span>{" "}
                      {change.parts?.length ? (
                        <ul className="pl-3">
                          {change.parts.map((part) => (
                            <li key={part.path.join(".")}>
                              <span className="text-muted-foreground">
                                {words.place(part.path, part.table)}
                              </span>{" "}
                              <Shown
                                verb={event.verb}
                                change={{
                                  before: said(
                                    [change.field, ...part.path],
                                    part.before,
                                    part.table,
                                  ),
                                  after: said(
                                    [change.field, ...part.path],
                                    part.after,
                                    part.table,
                                  ),
                                }}
                              />
                            </li>
                          ))}
                          {change.partsLeft ? (
                            <li className="text-muted-foreground">
                              <Plural
                                value={change.partsLeft}
                                one="and # more"
                                other="and # more"
                              />
                            </li>
                          ) : null}
                        </ul>
                      ) : (
                        <Shown
                          verb={event.verb}
                          change={{
                            before: said([change.field], change.before),
                            after: said([change.field], change.after),
                          }}
                        />
                      )}
                      {change.canRevert ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          className="ml-1 min-h-6 px-1"
                          disabled={busy !== null}
                          onClick={() => void revert(event.id, change.field)}
                        >
                          {t`Put this value back`}
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            {event.canRevertAll ? (
              <Button
                size="xs"
                variant="ghost"
                className="mt-1 min-h-6 px-1"
                disabled={busy !== null}
                onClick={() => void revert(event.id)}
              >
                {props.allLabel ?? t`Put this back`}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </TableScroll>
  );
}

function useFieldLabel(): (field: string) => string {
  const { t } = useLingui();
  return (field) => {
    switch (field) {
      case "name":
        return t`Name`;
      case "description":
        return t`Description`;
      case "label":
        return t`Label`;
      case "config":
        return t`Configuration`;
      case "requireReason":
        return t`Require a reason`;
      case "required":
        return t`Required`;
      case "isUnique":
        return t`Unique values`;
      case "title":
        return t`Title`;
      case "kind":
        return t`Kind`;
      case "enabled":
      case "active":
        return t({
          message: "Active",
          context: "a setting of a webhook, an automation",
        });
      case "trigger":
        return t`Trigger`;
      case "actions":
        return t`Actions`;
      case "events":
        return t`Events`;
      case "filter":
        return t({
          message: "Filter",
          context: "a setting of a webhook, an automation",
        });
      case "watchColumns":
        return t`Watched fields`;
      case "includeValues":
        return t`Row values`;
      case "target":
        return t`Address`;
      default:
        return field;
    }
  };
}

type Kind =
  | "base"
  | "table"
  | "column"
  | "view"
  | "folder"
  | "dashboard"
  | "widget"
  | "automation"
  | "webhook";

/** Earlier versions of one catalog object, with the buttons that put them back. */
export function Earlier(props: {
  kind: Kind;
  id: string;
  seen: () => Record<string, unknown>;
  /** The table whose fields its settings name. */
  tableId?: string | undefined;
  /** The base, for settings that name fields of several of its tables. */
  baseId?: string | undefined;
  onReverted?: () => Promise<void> | void;
}) {
  const { t } = useLingui();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  const earlier = useQuery({
    ...api.catalog.earlier.queryOptions({ kind: props.kind, id: props.id }),
    // A change just made must show when the list is opened again.
    staleTime: 0,
  });
  async function onRevert(eventId: string, field?: string) {
    try {
      await trpc.catalog.revert.mutate({
        kind: props.kind,
        id: props.id,
        eventId,
        ...(field ? { field } : {}),
        seen: props.seen(),
      });
      await queryClient.invalidateQueries({
        queryKey: api.catalog.earlier.queryKey({
          kind: props.kind,
          id: props.id,
        }),
      });
      await props.onReverted?.();
    } catch (cause) {
      sayAndReport(cause, errorText);
      await earlier.refetch();
    }
  }
  if (earlier.isLoading) {
    return (
      <Loading>
        <SkeletonText lines={2} />
      </Loading>
    );
  }
  if (unreadable(earlier)) {
    return <LoadFailed error={earlier.error} />;
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium text-muted-foreground">{t`Earlier`}</p>
      <EarlierList
        events={earlier.data?.events ?? []}
        tableId={props.tableId}
        baseId={props.baseId}
        columnId={props.kind === "column" ? props.id : undefined}
        onRevert={onRevert}
      />
    </div>
  );
}
