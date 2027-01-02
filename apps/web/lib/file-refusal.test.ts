import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { useFileRefusal } from "./file-refusal";
import { FileRefused } from "./send-file";

beforeAll(() => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
});

/** What a person reads of a refused `plan.bin`, in a cell or in a form. */
function said(place: "cell" | "form", cause: unknown): string {
  let text = "";
  const Reader = () => {
    text = useFileRefusal(place)({ name: "plan.bin", cause });
    return null;
  };
  renderToStaticMarkup(
    createElement(I18nProvider, { i18n }, createElement(Reader)),
  );
  return text;
}

describe("a refused file", () => {
  it("is named with the reason the server gave", () => {
    const cause = new FileRefused("refused", "attachment_type_refused");
    for (const place of ["cell", "form"] as const) {
      expect(said(place, cause)).toBe(
        "“plan.bin” was not kept. That file type is not allowed on this instance.",
      );
    }
    expect(said("form", new FileRefused("refused", "attachment_empty"))).toBe(
      "“plan.bin” was not kept. This file is empty.",
    );
    expect(said("cell", new FileRefused("too_large"))).toBe(
      "“plan.bin” is too large",
    );
    expect(
      said("form", new FileRefused("too_large", undefined, 5 * 1024 * 1024)),
    ).toBe("“plan.bin” is too large: a file weighs 5.0 MiB at most");
  });

  it("says which storage is full in a cell, and not in a form", () => {
    const cause = new FileRefused("full", "base_storage_full");
    expect(said("cell", cause)).toMatch(/^“plan\.bin” was not kept\. .+/);
    expect(said("form", cause)).toBe(
      "“plan.bin” could not be kept: the storage an administrator allows is full",
    );
  });

  it("is named too when the instance has too many to take", () => {
    for (const reason of ["busy", "too_many"] as const) {
      expect(said("cell", new FileRefused(reason))).toMatch(
        /^“plan\.bin” could not be sent: too many files /,
      );
    }
  });

  it("gives no reason it does not know", () => {
    for (const cause of [
      new FileRefused("refused", "not_a_code"),
      new Error("secret detail"),
    ]) {
      expect(said("cell", cause)).toBe("“plan.bin” could not be sent");
    }
  });
});
