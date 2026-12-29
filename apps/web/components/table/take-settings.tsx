import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  Label,
  Select,
} from "@tableurdb/ui";
import { useId, useState } from "react";
import type { ViewConfig, ViewItem } from "../../lib/types";
import {
  takeableParts,
  takenPatch,
  withheldParts,
  type SettingPart,
  type TakeablePart,
} from "./taken-settings";
import type { ViewTrial } from "./use-view-settings";
import { ViewAudience } from "./view-audience";
import type { ViewPatch } from "./view-toolbar";

const PART_LABELS: Record<SettingPart, MessageDescriptor> = {
  fields: msg`Fields shown, and their order`,
  filter: msg`Filter of the rows`,
  sort: msg`Order of the rows`,
  groups: msg`Groups of rows`,
  size: msg`Column widths and row height`,
  colours: msg`Colours and format rules`,
  totals: msg`Totals`,
  layout: msg`How its rows are drawn`,
};

/** A view and its settings as its page shows them. */
export type ShownView = { view: ViewItem; config: ViewConfig };

const settingsOf = (shown: ShownView) => ({
  viewType: shown.view.viewType,
  partial: shown.view.partial,
  config: shown.config,
});

/**
 * Gives the open view settings of another of its table: the parts ticked
 * among those that differ. Its name, its link and its description stay.
 */
export function TakeSettingsDialog(props: {
  to: ShownView;
  /** The table's other views that show rows, one at least. */
  others: readonly ShownView[];
  trial: ViewTrial | undefined;
  onTake: (patch: ViewPatch) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const { to, others, onClose } = props;
  const partsOf = (from: ShownView) =>
    takeableParts(settingsOf(from), settingsOf(to));
  // It opens on a view that has something to give.
  const [fromId, setFromId] = useState(
    () => others.find((other) => partsOf(other).length > 0)?.view.id,
  );
  const [left, setLeft] = useState<ReadonlySet<SettingPart>>(new Set());
  const listId = useId();
  const from = others.find((other) => other.view.id === fromId) ?? others[0];
  if (!from) return null;
  const parts = partsOf(from);
  const taken = parts.flatMap(({ part }) => (left.has(part) ? [] : [part]));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent disposable title={t`Take another view's settings`}>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (taken.length === 0) return;
            props.onTake(takenPatch(from.config, taken));
            onClose();
          }}
        >
          <div className="flex flex-col gap-1">
            <Label htmlFor={listId}>{t`View`}</Label>
            <Select
              id={listId}
              value={from.view.id}
              onChange={(event) => {
                setFromId(event.target.value);
                setLeft(new Set());
              }}
            >
              {others.map(({ view }) => (
                <option key={view.id} value={view.id}>
                  {view.name}
                </option>
              ))}
            </Select>
          </div>
          <PartsToTake
            parts={parts}
            withheld={withheldParts(settingsOf(from), settingsOf(to))}
            left={left}
            onLeft={setLeft}
            viewName={from.view.name}
          />
          <ViewAudience trial={props.trial} />
          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={taken.length === 0}>
              {t`Apply`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The parts that differ, each ticked until it is left. */
function PartsToTake(props: {
  parts: readonly TakeablePart[];
  withheld: readonly SettingPart[];
  left: ReadonlySet<SettingPart>;
  onLeft: (left: ReadonlySet<SettingPart>) => void;
  viewName: string;
}) {
  const { t } = useLingui();
  const { parts, withheld, left, onLeft, viewName } = props;
  const aside =
    withheld.length > 0 ? (
      <p role="status" className="text-xs text-muted-foreground">
        {t`Not offered, since “${{ name: viewName }}” names a field there that you do not see or that was deleted: ${{ parts: withheld.map((part) => t(PART_LABELS[part])).join(", ") }}.`}
      </p>
    ) : null;
  if (parts.length === 0) {
    return (
      aside ?? (
        <p role="status" className="text-sm text-muted-foreground">
          {t`Both views are set alike: there is nothing to take.`}
        </p>
      )
    );
  }
  return (
    <fieldset className="flex flex-col gap-2 text-sm">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">
        {t`What differs from this view`}
      </legend>
      {parts.map(({ part, clears }) => (
        <label key={part} className="flex min-h-6 items-start gap-2">
          <Checkbox
            className="mt-0.5 shrink-0"
            checked={!left.has(part)}
            onChange={(event) => {
              const next = new Set(left);
              if (event.target.checked) next.delete(part);
              else next.add(part);
              onLeft(next);
            }}
          />
          <span className="flex min-w-0 flex-col">
            {t(PART_LABELS[part])}
            {clears ? (
              <span className="text-xs text-muted-foreground">
                {part === "fields"
                  ? t`“${{ name: viewName }}” shows every field, in the table's order.`
                  : part === "size" || part === "layout"
                    ? t`“${{ name: viewName }}” leaves it as it comes.`
                    : t`None in “${{ name: viewName }}”: taken off this view.`}
              </span>
            ) : null}
          </span>
        </label>
      ))}
      {aside}
    </fieldset>
  );
}
