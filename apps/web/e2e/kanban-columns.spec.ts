import { expect, test, type Locator, type Page } from "./journey";
import {
  accessibilityViolations,
  allSent,
  signUp,
  signUpWithTable,
  uniqueStamp,
} from "./setup.ts";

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

const from = (address: string) => ({
  ignoreHTTPSErrors: true,
  extraHTTPHeaders: { "x-forwarded-for": address },
});

/**
 * Presses on one element, carries it over another, and lets go there, once what
 * happens `meanwhile` has.
 */
async function carry(
  page: Page,
  card: Locator,
  onto: Locator,
  meanwhile?: () => Promise<void>,
): Promise<void> {
  const start = await card.boundingBox();
  const end = await onto.boundingBox();
  if (!start || !end) throw new Error("nothing to carry, or nowhere");
  await page.mouse.move(start.x + 30, start.y + 8);
  await page.mouse.down();
  // A drag starts once the pointer has moved, and a target takes it once
  // it has moved over it.
  await page.mouse.move(start.x + 40, start.y + 20, { steps: 4 });
  await meanwhile?.();
  await page.mouse.move(end.x + 60, end.y + end.height - 90, { steps: 12 });
  await page.mouse.up();
}

/** Has the next press take the keyboard from where it is, and give it to none. */
async function loseKeyboardOnPress(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.addEventListener(
      "mousedown",
      (event) => {
        event.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
      },
      { capture: true, once: true },
    );
  });
}

/** Adds an empty card to a column, and opens it in its panel. */
async function addAndOpen(column: Locator): Promise<void> {
  await column.getByRole("button", { name: "Add a card" }).click();
  await column.getByRole("button", { name: "Add and open" }).click();
}

/** The columns of a board, from the left, and the cards of one of them. */
function boardOf(page: Page) {
  const main = page.getByRole("main");
  const columns = main.getByRole("region").filter({
    has: page.getByRole("button", { name: /^Collapse column/ }),
  });
  return {
    columns,
    names: () =>
      columns.evaluateAll((all) =>
        all.map((column) => column.getAttribute("aria-label") ?? ""),
      ),
    column: (name: string, at = 0) =>
      main.getByRole("region", { name, exact: true }).nth(at),
    card: (scope: Locator, name: string) =>
      scope.getByRole("button", { name, exact: true }),
  };
}

const idsIn = (page: Page) => ({
  baseId: /\/b\/([^/]+)/.exec(page.url())?.[1] ?? "",
  tableId: /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
});

test("a kanban has a column for each person, and a card dropped in one is theirs", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Ada Board");
  const { baseId, tableId } = idsIn(page);
  const own = await browser.newContext(from("198.51.100.140"));
  const guest = await own.newPage();
  const stamp = uniqueStamp();
  const email = `e2e-guest-${stamp}@example.com`;
  await signUp(guest, {
    email,
    name: "Bo Guest",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  await send(page, "catalog.invite", { baseId, email, role: "editor" });
  await guest.goto("/");
  await guest
    .getByRole("region", { name: "Invitations" })
    .getByRole("button", { name: "Accept" })
    .click();
  await expect(guest.getByText("You joined Lab")).toBeVisible();

  await send(page, "catalog.addColumn", {
    tableId,
    name: "owner",
    label: "Owner",
    fieldType: "user",
  });
  const session = await page.request.get("/trpc/session.current");
  const ada = ((await session.json()) as { result: { data: { id: string } } })
    .result.data.id;
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Ash", owner: [ada] }, { name: "Birch" }],
  });
  const view = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Team",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Team", exact: true }).click();
  const { column, card, names } = boardOf(page);
  // Unsaid, a board is by the table's list, as before.
  await expect
    .poll(names)
    .toEqual(["No value", "To do", "In progress", "Done"]);
  await page
    .getByRole("combobox", { name: "Columns by" })
    .selectOption({ label: "Owner" });
  await expect.poll(names).toEqual(["No value", "Ada Board", "Bo Guest"]);
  await expect(card(column("Ada Board"), "Ash")).toBeVisible();
  await expect(card(column("No value"), "Birch")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Carried to someone who has no card yet, it is theirs; undone, it is not.
  await carry(page, card(column("Ada Board"), "Ash"), column("Bo Guest"));
  await expect(card(column("Bo Guest"), "Ash")).toBeVisible();
  await expect(card(column("Ada Board"), "Ash")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(card(column("Ada Board"), "Ash")).toBeVisible();
  // Off everyone's, from the keyboard.
  await column("Ada Board").getByRole("button", { name: "Move Ash" }).focus();
  await page.keyboard.press("Enter");
  const nobody = column("No value");
  for (let step = 0; step < 20; step += 1) {
    if (await nobody.evaluate((it) => it === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(nobody).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card(nobody, "Ash")).toBeVisible();

  // A card added to a person's column is theirs from the start.
  await addAndOpen(column("Bo Guest"));
  const panel = page.getByRole("complementary", { name: "Row" });
  await expect(panel.getByText("Bo Guest")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(
    column("Bo Guest").getByRole("button", { name: /^Move / }),
  ).toHaveCount(1);
  await page.getByLabel("Hide empty columns").check();
  await expect.poll(names).toEqual(["No value", "Bo Guest"]);
  // Someone's column is hidden, and stays so once the empty ones are back.
  await column("Bo Guest")
    .getByRole("button", { name: "Actions for the column Bo Guest" })
    .click();
  await page.getByRole("menuitem", { name: "Hide this column" }).click();
  await expect.poll(names).toEqual(["No value"]);
  await expect(page.getByText("Owner has none of Bo Guest")).toBeVisible();
  await page.getByLabel("Hide empty columns").uncheck();
  await expect.poll(names).toEqual(["No value", "Ada Board"]);
  await page.getByRole("button", { name: "Remove filter" }).click();
  await expect.poll(names).toEqual(["No value", "Ada Board", "Bo Guest"]);

  // On a public link no one is named: its rows are a list, as who shares it
  // is told.
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog", { name: "Share “Team”" });
  await expect(
    sharing.getByText(/Columns by person, .* are given as cards/),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sharing).toBeHidden();
  const { token } = await send<{ token: string }>(page, "catalog.createShare", {
    viewId: view.id,
  });
  const someone = await browser.newContext(from("198.51.100.141"));
  const reader = await someone.newPage();
  await reader.goto(`/s/${token}`);
  await expect(reader.getByText("Birch", { exact: true })).toBeVisible();
  await expect(
    reader.getByRole("button", { name: /^Collapse column/ }),
  ).toHaveCount(0);
  await expect(reader.getByText("Bo Guest")).toHaveCount(0);
  await someone.close();
  await own.close();

  // Once they have left the base, their column shows its cards and takes none.
  const left = await page.request.get(
    `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId, limit: 10 }))}`,
  );
  const { result } = (await left.json()) as {
    result: { data: { rows: Array<{ owner?: string[] | null }> } };
  };
  const bo = result.data.rows.flatMap(({ owner }) => owner ?? [])[0];
  await send(page, "catalog.revoke", { baseId, userId: bo });
  await page.reload();
  const gone = column("Bo Guest");
  await expect(gone.getByRole("button", { name: /^Move / })).toHaveCount(1);
  await expect(
    column("Ada Board").getByRole("button", { name: "Add a card" }),
  ).toBeVisible();
  await expect(gone.getByRole("button", { name: "Add a card" })).toHaveCount(0);
  await carry(page, card(column("No value"), "Ash"), gone);
  await expect(
    page.getByText(
      "Nothing goes there any more: its person has left the base, or its option was removed.",
    ),
  ).toBeVisible();
  await expect(card(column("No value"), "Ash")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
});

test("a kanban has a column for each linked row, two of one name apart, and so does its link", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Link Board");
  const { baseId, tableId } = idsIn(page);
  const clients = await send<{ id: string }>(page, "catalog.createTable", {
    baseId,
    name: "Clients",
    columns: [{ name: "name", fieldType: "text" }],
  });
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId: clients.id,
    rows: [{ name: "Acme" }, { name: "Martin" }, { name: "Martin" }],
  });
  const [acme = "", north = "", south = ""] = ids;
  await send(page, "catalog.addRelation", {
    tableId,
    name: "client",
    label: "Client",
    kind: "one_to_many",
    targetTableId: clients.id,
  });
  const { ids: cards } = await send<{ ids: string[] }>(
    page,
    "rows.insertMany",
    {
      tableId,
      rows: [
        { name: "Ash", client: [north] },
        { name: "Birch", client: [south] },
        { name: "Cedar", client: [acme] },
        { name: "Dogwood" },
      ],
    },
  );
  const view = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Clients' board",
    viewType: "kanban",
    config: { stackColumn: "client" },
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "By client",
    viewType: "grid",
    config: { groupBy: [{ column: "client", direction: "asc" }] },
  });
  await page.reload();
  await page.getByRole("link", { name: "Clients' board" }).click();
  const { column, card, names, columns } = boardOf(page);
  await expect.poll(names).toEqual(["No value", "Acme", "Martin", "Martin"]);
  const holding = (name: string) =>
    columns.filter({ has: page.getByRole("button", { name, exact: true }) });
  await expect(holding("Ash")).toHaveAttribute("aria-label", "Martin");
  expect(await accessibilityViolations(page)).toEqual([]);

  // From one client to another of the same name: only the row tells them.
  await carry(page, card(holding("Ash"), "Ash"), holding("Birch"));
  await expect.poll(names).toEqual(["No value", "Acme", "Martin"]);
  await expect(
    holding("Birch").getByRole("button", { name: /^Move / }),
  ).toHaveCount(2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(names).toEqual(["No value", "Acme", "Martin", "Martin"]);
  // One of them folded, the other stays open, and so after a reload.
  await holding("Ash")
    .getByRole("button", { name: "Collapse column Martin" })
    .click();
  await expect.poll(names).toEqual(["No value", "Acme", "Martin"]);
  await expect(card(holding("Birch"), "Birch")).toBeVisible();
  await page.reload();
  await expect.poll(names).toEqual(["No value", "Acme", "Martin"]);
  await page.getByRole("button", { name: "Martin", expanded: false }).click();
  await expect.poll(names).toEqual(["No value", "Acme", "Martin", "Martin"]);

  // A card added to a client's column is linked to it, one taken off is not.
  await addAndOpen(column("Acme"));
  const panel = page.getByRole("complementary", { name: "Row" });
  await expect(panel.getByText("Acme")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await carry(page, card(column("Acme"), "Cedar"), column("No value"));
  await expect(card(column("No value"), "Cedar")).toBeVisible();

  // One that waits for the card sent before it, and that someone else moves
  // meanwhile, stays where they put it.
  const waiting: Array<() => void> = [];
  let slow = true;
  await page.route("**/trpc/rows.updateMany**", async (route) => {
    if (slow) await new Promise<void>((go) => waiting.push(go));
    await route.continue();
  });
  await carry(page, card(column("No value"), "Dogwood"), column("Acme"));
  await expect.poll(() => waiting.length).toBe(1);
  await carry(page, card(holding("Ash"), "Ash"), column("Acme"));
  await expect(card(column("Acme"), "Ash")).toBeVisible();
  const readAgain = page.waitForResponse("**/trpc/*rows.read*");
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: cards[0], values: { client: [south] } }],
  });
  await readAgain;
  slow = false;
  waiting[0]?.();
  await expect(
    page.getByText(/^Someone changed this value while you were changing it/),
  ).toBeVisible();
  await expect(card(holding("Birch"), "Ash")).toBeVisible();
  await expect(card(column("Acme"), "Dogwood")).toBeVisible();
  await send(page, "rows.updateMany", {
    tableId,
    updates: [
      { rowId: cards[0], values: { client: [north] } },
      { rowId: cards[3], values: { client: [] } },
    ],
  });
  await expect(card(column("No value"), "Dogwood")).toBeVisible();

  // A grid grouped by the link takes a row to another group the same way.
  await page.getByRole("link", { name: "By client", exact: true }).click();
  const grid = page.getByRole("grid");
  const line = (name: string) =>
    grid
      .getByRole("row")
      .filter({ has: page.getByText(name, { exact: true }) });
  const clientOf = (name: string) =>
    line(name).locator('[data-column="client"]');
  await expect(clientOf("Cedar")).toHaveText("");
  const start = await line("Cedar").getByRole("rowheader").boundingBox();
  const end = await line("Ash").boundingBox();
  if (!start || !end) throw new Error("no line to carry");
  await page.mouse.move(start.x + 10, start.y + 8);
  await page.mouse.down();
  await page.mouse.move(start.x + 20, start.y + 20, { steps: 4 });
  await page.mouse.move(end.x + 60, end.y + end.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(clientOf("Cedar")).toHaveText("Martin");

  // Its public link is the same board, each column read by its own row.
  const { token } = await send<{ token: string }>(page, "catalog.createShare", {
    viewId: view.id,
  });
  const someone = await browser.newContext(from("198.51.100.142"));
  const reader = await someone.newPage();
  await reader.goto(`/s/${token}`);
  const shared = boardOf(reader);
  await expect
    .poll(shared.names)
    .toEqual(["No value", "Acme", "Martin", "Martin"]);
  const cardsOf = async (at: number) =>
    shared.column("Martin", at).getByRole("listitem").count();
  await expect
    .poll(async () => [await cardsOf(0), await cardsOf(1)].toSorted())
    .toEqual([1, 2]);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await someone.close();
});

