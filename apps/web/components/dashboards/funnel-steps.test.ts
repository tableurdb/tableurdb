import { describe, expect, it } from "vitest";
import { funnelSteps } from "./funnel-steps";

describe("a funnel's steps", () => {
  it("stands each step beside the one before and the first", () => {
    const { steps, unreached } = funnelSteps([80, 40, 30]);
    expect(steps).toEqual([
      {
        place: 0,
        value: 80,
        ofBefore: null,
        ofFirst: null,
        length: 100,
        lengthBefore: 100,
      },
      {
        place: 1,
        value: 40,
        ofBefore: 50,
        ofFirst: 50,
        length: 50,
        lengthBefore: 100,
      },
      {
        place: 2,
        value: 30,
        ofBefore: 75,
        ofFirst: 37.5,
        length: 37.5,
        lengthBefore: 50,
      },
    ]);
    expect(unreached).toEqual([]);
  });

  it("sets apart the last steps no row reached", () => {
    const { steps, unreached } = funnelSteps([3, 1, null, null]);
    expect(steps.map((step) => step.place)).toEqual([0, 1]);
    expect(unreached).toEqual([2, 3]);
    expect(funnelSteps([null, null])).toEqual({ steps: [], unreached: [0, 1] });
    expect(funnelSteps([])).toEqual({ steps: [], unreached: [] });
  });

  it("says no share of nothing, and draws no bar below zero", () => {
    // Sums, some of them of refunds: a step may weigh less than nothing.
    const { steps } = funnelSteps([-5, 20, 0]);
    expect(steps.map((step) => step.ofBefore)).toEqual([null, null, 0]);
    expect(steps.map((step) => step.ofFirst)).toEqual([null, null, null]);
    expect(steps.map((step) => step.length)).toEqual([0, 100, 0]);
    expect(funnelSteps([0, 0]).steps.map((step) => step.length)).toEqual([
      0, 0,
    ]);
  });

  it("rounds a share to a tenth", () => {
    expect(funnelSteps([3, 1]).steps[1]?.ofBefore).toBe(33.3);
  });
});
