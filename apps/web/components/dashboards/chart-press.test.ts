import { describe, expect, it, vi } from "vitest";
import { listenToPresses } from "./chart-press";

type Heard = Map<string, (event: never) => void>;

/** A drawing whose plot goes from 40 to 340, a category every 100 pixels. */
function drawing(gone = false) {
  const marks: Heard = new Map();
  const plot: Heard = new Map();
  const cursor = vi.fn();
  const heard = (into: Heard) => ({
    on: (name: string, handler: (event: never) => void) =>
      void into.set(name, handler),
    off: (name: string) => void into.delete(name),
  });
  const zr = { ...heard(plot), setCursorStyle: cursor };
  const chart = {
    ...heard(marks),
    getZr: () => zr,
    isDisposed: () => gone,
    containPixel: (_: string, [x = 0]: number[]) => x >= 40 && x < 340,
    convertFromPixel: (_: object, x: number) => Math.floor((x - 40) / 100),
  };
  return { chart: chart as never, marks, plot, cursor };
}
const mark = (more: object = {}) =>
  ({ componentType: "series", dataIndex: 2, seriesId: "1", ...more }) as never;
const at = (offsetX: number, more: object = {}) =>
  ({ offsetX, offsetY: 10, ...more }) as never;

describe("a press on a chart", () => {
  it("tells the bar pressed, not what is around it", () => {
    const { chart, marks, plot } = drawing();
    const pressed = vi.fn();
    listenToPresses(chart, false, pressed);
    marks.get("click")?.(mark({ event: at(60) }));
    expect(pressed.mock.calls).toEqual([[2, 1, { x: 60, y: 10 }]]);
    marks.get("click")?.(mark({ componentType: "xAxis" }));
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(plot.size).toBe(0);
  });

  it("is anywhere in the plot of a curve, on no series", () => {
    const { chart, marks, plot, cursor } = drawing();
    const pressed = vi.fn();
    listenToPresses(chart, true, pressed);
    plot.get("click")?.(at(150));
    expect(pressed.mock.calls).toEqual([[1, -1, { x: 150, y: 10 }]]);
    plot.get("click")?.(at(10));
    // The fill under the curve is a part of its plot.
    plot.get("click")?.(at(250, { target: {} }));
    expect(pressed.mock.calls.at(-1)).toEqual([2, -1, { x: 250, y: 10 }]);
    // A point pressed itself is told once, by its mark.
    const press = at(150);
    marks.get("click")?.(mark({ event: press }));
    plot.get("click")?.(press);
    expect(pressed.mock.calls.slice(2)).toEqual([[2, 1, { x: 150, y: 10 }]]);
    plot.get("mousemove")?.(at(10));
    expect(cursor).not.toHaveBeenCalled();
    plot.get("mousemove")?.(at(150));
    expect(cursor).toHaveBeenCalledWith("pointer");
  });

  it("is not a finger's, which reads the values there", () => {
    const { chart, marks, plot } = drawing();
    const pressed = vi.fn();
    listenToPresses(chart, true, pressed);
    const event = { zrByTouch: true };
    marks.get("click")?.(mark({ event: { event } }));
    plot.get("click")?.(at(150, { event }));
    expect(pressed).not.toHaveBeenCalled();
  });

  it("is heard no more once let go", () => {
    const { chart, marks, plot } = drawing();
    listenToPresses(chart, true, vi.fn())();
    expect([marks.size, plot.size]).toEqual([0, 0]);
    const late = drawing(true);
    listenToPresses(late.chart, true, vi.fn())();
    expect(late.marks.size).toBe(1);
  });
});