test("a card added to the column without a value stays there, a default or not", async ({
  page,
}) => {
  await signUpWithTable(page, "Stays Put");
  const { tableId } = idsIn(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "stage",
    label: "Stage",
    fieldType: "single_select",
    options: ["Open", "Closed"],
    defaultValue: "Open",
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Stages",
    viewType: "kanban",
    config: { stackColumn: "stage" },
  });
  await page.reload();
  await page.getByRole("link", { name: "Stages", exact: true }).click();
  const { column, card, names } = boardOf(page);
  await expect.poll(names).toEqual(["No value", "Open", "Closed"]);

  // Added at once.
  const nobody = column("No value");
  await addAndOpen(nobody);
  await expect(nobody.getByRole("button", { name: /^Move / })).toHaveCount(1);
  await page.keyboard.press("Escape");

  // Filled first, as a required field asks.
  await send(page, "catalog.addColumn", {
    tableId,
    name: "code",
    label: "Code",
    fieldType: "text",
    required: true,
  });
  await page.reload();
  await nobody.getByRole("button", { name: "Add a card" }).click();
  const filling = page.getByRole("dialog", { name: "New row" });
  await expect(filling.getByLabel("Stage")).toHaveValue("");
  await filling.getByLabel("Name").fill("Dogwood");
  await filling.getByLabel(/^Code/).fill("D1");
  await filling.getByRole("button", { name: "Add" }).click();
  await expect(filling).toHaveCount(0);
  await expect(card(nobody, "Dogwood")).toBeVisible();
  await expect(card(column("Open"), "Dogwood")).toHaveCount(0);
});

