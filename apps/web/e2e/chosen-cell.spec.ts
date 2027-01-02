import type { Browser, BrowserContext } from "@playwright/test";
import { expect, test, type Locator, type Page } from "./journey";
import {
  accessibilityViolations,
  allSent,
  answered,
  signUpWithTable,
  watchPolicy,
} from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send<Answer = unknown>(
  page: Pick<Page, "request">,
  path: string,
  data: unknown,
): Promise<Answer> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: Answer } }).result.data;
}

const tableOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

const cells = (page: Page, column: string) =>
  page.locator(`[role="gridcell"][data-column="${column}"]`);

const chosen = (page: Page) =>
  page.locator('[role="gridcell"][aria-selected="true"]');

/** What each row holds in a field, by the row's name. */
async function held(page: Page, tableId: string, field: string) {
  const input = encodeURIComponent(
    JSON.stringify({ tableId, offset: 0, limit: 100, timeZone: "UTC" }),
  );
  const response = await page.request.get(`/trpc/rows.read?input=${input}`);
  expect(response.ok(), await response.text()).toBe(true);
  const body = (await response.json()) as {
    result: { data: { rows: Array<Record<string, unknown>> } };
  };
  return Object.fromEntries(
    body.result.data.rows.map((row) => [String(row.name), row[field] ?? null]),
  );
}

/** The same account at work elsewhere, in a browser of its own. */
async function elsewhere(
  page: Page,
  browser: Browser,
  baseURL: string | undefined,
): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: baseURL ?? "",
    ignoreHTTPSErrors: true,
    storageState: await page.context().storageState(),
  });
}

/** A table whose rows bear these names, each with its own in its notes. */
async function openRows(
  page: Page,
  person: string,
  names: readonly string[],
  fields: ReadonlyArray<Record<string, unknown>> = [],
  values: (name: string) => Record<string, unknown> = () => ({}),
) {
  await signUpWithTable(page, person);
  const tableId = tableOf(page);
  for (const field of fields)
    await send(page, "catalog.addColumn", { tableId, ...field });
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: names.map((name) => ({ name, notes: name, ...values(name) })),
  });
  await page.reload();
  await expect(cells(page, "name")).toHaveText([...names]);
  const idOf = (name: string) => ids[names.indexOf(name)] ?? "";
  return { tableId, idOf };
}

/** Presses on one element, goes over another, and lets go there. */
async function drag(page: Page, from: Locator, onto: Locator): Promise<void> {
  const start = await from.boundingBox();
  const end = await onto.boundingBox();
  if (!start || !end) throw new Error("nothing to drag, or nowhere");
  await page.mouse.move(start.x + 12, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + 16, start.y + start.height / 2 + 4, {
    steps: 3,
  });
  await page.mouse.move(end.x + 12, end.y + end.height / 2, { steps: 8 });
  await page.mouse.up();
}

const NAMES = ["Ash", "Birch", "Cedar", "Dogwood", "Elm", "Fir"];

// What one types, empties or pastes goes to the row one chose, whoever adds
// or removes rows meanwhile.
test("a cell chosen stays on its row as another person changes the rows", async ({
  page,
  browser,
  baseURL,
}) => {
  const { tableId, idOf } = await openRows(page, "Row Chooser", NAMES);
  const other = await elsewhere(page, browser, baseURL);
  const names = cells(page, "name");
  const notes = cells(page, "notes");
  const grid = page.getByRole("grid");

  // Chosen, not opened: a row above goes, and the frame goes with its row.
  await notes.nth(3).click();
  await expect(chosen(page)).toHaveAccessibleName("Notes: Dogwood");
  await send(other, "rows.deleteMany", { tableId, rowIds: [idOf("Ash")] });
  await expect(names).toHaveCount(5);
  await expect(chosen(page)).toHaveCount(1);
  await expect(chosen(page)).toHaveAccessibleName("Notes: Dogwood");
  const typed = answered(page, "rows.updateMany");
  await page.keyboard.type("typed");
  await page.keyboard.press("ControlOrMeta+Enter");
  await typed;
  expect(await held(page, tableId, "notes")).toEqual({
    Birch: "Birch",
    Cedar: "Cedar",
    Dogwood: "typed",
    Elm: "Elm",
    Fir: "Fir",
  });

  // One comes above: what is emptied, then opened, is the row chosen.
  await notes.nth(3).click();
  await expect(chosen(page)).toHaveAccessibleName("Notes: Elm");
  await send(other, "rows.insert", {
    tableId,
    values: { name: "Alder", notes: "Alder" },
    place: { before: idOf("Birch") },
  });
  await expect(names.first()).toHaveText("Alder");
  await expect(chosen(page)).toHaveAccessibleName("Notes: Elm");
  const emptied = answered(page, "rows.updateMany");
  await page.keyboard.press("Delete");
  await emptied;
  expect(await held(page, tableId, "notes")).toEqual({
    Alder: "Alder",
    Birch: "Birch",
    Cedar: "Cedar",
    Dogwood: "typed",
    Elm: null,
    Fir: "Fir",
  });
  await page.keyboard.press("Space");
  const panel = page.getByRole("complementary", { name: "Row details" });
  await expect(panel.getByRole("heading", { name: "Elm" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(grid).toBeFocused();

  // Copied from one row, and pasted on another that moves in between.
  await notes.nth(1).click();
  await page.keyboard.press("ControlOrMeta+c");
  await expect(page.getByText("1 cell copied")).toBeVisible();
  await notes.nth(4).click();
  await send(other, "rows.deleteMany", { tableId, rowIds: [idOf("Birch")] });
  await expect(names).toHaveCount(5);
  await expect(chosen(page)).toHaveAccessibleName("Notes: ");
  const pasted = answered(page, "rows.updateMany");
  await page.keyboard.press("ControlOrMeta+v");
  await pasted;
  expect(await held(page, tableId, "notes")).toEqual({
    Alder: "Alder",
    Cedar: "Cedar",
    Dogwood: "typed",
    Elm: "Birch",
    Fir: "Fir",
  });

  // The row itself goes: nothing is chosen, a screen reader is told, and no
  // key writes to the row that came in its place.
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("rows.updateMany")) writes.push(request.url());
  });
  await send(other, "rows.deleteMany", { tableId, rowIds: [idOf("Elm")] });
  await expect(names).toHaveCount(4);
  await expect(chosen(page)).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "no cell is selected" }),
  ).toHaveCount(1);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.type("lost");
  await page.keyboard.press("Delete");
  await page.keyboard.press("ControlOrMeta+v");
  await expect(page.getByRole("textbox", { name: "Notes" })).toHaveCount(0);
  // The arrows go on from where it was, not from the first row.
  await page.keyboard.press("ArrowDown");
  await expect(chosen(page)).toHaveAccessibleName("Notes: Fir");
  expect(writes).toEqual([]);
  // Brought back, it is not chosen in the place of another.
  await send(other, "rows.restore", { tableId, rowIds: [idOf("Elm")] });
  await expect(names).toHaveCount(5);
  await expect(chosen(page)).toHaveCount(1);
  await expect(chosen(page)).toHaveAccessibleName("Notes: Fir");
  await other.close();
});

