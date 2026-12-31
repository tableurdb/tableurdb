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

async function read<T>(page: Page, path: string, input: unknown): Promise<T> {
  const asked = encodeURIComponent(JSON.stringify(input));
  const response = await page.request.get(`/trpc/${path}?input=${asked}`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

const widget = (page: Page, title: string): Locator =>
  page.getByRole("article").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });

/**
 * The next page opened here is told of what changes in these channels. Until
 * then, a clock moved ahead of the server's makes it say that it has read for
 * that long, and missed what was written before it opened.
 */
async function followed(page: Page, channels: string[]) {
  const link = await page.waitForEvent("websocket");
  const left = new Set(channels);
  await link.waitForEvent("framereceived", ({ payload }) => {
    const said = JSON.parse(String(payload)) as Record<string, unknown>;
    if (said["type"] === "subscribed") left.delete(String(said["channel"]));
    return left.size === 0;
  });
}

/** What the server answers whoever asked too much this minute. */
const TOO_MANY = {
  error: {
    message: "rate_limited",
    code: -32029,
    data: { httpStatus: 429, reason: { code: "rate_limited" } },
  },
};

/** Has one widget's figure refused for a moment, and nothing else of the page. */
async function refuseFigure(page: Page, id: string) {
  await page.route(
    /\/trpc\/[^?]*(dashboardWidget|widgetData)/,
    async (route) => {
      const { searchParams } = new URL(route.request().url());
      const asked = searchParams.get("input") ?? "";
      if (!asked.includes(id)) return route.continue();
      // Asked alone in the app, among the others of its batch on a link.
      if (!searchParams.has("batch")) {
        return route.fulfill({ status: 429, json: TOO_MANY });
      }
      const calls = Object.values(JSON.parse(asked) as object);
      const answers = (await (await route.fetch()).json()) as object[];
      return route.fulfill({
        status: 207,
        json: answers.map((given, place) =>
          JSON.stringify(calls[place]).includes(id) ? TOO_MANY : given,
        ),
      });
    },
  );
}

/** A window of someone who is not signed in, at an address of their own. */
const elsewhere = {
  ignoreHTTPSErrors: true,
  extraHTTPHeaders: { "x-forwarded-for": "198.51.100.71" },
};

