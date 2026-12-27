import { setupI18n } from "@lingui/core";
import { describe, expect, it } from "vitest";
import { circuitWord } from "./circuit-labels";

const i18n = setupI18n({ locale: "en", messages: { en: {} } });

describe("a circuit's words", () => {
  it("name what is shipped in the reader's words", () => {
    expect(
      circuitWord(i18n, "state", { key: "in_review", label: "In review" }),
    ).toBe("In review");
    expect(
      circuitWord(i18n, "transition", {
        key: "submit",
        label: "Submit for review",
      }),
    ).toBe("Submit");
    expect(
      circuitWord(i18n, "template", {
        key: "dual_approval",
        name: "Dual approval",
      }),
    ).toBe("Dual approval");
    // Known by its key alone.
    expect(circuitWord(i18n, "state", { key: "locked" })).toBe("Locked");
  });

  it("give a shipped state or step the name its owner gave it", () => {
    expect(
      circuitWord(i18n, "state", { key: "draft", label: "Received" }),
    ).toBe("Received");
    expect(
      circuitWord(i18n, "transition", { key: "submit", label: "Send" }),
    ).toBe("Send");
  });

  it("keep the stored name of a key that is not shipped", () => {
    expect(
      circuitWord(i18n, "state", { key: "audited", label: "Audited" }),
    ).toBe("Audited");
  });
});