// Its own change, or another's, takes a row out of the view while the next of
// its fields is typed.
test("an edit whose row leaves the view ends on no other row", async ({
  page,
  browser,
  baseURL,
}) => {
  const { tableId, idOf } = await openRows(
    page,
    "Filter Leaver",
    NAMES,
    ["team", "extra", "last"].map((name) => ({
      name,
      label: name,
      fieldType: "text",
    })),
    () => ({ team: "todo" }),
  );
  await send(page, "catalog.updateView", {
    viewId: page.url().split("/").at(-1),
    config: {
      filter: {
        conjunction: "and",
        conditions: [{ column: "team", op: "is", value: "todo" }],
      },
    },
  });
  await page.reload();
  const names = cells(page, "name");
  await expect(names).toHaveText(NAMES);
  const other = await elsewhere(page, browser, baseURL);
  const extra = page.getByRole("textbox", { name: "extra" });
  const wrote: unknown[] = [];
  page.on("request", (request) => {
    if (!request.url().includes("rows.updateMany")) return;
    const { updates } = request.postDataJSON() as {
      updates: Array<{ rowId: string; values: unknown }>;
    };
    wrote.push(...updates.map(({ rowId, values }) => [rowId, values]));
  });

  const left = ["Birch", "Cedar", "Dogwood"];
  for (const [index, key] of ["Tab", "Shift+Tab", "Enter"].entries()) {
    const name = left[index] ?? "";
    await cells(page, "team").nth(1).dblclick();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("done");
    const saved = answered(page, "rows.updateMany");
    await page.keyboard.press("Tab");
    await page.keyboard.type(`of ${name}`);
    await saved;
    // The view is read again, and the row edited is no longer of it.
    await send(other, "rows.insert", {
      tableId,
      values: { name: `After ${name}`, team: "todo" },
    });
    await expect(names.filter({ hasText: `After ${name}` })).toHaveCount(1);
    await expect(chosen(page)).toHaveCount(0);
    await expect(extra).toHaveValue(`of ${name}`);
    await page.keyboard.press(key);
    await expect(extra).toHaveCount(0);
    await expect(names.nth(1)).not.toHaveText(name);
    await page.keyboard.type("next");
    await page.keyboard.press("Enter");
    // The arrows go on from there, in the field one was in.
    await page.keyboard.press("ArrowDown");
    await expect(chosen(page)).toHaveCount(1);
    await expect(cells(page, "extra").nth(1)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  }
  await expect.poll(() => allSent(page)).toBe(true);
  expect(wrote).toEqual(
    left.flatMap((name) => [
      [idOf(name), { team: "done" }],
      [idOf(name), { extra: `of ${name}` }],
    ]),
  );
  await other.close();
});

// Changed, they stay in sight until the view is read anew, and are then gone:
// taken back, they are of it again.
test("an undo brings back the rows a change had taken out of the view", async ({
  page,
  browser,
  baseURL,
}) => {
  const { tableId } = await openRows(
    page,
    "Filter Undoer",
    NAMES,
    [{ name: "team", label: "Team", fieldType: "text" }],
    () => ({ team: "todo" }),
  );
  const filter = {
    conjunction: "and",
    conditions: [{ column: "team", op: "is", value: "todo" }],
  };
  const names = cells(page, "name");
  const other = await elsewhere(page, browser, baseURL);
  const grouped = { groupBy: [{ column: "status", direction: "asc" }] };
  for (const [config, added] of [
    [{ filter }, "Yew"],
    [{ filter, ...grouped }, "Zelkova"],
  ] as const) {
    await send(page, "catalog.updateView", {
      viewId: page.url().split("/").at(-1),
      config,
    });
    await page.reload();
    const shown = added === "Yew" ? NAMES : [...NAMES, "Yew"];
    await expect(names).toHaveText(shown);
    await cells(page, "team").nth(1).click();
    await page.keyboard.press("Shift+ArrowDown");
    await expect(chosen(page)).toHaveCount(2);
    const emptied = answered(page, "rows.updateMany");
    await page.keyboard.press("Delete");
    await emptied;
    await send(other, "rows.insert", {
      tableId,
      values: { name: added, team: "todo" },
    });
    const left = shown.filter((name) => name !== "Birch" && name !== "Cedar");
    await expect(names).toHaveText([...left, added]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(names).toHaveText([...shown, added]);
    // And are the ones chosen still.
    await expect(chosen(page)).toHaveCount(2);
    await expect(cells(page, "team").nth(1)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  }
  await other.close();
});

// A cell that went with its row may be far from what is shown.
test("what is typed in a cell chosen out of sight is all written there", async ({
  page,
  browser,
  baseURL,
}) => {
  const { tableId, idOf } = await openRows(
    page,
    "Blind Typer",
    NAMES,
    [
      { name: "extra", label: "Extra", fieldType: "text" },
      { name: "paid", label: "Paid", fieldType: "boolean" },
    ],
    (name) => ({ extra: name }),
  );
  const names = cells(page, "name");
  const editor = page.getByRole("textbox", { name: "Extra" });
  /** Types a word at speed: all of it is in the editor, which is in sight. */
  const write = async (text: string, opens?: string) => {
    await expect(chosen(page)).toHaveCount(0);
    if (opens) await page.keyboard.press(opens);
    await page.keyboard.type(text);
    await expect(editor).toHaveValue(text);
    await expect(editor).toBeInViewport({ ratio: 1 });
    const saved = answered(page, "rows.updateMany");
    await page.keyboard.press("Enter");
    await saved;
    await expect(editor).toHaveCount(0);
  };

  await cells(page, "extra").nth(2).click();
  const other = await elsewhere(page, browser, baseURL);
  await send(other, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 60 }, (_, index) => ({
      name: `Tree ${String(index + 1)}`,
      extra: "kept",
    })),
    place: { before: idOf("Ash") },
  });
  await expect(names.first()).toHaveText("Tree 1");
  await write("come from above");
  await expect(chosen(page)).toHaveAccessibleName("Extra: Dogwood");

  await chosen(page).hover();
  await page.mouse.wheel(0, -9000);
  await expect(names.first()).toHaveText("Tree 1");
  await write("gone by the wheel", "F2");
  await expect(chosen(page)).toHaveAccessibleName("Extra: Elm");

  // A box ticked there comes in sight too.
  await cells(page, "paid")
    .last()
    .click({ position: { x: 90, y: 16 } });
  await expect(chosen(page)).toHaveCount(1);
  await chosen(page).hover();
  await page.mouse.wheel(0, -9000);
  await expect(chosen(page)).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(chosen(page)).toBeInViewport({ ratio: 1 });
  await expect(chosen(page).getByRole("checkbox")).toBeChecked();
  const extras = await held(page, tableId, "extra");
  expect(
    Object.fromEntries(
      Object.entries(extras).filter(([, value]) => value !== "kept"),
    ),
  ).toEqual({
    Ash: "Ash",
    Birch: "Birch",
    Cedar: "come from above",
    Dogwood: "gone by the wheel",
    Elm: "Elm",
    Fir: "Fir",
  });
  await other.close();
});

