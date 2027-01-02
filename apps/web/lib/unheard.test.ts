import { expect, it, vi } from "vitest";
import { SecretWhole, Unheard, Wholes } from "./unheard";

const lost = () => Promise.reject(new TypeError("Failed to fetch"));
const refused = (said = "no") =>
  Promise.reject(
    Object.assign(new Error(said), {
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

it("saves what holds a secret over its own sent unheard, and never over a colleague's secret", async () => {
  type Kept = { at: number; host: string };
  /** What the server keeps: a page is given the host alone, and when. */
  let kept = { at: 0, host: "none", password: "none" };
  let silent = false;
  /** One that answered once and no longer does. */
  let down = "";
  const sentHosts: string[] = [];
  const colleague = (password: string) => {
    kept = { ...kept, at: kept.at + 1, password };
  };
  const shown = (): Kept => ({ at: kept.at, host: kept.host });
  const whole = new SecretWhole<Kept, { host: string; password: string }>(
    (one) => one.at,
  );
  const read = vi.fn(() => Promise.resolve(shown()));
  const save = (
    opened: Kept,
    sent: { host: string; password: string },
    any = false,
  ) =>
    whole.save({
      opened,
      sent,
      any,
      read,
      write: async (one, from) => {
        sentHosts.push(one.host);
        if (one.host === down) await refused("unreachable");
        const same = kept.host === one.host && kept.password === one.password;
        if (from && from.at !== kept.at && !same) await refused();
        kept = { ...one, at: kept.at + 1 };
        if (silent) await lost();
        return shown();
      },
    });
  const unheard = async (...sent: Parameters<typeof save>) => {
    silent = true;
    await expect(save(...sent)).rejects.toThrow("fetch");
    silent = false;
  };

  let opened = await save(shown(), { host: "a", password: "1" });
  expect(read).not.toHaveBeenCalled();

  // Saved all the same, twice: each goes over the one before.
  await unheard(opened, { host: "b", password: "2" });
  await unheard(opened, { host: "c", password: "2" });
  opened = await save(opened, { host: "d", password: "2" });
  expect(kept).toMatchObject({ host: "d", password: "2" });

  // A colleague changed the secret alone since: nothing read says so.
  await unheard(opened, { host: "e", password: "3" });
  colleague("theirs");
  await expect(save(opened, { host: "f", password: "3" })).rejects.toThrow(
    "no",
  );
  expect(kept).toMatchObject({ host: "e", password: "theirs" });
  opened = await save(opened, { host: "f", password: "3" }, true);
  expect(kept).toMatchObject({ host: "f", password: "3" });

  // The editor opened again on what a colleague saved goes over theirs, and
  // sends nothing more of what it held before.
  await unheard(opened, { host: "g", password: "4" });
  colleague("theirs");
  sentHosts.length = 0;
  opened = await save(shown(), { host: "h", password: "5" });
  expect(kept).toMatchObject({ host: "h", password: "5" });
  expect(sentHosts).toEqual(["h"]);

  // What is wrong by now with the one before is not said of the next one.
  await unheard(opened, { host: "i", password: "6" });
  down = "i";
  await expect(save(opened, { host: "j", password: "6" })).rejects.toThrow(
    "no",
  );
});
