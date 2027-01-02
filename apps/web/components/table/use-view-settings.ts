import { applyViewConfigPatch, type ViewConfigPatch } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { useErrorText } from "../../lib/errors";
import { useGiveBack } from "../../lib/give-back";
import { trpc, useTRPC } from "../../lib/trpc";
import type {
  CatalogColumn,
  Grant,
  ViewConfig,
  ViewItem,
} from "../../lib/types";
import { keepsRows } from "./figure-scope";
import { type AroundSaves, SettingsSaves } from "./settings-saves";
import { canEditView } from "./table-rights";
import { withLevelsLeft } from "./view-levels";
import {
  changed,
  filterAside,
  givenUp,
  left,
  NONE_UNSTORED,
  settled,
  trying,
  unstoredOf,
  waits,
} from "./unstored-settings";
import { patchOf, textsOf } from "./view-patch";
import type { ViewPatch } from "./view-toolbar";
import { sayAndReport } from "../../lib/act";

const NOTHING: ViewConfigPatch = {};

/** What is stored of a view, under what is changed and not stored yet. */
const shownConfig = (
  stored: ViewConfig,
  local: ViewConfigPatch,
  columns: readonly CatalogColumn[] | undefined,
): ViewConfig => {
  const config = applyViewConfigPatch(stored, local) as ViewConfig;
  return columns ? withLevelsLeft(config, columns) : config;
};

/** The notice that settings of a view wait to be saved: one for them all. */
const unsavedNotice = (viewId: string): string => `${viewId} unsaved`;

/**
 * A view's settings as the page shows them: what is stored, under what the
 * person changed and is not stored yet. A change shows at once and is
 * saved behind it, for everyone the view is shared with. Refused, it is
 * taken back; unanswered, it stays, under a notice that it is not saved,
 * which sends it again, as the next change does. It stays theirs, for as long as the table is open, through the other views and back, on a
 * view they may not change, and on one they chose to set for themselves
 * alone: they save that one for everyone, or give it up.
 */
export function useViewSettings(input: {
  tableId: string;
  view: ViewItem | undefined;
  role: Grant | null;
  /** They are kept to some of the table's views. */
  bound: boolean;
  /** The table's fields, once they are known. */
  columns: readonly CatalogColumn[] | undefined;
  /**
   * The page was opened on rows this view's own filter was not asked about:
   * it is set aside, for its reader alone. Undefined until that is known; on
   * the views opened from there, their own filters hold.
   */
  whole?: boolean | undefined;
}) {
  const { tableId, view, role, bound, columns, whole } = input;
  const api = useTRPC();
  const queryClient = useQueryClient();
  const errorText = useErrorText();
  const { t } = useLingui();
  const giveBack = useGiveBack();

  const mayEdit = canEditView(view, role, bound);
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
    () => shownConfig(view?.config ?? {}, local, columns),
    [view?.config, local, columns],
  );

  // A view's saves go one after another, and a setting is shown as kept
  // locally until its own save is stored: a quicker second change of the
  // same setting is neither undone nor saved first. A change waiting for
  // the save before it has not gone: leaving the page then asks first.
  const [saves] = useState(() => new SettingsSaves());
  const around = useCallback(
    (viewId: string): AroundSaves => {
      const queryKey = api.catalog.views.queryKey({ tableId });
      const readAgain = () => queryClient.invalidateQueries({ queryKey });
      const own: AroundSaves = {
        send: (change) =>
          trpc.catalog.updateView.mutate({ viewId, patch: change }),
        readAgain,
        saved: (change) => setHeld((now) => settled(now, viewId, change)),
        refused: (change, cause) => {
          setHeld((now) => settled(now, viewId, change));
          void readAgain();
          sayAndReport(cause, errorText, (said) =>
            toast.error(said, {
              description: t`Your change to the view was not saved.`,
            }),
          );
          // Its field shows again what is stored.
          for (const text of textsOf(change.form)) giveBack(text, cause);
        },
        waits: (change, cause) => {
          setHeld((now) => waits(now, viewId, change));
          sayAndReport(cause, errorText, (said) =>
            toast.error(said, {
              id: unsavedNotice(viewId),
              description: t`Your change to the view was not saved.`,
              // Something to act on stays until the person does, or closes it.
              duration: Number.POSITIVE_INFINITY,
              action: {
                label: t`Try again`,
                onClick: (event) => {
                  // The notice stays until it is no longer so.
                  event.preventDefault();
                  void saves.save(viewId, own);
                },
              },
            }),
          );
        },
        done: () => toast.dismiss(unsavedNotice(viewId)),
      };
      return own;
    },
    [api, tableId, queryClient, errorText, t, saves, giveBack],
  );
  const patch = useCallback(
    async (settings: ViewPatch) => {
      if (!view) return;
      const change = patchOf(settings, config);
      if (Object.keys(change).length === 0) return;
      setHeld((now) => changed(now, view.id, change));
      if (!editable) return;
      await saves.save(view.id, around(view.id), change);
    },
    [view, editable, config, saves, around],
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
          start: () => {
            // What waited is theirs alone too, saved with the rest.
            saves.drop(view.id);
            toast.dismiss(unsavedNotice(view.id));
            setHeld((now) => trying(now, view.id, true));
          },
          giveUp: () => setHeld((now) => givenUp(now, view.id)),
          // What is changed while it is saved goes the usual way, after it.
          // Refused, it is theirs alone again, and is not lost.
          save: async () => {
            setHeld((now) => trying(now, view.id, false));
            const own = around(view.id);
            const alone = (_: ViewConfigPatch, cause: unknown) => {
              saves.drop(view.id);
              sayAndReport(cause, errorText);
              setHeld((now) => trying(now, view.id, true));
            };
            await saves.save(
              view.id,
              { ...own, waits: alone, refused: alone },
              local,
            );
          },
        }
      : undefined;

  /** What the page shows of a view beyond what is stored, by its id. */
  const localOf = (viewId: string): ViewConfigPatch => unstoredOf(held, viewId);

  /** Another view's settings, as its page would show them. */
  const configOf = (other: ViewItem): ViewConfig =>
    shownConfig(other.config, localOf(other.id), columns);

  return { config, local, localOf, configOf, editable, trial, patch };
}

/** Setting a view for oneself alone, as its bar offers it. */
export type ViewTrial = NonNullable<
  ReturnType<typeof useViewSettings>["trial"]
>;