test("a card goes where it is dropped in another column, and a column folded stays so once its option is renamed", async ({
  page,
}) => {
  await signUpWithTable(page, "Card Placer");
  const { tableId } = idsIn(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      ...["Ash", "Birch", "Cedar"].map((name) => ({
        name,
        status: "To do",
        notes: "Dry",
      })),
      ...["Oak", "Pine", "Rowan"].map((name) => ({
        name,
        status: "In progress",
      })),
    ],
  });
  // Made by its name alone, as from the bar: it keeps the field of its
  // columns all the same.
  // The field of its columns, picked for its cards before, is not on them.
  const { id: viewId } = await send<{ id: string }>(
    page,
    "catalog.createView",
    { tableId, name: "Steps", viewType: "kanban" },
  );
  await send(page, "catalog.updateView", {
    viewId,
    patch: { cardFields: ["status", "notes"] },
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column } = boardOf(page);
  const cards = (name: string) =>
    column(name)
      .getByRole("button", { name: /^Move / })
      .evaluateAll((handles) =>
        handles.map((item) =>
          (item.getAttribute("aria-label") ?? "").replace("Move ", ""),
        ),
      );
  const boxOf = async (name: string) => {
    const box = await page
      .getByRole("group", { name, exact: true })
      .boundingBox();
    if (!box) throw new Error(`${name} is not drawn`);
    return box;
  };
  const drop = async (name: string, x: number, y: number) => {
    const start = await boxOf(name);
    await page.mouse.move(start.x + 30, start.y + 8);
    await page.mouse.down();
    await page.mouse.move(start.x + 40, start.y + 20, { steps: 4 });
    await page.mouse.move(x, y, { steps: 12 });
    await page.mouse.up();
  };
  await expect.poll(() => cards("To do")).toEqual(["Ash", "Birch", "Cedar"]);
  const first = page.getByRole("group", { name: "Ash", exact: true });
  await expect(first.getByText("Dry")).toBeVisible();
  await expect(first.getByText("To do")).toHaveCount(0);

  // Over the lower half of the last card: after it.
  const rowan = await boxOf("Rowan");
  await drop("Ash", rowan.x + 60, rowan.y + rowan.height - 6);
  await expect
    .poll(() => cards("In progress"))
    .toEqual(["Oak", "Pine", "Rowan", "Ash"]);
  // In the empty room under them all: last.
  const ash = await boxOf("Ash");
  await drop("Birch", ash.x + 60, ash.y + ash.height + 40);
  await expect
    .poll(() => cards("In progress"))
    .toEqual(["Oak", "Pine", "Rowan", "Ash", "Birch"]);
  // Between two cards: between them, not last.
  const pine = await boxOf("Pine");
  await drop("Cedar", pine.x + 60, pine.y - 4);
  await expect
    .poll(() => cards("In progress"))
    .toEqual(["Oak", "Cedar", "Pine", "Rowan", "Ash", "Birch"]);
  // In its own column too, and it stays there.
  const last = await boxOf("Birch");
  await drop("Oak", last.x + 60, last.y + last.height + 40);
  const placed = ["Cedar", "Pine", "Rowan", "Ash", "Birch", "Oak"];
  await expect.poll(() => cards("In progress")).toEqual(placed);
  await page.reload();
  await expect.poll(() => cards("In progress")).toEqual(placed);

  // From the keyboard, a card put in the column and beside no other is last.
  await page.getByRole("button", { name: "Move Pine", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(column("To do")).toBeFocused({ timeout: 500 });
  }).toPass();
  await page.keyboard.press("Enter");
  await expect.poll(() => cards("To do")).toEqual(["Pine"]);

  // Pressed twice, one card is added.
  let asked = 0;
  page.on("request", (request) => {
    asked += request.url().split("rows.insert").length - 1;
  });
  await column("Done").getByRole("button", { name: "Add a card" }).click();
  await column("Done").getByRole("button", { name: "Add and open" }).dblclick();
  await expect(
    page.getByRole("complementary", { name: "Row details" }),
  ).toBeVisible();
  expect(asked).toBe(1);
  await page.keyboard.press("Escape");

  // Folded, then its option renamed: the column is folded still.
  await column("In progress")
    .getByRole("button", { name: /^Collapse column/ })
    .click();
  const folded = (name: string) =>
    page
      .getByRole("main")
      .getByRole("region", { name, exact: true })
      .locator("button[aria-expanded=false]");
  await expect(folded("In progress")).toBeVisible();
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "status",
    config: {
      options: ["To do", "Under way", "Done"].map((name) => ({
        name,
        color: "gray",
      })),
    },
    optionRenames: [{ from: "In progress", to: "Under way" }],
  });
  await page.reload();
  await expect(folded("Under way")).toBeVisible();
});

test("the card open in the panel is marked, and the next is the next one drawn", async ({
  page,
}) => {
  await signUpWithTable(page, "Card Reader");
  const { tableId } = idsIn(page);
  const many = Array.from({ length: 30 }, (_, at) => `Ash ${String(at + 1)}`);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      ...many.map((name) => ({ name, status: "To do" })),
      { name: "Oak", status: "In progress" },
      { name: "Pine", status: "Done" },
      { name: "Loose", status: null },
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column, card } = boardOf(page);
  const panel = page.getByRole("complementary", { name: "Row details" });
  const marked = page.getByRole("main").locator("[aria-current=true]");
  const next = panel.getByRole("button", { name: "Next row" });
  const previous = panel.getByRole("button", { name: "Previous row" });
  const shows = async (name: string) => {
    await expect(
      panel.getByRole("heading", { name: `Edit Name ${name}`, exact: true }),
    ).toBeVisible();
    await expect(marked).toHaveCount(1);
    await expect(marked).toHaveText(name);
    await expect(marked).toBeInViewport({ ratio: 1 });
  };

  // The cards that hold no value are drawn first, and read last.
  await card(page.getByRole("main"), "Loose").click();
  await shows("Loose");
  await expect(previous).toBeDisabled();
  await next.click();
  await shows("Ash 1");
  await previous.click();
  await shows("Loose");

  // A column folded is passed over; one longer than the screen is brought
  // to the card opened, from the next column back to its last.
  await column("In progress")
    .getByRole("button", { name: /^Collapse column/ })
    .click();
  await card(column("Done"), "Pine").click();
  await shows("Pine");
  await expect(next).toBeDisabled();
  await previous.click();
  await shows("Ash 30");
  await next.click();
  await shows("Pine");
  await previous.click();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Opened by its address, a card far below is brought into view too, and
  // so is its row in the grid.
  const steps = page.url();
  await page.reload();
  await shows("Ash 30");
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(marked).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 480 });
  await page.getByRole("link", { name: "Grid", exact: true }).click();
  const line = page.getByRole("row").and(page.locator("[aria-current=true]"));
  await page
    .getByRole("row")
    .filter({ hasText: "Ash 2" })
    .first()
    .getByRole("button", { name: "Expand row" })
    .click();
  await expect(line).toContainText("Ash 2");
  for (let step = 0; step < 18; step += 1) await next.click();
  await expect(line).toContainText("Ash 20");
  // Wider than the page, a row is all there by its number.
  await expect(line.getByRole("rowheader")).toBeInViewport({ ratio: 1 });

  // So is one far below what is read as the view opens.
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 300 }, (_, at) => ({
      name: `Elm ${String(at + 1)}`,
      status: "Done",
    })),
  });
  const openAt = (address: string, at: number) => {
    const link = new URL(address);
    link.searchParams.set("row", ids[at] ?? "");
    return page.goto(link.href);
  };
  const grid = page.url();
  await openAt(steps, 249);
  await shows("Elm 250");
  await openAt(grid, 249);
  await expect(line).toContainText("Elm 250");
  await expect(line.getByRole("rowheader")).toBeInViewport({ ratio: 1 });
  await panel.getByRole("button", { name: "Close" }).click();

  // Not under who has gone on in the view before it is found.
  const cell = (name: string) =>
    page.getByRole("gridcell", { name: `Name: ${name}`, exact: true });
  await page.getByRole("grid").evaluate((node) => node.scrollTo(0, 0));
  await expect(cell("Ash 1")).toBeVisible();
  let found = () => {};
  const looked = new Promise<void>((asked) => {
    void page.route("**/trpc/*rows.place*", async (route) => {
      asked();
      await new Promise<void>((answer) => {
        found = answer;
      });
      await route.continue();
    });
  });
  await openAt(grid, 279);
  await expect(panel.getByRole("heading", { name: /Elm 280/ })).toBeVisible();
  await looked;
  await cell("Ash 2").hover();
  await page.mouse.wheel(0, 64);
  await expect
    .poll(() => page.getByRole("grid").evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
  const read = page.waitForResponse("**/trpc/*rows.read*");
  found();
  await read;
  await page.waitForLoadState("networkidle");
  await expect(cell("Ash 5")).toBeInViewport();
  await expect(line).toHaveCount(0);
});

/** A board by stage, of so many of them and so many cards in each. */
async function openStages(
  page: Page,
  person: string,
  { stages, each }: { stages: number; each: number },
) {
  await signUpWithTable(page, person);
  const { tableId } = idsIn(page);
  const names = Array.from(
    { length: stages },
    (_, at) => `Stage ${String(at + 1)}`,
  );
  await send(page, "catalog.addColumn", {
    tableId,
    name: "stage",
    label: "Stage",
    fieldType: "single_select",
    options: names,
  });
  const rows = new Map<string, string>();
  for (const stage of names) {
    const cards = Array.from({ length: each }, (_, at) => ({
      name: `${stage}, ${String(at + 1)}`,
      stage,
      status: "To do",
      notes: "Dry",
    }));
    const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
      tableId,
      rows: cards,
    });
    for (const [at, { name }] of cards.entries()) rows.set(name, ids[at] ?? "");
  }
  const view = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Stages",
    viewType: "kanban",
    config: { stackColumn: "stage" },
  });
  const address = `${page.url().split("/t/")[0] ?? ""}/t/${tableId}/${view.id}`;
  const open = (row?: string) =>
    page.goto(row ? `${address}?row=${rows.get(row) ?? ""}` : address);
  return { ...boardOf(page), open, tableId, viewId: view.id, rows };
}

