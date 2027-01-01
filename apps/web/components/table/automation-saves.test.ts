import { describe, expect, it } from "vitest";
import type { RouterInputs, RouterOutputs } from "../../lib/trpc";
import { AutomationSaves } from "./automation-saves";

type Listed = RouterOutputs["automations"]["list"]["automations"][number];
type Written = RouterInputs["automations"]["update"];

const ID = "0d6f2c5e-7c1b-4a39-9f0e-3b6b1f6f4a10";
const body = (notes: string): Written => ({
  automationId: ID,
  name: "Stamp",
  description: "",
  trigger: { type: "row_created" },
  // As the page sends it, not as it is written.
  actions: [{ type: "update_record", values: { notes: `${notes} ` } }],
  secrets: [{ name: "KEY", host: "Example.org", value: "made-up" }],
});

/** An automation on a server, saved each time a moment later. */
function server() {
  let minute = 0;
  const now = () =>
    new Date(Date.UTC(2026, 0, 1, 0, (minute += 1))).toISOString();
  const kept = {
    id: ID,
    name: "Stamp",
    description: null,
    enabled: true,
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { notes: "First " } }],
    secrets: [{ name: "KEY", host: "example.org", setAt: "" }],
    updatedAt: now(),
  } as unknown as Listed;
  const heard = { answers: true };
  const answer = <T>(value: T): Promise<T> =>
    heard.answers
      ? Promise.resolve(value)
      : Promise.reject(new TypeError("Failed to fetch"));
  return {
    kept,
    heard,
    read: () => Promise.resolve({ ...kept }),
    put: (sent: Written) => (from: string) => {
      if (from !== kept.updatedAt) {
        return Promise.reject(new Error("saved meanwhile"));
      }
      kept.actions = sent.actions as Listed["actions"];
      kept.updatedAt = now();
      return answer({ updatedAt: kept.updatedAt });
    },
    flip: () => {
      const was = kept.updatedAt;
      kept.enabled = !kept.enabled;
      kept.updatedAt = now();
      return answer({ was, updatedAt: kept.updatedAt });
    },
  };
}

describe("an automation saved by the page that changed it", () => {
  it("goes on from its own switch, whichever was pressed first", async () => {
    const { kept, read, put, flip } = server();
    const saves = new AutomationSaves();
    const opened = kept.updatedAt;
    const flipped = saves.switch({ ...kept }, flip);
    const saved = saves.save(body("Second"), opened, read, put(body("Second")));
    const again = saves.switch({ ...kept }, flip);
    await Promise.all([flipped, again]);
    const { updatedAt } = await saved;
    await saves.save(body("Third"), updatedAt, read, put(body("Third")));
    expect(kept.actions).toEqual(body("Third").actions);
  });

  it("goes on from a save, and a switch, whose answer was lost", async () => {
    const { kept, heard, read, put, flip } = server();
    const saves = new AutomationSaves();
    const opened = kept.updatedAt;
    const save = (notes: string) =>
      saves.save(body(notes), opened, read, put(body(notes)));
    heard.answers = false;
    await expect(save("Second")).rejects.toThrow("fetch");
    await expect(save("Third")).rejects.toThrow("fetch");
    await expect(saves.switch({ ...kept }, flip)).rejects.toThrow("fetch");
    heard.answers = true;
    await save("Fourth");
    expect(kept.actions).toEqual(body("Fourth").actions);
  });

  it("goes on from a lost switch of a list read before the last save", async () => {
    const { kept, heard, read, put, flip } = server();
    const saves = new AutomationSaves();
    const listed = { ...kept };
    const save = (notes: string, opened: string) =>
      saves.save(body(notes), opened, read, put(body(notes)));
    const { updatedAt } = await save("Second", listed.updatedAt);
    heard.answers = false;
    await expect(saves.switch(listed, flip)).rejects.toThrow("fetch");
    heard.answers = true;
    await save("Third", updatedAt);
    expect(kept.actions).toEqual(body("Third").actions);
  });

  it("is refused what a colleague saved, after a lost answer too", async () => {
    const { kept, heard, read, put } = server();
    const saves = new AutomationSaves();
    const opened = kept.updatedAt;
    const save = (notes: string) =>
      saves.save(body(notes), opened, read, put(body(notes)));
    heard.answers = false;
    await expect(save("Second")).rejects.toThrow("fetch");
    heard.answers = true;
    await put(body("Theirs"))(kept.updatedAt);
    await expect(save("Third")).rejects.toThrow("saved meanwhile");
    expect(kept.actions).toEqual(body("Theirs").actions);
  });
});
