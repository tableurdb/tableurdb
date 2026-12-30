import { expect, test, type Locator, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session: what it answered. */
async function send<T = { id: string }>(
  page: Page,
  path: string,
  data: unknown,
): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  const body = await response.text();
  expect(response.ok(), body).toBe(true);
  return (JSON.parse(body) as { result: { data: T } }).result.data;
}

const widget = (page: Page, title: string): Locator =>
  page.getByRole("article").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });
const kept = (page: Page) =>
  page.getByRole("group", { name: "Rows of a figure" });
/** The rows of the grid, by their title. */
const titles = (page: Page) =>
  page.locator('[role="gridcell"][data-column="title"]');

/** A base with one table of orders and a dashboard that draws them. */
async function orders(page: Page, name: string) {
  await signUpWithTable(page, name);
  const [, baseId = ""] = /\/b\/([0-9a-f-]{36})\//.exec(page.url()) ?? [];
  const table = await send(page, "catalog.createTable", {
    baseId,
    name: "Orders",
    columns: [
      { name: "title", label: "Title", fieldType: "text" },
      { name: "region", label: "Region", fieldType: "text" },
      { name: "kind", label: "Kind", fieldType: "text" },
      { name: "due", label: "Due", fieldType: "date" },
      { name: "amount", label: "Amount", fieldType: "number" },
    ],
  });
  const tableId = table.id;
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      ["O-1", "North", "Web", "2026-03-02", 10],
      ["O-2", "North", "Shop", "2026-03-20", 20],
      ["O-3", "North", "Web", "2026-04-05", 30],
      ["O-4", "South", "Web", "2026-04-06", 40],
      ["O-5", null, "Web", "2026-04-07", 50],
    ].map(([title, region, kind, due, amount]) => ({
      title,
      region,
      kind,
      due,
      amount,
    })),
  });
  const board = await send(page, "dashboards.create", { baseId, name: "Shop" });
  const place = (title: string, kind: string, config: object, x: number) =>
    send(page, "dashboards.upsertWidget", {
      dashboardId: board.id,
      title,
      kind,
      x,
      y: 0,
      w: 3,
      h: 5,
      config: { tableId, ...config },
    });
  return { baseId, tableId, boardId: board.id, place };
}

test("a figure opens the rows it is worked out from", async ({ page }) => {
  const { baseId, tableId, boardId, place } = await orders(page, "Row Reader");
  await place("All", "metric", { column: "amount", fn: "sum" }, 0);
  await place(
    "Regions",
    "chart",
    { chartType: "bar", fn: "count_all", groupBy: "region" },
    3,
  );
  await place(
    "Months",
    "chart",
    { chartType: "area", fn: "count_all", groupBy: "due", period: "month" },
    6,
  );
  await place(
    "Kinds",
    "pivot",
    { fn: "sum", column: "amount", rowsBy: "region", columnsBy: "kind" },
    9,
  );
  await send(page, "dashboards.update", {
    dashboardId: boardId,
    filters: [
      { id: "kind", label: "Kind", fields: [{ tableId, column: "kind" }] },
    ],
  });
  await page.goto(`/b/${baseId}/dashboards/${boardId}`);

  // A number, from the keyboard.
  const total = widget(page, "All").getByRole("link", {
    name: "150: see the rows",
  });
  await total.press("Enter");
  await expect(kept(page)).toHaveText(/^Only the rows behind All$/);
  await expect(titles(page)).toHaveText(["O-1", "O-2", "O-3", "O-4", "O-5"]);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Back to the dashboard by its name; a bar, pressed.
  await kept(page).getByRole("link", { name: "All", exact: true }).click();
  const drawing = page.getByRole("img", { name: "Regions" }).locator("svg");
  await expect(drawing.getByText("North")).toBeVisible();
  const box = await drawing.boundingBox();
  if (!box) throw new Error("no drawing");
  await expect
    .poll(async () => {
      // The tallest bar is the first: North has three of the five orders.
      await page.mouse.click(box.x + box.width * 0.25, box.y + box.height / 2);
      return page.url();
    })
    .toContain("/t/");
  await expect(kept(page)).toHaveText("Only the rows behind Regions (North)");
  await expect(titles(page)).toHaveText(["O-1", "O-2", "O-3"]);

  // A curve, pressed under its line: its month, the figure of the point.
  await page.goBack();
  const curve = page.getByRole("img", { name: "Months" }).locator("svg");
  await expect(curve).toBeVisible();
  const plot = await curve.boundingBox();
  if (!plot) throw new Error("no drawing");
  await expect
    .poll(async () => {
      await page.mouse.click(
        plot.x + plot.width * 0.85,
        plot.y + plot.height * 0.7,
      );
      return page.url();
    })
    .toContain("/t/");
  await expect(kept(page)).toContainText("Only the rows behind Months (Apr");
  await expect(titles(page)).toHaveText(["O-3", "O-4", "O-5"]);

  // What is chosen on the dashboard holds: in the figure, in its rows, and
  // on the way back.
  await page.goBack();
  const choices = page.getByRole("group", { name: "Filters of the dashboard" });
  await choices.getByLabel("Kind").fill("web");
  const cell = widget(page, "Kinds").getByRole("link", {
    name: "40",
    exact: true,
  });
  await expect(
    widget(page, "All").getByRole("link", { name: "130: see the rows" }),
  ).toBeVisible();
  await cell.first().press("Enter");
  await expect(kept(page)).toContainText("with the filters of the dashboard");
  await expect(titles(page)).toHaveText(["O-1", "O-3"]);
  await page.reload();
  await expect(titles(page)).toHaveText(["O-1", "O-3"]);
  // A row added there is one of them: it takes the values of its group.
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(titles(page)).toHaveCount(3);
  await page.reload();
  await expect(titles(page)).toHaveCount(3);
  await kept(page).getByRole("link", { name: "Kinds" }).click();
  await expect(choices.getByLabel("Kind")).toHaveValue("web");

  // The table whole again, and no trace of the figure in the address.
  await widget(page, "All").getByRole("link").click();
  await expect(titles(page)).toHaveText(["O-1", "O-3", "O-4", "O-5", ""]);
  await kept(page)
    .getByRole("link", { name: "Show all the rows of the view" })
    .click();
  await expect(titles(page)).toHaveCount(6);
  await expect(kept(page)).toHaveCount(0);
  expect(new URL(page.url()).search).toBe("");
});