test("a range goes with its rows, and never takes one that comes among them", async ({
  page,
  browser,
  baseURL,
}) => {
  const { tableId, idOf } = await openRows(page, "Range Keeper", NAMES);
  const other = await elsewhere(page, browser, baseURL);
  const names = cells(page, "name");
  const notes = cells(page, "notes");

  await notes.nth(2).click();
  await notes.nth(4).click({ modifiers: ["Shift"] });
  await expect(chosen(page)).toHaveText(["Cedar", "Dogwood", "Elm"]);
  await send(other, "rows.deleteMany", { tableId, rowIds: [idOf("Ash")] });
  await expect(names).toHaveCount(5);
  await expect(chosen(page)).toHaveText(["Cedar", "Dogwood", "Elm"]);
  // One of them goes, as the menu is open on them: the others are still the
  // range, and the menu says how many it acts on.
  await notes.nth(2).click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Delete 3 rows" }),
  ).toBeVisible();
  await send(other, "rows.deleteMany", { tableId, rowIds: [idOf("Dogwood")] });
  await expect(
    page.getByRole("menuitem", { name: "Delete 2 rows" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(names).toHaveCount(4);
  await expect(chosen(page)).toHaveText(["Cedar", "Elm"]);

  // One comes between two: the cell one was on is all that is left.
  await send(other, "rows.insert", {
    tableId,
    values: { name: "Yew", notes: "Yew" },
    place: { after: idOf("Cedar") },
  });
  await expect(names).toHaveText(["Birch", "Cedar", "Yew", "Elm", "Fir"]);
  await expect(chosen(page)).toHaveText(["Elm"]);
  await expect(
    page.getByRole("status").filter({ hasText: "one cell is left selected" }),
  ).toHaveCount(1);
  const emptied = answered(page, "rows.updateMany");
  await page.keyboard.press("Delete");
  await emptied;
  expect(await held(page, tableId, "notes")).toEqual({
    Birch: "Birch",
    Cedar: "Cedar",
    Yew: "Yew",
    Elm: null,
    Fir: "Fir",
  });

  // Every cell taken, then a row added at the end: it is not one of them.
  await page.keyboard.press("ControlOrMeta+a");
  await send(other, "rows.insert", {
    tableId,
    values: { name: "Zelkova", notes: "Zelkova" },
  });
  await expect(names).toHaveCount(6);
  await expect(cells(page, "name").nth(4)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(cells(page, "name").nth(5)).toHaveAttribute(
    "aria-selected",
    "false",
  );

  // A fill under way as the rows move writes nothing.
  await notes.nth(1).click();
  const corner = await notes.nth(1).locator(".cursor-ns-resize").boundingBox();
  const under = await notes.nth(3).boundingBox();
  if (!corner || !under) throw new Error("no corner to drag");
  await page.mouse.move(corner.x + 4, corner.y + 4);
  await page.mouse.down();
  await page.mouse.move(under.x + 20, under.y + 10, { steps: 6 });
  await expect(notes.nth(3)).toHaveClass(/bg-selection/);
  await send(other, "rows.deleteMany", { tableId, rowIds: [idOf("Birch")] });
  await expect(names).toHaveCount(5);
  const before = await held(page, tableId, "notes");
  await page.mouse.up();
  await expect(chosen(page)).toHaveText(["Cedar"]);
  // Another write, sent after: it is the only one.
  const last = answered(page, "rows.updateMany");
  await notes.nth(4).click();
  await page.keyboard.press("Delete");
  await last;
  expect(await held(page, tableId, "notes")).toEqual({
    ...before,
    Zelkova: null,
  });
  await other.close();
});

// Its dialog is open while others work.
test("a series goes on from the rows it was asked of, or not at all", async ({
  page,
  browser,
  baseURL,
}) => {
  const from: Record<string, string> = { Ash: "10", Birch: "20", Cedar: "30" };
  const { tableId, idOf } = await openRows(
    page,
    "Series Goer",
    NAMES,
    [{ name: "qty", label: "Qty", fieldType: "number" }],
    (name) => ({ qty: name in from ? Number(from[name]) : null }),
  );
  const other = await elsewhere(page, browser, baseURL);
  const names = cells(page, "name");
  const refused = page.getByText("The rows changed meanwhile.");
  const add = (name: string, place: Record<string, string>) =>
    send(other, "rows.insert", { tableId, values: { name, qty: 7 }, place });
  /** Asks for two rows more under three, as someone else does something. */
  const goOn = async (first: number, meanwhile: () => Promise<unknown>) => {
    // What was said of the one before has gone.
    await expect(refused).toHaveCount(0);
    await cells(page, "qty").nth(first).click();
    await cells(page, "qty")
      .nth(first + 2)
      .click({ modifiers: ["Shift"] });
    await cells(page, "qty").nth(first).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Continue the series…" }).click();
    const dialog = page.getByRole("dialog", { name: "Continue the series" });
    await dialog.getByLabel("Rows to fill below").fill("2");
    await meanwhile();
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
  };

  // All three go down together: they are those it goes on from.
  await goOn(0, async () => {
    await add("First", { before: idOf("Ash") });
    await expect(names).toHaveCount(7);
  });
  await expect
    .poll(() => held(page, tableId, "qty"))
    .toEqual({ ...from, First: "7", Dogwood: "40", Elm: "50", Fir: null });

  // One comes among them, then the one the keyboard is on goes, then one of
  // the two it was to fill.
  await goOn(1, async () => {
    await add("Second", { after: idOf("Ash") });
    await expect(names).toHaveCount(8);
  });
  await expect(refused).toBeVisible();
  const goes = (name: string) =>
    send(other, "rows.deleteMany", { tableId, rowIds: [idOf(name)] });
  await goOn(3, async () => {
    await goes("Dogwood");
    await expect(names).toHaveCount(7);
  });
  await expect(refused).toBeVisible();
  await goOn(2, async () => {
    await goes("Fir");
    await expect(names).toHaveCount(6);
  });
  await expect(refused).toBeVisible();
  await expect.poll(() => allSent(page)).toBe(true);
  const left = { ...from, First: "7", Second: "7", Elm: "50" };
  expect(await held(page, tableId, "qty")).toEqual(left);
  await other.close();
});

// So is its dialog, which names the cells it was asked of.
test("a replacement looks in the cells it was asked of, or not at all", async ({
  page,
  browser,
  baseURL,
}) => {
  const { tableId, idOf } = await openRows(
    page,
    "Word Changer",
    NAMES,
    [],
    () => ({ notes: "old" }),
  );
  const other = await elsewhere(page, browser, baseURL);
  const names = cells(page, "name");
  const notes = cells(page, "notes");
  const dialog = page.getByRole("dialog", { name: "Find and replace" });
  const find = dialog.getByLabel("Find", { exact: true });
  const moved = dialog.getByText("The rows changed meanwhile");
  const writes = dialog.getByRole("button", { name: /^Replace in/ });
  const add = (name: string, place: Record<string, string>) =>
    send<{ id: string }>(other, "rows.insert", {
      tableId,
      values: { name, notes: "old" },
      place,
    });

  await notes.nth(1).click();
  await notes.nth(4).click({ modifiers: ["Shift"] });
  await page.keyboard.press("ControlOrMeta+Shift+h");
  await expect(dialog.getByLabel("Look in")).toHaveValue("selected");
  await expect(dialog.getByText("The 4 cells selected")).toHaveCount(1);
  await find.fill("old");
  await dialog.getByLabel("Replace with").fill("new");

  // One comes among them: they are no longer side by side, and it says so.
  const among = await add("Among", { after: idOf("Birch") });
  await expect(names).toHaveCount(7);
  await page.keyboard.press("Enter");
  await expect(moved).toBeVisible();
  await expect(writes).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await dialog.getByLabel("Look in").selectOption("every");
  await dialog.getByRole("button", { name: "Find", exact: true }).click();
  await expect(writes).toHaveText("Replace in 7 cells");

  // It goes, and one comes above: all four are there, one place down.
  await send(other, "rows.deleteMany", { tableId, rowIds: [among.id] });
  await add("First", { before: idOf("Ash") });
  await expect(names).toHaveText(["First", ...NAMES]);
  await dialog.getByLabel("Look in").selectOption("selected");
  await dialog.getByRole("button", { name: "Find", exact: true }).click();
  await expect(writes).toHaveText("Replace in 4 cells");

  // The one the keyboard was on goes: three are not the four it names.
  await send(other, "rows.deleteMany", { tableId, rowIds: [idOf("Elm")] });
  await expect(names).toHaveCount(6);
  await find.fill("ol");
  await page.keyboard.press("Enter");
  await expect(moved).toBeVisible();
  await expect(writes).toHaveCount(0);
  await send(other, "rows.restore", { tableId, rowIds: [idOf("Elm")] });
  await expect(names).toHaveCount(7);
  await find.fill("old");
  await page.keyboard.press("Enter");
  await expect(writes).toHaveText("Replace in 4 cells");
  await writes.click();
  await expect(page.getByText("Replaced in 4 cells")).toBeVisible();
  expect(await held(page, tableId, "notes")).toEqual({
    First: "old",
    Ash: "old",
    Birch: "new",
    Cedar: "new",
    Dogwood: "new",
    Elm: "new",
    Fir: "old",
  });
  await other.close();
});

// The rows not read yet are known by their places alone.
test("every cell of a long table is let go of once a row comes among them", async ({
  page,
  browser,
  baseURL,
}) => {
  await signUpWithTable(page, "Long Chooser");
  const tableId = tableOf(page);
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 350 }, (_, index) => ({
      name: `Row ${String(index + 1)}`,
      notes: "kept",
    })),
  });
  await page.reload();
  const names = cells(page, "name");
  await expect(names.first()).toHaveText("Row 1");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("rows.updateMany")) writes.push(request.url());
  });
  await cells(page, "notes").first().click();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(
    page.getByRole("status", { name: "Selection statistics" }),
  ).toContainText("rows read of 350");
  const other = await elsewhere(page, browser, baseURL);
  await send(other, "rows.insert", {
    tableId,
    values: { name: "First", notes: "kept" },
    place: { before: ids[0] },
  });
  await expect(chosen(page)).toHaveCount(0);
  await page.keyboard.press("Delete");
  await expect(
    page.getByRole("status").filter({ hasText: "no cell is selected" }),
  ).toHaveCount(1);
  expect(writes).toEqual([]);

  // Chosen again, and emptied as another row comes while they are read:
  // those now at their places are not all of them, and none is emptied.
  await page.reload();
  await cells(page, "notes").first().click();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(
    page.getByRole("status", { name: "Selection statistics" }),
  ).toContainText("rows read of 351");
  let letThrough: () => void = () => undefined;
  const added = new Promise<void>((resolve) => {
    letThrough = resolve;
  });
  await page.route(/\/trpc\/[^?]*rows\.read/, async (route) => {
    await added;
    await route.continue();
  });
  const asked = page.waitForRequest(/\/trpc\/[^?]*rows\.read/);
  await page.keyboard.press("Delete");
  await asked;
  await send(other, "rows.insert", {
    tableId,
    values: { name: "Before the first", notes: "kept" },
    place: { before: ids[0] },
  });
  letThrough();
  await expect(
    page.getByText("Could not load the rows selected"),
  ).toBeVisible();
  expect(writes).toEqual([]);
  await other.close();
});

