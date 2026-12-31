import { yesOrNo } from "@tableurdb/core";
import { useLingui } from "@lingui/react/macro";
import { shownText } from "../../lib/formatted-text";
import { useLocale } from "../../lib/i18n";
import type { People } from "../../lib/people";
import type { CatalogColumn } from "../../lib/types";
import { drawnFields } from "./card-fields";
import type { DatedRow } from "./view-days";

/**
 * What a row says of itself where it is drawn too short to: its name, when it
 * is, and the fields the view chose. In a tooltip, so that a pointer resting
 * on it and the keyboard are told the same, without its panel.
 */
export function RowSays({
  row,
  name,
  when,
  ends,
  columns,
  people,
}: {
  row: DatedRow;
  name: string;
  /** Its days, or its hours. */
  when?: string | undefined;
  /** That day is the one it ends on: it does not say when it starts. */
  ends?: boolean;
  columns: readonly CatalogColumn[];
  /** Those its fields may name. */
  people: People;
}) {
  const { t } = useLingui();
  const { locale } = useLocale();
  return (
    <div className="flex flex-col gap-0.5 break-words">
      {/* What it is drawn on is named so already. */}
      <div aria-hidden className="line-clamp-2 font-medium">
        {name}
      </div>
      {when ? <div>{ends ? t`Ends on ${{ day: when }}` : when}</div> : null}
      {drawnFields(row, columns)
        .filter(({ error }) => error === null)
        .map(({ column, value }) => {
          // A box in words, where its cell draws it.
          const said =
            typeof value === "boolean"
              ? yesOrNo(value, locale)
              : shownText(value, column, locale, people);
          return (
            <div key={column.name} className="line-clamp-3">
              {t`${{ field: column.label }}: ${{ value: said }}`}
            </div>
          );
        })}
    </div>
  );
}
