import { expect, test, type Locator, type Page } from "./journey";
import { openPlan, send } from "./list-plan.ts";
import { accessibilityViolations, allSent } from "./setup.ts";

/** Where on a line a row is held: on its edges, or on its middle. */
const AT = { before: 0.1, under: 0.5, after: 0.9 };

/** Takes a line by its name and holds it over another, or over what follows. */
async function hold(
  page: Page,
  from: Locator,
  onto: Locator,
  side: keyof typeof AT,
) {
  const start = await from.boundingBox();
  const end = await onto.boundingBox();
  if (!start || !end) throw new Error("nothing to carry, or nowhere");
  const y = end.y + end.height * AT[side];
  await page.mouse.move(start.x + 80, start.y + start.height / 2);
  await page.mouse.down();
  // A drag starts once the pointer has moved, and a target takes it once it
  // has moved over it.
  await page.mouse.move(start.x + 90, start.y + 6, { steps: 4 });
  await page.mouse.move(end.x + 120, y - 2, { steps: 8 });
  await page.mouse.move(end.x + 120, y, { steps: 2 });
}

/** Keeps rows from being written, until what it gives is called. */
async function holdMoves(page: Page, writes = /\/trpc\/[^?]*rows\.move/) {
  let letGo = () => {};
  const held = new Promise<void>((done) => (letGo = done));
  await page.route(writes, async (route) => {
    await held;
    await route.continue();
  });
  return letGo;
}

// A plan is put in order where it is read: a row carried between two others,
// or under one.
test("the rows of a list are arranged by the pointer", async ({ page }) => {
  const { tree, line, panel, plan } = await openPlan(page, "Plan Mover");
  const carry = async (...held: [Locator, Locator, keyof typeof AT]) => {
    await hold(page, ...held);
    await page.mouse.up();
  };

  // On the middle of a line, it goes under it, and the field that says which
  // row each is under is filled.
  await carry(line("Fence"), line("Garden"), "under");
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "Garden", "-Fence"]);
  await expect(panel).toBeHidden();

  // On its edge, beside it: first of all.
  await carry(line("Garden"), line("House"), "before");
  const arranged = ["Garden", "-Fence", "House", "-Roof", "--Tiles"];
  await expect.poll(plan).toEqual(arranged);
  // Past a row whose own rows show, first among them.
  await carry(line("Tiles"), line("House"), "after");
  await expect
    .poll(plan)
    .toEqual(["Garden", "-Fence", "House", "-Tiles", "-Roof"]);
  await expect.poll(() => allSent(page)).toBe(true);
  await page.reload();
  await expect
    .poll(plan)
    .toEqual(["Garden", "-Fence", "House", "-Tiles", "-Roof"]);

  // A row does not go under one it holds.
  await carry(line("House"), line("Roof"), "under");
  await carry(line("House"), line("House"), "under");
  // After the list, last and under none; one step undoes both.
  const last = page.getByRole("button", { name: "Add a row", exact: true });
  await carry(line("Fence"), last.last(), "under");
  await expect
    .poll(plan)
    .toEqual(["Garden", "House", "-Tiles", "-Roof", "Fence"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(plan)
    .toEqual(["Garden", "-Fence", "House", "-Tiles", "-Roof"]);

  // Dropped on a folded row, it is seen under it.
  await line("House").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(line("Roof")).toHaveCount(0);
  const folded = tree.getByRole("treeitem", { name: "House 2 rows under it" });
  await carry(line("Fence"), folded, "under");
  await expect
    .poll(plan)
    .toEqual(["Garden", "House", "-Tiles", "-Roof", "-Fence"]);
});

