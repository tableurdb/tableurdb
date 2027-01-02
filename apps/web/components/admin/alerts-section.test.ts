import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { useAlertText } from "./alerts-section";

i18n.load("en", {});
i18n.activate("en");

/** What the page says of a source whose check left this code. */
function saidOf(code: string): string {
  const Said = () =>
    useAlertText()({
      kind: "source_unreachable",
      detail: { name: "ERP", code },
    });
  return renderToStaticMarkup(
    createElement(I18nProvider, { i18n }, createElement(Said)),
  );
}

describe("an alert about a source", () => {
  it.each([
    ["source_timeout", "The source ERP does not answer"],
    ["source_host_not_allowed", "The host of the source ERP is not allowed"],
    ["source_tls_failed", "No secure connection could be made to the source"],
    ["source_auth_failed", "The source ERP refuses the sign-in"],
    ["source_unknown_database", "without the database it reads"],
    ["internal_error", "Watched tables of the source ERP could not be read"],
  ])("says of %s: %s", (code, words) => {
    expect(saidOf(code)).toContain(words);
  });
});
