import type { ViewConfig } from "@tableurdb/core";
import { cn, Select } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { attachmentList } from "../../lib/format";
import type { CatalogColumn, RowItem } from "../../lib/types";
import { ColumnPicker, type ViewProps } from "./view-common";

/** Which field of files a view's cards show a picture of, and how it fits. */
export function CoverChoice({
  config,
  columns,
  onPatch,
}: {
  config: ViewConfig;
  columns: readonly CatalogColumn[];
  onPatch: ViewProps["onPatch"];
}) {
  const { t } = useLingui();
  const attachments = columns.filter(
    (column) => column.fieldType === "attachment",
  );
  return (
    <>
      {attachments.length > 0 ? (
        <ColumnPicker
          label={t`Cover`}
          value={config.coverColumn}
          columns={attachments}
          allowNone
          onChange={(value) => onPatch({ coverColumn: value })}
        />
      ) : null}
      {config.coverColumn ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          {t`Fit`}
          <Select
            className="h-7 w-28 text-xs"
            value={config.coverFit === "contain" ? "contain" : "cover"}
            onChange={(event) =>
              onPatch({
                coverFit:
                  event.target.value === "contain" ? "contain" : "cover",
              })
            }
          >
            <option value="cover">
              {t({
                message: "Fill",
                context: "how a picture fits its card",
              })}
            </option>
            <option value="contain">{t`Contain`}</option>
          </Select>
        </label>
      ) : null}
    </>
  );
}

type Files = ReturnType<typeof attachmentList>;

/** The files a row has in the field its card's cover is of. */
export function coverFiles(row: RowItem, cover: string | undefined): Files {
  return attachmentList(cover ? row[cover as keyof RowItem] : undefined);
}

/** The first of a row's files that has a picture to show. */
export function coverOf(files: Files): Files[number] | undefined {
  return files.find((file) => file.thumb);
}

export function CoverImage({
  file,
  fit,
  className,
}: {
  file: Files[number];
  fit: ViewConfig["coverFit"];
  className?: string;
}) {
  return (
    <img
      src={`/api/attachments/${file.key}/thumb`}
      alt={file.filename}
      loading="lazy"
      // Its card is what is carried, not the picture.
      draggable={false}
      className={cn(
        "w-full",
        fit === "contain" ? "object-contain" : "object-cover",
        className,
      )}
    />
  );
}
