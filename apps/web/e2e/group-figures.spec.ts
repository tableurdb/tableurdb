import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send<Answer = unknown>(
  page: Page,
  path: string,
  data: unknown,
): Promise<Answer> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: Answer } }).result.data;
}

test("a grouped grid tells each group's figures under their fields, at every level", async ({
  page,
}) => {
  await signUpWithTable(page, "Totals Teller");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  for (const [name, label, more] of [
    ["amount", "Amount", { fieldType: "number" }],
    [
      "zone",
      "Zone",
      {
        fieldType: "single_select",
        options: ["North", "South", "Northern shore"],
      },
    ],
  ] as const) {
    await send(page, "catalog.addColumn", { tableId, name, label, ...more });
  }
  // To do: 100 to 1,500, by two hundred; Done: 200 to 1,600. A zone in turn.
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 16 }, (_, index) => ({
      name: `Row ${String(index + 1)}`,
      status: index % 2 === 0 ? "To do" : "Done",
      zone: index % 4 < 2 ? "North" : "South",
      amount: (index + 1) * 100,
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "By status",
    viewType: "grid",
    config: {
      groupBy: [
        { column: "status", direction: "asc" },
        { column: "zone", direction: "asc" },
      ],
      aggregations: { amount: "sum" },
    },
  });
  await page.reload();
  await page.getByRole("link", { name: "By status" }).click();
  const grid = page.getByRole("grid");
  const header = (name: string) =>
    grid.getByRole("row").filter({
      has: page.getByRole("button", { name, exact: true }),
    });
  const figure = (name: string) =>
    header(name).getByRole("gridcell", { name: /^Sum/ });
  await expect(figure("To do 8")).toHaveText("Sum6,400");
  await expect(figure("Done 8")).toHaveText("Sum7,200");
  // The inner groups' own, each over its rows alone.
  await expect(figure("North 4").first()).toHaveText("Sum2,800");
  await expect(figure("South 4").first()).toHaveText("Sum3,600");

  // Under their field, as the last line's.
  const total = grid.getByRole("button", { name: /^Sum / });
  await expect(total).toContainText("13,600");
  const edge = async (box: ReturnType<typeof figure>) => {
    const place = await box.boundingBox();
    return Math.round((place?.x ?? 0) + (place?.width ?? 0));
  };
  expect(await edge(figure("To do 8"))).toBe(await edge(total));
  expect(await accessibilityViolations(page)).toEqual([]);

  let counts = 0;
  page.on("request", (request) => {
    const asked =
      decodeURIComponent(request.url()) + (request.postData() ?? "");
    if (asked.includes('"withGroups":"counts"')) counts += 1;
  });
  // Folded, a group keeps its figure; a cell changed changes them.
  await header("Done 8").getByRole("button", { name: "Done 8" }).click();
  await expect(figure("Done 8")).toHaveText("Sum7,200");
  await grid
    .getByRole("row")
    .filter({ has: page.getByText("Row 1", { exact: true }) })
    .locator('[data-column="amount"]')
    .click();
  await page.keyboard.type("1000");
  await page.keyboard.press("Enter");
  await expect(figure("To do 8")).toHaveText("Sum7,300");
  await expect(total).toContainText("14,500");
  // Its groups are as they were: nobody counts them for it, here or elsewhere.
  const elsewhere = (rowId: string | undefined, values: unknown) =>
    send(page, "rows.updateMany", { tableId, updates: [{ rowId, values }] });
  await elsewhere(ids[2], { amount: 500 });
  await expect(figure("To do 8")).toHaveText("Sum7,500");
  expect(counts).toBe(0);

  // A row given another group stays in sight, and is counted in its own, as it
  // is in their sums.
  const moved = grid
    .getByRole("row")
    .filter({ has: page.getByText("Row 5", { exact: true }) });
  await moved.locator('[data-column="status"]').click();
  await page.keyboard.press("Delete");
  await expect(figure("To do 7")).toHaveText("Sum7,000");
  await expect(moved).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(figure("To do 8")).toHaveText("Sum7,500");
  // Once for each, and once for what someone else moves.
  await elsewhere(ids[2], { amount: 300 });
  await expect(figure("To do 8")).toHaveText("Sum7,300");
  expect(counts).toBe(2);
  await elsewhere(ids[4], { status: "Done" });
  await expect(figure("To do 7")).toHaveText("Sum6,800");
  await expect(moved).toBeVisible();
  await elsewhere(ids[4], { status: "To do" });
  await expect(figure("To do 8")).toHaveText("Sum7,300");

  // A figure under the first field shares its place with the title.
  await grid.getByRole("button", { name: "Summary of Name" }).click();
  await page.getByRole("menuitem", { name: "Filled", exact: true }).click();
  await expect(
    header("To do 8").getByRole("gridcell", { name: /^Filled/ }),
  ).toHaveText("Filled8");
  await expect(
    header("To do 8").getByRole("button", { name: "To do 8" }),
  ).toBeInViewport({ ratio: 1 });
  // Further in too, a group keeps its name whole beside one.
  await elsewhere(ids[0], { zone: "Northern shore" });
  await page.reload();
  const inner = header("Northern shore 1").getByTitle("Northern shore");
  await expect(inner).toBeVisible();
  expect(
    await inner.evaluate((name) => name.scrollWidth - name.clientWidth),
  ).toBeLessThanOrEqual(0);

  // On a phone the rows are cards, and a group says its figures in words.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  const main = page.getByRole("main");
  await expect(
    main.getByRole("button", { name: "To do 8", exact: true }),
  ).toBeVisible();
  await expect(main.getByRole("list", { name: "Rows" })).toContainText(
    "Amount · Sum7,300",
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

// Drawn over the figure of the first field, a group's title hid its first
// digits: what was left read as another number.
test("a long figure of the first field is whole, or seen to be cut, beside its group's name", async ({
  page,
}) => {
  await signUpWithTable(page, "Long Figures");
  const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const { id: tableId } = await send<{ id: string }>(
    page,
    "catalog.createTable",
    {
      baseId,
      name: "Sales",
      columns: [
        { name: "amount", label: "Amount", fieldType: "number" },
        ...["zone", "kind", "shade"].map((name) => ({
          name,
          label: name,
          fieldType: "text",
        })),
      ],
    },
  );
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { amount: 12_345_678, zone: "North", kind: "Wholesale", shade: "Blue" },
      { amount: 87_000, zone: "North", kind: "Gift", shade: "Red" },
    ],
  });
  const { id: viewId } = await send<{ id: string }>(
    page,
    "catalog.createView",
    {
      tableId,
      name: "By all three",
      viewType: "grid",
      config: {
        groupBy: ["zone", "kind", "shade"].map((column) => ({
          column,
          direction: "asc",
        })),
        aggregations: { amount: "sum" },
      },
    },
  );
  await page.goto(`/b/${baseId}/t/${tableId}/${viewId}`);
  /** What hides the figure of a group's line, and whether it is cut. */
  const line = async (name: string, figure: string) => {
    const row = page.getByRole("row").filter({
      has: page.getByRole("button", { name, exact: true }),
    });
    const shown = row.getByTitle(figure, { exact: true });
    await expect(shown).toHaveText(figure);
    const title = await row
      .getByRole("button", { name, exact: true })
      .locator("..")
      .boundingBox();
    const digits = await shown.boundingBox();
    return {
      covered: (title?.x ?? 0) + (title?.width ?? 0) > (digits?.x ?? 0),
      cut: await shown.evaluate((box) => box.scrollWidth > box.clientWidth),
    };
  };
  const whole = { covered: false, cut: false };
  expect(await line("North 2", "12,432,678")).toEqual(whole);
  expect(await line("Wholesale 1", "12,345,678")).toEqual(whole);
  expect(await line("Blue 1", "12,345,678")).toEqual({
    covered: false,
    cut: true,
  });
  expect(await line("Red 1", "87,000")).toEqual(whole);
});

