/**
 * What a search types is found in each of its forms, on PostgreSQL itself:
 * its regular expressions try the two cases of a letter, and a few signs have
 * a third form, a title's (ǅ) or a unit's (Ω, Å, K).
 */
import { accentPattern } from "@tableurdb/core";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test-database.js";

/** Every sign that has another case. */
const CASED = Array.from({ length: 0x1ffff }, (_, code) =>
  String.fromCodePoint(code),
).filter((sign) => sign.toLowerCase() !== sign || sign.toUpperCase() !== sign);

describe("a sign searched for", () => {
  let pool: pg.Pool;
  let close: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    ({ pool, close } = await createTestDatabase("search_forms"));
  });
  afterAll(async () => {
    await close?.();
  });

  /**
   * The pairs, of a sign typed and one held, that a filter finds and a search
   * does not: the server may not know yet the case of a sign new to Unicode.
   */
  const lost = async (pairs: ReadonlyArray<readonly [string, string]>) => {
    const { rows } = await pool.query<{ typed: string; held: string }>(
      `select typed, held
       from unnest($1::text[], $2::text[], $3::text[]) as pair (typed, pattern, held)
       where held ilike typed and not (held ~* pattern)`,
      [
        pairs.map(([typed]) => typed),
        pairs.map(([typed]) => accentPattern(typed)),
        pairs.map(([, held]) => held),
      ],
    );
    return rows.map(({ typed, held }) => `${typed} in ${held}`);
  };

  it("is found where it is written as it was typed", async () => {
    expect(CASED.length).toBeGreaterThan(2_500);
    expect(await lost(CASED.map((sign) => [sign, sign]))).toEqual([]);
  });

  it("is found in every form that has the same small letter", async () => {
    const forms = new Map<string, string[]>();
    for (const sign of CASED) {
      const small = sign.toLowerCase();
      forms.set(small, [...(forms.get(small) ?? []), sign]);
    }
    const pairs = [...forms.values()].flatMap((signs) =>
      signs.flatMap((typed) => signs.map((held) => [typed, held] as const)),
    );
    expect(pairs).toContainEqual(["Ω", "\u2126"]);
    expect(pairs).toContainEqual(["k", "\u212a"]);
    expect(pairs).toContainEqual(["ǆ", "ǅ"]);
    expect(await lost(pairs)).toEqual([]);
  });
});
