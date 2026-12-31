import { describe, expect, it, vi } from "vitest";
import { chooseOnceRead, goToFoundRow } from "./found-row";

const found = { rowId: "r-376", column: "name" };

function gridWith(place: number | null | undefined) {
  const node = new EventTarget();
  const grid = {
    node: node as unknown as HTMLElement,
    rows: {
      placeOf: vi.fn(() => Promise.resolve(place)),
      waitFor: vi.fn(() => Promise.resolve(true)),
    },
    show: vi.fn(() => true),
    choose: vi.fn(() => true),
  };
  return { node, grid };
}

describe("goToFoundRow", () => {
  it("shows the row where the view holds it, and chooses its cell", async () => {
    const { grid } = gridWith(375);
    expect(await goToFoundRow(found, grid)).toBe(true);
    expect(grid.rows.placeOf).toHaveBeenCalledWith("r-376");
    expect(grid.show).toHaveBeenCalledWith(375);
    expect(grid.rows.waitFor).toHaveBeenCalledWith(375, 375);
    expect(grid.choose).toHaveBeenCalledWith(375, found);
  });

  it("goes to the first row as to any other", async () => {
    const { grid } = gridWith(0);
    expect(await goToFoundRow(found, grid)).toBe(true);
    expect(grid.show).toHaveBeenCalledWith(0);
  });

  it("stays where the view is when it does not hold the row", async () => {
    for (const place of [null, undefined]) {
      const { grid } = gridWith(place);
      expect(await goToFoundRow(found, grid)).toBe(false);
      expect(grid.show).not.toHaveBeenCalled();
    }
  });

  it("chooses nothing in a group that is folded", async () => {
    const { grid } = gridWith(12);
    grid.show.mockReturnValue(false);
    expect(await goToFoundRow(found, grid)).toBe(false);
    expect(grid.choose).not.toHaveBeenCalled();
  });

  it("leaves alone who went on while the row was looked for", async () => {
    const { node, grid } = gridWith(375);
    const going = goToFoundRow(found, grid);
    node.dispatchEvent(new Event("wheel"));
    expect(await going).toBe(false);
    expect(grid.show).not.toHaveBeenCalled();
    expect(grid.choose).not.toHaveBeenCalled();
  });
});

describe("chooseOnceRead", () => {
  it("chooses the cell once its row is there", async () => {
    const { grid } = gridWith(undefined);
    expect(await chooseOnceRead(12, found, grid)).toBe(true);
    expect(grid.rows.waitFor).toHaveBeenCalledWith(12, 12);
    expect(grid.choose).toHaveBeenCalledWith(12, found);
  });

  it("chooses nothing once the view reads something else", async () => {
    const { grid } = gridWith(undefined);
    grid.rows.waitFor.mockResolvedValue(false);
    expect(await chooseOnceRead(12, found, grid)).toBe(false);
    expect(grid.choose).not.toHaveBeenCalled();
  });
});
