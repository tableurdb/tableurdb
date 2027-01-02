// What one did is taken back, and nothing of what someone else has done since:
// two people are at one table here, one on the page and one elsewhere.
import { expect, test, type Browser, type Locator, type Page } from "./journey";
import {
  accessibilityViolations,
  answered,
  fitsAPhone,
  loseReplies,
  makingAs,
  signUp,
  signUpWithTable,
  uniqueStamp,
} from "./setup.ts";

const idsIn = (page: Page) => ({
  baseId: /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
  tableId: /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
});

/** Calls the server as the page's session, and gives the ids of what it made. */
async function made(
  page: Page,
  procedure: string,
  data: object,
): Promise<string[]> {
  const answer = await makingAs(page)(procedure, data);
  return (answer as unknown as { ids?: string[] }).ids ?? [answer.id];
}

type Row = Record<string, unknown> & { id: string };

/** The rows of a table as the server holds them. */
async function rowsOf(page: Page, tableId: string): Promise<Row[]> {
  const input = encodeURIComponent(JSON.stringify({ tableId, limit: 100 }));
  const response = await page.request.get(`/trpc/rows.read?input=${input}`);
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: { rows: Row[] } } })
    .result.data.rows;
}

/** What each row links in a field, by its name: the names of its rows. */
async function linked(
  page: Page,
  tableId: string,
  field: string,
): Promise<Partial<Record<string, string[]>>> {
  return Object.fromEntries(
    (await rowsOf(page, tableId)).map((row) => [
      String(row.name),
      ((row[field] ?? []) as Array<{ label: string }>).map(
        ({ label }) => label,
      ),
    ]),
  );
}

/** Someone else, an editor of the page's base, signed in elsewhere. */
async function colleague(page: Page, browser: Browser): Promise<Page> {
  const context = await browser.newContext();
  const theirs = await context.newPage();
  const email = `e2e-ben-${uniqueStamp()}@example.com`;
  await signUp(theirs, {
    email,
    name: "Ben",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  const { token } = await makingAs(page)("catalog.invite", {
    baseId: idsIn(page).baseId,
    email,
    role: "editor",
  });
  await makingAs(theirs)("auth.acceptInvitation", { token });
  return theirs;
}

const cells = (page: Page, column: string): Locator =>
  page.locator(`[role="gridcell"][data-column="${column}"]`);
const notices = (page: Page): Locator => page.locator("[data-sonner-toast]");
/** What the notice of a lost change offers, but for one being put away. */
const sendAgain = (page: Page): Locator =>
  page
    .locator('[data-sonner-toast][data-removed="false"]')
    .getByRole("button", { name: "Try again" });
// Those of the table's bar: a notice has its own.
const undo = (page: Page): Locator => page.getByLabel("Undo", { exact: true });
const redo = (page: Page): Locator => page.getByLabel("Redo", { exact: true });

/** Does what has rows added, and loses the answer: they are there. */
async function lostAdding(page: Page, act: () => Promise<void>) {
  const back = await loseReplies(page, /^rows\.insertMany$/);
  const cut = page.waitForEvent("requestfailed");
  await act();
  await cut;
  await back();
}

/** What a cell one undoes says, once someone else has changed it. */
const CHANGED = "Someone changed this value while you were changing it";

/** Pastes lines of text in the grid. */
const paste = (page: Page, text: string) =>
  page.getByRole("grid").evaluate((grid, given) => {
    const data = new DataTransfer();
    data.setData("text/plain", given);
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "clipboardData", { value: data });
    grid.dispatchEvent(event);
  }, text);

test("rows taken back leave the one a colleague has written in", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Ada Adder");
  const { tableId } = idsIn(page);
  const ben = await colleague(page, browser);
  const names = cells(page, "name");
  const idOf = async (name: string) =>
    (await rowsOf(page, tableId)).find((row) => row.name === name)?.id ?? "";

  // Three rows pasted, the one in the middle filled in by someone else.
  await made(page, "rows.insert", { tableId, values: { name: "Ash" } });
  await page.reload();
  await expect(names).toHaveText(["Ash"]);
  await names.first().click();
  const added = answered(page, "rows.insertMany");
  await paste(page, "Ash\nBirch\nCedar\nDogwood");
  await added;
  await expect(names).toHaveText(["Ash", "Birch", "Cedar", "Dogwood"]);
  await made(ben, "rows.updateMany", {
    tableId,
    updates: [
      { rowId: await idOf("Cedar"), values: { notes: "An hour of work" } },
    ],
  });
  await expect(cells(page, "notes").nth(2)).toHaveText("An hour of work");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(names).toHaveText(["Ash", "Cedar"]);
  const kept = notices(page).filter({
    hasText: "1 row stays: someone else has worked on it since.",
  });
  await expect(kept).toContainText("Cedar");
  await fitsAPhone(page);
  // Redone, those that went come back, and no other.
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect
    .poll(async () => (await names.allTextContents()).sort())
    .toEqual(["Ash", "Birch", "Cedar", "Dogwood"]);

  // A row deleted, then put back: what someone wrote in it since holds it too.
  await page.reload();
  await expect(names).toHaveCount(4);
  await names.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  await expect(names).toHaveText(["Birch", "Cedar", "Dogwood"]);
  await undo(page).click();
  await expect(names).toHaveText(["Ash", "Birch", "Cedar", "Dogwood"]);
  await made(ben, "rows.updateMany", {
    tableId,
    updates: [{ rowId: await idOf("Ash"), values: { notes: "Mine now" } }],
  });
  await redo(page).click();
  await expect(kept).toContainText("Ash");
  await expect(names).toHaveCount(4);
  expect(await accessibilityViolations(page)).toEqual([]);

  // What one wrote oneself goes with the row, step by step.
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(names).toHaveCount(5);
  await names.last().dblclick();
  await page.keyboard.type("Elm");
  const typed = answered(page, "rows.updateMany");
  await page.keyboard.press("Enter");
  await typed;
  await undo(page).click();
  await expect(names.last()).toHaveText("");
  await undo(page).click();
  await expect(names).toHaveCount(4);
  await ben.context().close();
});

