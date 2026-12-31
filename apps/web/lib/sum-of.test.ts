import { expect, it } from "vitest";
import { sumOf } from "./sum-of";

it("sums a text shortly, and says nothing of it", () => {
  expect(sumOf("Avery Doe")).toBe(sumOf("Avery Doe"));
  expect(sumOf("Avery Doe")).not.toBe(sumOf("Avery Dow"));
  expect(sumOf("Avery Doe".repeat(500))).toMatch(/^[0-9a-z]{1,7}$/);
  expect(sumOf("")).toMatch(/^[0-9a-z]{1,7}$/);
});