test("a board of many columns draws the cards of those near the screen, and goes to the one asked for", async ({
  page,
}) => {
  const { column, columns, card, open } = await openStages(page, "Wide Board", {
    stages: 40,
    each: 12,
  });
  await open();
  const main = page.getByRole("main");
  const board = column("Stage 1").locator("xpath=..");
  const across = (to: "start" | "end") =>
    board.evaluate((it, side) => {
      it.scrollLeft = side === "end" ? it.scrollWidth : 0;
    }, to);
  const list = (name: string) => column(name).locator("[data-list]");
  const size = (name: string) =>
    column(name).evaluate((it) => [
      it.getBoundingClientRect().width,
      it.querySelector("[data-list]")?.scrollHeight,
    ]);
  await expect(card(main, "Stage 1, 1")).toBeVisible();
  // Each column has its head, its count and its room, its cards or not.
  await expect(columns).toHaveCount(41);
  await expect(column("Stage 30")).toContainText("12");
  await expect(column("Stage 30").locator("[data-card]")).toHaveCount(0);
  const drawn = () => main.locator("[data-card]").count();
  expect(await drawn()).toBeLessThan(200);
  expect((await size("Stage 30"))[0]).toBe((await size("Stage 1"))[0]);

  // One that is left and come back to is where it was, as tall as it was.
  await expect(card(main, "Stage 2, 1")).toBeVisible();
  const second = await size("Stage 2");
  await list("Stage 1").evaluate((it) => {
    it.scrollTop = it.scrollHeight;
  });
  await expect(card(main, "Stage 1, 12")).toBeInViewport({ ratio: 1 });
  const [before, place] = [
    await size("Stage 1"),
    await list("Stage 1").evaluate((it) => it.scrollTop),
  ];
  await across("end");
  await expect(card(main, "Stage 40, 1")).toBeInViewport();
  await expect(column("Stage 2").locator("[data-card]")).toHaveCount(0);
  expect(await size("Stage 2")).toEqual(second);
  expect(await size("Stage 1")).toEqual(before);
  await across("start");
  await expect(card(main, "Stage 1, 12")).toBeInViewport({ ratio: 1 });
  expect(await list("Stage 1").evaluate((it) => it.scrollTop)).toBe(place);

  // A card sent there from its menu is counted there, and comes back.
  await card(main, "Stage 2, 1").hover();
  await page
    .getByRole("button", { name: "Actions for Stage 2, 1", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Stage 35", exact: true }).click();
  await expect(column("Stage 35")).toContainText("13");
  await across("end");
  await list("Stage 35").evaluate((it) => {
    it.scrollTop = it.scrollHeight;
  });
  await expect(card(column("Stage 35"), "Stage 2, 1")).toBeVisible();
  await across("start");
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(card(column("Stage 2"), "Stage 2, 1")).toBeInViewport();
  await expect(column("Stage 35")).toContainText("12");

  // Carried there from the keyboard, past columns that are drawn meanwhile: the
  // board has as few cards as before once it is dropped.
  await page
    .getByRole("button", { name: "Move Stage 2, 1", exact: true })
    .press("Enter");
  const far = column("Stage 35");
  for (let step = 0; step < 100; step += 1) {
    if (await far.evaluate((it) => it === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(far).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(far).toContainText("13");
  await expect(far).toBeInViewport({ ratio: 1 });
  await expect.poll(drawn).toBeLessThan(200);

  // Opened by its address, one far across and down; then the next.
  await open("Stage 30, 12");
  const marked = main.locator("[aria-current=true]");
  await expect(marked).toHaveText("Stage 30, 12");
  await expect(marked).toBeInViewport({ ratio: 1 });
  await page
    .getByRole("complementary", { name: "Row details" })
    .getByRole("button", { name: "Next row" })
    .click();
  await expect(marked).toHaveText("Stage 31, 1");
  await expect(marked).toBeInViewport({ ratio: 1 });
  expect(await accessibilityViolations(page)).toEqual([]);
});

// Cards are as tall as what they show, known once they are read: those over
// the one asked for may be read after it, and push it down.
test("the card opened by its address stays in sight while those over it are read", async ({
  page,
}) => {
  const { card, column, open } = await openStages(page, "Slow Reader", {
    stages: 3,
    each: 300,
  });
  let late = { from: "", asked: new Set(), waited: Promise.resolve() };
  /** Keeps the hundred cards read from one on waiting, until they are let go. */
  const hold = (from: number) => {
    let letGo = () => {};
    const waited = new Promise<void>((go) => {
      letGo = go;
    });
    late = { from: String(from), asked: new Set(), waited };
    return letGo;
  };
  await page.route("**/trpc/*rows.read*", async (route) => {
    const request = route.request();
    const said = decodeURIComponent(request.url()) + (request.postData() ?? "");
    const offsets = [...said.matchAll(/"offset":(\d+)/g)].map(([, at]) => at);
    const { asked, from, waited } = late;
    for (const at of offsets) asked.add(at);
    if (offsets.includes(from)) await waited;
    await route.continue();
  });
  // Found once the first cards are asked for, its own are not asked for with them.
  await page.route("**/trpc/*rows.place*", async (route) => {
    await expect.poll(() => late.asked.has("300")).toBe(true);
    await route.continue();
  });
  const main = page.getByRole("main");
  const marked = main.locator("[aria-current=true]");
  const frames = () =>
    page.evaluate(async () => {
      for (let frame = 0; frame < 20; frame += 1)
        await new Promise((next) => requestAnimationFrame(next));
    });
  // The card is the two hundredth of its column. The first ones are drawn before
  // it is gone to, and those of the hundred before its own are just over it.
  for (const from of [300, 400]) {
    const letGo = hold(from);
    await open("Stage 2, 202");
    await expect(marked).toHaveText("Stage 2, 202");
    await expect(marked).toBeInViewport({ ratio: 1 });
    expect(late.asked).toContain(String(from));
    await frames();
    const read = page.waitForResponse("**/trpc/*rows.read*");
    letGo();
    await read;
    await frames();
    await expect(card(main, "Stage 2, 199")).toBeVisible();
    await expect(marked).toBeInViewport({ ratio: 1 });
  }

  // Nor is one brought back to it: what scrolls a list may press nothing in the
  // page, as the browser's own search.
  const list = column("Stage 2").locator("[data-list]");
  const scroll = (to: number) =>
    list.evaluate(async (it, top) => {
      it.scrollTop = top;
      for (let frame = 0; frame < 20; frame += 1)
        await new Promise((next) => requestAnimationFrame(next));
      return Math.round(it.scrollTop);
    }, to);
  expect(await scroll(3000)).toBe(3000);
  await expect(marked).toHaveCount(0);

  // While those over it are being read too.
  const letGo = hold(400);
  await open("Stage 2, 202");
  await expect(marked).toBeInViewport({ ratio: 1 });
  expect(late.asked).toContain("400");
  const elsewhere = (await list.evaluate((it) => it.scrollTop)) + 2000;
  expect(await scroll(elsewhere)).toBe(elsewhere);
  letGo();
  await expect(marked).toHaveCount(0);
  expect(await scroll(elsewhere)).toBe(elsewhere);
});

// Zoomed into with two fingers, a page shows a part of itself: where one writes.
test("a page zoomed into stays where one writes, its card kept in sight behind", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "the zoom is set by Chromium's tools");
  const { open, tableId, viewId, rows } = await openStages(
    page,
    "Close Reader",
    { stages: 3, each: 60 },
  );
  const panel = page.getByRole("complementary", { name: "Row details" });
  const marked = page.getByRole("main").locator("[aria-current=true]");
  const near = page.getByText("Changed by someone", { exact: false });
  const zoom = await context.newCDPSession(page);
  const scale = (pageScaleFactor: number) =>
    zoom.send("Emulation.setPageScaleFactor", { pageScaleFactor });
  const seen = () =>
    page.evaluate(() => [
      Math.round(window.visualViewport?.offsetLeft ?? 0),
      Math.round(window.visualViewport?.offsetTop ?? 0),
    ]);
  const sees = (config: Record<string, unknown>) =>
    send(page, "catalog.updateView", {
      viewId,
      config: { stackColumn: "stage", ...config },
    });

  for (const config of [{}, { laneColumn: "status" }]) {
    await sees(config);
    await open("Stage 2, 40");
    await expect(marked).toBeInViewport({ ratio: 1 });
    await scale(2);
    await panel
      .getByRole("button", { name: "Edit Notes" })
      .evaluate((it: HTMLElement) => it.click());
    const notes = panel.getByRole("textbox", { name: "Notes" });
    await notes.evaluate((it) =>
      it.scrollIntoView({ block: "center", inline: "center" }),
    );
    const before = await seen();
    expect(before[1]).toBeGreaterThan(0);
    await page.keyboard.type("more words");
    expect(await seen()).toEqual(before);
    // Nor for what someone changes over the card meanwhile.
    await send(page, "rows.updateMany", {
      tableId,
      updates: [
        {
          rowId: rows.get("Stage 2, 38"),
          values: { notes: `Changed by someone\n${"and again\n".repeat(4)}` },
        },
      ],
    });
    await expect(near).toBeAttached();
    expect(await seen()).toEqual(before);
    await page.keyboard.press("Escape");
    await scale(1);
    await expect(marked).toBeInViewport({ ratio: 1 });
    await send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: rows.get("Stage 2, 38"), values: { notes: "Dry" } }],
    });
  }
});