test("the rows of a figure are all there, whatever the table's views leave out", async ({
  page,
  browser,
}) => {
  const { baseId, tableId, boardId, place } = await orders(page, "Row Finder");
  const listed = await page.request.get(
    `/trpc/catalog.views?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
  );
  const [grid] = (
    (await listed.json()) as {
      result: { data: { views: Array<{ id: string }> } };
    }
  ).result.data.views;
  await send(page, "catalog.updateView", {
    viewId: grid?.id,
    config: {
      filter: {
        conjunction: "and",
        conditions: [{ column: "region", op: "is", value: "South" }],
      },
    },
  });
  const all = await place(
    "All",
    "metric",
    { column: "title", fn: "count_all" },
    0,
  );
  await place(
    "South",
    "metric",
    { column: "title", fn: "count_all", viewId: grid?.id },
    3,
  );
  await place(
    "Regions",
    "chart",
    { chartType: "bar", fn: "count_all", groupBy: "region" },
    6,
  );
  const board = `/b/${baseId}/dashboards/${boardId}`;
  await page.goto(board);

  // The table's one view leaves rows out: not here, and for nobody else.
  await widget(page, "All").getByRole("link").click();
  await expect(titles(page)).toHaveCount(5);
  await expect(
    page.getByRole("button", { name: "For you alone" }),
  ).toBeVisible();
  const address = page.url();
  await kept(page)
    .getByRole("link", { name: "Show all the rows of the view" })
    .click();
  await expect(titles(page)).toHaveText(["O-4"]);
  // A figure of that view is of what it keeps.
  await page.goto(board);
  await widget(page, "South").getByRole("link").click();
  await expect(titles(page)).toHaveText(["O-4"]);

  // A calendar shows one month alone: what a figure reads of it opens on a
  // grid, by the calendar's filter, though it is set aside there; and stays
  // so from one view to the next.
  const days = await send(page, "catalog.createView", {
    tableId,
    name: "Days",
    viewType: "calendar",
    config: {
      filtersDisabled: true,
      filter: {
        conjunction: "and",
        conditions: [{ column: "region", op: "is", value: "North" }],
      },
    },
  });
  await place(
    "Days",
    "metric",
    { column: "title", fn: "count_all", viewId: days.id },
    9,
  );
  await page.goto(board);
  await widget(page, "Days").getByRole("link", { name: /^3:/ }).click();
  await expect(titles(page)).toHaveText(["O-1", "O-2", "O-3"]);
  const views = page.getByRole("navigation", { name: "Views" });
  await views.getByRole("link", { name: "Days" }).click();
  await expect(titles(page)).toHaveCount(0);
  await expect(kept(page)).toHaveText("Only the rows behind Days");
  await views.getByRole("link").first().click();
  await expect(titles(page)).toHaveText(["O-1", "O-2", "O-3"]);

  // From the keyboard, a chart's values are links in its table; they are
  // not while widgets are arranged.
  await page.goto(board);
  const regions = widget(page, "Regions");
  await regions
    .getByRole("button", { name: "Show the table of values" })
    .press("Enter");
  const values = regions.getByRole("table").getByRole("link");
  await expect(values).toHaveText(["3", "1", "1"]);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(values).toHaveCount(0);
  await expect(widget(page, "All").getByRole("link")).toHaveCount(0);
  await page.getByRole("button", { name: "Done editing" }).click();
  await values.nth(1).press("Enter");
  await expect(titles(page)).toHaveCount(1);

  // On a phone, what the page says of its rows stays within it.
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(kept(page)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });

  // A public link gives the figures, and leads to no row.
  const { token } = await send<{ token: string }>(
    page,
    "catalog.createDashboardShare",
    { dashboardId: boardId },
  );
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.72" },
  });
  const visitor = await context.newPage();
  await visitor.goto(new URL(`/s/d/${token}`, page.url()).href);
  await expect(widget(visitor, "All")).toContainText("5");
  await expect(widget(visitor, "All").getByRole("link")).toHaveCount(0);
  await context.close();

  // A figure gone since: the table is shown, and says it is whole.
  await send(page, "dashboards.deleteWidget", {
    dashboardId: boardId,
    widgetId: all.id,
  });
  // So does an address cut short on its way.
  await page.goto(`${address.split("?")[0] ?? ""}?behind=%7B%22dashboard`);
  await expect(kept(page).getByRole("status")).toBeVisible();
  await expect(titles(page)).toHaveText(["O-4"]);
  await page.goto(address);
  await expect(kept(page).getByRole("status")).toHaveText(
    "The figure this address names cannot be found: these are the rows of the view.",
  );
});