test("a cell chosen goes with its row through a sort and the groups, and with its field", async ({
  page,
}) => {
  await openRows(page, "Order Follower", ["Cedar", "Ash", "Birch"]);
  const grid = page.getByRole("grid");
  const names = cells(page, "name");
  const notes = cells(page, "notes");
  const pick = async (field: string, entry: string) => {
    await page.getByRole("button", { name: `${field} field menu` }).click();
    await page.getByRole("menuitem", { name: entry, exact: true }).click();
  };
  await notes.first().click();
  await pick("Name", "Sort A → Z");
  await expect(names).toHaveText(["Ash", "Birch", "Cedar"]);
  await expect(chosen(page)).toHaveAccessibleName("Notes: Cedar");
  await pick("Notes", "Move right");
  await expect(
    page.getByRole("columnheader", { name: /^Notes/ }),
  ).toHaveAttribute("aria-colindex", "4");
  await expect(chosen(page)).toHaveAccessibleName("Notes: Cedar");

  // Two rows, then the other way round: they are the same two.
  await notes.first().click();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(chosen(page)).toHaveText(["Ash", "Birch"]);
  await pick("Name", "Sort Z → A");
  await expect(names).toHaveText(["Cedar", "Birch", "Ash"]);
  await expect(chosen(page)).toHaveText(["Birch", "Ash"]);

  // A cell of the field that is hidden, then the fold of a group.
  await cells(page, "status").first().click();
  await expect(chosen(page)).toHaveAttribute("data-column", "status");
  await pick("Status", "Hide");
  await expect(page.getByRole("columnheader", { name: /^Status/ })).toHaveCount(
    0,
  );
  await expect(chosen(page)).toHaveCount(0);
  await pick("Name", "Group by this field");
  const fold = (group: string) =>
    grid.getByRole("button", { name: new RegExp(`^${group}`) });
  await notes.filter({ hasText: "Birch" }).click();
  await fold("Ash").click();
  await expect(names).toHaveCount(2);
  await expect(chosen(page)).toHaveAccessibleName("Notes: Birch");
  await fold("Birch").click();
  await expect(names).toHaveCount(1);
  await expect(chosen(page)).toHaveCount(0);
  await fold("Birch").click();
  await expect(chosen(page)).toHaveAccessibleName("Notes: Birch");
});

