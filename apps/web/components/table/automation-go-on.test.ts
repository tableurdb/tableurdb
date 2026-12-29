import type { AutomationAction } from "@tableurdb/core";
import { describe, expect, it } from "vitest";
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
