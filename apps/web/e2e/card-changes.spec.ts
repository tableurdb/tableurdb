import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send<Answer = unknown>(
  page: Page,
  path: string,
  data: unknown,
): Promise<Answer> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: Answer } }).result.data;
}

/** The choices of a list. */
const options = (...names: string[]) => ({
  options: names.map((name) => ({ name, color: "blue" })),
});

/** Opens an account and a table of cards, with these fields beside a step. */
async function openCards(
  page: Page,
  person: string,
  fields: ReadonlyArray<Record<string, unknown>>,
) {
  await signUpWithTable(page, person);
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  for (const field of [
    {
      name: "step",
      label: "Step",
      fieldType: "single_select",
      config: options("To do", "Done"),
    },
    ...fields,
    { name: "due", label: "Due", fieldType: "date" },
    { name: "paid", label: "Paid", fieldType: "boolean" },
  ])
    await send(page, "catalog.addColumn", { tableId, ...field });
  const main = page.getByRole("main");
  return {
    tableId,
    main,
    card: (name: string) => main.getByRole("group", { name, exact: true }),
  };
}

// Whose it is, when it is due and whether it is done are changed from the
// card that shows them, without opening the row.
test("a card's fields are changed where it shows them", async ({ page }) => {
  const { tableId, card } = await openCards(page, "Card Keeper", [
    {
      name: "size",
      label: "Size",
      fieldType: "single_select",
      config: options("Small", "Large"),
    },
    { name: "owner", label: "Owner", fieldType: "user" },
  ]);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      {
        name: "Roof",
        step: "To do",
        size: "Small",
        due: "2026-03-10",
        paid: false,
      },
      { name: "Walls", step: "To do" },
    ],
  });
  const shown = ["size", "owner", "due", "paid"];
  await send(page, "catalog.createView", {
    tableId,
    name: "Board",
    viewType: "kanban",
    config: { stackColumn: "step", cardFields: shown },
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Shelf",
    viewType: "gallery",
    config: { cardFields: shown },
  });
  await page.reload();
  await page.getByRole("link", { name: "Board", exact: true }).click();
  const roof = card("Roof");
  const panel = page.getByRole("complementary", { name: "Row details" });
  const editor = (name: string) => page.getByRole("dialog", { name });

  // A choice of a list, picked from the card.
  await roof.getByRole("button", { name: "Size Small" }).click();
  await expect(editor("Size")).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await editor("Size").getByRole("option", { name: "Large" }).click();
  await expect(editor("Size")).toHaveCount(0);
  await expect(roof.getByRole("button", { name: "Size Large" })).toBeVisible();

  // A day typed is kept when a press leaves it; one that does not exist is
  // refused where it is, and Escape lets go of it.
  const due = roof.getByRole("button", { name: /^Due / });
  await due.click();
  await editor("Due").getByRole("spinbutton", { name: /day/ }).focus();
  await page.keyboard.type("24");
  await page.mouse.click(5, 5);
  await expect(editor("Due")).toHaveCount(0);
  await expect(due).toContainText("24");
  await due.click();
  await editor("Due").getByRole("spinbutton", { name: /day/ }).focus();
  await page.keyboard.type("3102");
  await page.mouse.click(5, 5);
  await expect(editor("Due").getByRole("alert")).toBeVisible();
  await expect(
    editor("Due").getByRole("spinbutton", { name: /day/ }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor("Due")).toHaveCount(0);
  await expect(due).toContainText("24");
  await expect(panel).toHaveCount(0);

  // A box is ticked at once.
  const paid = roof.getByRole("checkbox", { name: "Paid" });
  await paid.click();
  await expect(paid).toBeChecked();

  // What is empty is not drawn: the card's menu gives it a value, from the
  // keyboard too, which comes back to the menu's button.
  const walls = card("Walls");
  await expect(walls.getByRole("button", { name: /^Owner/ })).toHaveCount(0);
  const actions = walls.getByRole("button", { name: "Actions for Walls" });
  await actions.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Owner" }).click();
  await expect(editor("Owner").getByRole("textbox")).toBeFocused();
  await page.keyboard.type("Card");
  await expect(
    editor("Owner").getByRole("option", { name: "Card Keeper" }),
  ).toHaveAttribute("data-focused", "true");
  await page.keyboard.press("Enter");
  await expect(editor("Owner")).toHaveCount(0);
  await expect(
    walls.getByRole("button", { name: "Owner Card Keeper" }),
  ).toBeVisible();
  await expect(actions).toBeFocused();
  await page.reload();
  await expect(
    walls.getByRole("button", { name: "Owner Card Keeper" }),
  ).toBeVisible();
  await expect(roof.getByRole("button", { name: "Size Large" })).toBeVisible();
  await expect(due).toContainText("24");
  await expect(paid).toBeChecked();

  // The rest of the card still opens the row.
  await roof.getByRole("button", { name: "Roof", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "Roof" })).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).click();

  // The same on a gallery's card.
  await page.getByRole("link", { name: "Shelf", exact: true }).click();
  await expect(roof).toBeVisible();
  await roof.getByRole("button", { name: "Size Large" }).click();
  await editor("Size").getByRole("option", { name: "Small" }).click();
  await expect(roof.getByRole("button", { name: "Size Small" })).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
});

