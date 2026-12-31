import { describe, expect, it } from "vitest";
import { followPane } from "./timeline-parts";

describe("the two panes of a timeline", () => {
  /** Two panes as long as `most`, told of a scroll after it, as a page is. */
  function panes(most = { names: 500, axis: 500 }) {
    const brought = new WeakMap<{ scrollTop: number }, number>();
    const pane = (longest: number) => {
      let top = 0;
      return {
        get scrollTop() {
          return top;
        },
        set scrollTop(to: number) {
          top = Math.min(Math.round(to), longest);
        },
      };
    };
    const [names, axis] = [pane(most.names), pane(most.axis)];
    return {
      names,
      axis,
      namesTold: () => followPane(brought, names, axis),
      axisTold: () => followPane(brought, axis, names),
    };
  }

  it("follow the one that is scrolled, either of them", () => {
    const { names, axis, namesTold, axisTold } = panes();
    axis.scrollTop = 120;
    axisTold();
    expect(names.scrollTop).toBe(120);
    names.scrollTop = 40;
    namesTold();
    expect(axis.scrollTop).toBe(40);
    // Back where it had been brought, it leads all the same.
    names.scrollTop = 120;
    namesTold();
    expect(axis.scrollTop).toBe(120);
  });

  it("never send the one that leads back to where the other was brought", () => {
    const { names, axis, namesTold, axisTold } = panes();
    axis.scrollTop = 32;
    axisTold();
    // The names are told of it only once the axis has gone on.
    axis.scrollTop = 64;
    namesTold();
    expect(axis.scrollTop).toBe(64);
    axisTold();
    expect(names.scrollTop).toBe(64);
  });

  it("nor to the last line of one that stops short of it", () => {
    const { names, axis, namesTold, axisTold } = panes({
      names: 480,
      axis: 500,
    });
    axis.scrollTop = 500;
    axisTold();
    namesTold();
    expect([names.scrollTop, axis.scrollTop]).toEqual([480, 500]);
  });
});
