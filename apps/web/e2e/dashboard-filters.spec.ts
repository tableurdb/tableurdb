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

/** The base and the table a journey starts on. */
function placeOf(page: Page) {
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  return { baseId, tableId };
}

const day = (offset: number) => {
  const now = new Date();
  now.setDate(now.getDate() + offset);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
};

const widget = (page: Page, title: string): Locator =>
  page.getByRole("article").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });

/** Whether the page keeps to its window. */
const fits = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  );

test("one choice filters every widget whose table it reads", async ({
  page,
}) => {
  await signUpWithTable(page, "Filter Reader");
  const { baseId, tableId } = placeOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "due",
    label: "Due",
    fieldType: "date",
  });
  const orders = await send(page, "catalog.createTable", {
    baseId,
    name: "Orders",
    columns: [
      { name: "due", label: "Due", fieldType: "date" },
      { name: "amount", label: "Amount", fieldType: "number" },
    ],
  });
  const clients = await send(page, "catalog.createTable", {
    baseId,
    name: "Clients",
    columns: [{ name: "town", label: "Town", fieldType: "text" }],
  });
  const insert = (id: string, rows: unknown[]) =>
    send(page, "rows.insertMany", { tableId: id, rows });
  await insert(tableId, [
    { name: "Call", status: "To do", due: day(0) },
    { name: "Write", status: "Done", due: day(0) },
    { name: "Sort", status: "Done", due: day(-800) },
  ]);
  await insert(orders.id, [
    { due: day(0), amount: 10 },
    { due: day(-1), amount: 200 },
    { due: day(-800), amount: 3000 },
  ]);
  await insert(clients.id, [{ town: "Arles" }, { town: "Brest" }]);
  const board = await send(page, "dashboards.create", {
    baseId,
    name: "Week",
  });
  const views = await page.request.get(
    `/trpc/catalog.views?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
  );
  const [grid] = (
    (await views.json()) as {
      result: { data: { views: Array<{ id: string }> } };
    }
  ).result.data.views;
  const place = (title: string, kind: string, config: object, x: number) =>
    send(page, "dashboards.upsertWidget", {
      dashboardId: board.id,
      title,
      kind,
      x,
      y: 0,
      w: 3,
      h: 4,
      config,
    });
  await place(
    "Tasks",
    "metric",
    { tableId, column: "name", fn: "count_all" },
    0,
  );
  await place(
    "Sales",
    "metric",
    { tableId: orders.id, column: "amount", fn: "sum" },
    3,
  );
  await place(
    "Clients",
    "metric",
    { tableId: clients.id, column: "town", fn: "count_all" },
    6,
  );
  await place("Task rows", "view_embed", { tableId, viewId: grid?.id }, 9);

  await page.goto(`/b/${baseId}/dashboards/${board.id}`);
  const figures = {
    tasks: widget(page, "Tasks").getByRole("paragraph").first(),
    sales: widget(page, "Sales").getByRole("paragraph").first(),
    clients: widget(page, "Clients").getByRole("paragraph").first(),
  };
  const rows = widget(page, "Task rows").getByRole("table").getByRole("link");
  await expect(figures.tasks).toHaveText("3");
  await expect(figures.sales).toHaveText("3,210");
  const bar = page.getByRole("group", { name: "Filters of the dashboard" });
  await expect(bar).toHaveCount(0);

  // The first field chosen brings the one of the same name beside it, and
  // names the filter.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Filters of the dashboard" });
  const first = form.getByRole("group", { name: "Filter 1" });
  const tasksTable = first.getByRole("combobox").first();
  await tasksTable.selectOption("Due");
  await expect(first.getByLabel("Field of Orders")).toHaveValue("due");
  await expect(first.getByLabel("Field of Clients")).toHaveValue("");
  // A town is not chosen as a date is.
  await expect(
    first.getByLabel("Field of Clients").getByRole("option"),
  ).toHaveText(["Not filtered"]);
  await expect(first.getByLabel("Name")).toHaveAttribute("placeholder", "Due");
  await form.getByRole("button", { name: "Add a filter" }).click();
  const second = form.getByRole("group", { name: "Filter 2" });
  await second.getByLabel("Name").fill("State");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("alert")).toHaveText(
    "Choose a field for each filter.",
  );
  await second.getByRole("combobox").first().selectOption("Status");
  await expect(form.getByRole("alert")).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toHaveCount(0);
  await page.getByRole("button", { name: "Done editing" }).click();
  // Undone, the filters leave the dashboard.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(bar).toHaveCount(0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(bar).toBeVisible();

  // A period, read by the two tables that have one; the third says it is
  // left whole.
  await bar.getByLabel("Due").selectOption("Today");
  await expect(figures.tasks).toHaveText("2");
  await expect(figures.sales).toHaveText("10");
  await expect(rows).toHaveText(["Call", "Write"]);
  await expect(figures.clients).toHaveText("2");
  await expect(widget(page, "Clients")).toContainText("Not filtered by: Due");
  await expect(widget(page, "Sales")).not.toContainText("Not filtered");

  // With it, some options, from the keyboard.
  await bar.getByRole("button", { name: "State: All" }).press("Enter");
  const listed = page.getByRole("listbox").getByRole("option");
  await expect(listed).toHaveText(["To do", "In progress", "Done"]);
  await page.keyboard.type("don");
  await expect(listed).toHaveText(["Done"]);
  await page.keyboard.press("Enter");
  await expect(figures.tasks).toHaveText("1");
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: "State: Done" })).toBeFocused();
  await expect(rows).toHaveText(["Write"]);
  await expect(widget(page, "Sales")).toContainText("Not filtered by: State");
  expect(await accessibilityViolations(page)).toEqual([]);

  // The address holds the choices: read again, or sent, it shows the same.
  await page.reload();
  await expect(figures.tasks).toHaveText("1");
  await expect(bar.getByLabel("Due")).toHaveValue("today");
  await expect(bar.getByRole("button", { name: "State: Done" })).toBeVisible();

  // Two days, both within, from those of the period chosen; one alone leaves
  // the other end open.
  await bar
    .getByLabel("Due", { exact: true })
    .selectOption("Between two days…");
  await expect(bar.getByLabel("Due: until")).toHaveValue(day(0));
  await expect(bar.getByLabel("Due: from")).toHaveValue(day(0));
  await expect(figures.tasks).toHaveText("1");
  await bar.getByLabel("Due: from").fill("");
  await bar.getByLabel("Due: until").fill(day(-1));
  await expect(figures.sales).toHaveText("3,200");
  await bar.getByLabel("Due: from").fill(day(-1));
  await expect(figures.sales).toHaveText("200");
  await expect(rows).toHaveCount(0);
  await expect(widget(page, "Task rows")).toContainText(
    "No rows with these filters.",
  );

  await bar.getByRole("button", { name: "Clear the filters" }).click();
  await expect(figures.tasks).toHaveText("3");
  await expect(figures.sales).toHaveText("3,210");
  await expect(bar.getByLabel("Due")).toHaveValue("");
  expect(new URL(page.url()).search).toBe("");

  // On a phone, the filters go one under another, and the page stays in.
  await page.setViewportSize({ width: 320, height: 700 });
  await bar
    .getByLabel("Due", { exact: true })
    .selectOption("Between two days…");
  await expect(bar.getByLabel("Due: until")).toBeVisible();
  expect(await fits(page)).toBe(true);
  expect(await accessibilityViolations(page)).toEqual([]);
});

test("a filter is chosen in as its field is: people, linked rows, a box, a text", async ({
  page,
}) => {
  await signUpWithTable(page, "Choice Reader");
  const { baseId, tableId } = placeOf(page);
  const clients = await send(page, "catalog.createTable", {
    baseId,
    name: "Clients",
    columns: [{ name: "name", label: "Name", fieldType: "text" }],
  });
  const add = (field: object) =>
    send(page, "catalog.addColumn", { tableId, ...field });
  await add({ name: "owner", label: "Owner", fieldType: "user" });
  await add({ name: "paid", label: "Paid", fieldType: "boolean" });
  await send(page, "catalog.addRelation", {
    tableId,
    name: "client",
    label: "Client",
    kind: "one_to_many",
    targetTableId: clients.id,
  });
  const me = (
    (await (await page.request.get("/trpc/session.current")).json()) as {
      result: { data: { id: string } };
    }
  ).result.data.id;
  const made = async (id: string, values: object) =>
    (await send(page, "rows.insert", { tableId: id, values })).id;
  const acme = await made(clients.id, { name: "Acme" });
  await made(clients.id, { name: "Bolt" });
  const call = await made(tableId, { name: "Call back", paid: true });
  await made(tableId, { name: "Write a call", owner: [me] });
  await made(tableId, { name: "Sort" });
  await send(page, "rows.setLinks", {
    tableId,
    rowId: call,
    column: "client",
    targetIds: [acme],
  });
  const board = await send(page, "dashboards.create", { baseId, name: "Mine" });
  await send(page, "dashboards.upsertWidget", {
    dashboardId: board.id,
    title: "Tasks",
    kind: "metric",
    config: { tableId, column: "name", fn: "count_all" },
  });
  await send(page, "dashboards.update", {
    dashboardId: board.id,
    filters: ["owner", "client", "paid", "name"].map((column) => ({
      id: column,
      label: column,
      fields: [{ tableId, column }],
    })),
  });
  await page.goto(`/b/${baseId}/dashboards/${board.id}`);
  const count = widget(page, "Tasks").getByRole("paragraph").first();
  const bar = page.getByRole("group", { name: "Filters of the dashboard" });
  const clear = async () => {
    await bar.getByRole("button", { name: "Clear the filters" }).click();
    await expect(count).toHaveText("3");
  };
  await expect(count).toHaveText("3");

  await bar.getByRole("button", { name: "owner: All" }).click();
  await page.getByRole("option", { name: "Me", exact: true }).click();
  await expect(count).toHaveText("1");
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: "owner: Me" })).toBeVisible();
  await clear();

  await bar.getByRole("button", { name: "client: All" }).click();
  await page.keyboard.type("ac");
  await expect(page.getByRole("listbox").getByRole("option")).toHaveText([
    "Acme",
  ]);
  await page.getByRole("option", { name: "Acme" }).click();
  await expect(count).toHaveText("1");
  await page.keyboard.press("Escape");
  // Named still once the page is read again, with no list asked for it.
  await page.reload();
  await expect(bar.getByRole("button", { name: "client: Acme" })).toBeVisible();
  await clear();

  await bar.getByLabel("paid").selectOption("Checked");
  await expect(count).toHaveText("1");
  await bar.getByLabel("paid").selectOption("Not checked");
  await expect(count).toHaveText("2");
  await clear();

  await bar.getByLabel("name").pressSequentially("call", { delay: 30 });
  await expect(count).toHaveText("2");
  await expect(bar.getByLabel("name")).toHaveValue("call");
  expect(await accessibilityViolations(page)).toEqual([]);
  await clear();
  await expect(bar.getByLabel("name")).toHaveValue("");
});
