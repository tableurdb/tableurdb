import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

const tableOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

/** Calls the server as the page's session. */
async function call<Answer = { id: string }>(
  page: Page,
  path: string,
  data: unknown,
): Promise<Answer> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: Answer } }).result.data;
}

type Row = Record<string, unknown> & { id: string };

/** The rows as the server holds them. */
async function readRows(page: Page): Promise<Row[]> {
  const input = encodeURIComponent(
    JSON.stringify({
      tableId: tableOf(page),
      offset: 0,
      limit: 100,
      timeZone: "UTC",
    }),
  );
  const response = await page.request.get(`/trpc/rows.read?input=${input}`);
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: { rows: Row[] } } })
    .result.data.rows;
}

/** What a field holds, row by row, as the server has it. */
const held = async (page: Page, field: string) =>
  (await readRows(page)).map((row) => row[field] ?? null);

const cell = (page: Page, row: number, field: string) =>
  page.locator(`[role="gridcell"][data-column="${field}"]`).nth(row);

type Carried = { text?: string; html?: string; files?: string[] };

/**
 * Pastes on the sheet what a clipboard would hold. Only Chromium lets a page
 * write one: the event is the same in the three browsers, and Firefox takes
 * what it holds from its property alone.
 */
async function paste(page: Page, carried: Carried) {
  await page.getByRole("grid").evaluate((grid, { text, html, files }) => {
    const data = new DataTransfer();
    if (text !== undefined) data.setData("text/plain", text);
    if (html !== undefined) data.setData("text/html", html);
    for (const name of files ?? [])
      data.items.add(new File([`In ${name}`], name, { type: "text/plain" }));
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "clipboardData", { value: data });
    grid.dispatchEvent(event);
  }, carried);
}

test("a picture pasted over cells leaves them as they are", async ({
  page,
  browserName,
}) => {
  await signUpWithTable(page, "Paula Picture");
  const tableId = tableOf(page);
  await call(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Alpha" }, { name: "Bravo" }, { notes: "Unnamed" }],
  });
  await page.reload();
  await cell(page, 0, "name").click();
  await cell(page, 1, "name").click({ modifiers: ["Shift"] });
  const said = page.getByText(
    "Nothing was pasted: what was copied holds no text",
  );
  await paste(page, { files: ["screen.png"] });
  await expect(said).toBeVisible();
  // One copied from a page comes as its address too, and still no text.
  await paste(page, { html: "<img alt=''>", files: ["screen.png"] });
  await expect(said).toHaveCount(2);
  expect(await accessibilityViolations(page)).toEqual([]);
  expect((await held(page, "name")).slice(0, 2)).toEqual(["Alpha", "Bravo"]);

  // An empty cell copied empties the one it is pasted on, as it did. Firefox
  // gives no clipboard to a page that no one is in front of.
  if (browserName === "firefox") return;
  await cell(page, 2, "name").click();
  await page.keyboard.press("ControlOrMeta+c");
  await cell(page, 1, "name").click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect
    .poll(async () => (await held(page, "name")).slice(0, 2))
    .toEqual(["Alpha", null]);
});
