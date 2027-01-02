import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  Loading,
  SkeletonRows,
} from "@tableurdb/ui";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { trpc, useTRPC } from "../../lib/trpc";
import { sayLinksLeft, sayValuesCleared } from "./restored-links";
import { WRITE_BATCH, writeInParts } from "./row-writes";
import type { ReasonAnswer } from "./use-reason";
import { useWhen } from "../../lib/i18n";
import { Refusal, useRefusal } from "../shell/dialogs";
import { LoadFailed } from "../shell/load-failed";

/**
 * The rows deleted from a table, which a person brings back: all of them
 * for those who manage it, their own for the others.
 */
export function RowTrashDialog({
  tableId,
  external,
  askReason,
  onClose,
  onRestored,
}: {
  tableId: string;
  /** A client's table: its rows go back to another database. */
  external: boolean;
  /** Why the rows come back, where a field asks for a reason. */
  askReason: () => Promise<ReasonAnswer>;
  onClose: () => void;
  /** Told of the rows that another database gave another key. */
  onRestored: (became: ReadonlyArray<{ was: string; is: string }>) => void;
}) {
  const { t } = useLingui();
  const when = useWhen();
  const refusal = useRefusal();
  const api = useTRPC();
  const queryClient = useQueryClient();
  const pageSize = 100;
  const trash = useInfiniteQuery({
    queryKey: api.rows.trash.queryKey({ tableId, limit: pageSize }),
    queryFn: ({ pageParam }) =>
      trpc.rows.trash.query({
        tableId,
        limit: pageSize,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (page, _pages, offset) =>
      page.rows.length === pageSize ? offset + pageSize : undefined,
    // Read each time it opens: a list kept from before lacks the rows deleted
    // since, and would move under the pointer once they came.
    gcTime: 0,
  });
  const listed = (trash.data?.pages ?? []).flatMap((page) => page.rows);
  const own = trash.data?.pages[0]?.own;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // One restore at a time, a second click on the button included.
  const busy = useRef(false);
  async function restore() {
    refusal.clear();
    try {
      const reason = await askReason();
      if (reason === false) return;
      const rowIds = [...picked];
      let links = 0;
      let values = 0;
      const became: Array<{ was: string; is: string }> = [];
      const outcome = await writeInParts(rowIds, WRITE_BATCH, async (part) => {
        const back = await trpc.rows.restore.mutate({
          tableId,
          rowIds: part,
          reason,
        });
        links += back.linksNotRestored;
        values += back.valuesCleared;
        became.push(...back.became);
      });
      sayLinksLeft(links);
      sayValuesCleared(values, external);
      if (outcome.written > 0) {
        toast.success(
          plural(outcome.written, {
            one: "# row restored",
            other: "# rows restored",
          }),
        );
        setPicked(new Set(rowIds.slice(outcome.written)));
        onRestored(became);
      }
      if (outcome.refused) refusal.say(outcome.cause);
      await queryClient.invalidateQueries({
        queryKey: api.rows.trash.queryKey({ tableId, limit: pageSize }),
      });
    } catch (cause) {
      refusal.say(cause);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t`Row trash`}
        description={
          external
            ? t`The rows deleted from here go back to the connected database as drafts. It may give one another key.`
            : own
              ? t`The rows you deleted come back as drafts, with their original number. Rows others deleted are not listed here.`
              : t`Deleted rows come back as drafts, with their original number.`
        }
      >
        {trash.isLoading ? (
          <Loading>
            <SkeletonRows />
          </Loading>
        ) : null}
        {trash.error ? <LoadFailed error={trash.error} part /> : null}
        {listed.length > 1 ? (
          <label className="flex items-center gap-2 border-b border-strong-border pb-1.5 text-sm">
            <Checkbox
              checked={listed.every((item) => picked.has(item.rowId))}
              onChange={(event) =>
                setPicked(
                  event.target.checked
                    ? new Set(listed.map((item) => item.rowId))
                    : new Set(),
                )
              }
            />
            {trash.hasNextPage
              ? t`Select the ${{ count: listed.length }} rows shown`
              : t`Select all ${{ count: listed.length }} rows`}
          </label>
        ) : null}
        <ul className="flex max-h-80 flex-col divide-y divide-border overflow-y-auto">
          {listed.map((item) => (
            <li key={item.rowId} className="py-1.5 text-sm">
              {/* The row's name is the box's: a click on either ticks it. */}
              <label className="flex items-center gap-2">
                <Checkbox
                  checked={picked.has(item.rowId)}
                  onChange={(event) =>
                    setPicked((current) => {
                      const next = new Set(current);
                      if (event.target.checked) next.add(item.rowId);
                      else next.delete(item.rowId);
                      return next;
                    })
                  }
                />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                <span className="text-xs text-muted-foreground">
                  {item.deletedBy} · {when.instant(item.deletedAt)}
                </span>
              </label>
            </li>
          ))}
          {trash.data && listed.length === 0 ? (
            <li className="py-4 text-sm text-muted-foreground">
              {t`The trash is empty.`}
            </li>
          ) : null}
        </ul>
        {trash.hasNextPage ? (
          <Button
            className="mt-2 self-start"
            size="sm"
            variant="outline"
            disabled={trash.isFetchingNextPage}
            onClick={() => void trash.fetchNextPage()}
          >
            {t`Show more`}
          </Button>
        ) : null}
        <Refusal text={refusal.text} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t`Close`}
          </Button>
          <Button
            disabled={picked.size === 0}
            onClick={() => {
              if (busy.current) return;
              busy.current = true;
              void restore().finally(() => {
                busy.current = false;
              });
            }}
          >
            {picked.size > 1
              ? plural(picked.size, {
                  one: "Restore # row",
                  other: "Restore # rows",
                })
              : t`Restore`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