/** Notes the links the page opens, whatever the browser does of them. */
async function watchLinks(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const opened: string[] = [];
    Object.assign(window, { openedLinks: opened });
    for (const press of ["click", "auxclick"]) {
      window.addEventListener(
        press,
        (event) => {
          const link =
            event.target instanceof Element && event.target.closest("a[href]");
          if (!link) return;
          // Once every listener has had its say.
          window.setTimeout(() => {
            if (!event.defaultPrevented)
              opened.push(link.getAttribute("href") ?? "");
          });
        },
        { capture: true },
      );
    }
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { openedLinks: string[] }).openedLinks,
    );
}

const LINKED = [
  { name: "mail", label: "Mail", fieldType: "email" },
  { name: "site", label: "Site", fieldType: "url" },
];
const linked = (name: string) => ({
  mail: `${name.toLowerCase()}@example.org`,
  site: `https://example.org/${name.toLowerCase()}`,
});

test("a link's cell is chosen by a click, and its link opened by the next", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await page
    .context()
    .route("https://example.org/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>there</title>" }),
    );
  await openRows(page, "Link Presser", NAMES.slice(0, 3), LINKED, linked);
  const opened = await watchLinks(page);
  const grid = page.getByRole("grid");
  const link = (name: string) => grid.getByRole("link", { name });

  // One click chooses, and the keyboard is on the sheet, not on the link.
  await link("ash@example.org").click();
  await expect(chosen(page)).toHaveAccessibleName("Mail: ash@example.org");
  await expect(grid).toBeFocused();

  // A double click edits, from a cell chosen or not, and opens nothing,
  // however slow it is, and however long its second press is held.
  const editor = page.getByRole("textbox", { name: "Mail" });
  for (const delay of [0, 0, 300]) {
    await link("birch@example.org").hover();
    await page.mouse.down({ clickCount: 1 });
    await page.mouse.up({ clickCount: 1 });
    await page.waitForTimeout(delay);
    await page.mouse.down({ clickCount: 2 });
    await page.waitForTimeout(delay);
    await page.mouse.up({ clickCount: 2 });
    await expect(editor).toHaveValue("birch@example.org");
    expect(await opened()).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
  }

  // The next click on the cell chosen opens, in a page of its own.
  const site = (name: string) => `https://example.org/${name}`;
  const opens = async (act: () => Promise<void>, address: string) => {
    const other = page.context().waitForEvent("page");
    await act();
    await expect(await other).toHaveURL(address);
    await page.bringToFront();
  };
  await link(site("ash")).click();
  await expect(chosen(page)).toHaveAccessibleName(`Site: ${site("ash")}`);
  expect(await opened()).toEqual([]);
  await opens(() => link(site("ash")).click(), site("ash"));
  // At once with Ctrl or Cmd, by the middle button, and from the keyboard.
  await opens(
    () => link(site("cedar")).click({ modifiers: ["ControlOrMeta"] }),
    site("cedar"),
  );
  await opens(
    () => link(site("birch")).click({ button: "middle" }),
    site("birch"),
  );
  await opens(async () => {
    await link(site("cedar")).focus();
    await page.keyboard.press("Enter");
  }, site("cedar"));
  expect(await accessibilityViolations(page)).toEqual([]);

  // On a phone each row is a card: its links open at once.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(grid).toHaveCount(0);
  await opens(
    () => page.getByRole("link", { name: site("birch") }).click(),
    site("birch"),
  );

  // An e-mail opens as an address does. Last, for a browser may ask then
  // which program writes it.
  await page.setViewportSize({ width: 1280, height: 720 });
  await link("cedar@example.org").click();
  await expect(chosen(page)).toHaveAccessibleName("Mail: cedar@example.org");
  await link("cedar@example.org").click();
  await expect
    .poll(async () => (await opened()).at(-1))
    .toBe("mailto:cedar@example.org");
  expect(blocked).toEqual([]);
});

