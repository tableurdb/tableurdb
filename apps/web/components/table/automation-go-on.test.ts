import type { AutomationAction } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
import { countAside, withAside } from "./automation-aside";
import { inPlaceOf } from "./automation-description";
import { withGoOn } from "./automation-go-on";

const chat = {
  type: "send_slack",
  url: "https://hooks.example.org/in",
  message: "Done",
} satisfies AutomationAction;
const wait = {
  type: "wait",
  id: "00000000-0000-4000-8000-000000000001",
  amount: 1,
  unit: "days",
} satisfies AutomationAction;

describe("an action whose failure is passed over", () => {
  it("says so, and says nothing once it is no longer asked", () => {
    const asked = withGoOn(chat, true);
    expect(asked).toEqual({ ...chat, goOn: true });
    expect(JSON.parse(JSON.stringify(withGoOn(asked, false)))).toEqual(chat);
  });

  it("hands it to the kind chosen in its place, where that kind may be passed over", () => {
    const asked = { ...withGoOn(chat, true), description: "Tells the desk" };
    const teams = { ...chat, type: "send_teams" } satisfies AutomationAction;
    expect(inPlaceOf(teams, asked)).toEqual({
      ...teams,
      goOn: true,
      description: "Tells the desk",
    });
    expect(inPlaceOf(teams, chat)).toEqual(teams);
    expect(inPlaceOf(wait, asked)).toEqual({
      ...wait,
      description: "Tells the desk",
    });
  });
});

describe("an action set aside", () => {
  it("says so, says nothing once it is put back, and hands it to its successor", () => {
    const aside = withAside(chat, true);
    expect(aside).toEqual({ ...chat, aside: true });
    expect(JSON.parse(JSON.stringify(withAside(aside, false)))).toEqual(chat);
    expect(inPlaceOf(wait, aside)).toEqual({ ...wait, aside: true });
  });

  it("is counted wherever it stands", () => {
    const aside = withAside(chat, true);
    const loop = {
      type: "for_each",
      tableId: "00000000-0000-4000-8000-000000000002",
      limit: 5,
      actions: [aside, chat],
    } satisfies AutomationAction;
    expect(countAside([chat, wait])).toBe(0);
    expect(countAside([aside, loop, withAside(loop, true)])).toBe(4);
  });
});
