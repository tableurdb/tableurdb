import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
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
      { fieldType: "single_select", options: ["North", "South"] },
    ],
  ] as const) {
    await send(page, "catalog.addColumn", { tableId, name, label, ...more });
  }
  // To do: 100 to 1,500, by two hundred; Done: 200 to 1,600. A zone in turn.
  await send(page, "rows.insertMany", {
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

  // A row given another group stays in sight, and is counted in its own, as it
  // is in their sums.
  const moved = grid
    .getByRole("row")
    .filter({ has: page.getByText("Row 5", { exact: true }) });
  await moved.locator('[data-column="status"]').click();
  await page.keyboard.press("Delete");
  await expect(figure("To do 7")).toHaveText("Sum6,800");
  await expect(moved).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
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