// A page that opens takes the keyboard, in the middle of a word.
test("a link about to open gives way to what one does next", async ({
  page,
}) => {
  await page
    .context()
    .route("https://example.org/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>there</title>" }),
    );
  const { tableId } = await openRows(
    page,
    "Quick Typist",
    NAMES.slice(0, 4),
    LINKED,
    linked,
  );
  const opened = await watchLinks(page);
  const sites = cells(page, "site");
  const editor = page.getByRole("textbox", { name: "Site" });
  const beside = await cells(page, "name").nth(3).boundingBox();
  if (!beside) throw new Error("no cell beside");
  /** Clicks once more the link of a cell chosen, and does something at once. */
  const click = async (row: number, next?: () => Promise<void>) => {
    const link = sites.nth(row).getByRole("link");
    await link.click();
    await expect(sites.nth(row)).toHaveAttribute("aria-selected", "true");
    await link.click();
    await next?.();
    // Longer than the link waits, and begun after it.
    await page.evaluate(() => new Promise((past) => setTimeout(past, 700)));
    return opened();
  };

  const address = "https://example.org/new-address";
  const type = () => page.keyboard.type(address, { delay: 30 });
  expect(await click(0, type)).toEqual([]);
  await expect(editor).toHaveValue(address);
  const saved = answered(page, "rows.updateMany");
  await page.keyboard.press("Enter");
  await saved;
  expect(await click(1, () => page.keyboard.press("F2"))).toEqual([]);
  await expect(editor).toHaveValue("https://example.org/birch");
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  const emptied = answered(page, "rows.updateMany");
  expect(await click(2, () => page.keyboard.press("Delete"))).toEqual([]);
  await emptied;
  // Another cell opened by a double click, and the menu of this one.
  const edit = () => page.mouse.dblclick(beside.x + 20, beside.y + 16);
  expect(await click(3, edit)).toEqual([]);
  await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused();
  await page.keyboard.press("Escape");
  const menu = async () => {
    await page.mouse.down({ button: "right" });
    await page.mouse.up({ button: "right" });
  };
  expect(await click(3, menu)).toEqual([]);
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  expect(page.context().pages()).toHaveLength(1);
  expect(await held(page, tableId, "site")).toEqual({
    Ash: address,
    Birch: "https://example.org/birch",
    Cedar: null,
    Dogwood: "https://example.org/dogwood",
  });
  // With nothing done since, it opens.
  expect(await click(1)).toEqual(["https://example.org/birch"]);
});

