import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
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
      rows: ["Roof", "Walls", "Doors"].map((name) => ({
        name,
        step: "To do",
        tags: ["A"],
        due: "2026-03-10",
        paid: false,
      })),
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const [roof, , doors] = (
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

  // On a phone's cards, a row that goes takes no other in its place under the
  // editor that was open on it.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole("link", { name: "Grid", exact: true }).click();
  const row = (name: string) =>
    main.getByRole("listitem").filter({ hasText: name });
  await row("Walls").getByRole("button", { name: "Actions for Walls" }).click();
  await page.getByRole("menuitem", { name: "Tags" }).click();
  await expect(tags).toBeVisible();
  await send(page, "rows.deleteMany", { tableId, rowIds: [roof] });
  await expect(row("Roof")).toHaveCount(0);
  await expect(tags).toHaveCount(0);
  await expect(row("Doors").getByText("L", { exact: true })).toBeVisible();
});
