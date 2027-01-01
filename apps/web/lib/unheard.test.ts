import { expect, it, vi } from "vitest";
import { Unheard } from "./unheard";

const lost = () => Promise.reject(new TypeError("Failed to fetch"));
const refused = () =>
  Promise.reject(
    Object.assign(new Error("no"), {
      data: { reason: { code: "saved_meanwhile" } },
    }),
  );
const is = (change: string, now: string) => change === now;

it("finds what was sent with no answer, once it is what is saved", async () => {
  const unheard = new Unheard<string>();
  const read = vi.fn(() => Promise.resolve("Second"));
  await expect(unheard.made("a", read, is)).resolves.toBeUndefined();
  await expect(
    unheard.send("a", "Heard", () => Promise.resolve(1)),
  ).resolves.toBe(1);
  await expect(unheard.send("a", "Refused", refused)).rejects.toThrow("no");
  await expect(unheard.made("a", read, is)).resolves.toBeUndefined();
  // Nothing waits: nothing is read.
  expect(read).not.toHaveBeenCalled();

  await expect(unheard.send("a", "First", lost)).rejects.toThrow("fetch");
  await expect(unheard.send("a", "Second", lost)).rejects.toThrow("fetch");
  await expect(unheard.made("a", read, is)).resolves.toEqual({
    changes: ["Second"],
    now: "Second",
  });
  await expect(
    unheard.made("a", () => Promise.resolve("Theirs"), is),
  ).resolves.toBeUndefined();
  await expect(unheard.made("b", read, is)).resolves.toBeUndefined();

  unheard.settle("a");
  await expect(unheard.made("a", read, is)).resolves.toBeUndefined();
});
