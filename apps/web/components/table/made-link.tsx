import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Copy } from "lucide-react";
import { useCopy } from "../../lib/clipboard";

/** What a site pastes to show the link in a frame. */
export function embedCode(link: string, title: string): string {
  const escaped = title.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return `<iframe src="${link}" title="${escaped}" loading="lazy" style="width: 100%; height: 600px; border: 0"></iframe>`;
}

/** A public link just made: shown this once, to be copied. */
export function MadeLink({
  link,
  embeddedAs,
}: {
  link: string;
  /** The frame's title, for a link that a site was given. */
  embeddedAs?: string | undefined;
}) {
  const { t } = useLingui();
  const copy = useCopy();
  const code = embeddedAs === undefined ? null : embedCode(link, embeddedAs);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 rounded-md border border-primary/40 bg-accent/40 p-2">
        <code className="min-w-0 flex-1 truncate text-xs">{link}</code>
        <Button
          size="xs"
          variant="outline"
          onClick={() => copy(link, t`Link copied`)}
        >
          <Copy className="h-3.5 w-3.5" aria-hidden />
          {t`Copy`}
        </Button>
      </div>
      {code ? (
        <div className="flex items-center gap-2 rounded-md border border-border p-2">
          <code className="min-w-0 flex-1 truncate text-xs">{code}</code>
          <Button
            size="xs"
            variant="outline"
            onClick={() => copy(code, t`Embed code copied`)}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden />
            {t`Copy the embed code`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
