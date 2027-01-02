import { expect, test, type Locator, type Page } from "./journey";
import { accessibilityViolations, allSent, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send<Answer>(
  page: Page,
  path: string,
  data: unknown,
): Promise<Answer> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: Answer } }).result.data;
}

/** Presses on one element, carries it over another, and lets go there. */
async function carry(
  page: Page,
  from: Locator,
  onto: Locator,
  look?: () => Promise<void>,
): Promise<void> {
  const start = await from.boundingBox();
  const end = await onto.boundingBox();
  if (!start || !end) throw new Error("nothing to carry, or nowhere");
  await page.mouse.move(start.x + 30, start.y + 8);
  await page.mouse.down();
  // A drag starts once the pointer has moved, and a target takes it once
  // it has moved over it.
  await page.mouse.move(start.x + 40, start.y + 20, { steps: 4 });
  await page.mouse.move(end.x + 60, end.y + end.height / 2, { steps: 12 });
  await look?.();
  await page.mouse.up();
}

test("a card carried to another column of a kanban is put back by one undo", async ({
  page,
}) => {
  await signUpWithTable(page, "Card Carrier");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: ["Ash", "Birch", "Cedar", "Dogwood"].map((name, index) => ({
      name,
      status: index < 2 ? "To do" : "Done",
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Board",
    viewType: "kanban",
    config: { stackColumn: "status" },
  });
  await page.reload();
  await page.getByRole("link", { name: "Board", exact: true }).click();
  const card = (name: string) =>
    page.getByRole("button", { name, exact: true });
  let names = ["Ash", "Birch", "Cedar", "Dogwood"];
  /** Each card's column, from the left, and its place in it, from the top. */
  const board = async () => {
    const boxes = await Promise.all(
      names.map(async (name) => ({
        name,
        box: await card(name).boundingBox(),
      })),
    );
    return boxes
      .toSorted(
        (a, b) =>
          (a.box?.x ?? 0) - (b.box?.x ?? 0) ||
          (a.box?.y ?? 0) - (b.box?.y ?? 0),
      )
      .map(({ name }) => name);
  };
  await expect(card("Dogwood")).toBeVisible();
  await expect.poll(board).toEqual(["Ash", "Birch", "Cedar", "Dogwood"]);
  await carry(page, card("Ash"), card("Dogwood"));
  await expect.poll(board).toEqual(["Birch", "Cedar", "Ash", "Dogwood"]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(board).toEqual(["Ash", "Birch", "Cedar", "Dogwood"]);
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  await page.getByRole("button", { name: "Redo" }).click();
  await expect.poll(board).toEqual(["Birch", "Cedar", "Ash", "Dogwood"]);
  // The card it stood before is deleted: its column is given back all the same.
  await send(page, "rows.deleteMany", { tableId, rowIds: [ids[1]] });
  await expect(card("Birch")).toHaveCount(0);
  names = names.filter((name) => name !== "Birch");
  await expect.poll(board).toEqual(["Cedar", "Ash", "Dogwood"]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(board).toEqual(["Ash", "Cedar", "Dogwood"]);
  await expect(
    page.getByText("Not found: it may have been deleted"),
  ).toBeVisible();
});

test("a row is added to a group, and carried to another", async ({ page }) => {
  await signUpWithTable(page, "Group Filler");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 6 }, (_, index) => ({
      name: `Row ${String(index + 1)}`,
      status: index < 3 ? "To do" : "Done",
      notes: index < 3 ? "Dry" : "Wet",
    })),
  });
  const groupBy = [{ column: "status", direction: "asc" }];
  for (const [name, viewType, config] of [
    ["By status", "grid", { groupBy }],
    [
      "Sorted",
      "grid",
      { groupBy, sort: [{ column: "name", direction: "asc" }] },
    ],
    ["Cards", "gallery", { groupBy }],
    ["By notes", "grid", { groupBy: [{ column: "notes", direction: "asc" }] }],
  ] as const) {
    await send(page, "catalog.createView", {
      tableId,
      name,
      viewType,
      config,
    });
  }
  await page.reload();
  const main = page.getByRole("main");
  await page.getByRole("link", { name: "By status" }).click();
  const grid = page.getByRole("grid");
  const group = (name: string) =>
    main.getByRole("button", { name, exact: true });
  const header = (name: string) =>
    grid
      .getByRole("row")
      .filter({ has: page.getByRole("button", { name, exact: true }) });
  const line = (name: string) =>
    grid
      .getByRole("row")
      .filter({ has: page.getByText(name, { exact: true }) });
  await expect(group("To do 3")).toBeVisible();

  // Added from the header of a folded group: it opens, and what is typed
  // goes to the new row's first field.
  await group("Done 3").click();
  await expect(line("Row 4")).toHaveCount(0);
  await header("Done 3").hover();
  await header("Done 3")
    .getByRole("button", { name: "Add a row to Done" })
    .click();
  await expect(group("Done 4")).toHaveAttribute("aria-expanded", "true");
  await expect(line("Row 4")).toBeVisible();
  await expect(grid).toBeFocused();
  await page.keyboard.type("Fresh");
  await page.keyboard.press("Enter");
  await expect(line("Fresh").locator('[data-column="status"]')).toHaveText(
    "Done",
  );
  expect(await accessibilityViolations(page)).toEqual([]);

  // Carried beside a row of another group: it takes its value, and its place.
  const names = () =>
    grid.locator('[role="gridcell"][data-column="name"]').allInnerTexts();
  await carry(page, line("Row 1").getByRole("rowheader"), line("Row 5"));
  await expect(group("To do 2")).toBeVisible();
  await expect(group("Done 5")).toBeVisible();
  await expect
    .poll(names)
    .toEqual(["Row 2", "Row 3", "Row 4", "Row 5", "Row 1", "Row 6", "Fresh"]);
  // One step to undo: its value and its place together.
  await line("Row 1").locator('[data-column="name"]').click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(names)
    .toEqual(["Row 1", "Row 2", "Row 3", "Row 4", "Row 5", "Row 6", "Fresh"]);
  await expect(group("To do 3")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(group("Done 5")).toBeVisible();
  await expect
    .poll(names)
    .toEqual(["Row 2", "Row 3", "Row 4", "Row 5", "Row 1", "Row 6", "Fresh"]);
  // Within its group, it changes place alone.
  await carry(page, line("Row 3").getByRole("rowheader"), line("Row 2"));
  await expect
    .poll(names)
    .toEqual(["Row 3", "Row 2", "Row 4", "Row 5", "Row 1", "Row 6", "Fresh"]);
  await expect(group("To do 2")).toBeVisible();
  // On a header, to its group.
  await carry(page, line("Row 6").getByRole("rowheader"), header("To do 2"));
  await expect(group("To do 3")).toBeVisible();
  await expect(line("Row 6").locator('[data-column="status"]')).toHaveText(
    "To do",
  );
  // The lines still follow each other, whatever their heights.
  const lines = () =>
    grid.getByRole("row").evaluateAll((rows) =>
      rows
        .slice(1, -1)
        .map((row) => row.getBoundingClientRect())
        .flatMap((box, index, all) =>
          index === 0 ? [] : [box.top - (all[index - 1]?.bottom ?? 0)],
        ),
    );
  await expect.poll(async () => new Set(await lines())).toEqual(new Set([0]));
  // Undone, it goes back.
  await line("Row 6").locator('[data-column="name"]').click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(group("Done 5")).toBeVisible();

  // Taken back and carried elsewhere before the first move is saved, it ends
  // in the last place, and nobody else is spoken of. So does a text typed.
  const told = page.getByText(
    /^Someone changed this value while you were changing it/,
  );
  const holdWrites = async () => {
    let letGo = () => {};
    const held = new Promise<void>((done) => (letGo = done));
    await page.route(/\/trpc\/[^?]*rows\.(updateMany|move)/, async (route) => {
      await held;
      await route.continue();
    });
    return async () => {
      letGo();
      await expect.poll(() => allSent(page)).toBe(true);
      await page.unrouteAll();
    };
  };
  const before = ["Row 3", "Row 2", "Row 4", "Row 5", "Row 1", "Row 6"];
  await expect.poll(names).toEqual([...before, "Fresh"]);
  let letGo = await holdWrites();
  await carry(page, line("Row 6").getByRole("rowheader"), header("To do 2"));
  await page.keyboard.press("ControlOrMeta+z");
  await carry(page, line("Row 6").getByRole("rowheader"), line("Row 4"));
  await letGo();
  await expect(group("Done 5")).toBeVisible();
  await expect
    .poll(names)
    .toEqual(["Row 3", "Row 2", "Row 6", "Row 4", "Row 5", "Row 1", "Fresh"]);
  await expect(told).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(names).toEqual([...before, "Fresh"]);
  letGo = await holdWrites();
  // By what it holds, not by its place: the order the move above went through
  // may still be read, and drawn, once more.
  const fifth = grid
    .locator('[role="gridcell"][data-column="name"]')
    .filter({ hasText: /^(Row 5|Wrong|Right)$/ });
  for (const typed of ["Wrong", "Right"]) {
    await fifth.click();
    await page.keyboard.type(typed);
    await page.keyboard.press("Enter");
    if (typed === "Wrong") await page.keyboard.press("ControlOrMeta+z");
  }
  await letGo();
  const asked = encodeURIComponent(JSON.stringify({ tableId, limit: 10 }));
  await expect
    .poll(async () => {
      const read = await page.request.get(`/trpc/rows.read?input=${asked}`);
      return await read.text();
    })
    .toContain('"Right"');
  await expect(fifth).toHaveText("Right");
  await expect(told).toHaveCount(0);
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: ids[4], values: { name: "Row 5" } }],
  });
  await expect(fifth).toHaveText("Row 5");

  // Moved by someone else while it is carried, it stays in their group.
  const put = (status: string) =>
    send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: ids[5], values: { status } }],
    });
  const stateOf = (name: string) =>
    line(name).locator('[data-column="status"]');
  await carry(
    page,
    line("Row 6").getByRole("rowheader"),
    header("To do 2"),
    async () => {
      await put("In progress");
      await expect(stateOf("Row 6")).toHaveText("In progress");
    },
  );
  await expect(told).toBeVisible();
  await page.reload();
  await expect(group("In progress 1")).toBeVisible();
  await expect(group("To do 2")).toBeVisible();
  await put("Done");
  await expect(stateOf("Row 6")).toHaveText("Done");

  // Where the view sorts its rows, one changes group and takes its place there.
  await page.getByRole("link", { name: "Sorted" }).click();
  await expect(group("To do 2")).toBeVisible();
  await carry(page, line("Row 2").getByRole("rowheader"), line("Row 6"));
  await expect(group("To do 1")).toBeVisible();
  await expect
    .poll(names)
    .toEqual(["Row 3", "Fresh", "Row 1", "Row 2", "Row 4", "Row 5", "Row 6"]);

  // A gallery's cards too, by the pointer and from the keyboard.
  await page.getByRole("link", { name: "Cards" }).click();
  await expect(group("To do 1")).toBeVisible();
  await main.getByRole("button", { name: "Add a row to To do" }).click();
  const panel = page.getByRole("complementary", { name: "Row" });
  await expect(panel).toBeVisible();
  await expect(group("To do 2")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await main.getByRole("button", { name: "Move Row 4" }).focus();
  await page.keyboard.press("Enter");
  const place = main.getByRole("group", { name: "To do", exact: true });
  for (let step = 0; step < 20; step += 1) {
    if (await place.evaluate((it) => it === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(place).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(group("To do 3")).toBeVisible();
  await expect(group("Done 5")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Carried to a group of a text and never saved, it gives back no word: none
  // was typed.
  await page.getByRole("link", { name: "By notes" }).click();
  await expect(group("Dry 3")).toBeVisible();
  await page.route("**/trpc/rows.updateMany**", (route) => route.abort());
  await carry(page, line("Row 3").getByRole("rowheader"), line("Row 5"));
  await expect(
    page.getByText(/^The server could not be reached/),
  ).toBeVisible();
  await expect(group("Dry 3")).toBeVisible();
  await expect(page.getByText(/^What you typed/)).toHaveCount(0);
  await page.unrouteAll();

  // On a phone, the header of a group adds a row too.
  await page.getByRole("link", { name: "By status" }).click();
  await expect(grid).toBeVisible();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await main.getByRole("button", { name: "Add a row to To do" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
});
