import type { Operation, TRPCClientError } from "@trpc/client";
import type { AnyRouter } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import { beforeEach, describe, expect, it } from "vitest";
import { forgetNames, namedNow, namesLink, offered, peopleOf } from "./people";

const ada = { id: "u1", displayName: "Ada Lovelace" };
const bob = { id: "u2", displayName: "Bob Kahn" };

/** What the page holds of others' names. */
const namesHeld = () =>
  [...namedNow().values()].map((one) => one.displayName).join(", ");

/** Sends one call through the link, answered with `data`. */
function answered(data: unknown): Promise<unknown> {
  const link = namesLink<AnyRouter>()({});
  return new Promise((resolve, reject) => {
    link({
      op: { type: "query", path: "rows.read", id: 1 } as Operation,
      next: () =>
        observable((observer) => {
          observer.next({ result: { type: "data", data } });
          observer.complete();
        }),
    }).subscribe({
      next: ({ result }) => resolve("data" in result ? result.data : null),
      error: (error: TRPCClientError<AnyRouter>) => reject(error),
    });
  });
}

describe("the people a base's screens name", () => {
  it("names someone rows name who is not of the base, and does not offer them", () => {
    const people = peopleOf([ada], new Map([[bob.id, bob]]));
    expect(people.get("u1")).toBe(ada);
    expect(people.get("u2")).toBe(bob);
    expect(people.get("u3")).toBeUndefined();
    expect(offered(people, [])).toEqual([ada]);
  });

  it("offers beside a value whom it holds, to be taken out of it", () => {
    const people = peopleOf([ada], new Map([[bob.id, bob]]));
    expect(offered(people, ["u1", "u2", "u3"])).toEqual([ada, bob]);
  });
});

describe("namesLink", () => {
  beforeEach(forgetNames);

  it("keeps whom an answer names, and hands the answer on as it came", async () => {
    const answer = { rows: [], named: [ada] };
    expect(await answered(answer)).toBe(answer);
    await answered({ rows: [], named: [bob] });
    expect(namesHeld()).toBe("Ada Lovelace, Bob Kahn");
  });

  it("takes someone's new name, and leaves alone an answer that names nobody", async () => {
    await answered({ named: [ada] });
    await answered({ named: [{ ...ada, displayName: "Ada King" }] });
    await answered(null);
    await answered([ada]);
    await answered("named");
    expect(namesHeld()).toBe("Ada King");
  });

  it("forgets them with the session", async () => {
    await answered({ named: [ada] });
    forgetNames();
    expect(namesHeld()).toBe("");
  });
});
