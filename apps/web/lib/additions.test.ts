import { describe, expect, it } from "vitest";
import { Additions } from "./additions";
import { RefusedBeforeCall, Unreached } from "./reach";

describe("additions named for the server", () => {
  const milk = [{ name: "Milk" }];
  /** Sends under each name it is given, and ends as it is told. */
  function sender() {
    const names: string[] = [];
    return {
      names,
      ends: (how?: Error) => (name: string) => {
        names.push(name);
        return how ? Promise.reject(how) : Promise.resolve("added");
      },
    };
  }

  it("keeps the name of one whose answer was lost, until it is answered", async () => {
    const additions = new Additions();
    const { names, ends } = sender();
    const lost = ends(new Unreached());
    await expect(additions.add(milk, lost)).rejects.toThrow(Unreached);
    await expect(additions.add(milk, lost)).rejects.toThrow(Unreached);
    await expect(additions.add([{ name: "Eggs" }], ends())).resolves.toBe(
      "added",
    );
    await expect(additions.add(milk, ends())).resolves.toBe("added");
    await additions.add(milk, ends());
    const [first, second, eggs, answered, next] = names;
    expect(second).toBe(first);
    expect(answered).toBe(first);
    expect(eggs).not.toBe(first);
    expect(next).not.toBe(first);
  });

  it("keeps it while the server does not know what became of it", async () => {
    const additions = new Additions();
    const { names, ends } = sender();
    const unsettled = ends(new RefusedBeforeCall("creation_unsettled"));
    await expect(additions.add(milk, unsettled)).rejects.toThrow();
    await additions.add(milk, ends());
    expect(names[1]).toBe(names[0]);
  });

  it("names anew one that was refused, and two alike sent together", async () => {
    const additions = new Additions();
    const { names, ends } = sender();
    const refused = ends(new RefusedBeforeCall("rate_limited"));
    await expect(additions.add(milk, refused)).rejects.toThrow();
    await Promise.all([
      additions.add(milk, ends()),
      additions.add(milk, ends()),
    ]);
    expect(new Set(names).size).toBe(3);
  });
});