// The same from the keyboard and from a line's menu, a step at a time.
test("a row of a list is moved from its menu and the keyboard", async ({
  page,
}) => {
  const { line, plan } = await openPlan(page, "Plan Stepper");
  const told = page.getByRole("status").filter({ hasText: /^(Fence|Roof)/ });
  const keys = async (arrow: string) => {
    await page.keyboard.press(`Alt+Shift+Arrow${arrow}`);
  };

  // The line keeps the keyboard wherever it goes, and each step is told.
  await line("Fence").focus();
  await keys("Up");
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "Fence", "Garden"]);
  await expect(line("Fence")).toBeFocused();
  await expect(told).toHaveText("Fence: 2 of 3");
  await keys("Right");
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "-Fence", "Garden"]);
  await expect(told).toHaveText("Fence: under “House”");
  await expect(line("Fence")).toBeFocused();
  // Nothing after it there: the step down is none.
  await keys("Down");
  await keys("Up");
  await expect
    .poll(plan)
    .toEqual(["House", "-Fence", "-Roof", "--Tiles", "Garden"]);
  await keys("Left");
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "Fence", "Garden"]);
  await expect(told).toHaveText("Fence: under no other row");
  // Steps asked faster than they are saved are all taken, one after the other.
  await keys("Down");
  await keys("Up");
  await keys("Up");
  await keys("Right");
  await keys("Left");
  await expect(line("Fence")).toBeFocused();
  const first = ["Fence", "House", "-Roof", "--Tiles", "Garden"];
  await expect.poll(plan).toEqual(first);
  await expect.poll(() => allSent(page)).toBe(true);
  await page.reload();
  await expect.poll(plan).toEqual(first);

  // From the menu: only the steps the row may take.
  const menu = page.getByRole("menu");
  const actions = page.getByRole("button", { name: "Actions for Roof" });
  await line("Roof").hover();
  await actions.click();
  const ways = menu.getByRole("menuitem", { name: /^Move / });
  await expect(ways).toHaveText(["Move out of “House”"]);
  expect(await accessibilityViolations(page)).toEqual([]);
  await ways.click();
  await expect
    .poll(plan)
    .toEqual(["Fence", "House", "Roof", "-Tiles", "Garden"]);
  await actions.click();
  await expect(ways).toHaveText(["Move up", "Move down", "Move under “House”"]);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  // Put beside one whose own row the view leaves out, it goes under that row
  // too, as where the view shows it.
  const viewId = page.url().split("/").at(-1);
  await send(page, "catalog.updateView", {
    viewId,
    config: {
      filter: {
        conjunction: "and",
        conditions: [{ column: "name", op: "is_not", value: "Roof" }],
      },
    },
  });
  await page.reload();
  await expect.poll(plan).toEqual(["Fence", "House", "Tiles", "Garden"]);
  await hold(page, line("Garden"), line("Tiles"), "before");
  await page.mouse.up();
  await expect.poll(plan).toEqual(["Fence", "House", "Garden", "Tiles"]);
  await expect.poll(() => allSent(page)).toBe(true);
  await send(page, "catalog.updateView", { viewId, config: {} });
  await page.reload();
  await expect
    .poll(plan)
    .toEqual(["Fence", "House", "Roof", "-Garden", "-Tiles"]);
  await line("Garden").focus();
  await keys("Left");
  await expect
    .poll(plan)
    .toEqual(["Fence", "House", "Roof", "-Tiles", "Garden"]);
  await expect.poll(() => allSent(page)).toBe(true);

  // Where the view sorts, the sort places the rows: they are put under one
  // another, and no higher or lower.
  await send(page, "catalog.updateView", {
    viewId,
    config: { sort: [{ column: "name", direction: "asc" }] },
  });
  await page.reload();
  await expect
    .poll(plan)
    .toEqual(["Fence", "Garden", "House", "Roof", "-Tiles"]);
  await line("House").hover();
  await page.getByRole("button", { name: "Actions for House" }).click();
  await expect(ways).toHaveText(["Move under “Garden”"]);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await hold(page, line("House"), line("Fence"), "before");
  await page.mouse.up();
  await expect
    .poll(plan)
    .toEqual(["Fence", "-House", "Garden", "Roof", "-Tiles"]);

  // On a phone's width nothing goes off the screen.
  await page.setViewportSize({ width: 320, height: 640 });
  await line("Tiles").hover();
  await expect(
    page.getByRole("button", { name: "Actions for Tiles" }),
  ).toBeInViewport({ ratio: 1 });
});

