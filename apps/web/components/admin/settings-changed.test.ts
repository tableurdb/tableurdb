import { namesChanged } from "@tableurdb/core";
import { expect, it } from "vitest";
import { settingsChanged, typedOn } from "./settings-changed";

it("sends what was typed otherwise, and nothing that was left alone", () => {
  const was = { instanceName: "Shop", signInMessage: null, mapTileUrl: null };
  expect(
    settingsChanged(was, { instanceName: "Shop", signInMessage: "Hello" }),
  ).toEqual({ signInMessage: "Hello" });
  expect(settingsChanged(was, { instanceName: null })).toEqual({
    instanceName: null,
  });
  expect(settingsChanged(was, { signInMessage: null })).toEqual({});
});

it("names what was added to a list and taken out of the one typed over", () => {
  const first = typedOn(null, ["a.example", "b.example"], "a.example");
  // A colleague's is read since: it was never taken out.
  const next = typedOn(
    first,
    ["a.example", "b.example", "theirs.example"],
    "a.example, c.example",
  );
  expect(namesChanged(next.was, next.text.split(", "))).toEqual({
    "b.example": null,
    "c.example": true,
  });
});