// A whole adds up its parts, which lie on the same board: a part changed, its
// own card is not the only one to say something else.
test("a card tells what it adds up once a card it counts is changed", async ({
  page,
}) => {
  const { tableId, card } = await openCards(page, "Parts Keeper", [
    { name: "hours", label: "Hours", fieldType: "number" },
  ]);
  await send(page, "catalog.addRelation", {
    tableId,
    name: "parts",
    label: "Parts",
    kind: "many_to_many",
    targetTableId: tableId,
  });
  await send(page, "catalog.addRollup", {
    tableId,
    name: "total",
    label: "Total",
    relation: "parts",
    target: "hours",
    fn: "sum",
  });
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "House", step: "To do" },
      { name: "Roof", step: "To do", hours: 30 },
      { name: "Walls", step: "Done", hours: 41 },
    ],
  });
  await send(page, "rows.setLinks", {
    tableId,
    rowId: ids[0],
    column: "parts",
    targetIds: ids.slice(1),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Board",
    viewType: "kanban",
    config: { stackColumn: "step", cardFields: ["hours", "total", "parts"] },
  });
  await page.reload();
  await page.getByRole("link", { name: "Board", exact: true }).click();
  const house = card("House");
  await expect(house).toContainText("71");
  await card("Roof").getByRole("button", { name: "Roof", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Row details" });
  await panel.getByRole("button", { name: "Edit Hours" }).click();
  await panel.getByRole("textbox", { name: "Hours" }).fill("58");
  await page.keyboard.press("Enter");
  await expect(card("Roof")).toContainText("58");
  await expect(house).toContainText("99");
  // The same when someone else gives it its hours, or its name.
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: ids[2], values: { hours: 5, name: "Partitions" } }],
  });
  await expect(house).toContainText("63");
  await expect(house).toContainText("Partitions");
});

// A grid and a list keep each row in its place, and say as much.
test("a grid and a list tell what a row adds up once another is changed", async ({
  page,
}) => {
  const { tableId, main } = await openCards(page, "Sum Reader", [
    { name: "hours", label: "Hours", fieldType: "number" },
  ]);
  await send(page, "catalog.addRelation", {
    tableId,
    name: "parts",
    label: "Parts",
    kind: "many_to_many",
    targetTableId: tableId,
  });
  await send(page, "catalog.addRollup", {
    tableId,
    name: "total",
    label: "Total",
    relation: "parts",
    target: "hours",
    fn: "sum",
  });
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Walls", hours: 41 },
      { name: "House" },
      { name: "Roof", hours: 30 },
    ],
  });
  await send(page, "rows.setLinks", {
    tableId,
    rowId: ids[1],
    column: "parts",
    targetIds: [ids[0], ids[2]],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Lines",
    viewType: "list",
    config: { cardFields: ["hours", "total"] },
  });
  const write = (hours: number) =>
    send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: ids[0], values: { hours } }],
    });
  await page.reload();
  const total = main.getByRole("row").filter({ hasText: "House" });
  await expect(total).toContainText("71");
  // Someone else's change, then one's own, typed in its cell.
  await write(5);
  await expect(total).toContainText("35");
  await main.getByRole("gridcell", { name: "Hours: 5", exact: true }).click();
  await page.keyboard.type("8");
  await page.keyboard.press("Enter");
  await expect(total).toContainText("38");

  await page.getByRole("link", { name: "Lines", exact: true }).click();
  const house = main.getByRole("treeitem").filter({ hasText: "House" });
  await expect(house).toContainText("38");
  await write(6);
  await expect(house).toContainText("36");
});