// A move is saved behind the person: what they do meanwhile stays theirs, and
// one that cannot be is not told as done.
test("a list goes on while a row is being moved", async ({ page }) => {
  const { line, plan, title, tree } = await openPlan(page, "Plan Reader");
  const told = page.getByRole("status").filter({ hasText: /^Fence/ });
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  const start = ["House", "-Roof", "--Tiles", "Garden", "Fence"];
  const up = ["House", "-Roof", "--Tiles", "Fence", "Garden"];
  // Last already: nothing is written, and there is nothing to undo.
  const last = page.getByRole("button", { name: "Add a row", exact: true });
  await hold(page, line("Fence"), last.last(), "under");
  await page.mouse.up();
  await expect.poll(plan).toEqual(start);

  // The keyboard gone to another line stays there once the move is saved.
  let letGo = await holdMoves(page);
  await line("Fence").focus();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect.poll(plan).toEqual(up);
  await expect(line("Fence")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(line("Garden")).toBeFocused();
  await expect(told).toHaveCount(0);
  letGo();
  await expect(told).toHaveText("Fence: 2 of 3");
  await expect(line("Garden")).toBeFocused();
  // One step to undo, the only one there is.
  await expect.poll(() => allSent(page)).toBe(true);
  await undo.click();
  await expect.poll(plan).toEqual(start);
  await expect(undo).toBeDisabled();

  // So does the title of a row being added.
  await page.unrouteAll();
  letGo = await holdMoves(page);
  await line("Fence").focus();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect.poll(plan).toEqual(up);
  await last.last().click();
  await expect(title).toBeFocused();
  await page.keyboard.type("Ga");
  letGo();
  await expect.poll(() => allSent(page)).toBe(true);
  await page.keyboard.type("te");
  await expect(title).toHaveValue("Gate");
  await page.keyboard.press("Escape");
  await expect(title).toHaveCount(0);
  await page.unrouteAll();

  // Its roof out of the view, the house still does not go under its tiles.
  const viewId = page.url().split("/").at(-1);
  await send(page, "catalog.updateView", {
    viewId,
    config: {
      filter: {
        conjunction: "and",
        conditions: [{ column: "name", op: "is_not", value: "Roof" }],
      },
    },
  });
  await page.reload();
  const filtered = ["House", "Tiles", "Fence", "Garden"];
  await expect.poll(plan).toEqual(filtered);
  await hold(page, line("House"), line("Tiles"), "under");
  await page.mouse.up();
  await expect(
    page.getByText("Not moved: “Tiles” is itself under “House”"),
  ).toBeVisible();
  await expect.poll(plan).toEqual(filtered);
  await expect(undo).toBeDisabled();
  await hold(page, line("Tiles"), line("Garden"), "under");
  await page.mouse.up();
  await expect.poll(plan).toEqual(["House", "Fence", "Garden", "-Tiles"]);
  await expect(tree.getByRole("treeitem")).toHaveCount(4);
});

// What was done last is taken back, saved already or not; and a row that
// someone else has moved meanwhile stays under the one they put it under.
test("Undo takes back the last row moved or typed in a list while it is still being saved", async ({
  page,
}) => {
  const { tableId, line, under, title, plan } = await openPlan(
    page,
    "Plan Undoer",
  );
  const writes = /\/trpc\/[^?]*rows\.(updateMany|move|insertMany)/;
  const carry = async (...held: [Locator, Locator, keyof typeof AT]) => {
    await hold(page, ...held);
    await page.mouse.up();
  };
  let letGo = await holdMoves(page, writes);
  await carry(line("Garden"), line("House"), "under");
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "-Garden", "Fence"]);
  await carry(line("Fence"), line("House"), "under");
  const both = ["House", "-Roof", "--Tiles", "-Garden", "-Fence"];
  await expect.poll(plan).toEqual(both);
  await page.keyboard.press("ControlOrMeta+z");
  letGo();
  const first = ["House", "-Roof", "--Tiles", "-Garden", "Fence"];
  await expect.poll(plan).toEqual(first);
  await expect.poll(() => allSent(page)).toBe(true);
  await page.unrouteAll();

  letGo = await holdMoves(page, writes);
  await line("House").hover();
  await under("House").click();
  await expect(title).toBeFocused();
  for (const name of ["Walls", "Doors"]) {
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
  }
  await page.keyboard.press("Escape");
  await expect.poll(plan).toContain("-Doors");
  await page.keyboard.press("ControlOrMeta+z");
  letGo();
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "-Garden", "-Walls", "Fence"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(plan).toEqual(first);
  await expect.poll(() => allSent(page)).toBe(true);
  await page.unrouteAll();

  // Put under the wrong row, taken back and put under another, all before the
  // first is saved: it ends under the last one, and nobody else is spoken of.
  const told = page.getByText(
    /^Someone changed this value while you were changing it/,
  );
  letGo = await holdMoves(page, writes);
  await carry(line("Fence"), line("House"), "under");
  await expect.poll(plan).toContain("-Fence");
  await page.keyboard.press("ControlOrMeta+z");
  await carry(line("Fence"), line("Garden"), "under");
  letGo();
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "-Garden", "--Fence"]);
  await expect.poll(() => allSent(page)).toBe(true);
  await expect(told).toHaveCount(0);
  await page.unrouteAll();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(plan).toEqual(first);
  // Undone to its end: it may still move a row taken before.
  await expect(
    page.getByRole("button", { name: "Redo", exact: true }),
  ).toBeEnabled();

  const asked = encodeURIComponent(JSON.stringify({ tableId, limit: 10 }));
  const read = await page.request.get(`/trpc/rows.read?input=${asked}`);
  const { result } = (await read.json()) as {
    result: { data: { rows: Array<{ id: string; name: string }> } };
  };
  const idOf = (name: string) =>
    result.data.rows.find((row) => row.name === name)?.id;
  await hold(page, line("Fence"), line("House"), "under");
  await send(page, "rows.setLinks", {
    tableId,
    rowId: idOf("Fence"),
    column: "parent",
    targetIds: [idOf("Garden")],
  });
  const theirs = ["House", "-Roof", "--Tiles", "-Garden", "--Fence"];
  await expect.poll(plan).toEqual(theirs);
  await page.mouse.up();
  await expect(told).toBeVisible();
  await expect.poll(() => allSent(page)).toBe(true);
  await expect.poll(plan).toEqual(theirs);
});

