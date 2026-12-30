import { cn, ScrollArea, sectionHeading } from "@tableurdb/ui";
import { MarkedText } from "../fields/marked-text";
import { configString } from "./widget-form-model";
import { type PlacedWidget, TEXT_PLACE, widgetCell } from "./widget-layout";

type Text = { title: string; config: Record<string, unknown> };

/** What a text says under its title: nothing where the title stands alone. */
export function TextBody({ widget }: { widget: Text }) {
  const text = configString(widget.config, "text");
  if (text === "") return null;
  return (
    <ScrollArea
      label={widget.title}
      className="min-h-0 flex-1 px-3 py-1 text-sm"
    >
      <MarkedText text={text} />
    </ScrollArea>
  );
}

/**
 * A text among a dashboard's figures (ADR 0297). It lies on the page as a
 * sheet's own words do, in no frame: a title over the widgets that follow it.
 * Where they have not the room they need, the title and the text scroll as one.
 */
export function TextWidget({ widget }: { widget: Text & PlacedWidget }) {
  const text = configString(widget.config, "text");
  return (
    <article
      className={cn(TEXT_PLACE, "flex min-h-0 flex-col")}
      style={widgetCell(widget)}
    >
      <ScrollArea
        label={widget.title}
        className={cn(
          "flex min-h-0 flex-1 flex-col",
          // A title alone lies against what it is the title of.
          text === "" && "*:mt-auto",
        )}
      >
        <h2 className={sectionHeading("break-words")}>{widget.title}</h2>
        {text === "" ? null : (
          <div className="mt-1 text-sm">
            <MarkedText text={text} />
          </div>
        )}
      </ScrollArea>
    </article>
  );
}