test("a drag begun on a link selects its cells, and ends with the button", async ({
  page,
}) => {
  await openRows(page, "Range Puller", NAMES, LINKED, linked);
  const mails = cells(page, "mail");
  const grid = page.getByRole("grid");

  await drag(page, mails.nth(1).getByRole("link"), mails.nth(3));
  await expect(chosen(page)).toHaveCount(3);
  // Let go, the range no longer follows the pointer.
  await mails.nth(5).hover();
  await expect(chosen(page)).toHaveCount(3);

  // Taken by the browser for a gesture of its own, or let go out of sight,
  // the press is over too.
  await mails.nth(1).hover({ position: { x: 4, y: 4 } });
  await page.mouse.down();
  await mails.nth(2).hover({ position: { x: 4, y: 4 } });
  await expect(chosen(page)).toHaveCount(2);
  await grid.dispatchEvent("pointercancel");
  await mails.nth(4).hover({ position: { x: 4, y: 4 } });
  await expect(chosen(page)).toHaveCount(2);
  await page.mouse.up();
  await mails.nth(1).hover({ position: { x: 4, y: 4 } });
  await page.mouse.down();
  await page.evaluate(() => {
    window.addEventListener(
      "pointerup",
      (event) => event.stopImmediatePropagation(),
      { capture: true, once: true },
    );
  });
  await page.mouse.up();
  await expect(chosen(page)).toHaveCount(1);
  await mails.nth(4).hover({ position: { x: 4, y: 4 } });
  await expect(chosen(page)).toHaveCount(1);

  // The corner that fills is there whichever way the range was drawn.
  const corner = page.locator(".cursor-ns-resize");
  await drag(page, mails.nth(4), mails.nth(2));
  await expect(chosen(page)).toHaveCount(3);
  await expect(mails.nth(4).locator(".cursor-ns-resize")).toHaveCount(1);
  await expect(corner).toHaveCount(1);
  const notes = cells(page, "notes");
  await notes.nth(1).click();
  await page.keyboard.press("Shift+ArrowUp");
  await expect(notes.nth(1).locator(".cursor-ns-resize")).toHaveCount(1);
  const written = answered(page, "rows.updateMany");
  const from = await corner.boundingBox();
  const to = await notes.nth(3).boundingBox();
  if (!from || !to) throw new Error("no corner to drag");
  await page.mouse.move(from.x + 4, from.y + 4);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 10, { steps: 6 });
  await page.mouse.up();
  await written;
  await expect(notes).toHaveText([
    "Ash",
    "Birch",
    "Ash",
    "Birch",
    "Elm",
    "Fir",
  ]);
  await expect(chosen(page)).toHaveCount(4);
});

test("the line of a field dragged is on the side where it falls", async ({
  page,
}) => {
  await openRows(page, "Field Mover", ["Ash"], LINKED, linked);
  const header = (label: string) =>
    page.getByRole("columnheader", { name: new RegExp(`^${label}`) });
  const order = async () =>
    (await page.getByRole("columnheader").allInnerTexts())
      .map((text) => /^\s*(\w*)/.exec(text)?.[1] ?? "")
      .filter((text) => text !== "");
  /** Carries a field over another, whose line is on one side, and lets go. */
  const carry = async (
    label: string,
    side: "before" | "after",
    over: string,
  ) => {
    const start = await header(label).boundingBox();
    const end = await header(over).boundingBox();
    if (!start || !end) throw new Error("no field to carry");
    await page.mouse.move(start.x + 40, start.y + 16);
    await page.mouse.down();
    await page.mouse.move(start.x + 46, start.y + 18, { steps: 3 });
    await page.mouse.move(end.x + 40, end.y + 16, { steps: 8 });
    await page.mouse.move(end.x + 46, end.y + 18, { steps: 3 });
    const sides = { before: ["2px", "1px"], after: ["0px", "2px"] };
    const [left = "", right = ""] = sides[side];
    await expect(header(over)).toHaveCSS("border-left-width", left);
    await expect(header(over)).toHaveCSS("border-right-width", right);
    await page.mouse.up();
  };
  expect(await order()).toEqual(["Name", "Notes", "Status", "Mail", "Site"]);
  // To the right, it falls after the field it is dropped on.
  await carry("Notes", "after", "Mail");
  await expect.poll(order).toEqual(["Name", "Status", "Mail", "Notes", "Site"]);
  // To the left, before it; but after the primary field, which stays first.
  await carry("Site", "before", "Mail");
  await expect.poll(order).toEqual(["Name", "Status", "Site", "Mail", "Notes"]);
  await carry("Mail", "after", "Name");
  await expect.poll(order).toEqual(["Name", "Mail", "Status", "Site", "Notes"]);
});

