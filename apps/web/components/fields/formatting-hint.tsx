import { useLingui } from "@lingui/react/macro";

/** What a formatted text is typed with, for whoever sets it or writes one. */
export function FormattingHint() {
  const { t } = useLingui();
  return (
    <p className="text-xs text-muted-foreground">
      {t`Type **bold**, *italic*, # title, - list, - [ ] task, > quote, [words](https://…).`}
    </p>
  );
}
