import { type MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { FILE_KINDS, type FileKind } from "@tableurdb/core";
import { intlLocale } from "./format";

/** Each kind of file a field may ask for, in words. */
export const FILE_KIND_NAMES: Record<FileKind, MessageDescriptor> = {
  image: msg`Images`,
  pdf: msg`PDF`,
  document: msg`Text documents`,
  spreadsheet: msg`Spreadsheets`,
  presentation: msg`Presentations`,
  audio: msg`Audio`,
  video: msg`Video`,
};

/**
 * What a field of files takes, said under its button before anything is
 * chosen; nothing for a field that takes them all.
 */
export function useFilesTaken(
  accepts: readonly FileKind[] | undefined,
): string | undefined {
  const { t, i18n } = useLingui();
  if (!accepts) return undefined;
  const kinds = new Intl.ListFormat(intlLocale(i18n.locale)).format(
    FILE_KINDS.filter((kind) => accepts.includes(kind)).map((kind) =>
      t(FILE_KIND_NAMES[kind]),
    ),
  );
  return t`Files taken: ${{ kinds }}`;
}
