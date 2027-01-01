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

test("a figure of a period is shown beside the one before", async ({
  page,
}) => {
  const { baseId, tableId, boardId } = await orders(page, "Period Reader");
  /** So many days from now, where the page is. */
  const day = (away: number) =>
    page.evaluate((days) => {
      const at = new Date();
      at.setDate(at.getDate() + days);
      return new Intl.DateTimeFormat("sv-SE").format(at);
    }, away);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { title: "T-1", region: "North", due: await day(0), amount: 75 },
      { title: "T-2", region: "North", due: await day(1), amount: 900 },
      { title: "Y-1", region: "North", due: await day(-1), amount: 60 },
      { title: "Y-2", region: "South", due: await day(-1), amount: 40 },
    ],
  });
  await send(page, "dashboards.update", {
    dashboardId: boardId,
    filters: [
      { id: "when", label: "When", fields: [{ tableId, column: "due" }] },
    ],
  });
  await page.goto(`/b/${baseId}/dashboards/${boardId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Add a widget" }).first().click();
  const form = page.getByRole("dialog", { name: "Add a widget" });
  await form.getByLabel("Title").fill("Spent");
  await form.getByLabel("Table").selectOption("Orders");
  await form.getByLabel("Measure", { exact: true }).selectOption("Sum");
  await form.getByLabel("Measured field").selectOption("Amount");
  await expect(form.getByLabel("Dated by")).toHaveCount(0);
  await form.getByLabel("Period").selectOption("Today");
  await form.getByLabel("Dated by").selectOption("Due");
  await form.getByLabel("Going up is").selectOption("Bad news");
  await expect(form.getByLabel("Compared with")).toHaveValue("");
  expect(await accessibilityViolations(page)).toEqual([]);
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await expect(form).toHaveCount(0);
  await page.goto(`/b/${baseId}/dashboards/${boardId}`);

  // What it is, how far from the day before, which way is better, in words.
  const spent = widget(page, "Spent");
  const lines = spent.getByRole("paragraph");
  await expect(lines).toHaveCount(4);
  await expect(lines.nth(1)).toHaveText("75");
  await expect(lines.nth(2)).toHaveText("25 % less: better");
  await expect(lines.nth(3)).toHaveText(/^\d.* · 100$/);
  // At its own size, nothing of it is left to scroll to.
  const hidden = () =>
    lines
      .first()
      .evaluate((line) =>
        [line.parentElement, line.parentElement?.parentElement].some(
          (box) =>
            box !== null &&
            box !== undefined &&
            (box.scrollHeight > box.clientHeight ||
              box.scrollWidth > box.clientWidth),
        ),
      );
  expect(await hidden()).toBe(false);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Either opens the rows it is worked out from.
  await spent.getByRole("link", { name: "100: see the rows" }).click();
  await expect(titles(page)).toHaveText(["Y-1", "Y-2"]);
  await expect(kept(page)).toHaveText(/^Only the rows behind Spent \(\d.*\)$/);
  await page.goBack();
  await spent.getByRole("link", { name: "75: see the rows" }).click();
  await expect(titles(page)).toHaveText(["T-1"]);

  // Days chosen for the whole dashboard are its period, and as many before
  // are the other's.
  const days = { when: { from: "2026-04-05", until: "2026-04-20" } };
  await page.goto(
    `/b/${baseId}/dashboards/${boardId}?filters=${encodeURIComponent(
      JSON.stringify(days),
    )}`,
  );
  await expect(lines.nth(1)).toHaveText("120");
  await expect(lines.nth(2)).toHaveText("500 % more: worse");
  await expect(lines.nth(3)).toHaveText(/ · 20$/);
  await expect(spent.getByText(/^Not filtered by/)).toHaveCount(0);
  await spent
    .getByRole("link", { name: "20: see the rows", exact: true })
    .click();
  await expect(titles(page)).toHaveText(["O-2"]);

  // Someone else changes the widget while the page is open: its next figure
  // is that of the widget as it is, and the days chosen still hold.
  await page.goBack();
  await expect(lines.nth(3)).toHaveText(/ · 20$/);
  const response = await page.request.get(
    `/trpc/dashboards.get?input=${encodeURIComponent(
      JSON.stringify({ dashboardId: boardId }),
    )}`,
  );
  const { result } = (await response.json()) as {
    result: { data: { widgets: { id: string }[] } };
  };
  const [{ id: widgetId } = { id: "" }] = result.data.widgets;
  const changed = (config: object) =>
    send(page, "dashboards.upsertWidget", {
      dashboardId: boardId,
      widgetId,
      title: "Spent",
      kind: "metric",
      config: { tableId, column: "amount", fn: "sum", ...config },
    });
  const sold = (amount: number) =>
    send(page, "rows.insertMany", {
      tableId,
      rows: [{ title: "New", due: "2026-04-08", amount }],
    });
  await changed({});
  await sold(1);
  await expect(lines).toHaveText(["121"]);
  await changed({ datedBy: "due", period: "month", against: "year_before" });
  await sold(2);
  await expect(lines).toHaveText([/2026$/, "123", / · nothing$/]);
});

// A figure and a chart are set beside what they are to reach.
test("a figure says how much of its goal is reached", async ({ page }) => {
  const { baseId, tableId, boardId } = await orders(page, "Goal Reader");
  const board = `/b/${baseId}/dashboards/${boardId}`;
  await page.goto(board);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Add a widget" }).first().click();
  const form = page.getByRole("dialog", { name: "Add a widget" });
  const add = form.getByRole("button", { name: "Add", exact: true });
  await form.getByLabel("Title").fill("Spent");
  await form.getByLabel("Table").selectOption("Orders");
  await form.getByLabel("Measure", { exact: true }).selectOption("Sum");
  await form.getByLabel("Measured field").selectOption("Amount");
  const goal = form.getByLabel("Goal (optional)");
  await goal.fill("much");
  await expect(goal).toHaveAccessibleDescription(
    "Write a number, or leave it empty.",
  );
  await expect(add).toBeDisabled();
  await goal.fill("1,250.5");
  await expect(goal).toHaveAccessibleDescription("Read as 1,250.5.");
  await goal.fill("200");
  await form.getByLabel("Name of the goal").fill("Budget");
  expect(await accessibilityViolations(page)).toEqual([]);
  await add.click();
  await expect(form).toHaveCount(0);
  // The five orders come to 150.
  const spent = widget(page, "Spent");
  await expect(spent.getByText("Budget: 75 % of 200")).toBeVisible();

  // Changed, it opens on what was typed, and may be taken off.
  await spent.getByRole("button", { name: /^Actions/ }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const edited = page.getByRole("dialog", { name: "Edit the widget" });
  await expect(edited.getByLabel("Goal (optional)")).toHaveValue("200");
  await expect(edited.getByLabel("Name of the goal")).toHaveValue("Budget");
  await edited.getByLabel("Goal (optional)").fill("");
  await expect(edited.getByLabel("Name of the goal")).toHaveCount(0);
  await edited.getByRole("button", { name: "Save", exact: true }).click();
  await expect(edited).toHaveCount(0);
  await expect(spent.getByText(/^Budget/)).toHaveCount(0);
  await expect(spent.getByText("150")).toBeVisible();

  // One of a period is for that period: the days chosen are not it.
  await send(page, "dashboards.update", {
    dashboardId: boardId,
    filters: [
      { id: "when", label: "When", fields: [{ tableId, column: "due" }] },
    ],
  });
  await send(page, "dashboards.upsertWidget", {
    dashboardId: boardId,
    title: "Monthly",
    kind: "metric",
    config: {
      ...{ tableId, column: "amount", fn: "sum", goal: "60" },
      ...{ datedBy: "due", period: "month" },
    },
  });
  await send(page, "dashboards.upsertWidget", {
    dashboardId: boardId,
    title: "By region",
    kind: "chart",
    config: {
      ...{ tableId, groupBy: "region", column: "amount", fn: "sum" },
      ...{ chartType: "bar_horizontal", goal: "80", goalName: "Aim" },
    },
  });
  await page.goto(board);
  const monthly = widget(page, "Monthly");
  await expect(monthly.getByText("Goal: 60", { exact: true })).toBeVisible();
  const chart = widget(page, "By region");
  await expect(chart.getByText("Aim: 80")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await chart.getByRole("button", { name: "Show the table of values" }).click();
  await expect(chart.getByText("Aim: 80")).toBeVisible();
  // What is read there is written whole, however long.
  await send(page, "rows.insert", {
    tableId,
    values: { region: "Far", amount: "12345678901234567.89" },
  });
  await expect(
    chart.getByRole("cell", { name: "12,345,678,901,234,567.89" }),
  ).toBeVisible();
  const chosen = { when: { from: "2026-03-01", until: "2026-03-31" } };
  await page.goto(
    `${board}?filters=${encodeURIComponent(JSON.stringify(chosen))}`,
  );
  await expect(monthly.getByText("30", { exact: true })).toBeVisible();
  await expect(monthly.getByText(/^Goal/)).toHaveCount(0);
});

// Its reader looks closer, or from further, and changes nothing for others.
test("a dashboard's reader chooses what its dates are grouped by", async ({
  page,
}) => {
  const { baseId, tableId, boardId, place } = await orders(page, "Date Reader");
  await place("Regions", "chart", { fn: "count_all", groupBy: "region" }, 0);
  const board = `/b/${baseId}/dashboards/${boardId}`;
  const dates = page.getByLabel("Dates grouped by");
  await page.goto(board);
  await expect(page.getByRole("img", { name: "Regions" })).toBeVisible();
  // Nothing to choose where nothing groups a date.
  await expect(dates).toHaveCount(0);

  const measure = { fn: "count_all", groupBy: "due", period: "month" };
  await place("Orders", "chart", { ...measure, goal: "4" }, 3);
  await place(
    "Kinds",
    "pivot",
    { fn: "count_all", rowsBy: "kind", columnsBy: "due" },
    6,
  );
  await page.reload();
  const chart = widget(page, "Orders");
  const lines = chart.getByRole("rowheader");
  await expect(dates).toHaveValue("");
  await expect(chart.getByText("Goal: 4")).toBeVisible();
  await chart.getByRole("button", { name: "Show the table of values" }).click();
  await expect(lines).toHaveText(["Mar 2026", "Apr 2026"]);
  const kinds = widget(page, "Kinds").getByRole("columnheader");
  // Five days, under what heads them; then four weeks.
  await expect(kinds).toHaveCount(8);

  await dates.selectOption("Week");
  await expect(page).toHaveURL(/[?&]dates=week/);
  await expect(lines).toHaveText([
    "2 Mar 2026",
    "9 Mar 2026",
    "16 Mar 2026",
    "23 Mar 2026",
    "30 Mar 2026",
    "6 Apr 2026",
  ]);
  // The goal of a month is none of a week's.
  await expect(chart.getByText(/^Goal/)).toHaveCount(0);
  await expect(kinds).toHaveCount(7);
  expect(await accessibilityViolations(page)).toEqual([]);

  // The rows of that week, and back to the weeks.
  await chart.getByRole("link", { name: "2", exact: true }).click();
  await expect(kept(page)).toContainText("Orders (6 Apr 2026");
  await expect(titles(page)).toHaveText(["O-4", "O-5"]);
  await kept(page).getByRole("link", { name: "Orders" }).click();
  await expect(dates).toHaveValue("week");
  await dates.selectOption("As set in each chart");
  await expect(page).not.toHaveURL(/dates=/);
  await expect(chart.getByText("Goal: 4")).toBeVisible();

  // Beside a filter: each is kept when the other is chosen, or cleared.
  await send(page, "dashboards.update", {
    dashboardId: boardId,
    filters: [
      { id: "kind", label: "Kind", fields: [{ tableId, column: "kind" }] },
    ],
  });
  await page.reload();
  await page.getByLabel("Kind", { exact: true }).fill("web");
  await expect(page).toHaveURL(/filters=/);
  await dates.selectOption("Quarter");
  await chart.getByRole("button", { name: "Show the table of values" }).click();
  await expect(lines).toHaveText(["Q1 2026", "Q2 2026"]);
  await expect(page).toHaveURL(/filters=/);
  await page.getByRole("button", { name: "Clear the filters" }).click();
  await expect(page).not.toHaveURL(/filters=/);
  await expect(dates).toHaveValue("quarter");
  await expect(lines).toHaveText(["Q1 2026", "Q2 2026"]);
});

// The bar already says what its reader would go and choose in the filters.
test("a mark filters its dashboard, or opens its rows", async ({ page }) => {
  const { baseId, tableId, boardId, place } = await orders(page, "Mark Reader");
  await place("All", "metric", { column: "amount", fn: "sum" }, 0);
  await place(
    "Regions",
    "chart",
    { chartType: "bar", fn: "count_all", groupBy: "region" },
    3,
  );
  await place(
    "Months",
    "pivot",
    {
      fn: "count_all",
      rowsBy: "due",
      rowsPeriod: "month",
      columnsBy: "region",
    },
    6,
  );
  await place("Kinds", "chart", { fn: "count_all", groupBy: "kind" }, 9);
  await send(page, "dashboards.update", {
    dashboardId: boardId,
    filters: ["region", "due"].map((column) => ({
      id: `by${column}`,
      label: column === "due" ? "Due" : "Region",
      fields: [{ tableId, column }],
    })),
  });
  await page.goto(`/b/${baseId}/dashboards/${boardId}`);
  const total = widget(page, "All").getByRole("link");
  await expect(total).toHaveText("150");

  const drawing = page.getByRole("img", { name: "Regions" }).locator("svg");
  await expect(drawing.getByText("North")).toBeVisible();
  const menu = page.getByRole("menu", { name: "North" });
  /** Presses the first bar, the tallest: North's, alone or beside South's. */
  const pressNorth = async () => {
    const box = await drawing.boundingBox();
    if (!box) throw new Error("no drawing");
    // The chart may still be growing its bars, or be read again.
    await expect(async () => {
      const alone = (await drawing.getByText("No value").count()) === 0;
      await page.mouse.click(
        box.x + box.width * (alone ? 0.55 : 0.25),
        box.y + box.height / 2,
      );
      await expect(menu).toBeVisible({ timeout: 1000 });
    }).toPass();
  };
  await pressNorth();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "See the rows",
    "Filter by “Region”: North",
  ]);
  expect(await accessibilityViolations(page)).toEqual([]);
  await menu.getByRole("menuitem", { name: /^Filter by/ }).click();
  await expect(total).toHaveText("60");
  const region = page.getByLabel("Region", { exact: true });
  await expect(region).toHaveValue("North");
  await expect(region).toHaveAccessibleDescription("Whole text");
  await expect(drawing.getByText("No value")).toHaveCount(0);

  // The same mark again takes it off; or its rows are seen.
  await pressNorth();
  await menu
    .getByRole("menuitem", { name: "Stop filtering by “Region”" })
    .click();
  await expect(total).toHaveText("150");
  await expect(region).toHaveValue("");
  await pressNorth();
  await menu.getByRole("menuitem", { name: "See the rows" }).press("Enter");
  await expect(kept(page)).toHaveText("Only the rows behind Regions (North)");
  await expect(titles(page)).toHaveText(["O-1", "O-2", "O-3"]);
  await page.goBack();

  // From the keyboard, the name of a line: the days of its month.
  const march = widget(page, "Months").getByRole("button", {
    name: "Mar 2026: filter by “Due”",
  });
  await march.press("Enter");
  await expect(total).toHaveText("30");
  await expect(page.getByLabel("Due: from")).toHaveValue("2026-03-01");
  await expect(page.getByLabel("Due: until")).toHaveValue("2026-03-31");
  await expect(march).toBeFocused();
  await expect(march).toHaveAttribute("aria-pressed", "true");
  await march.press("Enter");
  await expect(total).toHaveText("150");
  // A text typed is a part of one, as it was.
  await region.fill("ort");
  await expect(total).toHaveText("60");
  await expect(region).toHaveAccessibleDescription("");

  // No filter reads the kinds: their names are names, their bars open rows.
  const kinds = widget(page, "Kinds");
  await kinds.getByRole("button", { name: "Show the table of values" }).click();
  await expect(kinds.getByRole("rowheader")).toHaveText(["Shop", "Web"]);
  await expect(kinds.getByRole("rowheader").getByRole("button")).toHaveCount(0);
});
