// What one did is taken back, and nothing of what someone else has done since:
// two people are at one table here, one on the page and one elsewhere.
import { expect, test, type Browser, type Locator, type Page } from "./journey";
import {
  accessibilityViolations,
  answered,
  fitsAPhone,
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
// Those of the table's bar: a notice has its own.
const undo = (page: Page): Locator => page.getByLabel("Undo", { exact: true });
const redo = (page: Page): Locator => page.getByLabel("Redo", { exact: true });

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
