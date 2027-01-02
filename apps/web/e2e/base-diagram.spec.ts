/** The tables of a base and what links them, drawn and written. */
import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** One call of the API as the page's own session. */
async function send<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

/** A shop: orders name a client and several products; "Samples" is alone. */
async function openShop(page: Page, name: string): Promise<string> {
  await signUpWithTable(page, name);
  const baseId = /\/b\/([0-9a-f-]+)/.exec(page.url())?.[1] ?? "";
  const table = async (label: string) =>
    (
      await send<{ id: string }>(page, "catalog.createTable", {
        baseId,
        name: label,
        columns: ["name", "code"].map((column) => ({
          name: column,
          label: column === "name" ? "Name" : "Code",
          fieldType: "text",
        })),
      })
    ).id;
  const [clients, orders, products] = [
    await table("Clients"),
    await table("Orders"),
    await table("Products"),
  ];
  const link = (label: string, to: string, more: object) =>
    send(page, "catalog.addRelation", {
      tableId: orders,
      name: label.toLowerCase(),
      label,
      targetTableId: to,
      ...more,
    });
  await link("Client", clients, {
    kind: "one_to_many",
    twoWay: true,
    inverseLabel: "Purchases",
  });
  await link("Items", products, { kind: "many_to_many" });
  return baseId;
}

test("a base's tables are drawn with their links, and told in words", async ({
  page,
}) => {
  const baseId = await openShop(page, "Shop Diagram");
  await page.goto(`/b/${baseId}`);
  await page
    .getByRole("main")
    .getByRole("link", { name: "Tables and links" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Tables and links of Lab" }),
  ).toBeVisible();
  const drawing = page.getByRole("region", { name: "Diagram" });
  const box = (name: string) =>
    drawing
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name, exact: true }) });
  await expect(box("Orders")).toContainText("Client");
  await expect(box("Orders")).toContainText("Items");
  await expect(box("Orders")).toContainText("2 other fields");
  await expect(box("Clients")).toContainText("Purchases");
  await expect(box("Samples")).toContainText("3 fields");
  // One line for each link, though a field shows it on either side.
  const lines = drawing.locator('ul[aria-label="Tables"]').locator("..");
  await expect(lines.locator("> svg path")).toHaveCount(2);
  // No box lies over another, and what names a table stands after it.
  const at = async (name: string) =>
    (await box(name).boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
  const [clients, orders, products, samples] = [
    await at("Clients"),
    await at("Orders"),
    await at("Products"),
    await at("Samples"),
  ];
  expect(clients.x + clients.width).toBeLessThan(orders.x);
  expect(orders.x + orders.width).toBeLessThan(products.x);
  expect(samples.y).toBeGreaterThan(orders.y + orders.height);
  expect(await accessibilityViolations(page)).toEqual([]);

  const written = page.getByRole("region", { name: "Links" });
  await expect(written.getByRole("listitem")).toHaveText([
    "OrdersClientsClient · one row · shown there in Purchases",
    "OrdersProductsItems · several rows",
  ]);

  // Every field, then one table and its neighbours, kept in the address.
  await page.getByLabel("Every field").check();
  await expect(box("Orders")).toContainText("Code");
  await expect(box("Orders")).not.toContainText("other fields");
  await page
    .getByLabel("Show", { exact: true })
    .selectOption({ label: "Clients and what it is linked to" });
  await expect(box("Products")).toHaveCount(0);
  await expect(box("Orders")).toBeVisible();
  await expect(written.getByRole("listitem")).toHaveCount(1);
  await expect(page).toHaveURL(/\/diagram\?table=/);
  await page.reload();
  await expect(box("Orders")).toBeVisible();
  await expect(box("Products")).toHaveCount(0);

  // Its size, then the table itself.
  const size = page.getByRole("group", { name: "Size of the diagram" });
  await expect(size).toContainText("100%");
  await size.getByRole("button", { name: "Zoom out" }).click();
  await expect(size).toContainText("80%");
  await size.getByRole("button", { name: "Fit the width" }).click();
  await expect(size).toContainText("100%");
  await drawing.getByRole("link", { name: "Orders", exact: true }).click();
  await expect(page.getByRole("grid")).toBeVisible();

  // First opened in a browser of another language than the account's, it is
  // whole in the account's.
  await send(page, "auth.setLanguage", { locale: "fr" });
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/b/${baseId}/diagram`);
  await expect(
    page.getByRole("heading", { name: "Tables et liens de Lab" }),
  ).toBeVisible();
  const french = page.getByRole("region", { name: "Schéma" });
  await expect(french).toContainText("2 autres champs");
  await expect(french).not.toContainText("fields");
});

test("the diagram is moved by a mouse, and read on a phone", async ({
  page,
}) => {
  const baseId = await openShop(page, "Shop Phone");
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`/b/${baseId}/diagram`);
  const drawing = page.getByRole("region", { name: "Diagram" });
  await expect(
    drawing.getByRole("link", { name: "Clients", exact: true }),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  // The page itself never goes sideways: the drawing does, in its frame.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const frame = drawing.locator("> div").first();
  const left = () => frame.evaluate((element) => element.scrollLeft);
  expect(await left()).toBe(0);
  const edge = await frame.boundingBox();
  if (!edge) throw new Error("no frame");
  const from = { x: edge.x + edge.width - 20, y: edge.y + 6 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 60, from.y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(left).toBe(60);
  // Let go, it follows no more.
  await page.mouse.move(from.x - 120, from.y, { steps: 3 });
  expect(await left()).toBe(60);
});
