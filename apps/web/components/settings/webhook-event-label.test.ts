import { WEBHOOK_EVENTS } from "@tableurdb/core";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { messages as de } from "../../locales/de/messages.po";
import { messages as es } from "../../locales/es/messages.po";
import { messages as fr } from "../../locales/fr/messages.po";
import { messages as pt } from "../../locales/pt/messages.po";
import { useEventLabel } from "./webhook-event-label";

i18n.load({ en: {}, de, es, fr, pt });

/** An event as the form and the log name it in a language. */
function labelIn(locale: string, event: string): string {
  i18n.activate(locale);
  const Label = () => useEventLabel()(event);
  return renderToStaticMarkup(
    createElement(I18nProvider, { i18n }, createElement(Label)),
  );
}

describe("a webhook's event", () => {
  it.each([
    ["en", "Import"],
    ["fr", "Import"],
    ["de", "Import"],
    ["es", "Importación"],
    ["pt", "Importação"],
  ])("is a name among names in %s, not what a button does", (locale, name) => {
    expect(labelIn(locale, "import")).toBe(name);
  });

  it("has words of its own for each, and is shown as it is when unknown", () => {
    for (const event of WEBHOOK_EVENTS) {
      expect(labelIn("en", event)).not.toBe(event);
    }
    expect(labelIn("en", "renamed")).toBe("renamed");
  });
});
