import { Button } from "@tableurdb/ui";
import { useLingui } from "@lingui/react/macro";
import { Copy } from "lucide-react";
import { useCopy } from "../../lib/clipboard";
import { FRAME_HEIGHT } from "../../lib/framed-page";

/**
 * What a site pastes to show the link in a frame. A form or a dashboard says
 * its height and what is to be seen of it (`framed-page.ts`): the frame then
 * takes the one, and the site's page goes to the other, below what the site
 * may keep at the top of the window. The script is written out, for the site
 * to read: none is loaded there from the instance.
 */
export function embedCode(link: string, title: string, sized = false): string {
  const escaped = title.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const frame = `<iframe src="${link}" title="${escaped}" loading="lazy" style="width: 100%; height: ${FRAME_HEIGHT}px; border: 0"></iframe>`;
  if (!sized) return frame;
  return `${frame}
<script>
addEventListener("message", (event) => {
  if (event.origin !== "${new URL(link).origin}") return;
  for (const frame of document.querySelectorAll("iframe")) {
    if (frame.contentWindow !== event.source) continue;
    const { height, from, to } = event.data;
    frame.style.height = height + "px";
    const { top } = frame.getBoundingClientRect();
    if (top + from < innerHeight / 8 || top + to > innerHeight) {
      frame.style.scrollMarginTop = innerHeight / 4 - from + "px";
      frame.scrollIntoView();
    }
  }
});
</script>`;
}

/** A public link just made: shown this once, to be copied. */
export function MadeLink({
  link,
  embeddedAs,
  sized,
}: {
  link: string;
  /** The frame's title, for a link that a site was given. */
  embeddedAs?: string | undefined;
  /** What it shows takes its own height there: a form, a dashboard. */
  sized?: boolean;
}) {
  const { t } = useLingui();
  const copy = useCopy();
  const code =
    embeddedAs === undefined ? null : embedCode(link, embeddedAs, sized);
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