test("a box is ticked by a click on it, and chosen by a click beside", async ({
  page,
  browser,
  baseURL,
}) => {
  const { tableId, idOf } = await openRows(
    page,
    "Box Ticker",
    NAMES.slice(0, 4),
    [
      { name: "paid", label: "Paid", fieldType: "boolean" },
      {
        name: "live",
        label: "Live",
        fieldType: "boolean",
        config: { appearance: "switch" },
      },
    ],
    (name) =>
      name === "Ash"
        ? { paid: true, live: true }
        : name === "Birch"
          ? { live: false }
          : {},
  );
  const paid = cells(page, "paid");
  const box = (row: number) => paid.nth(row).getByRole("checkbox");
  const grid = page.getByRole("grid");

  // An empty box shows where it is pointed at; a click changes it, once.
  await expect(box(1)).toBeHidden();
  await paid.nth(1).hover({ position: { x: 90, y: 16 } });
  await expect(box(1)).toBeVisible();
  const size = await box(1).boundingBox();
  expect(size?.width).toBeGreaterThanOrEqual(24);
  expect(size?.height).toBeGreaterThanOrEqual(24);
  const ticked = answered(page, "rows.updateMany");
  await box(1).click();
  await ticked;
  await expect(box(1)).toBeChecked();
  await expect(grid).toBeFocused();
  await expect(chosen(page)).toHaveAccessibleName(/^Paid/);
  await box(0).click();
  await expect(box(0)).not.toBeChecked();
  await expect
    .poll(() => held(page, tableId, "paid"))
    .toEqual({ Ash: false, Birch: true, Cedar: null, Dogwood: null });

  // Two quick clicks tick it and take it back: a double one does no more.
  const twice = answered(page, "rows.updateMany");
  await box(0).dblclick({ position: { x: 2, y: 3 } });
  await twice;
  await expect(box(0)).not.toBeChecked();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box(0)).toBeChecked();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box(0)).not.toBeChecked();

  // One step to undo for each click.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box(0)).toBeChecked();
  await expect(box(1)).toBeChecked();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box(1)).toBeHidden();

  // A switch is turned by a click too. Off, it is drawn as before; one
  // never set shows where it is pointed at.
  const live = (row: number) =>
    cells(page, "live").nth(row).getByRole("checkbox");
  await page.mouse.move(5, 5);
  await expect(live(0)).toBeChecked();
  await expect(live(1)).toBeVisible();
  await expect(live(1)).not.toBeChecked();
  await expect(live(2)).toBeHidden();
  await live(1).click();
  await expect(live(1)).toBeChecked();

  // Beside the box, the cell is chosen, and its box shows; the keyboard
  // ticks it as before.
  await paid.nth(2).click({ position: { x: 90, y: 16 } });
  await expect(chosen(page)).toHaveCount(1);
  await page.mouse.move(5, 5);
  await expect(box(2)).toBeVisible();
  await expect(box(2)).not.toBeChecked();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(box(2)).toBeChecked();

  // A finger's first press shows the box, and ticks nothing; the next does.
  const tablet = await browser.newContext({
    baseURL: baseURL ?? "",
    ignoreHTTPSErrors: true,
    hasTouch: true,
    storageState: await page.context().storageState(),
  });
  const touched = await tablet.newPage();
  await touched.goto(page.url());
  const cell = cells(touched, "paid").nth(3);
  const at = await cell.boundingBox();
  if (!at) throw new Error("no cell to press");
  const press = () => touched.touchscreen.tap(at.x + 16, at.y + 16);
  await press();
  await expect(chosen(touched)).toHaveCount(1);
  await expect(cell.getByRole("checkbox")).not.toBeChecked();
  // Two presses, and not a double one.
  await touched.waitForTimeout(600);
  await press();
  await expect(cell.getByRole("checkbox")).toBeChecked();
  await expect(box(3)).toBeChecked();
  await tablet.close();
  await box(3).click();
  await expect(box(3)).not.toBeChecked();

  // On a row whose state locks it, nothing is there to press: a click on
  // what is ticked chooses the cell, as it does for who only reads.
  for (const status of ["submitted", "locked"])
    await send(page, "rows.setStatus", {
      tableId,
      rowId: idOf("Cedar"),
      status,
    });
  await expect(box(2)).toHaveCount(0);
  await paid.nth(2).getByRole("img", { name: "checked" }).click();
  await expect(chosen(page)).toHaveAccessibleName(/^Paid: /);
  await cells(page, "live").nth(2).hover();
  await expect(live(2)).toHaveCount(0);
  expect((await held(page, tableId, "paid")).Cedar).toBe(true);

  // A save refused gives the box back as it was.
  await page.route(
    (url) => url.pathname.includes("rows.updateMany"),
    (route) => route.abort(),
  );
  await paid.nth(3).hover({ position: { x: 90, y: 16 } });
  await box(3).click();
  await expect(page.getByText(/could not be reached/i).first()).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(box(3)).not.toBeChecked();
});
