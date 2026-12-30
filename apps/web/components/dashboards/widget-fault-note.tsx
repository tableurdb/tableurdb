import { useLingui } from "@lingui/react/macro";
import type { WidgetFault } from "./widget-view";

/**
 * What a widget says when what it reads is gone for good: what is missing
 * and what to do about it. It offers no retry, which would answer the same.
 */
export function WidgetFaultNote({ fault }: { fault: WidgetFault }) {
  const { t } = useLingui();
  return (
    <div className="flex h-full flex-col items-start justify-center gap-2">
      <p role="status" className="text-sm text-danger">
        {
          {
            view: t`The view this widget reads was deleted. Restore it from the base's trash, or edit the widget to read another.`,
            personal: t`This widget reads a personal view, which only its owner sees. Edit the widget to read a view everyone has.`,
            table: t`The table this widget reads was deleted. Restore it from the base's trash, or edit the widget.`,
            field: t`A field this widget reads was deleted. Restore it from the table's trash, or edit the widget to read another.`,
            undated: t`The field that dates this figure no longer holds dates. Edit the widget to choose another.`,
            filter: t`The view this widget reads filters by a field that is gone. Correct the view's filter, or edit the widget.`,
          }[fault]
        }
      </p>
    </div>
  );
}