test("a dashboard's link shows its figures to anyone, and none of its rows", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Dora Sharer");
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  await send(page, "catalog.addColumn", {
    tableId,
    name: "amount",
    label: "Amount",
    fieldType: "number",
  });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Chair", status: "To do", amount: 10 },
      { name: "Lamp", status: "Done", amount: 200 },
      { name: "Table", status: "Done", amount: 3000 },
    ],
  });
  const views = await page.request.get(
    `/trpc/catalog.views?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
  );
  const [grid] = (
    (await views.json()) as {
      result: { data: { views: Array<{ id: string }> } };
    }
  ).result.data.views;
  const board = await send(page, "dashboards.create", {
    baseId,
    name: "Shop",
  });
  const place = (
    title: string,
    kind: string,
    config: object,
    spot: { x: number; y: number; w: number },
  ) =>
    send(page, "dashboards.upsertWidget", {
      dashboardId: board.id,
      title,
      kind,
      ...spot,
      h: 4,
      config: { tableId, ...config },
    });
  await place(
    "Every order",
    "view_embed",
    { viewId: grid?.id },
    { x: 0, y: 0, w: 12 },
  );
  await place(
    "Sales",
    "metric",
    { column: "amount", fn: "sum" },
    { x: 0, y: 4, w: 4 },
  );
  await place("By state", "chart", { groupBy: "status" }, { x: 4, y: 4, w: 4 });
  await place(
    "Sales by state",
    "pivot",
    { rowsBy: "status", column: "amount", fn: "sum" },
    { x: 8, y: 4, w: 4 },
  );
  await send(page, "dashboards.update", {
    dashboardId: board.id,
    filters: [
      {
        id: "state",
        label: "State",
        fields: [{ tableId, column: "status" }],
      },
    ],
  });

  await page.goto(`/b/${baseId}/dashboards/${board.id}`);
  await expect(widget(page, "Sales").getByRole("paragraph").first()).toHaveText(
    "3,210",
  );
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Share “Shop”" });
  await expect(dialog.getByRole("note")).toContainText(
    "“Every order”: it lists rows",
  );
  await expect(dialog.getByRole("note").getByRole("listitem")).toHaveCount(1);
  await expect(dialog.getByText("No link yet.")).toBeVisible();
  // Its figures are not a table's rows to copy.
  await expect(dialog.getByLabel("Allow copying the data")).toHaveCount(0);
  await dialog
    .getByLabel("Sites that may embed it (optional)")
    .fill("https://portal.example.org");
  await dialog.getByRole("button", { name: "Create a link" }).click();
  const shown = dialog.locator("code").filter({ hasText: "/s/d/" });
  await expect(shown.last()).toContainText('title="Shop"');
  const link = (await shown.first().textContent()) ?? "";
  await expect(dialog.getByRole("listitem").last()).toContainText(
    "Embedded in https://portal.example.org",
  );
  expect(await accessibilityViolations(page)).toEqual([]);

  const context = await browser.newContext(elsewhere);
  const visitor = await context.newPage();
  await visitor.goto(link);
  await expect(visitor.getByRole("heading", { name: "Shop" })).toBeVisible();
  const total = widget(visitor, "Sales").getByRole("paragraph").first();
  await expect(total).toHaveText("3,210");
  await expect(visitor.getByRole("article")).toHaveCount(3);
  await expect(
    widget(visitor, "Sales by state").getByRole("row", { name: /^Done/ }),
  ).toContainText("3,200");
  await expect(visitor.getByText("Every order")).toHaveCount(0);
  await expect(visitor.getByText("Lamp")).toHaveCount(0);
  // The place of what is left out is closed.
  const top = await widget(visitor, "Sales").boundingBox();
  expect(top?.y).toBeLessThan(200);
  expect(await accessibilityViolations(visitor)).toEqual([]);

  // Its filters are chosen in, and stand in the address.
  await visitor.getByRole("button", { name: "State: All" }).press("Enter");
  await visitor.getByRole("option", { name: "Done", exact: true }).click();
  await visitor.keyboard.press("Escape");
  await expect(total).toHaveText("3,200");
  await visitor.reload();
  await expect(total).toHaveText("3,200");
  await visitor.getByRole("button", { name: "Clear the filters" }).click();
  await expect(total).toHaveText("3,210");

  // A bar pressed filters at once, having no rows to show; so does the name
  // of a line, which takes its choice back as well.
  const bars = widget(visitor, "By state").getByRole("img").locator("svg");
  // Read again without the filter: both bars stand where they were.
  await expect(bars.getByText("To do")).toBeVisible();
  const drawing = await bars.boundingBox();
  const done = await bars.getByText("Done").boundingBox();
  if (!drawing || !done) throw new Error("no drawing");
  await expect(async () => {
    // Over its name, once it has grown there: two of the three are done.
    await visitor.mouse.click(
      done.x + done.width / 2,
      drawing.y + drawing.height * 0.6,
    );
    await expect(visitor).toHaveURL(/filters=/, { timeout: 1000 });
  }).toPass();
  await expect(total).toHaveText("3,200");
  await expect(visitor.getByRole("menu")).toHaveCount(0);
  const line = widget(visitor, "Sales by state").getByRole("button", {
    name: "Done: filter by “State”",
  });
  await expect(line).toHaveAttribute("aria-pressed", "true");
  await line.click();
  await expect(total).toHaveText("3,210");

  await visitor.setViewportSize({ width: 320, height: 640 });
  await expect(widget(visitor, "By state")).toBeVisible();
  expect(
    await visitor.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  // Revoked, it opens for nobody.
  await dialog.getByRole("button", { name: /^Revoke the link/ }).click();
  await page
    .getByRole("dialog", { name: "Revoke this link?" })
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(dialog.getByText("revoked")).toBeVisible();
  await visitor.reload();
  await expect(
    visitor.getByText("This link does not exist, has expired, or was revoked."),
  ).toBeVisible();
  await context.close();
});

/** A dashboard of amounts due in June and in August, and its link. */
async function figuresOf(page: Page) {
  await signUpWithTable(page, "Fay Figures");
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  await send(page, "catalog.addColumn", {
    tableId,
    name: "amount",
    label: "Amount",
    fieldType: "number",
    config: { number: { style: "currency", currency: "EUR", precision: 2 } },
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "due",
    label: "Due",
    fieldType: "date",
  });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Hall", status: "To do", amount: 1000000, due: "2026-06-10" },
      { name: "Shed", status: "Done", amount: 234567.89, due: "2026-08-02" },
    ],
  });
  const board = await send(page, "dashboards.create", {
    baseId,
    name: "Works",
  });
  const place = (title: string, kind: string, w: number, config: object) =>
    send(page, "dashboards.upsertWidget", {
      dashboardId: board.id,
      title,
      kind,
      x: { Billed: 0, "By month": 2 }[title] ?? 7,
      y: 0,
      w,
      h: 4,
      config: { tableId, column: "amount", ...config },
    });
  const billed = await place("Billed", "metric", 2, { fn: "sum" });
  await place("By month", "chart", 5, {
    fn: "sum",
    groupBy: "due",
    period: "month",
    chartType: "line",
  });
  await place("Mean by state", "chart", 5, {
    fn: "avg",
    groupBy: "status",
    chartType: "pie",
  });
  const { token } = await send<{ token: string }>(
    page,
    "catalog.createDashboardShare",
    { dashboardId: board.id },
  );
  const address = `/b/${baseId}/dashboards/${board.id}`;
  return { address, token, billed: billed.id, channels: [baseId, tableId] };
}

test("a dashboard's figures are whole, hold the months without a row, and say since when they stand", async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { address, token } = await figuresOf(page);
  await page.goto(address);

  // The narrowest place there is: the amount is in smaller letters, whole.
  const billed = widget(page, "Billed").getByRole("paragraph").first();
  await expect(billed).toHaveText("€1,234,567.89");
  expect(
    await billed.evaluate((element) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      const { left, right, height } = text.getBoundingClientRect();
      const place = element.closest("article")?.getBoundingClientRect();
      return (
        place !== undefined &&
        left >= place.left &&
        right <= place.right &&
        // On one line.
        height < 40
      );
    }),
  ).toBe(true);

  const months = widget(page, "By month");
  await months
    .getByRole("button", { name: "Show the table of values" })
    .click();
  await expect(months.getByRole("row").filter({ hasText: "€" })).toHaveText([
    "Jun 2026€1,000,000.00",
    "Jul 2026€0.00",
    "Aug 2026€234,567.89",
  ]);

  // Two means are not parts of one whole: neither drawn so, nor offered.
  const means = widget(page, "Mean by state");
  await expect(means).toContainText("only a count or a sum has shares.");
  await expect(means.locator("svg text", { hasText: "%" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Actions for Mean by state" }).click();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit the widget" });
  const measure = form.getByLabel("Measure", { exact: true });
  await expect(measure.getByRole("option", { name: "Sum" })).toHaveCount(1);
  await expect(measure.getByRole("option", { name: "Average" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(form).toHaveCount(0);

  // An address that chooses in a filter the dashboard does not have.
  const gone = encodeURIComponent(JSON.stringify({ gone: { values: ["a"] } }));
  await page.goto(`${address}?filters=${gone}`);
  const said = page.getByText("the figures do not follow it.");
  await expect(said).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Clear the filters" }).click();
  await expect(said).toHaveCount(0);
  expect(new URL(page.url()).search).toBe("");

  // A screen on a wall, whose server is out of reach.
  const context = await browser.newContext(elsewhere);
  const wall = await context.newPage();
  await wall.clock.install();
  await wall.goto(`/s/d/${token}`);
  const amount = widget(wall, "Billed").getByRole("paragraph").first();
  await expect(amount).toHaveText("€1,234,567.89");
  const since = wall.getByText(/^Not read again since/);
  await context.setOffline(true);
  await wall.clock.runFor(5 * 60_000 + 1_000);
  await expect(since).toBeVisible();
  await expect(amount).toHaveText("€1,234,567.89");
  expect(await accessibilityViolations(wall)).toEqual([]);
  await context.setOffline(false);
  await expect(since).toHaveCount(0);
  await context.close();
});

test("a dashboard says when its figures were read, reads them again, and takes the whole screen", async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { address, token, billed, channels } = await figuresOf(page);
  const alone = (shown: Page) =>
    shown.evaluate(() => document.fullscreenElement !== null);
  const again = (shown: Page) =>
    shown.getByRole("button", { name: "Read the figures again" });
  const whole = (shown: Page) =>
    shown.getByRole("button", { name: "Full screen", exact: true });
  const holds = async (shown: Page, at: string, live?: Promise<void>) => {
    await shown.clock.install({ time: new Date("2026-03-02T10:00:30Z") });
    await shown.goto(at);
    const amount = widget(shown, "Billed").getByRole("paragraph").first();
    await expect(amount).toHaveText("€1,234,567.89");
    const read = shown.getByText(/^Figures read at /);
    const first = (await read.textContent()) ?? "";

    await live;

    // Less than a minute later: nothing reads them again by itself.
    await shown.clock.runFor(45_000);
    await expect(read).toHaveText(first);
    await again(shown).press("Enter");
    await expect(read).not.toHaveText(first);
    await expect(shown.getByText("The figures were read again.")).toHaveCount(
      1,
    );
    await expect(again(shown)).toBeFocused();

    // The same button gives the screen and takes it back.
    await whole(shown).press("Enter");
    const leave = shown.getByRole("button", { name: "Leave full screen" });
    await expect(leave).toBeFocused();
    expect(await alone(shown)).toBe(true);
    await expect(shown.getByRole("link", { name: "Back" })).toHaveCount(0);
    await expect(amount).toBeVisible();
    await leave.press("Enter");
    await expect(whole(shown)).toBeFocused();
    expect(await alone(shown)).toBe(false);

    // One alone is late: the page says some are, and that one that it is.
    await refuseFigure(shown, billed);
    await again(shown).click();
    await expect(
      shown.getByText(/^Some figures have not been read again since /),
    ).toBeVisible();
    await expect(amount).toHaveText("€1,234,567.89");
    const late = shown.getByRole("article").getByText(/^Not read again since /);
    await expect(late).toHaveCount(1);
    await expect(
      widget(shown, "Billed").getByText(/^Not read again since /),
    ).toBeVisible();
    expect(await accessibilityViolations(shown)).toEqual([]);
    await shown.unrouteAll({ behavior: "wait" });
    await again(shown).click();
    await expect(late).toHaveCount(0);
    await expect(read).toBeVisible();
  };
  await holds(page, address, followed(page, channels));

  // Arranged, it is not there to be read from afar.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(whole(page)).toHaveCount(0);
  await expect(again(page)).toBeVisible();
  await page.getByRole("button", { name: "Done editing" }).click();

  // What is opened next was not asked for on the whole screen.
  await whole(page).click();
  await expect(page.getByRole("link", { name: "Back" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await page.goBack();
  await expect.poll(() => alone(page)).toBe(false);
  await page.goto(address);
  await expect(page.getByText(/^Figures read at /)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // A phone that gives its screen to no page keeps its navigation.
  await page.addInitScript(() => {
    Object.defineProperty(document, "fullscreenElement", { value: undefined });
    Object.defineProperty(document, "fullscreenEnabled", { value: undefined });
  });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(address);
  await expect(again(page)).toBeVisible();
  await expect(whole(page)).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Open the navigation" }),
  ).toBeVisible();

  // Its server out of reach, a screen on a wall says since when.
  const context = await browser.newContext(elsewhere);
  const wall = await context.newPage();
  await holds(wall, `/s/d/${token}`);
  await context.setOffline(true);
  await again(wall).click();
  await expect(
    wall.getByText(/^Not read again since .+: the server does not answer\.$/),
  ).toBeVisible();
  await expect(
    widget(wall, "Billed").getByRole("paragraph").first(),
  ).toHaveText("€1,234,567.89");
  expect(await accessibilityViolations(wall)).toEqual([]);
  await context.close();
});

test("a dashboard holds a text, which its link shows too", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Ines Writer");
  const [, baseId = ""] = /\/b\/([0-9a-f-]{36})\//.exec(page.url()) ?? [];
  const board = await send(page, "dashboards.create", {
    baseId,
    name: "Month",
  });
  await page.goto(`/b/${baseId}/dashboards/${board.id}`);
  await page.getByRole("button", { name: "Add a widget" }).click();
  const form = page.getByRole("dialog", { name: "Add a widget" });
  await form.getByLabel("Type").selectOption("Text");
  await expect(form.getByLabel("Table", { exact: true })).toHaveCount(0);
  // Its title is its own to say: none is offered for it.
  const add = form.getByRole("button", { name: "Add", exact: true });
  await form
    .getByLabel("Text (optional)")
    .fill("Every figure is **before tax**.\n\n- Orders\n- Returns");
  await expect(add).toBeDisabled();
  await form.getByLabel("Title").fill("To know");
  expect(await accessibilityViolations(page)).toEqual([]);
  await add.click();
  await expect(form).toHaveCount(0);

  const text = widget(page, "To know");
  await expect(text.getByRole("listitem")).toHaveText(["Orders", "Returns"]);
  await expect(text.locator("strong")).toHaveText("before tax");
  // While widgets are arranged it is one of them, down to a single row.
  await text.getByRole("button", { name: "Actions for To know" }).click();
  await page.getByRole("menuitem", { name: "Shorter" }).click();
  await expect(
    page.getByText("To know: 12 columns of 12 wide, 1 row tall"),
  ).toBeAttached();
  await text.getByRole("button", { name: "Actions for To know" }).click();
  await expect(page.getByRole("menuitem", { name: "Shorter" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Done editing" }).click();
  // What a row has no room for is reached from the keyboard.
  await expect(text.getByRole("group", { name: "To know" })).toHaveAttribute(
    "tabindex",
    "0",
  );
  expect(await accessibilityViolations(page)).toEqual([]);

  // A title longer than its place scrolls with its text, over nothing else.
  const long = "What is to be known before these figures are read by anyone";
  await send(page, "dashboards.upsertWidget", {
    dashboardId: board.id,
    title: long,
    kind: "text",
    ...{ x: 0, y: 4, w: 2, h: 1 },
    config: { text: "Orders alone." },
  });
  await page.reload();
  const narrow = widget(page, long);
  const [place, head] = await Promise.all([
    narrow.boundingBox(),
    narrow.getByRole("heading").boundingBox(),
  ]);
  expect(head?.y).toBeGreaterThanOrEqual(place?.y ?? Infinity);
  await narrow.getByRole("group").press("End");
  await expect(narrow.getByText("Orders alone.")).toBeInViewport({ ratio: 1 });

  const link = await send<{ token: string }>(
    page,
    "catalog.createDashboardShare",
    { dashboardId: board.id },
  );
  const visitor = await browser.newContext({
    ...elsewhere,
    viewport: { width: 320, height: 640 },
  });
  const seen = await visitor.newPage();
  await seen.clock.install();
  await seen.goto(`/s/d/${link.token}`);
  // Where the page is narrow it is read whole, however few rows it was given.
  const words = widget(seen, "To know");
  await expect(words.getByRole("listitem")).toHaveCount(2);
  await expect(words.getByRole("group")).toHaveCount(0);
  await expect(words.getByText("Returns")).toBeInViewport({ ratio: 1 });
  expect(await accessibilityViolations(seen)).toEqual([]);
  // A screen left on it follows what the text becomes.
  const { widgets } = await read<{ widgets: Array<{ id: string }> }>(
    page,
    "dashboards.get",
    { dashboardId: board.id },
  );
  await send(page, "dashboards.upsertWidget", {
    dashboardId: board.id,
    widgetId: widgets[0]?.id,
    title: "To know",
    kind: "text",
    config: { text: "Closed on Monday." },
  });
  await seen.clock.fastForward("06:00");
  await expect(words).toContainText("Closed on Monday.");
  await visitor.close();
});