/** Two tables, one linking rows of the other in two fields. */
async function openLinked(page: Page, person: string) {
  await signUpWithTable(page, person);
  const { baseId, tableId } = idsIn(page);
  const { id: clients } = await makingAs(page)("catalog.createTable", {
    baseId,
    name: "Clients",
    columns: [{ name: "name", label: "Name", fieldType: "text" }],
  });
  for (const [name, label, kind] of [
    ["who", "Who", "many_to_many"],
    ["client", "Client", "one_to_many"],
  ]) {
    await made(page, "catalog.addRelation", {
      tableId,
      name,
      label,
      kind,
      targetTableId: clients,
    });
  }
  const [yard = "", barn = "", roof = ""] = await made(
    page,
    "rows.insertMany",
    {
      tableId: clients,
      rows: [{ name: "Yard" }, { name: "Barn" }, { name: "Roof" }],
    },
  );
  return { baseId, tableId, clients, yard, barn, roof };
}

test("a link taken back leaves the ones a colleague has made since", async ({
  page,
  browser,
}) => {
  const { tableId, yard, barn, roof } = await openLinked(page, "Ada Linker");
  const ben = await colleague(page, browser);
  const [rowId = ""] = await made(page, "rows.insert", {
    tableId,
    values: { name: "Order", client: [roof] },
  });
  await page.reload();
  /** Links a row in the cell of a field, from its list. */
  const link = async (column: string, name: string) => {
    await cells(page, column).first().click();
    await page.keyboard.press("Enter");
    const saved = answered(page, "rows.setLinks");
    await page.getByRole("option", { name, exact: true }).click();
    await saved;
    await page.keyboard.press("Escape");
    await expect(page.getByRole("option")).toHaveCount(0);
  };
  const theirs = (column: string, change: object) =>
    made(ben, "rows.setLinks", { tableId, rowId, column, ...change });
  const held = async (column: string) =>
    (await linked(page, tableId, column)).Order;

  // Several in one cell: each takes its own away.
  await link("who", "Yard");
  await theirs("who", { add: [barn] });
  await expect(cells(page, "who").first()).toContainText("Barn");
  await undo(page).click();
  await expect.poll(() => held("who")).toEqual(["Barn"]);
  await redo(page).click();
  await expect
    .poll(async () => (await held("who"))?.toSorted())
    .toEqual(["Barn", "Yard"]);

  // One alone: theirs has taken its place, and keeps it.
  await link("client", "Yard");
  await theirs("client", { targetIds: [barn] });
  await expect(cells(page, "client").first()).toContainText("Barn");
  await undo(page).click();
  await expect(notices(page).filter({ hasText: CHANGED })).toBeVisible();
  await expect(cells(page, "client").first()).toContainText("Barn");
  expect(await held("client")).toEqual(["Barn"]);
  expect(yard).not.toBe(barn);
  await ben.context().close();
});

