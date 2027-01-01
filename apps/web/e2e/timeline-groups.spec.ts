import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.188" } });

/** Sends a change to the API with the page's session, as the app does. */
async function send<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

const tableIdOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

test("a timeline draws its rows group by group, and a bar goes from one to another", async ({
  page,
}) => {
  await signUpWithTable(page, "Timeline Grouper");
  const tableId = tableIdOf(page);
  for (const name of ["start", "due"]) {
    await send(page, "catalog.addColumn", {
      tableId,
      name,
      label: name === "start" ? "Start" : "Due",
      fieldType: "date",
    });
  }
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [
      {
        name: "Harvest",
        status: "To do",
        start: "2026-11-16",
        due: "2026-11-20",
      },
      {
        name: "Pressing",
        status: "To do",
        start: "2026-11-18",
        due: "2026-11-24",
      },
      {
        name: "Tasting",
        status: "In progress",
        start: "2026-11-17",
        due: "2026-11-19",
      },
      { name: "Pruning", notes: "Hillside", status: "Done" },
      {
        name: "Racking",
        status: "In progress",
        start: "2026-12-14",
        due: "2026-12-16",
      },
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Season",
    viewType: "timeline",
    config: { startColumn: "start", endColumn: "due", timelineScale: "day" },
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "By day",
    viewType: "timeline",
    config: {
      startColumn: "start",
      endColumn: "due",
      timelineScale: "day",
      groupBy: [{ column: "start", direction: "asc" }],
    },
  });
  await page.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await page.reload();
  await page.getByRole("link", { name: "Season" }).click();
  const main = page.getByRole("main");
  /** A row's name at the head of its line, and its bar. */
  const line = (name: string) =>
    main.getByRole("button", { name, exact: true }).first();
  const bar = (name: string) =>
    main.getByRole("button", { name, exact: true }).nth(1);
  const header = (name: string) => main.getByRole("button", { name });
  const top = async (it: ReturnType<typeof line>) =>
    (await it.boundingBox())?.y ?? Number.NaN;
  await expect(bar("Harvest")).toBeInViewport();

  // Grouped from the bar, as a grid is.
  await page.getByRole("button", { name: "Group", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add a level" }).click();
  await dialog.getByRole("combobox").first().selectOption({ label: "Status" });
  await page.keyboard.press("Escape");
  const toDo = header("To do 2");
  await expect(toDo).toHaveAttribute("aria-expanded", "true");
  await expect(header("In progress 1")).toBeVisible();
  expect(await top(line("Tasting"))).toBeGreaterThan(
    await top(header("In progress 1")),
  );
  // A line and its bar are at one height, the headers between them counted.
  expect(
    Math.abs((await top(bar("Tasting"))) - (await top(line("Tasting")))),
  ).toBeLessThan(10);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Handed over by someone else, a row leaves the lines of its former group.
  const handOver = (status: string) =>
    send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: ids[1], values: { status } }],
    });
  await handOver("In progress");
  await expect(header("In progress 2")).toBeVisible();
  await expect(header("To do 1")).toBeVisible();
  await handOver("To do");
  await expect(toDo).toBeVisible();

  // Carried down to the other group, a bar takes what that one holds, and
  // the days it was carried across with it: it says both on the way.
  const harvest = await bar("Harvest").boundingBox();
  const tasting = await bar("Tasting").boundingBox();
  if (!harvest || !tasting) throw new Error("no bar");
  const at = { x: harvest.x + 100, y: harvest.y + harvest.height / 2 };
  const onto = tasting.y + tasting.height / 2;
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  // Among the lines of its own group, it goes to none.
  await page.mouse.move(at.x + 40, at.y + 36, { steps: 4 });
  await expect(
    main.getByText("17/11/2026 – 21/11/2026", { exact: true }),
  ).toBeVisible();
  await expect(main.locator("[data-lane]")).toHaveCount(0);
  await page.mouse.move(at.x + 40, onto, { steps: 8 });
  await expect(
    main.getByText("In progress · 17/11/2026 – 21/11/2026"),
  ).toBeVisible();
  await expect(main.locator("[data-lane]")).toHaveCount(2);
  // Let go of with Escape, it stays where it was.
  await page.keyboard.press("Escape");
  await expect(main.locator("[data-lane]")).toHaveCount(0);
  await page.mouse.up();
  await expect(toDo).toBeVisible();
  expect(await bar("Harvest").boundingBox()).toEqual(harvest);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 40, onto, { steps: 8 });
  await page.mouse.up();
  await expect(header("In progress 2")).toBeVisible();
  await expect(header("To do 1")).toBeVisible();
  await expect(main.locator("[data-lane]")).toHaveCount(0);
  await expect
    .poll(async () => (await bar("Harvest").boundingBox())?.x)
    .toBeCloseTo(harvest.x + 40, 0);
  // Both are one step to undo.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(toDo).toBeVisible();
  await expect
    .poll(async () => (await bar("Harvest").boundingBox())?.x)
    .toBeCloseTo(harvest.x, 0);

  // A year is four pixels a day: a hand that goes down a little aside
  // leaves the bar its days.
  const scale = page.getByRole("combobox", { name: "Scale" });
  await scale.selectOption("month");
  await expect(bar("Harvest")).toBeInViewport();
  const own = await bar("Harvest").boundingBox();
  const other = await bar("Tasting").boundingBox();
  if (!own || !other) throw new Error("no bar");
  await page.mouse.move(own.x + 10, own.y + 12);
  await page.mouse.down();
  await page.mouse.move(own.x + 18, other.y + 12, { steps: 8 });
  await expect(
    main.getByText("In progress · 16/11/2026 – 20/11/2026"),
  ).toBeVisible();
  await page.mouse.up();
  await expect(header("In progress 3")).toBeVisible();
  expect((await bar("Harvest").boundingBox())?.x).toBeCloseTo(own.x, 0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(toDo).toBeVisible();
  await scale.selectOption("day");
  await expect(bar("Harvest")).toBeInViewport();

  // Folded, a group keeps its header, from a period to the next too.
  await toDo.click();
  await expect(line("Pressing")).toHaveCount(0);
  await header("In progress 1").click();
  await expect(line("Tasting")).toHaveCount(0);
  await page.getByRole("button", { name: "Next period" }).click();
  await expect(header("In progress 1")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await header("In progress 1").click();
  await expect(line("Racking")).toBeVisible();
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await expect(line("Tasting")).toBeVisible();

  // All folded at once, each group says on its line the days its rows take,
  // and those where it has two.
  await toDo.click();
  await expect(line("Pressing")).toBeVisible();
  const aDay = 40;
  const start = (await bar("Harvest").boundingBox())?.x ?? Number.NaN;
  await main.getByRole("button", { name: "Collapse all" }).click();
  await expect(line("Tasting")).toHaveCount(0);
  const taken = main.locator("[data-taken]");
  const days = async () =>
    (
      await taken.evaluateAll((all) =>
        all.map((it) => {
          const { x, width } = it.getBoundingClientRect();
          return [x, width, it.textContent] as const;
        }),
      )
    ).map(([x, width, rows]) => [
      Math.round((x - start) / aDay),
      Math.round(width / aDay),
      rows,
    ]);
  // Harvest from the 16th to the 20th, Pressing from the 18th to the 24th;
  // Tasting from the 17th to the 19th.
  await expect.poll(days).toEqual([
    [0, 2, ""],
    [2, 3, "2"],
    [5, 4, ""],
    [1, 3, ""],
  ]);
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Expand all" }).click();
  await expect(taken).toHaveCount(0);

  // A bar goes to a folded group by its line.
  await header("In progress 1").click();
  const pressing = await bar("Pressing").boundingBox();
  const folded = await header("In progress 1").boundingBox();
  if (!pressing || !folded) throw new Error("no bar, or nowhere");
  await page.mouse.move(pressing.x + 60, pressing.y + 12);
  await page.mouse.down();
  await page.mouse.move(pressing.x + 60, folded.y + 16, { steps: 8 });
  await page.mouse.up();
  await expect(header("In progress 2")).toBeVisible();
  await expect(line("Pressing")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(line("Pressing")).toBeVisible();
  await header("In progress 1").click();
  await toDo.click();

  // A row without a date takes the day and the group it is dropped on.
  await page.getByRole("button", { name: "1 without a date" }).click();
  const waiting = page
    .getByRole("region", { name: "Rows without a date" })
    .getByText("Pruning");
  const from = await waiting.boundingBox();
  const over = await bar("Tasting").boundingBox();
  if (!from || !over) throw new Error("nothing to carry, or nowhere");
  await page.mouse.move(from.x + 12, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(from.x + 4, from.y + 24, { steps: 4 });
  await page.mouse.move(over.x + 10, over.y + 10, { steps: 12 });
  await expect(main.locator("[data-lane]")).toHaveCount(2);
  await page.mouse.up();
  await expect(header("In progress 2")).toBeVisible();
  await expect
    .poll(async () => (await bar("Pruning").boundingBox())?.x)
    .toBeCloseTo(over.x, 0);
  // Taken back, it has its own group again, and is on no day.
  const held = async () => {
    const input = encodeURIComponent(JSON.stringify({ tableId }));
    const read = await page.request.get(`/trpc/rows.read?input=${input}`);
    const { rows } = (
      (await read.json()) as {
        result: { data: { rows: Array<Record<string, string | null>> } };
      }
    ).result.data;
    const row = rows.find(({ name }) => name === "Pruning");
    return [row?.status, row?.start];
  };
  await expect.poll(held).toEqual(["In progress", "2026-11-17"]);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(held).toEqual(["Done", null]);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect.poll(held).toEqual(["In progress", "2026-11-17"]);
  await expect(header("In progress 2")).toBeVisible();

  // On a phone a header keeps its width for the group's name.
  await page.getByRole("button", { name: "0 without a date" }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const add = main.getByRole("button", { name: "Add a row to To do" });
  await expect(add).toHaveCount(0);
  await expect(header("In progress 2")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });

  // A row added from a header is of its group, and starts today.
  await add.click();
  const panel = page.getByRole("complementary", { name: "Row details" });
  await expect(panel.getByText("19/11/2026", { exact: true })).toBeVisible();
  await expect(header("To do 3")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Grouped by the day a bar starts on, the axis alone says its days.
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "By day" }).click();
  const first = await bar("Harvest").boundingBox();
  const second = await bar("Pressing").boundingBox();
  if (!first || !second) throw new Error("no bar");
  await page.mouse.move(first.x + 60, first.y + 12);
  await page.mouse.down();
  await page.mouse.move(first.x + 100, second.y + 12, { steps: 8 });
  await expect(
    main.getByText("17/11/2026 – 21/11/2026", { exact: true }),
  ).toBeVisible();
  await expect(main.locator("[data-lane]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  // Let go of on another day, it goes under the header of that one, and back.
  await expect(header("17/11/2026 2")).toBeVisible();
  await page.mouse.move(first.x + 60, first.y + 12);
  await page.mouse.down();
  await page.mouse.move(first.x + 100, first.y + 12, { steps: 8 });
  await page.mouse.up();
  await expect(header("17/11/2026 3")).toBeVisible();
  await expect(header("16/11/2026")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(header("16/11/2026 1")).toBeVisible();
  await expect(header("17/11/2026 2")).toBeVisible();

  // Its field deleted, a level is no longer one of the view: nothing counts
  // it, nor offers to fold what it held.
  await page.getByRole("link", { name: "Season" }).click();
  await expect(header("To do 3")).toBeVisible();
  const levels = page.getByRole("button", { name: "Group", exact: true });
  await expect(levels).toHaveCount(0);
  await send(page, "catalog.deleteColumn", { tableId, name: "status" });
  await expect(levels).toBeVisible();
  await expect(main.getByRole("button", { name: "Collapse all" })).toHaveCount(
    0,
  );
  await expect(bar("Harvest")).toBeVisible();
});

/** A timeline of more rows than fit, the last of them in a group of its own. */
async function longSeason(page: Page, name: string) {
  await signUpWithTable(page, name);
  const tableId = tableIdOf(page);
  for (const name of ["start", "due"]) {
    await send(page, "catalog.addColumn", { tableId, name, fieldType: "date" });
  }
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [
      ...Array.from({ length: 45 }, (_, index) => ({
        name: `Row ${String(index + 1)}`,
        status: "To do",
        start: "2026-11-16",
        due: "2026-11-18",
      })),
      { name: "Last", status: "Done", start: "2026-11-02", due: "2026-11-03" },
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Season",
    viewType: "timeline",
    config: {
      startColumn: "start",
      endColumn: "due",
      timelineScale: "day",
      groupBy: [{ column: "status", direction: "asc" }],
    },
  });
  await page.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await page.reload();
  await page.getByRole("link", { name: "Season" }).click();
  const main = page.getByRole("main");
  const bar = (name: string) =>
    main.getByRole("button", { name, exact: true }).nth(1);
  await expect(bar("Row 1")).toBeInViewport();
  /** What a bar scrolls with: how far it is, and its edges; `to`, sent there. */
  const axis = (name: string, to: { top?: number; left?: number } = {}) =>
    bar(name).evaluate((element, to) => {
      let pane = element.parentElement;
      while (pane && getComputedStyle(pane).overflowX !== "auto") {
        pane = pane.parentElement;
      }
      if (!pane) throw new Error("nothing scrolls");
      pane.scrollTo(to);
      const { left, bottom } = pane.getBoundingClientRect();
      return {
        left,
        bottom,
        across: pane.scrollLeft,
        down: pane.scrollTop,
      };
    }, to);
  const at = async (name: string) => {
    const box = await bar(name).boundingBox();
    if (!box) throw new Error("no bar");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /** Lets the page draw for longer than a pointer waits at an edge. */
  const drawn = () =>
    page.evaluate(
      () =>
        new Promise((done) => {
          let left = 40;
          const next = () => {
            left -= 1;
            if (left > 0) requestAnimationFrame(next);
            else done(0);
          };
          next();
        }),
    );
  return { tableId, ids, main, bar, axis, at, drawn };
}

// A bar held at an edge of the axis: what is further comes under it, days
// and groups alike, without the pointer moving.
test("a timeline scrolls under a bar carried to its edge", async ({ page }) => {
  const { main, bar, axis, at, drawn } = await longSeason(page, "Edge Carrier");
  const panel = page.getByRole("complementary", { name: "Row details" });

  // Taken near the lower edge and carried level, it goes to other days alone.
  const before = await axis("Row 1");
  const top = await at("Row 1");
  const lowest = 1 + Math.floor((before.bottom - 6 - top.y) / 36);
  let from = await at(`Row ${String(lowest)}`);
  expect(before.bottom - from.y).toBeLessThan(40);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 80, from.y + 5, { steps: 8 });
  await drawn();
  expect((await axis("Row 1")).down).toBe(0);
  await expect(
    main.getByText("18/11/2026 – 20/11/2026", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();

  // Held at the left edge, a bar goes to the month's first day, which was
  // out of sight, and stays under the pointer.
  expect(before.across).toBeGreaterThan(80);
  from = await at("Row 1");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(before.left + 4, from.y, { steps: 10 });
  await expect.poll(async () => (await axis("Row 1")).across).toBe(0);
  // Only sideways: the pointer is far from the last line.
  expect((await axis("Row 1")).down).toBe(0);
  await expect(
    main.getByText("31/10/2026 – 02/11/2026", { exact: true }),
  ).toBeVisible();
  // Escape puts it back, and the axis stops there.
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.mouse.move(from.x, from.y);
  await expect(panel).toHaveCount(0);

  // Held at the lower edge, it reaches the last group, its own line scrolled
  // away since.
  from = await at("Row 2");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, before.bottom - 4, { steps: 10 });
  const last = bar("Last");
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(main.getByRole("button", { name: "Row 5" })).toHaveCount(0);
  // It stops there: the bar held over the end adds nothing to scroll to.
  const end = await last.boundingBox();
  await drawn();
  expect(await last.boundingBox()).toEqual(end);
  await page.mouse.move(from.x, (end?.y ?? 0) + 10, { steps: 6 });
  await expect(main.locator("[data-lane]")).toHaveCount(2);
  await page.mouse.up();
  await expect(main.getByRole("button", { name: "Done 2" })).toBeVisible();
  await expect(bar("Row 2")).toBeInViewport({ ratio: 1 });
});

// What a pointer holds is drawn until it is let go of: gone from the page,
// nothing would hear that, and the axis would scroll for ever.
test("a timeline's bar stays in hand past the period, and while rows come and go", async ({
  page,
}) => {
  const { tableId, ids, main, bar, axis, at, drawn } = await longSeason(
    page,
    "Bar Holder",
  );
  const undo = page.getByRole("button", { name: "Undo", exact: true });

  // Past the first day by more than its length, it waits at that edge.
  const { left, bottom } = await axis("Row 1");
  let from = await at("Row 1");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(left + 4, from.y, { steps: 10 });
  await expect.poll(async () => (await axis("Row 1")).across).toBe(0);
  await page.mouse.move(left - 156, from.y, { steps: 6 });
  await expect(
    main.getByText("27/10/2026 – 29/10/2026", { exact: true }),
  ).toBeVisible();
  expect((await bar("Row 1").boundingBox())?.x).toBeCloseTo(left, 0);
  // Let go of there, it is on those days, and the axis is free.
  await page.mouse.up();
  await expect(bar("Row 1")).toHaveCount(0);
  await bar("Row 2").evaluate((it) => it.scrollIntoView({ inline: "center" }));
  const free = (await axis("Row 2")).across;
  expect(free).toBeGreaterThan(0);
  await drawn();
  expect((await axis("Row 2")).across).toBe(free);
  await undo.click();
  await expect(bar("Row 1")).toBeVisible();

  // Someone deletes a row above the last one, held: it moves up a line.
  await axis("Row 2", { top: 10_000, left: 0 });
  await expect(bar("Last")).toBeInViewport({ ratio: 1 });
  from = await at("Last");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y, { steps: 4 });
  const remove = (row: number) =>
    send(page, "rows.deleteMany", { tableId, rowIds: [ids[row - 1]] });
  await remove(45);
  await expect(main.getByRole("button", { name: "Row 45" })).toHaveCount(0);
  await page.mouse.move(from.x + 40, from.y, { steps: 4 });
  await expect(
    main.getByText("03/11/2026 – 04/11/2026", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.up();

  // One whose own line is out of sight is followed there too.
  await axis("Last", { top: 0 });
  from = await at("Row 2");
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, bottom - 4, { steps: 10 });
  await expect(bar("Last")).toBeInViewport({ ratio: 1 });
  const read = page.waitForResponse((it) => it.url().includes("rows.read"));
  await remove(1);
  await read;
  const end = await bar("Last").boundingBox();
  await page.mouse.move(from.x, (end?.y ?? 0) + 10, { steps: 6 });
  await page.mouse.up();
  await expect(main.getByRole("button", { name: "Done 2" })).toBeVisible();
});

// The days stay over the lines: a line brought into view is beside them, whole,
// whichever edge it comes in by.
test("a timeline shows the whole line of the open row", async ({ page }) => {
  const { ids, bar } = await longSeason(page, "Line Opener");
  const panel = page.getByRole("complementary", { name: "Row details" });
  const press = async (button: string, times: number) => {
    for (let time = 0; time < times; time += 1) {
      await panel.getByRole("button", { name: button }).click();
    }
  };
  /** The open row's bar, and that nothing lies over it nor cuts it. */
  const shown = async (name: string) => {
    await expect(panel.getByRole("heading", { name })).toBeVisible();
    await expect
      .poll(() =>
        bar(name).evaluate((it) => {
          const { left, width, top, bottom } = it.getBoundingClientRect();
          return [top + 2, bottom - 2].map((y) =>
            it.contains(document.elementFromPoint(left + width / 2, y)),
          );
        }),
      )
      .toEqual([true, true]);
  };

  const address = new URL(page.url());
  address.searchParams.set("row", ids[29] ?? "");
  await page.goto(address.href);
  await shown("Row 30");
  for (const number of [31, 32]) {
    await press("Next row", 1);
    await shown(`Row ${String(number)}`);
  }
  await press("Previous row", 20);
  await shown("Row 12");
  await press("Previous row", 1);
  await shown("Row 11");
});