// The rows are read with the first change in them, and answer after the
// second: the card stays where the value put back places it.
test("a card ticked, then unticked while it is read, is under its own header", async ({
  page,
}) => {
  const { tableId, main, card } = await openCards(page, "Second Thought", []);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Ash", paid: false },
      { name: "Birch", paid: false },
      { name: "Cedar", paid: true },
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Shelf",
    viewType: "gallery",
    config: {
      cardFields: ["paid"],
      groupBy: [{ column: "paid", direction: "asc" }],
    },
  });
  await page.reload();
  await page.getByRole("link", { name: "Shelf", exact: true }).click();
  const headers = main.getByRole("button", { expanded: true });
  await expect(headers).toHaveText([/No\s*2$/, /Yes\s*1$/]);

  let read = 0;
  let answer = () => undefined as void;
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(/rows\.read/, async (route) => {
    const response = await route.fetch();
    read += 1;
    await held;
    await route.fulfill({ response });
  });
  const paid = card("Ash").getByRole("checkbox", { name: "Paid" });
  await paid.click();
  await expect.poll(() => read).toBeGreaterThan(0);
  await paid.click();
  await expect(paid).not.toBeChecked();
  answer();
  await expect(headers).toHaveText([/No\s*2$/, /Yes\s*1$/]);
  await expect(paid).not.toBeChecked();
  // Nothing more comes to move it.
  await page.waitForLoadState("networkidle");
  await expect(headers).toHaveText([/No\s*2$/, /Yes\s*1$/]);
});

