import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session: what it answered. */
async function send(page: Page, path: string, data: unknown): Promise<string> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  const body = await response.text();
  expect(response.ok(), body).toBe(true);
  return (JSON.parse(body) as { result: { data: { id: string } } }).result.data
    .id;
}

const drawn = (page: Page) =>
  page.getByRole("article").getByRole("heading", { level: 2 });

test("a dashboard starts from a table, with the figures its fields give", async ({
  page,
}) => {
  await signUpWithTable(page, "Ready Maker");
  const [, baseId = ""] = /\/b\/([0-9a-f-]{36})\//.exec(page.url()) ?? [];
  const tableId = await send(page, "catalog.createTable", {
    baseId,
    name: "Requests",
    columns: [
      { name: "title", label: "Title", fieldType: "text" },
      { name: "due", label: "Due", fieldType: "date" },
      { name: "amount", label: "Amount", fieldType: "number" },
    ],
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "stage",
    label: "Stage",
    fieldType: "single_select",
    config: { options: ["Open", "Closed"] },
  });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { title: "R-1", due: "2026-03-02", amount: 10, stage: "Open" },
      { title: "R-2", due: "2026-03-20", amount: 20, stage: "Open" },
      { title: "R-3", due: "2026-04-05", amount: 30, stage: "Closed" },
    ],
  });

  // From the table's page: its name is given, and what it starts from.
  await page.goto(`/b/${baseId}/t/${tableId}`);
  await page.getByRole("button", { name: "Data", exact: true }).click();
  await page.getByRole("menuitem", { name: "Make a dashboard" }).click();
  const name = page.getByRole("textbox", { name: "New dashboard" });
  const start = page.getByRole("combobox", { name: "Starting point" });
  await expect(name).toHaveValue("Requests");
  await expect(start).toHaveValue(tableId);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Create", exact: true }).click();

  await expect(
    page.getByRole("heading", { name: "Requests", level: 1 }),
  ).toBeVisible();
  await expect(drawn(page)).toHaveText([
    "Requests",
    "Sum · Amount",
    "Requests by Due",
    "Requests by Stage",
    "Requests · Amount",
  ]);
  const figure = (title: string) =>
    page.getByRole("article").filter({
      has: page.getByRole("heading", { name: title, exact: true, level: 2 }),
    });
  await expect(figure("Requests")).toContainText("3");
  await expect(figure("Sum · Amount")).toContainText("60");
  await expect(
    page.getByRole("img", { name: "Requests by Stage" }).locator("svg"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // From the list, a name typed is kept whatever it starts from.
  await page.goto(`/b/${baseId}/dashboards`);
  await expect(name).toHaveValue("");
  await expect(start).toHaveValue("");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const refused = page.getByText("Give the dashboard a name.");
  await expect(refused).toBeVisible();
  await start.selectOption({ label: "Requests" });
  await expect(refused).toHaveCount(0);
  // One is called so already: the next free name is given.
  await expect(name).toHaveValue("Requests (2)");
  await name.fill("");
  await start.selectOption({ label: "Samples" });
  await expect(name).toHaveValue("Samples");
  await name.fill("Second look");
  await start.selectOption({ label: "An empty page" });
  await expect(name).toHaveValue("Second look");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Second look", level: 1 }),
  ).toBeVisible();
  await expect(drawn(page)).toHaveCount(0);
});