// A card not read yet is drawn as tall as one is taken to be.
test("the cards in sight keep their place as those over them are read", async ({
  page,
}) => {
  const { card, column, open } = await openStages(page, "Upward Reader", {
    stages: 3,
    each: 300,
  });
  let letGo = () => {};
  const waited = new Promise<void>((go) => {
    letGo = go;
  });
  let asked = false;
  await page.route("**/trpc/*rows.read*", async (route) => {
    const request = route.request();
    const said = decodeURIComponent(request.url()) + (request.postData() ?? "");
    if (said.includes('"offset":400')) {
      asked = true;
      await waited;
    }
    await route.continue();
  });
  await open("Stage 2, 215");
  const list = column("Stage 2").locator("[data-list]");
  const first = card(column("Stage 2"), "Stage 2, 201");
  // Up to the first of the cards read, by hand: those over it are awaited.
  await expect(async () => {
    await list.evaluate((it) => {
      it.scrollTop -= 200;
    });
    await expect(first).toBeInViewport({ ratio: 1, timeout: 200 });
  }).toPass();
  await expect.poll(() => asked).toBe(true);
  await list.evaluate((it) => {
    it.scrollTop -= 150;
  });
  await expect(first).toBeInViewport({ ratio: 1 });
  const place = async () => Math.round((await first.boundingBox())?.y ?? 0);
  const before = await place();
  letGo();
  await expect(card(column("Stage 2"), "Stage 2, 200")).toBeVisible();
  await expect.poll(place).toBe(before);
});

test("a card is sent to another column from its menu, a hidden one included, and the keyboard goes on", async ({
  page,
}) => {
  await signUpWithTable(page, "Card Sender");
  const { tableId } = idsIn(page);
  const many = Array.from({ length: 450 }, (_, at) => `Oak ${String(at + 1)}`);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      ...["Ash", "Birch", "Cedar"].map((name) => ({ name, status: "To do" })),
      ...many.map((name) => ({ name, status: "In progress" })),
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
    config: { hideEmptyStacks: true },
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column, card } = boardOf(page);
  const cards = (name: string) =>
    column(name)
      .getByRole("button", { name: /^Move / })
      .evaluateAll((handles) =>
        handles.map((item) =>
          (item.getAttribute("aria-label") ?? "").replace("Move ", ""),
        ),
      );
  const actions = (name: string) =>
    page.getByRole("button", { name: `Actions for ${name}`, exact: true });
  const choose = (name: string) =>
    page.getByRole("menuitem", { name, exact: true }).click();
  const said = (name: string) =>
    expect(page.getByText(`Moved to ${name}`, { exact: true })).toBeVisible();
  await expect.poll(() => cards("To do")).toEqual(["Ash", "Birch", "Cedar"]);

  // An end of its own column: only those it is not at.
  await expect(actions("Birch")).toHaveCSS("opacity", "0");
  await card(column("To do"), "Birch").hover();
  await expect(actions("Birch")).toHaveCSS("opacity", "1");
  await actions("Birch").click();
  expect(await accessibilityViolations(page)).toEqual([]);
  await expect(page.getByRole("menuitem")).toHaveText([
    "No value",
    "In progress",
    "Done",
    "Move to the top",
    "Move to the bottom",
  ]);
  await choose("Move to the bottom");
  await expect.poll(() => cards("To do")).toEqual(["Ash", "Cedar", "Birch"]);
  await card(column("To do"), "Birch").hover();
  await actions("Birch").click();
  await expect(
    page.getByRole("menuitem", { name: "Move to the bottom" }),
  ).toHaveCount(0);
  await choose("Move to the top");
  await expect.poll(() => cards("To do")).toEqual(["Birch", "Ash", "Cedar"]);

  // Into a column longer than what is read of it: after its last card, which
  // no column drawn beside it has had read.
  await card(column("To do"), "Ash").hover();
  await actions("Ash").click();
  await choose("In progress");
  await said("In progress");
  await expect.poll(() => cards("To do")).toEqual(["Birch", "Cedar"]);
  await page.reload();
  await card(column("In progress"), "Oak 1").click();
  const panel = page.getByRole("complementary", { name: "Row details" });
  await panel.getByRole("button", { name: "Close" }).click();
  await column("In progress")
    .getByRole("group", { name: "Oak 1", exact: true })
    .evaluate((item) => {
      const list = item.closest(".overflow-y-auto");
      list?.scrollTo(0, list.scrollHeight);
    });
  await expect(async () => {
    await column("In progress").evaluate((item) => {
      const list = item.querySelector(".overflow-y-auto");
      list?.scrollTo(0, list.scrollHeight);
    });
    expect((await cards("In progress")).slice(-2)).toEqual(["Oak 450", "Ash"]);
  }).toPass();

  // To a column hidden while it is empty, where no card can be dropped; from
  // the keyboard, which goes on with the card that comes in its place.
  await card(column("To do"), "Birch").focus();
  await page.keyboard.press("Tab");
  await expect(actions("Birch")).toBeFocused();
  await expect(actions("Birch")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Done");
  await page.keyboard.press("Enter");
  await said("Done");
  await expect.poll(() => cards("Done")).toEqual(["Birch"]);
  await expect(card(column("To do"), "Cedar")).toBeFocused();

  // One step back takes the card where it was.
  await card(column("To do"), "Cedar").hover();
  await actions("Cedar").click();
  await choose("No value");
  await said("No value");
  await expect(column("To do")).toHaveCount(0);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect.poll(() => cards("To do")).toEqual(["Cedar"]);

  // A column that would refuse the card is not offered: that of no value once
  // the field asks for one, that of an option its list has lost.
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "status",
    required: true,
    config: {
      options: ["To do", "In progress"].map((name) => ({
        name,
        color: "gray",
      })),
    },
  });
  await page.reload();
  await expect.poll(() => cards("Done")).toEqual(["Birch"]);
  await actions("Cedar").press("Enter");
  await expect(page.getByRole("menuitem")).toHaveText(["In progress"]);
});