// Its card goes out of those drawn as one reads on: it has not left the view,
// and the keyboard is not for another to have.
test("one reads on by the keyboard after a card is changed", async ({
  page,
}) => {
  await signUpWithTable(page, "Further Reader");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const main = page.getByRole("main");
  await send(page, "catalog.addColumn", {
    tableId,
    name: "paid",
    label: "Paid",
    fieldType: "boolean",
  });
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 300 }, (_, at) => ({
      name: `Row ${String(at)}`,
      status: "To do",
      paid: false,
    })),
  });
  const there = page.url().split("/t/")[0] ?? "";
  for (const [viewType, width] of [
    ["grid", 390],
    ["gallery", 1280],
    ["kanban", 1280],
  ] as const)
    await test.step(viewType, async () => {
      const { id } = await send<{ id: string }>(page, "catalog.createView", {
        tableId,
        name: `${viewType} ${String(width)}`,
        viewType,
        config: viewType === "kanban" ? { stackColumn: "status" } : {},
      });
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${there}/t/${tableId}/${id}`);
      const card = main.locator("[data-card]", {
        has: page.getByRole("button", { name: "Row 1", exact: true }),
      });
      await expect(card).toBeVisible();
      const scroller = await card.evaluateHandle((it) => {
        let over = it.parentElement;
        while (over && over.scrollHeight <= over.clientHeight + 50)
          over = over.parentElement;
        return over;
      });
      const top = () => scroller.evaluate((it) => it?.scrollTop ?? 0);
      const saved = page.waitForResponse("**/trpc/*rows.updateMany*");
      await card.getByRole("checkbox", { name: "Paid" }).click();
      await saved;
      let before = await top();
      for (let step = 0; step < 6; step += 1) {
        await page.keyboard.press("PageDown");
        await expect.poll(top).toBeGreaterThan(before + 50);
        // It scrolls smoothly, and what would bring it back does so once the
        // card is drawn no more.
        await page.waitForTimeout(300);
        const now = await top();
        expect(now).toBeGreaterThan(before);
        before = now;
      }
      await expect(card).toHaveCount(0);
    });
});

// Someone else changes the rows, or the reader empties the field, while a
// card's editor is open: it stays where it is, on its own row.
test("a change begun on a card is its row's, and within reach", async ({
  page,
}) => {
  const { tableId, main, card } = await openCards(page, "Card Holder", [
    {
      name: "tags",
      label: "Tags",
      fieldType: "multi_select",
      config: options(...Array.from("ABCDEFGHIJKL")),
    },
  ]);
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: ["Roof", "Walls", "Doors", "Floor"].map((name) => ({
        name,
        step: "To do",
        tags: ["A"],
        due: "2026-03-10",
        paid: false,
      })),
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const [roof, walls, doors, floor] = (
    (await added.json()) as { result: { data: { ids: string[] } } }
  ).result.data.ids;
  await send(page, "catalog.createView", {
    tableId,
    name: "Unpaid",
    viewType: "kanban",
    config: {
      stackColumn: "step",
      cardFields: ["tags", "due", "paid"],
      filter: {
        conjunction: "and",
        conditions: [{ column: "paid", op: "is", value: false }],
      },
    },
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Days",
    viewType: "grid",
    config: { hiddenFields: ["status", "step", "notes"] },
  });
  await page.reload();
  await page.getByRole("link", { name: "Unpaid", exact: true }).click();
  const tags = page.getByRole("dialog", { name: "Tags" });

  // Emptied, the value stays under its editor, to be given another one.
  await card("Walls").getByRole("button", { name: "Tags A" }).click();
  await tags.getByRole("option", { name: "A", exact: true }).click();
  const emptied = card("Walls").getByRole("button", { name: "Tags" });
  await expect(emptied).toHaveText("");
  const beside = async () => {
    const [value, editor] = [
      await emptied.boundingBox(),
      await tags.boundingBox(),
    ];
    return value && editor ? Math.abs(value.x - editor.x) : Infinity;
  };
  await expect.poll(beside).toBeLessThan(12);
  await tags.getByRole("option", { name: "B", exact: true }).click();
  await expect(emptied).toContainText("B");
  // Left empty, it goes, and the keyboard goes to the card's name.
  await tags.getByRole("option", { name: "B", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(tags).toHaveCount(0);
  await expect(emptied).toHaveCount(0);
  await expect(
    card("Walls").getByRole("button", { name: "Walls", exact: true }),
  ).toBeFocused();

  // In a low window the wheel goes down to the last choice.
  const final = tags.getByRole("option", { name: "L", exact: true });
  const choose = async (name: string) => {
    const button = card(name).getByRole("button", {
      name: `Actions for ${name}`,
    });
    await button.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Tags" }).click();
  };
  await page.setViewportSize({ width: 1280, height: 520 });
  await choose("Roof");
  await tags.getByRole("option", { name: "B", exact: true }).hover();
  await page.mouse.wheel(0, 2000);
  await expect(final).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(tags).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await choose("Doors");
  await final.click();
  await page.keyboard.press("Escape");
  await expect(tags).toHaveCount(0);

  // A day being typed is given back when the card leaves under it.
  await card("Doors").getByRole("button", { name: /^Due / }).click();
  const due = page.getByRole("dialog", { name: "Due" });
  await due.getByRole("spinbutton", { name: /day/ }).focus();
  await page.keyboard.type("24");
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: doors, values: { step: "Done" } }],
  });
  await expect(due).toHaveCount(0);
  await expect(
    page.getByText("What you were typing was not saved."),
  ).toBeVisible();

  // The box ticked from the menu takes the card out of the view: the
  // keyboard goes on with the one that comes in its place.
  await card("Roof").getByRole("button", { name: "Actions for Roof" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Paid" }).focus();
  await page.keyboard.press("Enter");
  await expect(card("Roof")).toHaveCount(0);
  await expect(
    card("Walls").getByRole("button", { name: "Walls", exact: true }),
  ).toBeFocused();
  // So does the one pressed on the card itself, and its column once no card
  // is left in it.
  await card("Walls").getByRole("checkbox", { name: "Paid" }).press("Space");
  await expect(card("Walls")).toHaveCount(0);
  await expect(
    card("Floor").getByRole("button", { name: "Floor", exact: true }),
  ).toBeFocused();
  await card("Floor").getByRole("checkbox", { name: "Paid" }).press("Space");
  await expect(card("Floor")).toHaveCount(0);
  await expect(
    main.getByRole("region", { name: "To do", exact: true }),
  ).toBeFocused();

  // On a phone's cards, what is open on one stays when another goes: a day one
  // is typing, and the choices of a list, which keep every card where it is
  // until they are made.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole("link", { name: "Days", exact: true }).click();
  const row = (name: string) =>
    main.getByRole("listitem").filter({ hasText: name });
  const change = async (field: string) => {
    await row("Doors")
      .getByRole("button", { name: "Actions for Doors" })
      .click();
    await page.getByRole("menuitem", { name: field }).click();
  };
  await change("Due");
  await due.getByRole("spinbutton", { name: /day/ }).focus();
  await page.keyboard.type("1");
  await send(page, "rows.deleteMany", { tableId, rowIds: [roof] });
  await expect(row("Roof")).toHaveCount(0);
  await expect(due.getByRole("spinbutton", { name: /day/ })).toBeFocused();
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await expect(due).toHaveCount(0);
  await expect(row("Doors")).toContainText("17");

  await change("Tags");
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: floor, values: { name: "Ground" } }],
  });
  await send(page, "rows.deleteMany", { tableId, rowIds: [walls] });
  await expect(row("Ground")).toHaveCount(1);
  await tags.getByRole("option", { name: "C", exact: true }).click();
  await expect(row("Doors").getByText("C", { exact: true })).toBeVisible();
  await expect(row("Walls")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(row("Walls")).toHaveCount(0);
  await expect(
    row("Doors").getByRole("button", { name: "Actions for Doors" }),
  ).toBeFocused();
});

// What others change in a row while one's own link is on its way is left for
// after it, whether the link is taken or not.
test("a link refused leaves its row as others have made it meanwhile", async ({
  page,
}) => {
  await signUpWithTable(page, "Link Keeper");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "catalog.addRelation", {
    tableId,
    name: "parent",
    label: "Parent",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: ["Ash", "Birch"].map((name) => ({ name, notes: "Dry" })),
  });
  await page.reload();
  const cell = (column: string) =>
    page.locator(`[role="gridcell"][data-column="${column}"]`).first();
  await expect(cell("notes")).toHaveText("Dry");
  let letGo = () => {};
  const waited = new Promise<void>((go) => {
    letGo = go;
  });
  await page.route("**/trpc/*rows.setLinks*", async (route) => {
    await waited;
    await route.continue();
  });
  const asked = page.waitForRequest("**/trpc/*rows.setLinks*");
  await cell("parent").click();
  await page.keyboard.press("Enter");
  await page.getByRole("option", { name: "Birch" }).click();
  await asked;
  const [rowId] = ids;
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId, values: { notes: "Watered" } }],
  });
  for (const status of ["submitted", "locked"])
    await send(page, "rows.setStatus", { tableId, rowId, status });
  // Heard of while the link is on its way.
  await page.waitForTimeout(700);
  letGo();
  await expect(cell("notes")).toHaveText("Watered");
  await expect(cell("parent")).not.toContainText("Birch");
});

// The same on a line of a list, which a press opens everywhere else.
test("a line's fields are changed where a list shows them", async ({
  page,
}) => {
  const { tableId, main } = await openCards(page, "Line Keeper", [
    {
      name: "tags",
      label: "Tags",
      fieldType: "multi_select",
      config: options("Brick", "Wood"),
    },
    { name: "owner", label: "Owner", fieldType: "user" },
    { name: "grade", label: "Grade", fieldType: "rating" },
  ]);
  await send(page, "rows.insertMany", {
    tableId,
    rows: ["Doors", "Roof", "Walls", "Floor"].map((name) => ({
      name,
      step: "To do",
      tags: ["Brick"],
      due: "2026-03-10",
      paid: false,
      grade: 3,
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Unpaid",
    viewType: "list",
    config: {
      cardFields: ["step", "tags", "owner", "paid", "grade", "due"],
      filter: {
        conjunction: "and",
        conditions: [{ column: "paid", op: "is", value: false }],
      },
    },
  });
  await page.reload();
  await page.getByRole("link", { name: "Unpaid", exact: true }).click();
  const tree = page.getByRole("tree", { name: "Rows" });
  const line = (name: string) =>
    tree.getByRole("treeitem", { name: new RegExp(`^${name} `) });
  const panel = page.getByRole("complementary", { name: "Row details" });
  const editor = (name: string) => page.getByRole("dialog", { name });
  const actions = (name: string) =>
    line(name).getByRole("button", { name: `Actions for ${name}` });

  // Each value is read whole where the line has the room.
  const values = line("Roof").getByRole("button", {
    name: /^(Step|Tags|Due) /,
  });
  await expect(values).toHaveCount(3);
  const cut = await values.evaluateAll((all) =>
    all.flatMap((value) =>
      [value, ...value.querySelectorAll("*")].some(
        (part) => part.scrollWidth > part.clientWidth + 1,
      )
        ? [value.textContent]
        : [],
    ),
  );
  expect(cut).toEqual([]);
  // What is drawn without a word is told in the line's name all the same.
  await expect(line("Roof")).toHaveAccessibleName(
    /Paid \(\s?unchecked\s?\) Grade \(\s?3\/5\s?\) Due/,
  );
  expect(await accessibilityViolations(page)).toEqual([]);

  // A choice and a day, picked and typed on the line: its row stays closed.
  await line("Roof").getByRole("button", { name: "Step To do" }).click();
  await expect(editor("Step")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await editor("Step").getByRole("option", { name: "Done" }).click();
  await expect(editor("Step")).toHaveCount(0);
  const step = line("Roof").getByRole("button", { name: "Step Done" });
  await expect(step).toBeVisible();
  const due = line("Roof").getByRole("button", { name: /^Due / });
  await due.click();
  await editor("Due").getByRole("spinbutton", { name: /day/ }).focus();
  await page.keyboard.type("24");
  await page.keyboard.press("Enter");
  await expect(editor("Due")).toHaveCount(0);
  await expect(due).toContainText("24");
  await expect(panel).toHaveCount(0);

  // What is empty is given its value from the line's menu, by the keyboard.
  await line("Roof").focus();
  for (let stop = 0; stop < 4; stop += 1) {
    if (await actions("Roof").evaluate((it) => it === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(actions("Roof")).toBeFocused();
  await page.keyboard.press("Enter");
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("menuitem", { name: "Owner" }).click();
  await expect(editor("Owner").getByRole("textbox")).toBeFocused();
  await page.keyboard.type("Line");
  await expect(
    editor("Owner").getByRole("option", { name: "Line Keeper" }),
  ).toHaveAttribute("data-focused", "true");
  await page.keyboard.press("Enter");
  await expect(
    line("Roof").getByRole("button", { name: "Owner Line Keeper" }),
  ).toBeVisible();
  await expect(actions("Roof")).toBeFocused();

  // Emptied, a field goes, and the keyboard goes to its line.
  await line("Roof").getByRole("button", { name: "Tags Brick" }).click();
  await editor("Tags").getByRole("option", { name: "Brick" }).click();
  await expect(
    line("Roof").getByRole("button", { name: "Tags" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor("Tags")).toHaveCount(0);
  await expect(line("Roof").getByRole("button", { name: "Tags" })).toHaveCount(
    0,
  );
  await expect(line("Roof")).toBeFocused();

  // Once a value is pressed, the keys go on from its line.
  await step.click();
  await page.keyboard.press("Escape");
  await expect(editor("Step")).toHaveCount(0);
  await expect(step).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(line("Walls")).toBeFocused();

  // A box ticked leaves its row in sight until the view is read again, here
  // for one added elsewhere: the keyboard goes on with the first line after
  // it that is still there, and with what adds a row once there is none.
  const pay = async (name: string) => {
    await actions(name).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Paid" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      line(name).getByRole("checkbox", { name: "Paid" }),
    ).toBeChecked();
    await expect(actions(name)).toBeFocused();
  };
  const readAgain = () =>
    send(page, "rows.insertMany", {
      tableId,
      rows: [{ name: "Elsewhere", paid: true }],
    });
  await pay("Doors");
  await pay("Roof");
  await readAgain();
  await expect(line("Roof")).toHaveCount(0);
  await expect(line("Walls")).toBeFocused();
  await pay("Walls");
  await pay("Floor");
  await readAgain();
  await expect(line("Floor")).toHaveCount(0);
  await expect(
    main.getByRole("button", { name: "Add a row", exact: true }),
  ).toBeFocused();
  await expect(panel).toHaveCount(0);

  // The rest of a line still opens its row.
  await main.getByRole("button", { name: "Remove filter" }).click();
  await line("Walls").getByText("Walls", { exact: true }).click();
  await expect(panel.getByRole("heading", { name: "Walls" })).toBeVisible();
});

// An arrow pressed between a drawing and what that leaves for after, as happens
// on a slow machine, goes to the next line all the same.
test("the keyboard goes from line to line while a list is drawn again", async ({
  page,
}) => {
  const { tableId } = await openCards(page, "Arrow Presser", []);
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 60 }, (_, at) => ({
      name: `Task ${String(at + 1).padStart(3, "0")}`,
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Lines",
    viewType: "list",
    config: {},
  });
  await page.reload();
  await page.getByRole("link", { name: "Lines", exact: true }).click();
  const tree = page.getByRole("tree", { name: "Rows" });
  const line = (name: string) =>
    tree.getByRole("treeitem", { name: new RegExp(`^${name}`) });
  await line("Task 001").focus();
  await page.keyboard.press("End");
  await expect(line("Task 060")).toBeFocused();

  await tree.evaluate(async (list) => {
    const after = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));
    // Each piece of work takes its whole turn: the next one waits for another.
    const now = performance.now.bind(performance);
    let slow = 0;
    performance.now = () => now() + (slow += 3);
    let left: (() => void) | undefined;
    const post = Reflect.get(MessagePort.prototype, "postMessage") as (
      ...sent: unknown[]
    ) => void;
    MessagePort.prototype.postMessage = function (...sent: unknown[]) {
      Reflect.apply(post, this, sent);
      left?.();
    };
    let over = list.parentElement;
    while (over && !/auto/.test(getComputedStyle(over).overflowY)) {
      over = over.parentElement;
    }
    for (let press = 0; press < 6; press += 1) {
      // A list is drawn once more when it has come to rest.
      over?.scrollBy(0, press % 2 ? 3 : -3);
      await after(120);
      let turns = press % 3;
      await Promise.race([
        after(600),
        new Promise<void>((resolve) => {
          left = () => {
            if (turns === 0) resolve();
            turns -= 1;
          };
        }),
      ]);
      left = undefined;
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
    }
  });
  await expect(line("Task 054")).toBeFocused();
});

// Its row sorted far from there, or its field gone, a line keeps the keyboard.
test("a line changed keeps the keyboard wherever its row goes", async ({
  page,
}) => {
  const { tableId } = await openCards(page, "Line Sorter", [
    {
      name: "size",
      label: "Size",
      fieldType: "single_select",
      config: options("Small", "Large"),
    },
  ]);
  const day = (at: number) =>
    new Date(Date.UTC(2026, 0, 1 + at)).toISOString().slice(0, 10);
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 150 }, (_, at) => ({
      name: `Task ${String(at + 1).padStart(3, "0")}`,
      size: "Small",
      due: day(at),
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "By day",
    viewType: "list",
    config: {
      cardFields: ["size", "due"],
      sort: [{ column: "due", direction: "asc" }],
    },
  });
  await page.reload();
  await page.getByRole("link", { name: "By day", exact: true }).click();
  const tree = page.getByRole("tree", { name: "Rows" });
  const line = (name: string) =>
    tree.getByRole("treeitem", { name: new RegExp(`^${name} `) });
  const first = line("Task 001");
  const actions = first.getByRole("button", { name: "Actions for Task 001" });

  await actions.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Due" }).focus();
  await page.keyboard.press("Enter");
  const due = page.getByRole("dialog", { name: "Due" });
  await expect(due.getByRole("spinbutton", { name: /day/ })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("2031");
  await page.keyboard.press("Enter");
  await expect(actions).toBeFocused();
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Elsewhere", due: day(3) }],
  });
  await expect(line("Elsewhere")).toBeVisible();
  // Last of all now, and the arrow goes on from there.
  await expect(first).not.toBeInViewport();
  await expect(actions).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(line("Task 150")).toBeFocused();
  await expect(line("Task 150")).toBeInViewport();

  // Someone deletes the field one is choosing in: back to the line.
  await line("Task 149").getByRole("button", { name: "Size Small" }).click();
  await expect(page.getByRole("dialog", { name: "Size" })).toBeVisible();
  await send(page, "catalog.deleteColumn", { tableId, name: "size" });
  await expect(page.getByRole("dialog", { name: "Size" })).toHaveCount(0);
  await expect(line("Task 149")).toBeFocused();
});
