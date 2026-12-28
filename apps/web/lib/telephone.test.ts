import { describe, expect, it } from "vitest";
import { telephoneHref } from "./telephone";

describe("the link that calls a number", () => {
  it("dials the digits, however they are parted", () => {
    expect(telephoneHref("+33 1 23 45 67 89")).toBe("tel:+33123456789");
    expect(telephoneHref("01.23.45.67.89")).toBe("tel:0123456789");
    expect(telephoneHref("(555) 010-0199")).toBe("tel:5550100199");
    expect(telephoneHref(" 112 ")).toBe("tel:112");
  });

  it("leaves out the zero that is dialled inside the country only", () => {
    expect(telephoneHref("+44 (0)20 7946 0018")).toBe("tel:+442079460018");
    // Without a country, the zero is part of the number.
    expect(telephoneHref("(0)20 7946 0018")).toBe("tel:02079460018");
  });

  it("calls nothing where there is no number", () => {
    expect(telephoneHref("")).toBeNull();
    expect(telephoneHref("---")).toBeNull();
    expect(telephoneHref("+1 2")).toBeNull();
  });
});