test("a card is drawn where it is dropped while it is saved, and goes back when it is not", async ({
  page,
}) => {
  await signUpWithTable(page, "Slow Board");
  const { tableId } = idsIn(page);
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Ash", status: "To do" },
      { name: "Birch", status: "To do" },
      { name: "Cedar", status: "To do" },
      { name: "Elm", status: "In progress" },
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column, card } = boardOf(page);
  const cards = (name: string) =>
    column(name)
      .getByRole("group")
      .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
  await expect.poll(() => cards("To do")).toEqual(["Ash", "Birch", "Cedar"]);

  // Every write of values waits for the test: the network is slow.
  const waiting: Array<(how: "sent" | "lost") => void> = [];
  let slow = true;
  await page.route("**/trpc/rows.updateMany**", async (route) => {
    const how = await new Promise<"sent" | "lost">((answer) => {
      if (slow) waiting.push(answer);
      else answer("sent");
    });
    await (how === "sent" ? route.continue() : route.abort());
  });
  /** What the board shows from now on, each time it changes. */
  const film = () =>
    page.evaluate(() => {
      const shown: string[] = [];
      Object.assign(window, { shown });
      const look = () => {
        const now = ["To do", "In progress"]
          .map((name) =>
            [
              ...document.querySelectorAll(
                `section[aria-label="${name}"] [role=group]`,
              ),
            ]
              .map((one) => one.getAttribute("aria-label"))
              .join(" "),
          )
          .join(" | ");
        if (shown.at(-1) !== now) shown.push(now);
        requestAnimationFrame(look);
      };
      look();
    });
  const filmed = () =>
    page.evaluate(() => (window as unknown as { shown: string[] }).shown);

  await film();
  await carry(page, card(column("To do"), "Ash"), column("In progress"));
  await expect.poll(() => cards("In progress")).toEqual(["Elm", "Ash"]);
  // The next one goes after it, and is saved after it.
  await carry(page, card(column("To do"), "Birch"), column("In progress"));
  await expect
    .poll(() => cards("In progress"))
    .toEqual(["Elm", "Ash", "Birch"]);
  await expect.poll(() => waiting.length).toBe(1);
  waiting[0]?.("sent");
  await expect.poll(() => waiting.length).toBe(2);
  const placed = page.waitForResponse("**/trpc/rows.move**");
  waiting[1]?.("sent");
  await placed;
  await expect(page.getByRole("status").getByText(/^Saved/)).toBeVisible();
  // Read again meanwhile, the board has not moved: no card went back.
  await page.waitForLoadState("networkidle");
  expect(await filmed()).toEqual([
    "Ash Birch Cedar | Elm",
    "Birch Cedar | Elm Ash",
    "Cedar | Elm Ash Birch",
  ]);
  await page.reload();
  await expect
    .poll(() => cards("In progress"))
    .toEqual(["Elm", "Ash", "Birch"]);

  expect(await allSent(page)).toBe(true);
  // Never saved, it goes back where it was.
  await carry(page, card(column("To do"), "Cedar"), column("In progress"));
  await expect
    .poll(() => cards("In progress"))
    .toEqual(["Elm", "Ash", "Birch", "Cedar"]);
  await expect.poll(() => waiting.length).toBe(3);
  // Its place is written after its values: a page left now would lose it.
  expect(await allSent(page)).toBe(false);
  waiting[2]?.("lost");
  await expect.poll(() => cards("To do")).toEqual(["Cedar"]);
  await expect
    .poll(() => cards("In progress"))
    .toEqual(["Elm", "Ash", "Birch"]);

  // Two cards wait for the one before them, one sent up its own column and
  // one to another, while someone else moves both: their move is kept.
  await carry(page, card(column("In progress"), "Elm"), column("To do"));
  await expect.poll(() => waiting.length).toBe(4);
  await page.getByRole("button", { name: "Actions for Birch" }).press("Enter");
  await page.getByRole("menuitem", { name: "Move to the top" }).press("Enter");
  await expect.poll(() => cards("In progress")).toEqual(["Birch", "Ash"]);
  await carry(page, card(column("In progress"), "Ash"), column("To do"));
  await expect.poll(() => cards("To do")).toEqual(["Cedar", "Elm", "Ash"]);
  const readAgain = page.waitForResponse("**/trpc/*rows.read*");
  await send(page, "rows.updateMany", {
    tableId,
    updates: ids
      .slice(0, 2)
      .map((rowId) => ({ rowId, values: { status: "Done" } })),
  });
  await readAgain;
  slow = false;
  waiting[3]?.("sent");
  await expect(
    page.getByText(/^Someone changed this value while you were changing it/),
  ).toBeVisible();
  await expect
    .poll(async () => (await cards("Done")).toSorted())
    .toEqual(["Ash", "Birch"]);
  await expect.poll(() => cards("To do")).toEqual(["Cedar", "Elm"]);
  await page.reload();
  await expect
    .poll(async () => (await cards("Done")).toSorted())
    .toEqual(["Ash", "Birch"]);
  await expect.poll(() => cards("To do")).toEqual(["Cedar", "Elm"]);
});

