import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

const tableIdOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

test("a gallery draws its cards group by group, folds them, and keeps its place", async ({
  page,
}) => {
  await signUpWithTable(page, "Gallery Grouper");
  const tableId = tableIdOf(page);
  const states = ["To do", "In progress", "Done"];
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 300 }, (_, index) => ({
      name: `Row ${String(index + 1)}`,
      status: states[index % 3],
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Cards",
    viewType: "gallery",
    config: {},
  });
  await page.reload();
  await page.getByRole("link", { name: "Cards" }).click();
  const main = page.getByRole("main");
  const card = (number: number) =>
    main.getByText(`Row ${String(number)}`, { exact: true });
  await expect(card(1)).toBeInViewport();

  // Grouped from the bar, as a grid is.
  await page.getByRole("button", { name: "Group", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add a level" }).click();
  await dialog.getByRole("combobox").first().selectOption({ label: "Status" });
  await page.keyboard.press("Escape");
  const header = (name: string) =>
    main.getByRole("button", { name: `${name} 100`, exact: true });
  await expect(header("To do")).toHaveAttribute("aria-expanded", "true");
  await expect(card(4)).toBeVisible();
  await expect(card(2)).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Folded, a group keeps its header, and the next one comes up under it.
  await header("To do").focus();
  await page.keyboard.press("Enter");
  await expect(header("To do")).toHaveAttribute("aria-expanded", "false");
  await expect(card(1)).toHaveCount(0);
  await expect(header("In progress")).toBeInViewport();
  await expect(card(2)).toBeInViewport();
  const below = await card(2).boundingBox();
  const above = await header("In progress").boundingBox();
  expect(below?.y ?? 0).toBeGreaterThan(above?.y ?? Number.POSITIVE_INFINITY);
  await header("In progress").click();
  await expect(header("Done")).toBeInViewport();

  // The last group's last card, then the card that adds one, on its line.
  await card(3).hover();
  await page.mouse.wheel(0, 40_000);
  await expect(card(300)).toBeInViewport();
  const add = main.getByRole("button", { name: "Add a card" });
  await expect(add).toBeInViewport();
  const last = await card(300).boundingBox();
  const adds = await add.boundingBox();
  expect(adds?.y ?? 0).toBeGreaterThan(last?.y ?? Number.POSITIVE_INFINITY);

  // On a phone too, with nothing to scroll sideways.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await expect(header("To do")).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
});

test("rows grouped by a field their view hides are named as its cells name them", async ({
  page,
}) => {
  await signUpWithTable(page, "Olga Owner");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "owner",
    label: "Owner",
    fieldType: "user",
  });
  const session = await page.request.get("/trpc/session.current");
  const { id } = (
    (await session.json()) as { result: { data: { id: string } } }
  ).result.data;
  await send(page, "rows.insert", {
    tableId,
    values: { name: "Bravo", owner: [id] },
  });
  for (const viewType of ["grid", "gallery"]) {
    await send(page, "catalog.createView", {
      tableId,
      name: `By owner, ${viewType}`,
      viewType,
      config: {
        groupBy: [{ column: "owner", direction: "asc" }],
        hiddenFields: ["owner"],
      },
    });
  }
  await page.reload();
  const main = page.getByRole("main");
  for (const viewType of ["grid", "gallery"]) {
    await page.getByRole("link", { name: `By owner, ${viewType}` }).click();
    await expect(main.getByText("Bravo").first()).toBeVisible();
    await expect(main.getByText("Olga Owner").first()).toBeVisible();
    await expect(main.getByText(id)).toHaveCount(0);
  }
});
