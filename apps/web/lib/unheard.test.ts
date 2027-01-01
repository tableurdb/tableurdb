import { expect, it, vi } from "vitest";
import { Unheard, Wholes } from "./unheard";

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

it("saves a whole over what it was opened on, or over its own sent unheard", async () => {
  const wholes = new Wholes<string>((sent, now) => sent === now);
  const over: string[] = [];
  const save = (sent: string, opened: string, stored: string, answer = true) =>
    wholes.save("a", {
      opened,
      sent,
      read: () => Promise.resolve(stored),
      write: (from) => {
        over.push(from);
        return answer ? Promise.resolve() : lost();
      },
    });
  await save("One", "None", "None");
  await expect(save("Two", "One", "One", false)).rejects.toThrow("fetch");
  // Saved all the same: the next one replaces it.
  await save("Three", "One", "Two");
  await expect(save("Four", "Three", "Three", false)).rejects.toThrow("fetch");
  // Someone else's since, or an editor opened on another: what it says it is.
  await expect(save("Five", "Three", "Theirs", false)).rejects.toThrow("fetch");
  await save("Six", "Theirs", "Five");
  expect(over).toEqual(["None", "One", "Two", "Three", "Three", "Theirs"]);
});