test("Undo takes back the last thing done on a board while it is still being saved", async ({
  page,
}) => {
  await signUpWithTable(page, "Undo Board");
  const { tableId } = idsIn(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Elm", status: "In progress" },
      { name: "Ash", status: "To do" },
      { name: "Birch", status: "To do" },
      { name: "Cedar", status: "To do" },
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column, card } = boardOf(page);
  const cards = (name: string) =>
    column(name)
      .getByRole("group")
      .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  /** The rows in the table's own order, whatever column each is in. */
  const order = async () => {
    const asked = encodeURIComponent(JSON.stringify({ tableId, limit: 100 }));
    const read = await page.request.get(`/trpc/rows.read?input=${asked}`);
    const { result } = (await read.json()) as {
      result: { data: { rows: Array<{ name: string }> } };
    };
    return result.data.rows.map(({ name }) => name);
  };
  await expect.poll(() => cards("To do")).toEqual(["Ash", "Birch", "Cedar"]);

  // Alone in its column, a card goes back to its place among all the rows.
  await carry(page, card(column("In progress"), "Elm"), column("To do"));
  await expect.poll(order).toEqual(["Ash", "Birch", "Cedar", "Elm"]);
  await undo.click();
  await expect.poll(() => cards("In progress")).toEqual(["Elm"]);
  await expect.poll(order).toEqual(["Elm", "Ash", "Birch", "Cedar"]);
  await expect(undo).toBeDisabled();

  /** Holds what is written until it is called: the network is slow. */
  const holdWrites = async () => {
    let letGo = () => {};
    const held = new Promise<void>((done) => (letGo = done));
    await page.route(
      /\/trpc\/[^?]*rows\.(updateMany|move|insertMany)/,
      async (route) => {
        await held;
        await route.continue();
      },
    );
    return async () => {
      letGo();
      await expect.poll(() => allSent(page)).toBe(true);
      await page.unrouteAll();
    };
  };
  // Two cards sent one after the other: the last one comes back.
  let letGo = await holdWrites();
  await carry(page, card(column("To do"), "Ash"), column("In progress"));
  await expect.poll(() => cards("In progress")).toEqual(["Elm", "Ash"]);
  await carry(page, card(column("To do"), "Birch"), column("In progress"));
  await expect
    .poll(() => cards("In progress"))
    .toEqual(["Elm", "Ash", "Birch"]);
  await page.keyboard.press("ControlOrMeta+z");
  await letGo();
  await expect.poll(() => cards("To do")).toEqual(["Birch", "Cedar"]);
  await expect.poll(() => cards("In progress")).toEqual(["Elm", "Ash"]);

  // So does a card typed, and not the one moved before it.
  letGo = await holdWrites();
  await column("Done").getByRole("button", { name: "Add a card" }).click();
  await page.keyboard.type("Oak");
  await page.keyboard.press("Enter");
  await expect(column("Done").getByText("Oak")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+z");
  await letGo();
  await expect(column("Done").getByText("Oak")).toHaveCount(0);
  await expect.poll(() => cards("In progress")).toEqual(["Elm", "Ash"]);
  await undo.click();
  await expect.poll(() => cards("To do")).toEqual(["Ash", "Birch", "Cedar"]);

  // Sent to the wrong column, taken back and sent to another, all before the
  // first is saved: it ends in the last one, and nobody else is spoken of.
  const told = page.getByText(
    /^Someone changed this value while you were changing it/,
  );
  letGo = await holdWrites();
  await carry(page, card(column("To do"), "Cedar"), column("Done"));
  await expect.poll(() => cards("Done")).toEqual(["Cedar"]);
  await page.keyboard.press("ControlOrMeta+z");
  await carry(page, card(column("Done"), "Cedar"), column("In progress"));
  await letGo();
  await expect.poll(() => cards("In progress")).toEqual(["Elm", "Cedar"]);
  await expect(told).toHaveCount(0);
  await undo.click();
  await expect.poll(() => cards("To do")).toEqual(["Ash", "Birch", "Cedar"]);
  // So it is when it is already held as the undo is saved.
  letGo = await holdWrites();
  await carry(page, card(column("To do"), "Cedar"), column("Done"));
  await expect.poll(() => cards("Done")).toEqual(["Cedar"]);
  await page.keyboard.press("ControlOrMeta+z");
  await carry(
    page,
    card(column("Done"), "Cedar"),
    column("In progress"),
    async () => {
      await letGo();
      await expect
        .poll(() => cards("To do"))
        .toEqual(["Ash", "Birch", "Cedar"]);
    },
  );
  await expect.poll(() => cards("In progress")).toEqual(["Elm", "Cedar"]);
  await expect(told).toHaveCount(0);
  await undo.click();
  await expect.poll(() => cards("To do")).toEqual(["Ash", "Birch", "Cedar"]);

  // Refused, a move leaves nothing to undo, nor a word nobody typed.
  await expect(undo).toBeDisabled();
  await page.route("**/trpc/rows.updateMany**", (route) => route.abort());
  await carry(page, card(column("To do"), "Cedar"), column("Done"));
  await expect(
    page.getByText(/^The server could not be reached/),
  ).toBeVisible();
  await expect.poll(() => cards("Done")).toEqual([]);
  await expect(undo).toBeDisabled();
  await expect(page.getByText(/^What you typed/)).toHaveCount(0);
});

test("a card held while its long column is scrolled goes between the cards it is dropped on", async ({
  page,
}) => {
  await signUpWithTable(page, "Far Carrier");
  const { tableId } = idsIn(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 120 }, (_, at) => ({
      name: `Oak ${String(at + 1)}`,
      status: "To do",
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column, card } = boardOf(page);
  const oak = (at: number) => card(column("To do"), `Oak ${String(at)}`);
  const box = await oak(1).boundingBox();
  if (!box) throw new Error("no card to carry");
  await page.mouse.move(box.x + 30, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + 40, box.y + 200, { steps: 6 });
  await column("To do")
    .getByRole("group", { name: "Oak 2", exact: true })
    .evaluate((node) => {
      let list: Element | null = node;
      while (list && list.scrollHeight <= list.clientHeight + 1)
        list = list.parentElement;
      list?.scrollTo(0, list.scrollHeight / 2);
    });
  await expect(oak(1)).toHaveCount(0);
  // Between two cards, in the middle of those now drawn.
  const drawn = await column("To do")
    .getByRole("group")
    .evaluateAll((all) =>
      all
        .map((one) => ({
          name: one.getAttribute("aria-label") ?? "",
          bottom: one.getBoundingClientRect().bottom,
        }))
        .filter(({ bottom }) => bottom > 300),
    );
  const above = drawn[1];
  if (!above) throw new Error("no card to drop it under");
  await page.mouse.move(box.x + 45, above.bottom + 3, { steps: 6 });
  await page.mouse.up();
  const order = async () => {
    const asked = encodeURIComponent(JSON.stringify({ tableId, limit: 200 }));
    const read = await page.request.get(`/trpc/rows.read?input=${asked}`);
    const { result } = (await read.json()) as {
      result: { data: { rows: Array<{ name: string }> } };
    };
    const names = result.data.rows.map(({ name }) => name);
    return names[names.indexOf("Oak 1") - 1];
  };
  await expect.poll(order).toBe(above.name);
});

test("a card shows a picture of the row's files, and is carried by it", async ({
  page,
}) => {
  await signUpWithTable(page, "Picture Board");
  const { tableId } = idsIn(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "photo",
    label: "Photo",
    fieldType: "attachment",
  });
  const upload = async (name: string, mimeType: string, buffer: Buffer) => {
    const sent = await page.request.post(
      `/api/attachments?tableId=${tableId}`,
      {
        multipart: { file: { name, mimeType, buffer } },
      },
    );
    expect(sent.status(), await sent.text()).toBe(200);
    return ((await sent.json()) as { key: string }).key;
  };
  const picture = await upload(
    "shed.png",
    "image/png",
    await page.screenshot(),
  );
  const note = await upload("note.txt", "text/plain", Buffer.from("a note"));
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Ash", status: "To do", photo: [note, picture] },
      { name: "Birch", status: "To do", photo: [note] },
      { name: "Cedar", status: "To do" },
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column, card } = boardOf(page);
  const todo = column("To do");
  await expect(card(todo, "Ash")).toBeVisible();
  const ash = todo.getByRole("group", { name: "Ash", exact: true });
  await expect(ash.getByText("Photo", { exact: true })).toBeVisible();

  // The first file that is a picture, and no empty frame where none is.
  await page.getByLabel("Cover").selectOption({ label: "Photo" });
  const cover = todo.getByRole("img", { name: "shed.png" });
  await expect(cover).toBeVisible();
  await expect
    .poll(() => cover.evaluate((it) => (it as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  const heightOf = async (name: string) =>
    (await todo.getByRole("group", { name, exact: true }).boundingBox())
      ?.height ?? 0;
  await expect.poll(() => heightOf("Ash")).toBeGreaterThan(150);
  expect(await heightOf("Cedar")).toBeLessThan(100);
  // The files are told where no picture is, and not again under one.
  await expect(ash.getByText("Photo", { exact: true })).toHaveCount(0);
  await expect(cover).toHaveCount(1);
  await expect(
    todo
      .getByRole("group", { name: "Birch", exact: true })
      .getByText("Photo", { exact: true }),
  ).toBeVisible();
  // What moves the card stands beside its name, not over the picture.
  const under = await cover.boundingBox();
  const handle = await todo
    .getByRole("button", { name: "Move Ash", exact: true })
    .boundingBox();
  expect(handle?.y).toBeGreaterThanOrEqual(
    (under?.y ?? 0) + (under?.height ?? 0),
  );
  await page.getByLabel("Fit").selectOption({ label: "Contain" });
  await expect(cover).toHaveCSS("object-fit", "contain");
  expect(await accessibilityViolations(page)).toEqual([]);

  await carry(page, cover, column("Done"));
  await expect(card(column("Done"), "Ash")).toBeVisible();
  await expect(
    column("Done").getByRole("img", { name: "shed.png" }),
  ).toBeVisible();
});

test("cards are typed one after the other in a column", async ({ page }) => {
  await signUpWithTable(page, "Quick Board");
  const { tableId } = idsIn(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 12 }, (_, at) => ({
      name: `Oak ${String(at + 1)}`,
      status: "To do",
    })),
  });
  // The title alone is needed: it is what is typed.
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "name",
    required: true,
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column, card } = boardOf(page);
  const todo = column("To do");
  await expect(card(todo, "Oak 1")).toBeVisible();

  // Every new row waits for the test: the network is slow.
  const waiting: Array<(how: "sent" | "lost") => void> = [];
  await page.route("**/trpc/rows.insertMany**", async (route) => {
    const how = await new Promise<"sent" | "lost">((answer) => {
      waiting.push(answer);
    });
    await (how === "sent" ? route.continue() : route.abort());
  });
  const add = todo.getByRole("button", { name: "Add a card" });
  const title = todo.getByRole("textbox", { name: "Name" });
  await add.click();
  await expect(title).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.type("Pine");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Rowan");
  await page.keyboard.press("Enter");
  await expect(title).toHaveValue("");
  await expect(title).toBeFocused();
  // Both are seen at once, under a column longer than the screen, and are
  // saved in the order they were typed.
  await expect(todo.getByText("Rowan", { exact: true })).toBeInViewport();
  await page.evaluate(() => {
    const most = { cards: 0 };
    Object.assign(window, { most });
    const look = () => {
      const drawn = [...document.querySelectorAll("main section *")].filter(
        (one) => one.childElementCount === 0 && one.textContent === "Rowan",
      );
      most.cards = Math.max(most.cards, drawn.length);
      requestAnimationFrame(look);
    };
    look();
  });
  await expect.poll(() => waiting.length).toBe(1);
  waiting[0]?.("sent");
  await expect.poll(() => waiting.length).toBe(2);
  waiting[1]?.("sent");
  await expect(card(todo, "Rowan")).toBeInViewport();
  // Read in its place, it is drawn there alone, at no time twice.
  await page.waitForLoadState("networkidle");
  expect(
    await page.evaluate(
      () => (window as unknown as { most: { cards: number } }).most.cards,
    ),
  ).toBe(1);
  await expect(
    todo
      .getByRole("group")
      .evaluateAll((all) =>
        all.slice(-2).map((one) => one.getAttribute("aria-label")),
      ),
  ).resolves.toEqual(["Pine", "Rowan"]);

  // One that is refused is typed no second time.
  await page.keyboard.type("Sorbus");
  await page.keyboard.press("Enter");
  await expect.poll(() => waiting.length).toBe(3);
  waiting[2]?.("lost");
  await expect(title).toHaveValue("Sorbus");
  await expect(card(todo, "Sorbus")).toHaveCount(0);

  // Opened as it is added, to fill in the rest.
  await todo.getByRole("button", { name: "Add and open" }).click();
  await expect.poll(() => waiting.length).toBe(4);
  waiting[3]?.("sent");
  const panel = page.getByRole("complementary", { name: "Row" });
  await expect(panel.getByRole("heading", { name: /Sorbus/ })).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).click();

  // Escape puts the field away, and gives the keyboard back; so does going
  // elsewhere with nothing typed.
  await add.click();
  await page.keyboard.type("Never mind");
  await page.keyboard.press("Escape");
  await expect(title).toHaveCount(0);
  await expect(add).toBeFocused();
  await add.click();
  await expect(title).toBeFocused();
  await column("Done").getByRole("button", { name: "Add a card" }).click();
  await expect(title).toHaveCount(0);
  await expect(
    column("Done").getByRole("textbox", { name: "Name" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  // A browser that gives a button no focus as it is pressed: the field has
  // lost the keyboard to nothing by the time of the click.
  await add.click();
  await expect(title).toBeFocused();
  await loseKeyboardOnPress(page);
  await todo.getByRole("button", { name: "Add and open" }).click();
  const filling = page.getByRole("dialog", { name: "New row" });
  await expect(filling).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(filling).toBeHidden();
  await expect(title).toHaveCount(0);
  expect(waiting).toHaveLength(4);

  // One that the view leaves out is told so, with the way to it.
  const unseen = page.getByText(/but this view does not show it$/);
  await expect(unseen).toHaveCount(0);
  await page.getByLabel("Search this view").fill("Oak");
  await expect(card(todo, "Pine")).toHaveCount(0);
  await expect(card(todo, "Oak 1")).toBeVisible();
  await add.click();
  await page.keyboard.type("Fern");
  await page.keyboard.press("Enter");
  await expect.poll(() => waiting.length).toBe(5);
  waiting[4]?.("sent");
  await expect(unseen).toHaveText("Fern added, but this view does not show it");
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(panel.getByRole("heading", { name: /Fern/ })).toBeVisible();
});

// A field that wants a reason asks for each card, one after the other, though
// two of them are ready to ask at once.
test("every card typed is asked its reason, and none is lost", async ({
  page,
}) => {
  await signUpWithTable(page, "Reason Board");
  const { tableId } = idsIn(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Ash", status: "To do" },
      { name: "Birch", status: "Done" },
    ],
  });
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "name",
    requireReason: true,
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const { column, card } = boardOf(page);
  const asked = page.getByRole("dialog");
  const reason = async (why: string) => {
    await expect(asked.getByRole("textbox")).toHaveValue("");
    await asked.getByRole("textbox").fill(why);
    await asked.getByRole("button", { name: "Confirm" }).click();
  };
  let letGo = () => {};
  const held = new Promise<void>((done) => (letGo = done));
  await page.route("**/trpc/rows.insertMany**", async (route) => {
    await held;
    await route.continue();
  });
  const type = async (name: string, title: string) => {
    await column(name).getByRole("button", { name: "Add a card" }).click();
    await page.keyboard.type(title);
    await page.keyboard.press("Enter");
  };
  await type("To do", "One");
  await reason("First");
  await expect(asked).toHaveCount(0);
  // It waits for the one before it, and another column's asks at once.
  await column("To do").getByRole("textbox", { name: "Name" }).fill("Two");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await type("Done", "Three");
  await expect(asked).toBeVisible();
  const saved = page.waitForResponse(/rows\.insertMany/);
  letGo();
  await saved;
  await page.waitForLoadState("networkidle");
  await reason("Second");
  await reason("Third");
  await expect(asked).toHaveCount(0);
  await expect.poll(() => allSent(page)).toBe(true);
  await page.reload();
  await expect(card(column("To do"), "One")).toBeVisible();
  await expect(card(column("To do"), "Two")).toBeVisible();
  await expect(card(column("Done"), "Three")).toBeVisible();
});

