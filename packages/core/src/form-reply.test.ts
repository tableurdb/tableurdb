import { describe, expect, it } from "vitest";
import {
  ANSWER_ID_KEY,
  filledReply,
  isReplyAddress,
  replyKeys,
} from "./form-reply";

describe("what a form says once answered", () => {
  const stored = { record_id: "a-row", number: "1042", name: "Ada & Co/2" };
  const values = { stored, shown: { ...stored, number: "1,042" } };

  it("names what its message and its address put in, once each", () => {
    expect(
      replyKeys({
        successMessage: "Thank you, {{ name }}: no. {{number}}",
        redirectUrl: "https://example.com/done?n={{number}}&r={{record_id}}",
      }),
    ).toEqual(["name", "number", ANSWER_ID_KEY]);
    expect(replyKeys({ successMessage: "Thank you" })).toEqual([]);
    expect(replyKeys(undefined)).toEqual([]);
  });

  it("says a value as it is read, and gives an address the stored one", () => {
    expect(
      filledReply(
        {
          successMessage: "Thank you, {{name}}: no. {{number}}{{gone}}.",
          redirectUrl:
            "https://example.com/{{name}}?n={{number}}#{{record_id}}",
        },
        values,
      ),
    ).toEqual({
      message: "Thank you, Ada & Co/2: no. 1,042.",
      address: "https://example.com/Ada%20%26%20Co%2F2?n=1042#a-row",
    });
    expect(filledReply({}, values)).toEqual({});
    expect(
      filledReply({ redirectUrl: "https://example.com/thanks" }, values),
    ).toEqual({ address: "https://example.com/thanks" });
  });

  it("takes an address over HTTPS whose host is written", () => {
    for (const taken of [
      "https://example.com/thanks",
      "HTTPS://example.com/{{name}}?n={{number}}",
      "https://example.com?n={{number}}",
    ]) {
      expect(isReplyAddress(taken), taken).toBe(true);
    }
    for (const refused of [
      "example.com/thanks",
      "http://example.com",
      "https://",
      "javascript:alert(1)",
      "https://{{name}}/thanks",
      "https://example.com{{name}}",
      // A browser passes over these on its way to the host.
      "https:///{{name}}/thanks",
      "https://\\{{name}}/thanks",
      "https://\t/{{name}}/thanks",
    ]) {
      expect(isReplyAddress(refused), refused).toBe(false);
    }
  });

  it("leads nowhere an answer would choose", () => {
    for (const redirectUrl of [
      // The host is its maker's, never a value's.
      "https://{{name}}.example.com/",
      "https://example.com{{name}}/",
      // A part of the path left empty, or the folder above.
      "https://example.com/{{gone}}/done",
      "https://example.com/{{up}}/done",
      "nowhere",
    ]) {
      expect(
        filledReply(
          { successMessage: "Saved", redirectUrl },
          { ...values, stored: { ...stored, up: ".." } },
        ),
        redirectUrl,
      ).toEqual({ message: "Saved" });
    }
  });
});
