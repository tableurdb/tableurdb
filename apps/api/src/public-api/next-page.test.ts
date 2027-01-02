import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { keyRing } from "../auth/key-ring.js";
import {
  openNextPage,
  readNextPage,
  sealNextPage,
  writeNextPage,
} from "./next-page.js";

const order = "00112233445566ff";

describe("where a list goes on from", () => {
  it("is read as it was written", () => {
    for (const place of [
      { given: 1000, order },
      { given: 12, order, after: "1024.5:87" },
      { given: 3, order, after: "clé:à\nrallonge 🗝" },
      { given: 3, order, after: "x".repeat(1000) },
      // A client's key may be an empty text.
      { given: 1, order, after: "" },
      {
        given: 20,
        order,
        after: "1024.5:87",
        counted: { total: 940, estimated: false, of: "0123456789abcdef" },
      },
      {
        given: 20,
        order,
        after: "a;b=c:d",
        counted: { total: 1_200_000, estimated: true, of: "fedcba9876543210" },
      },
      {
        given: 0,
        order,
        counted: { total: 0, estimated: false, of: "0".repeat(16) },
      },
    ]) {
      const text = writeNextPage(place);
      expect(text).toMatch(/^[\w-]+$/);
      expect(readNextPage(text)).toEqual(place);
    }
  });

  it("carries no total too large for its text, which is then counted again", () => {
    const counted = { total: 10 ** 12, estimated: true, of: "0".repeat(16) };
    expect(readNextPage(writeNextPage({ given: 5, order, counted }))).toEqual({
      given: 5,
      order,
    });
  });

  it("refuses what no page gave", () => {
    const coded = (text: string) => Buffer.from(text).toString("base64url");
    for (const text of [
      "1000",
      "not a place",
      coded(""),
      coded("5"),
      coded("5@0011:a"),
      coded(`-5@${order}`),
      coded(`5@${order}:a\0b`),
      coded(`5@${order}:${"x".repeat(1001)}`),
      coded(`5@${order};12=0123456789abcde`),
      coded(`5@${order};12=0123456789ABCDEF`),
      coded(`5@${order};-12=0123456789abcdef`),
      coded(`5@${order};12~~=0123456789abcdef`),
      coded(`5@${order};=0123456789abcdef:1`),
      coded(`5@${order};12:1`),
      `${coded("1000")}=`,
      `${coded("1000")}\n`,
    ]) {
      expect(() => readNextPage(text), text).toThrow(
        expect.objectContaining({ code: "invalid_query", detail: "after" }),
      );
    }
  });

  it("opens only the text this instance gave", () => {
    const keys = keyRing(randomBytes(32));
    const page = { given: 12, order, after: "1024.5:87" };
    const text = sealNextPage(keys, page);
    expect(openNextPage(keys, text)).toEqual(page);
    const mac = text.slice(text.lastIndexOf(".") + 1);
    const changed = `${writeNextPage({ given: 999_999_999_999, order, after: page.after })}.${mac}`;
    const refused = {
      code: "invalid_query",
      detail: "after",
    };
    expect(() => openNextPage(keys, changed)).toThrow(
      expect.objectContaining(refused),
    );
    expect(() => openNextPage(keys, writeNextPage(page))).toThrow(
      expect.objectContaining(refused),
    );
    expect(() => openNextPage(keyRing(randomBytes(32)), text)).toThrow(
      expect.objectContaining(refused),
    );
  });
});
