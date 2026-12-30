import { applyViewConfigPatch } from "@tableurdb/core";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { useErrorText } from "../../lib/errors";
import { trpc, useTRPC } from "../../lib/trpc";
import type { Grant, ViewConfig, ViewItem } from "../../lib/types";
import { keepsRows } from "./figure-scope";
import { canEditView } from "./table-rights";
import {
  changed,
  filterAside,
  givenUp,
  left,
  NONE_UNSTORED,
  stored,
  trying,
  unstoredOf,
} from "./unstored-settings";
import { saveQueue } from "./view-patch";
import type { ViewPatch } from "./view-toolbar";
import { sayAndReport } from "../../lib/act";

const NOTHING: ViewPatch = {};

/** What is stored of a view, under what is changed and not stored yet. */
const shownConfig = (stored: ViewConfig, local: ViewPatch): ViewConfig =>
  applyViewConfigPatch(stored, local) as ViewConfig;

/**
 * A view's settings as the page shows them: what is stored, under what the
 * person changed and is not stored yet. A change shows at once and is
 * saved behind it, for everyone the view is shared with. It stays theirs,
 * for as long as the table is open, through the other views and back, on a
 * view they may not change, and on one they chose to set for themselves
 * alone: they save that one for everyone, or give it up.
 */
export function useViewSettings(input: {
  tableId: string;
  view: ViewItem | undefined;
  role: Grant | null;
  /**
   * The page was opened on rows this view's own filter was not asked about:
   * it is set aside, for its reader alone. Undefined until that is known; on
   * the views opened from there, their own filters hold.
   */
  whole?: boolean | undefined;
}) {
  const { tableId, view, role, whole } = input;
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();

  const mayEdit = canEditView(view, role, true);
  const [held, setHeld] = useState(NONE_UNSTORED);
  const alone = view !== undefined && held.tried.has(view.id);
  const editable = mayEdit && !alone;

  const [shown, setShown] = useState({ id: view?.id, mayEdit });
  if (shown.id !== view?.id || shown.mayEdit !== mayEdit) {
    setShown({ id: view?.id, mayEdit });
    if (shown.id && shown.mayEdit) setHeld(left(held, shown.id));
  }
  // On the view it opens on: the reader's own choice from there.
  const [opened, setOpened] = useState(false);
  if (whole !== undefined && view && !opened) {
    setOpened(true);
    if (whole && keepsRows(view)) setHeld(filterAside(held, view.id));
  }
  const local = view ? unstoredOf(held, view.id) : NOTHING;
  const config = useMemo(
    () => shownConfig(view?.config ?? {}, local),
    [view?.config, local],
  );

  // A view's saves go one after another, and a setting is shown as kept
  // locally until its own save is stored: a quicker second change of the
  // same setting is neither undone nor saved first. A change waiting for
  // the save before it has not gone: leaving the page then asks first.
  const [queueSave] = useState(saveQueue);
  /** Stores a change of a view; whether it is. */
  const store = useCallback(
    (viewId: string, change: ViewPatch): Promise<boolean> =>
      queueSave(async () => {
        try {
          await trpc.catalog.updateView.mutate({ viewId, patch: change });
          await queryClient.invalidateQueries({
            queryKey: api.catalog.views.queryKey({ tableId }),
          });
          setHeld((now) => stored(now, viewId, change));
          return true;
        } catch (cause) {
          sayAndReport(cause, errorText);
          return false;
        }
      }),
    [queryClient, api, tableId, errorText, queueSave],
  );
  const patch = useCallback(
    async (change: ViewPatch) => {
      if (!view) return;
      const viewId = view.id;
      setHeld((now) => changed(now, viewId, change));
      if (editable) await store(viewId, change);
    },
    [view, editable, store],
  );

  /**
   * Setting the view for oneself alone: offered on a view others read too,
   * to whoever may change it, and undone on any that is.
   */
  const trial =
    view && mayEdit && (alone || !view.personal)
      ? {
          alone,
          changed: Object.keys(local).length > 0,
          start: () => setHeld((now) => trying(now, view.id, true)),
          giveUp: () => setHeld((now) => givenUp(now, view.id)),
          // What is changed while it is saved goes the usual way, after it.
          // Refused, it is theirs alone again, and is not lost.
          save: async () => {
            setHeld((now) => trying(now, view.id, false));
            if (!(await store(view.id, local)))
              setHeld((now) => trying(now, view.id, true));
          },
        }
      : undefined;

  /** What the page shows of a view beyond what is stored, by its id. */
  const localOf = (viewId: string): ViewPatch => unstoredOf(held, viewId);

  /** Another view's settings, as its page would show them. */
  const configOf = (other: ViewItem): ViewConfig =>
    shownConfig(other.config, localOf(other.id));

  return { config, local, localOf, configOf, editable, trial, patch };
}

/** Setting a view for oneself alone, as its bar offers it. */
export type ViewTrial = NonNullable<
  ReturnType<typeof useViewSettings>["trial"]
>;