// Its rows are read again once the move is saved: a list longer than the
// screen stays where the person has gone meanwhile.
test("a list is left where it was scrolled to while a row is moved", async ({
  page,
}) => {
  const { line, tree, under, tableId } = await openPlan(page, "Plan Roamer");
  const names = Array.from({ length: 60 }, (_, at) => ({
    name: `Plank ${String(at + 1).padStart(2, "0")}`,
  }));
  await send(page, "rows.insertMany", { tableId, rows: names });
  await page.reload();
  const told = page.getByRole("status").filter({ hasText: /^Fence/ });

  // Gone to a button of the line itself, the keyboard stays on it.
  let letGo = await holdMoves(page);
  await line("Fence").focus();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect(line("Fence")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(under("Fence")).toBeFocused();
  letGo();
  await expect(told).toHaveText("Fence: 2 of 63");
  await expect.poll(() => allSent(page)).toBe(true);
  await expect(under("Fence")).toBeFocused();

  // The end of the list looked at meanwhile stays on the screen.
  await page.unrouteAll();
  letGo = await holdMoves(page);
  await line("Fence").focus();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect(line("Fence")).toBeFocused();
  await tree.hover();
  // Its lines are measured as they come: one turn of the wheel may end short.
  await expect(async () => {
    await page.mouse.wheel(0, 5000);
    await expect(line("Plank 60")).toBeInViewport({ timeout: 500 });
  }).toPass();
  letGo();
  await expect(told).toHaveText("Fence: 1 of 63");
  await expect.poll(() => allSent(page)).toBe(true);
  await expect(line("Plank 60")).toBeInViewport();
});
