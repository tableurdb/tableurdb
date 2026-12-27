import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DraftNote } from "./draft-note";

i18n.load("en", {});
i18n.activate("en");

const noteOf = (
  props: Pick<Parameters<typeof DraftNote>[0], "onDevice" | "answered">,
) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(DraftNote, {
        draft: undefined,
        onStartOver: () => undefined,
        ...props,
      }),
    ),
  );

describe("what a form says of an answer it keeps", () => {
  it("says it in the tab too, with the way to erase it, once there is one", () => {
    expect(noteOf({ onDevice: false, answered: false })).toBe("");
    const note = noteOf({ onDevice: false, answered: true });
    expect(note).toContain("in this tab");
    expect(note).toContain("30 minutes");
    expect(note).toContain("Start over");
    expect(note).not.toContain("disabled=");
  });

  it("says it before anything is typed, where the device keeps it", () => {
    const note = noteOf({ onDevice: true, answered: false });
    expect(note).toContain("in this browser");
    expect(note).toContain("7 days");
    expect(note).toContain("disabled=");
  });
});
