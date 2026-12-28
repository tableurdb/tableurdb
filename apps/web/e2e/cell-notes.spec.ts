/**
 * What is said of one cell, and what it held (ADR 0248): from the cell's
 * menu, from the keyboard, and from the row's panel.
 */
import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** One call of the API as the page's own session. */
async function send<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

const cellOf = (page: Page, row: string, column: string) =>
  page
    .getByRole("row")
    .filter({ hasText: row })
    .locator(`[role="gridcell"][data-column="${column}"]`);
const panelOf = (page: Page) =>
  page.getByRole("complementary", { name: "Row details" });

/** A table of two rows, the first one's notes written, then corrected. */
async function open(page: Page, name: string) {
  await signUpWithTable(page, name);
  const tableId = /\/t\/([0-9a-f-]+)/.exec(page.url())?.[1] ?? "";
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Alpha", notes: "First" }, { name: "Bravo" }],
  });
  const rowId = ids[0] ?? "";
  const write = (values: Record<string, string>) =>
    send(page, "rows.updateMany", { tableId, updates: [{ rowId, values }] });
  await write({ name: "Alpha 1" });
  await write({ notes: "Second" });
  await page.reload();
  await expect(cellOf(page, "Alpha 1", "notes")).toHaveText("Second");
  return { tableId, rowId };
}

test("a cell is commented from its menu, marked while the thread is open", async ({
  page,
}) => {
  await open(page, "Cell Notes");
  const cell = cellOf(page, "Alpha 1", "notes");
  const panel = panelOf(page);
  const mark = cell.locator("[data-commented]");
  await expect(mark).toHaveCount(0);

  await cell.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Comment on this cell…" }).click();
  // The keyboard is in the box, on that cell.
  const box = panel.getByRole("textbox", { name: "Comment on Notes" });
  await expect(box).toBeFocused();
  await expect(panel.getByLabel("About")).toHaveValue("notes");
  await page.keyboard.type("Which one is right?");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel.getByText("Which one is right?")).toBeVisible();
  await expect(mark).toBeVisible();
  await expect(cell).toHaveAccessibleName("Notes: Second, 1 comment");
  expect(await accessibilityViolations(page)).toEqual([]);

  // The whole row's comments say what each is about.
  await panel.getByLabel("About").selectOption({ label: "The whole row" });
  await expect(panel.getByText("On Notes", { exact: true })).toBeVisible();
  // Another field's have none.
  await panel.getByLabel("About").selectOption({ label: "Name" });
  await expect(panel.getByText("No comments")).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("grid")).toBeFocused();

  // Found again from the cell, and settled: the mark goes.
  await cell.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Comments on this cell (1)" })
    .click();
  await expect(panel.getByText("Which one is right?")).toBeVisible();
  await panel.getByRole("button", { name: "Resolve" }).click();
  await expect(panel.getByRole("button", { name: "Reopen" })).toBeVisible();
  await expect(mark).toHaveCount(0);
  await expect(cell).toHaveAccessibleName("Notes: Second");
});

test("a cell is commented from the keyboard, and from the row's panel", async ({
  page,
}) => {
  await open(page, "Cell Keys");
  const panel = panelOf(page);
  await cellOf(page, "Bravo", "name").click();
  await page.keyboard.press("Shift+F2");
  await expect(
    panel.getByRole("textbox", { name: "Comment on Name" }),
  ).toBeFocused();
  await page.keyboard.type("Begun");
  // What was begun on a cell is found again on it.
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await cellOf(page, "Bravo", "status").click();
  await page.keyboard.press(" ");
  await expect(
    panel.getByRole("textbox", { name: "Comment on Name" }),
  ).toHaveValue("Begun");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(panel.getByText("Begun", { exact: true })).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "1 comment on Name" }),
  ).toBeVisible();

  // From a field's own line, another tab open.
  await panel.getByRole("tab", { name: "History" }).click();
  await panel.getByText("Status", { exact: true }).first().hover();
  await panel.getByRole("button", { name: "Comment on Status" }).click();
  const onStatus = panel.getByRole("textbox", { name: "Comment on Status" });
  await expect(onStatus).toBeFocused();

  // Words begun as a reply, taken to another field, answer that thread no more.
  await panel.getByLabel("About").selectOption({ label: "Name" });
  await panel.getByRole("button", { name: "Reply" }).click();
  await page.keyboard.type("For its status");
  await expect(panel.getByText(/^Reply to/)).toBeVisible();
  await panel.getByLabel("About").selectOption({ label: "Status" });
  await expect(onStatus).toHaveValue("For its status");
  await expect(panel.getByText(/^Reply to/)).toHaveCount(0);
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "1 comment on Status" }),
  ).toBeVisible();
});

test("a row's comments are followed, and no longer", async ({ page }) => {
  await open(page, "Row Follower");
  const panel = panelOf(page);
  await cellOf(page, "Bravo", "name").click();
  await page.keyboard.press(" ");
  const follow = panel.getByRole("button", { name: "Follow" });
  await expect(follow).toHaveAttribute("aria-pressed", "false");
  await follow.focus();
  await page.keyboard.press("Enter");
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await expect(
    panel.getByText("You are told of every comment on this row."),
  ).toBeVisible();
  await expect(follow).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Kept, and of the row, not of one of its fields.
  await page.reload();
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await panel.getByLabel("About").selectOption({ label: "Name" });
  await expect(follow).toHaveCount(0);
  await panel.getByLabel("About").selectOption({ label: "The whole row" });
  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed", "false");
});

test("a cell's history holds what changed it alone, and puts a value back", async ({
  page,
}) => {
  await open(page, "Cell Past");
  const cell = cellOf(page, "Alpha 1", "notes");
  await cell.click({ button: "right" });
  await page.getByRole("menuitem", { name: "History of this cell" }).click();
  const panel = panelOf(page);
  const history = panel.getByRole("tabpanel", { name: "History" });
  await expect(panel.getByLabel("About")).toHaveValue("notes");
  // Corrected, and first written with its row; the name's change is not here.
  await expect(history.getByRole("listitem").getByText("First")).toHaveCount(2);
  await expect(history.getByText("created the row")).toBeVisible();
  await expect(history).not.toContainText("Alpha 1");
  await expect(
    history.getByRole("button", { name: "Put the row back" }),
  ).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  await history.getByRole("button", { name: "Put this value back" }).click();
  await expect(cell).toHaveText("First");
  await expect(history.getByText("put back")).toBeVisible();
  // The whole row's own history is a choice away.
  await panel.getByLabel("About").selectOption({ label: "The whole row" });
  await expect(history).toContainText("Alpha 1");
});

test("a phone's row says what is said of each field", async ({ page }) => {
  const { tableId, rowId } = await open(page, "Cell Phone");
  await send(page, "rows.addComment", {
    tableId,
    rowId,
    body: "Too short",
    field: "notes",
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`${page.url().split("?")[0] ?? ""}?row=${rowId}`);
  const sheet = page.getByRole("dialog", { name: "Row details" });
  await sheet.getByRole("button", { name: "1 comment on Notes" }).click();
  await expect(sheet.getByText("Too short")).toBeVisible();
  await expect(
    sheet.getByRole("textbox", { name: "Comment on Notes" }),
  ).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);
});
