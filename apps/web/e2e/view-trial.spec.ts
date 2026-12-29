import { expect, test, type Page } from "./journey";
import { accessibilityViolations, answered, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

const firstRow = (page: Page) =>
  page.locator('[role="gridcell"][data-column="name"]').first();

test("a view is set for oneself alone, then given up or saved for everyone", async ({
  page,
}) => {
  await signUpWithTable(page, "View Trier");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Chair" }, { name: "Lamp" }, { name: "Table" }],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Second",
    viewType: "grid",
  });
  await page.reload();
  const views = page.getByRole("navigation", { name: "Views" });
  await expect(firstRow(page)).toHaveText("Chair");
  // Whoever else has the view open.
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(firstRow(other)).toHaveText("Chair");

  // The tool says whom it changes the view for, and offers the reader alone.
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  const tool = page.getByRole("dialog");
  await expect(
    tool.getByText("Everyone sees this view as you set it."),
  ).toBeVisible();
  await tool.getByRole("button", { name: "Set it for me alone" }).click();
  await expect(tool.getByText(/^Shown to you alone/)).toBeVisible();
  await tool.getByRole("button", { name: "Add a sort" }).click();
  await tool.getByLabel("Order").selectOption({ label: "Z → A" });
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(firstRow(page)).toHaveText("Table");
  await other.reload();
  await expect(firstRow(other)).toHaveText("Chair");

  // Theirs through the other views and back, until they give it up.
  await views.getByRole("link", { name: "Second" }).click();
  await expect(firstRow(page)).toHaveText("Chair");
  await views.getByRole("link", { name: "Grid", exact: true }).click();
  await expect(firstRow(page)).toHaveText("Table");
  const mark = page.getByRole("button", { name: "For you alone" });
  await mark.click();
  const choice = page.getByRole("dialog", { name: "For you alone" });
  await expect(choice.getByText(/leave the table/)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await choice
    .getByRole("button", { name: "Go back to the saved view" })
    .click();
  await expect(firstRow(page)).toHaveText("Chair");
  await expect(mark).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The keyboard is left on the bar, its mark gone.
  await expect(
    page.getByRole("button", { name: "Filter", exact: true }),
  ).toBeFocused();

  // A filter tried, then saved: the view is so for whoever opens it.
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await tool.getByRole("button", { name: "Set it for me alone" }).click();
  await tool.getByRole("button", { name: "Add a condition" }).click();
  await tool.getByLabel("Value").fill("Lamp");
  await tool.getByRole("button", { name: "Apply" }).click();
  await expect(firstRow(page)).toHaveText("Lamp");
  await other.reload();
  await expect(firstRow(other)).toHaveText("Chair");
  await mark.click();
  const saved = answered(page, "catalog.updateView");
  await choice.getByRole("button", { name: "Save for everyone" }).click();
  await saved;
  await expect(mark).toHaveCount(0);
  await expect(firstRow(page)).toHaveText("Lamp");
  await other.reload();
  await expect(firstRow(other)).toHaveText("Lamp");

  // On a phone the mark is a sign alone, and the bar holds in the screen.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole("button", { name: "1 filter" }).click();
  await page.getByRole("button", { name: "Set it for me alone" }).click();
  await page.keyboard.press("Escape");
  await expect(mark).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
});

test("a view takes the settings of another, those left aside staying its own", async ({
  page,
}) => {
  await signUpWithTable(page, "View Taker");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Chair" }, { name: "Lamp" }, { name: "Table" }],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Reversed",
    viewType: "grid",
    config: {
      sort: [{ column: "name", direction: "desc" }],
      hiddenFields: ["notes"],
      rowHeight: "tall",
    },
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "By month",
    viewType: "calendar",
  });
  await page.reload();
  await expect(firstRow(page)).toHaveText("Chair");
  const notes = page.getByRole("columnheader", { name: "Notes" });
  await expect(notes).toBeVisible();

  await page.getByRole("button", { name: "View actions" }).click();
  await page
    .getByRole("menuitem", { name: "Take another view's settings" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Take another view's settings",
  });
  // It opens on the first view that differs, and lists what does.
  await expect(dialog.getByLabel("View", { exact: true })).toHaveValue(/.+/);
  await expect(dialog.getByRole("checkbox")).toHaveCount(3);
  await expect(
    dialog.getByText("Everyone sees this view as you set it."),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  // One set alike has nothing to give.
  await dialog
    .getByLabel("View", { exact: true })
    .selectOption({ label: "By month" });
  await expect(dialog.getByText(/^Both views are set alike/)).toBeVisible();
  const take = dialog.getByRole("button", { name: "Apply" });
  await expect(take).toBeDisabled();
  await dialog
    .getByLabel("View", { exact: true })
    .selectOption({ label: "Reversed" });
  await dialog.getByLabel("Fields shown, and their order").click();
  const saved = answered(page, "catalog.updateView");
  await take.click();
  await saved;
  await expect(dialog).toHaveCount(0);
  await expect(firstRow(page)).toHaveText("Table");
  await expect(notes).toBeVisible();
  await page.reload();
  await expect(firstRow(page)).toHaveText("Table");

  // From the other side: a view with no sort takes this one's off.
  const views = page.getByRole("navigation", { name: "Views" });
  await views.getByRole("link", { name: "By month" }).click();
  await page.getByRole("button", { name: "View actions" }).click();
  await page.setViewportSize({ width: 320, height: 640 });
  await page
    .getByRole("menuitem", { name: "Take another view's settings" })
    .click();
  await expect(dialog.getByLabel("Order of the rows")).toBeChecked();
  // A calendar has no widths, nor rows to group.
  await expect(dialog.getByLabel("Column widths and row height")).toHaveCount(
    0,
  );
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
});
