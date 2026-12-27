import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session: what it answered. */
async function send(page: Page, path: string, data: unknown): Promise<unknown> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  const body = await response.text();
  expect(response.ok(), body).toBe(true);
  return (JSON.parse(body) as { result: { data: unknown } }).result.data;
}

test("a funnel says how many rows reached each step of a list", async ({
  page,
}) => {
  await signUpWithTable(page, "Funnel Reader");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  // Five rows to do, two in progress, one done: eight reached the first
  // step, three the second, one the last.
  await send(page, "rows.insertMany", {
    tableId,
    rows: ["To do", "In progress"].flatMap((status, place) =>
      Array.from({ length: [5, 2][place] ?? 0 }, (_, index) => ({
        name: `${status} ${String(index)}`,
        status,
      })),
    ),
  });
  const done = (await send(page, "rows.insert", {
    tableId,
    values: { name: "Finished", status: "Done" },
  })) as { id: string };
  await page.getByRole("link", { name: "Dashboards" }).click();
  await page.getByLabel("New dashboard").fill("Board");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Add a widget" }).click();
  const form = page.getByRole("dialog", { name: "Add a widget" });
  await form.getByLabel("Type", { exact: true }).selectOption("Chart");
  // A measure no step can add up is given up with the bars it was for.
  await form.getByLabel("Measure", { exact: true }).selectOption("Filled");
  await form.getByLabel("Style", { exact: true }).selectOption("Funnel");
  await expect(form.getByLabel("Steps", { exact: true })).toHaveValue("status");
  await expect(form.getByLabel("Series (optional)")).toHaveCount(0);
  await expect(form.getByLabel("Order", { exact: true })).toHaveCount(0);
  await expect(
    form.getByLabel("Measure", { exact: true }).getByRole("option"),
  ).toHaveText(["Row count", "Filled", "Sum"]);
  await form.getByLabel("Measure", { exact: true }).selectOption("Row count");
  await expect(
    form.getByText(/counts the rows at it or past it/),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await form.getByLabel("Title", { exact: true }).fill("From start to end");
  await form.getByRole("button", { name: "Add", exact: true }).click();

  const funnel = page.getByRole("table", { name: "From start to end" });
  const lines = funnel.getByRole("row");
  /** The table as it reads, a line at a time, its spaces plain. */
  const read = () =>
    lines.evaluateAll((rows) =>
      rows.map((row) =>
        Array.from(row.children, (cell) =>
          cell.textContent.replaceAll("\u00a0", " "),
        ),
      ),
    );
  await expect.poll(read).toEqual([
    ["Step", "Number", "Of previous", "Of first"],
    ["To do", "8", "—", "—"],
    ["In progress", "3", "37.5 %", "37.5 %"],
    ["Done", "1", "33.3 %", "12.5 %"],
  ]);
  expect(await accessibilityViolations(page)).toEqual([]);

  // The last row done is put back: nothing reached the end any more.
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: done.id, values: { status: "To do" } }],
  });
  await expect(lines).toHaveCount(3);
  await expect(page.getByText("Not reached yet: Done.")).toBeVisible();

  // On a phone the page does not grow wider than its window.
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(funnel).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(await accessibilityViolations(page)).toEqual([]);
});