test("a card or a line one carried stays where a colleague put it since", async ({
  page,
  browser,
}) => {
  const { baseId, tableId, yard, barn, roof } = await openLinked(
    page,
    "Ada Carrier",
  );
  const ben = await colleague(page, browser);
  await made(page, "catalog.addRelation", {
    tableId,
    name: "parent",
    label: "Parent",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  const [walls = "", house = "", , doors = ""] = await made(
    page,
    "rows.insertMany",
    {
      tableId,
      rows: [
        { name: "Walls", client: [roof] },
        { name: "House", client: [yard] },
        { name: "Porch", client: [barn] },
        { name: "Doors", client: [roof] },
      ],
    },
  );
  const viewOf = async (viewType: string, config: object) =>
    (
      await made(page, "catalog.createView", {
        tableId,
        name: viewType,
        viewType,
        config,
      })
    )[0];
  const board = await viewOf("kanban", { stackColumn: "client" });
  const plan = await viewOf("list", {});
  const theirs = (rowId: string, values: object) =>
    made(ben, "rows.updateMany", { tableId, updates: [{ rowId, values }] });
  const told = notices(page).filter({ hasText: CHANGED });

  // A board by a linked row: the card goes to Yard, then to Barn.
  await page.goto(`/b/${baseId}/t/${tableId}/${board}`);
  const card = page.getByRole("button", { name: "Walls", exact: true });
  await card.hover();
  await page.getByRole("button", { name: "Actions for Walls" }).click();
  await page.getByRole("menuitem", { name: "Yard", exact: true }).click();
  const client = async () => (await linked(page, tableId, "client")).Walls;
  await expect.poll(client).toEqual(["Yard"]);
  await undo(page).click();
  await expect.poll(client).toEqual(["Roof"]);
  await redo(page).click();
  await expect.poll(client).toEqual(["Yard"]);
  await theirs(walls, { client: [barn] });
  const inBarn = page
    .getByRole("region", { name: "Barn", exact: true })
    .getByRole("button", { name: "Walls", exact: true });
  await expect(inBarn).toBeVisible();
  await undo(page).click();
  await expect(told).toBeVisible();
  await expect(inBarn).toBeVisible();
  expect(await client()).toEqual(["Barn"]);

  // A list: the line goes under Porch, then under House, and stays there.
  await page.goto(`/b/${baseId}/t/${tableId}/${plan}`);
  const lines = page.getByRole("tree", { name: "Rows" }).getByRole("treeitem");
  await expect(lines.last()).toContainText("Doors");
  await lines.last().focus();
  await page.keyboard.press("Alt+Shift+ArrowRight");
  const parent = async () => (await linked(page, tableId, "parent")).Doors;
  await expect.poll(parent).toEqual(["Porch"]);
  await theirs(doors, { parent: [house] });
  await expect(lines.nth(1)).toContainText("Doors");
  await undo(page).click();
  await expect(told).toBeVisible();
  await expect(lines.nth(1)).toContainText("Doors");
  expect(await parent()).toEqual(["House"]);
  await ben.context().close();
});

test("a change sent again once its answer was lost is undone to what it replaced", async ({
  page,
}) => {
  await signUpWithTable(page, "Ada Repeater");
  const { tableId } = idsIn(page);
  await made(page, "rows.insert", { tableId, values: { name: "Before" } });
  await page.reload();
  const name = cells(page, "name").first();
  await expect(name).toHaveText("Before");
  const back = await loseReplies(page, /^rows\.updateMany$/);
  await name.click();
  await page.keyboard.type("After");
  await page.keyboard.press("Enter");
  const again = sendAgain(page);
  await expect(again).toBeVisible();
  const lost = page.waitForEvent("requestfailed");
  // The server took it: the page shows it, as anyone who reads the row does.
  await expect(name).toHaveText("After");
  // Lost a second time, it still knows what the first replaced.
  await again.click();
  await lost;
  await expect(again).toBeVisible();
  await expect(name).toHaveText("After");
  await back();
  const sent = answered(page, "rows.updateMany");
  await again.click();
  await sent;
  await undo(page).click();
  await expect(name).toHaveText("Before");
  expect((await rowsOf(page, tableId))[0]?.name).toBe("Before");
  await redo(page).click();
  await expect(name).toHaveText("After");
});

test("a row asked for after one whose answer was lost is another row", async ({
  page,
}) => {
  await signUpWithTable(page, "Ada Asker");
  const { baseId, tableId } = idsIn(page);
  const count = async () => (await rowsOf(page, tableId)).length;
  const add = page.getByRole("button", { name: "Add a row and open it" });
  const again = sendAgain(page);
  const panel = page.getByRole("complementary", { name: "Row details" });

  // "Try again" gives the row already made; the bar's button, a new one.
  await lostAdding(page, () => add.click());
  expect(await count()).toBe(1);
  await again.click();
  await expect(panel).toBeVisible();
  expect(await count()).toBe(1);
  await page.keyboard.press("Escape");
  await lostAdding(page, () => add.click());
  await expect(again).toBeVisible();
  expect(await count()).toBe(2);
  await add.click();
  await expect.poll(count).toBe(3);
  // Under the last row too, where nothing is typed first.
  await page.reload();
  const under = page
    .getByRole("grid")
    .getByRole("button", { name: "Add a row", exact: true });
  await lostAdding(page, () => under.click());
  await again.click();
  await expect(cells(page, "name")).toHaveCount(4);
  expect(await count()).toBe(4);

  // A card's title given back is the same card until the field is emptied.
  const [board] = await made(page, "catalog.createView", {
    tableId,
    name: "Board",
    viewType: "kanban",
    config: {},
  });
  await page.goto(`/b/${baseId}/t/${tableId}/${board}`);
  const named = async (name: string) =>
    (await rowsOf(page, tableId)).filter((row) => row.name === name).length;
  await page.getByRole("button", { name: "Add a card" }).first().click();
  const title = page.getByRole("textbox", { name: "Name" });
  const lose = async (name: string) => {
    await title.fill(name);
    await lostAdding(page, () => title.press("Enter"));
    await expect(title).toHaveValue(name);
  };
  // The field empties as the title leaves, before it is answered.
  const send = async () => {
    const answered = page.waitForResponse(/rows\.insert/);
    await title.press("Enter");
    await expect(title).toHaveValue("");
    expect((await answered).ok()).toBe(true);
  };
  await lose("Milk");
  await send();
  expect(await named("Milk")).toBe(1);
  await lose("Eggs");
  await title.fill("");
  await title.pressSequentially("Eggs");
  await send();
  expect(await named("Eggs")).toBe(2);
});

test("a row is put back from its history whole, or not at all", async ({
  page,
}) => {
  const { baseId, tableId, clients, yard, barn } = await openLinked(
    page,
    "Ada Historian",
  );
  const [rowId = ""] = await made(page, "rows.insert", {
    tableId,
    values: { name: "Before", client: [yard] },
  });
  for (const values of [
    { name: "After", notes: "Later" },
    { client: [barn] },
  ]) {
    await made(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId, values }],
    });
  }
  await page.goto(`/b/${baseId}/t/${tableId}?row=${rowId}`);
  const panel = page.getByRole("complementary", { name: "Row details" });
  await panel.getByRole("tab", { name: "History" }).click();
  const putBack = panel
    .getByRole("listitem")
    .filter({ hasText: /Before.*After/ })
    .getByRole("button", { name: "Put the row back" });
  const reads = async (name: string, client: string) => {
    await expect(cells(page, "name").first()).toHaveText(name);
    await expect(cells(page, "client").first()).toContainText(client);
    expect(await linked(page, tableId, "client")).toEqual({ [name]: [client] });
  };
  await reads("After", "Barn");
  await made(page, "rows.deleteMany", { tableId: clients, rowIds: [yard] });
  await putBack.click();
  await expect(notices(page)).toContainText("No row");
  await reads("After", "Barn");
  await made(page, "rows.restore", { tableId: clients, rowIds: [yard] });
  await putBack.click();
  await reads("Before", "Yard");
});
