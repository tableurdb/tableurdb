import { expect, it } from "vitest";
import { RunSeats } from "./run-seats.js";

it("holds each holder and all of them to their places, and takes them back once", () => {
  const seats = new RunSeats(2, 3);
  const first = seats.enter("a");
  expect(first).not.toBeNull();
  expect(seats.enter("a")).not.toBeNull();
  expect(seats.enter("a")).toBeNull();
  expect(seats.enter("b")).not.toBeNull();
  // Every place is taken, by whom it does not matter.
  expect(seats.enter("c")).toBeNull();
  first?.();
  first?.();
  expect(seats.enter("a")).not.toBeNull();
  expect(seats.enter("c")).toBeNull();
});