test("a finger finds a card's menu without a pointer over it", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Card Finger");
  const { tableId } = idsIn(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Ash", status: "To do" }],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  await expect(boardOf(page).column("To do")).toBeVisible();
  const phone = await browser.newContext({
    ...from("198.51.100.171"),
    storageState: await page.context().storageState(),
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 780 },
  });
  const held = await phone.newPage();
  await held.goto(page.url());
  const actions = held.getByRole("button", { name: "Actions for Ash" });
  await actions.scrollIntoViewIfNeeded();
  await expect(actions).toHaveCSS("opacity", "1");
  await actions.tap();
  await held.getByRole("menuitem", { name: "Done", exact: true }).tap();
  await expect(
    boardOf(held).column("Done").getByRole("button", { name: "Move Ash" }),
  ).toHaveCount(1);

  // What says so lies over the foot of the column: a finger that meets it as it
  // comes in would keep it there.
  await held.getByRole("button", { name: "Close the notice" }).tap();
  await expect(held.getByText("Moved to Done")).toHaveCount(0);

  // "Add and open" with nothing typed, where a button pressed takes no focus
  // and the field loses its own once the finger is up.
  const done = boardOf(held).column("Done");
  await done.getByRole("button", { name: "Add a card" }).tap();
  await expect(done.getByRole("textbox", { name: "Name" })).toBeFocused();
  await loseKeyboardOnPress(held);
  await done.getByRole("button", { name: "Add and open" }).tap();
  await expect(held).toHaveURL(/[?&]row=/);
  await phone.close();
});

test("a column is hidden from its head, on the board as on its link, and the filter brings it back", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Hedda Hide");
  const { tableId } = idsIn(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Ash", status: "To do" },
      { name: "Birch", status: "Done" },
    ],
  });
  const view = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Stages",
    viewType: "kanban",
  });
  const { token } = await send<{ token: string }>(page, "catalog.createShare", {
    viewId: view.id,
  });
  await page.reload();
  await page.getByRole("link", { name: "Stages" }).click();
  const board = boardOf(page);
  await expect
    .poll(board.names)
    .toEqual(["No value", "To do", "In progress", "Done"]);
  const act = async (column: string, action: string) => {
    await board
      .column(column)
      .getByRole("button", { name: `Actions for the column ${column}` })
      .press("Enter");
    await page.getByRole("menuitem", { name: action }).press("Enter");
  };

  // Its cards go with it; the keyboard goes to the column beside it.
  await act("Done", "Hide this column");
  await expect.poll(board.names).toEqual(["No value", "To do", "In progress"]);
  await expect(board.column("In progress")).toBeFocused();
  await act("No value", "Hide this column");
  await expect.poll(board.names).toEqual(["To do", "In progress"]);
  expect(await accessibilityViolations(page)).toEqual([]);

  // The link draws the same columns, one of them empty, and gives no card
  // of those hidden.
  const visitor = await browser.newContext(from("198.51.100.188"));
  const reader = await visitor.newPage();
  await reader.goto(`/s/${token}`);
  const shared = boardOf(reader);
  await expect.poll(shared.names).toEqual(["To do", "In progress"]);
  await expect(reader.getByText("1 row")).toBeVisible();
  await visitor.close();

  // Only one left: nothing to hide any more. A card sent to a column that
  // is not shown leaves the board.
  await act("To do", "Show only this column");
  await expect.poll(board.names).toEqual(["To do"]);
  await expect(board.column("To do")).toBeFocused();
  await expect(
    page.getByRole("button", { name: /^Actions for the column/ }),
  ).toHaveCount(0);
  await board
    .column("To do")
    .getByRole("button", { name: "Actions for Ash" })
    .press("Enter");
  await page.getByRole("menuitem", { name: "In progress" }).press("Enter");
  await expect(page.getByText("Moved to In progress")).toBeVisible();
  await expect(board.card(board.column("To do"), "Ash")).toHaveCount(0);
  expect(await board.names()).toEqual(["To do"]);

  // The filter says it, and taken away brings every column back.
  await page.getByRole("button", { name: "Remove filter" }).click();
  await expect
    .poll(board.names)
    .toEqual(["No value", "To do", "In progress", "Done"]);
  await expect(board.card(board.column("In progress"), "Ash")).toBeVisible();

  // The column of an option its list has lost is shown alone, and not hidden:
  // no filter leaves out a value the field does not know.
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "status",
    config: {
      options: ["To do", "In progress"].map((name) => ({
        name,
        color: "gray",
      })),
    },
  });
  await page.reload();
  const ways = board
    .column("Done")
    .getByRole("button", { name: "Actions for the column Done" });
  await ways.press("Enter");
  await expect(page.getByRole("menuitem")).toHaveText([
    "Show only this column",
  ]);
  await page.keyboard.press("Escape");
  await expect(ways).toBeFocused();

  // Nor is one of a field that has come to hold several people: a filter
  // names each of them, and not the column.
  await send(page, "catalog.addColumn", {
    tableId,
    name: "owner",
    label: "Owner",
    fieldType: "user",
  });
  await send(page, "catalog.updateView", {
    viewId: view.id,
    patch: { stackColumn: "owner" },
  });
  await page.reload();
  const theirs = page.getByRole("button", { name: /^Actions for the column/ });
  await expect(theirs).toHaveCount(2);
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "owner",
    config: { multiple: true },
  });
  await page.reload();
  await expect.poll(board.names).toEqual(["No value", "Hedda Hide"]);
  await expect(theirs).toHaveCount(0);
});