// The groups are counted up to so many at once, whichever they are: those a
// count does not come to are not empty for that.
test("a grid of thousands of groups keeps the counts a new count does not reach", async ({
  page,
}) => {
  await signUpWithTable(page, "Group Counter");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  for (let from = 0; from < 3000; from += 500)
    await send(page, "rows.insertMany", {
      tableId,
      rows: Array.from({ length: 500 }, (_, at) => ({
        name: `Client ${String(from + at + 1000)}`,
      })),
    });
  await send(page, "catalog.createView", {
    tableId,
    name: "By name",
    viewType: "grid",
    config: { groupBy: [{ column: "name", direction: "desc" }] },
  });
  await page.reload();
  await page.getByRole("link", { name: "By name" }).click();
  const grid = page.getByRole("grid");
  const heads = () =>
    grid
      .getByRole("button", { name: /^Client \d+ \d+$/ })
      .evaluateAll((all) => all.map((one) => one.textContent));
  await expect.poll(async () => (await heads()).length).toBeGreaterThan(6);
  const before = await heads();

  await grid
    .getByRole("row")
    .filter({ has: page.getByText("Client 3999", { exact: true }) })
    .locator('[data-column="name"]')
    .last()
    .click();
  await page.keyboard.type("Elsewhere");
  const counted = page.waitForResponse((response) =>
    (
      decodeURIComponent(response.url()) + (response.request().postData() ?? "")
    ).includes('"withGroups":"counts"'),
  );
  await page.keyboard.press("Enter");
  await counted;
  await expect(grid.getByText("Elsewhere", { exact: true })).toBeVisible();
  // The row stays under the header it had until the rows are read again, which
  // a page does soon after it opens: that header is there, or gone.
  const others = (await heads()).filter(
    (head) => !head.startsWith("Client 3999"),
  );
  expect(others).toEqual(before.slice(1));
});
