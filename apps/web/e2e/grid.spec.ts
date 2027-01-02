import pg from "pg";
import { archiveOf } from "../../api/src/archive-of.test-helpers.ts";
import { journeysDatabaseUrl } from "./database-url";
import {
  expect,
  test,
  type Locator,
  type Page,
  type Request,
  type Route,
  type WebSocketRoute,
} from "./journey";
import {
  accessibilityViolations,
  downloadedBytes,
  downloadedText,
  openBaseSettings,
  pickFieldType,
  readIn,
  refuseUntilPressed,
  savedHere,
  signUpWithTable,
  watchPolicy,
} from "./setup.ts";

const nameCell = (page: Page) =>
  page.locator('[role="gridcell"][data-column="name"]').first();

/** Types `text` into the first name cell and waits for the save. */
async function typeName(page: Page, text: string) {
  await nameCell(page).click();
  const saved = page.waitForResponse(
    (response) => response.url().includes("rows.updateMany") && response.ok(),
  );
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await saved;
}

/**
 * Follows what a page reads of the rows. The answer waits until no read
 * is under way and none began for longer than the page waits to read
 * again after a change (150 ms for a row, 500 ms at most for a burst): a
 * read it had planned would bring whatever changed meanwhile.
 */
function watchReads(page: Page): () => Promise<void> {
  const reads = { under: 0, lastAt: Date.now() };
  const isRead = (request: Request) =>
    /\/trpc\/[^?]*rows\.(read|get)\b/.test(request.url());
  page.on("request", (request) => {
    if (!isRead(request)) return;
    reads.under += 1;
    reads.lastAt = Date.now();
  });
  const ended = (request: Request) => {
    if (isRead(request)) reads.under -= 1;
  };
  page.on("requestfinished", ended);
  page.on("requestfailed", ended);
  return () =>
    expect
      .poll(() => reads.under === 0 && Date.now() - reads.lastAt > 800, {
        timeout: 10_000,
      })
      .toBe(true);
}

/**
 * A dashboard of the open table's base, with one figure: its rows,
 * counted. Made through the server, as the page's session.
 */
async function countingDashboard(page: Page, name: string): Promise<void> {
  const ask = async (path: string, data: unknown) => {
    const response = await page.request.post(`/trpc/${path}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as { result: { data: { id: string } } };
  };
  const made = await ask("dashboards.create", {
    baseId: /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
    name,
  });
  await ask("dashboards.upsertWidget", {
    dashboardId: made.result.data.id,
    title: "Rows",
    kind: "metric",
    x: 0,
    y: 0,
    w: 4,
    h: 3,
    config: {
      tableId: /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
      column: "name",
      fn: "count_all",
    },
  });
}

/** Opens a dashboard of the base whose page is open, and reads its figure. */
async function expectDashboardCounts(
  page: Page,
  name: string,
  rows: string,
): Promise<void> {
  await page
    .getByRole("navigation", { name: "Base", exact: true })
    .getByRole("link", { name: "Dashboards" })
    .click();
  await page.getByRole("main").getByRole("link", { name }).click();
  await expect(
    page
      .getByRole("article")
      .filter({ has: page.getByRole("heading", { name: "Rows", exact: true }) })
      .getByText(rows, { exact: true }),
  ).toBeVisible();
}

/**
 * Turns the wheel over the heading `target` and waits for a box around
 * it to move. The shell clips overflow, so a page taller than the window
 * moves only when a box of its own scrolls; a script's scrollIntoView
 * would move a clipped box too, so this turns the wheel as a person does.
 */
async function expectWheelScrolls(page: Page, target: string) {
  const heading = page.getByRole("heading", { name: target, exact: true });
  await heading.hover();
  await page.mouse.wheel(0, 2000);
  await expect
    .poll(() =>
      heading.evaluate((element) => {
        let distance = 0;
        for (let box = element.parentElement; box; box = box.parentElement) {
          distance = Math.max(distance, box.scrollTop);
        }
        return distance;
      }),
    )
    .toBeGreaterThan(0);
}

test("a table added from the keyboard leaves it on a button in view", async ({
  page,
}) => {
  await signUpWithTable(page, "Keyboard Maker");
  // Low enough for the list of bases to scroll after a few tables.
  await page.setViewportSize({ width: 1280, height: 500 });
  const bases = page.getByRole("navigation", { name: "Bases" });
  const add = bases.getByRole("button", { name: "Add a table" });
  const dialog = page.getByRole("dialog");
  for (let made = 1; made <= 9; made += 1) {
    const name = `Table ${made}`;
    await add.focus();
    await page.keyboard.press("Enter");
    await dialog.getByLabel("Table name").fill(name);
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(bases.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(add).toBeFocused();
    await expect(add).toBeInViewport({ ratio: 1 });
  }
  // It was pushed out of sight: the list scrolls.
  expect(
    await bases.evaluate((list) => list.scrollHeight - list.clientHeight),
  ).toBeGreaterThan(60);
  // Each menu and each fold names what it is of.
  await expect(
    bases.getByRole("button", { name: "Actions for Table 9" }),
  ).toHaveCount(1);
  await expect(
    bases.getByRole("button", { name: "Collapse Lab", exact: true }),
  ).toHaveCount(1);
});

test("a row just added takes what is typed, and the arrows reach the line that adds the next", async ({
  page,
}) => {
  await signUpWithTable(page, "Adding User");
  const grid = page.getByRole("grid");
  const add = page.getByRole("button", { name: "Add a row", exact: true });
  const named = (name: string) => grid.getByRole("gridcell", { name });
  const activeCell = () =>
    grid.evaluate((sheet) => {
      const id = sheet.getAttribute("aria-activedescendant");
      const cell = id ? document.getElementById(id) : null;
      return cell?.closest('[role="row"]')?.getAttribute("aria-rowindex");
    });

  // From the keyboard alone, in a sheet without rows as under the last one:
  // down to the line, up to go back, then one more row and its name.
  await expect(page.getByText("No rows yet.")).toBeVisible();
  await grid.focus();
  for (const [name, at] of [
    ["alpha", "2"],
    ["gamma", "3"],
  ] as const) {
    await page.keyboard.press("ArrowDown");
    await expect(add).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(grid).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(grid).toBeFocused();
    await expect.poll(activeCell).toBe(at);
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await expect(named(name)).toBeVisible();
  }

  // A row put between two others takes the cursor where it lands.
  await named("gamma").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Insert a row above" }).click();
  // Typed as soon as the menu is gone, the row there or not yet.
  await expect(grid).toBeFocused();
  await page.keyboard.type("beta");
  await expect(grid.getByRole("textbox")).toHaveValue("beta");
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page
        .locator('[role="gridcell"][data-column="name"]')
        .allInnerTexts()
        .then((names) => names.map((name) => name.trim())),
    )
    .toEqual(["alpha", "beta", "gamma"]);
});

test("the grid names its active cell as the keyboard moves", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Announced Grid");
  const grid = page.getByRole("grid");
  const selected = grid.locator('[role="gridcell"][aria-selected="true"]');
  const rowOf = () =>
    grid.evaluate((sheet) => {
      const id = sheet.getAttribute("aria-activedescendant");
      const cell = id ? document.getElementById(id) : null;
      return cell?.closest('[role="row"]')?.getAttribute("aria-rowindex");
    });

  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(grid).toBeFocused();
  await page.keyboard.type("alpha");
  await page.keyboard.press("Enter");
  await expect(grid.getByRole("gridcell", { name: "alpha" })).toBeVisible();

  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(grid).toBeFocused();
  await page.keyboard.type("beta");
  await page.keyboard.press("Enter");
  await expect(grid.getByRole("gridcell", { name: "beta" })).toBeVisible();

  await page.locator('[role="gridcell"][data-column="name"]').first().click();
  await expect(grid).toBeFocused();
  await expect(selected).toHaveAccessibleName("Name: alpha");
  await expect.poll(rowOf).toBe("2");

  await page.keyboard.press("ArrowRight");
  await expect(selected).toHaveAccessibleName(/^Notes:/);
  await expect.poll(rowOf).toBe("2");

  await page.keyboard.press("ArrowDown");
  await expect(selected).toHaveAccessibleName(/^Notes:/);
  await expect.poll(rowOf).toBe("3");

  await page.keyboard.press("ArrowLeft");
  await expect(selected).toHaveAccessibleName("Name: beta");
  await expect.poll(rowOf).toBe("3");

  await page.keyboard.press("ArrowUp");
  await expect(selected).toHaveAccessibleName("Name: alpha");
  await expect.poll(rowOf).toBe("2");

  expect(await accessibilityViolations(page)).toEqual([]);
  expect(blocked).toEqual([]);
});

test("signup, second factor, base, table, then a typed cell survives a reload", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "E2E User", { gridTips: true });

  // A first visit: once the table holds a row, tips over the grid say its
  // gestures, the keys named in the reader's language, until hidden.
  const tips = page.getByRole("region", { name: "Getting around the grid" });
  await expect(tips).toHaveCount(0);
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(tips.getByRole("listitem")).toHaveCount(5);
  await expect(tips).toContainText("Undo a change.");
  expect(await accessibilityViolations(page)).toEqual([]);
  await tips.getByRole("button", { name: "All shortcuts" }).click();
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toContainText("Esc");
  await expect(help).not.toContainText("Entrée");
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);

  // What the app tells of itself: its license, no warranty, the source,
  // and the licenses of the libraries the app is built with.
  await page.getByRole("button", { name: "E2E User" }).click();
  await page.getByRole("menuitem", { name: "About TableurDB" }).click();
  const about = page.getByRole("dialog", { name: "About TableurDB" });
  await expect(about).toContainText("under the MIT License");
  await expect(about).toContainText("Copyright © Issa Sanogo");
  await expect(about).toContainText("no warranty");
  await expect(
    about.getByRole("link", { name: "Source code" }),
  ).toHaveAttribute("href", /^https:\/\//);
  expect(await accessibilityViolations(page)).toEqual([]);
  const license = await page.request.get("/license.txt");
  expect(await license.text()).toMatch(/^MIT License$/m);
  const libraries = await page.request.get("/third-party-licenses.txt");
  expect(await libraries.text()).toMatch(/^\d+ packages\.$/m);
  await page.keyboard.press("Escape");
  await expect(about).toHaveCount(0);

  await tips.getByRole("button", { name: "Hide the tips" }).click();
  await expect(tips).toHaveCount(0);

  const cell = page.locator('[role="gridcell"][data-column="name"]').first();
  await cell.click();

  // ARIA grid: focus stays on the grid, which names its active cell; the
  // arrows move that cell, and the selection follows.
  const grid = page.getByRole("grid");
  await expect(grid).toBeFocused();
  const first = await grid.getAttribute("aria-activedescendant");
  expect(first).toBeTruthy();
  await expect(page.locator(`[id="${first ?? ""}"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("ArrowRight");
  await expect(grid).not.toHaveAttribute("aria-activedescendant", first ?? "");
  await page.keyboard.press("ArrowLeft");
  await expect(grid).toHaveAttribute("aria-activedescendant", first ?? "");
  const saved = page.waitForResponse(
    (response) => response.url().includes("rows.updateMany") && response.ok(),
  );
  await page.keyboard.type("alpha");
  await page.keyboard.press("Enter");
  await saved;

  await page.reload();
  await expect(nameCell(page)).toContainText("alpha");
  await expect(tips).toHaveCount(0);

  // The page drawn again is on the cell it was on.
  await expect(cell).toHaveAttribute("aria-selected", "true");

  // In a tab that never opened the view, Tab reaches the sheet before any
  // cell: the sheet is framed, and the first arrow takes its first cell,
  // which then shows where the keys are.
  const anew = await page.context().newPage();
  await anew.goto(page.url());
  await expect(nameCell(anew)).toContainText("alpha");
  const sheet = anew.getByRole("grid");
  const frame = anew.getByTestId("grid-focus");
  await anew.getByRole("button", { name: "Rules", exact: true }).focus();
  await anew.keyboard.press("Tab");
  await expect(sheet).toBeFocused();
  await expect(sheet).not.toHaveAttribute("aria-activedescendant", /./);
  await expect(frame).toBeVisible();
  await anew.keyboard.press("ArrowDown");
  await expect(sheet).toHaveAttribute("aria-activedescendant", /./);
  const entered = await sheet.getAttribute("aria-activedescendant");
  await expect(anew.locator(`[id="${entered ?? ""}"]`)).toHaveAttribute(
    "data-column",
    "name",
  );
  await expect(frame).toBeHidden();
  await anew.close();

  // Realtime (ADR 0049). A second tab on the table: its link to the
  // server goes through this route, which the journey can cut.
  const other = await page.context().newPage();
  const blockedOther = watchPolicy(other);
  let cutOff = false;
  const links: Array<{ page: WebSocketRoute; server: WebSocketRoute }> = [];
  await other.routeWebSocket(/\/ws$/, (route) => {
    if (cutOff) {
      void route.close({ code: 1000 });
      return;
    }
    links.push({ page: route, server: route.connectToServer() });
  });
  const readsSettled = watchReads(other);
  await other.goto(page.url());
  await expect(nameCell(other)).toContainText("alpha");

  // A change in one tab shows in the other, without a reload.
  await typeName(page, "beta");
  await expect(nameCell(other)).toContainText("beta");
  // What it already planned to read goes through plain requests, not the
  // link, and would bring the next change too.
  await readsSettled();

  // Cut off, the other tab misses the next change, and says so after 10 s.
  cutOff = true;
  for (const link of links.splice(0)) {
    await link.server.close();
    await link.page.close({ code: 1000 });
  }
  await typeName(page, "gamma");
  const banner = other.getByRole("status").filter({
    hasText: "Connection lost",
  });
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await expect(nameCell(other)).toContainText("beta");
  expect(await accessibilityViolations(other)).toEqual([]);

  // Back: it re-reads what it shows, still without a reload.
  cutOff = false;
  await banner.getByRole("button", { name: "Reconnect now" }).click();
  await expect(banner).toBeHidden();
  await expect(nameCell(other)).toContainText("gamma");
  await other.close();

  // Rows keep the order people give them (ADR 0060): a row inserted above
  // another, a row moved up from its menu, the move undone.
  const names = page.locator('[role="gridcell"][data-column="name"]');
  await names.first().click({ button: "right" });
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("menuitem", { name: "Insert a row above" }).click();
  await expect(names).toHaveCount(2);
  await expect(names.nth(1)).toContainText("gamma");
  await names.nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move the row up" }).click();
  await expect(names.first()).toContainText("gamma");
  await names.first().click();
  await page.keyboard.press("Control+z");
  await expect(names.nth(1)).toContainText("gamma");
  // The empty row goes, so the grouping below counts what it did before.
  await names.first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  await expect(names).toHaveCount(1);
  await expect(page.getByText("1 row deleted", { exact: true })).toBeVisible();
  await expect(nameCell(page)).toContainText("gamma");

  // Grouped, the grid shows every row of its view, past the first 1,000:
  // each header where the database says its group starts, the rows under
  // it read as they scroll. 600 rows to do, then 500 done, then "gamma",
  // which has no status.
  const tableId = /\/t\/([^/]+)/.exec(new URL(page.url()).pathname)?.[1] ?? "";
  const added = Array.from({ length: 1100 }, (_, index) => ({
    name: `n${String(index + 1).padStart(4, "0")}`,
    status: index < 600 ? "To do" : "Done",
  }));
  for (let start = 0; start < added.length; start += 500) {
    const status = await page.evaluate(
      async ([tableId, rows]) =>
        (
          await fetch("/trpc/rows.insertMany", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ tableId, rows }),
          })
        ).status,
      [tableId, added.slice(start, start + 500)] as const,
    );
    expect(status).toBe(200);
  }
  await page.getByRole("button", { name: "Group", exact: true }).click();
  await page.getByRole("button", { name: "Add a level" }).click();
  await page
    .getByRole("dialog")
    .getByLabel("Field", { exact: true })
    .selectOption({ label: "Status" });
  await page.keyboard.press("Escape");
  const header = (label: string) =>
    grid
      .locator('[role="row"]')
      .filter({ has: page.locator("button[aria-expanded]") })
      .filter({ hasText: label });
  await expect(header("To do")).toContainText("600");
  const named = (text: string) =>
    page.locator('[role="gridcell"][data-column="name"]').filter({
      hasText: text,
    });
  // The grid measures its rows as they are drawn: scroll again until the
  // end stays in view.
  await expect(async () => {
    await grid.evaluate((element) => {
      element.scrollTo(0, element.scrollHeight);
    });
    await expect(named("n1100")).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(named("gamma")).toBeVisible();
  // Folded, a group keeps its header and skips its rows: the next group
  // comes right under it.
  await grid.evaluate((element) => {
    element.scrollTo(0, 0);
  });
  const fold = header("To do").locator("button[aria-expanded]");
  await fold.click();
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(header("Done")).toContainText("500");
  await expect(named("n0601")).toBeVisible();
  await expect(named("n0001")).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  // The row's panel goes to the row beside, one the sheet has not read yet:
  // it went to the nearest row read, five hundred above.
  await named("n0601").click();
  await page.keyboard.press(" ");
  const beside = page.getByRole("complementary", { name: "Row details" });
  await expect(beside.getByRole("heading", { name: "n0601" })).toBeVisible();
  await beside.getByRole("button", { name: "Previous row" }).click();
  await expect(beside.getByRole("heading", { name: "n0600" })).toBeVisible();
  await beside.getByRole("button", { name: "Next row" }).click();
  await expect(beside.getByRole("heading", { name: "n0601" })).toBeVisible();
  await beside.getByRole("button", { name: "Close", exact: true }).click();
  await expect(beside).toHaveCount(0);

  // The home page picks up where the person left off: the table, how many
  // rows it holds, and who changed it last.
  await page.goto("/");
  const pickUp = page.getByRole("region", {
    name: "Pick up where you left off",
  });
  const samples = pickUp.getByRole("link", { name: /Samples/ });
  await expect(samples).toContainText(/rows/);
  await expect(samples).toContainText(/Changed .* by you/);
  // The home lists each base with the tables it holds, so a table is
  // opened from there without going through the base first.
  await expect(
    page
      .getByRole("region", { name: "Workspace" })
      .getByRole("link", { name: "Samples", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "For you" })).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  // A base made from a template: its tables, their rows and links, a
  // calendar and a form; the tips, hidden once, stay hidden on its grids.
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "New base" }).first().click();
  await main.getByRole("radio", { name: /^Events/ }).click();
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Next", exact: true }).click();
  await expect(main.getByLabel("Base name")).toHaveValue("Events");
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Create", exact: true }).click();
  const tables = page.getByRole("region", { name: "Tables" });
  await expect(tables.getByRole("link")).toHaveText([
    /Sessions/,
    /Venues/,
    /Attendees/,
  ]);
  await tables.getByRole("link", { name: /Sessions/ }).click();
  const titles = page.locator('[role="gridcell"][data-column="title"]');
  await expect(titles).toHaveText([
    "Opening keynote",
    "Hands-on lab",
    "Closing panel",
  ]);
  await expect(
    page.locator('[role="gridcell"][data-column="venue"]').first(),
  ).toContainText("Main hall");
  await expect(tips).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Views" }).getByRole("link"),
  ).toHaveText(["Grid", "Calendar"]);
  // Its sample dates are counted from the day the base is made: the
  // calendar, which opens on this month, shows its sessions. Written as
  // dates, they were months away, and the page was empty.
  await page
    .getByRole("navigation", { name: "Views" })
    .getByRole("link", { name: "Calendar" })
    .click();
  for (const session of ["Opening keynote", "Hands-on lab", "Closing panel"]) {
    await expect(
      // Each with the hour it starts at.
      page.getByRole("button", {
        name: new RegExp(`^\\d+:\\d\\d.* ${session}$`),
      }),
    ).toBeVisible();
  }
  expect(await accessibilityViolations(page)).toEqual([]);

  expect(blocked).toEqual([]);
  expect(blockedOther).toEqual([]);
});

// A number field can refuse values under zero: the grid's editor marks
// such a value and does not send it, and the write itself refuses it
// whatever sends it (`assertCellValue`). Made required, it is filled
// before a row is added and never emptied.
test.describe("a number field that refuses negatives, then empties", () => {
  test("keeps them out of the grid", async ({ page }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Stock Keeper");

    await page.getByRole("button", { name: "Add a field" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Field name").fill("Stock");
    // A list with no option is not sent: the dialog says what it needs,
    // where it is given, and nothing is sent to be written. The page's
    // own timers may read meanwhile: a write is what counts.
    await pickFieldType(page, dialog, "Single select");
    let asked = 0;
    const count = (request: Request) => {
      if (request.method() !== "GET") asked += 1;
    };
    page.on("request", count);
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(dialog.getByText("Add at least one option.")).toBeVisible();
    await expect(dialog.getByLabel("New option")).toBeFocused();
    await expect(dialog.getByLabel("New option")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    page.off("request", count);
    expect(asked).toBe(0);
    await pickFieldType(page, dialog, "Number");
    await dialog.getByLabel("Smallest value").fill("0");
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    const stock = page
      .locator('[role="gridcell"][data-column="stock"]')
      .first();
    await stock.click();
    await page.keyboard.type("-5");
    await page.keyboard.press("Enter");
    // The editor marks the value and keeps it out: nothing is written.
    const editor = page.getByRole("textbox", { name: "Stock" });
    await expect(editor).toHaveAttribute("aria-invalid", "true");
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await expect(stock).not.toContainText("5");

    await stock.click();
    const saved = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    await page.keyboard.type("5");
    await page.keyboard.press("Enter");
    await saved;
    await page.reload();
    await expect(
      page.locator('[role="gridcell"][data-column="stock"]').first(),
    ).toContainText("5");
    await expect(
      page.locator('[role="gridcell"][data-column="stock"]').first(),
    ).not.toContainText("-");

    // Required: a new row is filled before it is added, and no write
    // empties the field, the row from before included.
    await page.getByRole("button", { name: "Stock field menu" }).click();
    await page.getByRole("menuitem", { name: "Edit field" }).click();
    await dialog.getByLabel("Require a value in every row").check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("columnheader", { name: /Stock ?, Value required/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    const newRow = page.getByRole("dialog", { name: "New row" });
    await newRow.getByRole("button", { name: "Add the row" }).click();
    // Said under the field it is about, which takes the keyboard.
    await expect(newRow.getByText("“Stock” is required")).toBeVisible();
    await expect(newRow.getByLabel("Stock")).toBeFocused();
    await expect(newRow.getByLabel("Stock")).toHaveAttribute(
      "aria-required",
      "true",
    );
    await expect(newRow.getByLabel("Stock")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(newRow.getByRole("alert")).toHaveText(
      "One field needs correcting, marked above.",
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await newRow.getByLabel("Stock").fill("3");
    await newRow.getByRole("button", { name: "Add the row" }).click();
    await expect(newRow).toBeHidden();
    const cells = page.locator('[role="gridcell"][data-column="stock"]');
    await expect(cells).toHaveCount(2);
    await expect(cells.nth(1)).toContainText("3");
    await cells.first().click();
    await page.keyboard.press("Delete");
    await expect(page.getByText("A value is required: Stock")).toBeVisible();
    await page.reload();
    await expect(cells.first()).toContainText("5");

    // A short text's pattern (ADR 0141): the dialog says a pattern it
    // cannot read, where it is typed; the grid marks a value that does not
    // fit, and the new row's dialog says the form the field takes.
    await page.getByRole("button", { name: "Add a field" }).click();
    await dialog.getByLabel("Field name").fill("Code");
    await dialog.getByLabel("Pattern").fill("AA-####\\");
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(
      dialog.getByText("End the pattern on something other than a lone \\."),
    ).toBeVisible();
    await expect(dialog.getByLabel("Pattern")).toBeFocused();
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByLabel("Pattern").fill("AA-####");
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(dialog).toBeHidden();
    const code = page.locator('[role="gridcell"][data-column="code"]').first();
    await code.click();
    await page.keyboard.type("fr 12");
    await expect(page.getByRole("textbox", { name: "Code" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await page.keyboard.press("Escape");
    await code.click();
    const coded = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    await page.keyboard.type("fr-0012");
    await page.keyboard.press("Enter");
    await coded;
    await expect(code).toContainText("fr-0012");
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await newRow.getByLabel("Stock").fill("1");
    await newRow.getByLabel("Code").fill("FR-12");
    await newRow.getByRole("button", { name: "Add the row" }).click();
    await expect(
      newRow.getByText("“Code” takes the form AA-####"),
    ).toBeVisible();
    await expect(newRow.getByLabel("Code")).toBeFocused();
    expect(await accessibilityViolations(page)).toEqual([]);
    await newRow.getByLabel("Code").fill("FR-0013");
    await newRow.getByRole("button", { name: "Add the row" }).click();
    await expect(newRow).toBeHidden();

    // The row's id as a field (ADR 0063): each row shows the id the API
    // takes, and no editor opens on it.
    await page.getByRole("button", { name: "Add a field" }).click();
    await dialog.getByLabel("Field name").fill("Ref");
    await pickFieldType(page, dialog, "Row id");
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(dialog).toBeHidden();
    const refs = page.locator('[role="gridcell"][data-column="ref"]');
    await expect(refs).toHaveCount(3);
    await expect(refs.first()).toContainText(
      /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/,
    );
    await refs.first().dblclick();
    await expect(page.getByRole("textbox", { name: "Ref" })).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);

    // A file can be required too: the new row's dialog asks for one, takes
    // it, and the row is added with it.
    await page.getByRole("button", { name: "Add a field" }).click();
    await dialog.getByLabel("Field name").fill("Plan");
    await pickFieldType(page, dialog, "Attachment");
    await dialog.getByLabel("Text documents").check();
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByLabel("Require a value in every row").check();
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("columnheader", { name: /Plan ?, Value required/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await newRow.getByLabel("Stock").fill("2");
    await newRow.getByRole("button", { name: "Add the row" }).click();
    await expect(newRow.getByText("“Plan” is required")).toBeVisible();
    await newRow.locator('input[type="file"]').setInputFiles({
      name: "plan.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("North is up"),
    });
    await expect(newRow.getByText("plan.txt")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await newRow.getByRole("button", { name: "Add the row" }).click();
    await expect(newRow).toBeHidden();
    const plans = page.locator('[role="gridcell"][data-column="plan"]');
    await expect(plans).toHaveCount(4);
    await expect(plans.nth(3)).toContainText("plan.txt");
    // Its preview closes alone and gives the keyboard back to the file; a
    // file taken off leaves the keyboard in the list.
    await plans.nth(3).dblclick();
    const plan = page.getByRole("button", { name: "plan.txt", exact: true });
    await plan.click();
    const preview = page.getByRole("dialog", { name: "plan.txt" });
    await expect(preview.getByText("North is up")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toBeHidden();
    await expect(plan).toBeFocused();
    // The field takes text documents alone, in a cell as in the dialog.
    await expect(page.getByText("Files taken: Text documents")).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles({
      name: "south.zip",
      mimeType: "application/zip",
      buffer: Buffer.from("PK"),
    });
    await expect(
      page.getByText(
        "“south.zip” was not kept. This field does not take that kind of file.",
      ),
    ).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles({
      name: "south.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("South is down"),
    });
    await page.getByRole("button", { name: "Remove south.txt" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Add a file" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(plan).toBeHidden();
    // A file long to send joins what the cell holds by then: one added from
    // another tab meanwhile, its editor closed since.
    let send = () => {};
    const slow = new Promise<void>((resolve) => {
      send = resolve;
    });
    const hold = async (route: Route) => {
      await slow;
      await route.continue();
    };
    await page.route("**/api/attachments?**", hold);
    await plans.nth(3).dblclick();
    const sending = page.waitForRequest("**/api/attachments?**");
    await page.locator('input[type="file"]').setInputFiles({
      name: "east.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("East is right"),
    });
    await sending;
    await page.keyboard.press("Escape");
    await expect(plan).toBeHidden();
    // The Enter that chooses a word being composed does not end the edit.
    await code.dblclick();
    const words = page.getByRole("textbox", { name: "Code" });
    await expect(words).toBeFocused();
    const enter = { key: "Enter", bubbles: true };
    await words.dispatchEvent("keydown", { ...enter, isComposing: true });
    await words.dispatchEvent("keydown", { ...enter, keyCode: 229 });
    await expect(words).toBeFocused();
    await words.dispatchEvent("keydown", enter);
    await expect(words).toHaveCount(0);
    const other = await page.context().newPage();
    await other.goto(page.url());
    const there = other.locator('[role="gridcell"][data-column="plan"]');
    await there.nth(3).dblclick();
    await other.locator('input[type="file"]').setInputFiles({
      name: "west.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("West is left"),
    });
    await expect(there.nth(3)).toContainText("west.txt");
    await expect(plans.nth(3)).toContainText("west.txt");
    send();
    // The last to arrive first: the others were there before it.
    for (const name of ["east.txt", "west.txt", "plan.txt"]) {
      await expect(there.nth(3)).toContainText(name);
    }
    await other.close();
    await page.unroute("**/api/attachments?**", hold);
    // A file the instance does not take is named, with the reason.
    const refuse = (route: Route) =>
      route.fulfill({
        status: 400,
        json: { code: "attachment_type_refused", error: "Not allowed" },
      });
    await page.route("**/api/attachments?**", refuse);
    await plans.nth(3).dblclick();
    await page.locator('input[type="file"]').setInputFiles({
      name: "tool.bin",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("01"),
    });
    await expect(
      page.getByText(
        "“tool.bin” was not kept. That file type is not allowed on this instance.",
      ),
    ).toBeVisible();
    await page.unroute("**/api/attachments?**", refuse);
    await page.keyboard.press("Escape");

    // A row is duplicated with its files, and gives them back with it.
    await plans.nth(3).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Duplicate row" }).click();
    const both = plans.filter({ hasText: "west.txt" });
    await expect(both).toHaveCount(2);
    await expect(both.last()).toContainText("plan.txt");
    await page.keyboard.press("Control+z");
    await expect(both).toHaveCount(1);

    // A reason asked for every change is said in the header's name, as a
    // value required is, and not by its sign alone.
    await page.getByRole("button", { name: "Code field menu" }).click();
    await page.getByRole("menuitem", { name: "Edit field" }).click();
    await dialog.getByLabel("Require a reason for every change").check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("columnheader", { name: /Code ?, Reason required/ }),
    ).toBeVisible();
    expect(blocked).toEqual([]);
  });
});

// A file is read in a process of its own, which a machine under load takes long
// to start.
const PREVIEW = { timeout: 60_000 };

// A file of more rows than one batch of the import (ADR 0064): read from
// disk as its rows are written, every line arrives, and a key that comes
// back in a later batch updates the row an earlier one added.
test.describe("a file of more rows than one batch", () => {
  test("is imported line for line", async ({ page }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Ida Importer");
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Import a file" }).click();
    // The import is a page of steps: the file, its fields, a preview, the
    // result.
    const dialog = page.getByRole("main");
    const lines = Array.from(
      { length: 1_200 },
      (_, index) => `Item ${index + 1},first`,
    );
    lines.push("Item 3,again");
    const items = {
      name: "items.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`Name,Notes\n${lines.join("\n")}\n`),
    };
    // The connection drops as the file goes: the page says so, and does
    // not tell the instance that it failed itself.
    const reported: string[] = [];
    const report = (request: Request) => {
      if (request.url().includes("/api/client-errors")) {
        reported.push(request.url());
      }
    };
    page.on("request", report);
    const lose = (route: Route) => route.abort("internetdisconnected");
    await page.route("**/api/import/preview**", lose);
    await dialog.locator('input[type="file"]').setInputFiles(items);
    await expect(
      dialog.getByText(
        "The server could not be reached. Check your connection, then try again.",
      ),
    ).toBeVisible();
    await page.unroute("**/api/import/preview**", lose);
    await dialog.locator('input[type="file"]').setInputFiles(items);
    await expect(
      dialog.getByText(/items\.csv: 1,?201 rows found\./),
    ).toBeVisible(PREVIEW);
    page.off("request", report);
    expect(reported).toEqual([]);
    await dialog.getByRole("button", { name: "See the preview" }).click();
    await dialog
      .getByLabel("Existing rows")
      .selectOption({ label: "Update when “Name” matches" });
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: /Import 1,?201 rows/ }).click();
    await expect(
      dialog.getByText(/1,?200 rows added, 1 updated, 0 rejected\./),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      dialog.getByText(
        "1 line was replaced by a later line with the same key.",
      ),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Open the table" }).click();
    await page.getByLabel("Search this view").fill("Item 3");
    const notes = page.locator('[role="gridcell"][data-column="notes"]');
    await expect(notes.first()).toContainText("again");
    expect(blocked).toEqual([]);
  });

  test("brings a calendar in, a row per date, and follows its changes", async ({
    page,
  }) => {
    await signUpWithTable(page, "Cleo Calendar");
    const calendar = (...events: string[][]) => ({
      name: "team.ics",
      mimeType: "text/calendar",
      buffer: Buffer.from(
        [
          "BEGIN:VCALENDAR",
          ...events.flatMap((lines) => [
            "BEGIN:VEVENT",
            ...lines,
            "END:VEVENT",
          ]),
          "BEGIN:VTODO",
          "UID:buy",
          "SUMMARY:Buy chairs",
          "END:VTODO",
          "END:VCALENDAR",
          "",
        ].join("\r\n"),
      ),
    });
    const weekly = [
      "UID:weekly",
      "SUMMARY:Standup",
      "DTSTART:20270104T090000Z",
      "DTEND:20270104T093000Z",
      "RRULE:FREQ=WEEKLY;COUNT=6",
    ];
    await page.goto(page.url().replace(/\/t\/.*$/, "/import"));
    const main = page.getByRole("main");
    await main.locator('input[type="file"]').setInputFiles(calendar(weekly));
    await expect(main.getByText("team.ics: 6 rows found.")).toBeVisible(
      PREVIEW,
    );
    await expect(
      main.getByText(
        /^Events that repeat are read up to \d\d\/\d\d\/\d{4}\. The file also holds 1 task: /,
      ),
    ).toBeVisible();
    await main.getByRole("button", { name: "See the preview" }).click();
    await expect(
      main.getByText(/^Events of whole days are kept at midnight, .+: .+\.$/),
    ).toBeVisible();
    await main.getByRole("button", { name: /^Import 6 rows/ }).click();
    await expect(
      main.getByText("6 rows added, 0 updated, 0 rejected."),
    ).toBeVisible({ timeout: 30_000 });
    await main.getByRole("button", { name: "Open the table" }).click();
    const titles = page.locator('[role="gridcell"][data-column="title"]');
    await expect(titles).toHaveCount(6);
    // The table opens on its rows, a calendar of them beside.
    const views = page.getByRole("navigation", { name: "Views" });
    await views.getByRole("link", { name: "Calendar" }).click();
    await expect(page.getByRole("combobox", { name: "Date" })).toHaveValue(
      "start",
    );
    await expect(page.getByRole("combobox", { name: "End" })).toHaveValue(
      "end",
    );
    await views.getByRole("link", { name: "Grid" }).click();
    await expect(titles).toHaveCount(6);

    // The second date moves: its row follows it, none is added.
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Import a file" }).click();
    await main
      .locator('input[type="file"]')
      .setInputFiles(
        calendar(weekly, [
          "UID:weekly",
          "RECURRENCE-ID:20270111T090000Z",
          "SUMMARY:Standup, moved",
          "DTSTART:20270112T140000Z",
        ]),
      );
    await main.getByRole("button", { name: "See the preview" }).click();
    await main
      .getByLabel("Existing rows")
      .selectOption({ label: "Update when “Identifier” matches" });
    await main.getByRole("button", { name: /^Import 6 rows/ }).click();
    await expect(main.getByText(/^0 rows added, \d updated/)).toBeVisible({
      timeout: 30_000,
    });
    await main.getByRole("button", { name: "Open the table" }).click();
    await expect(titles).toHaveCount(6);
    await expect(titles.nth(1)).toContainText("Standup, moved");
  });

  test("follows the address a file was read from", async ({ page }) => {
    await signUpWithTable(page, "Flora Follow");
    // The stack reads no address: the file it would have found is sent.
    await page.route("**/api/import/link?*", async (route) => {
      const sent = await page.request.post(
        route.request().url().replace("/link?", "/preview?"),
        {
          headers: { origin: new URL(page.url()).origin },
          multipart: {
            file: {
              name: "stock.csv",
              mimeType: "text/csv",
              buffer: Buffer.from("Ref,Item\nA,Apple\nB,Bread\n"),
            },
          },
        },
      );
      await route.fulfill({ response: sent });
    });
    await page.goto(page.url().replace(/\/t\/.*$/, "/import"));
    const main = page.getByRole("main");
    await main
      .getByLabel("Or import from a link")
      .fill("https://203.0.113.10/stock.csv");
    await main.getByLabel("Or import from a link").press("Enter");
    await expect(main.getByText("stock.csv: 2 rows found.")).toBeVisible(
      PREVIEW,
    );
    await main.getByRole("button", { name: "See the preview" }).click();
    await main.getByRole("button", { name: /^Import 2 rows/ }).click();
    const follow = main.getByRole("region", {
      name: "Keep the table up to date with this address",
    });
    await expect(follow).toBeVisible({ timeout: 30_000 });
    // Without a key every reading would add the rows again.
    const start = follow.getByRole("button", { name: "Follow this address" });
    await expect(start).toBeDisabled();
    await follow.getByLabel("Find each row by").selectOption("Ref");
    await follow.getByLabel("Frequency").selectOption("Every hour");
    await follow
      .getByLabel("Rows gone from the file")
      .selectOption("Go to the trash");
    expect(await accessibilityViolations(page)).toEqual([]);
    await start.click();
    await expect(
      main.getByText("The table now follows this address."),
    ).toBeVisible();

    // It is an automation of the table, where it is changed or stopped.
    await main.getByRole("button", { name: "Open the table" }).click();
    await expect(page).toHaveURL(/\/t\//);
    await page.goto(
      page.url().replace(/(\/t\/[0-9a-f-]{36}).*$/, "$1/automations"),
    );
    await page.getByRole("link", { name: /Follow 203\.0\.113\.10/ }).click();
    await expect(page.getByLabel("Address of the file")).toHaveValue(
      "https://203.0.113.10/stock.csv",
    );
    await expect(page.getByLabel("Column of the file for Item")).toHaveValue(
      "Item",
    );
    await expect(
      page.getByLabel("Put the rows gone from the file in the trash"),
    ).toBeChecked();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByLabel("Find each row by").selectOption("");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByText("Choose the field that finds each row again"),
    ).toBeVisible();
  });

  test("says how it read a file, and keeps what it holds", async ({ page }) => {
    await signUpWithTable(page, "Elsa Encodings");
    const openImport = async () => {
      await page.getByRole("button", { name: "Data", exact: true }).click();
      await page.getByRole("menuitem", { name: "Import a file" }).click();
      return page.getByRole("main");
    };
    const preview = (dialog: Locator) =>
      dialog.getByRole("button", { name: "See the preview" }).click();
    const finish = async (dialog: Locator) => {
      await dialog.getByRole("button", { name: /^Import 1 row/ }).click();
      await expect(
        dialog.getByText("1 row added, 0 updated, 0 rejected."),
      ).toBeVisible({ timeout: 30_000 });
      await dialog.getByRole("button", { name: "Open the table" }).click();
      await expect(page.getByRole("grid")).toBeVisible();
    };
    const names = page.locator('[role="gridcell"][data-column="name"]');

    // A link to this machine is refused before anything is asked of it.
    let dialog = await openImport();
    await dialog
      .getByLabel("Or import from a link")
      .fill("https://127.0.0.1/clients.csv");
    await dialog.getByRole("button", { name: "Read the link" }).click();
    await expect(
      dialog.getByText("Only a public HTTPS address can be read."),
    ).toBeVisible();

    // One column pasted, a comma in its value: one cell.
    await dialog
      .getByLabel("Or paste rows copied from a spreadsheet")
      .fill("Name\nDupont, Jean");
    await dialog.getByRole("button", { name: "Use the pasted data" }).click();
    await expect(dialog.getByText(/1 row found\./)).toBeVisible(PREVIEW);
    await dialog
      .getByLabel("Destination of Name")
      .selectOption({ label: "Skip" });
    await expect(
      dialog.getByRole("button", { name: "See the preview" }),
    ).toBeDisabled();
    await expect(
      dialog.getByText("Map at least one field to continue."),
    ).toBeVisible();
    await dialog
      .getByLabel("Destination of Name")
      .selectOption({ label: "Name" });
    await preview(dialog);
    await finish(dialog);
    await expect(names.filter({ hasText: "Dupont, Jean" })).toHaveCount(1);

    // A spreadsheet's file in Windows-1252 is read and said to be.
    dialog = await openImport();
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "latin.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Name\nH\xe9l\xe8ne\n", "latin1"),
    });
    await preview(dialog);
    await expect(dialog.getByText(/read as Windows-1252/)).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await finish(dialog);
    await expect(names.filter({ hasText: "Hélène" })).toHaveCount(1);

    // An export's apostrophe leaves a text, unless the file holds a formula
    // without one: no export wrote it.
    dialog = await openImport();
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "guarded.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Name\n'-reste\n"),
    });
    await preview(dialog);
    const strip = dialog.getByRole("checkbox", {
      name: /Remove the apostrophe before/,
    });
    await expect(strip).toBeChecked();
    await finish(dialog);
    await expect(names.filter({ hasText: /^-reste$/ })).toHaveCount(1);

    dialog = await openImport();
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "elsewhere.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Name,Notes\n'-kept,\n=1+1,\n"),
    });
    await preview(dialog);
    await expect(strip).not.toBeChecked();
    // The column rows were to be found by is skipped: they are all added.
    const existing = dialog.getByLabel("Existing rows");
    await existing.selectOption({ label: "Update when “Notes” matches" });
    await dialog.getByRole("button", { name: "Back to the fields" }).click();
    await dialog
      .getByLabel("Destination of Notes")
      .selectOption({ label: "Skip" });
    await preview(dialog);
    await expect(existing).toHaveValue("");
    await dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await expect(
      dialog.getByText("2 rows added, 0 updated, 0 rejected."),
    ).toBeVisible({ timeout: 30_000 });
  });

  test("gives back the rows it rejected, to correct and import again", async ({
    page,
  }) => {
    await signUpWithTable(page, "Rita Refused");
    await page.goto(page.url().replace(/\/t\/.*$/, "/import"));
    const main = page.getByRole("main");
    const counted = Array.from({ length: 19 }, (_, at) => `Shelf ${at},${at}`);
    await main.locator('input[type="file"]').setInputFiles({
      name: "stock.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        `Place,Chairs\n${counted.join("\n")}\n"Hall, upstairs",a dozen\n`,
      ),
    });
    // One value alone made a text of it, and no list of choices.
    const type = main.getByLabel("Type of Chairs");
    await expect(type).toHaveValue("text");
    await expect(type).toHaveAccessibleDescription(
      "1 of the 20 values read is not a number: “a dozen”",
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await type.selectOption({ label: "Number" });
    await expect(type).toHaveAccessibleDescription("");
    await main.getByRole("button", { name: "See the preview" }).click();
    await main.getByRole("button", { name: /^Import 20 rows/ }).click();
    await expect(
      main.getByText("19 rows added, 0 updated, 1 rejected."),
    ).toBeVisible({ timeout: 30_000 });
    expect(await accessibilityViolations(page)).toEqual([]);

    const downloaded = async (from: Locator) => {
      const download = page.waitForEvent("download");
      await from
        .getByRole("button", { name: "Download the rejected row" })
        .click();
      const file = await download;
      // WebKit's driver writes a name's spaces as underscores.
      expect(file.suggestedFilename().replaceAll("_", " ")).toBe(
        "stock - rejected rows.csv",
      );
      return downloadedText(file);
    };
    const csv = await downloaded(main);
    expect(csv).toBe(
      '\uFEFFPlace,Chairs,Problem\n"Hall, upstairs",a dozen,Chairs: Invalid value for this type',
    );
    // Away from the import's page, the tasks menu gives it still.
    await main.getByRole("button", { name: "Open the table" }).click();
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    const tasks = page.getByRole("dialog");
    await expect(
      tasks.getByText("19 rows added, 0 updated, 1 rejected."),
    ).toBeVisible();
    expect(await downloaded(tasks)).toBe(csv);
    expect(await accessibilityViolations(page)).toEqual([]);
  });

  test("asks what a comma is and what comes first in a date, or refuses", async ({
    page,
  }) => {
    await signUpWithTable(page, "Dora Decimals");
    const tableId = tableOf(page);
    for (const [name, label, fieldType] of [
      ["qty", "Qty", "number"],
      ["due", "Due", "date"],
    ] as const) {
      await call(page, "catalog.addColumn", {
        tableId,
        name,
        label,
        fieldType,
        config: {},
      });
    }
    await page.reload();
    const closeReport = (dialog: Locator) =>
      dialog.getByRole("button", { name: "Open the table" }).click();
    const open = async (lines: string) => {
      await page.getByRole("button", { name: "Data", exact: true }).click();
      await page.getByRole("menuitem", { name: "Import a file" }).click();
      const dialog = page.getByRole("main");
      await dialog.locator('input[type="file"]').setInputFiles({
        name: "figures.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(`Name,Qty,Due\n${lines}`),
      });
      await dialog.getByRole("button", { name: "See the preview" }).click();
      const decimals = dialog.getByLabel(
        "What separates the decimals in this file?",
      );
      await expect(decimals).toBeVisible();
      return { dialog, decimals };
    };
    const lines = (name: string) =>
      `${name},"1,234",03/04/2026\n${name} 2,"12,5",13/04/2026\n`;

    // Nothing said: the line that reads two ways is refused, on its number.
    const unsaid = await open(lines("unsaid"));
    await expect(
      unsaid.dialog.getByText(
        "1 value can be read in two ways, such as 1,234.",
      ),
    ).toBeVisible();
    await expect(
      unsaid.dialog.getByLabel("What comes first in this file's dates?"),
    ).toHaveValue("");
    expect(await accessibilityViolations(page)).toEqual([]);
    await unsaid.dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await expect(
      unsaid.dialog.getByText("1 row added, 0 updated, 1 rejected."),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      unsaid.dialog.getByText(/number reads two ways/),
    ).toBeVisible();
    await expect(unsaid.dialog.getByText(/date reads two ways/)).toBeVisible();
    await closeReport(unsaid.dialog);
    // Away from the import's page, the jobs menu still says which line.
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    const tasks = page.getByRole("dialog");
    await tasks.getByText("1 rejected row", { exact: true }).click();
    await expect(
      tasks.getByText(/^Row 2, Qty: “1,234”\. .*reads two ways/),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");

    // Told both, the file reads as it was said.
    const told = await open(lines("told"));
    await told.decimals.selectOption({
      label: "A point: 1,234 is one thousand two hundred and thirty-four",
    });
    await told.dialog
      .getByLabel("What comes first in this file's dates?")
      .selectOption({ label: "The day: 03/04/2026 is 3 April" });
    await told.dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await expect(
      told.dialog.getByText("2 rows added, 0 updated, 0 rejected."),
    ).toBeVisible({ timeout: 60_000 });
    await closeReport(told.dialog);
    const kept = (await readRows(page, tableId)).find(
      (row) => row.name === "told",
    );
    expect(kept).toMatchObject({ qty: "1234", due: "2026-04-03" });

    // Told a comma, a point before three digits is refused, and said first.
    const comma = await open(`comma,"1,234",\npoint,5.678,\n`);
    await comma.decimals.selectOption({
      label: "A comma: 1,234 is one point two three four",
    });
    await expect(
      comma.dialog.getByText(/1 value such as 1\.234 reads two ways/),
    ).toBeVisible();
    await comma.dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await expect(
      comma.dialog.getByText("1 row added, 0 updated, 1 rejected."),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      comma.dialog.getByText(/write it 1234 or 1,234/),
    ).toBeVisible();
    await closeReport(comma.dialog);
    const rows = await readRows(page, tableId);
    expect(rows.find((row) => row.name === "comma")?.qty).toBe("1.234");
    expect(rows.some((row) => row.name === "point")).toBe(false);

    // The table's own export comes back: what it calculates, and its files,
    // are left out, and say why, instead of refusing the whole file.
    await call(page, "catalog.addColumn", {
      tableId,
      name: "papers",
      label: "Papers",
      fieldType: "attachment",
    });
    await call(page, "catalog.addColumn", {
      tableId,
      name: "twice",
      label: "Twice",
      fieldType: "formula",
      formulaSource: "{Qty} * 2",
    });
    await page.reload();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export view as CSV" }).click();
    const own = await downloadedBytes(await download);
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Import a file" }).click();
    const main = page.getByRole("main");
    await main.locator('input[type="file"]').setInputFiles({
      name: "own.csv",
      mimeType: "text/csv",
      buffer: own,
    });
    await expect(main.getByLabel("Destination of Twice")).toHaveValue("");
    await expect(main.getByText("Calculated: not imported")).toBeVisible();
    const papers = main.getByLabel("Destination of Papers");
    await expect(papers).toHaveValue("");
    await expect(main.getByText("Files: not imported")).toBeVisible();
    await expect(papers.getByRole("option", { name: "Papers" })).toHaveCount(0);
    // Kept as a field of its own, it needs a name the table does not have.
    const preview = main.getByRole("button", { name: "See the preview" });
    await main
      .getByLabel("Destination of Twice")
      .selectOption({ label: "New field" });
    const named = main.getByLabel("Field name");
    await expect(named).toHaveValue("Twice");
    await expect(named).toHaveAccessibleDescription(
      "A field already has this name",
    );
    await expect(preview).toBeDisabled();
    expect(await accessibilityViolations(page)).toEqual([]);
    await named.fill("Twice, then");
    await expect(preview).toBeEnabled();
    await main
      .getByLabel("Destination of Twice")
      .selectOption({ label: "Skip" });
    await main.getByRole("button", { name: "See the preview" }).click();
    await main
      .getByLabel("Existing rows")
      .selectOption({ label: "Update when “Name” matches" });
    await main.getByRole("button", { name: /^Import \d+ rows/ }).click();
    await expect(
      main.getByText(/0 rows added, \d+ updated, 0 rejected\./),
    ).toBeVisible({ timeout: 60_000 });
  });
});

// A base kept for later, two ways. A restore point keeps it on the
// instance as it was (ADR 0077): restored, it comes back as a new base
// beside the first, which keeps what was written since. Its backup file
// is kept elsewhere, and makes the base again wherever it is imported.
test.describe("a base kept for later", () => {
  test("a restore point brings the base back as it was, beside it", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Rhea Restorer");
    const table = page.url();
    const base = /\/b\/[^/]+/.exec(table)?.[0] ?? "";
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await typeName(page, "Before");
    // A comment on the row, which the point keeps with it.
    const panel = page.getByRole("complementary", { name: "Row details" });
    const expandRow = async () => {
      await nameCell(page).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Expand row" }).click();
    };
    await expandRow();
    await panel
      .getByLabel("Comment", { exact: true })
      .fill("Kept with the row");
    await panel.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(panel.getByText("Kept with the row")).toBeVisible();
    await panel.getByRole("button", { name: "Close" }).click();
    // The table goes into a folder, which the point keeps too.
    await page.getByRole("button", { name: "Add a folder" }).click();
    await page.getByLabel("Folder name").fill("Field work");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Actions for Samples" }).click();
    await page.getByRole("menuitem", { name: "Move to Field work" }).click();
    const folders = page.getByRole("button", { name: "Collapse Field work" });
    await expect(folders).toHaveCount(1);
    // Every base folds at once, and stays folded after a reload; opened
    // again, its folder is as it was left.
    await page.getByRole("button", { name: "Collapse all bases" }).click();
    await expect(folders).toHaveCount(0);
    await page.reload();
    const expand = page.getByRole("button", { name: "Expand all bases" });
    await expect(expand).toBeVisible();
    await expand.click();
    await expect(folders).toHaveCount(1);
    // And a dashboard, which the point keeps as well.
    await countingDashboard(page, "Follow-up");

    await openBaseSettings(page, base);
    await page.getByLabel("Note (optional)").fill("Before the change");
    await page.getByRole("button", { name: "Make a restore point" }).click();
    await expect(
      page.getByText("Restore point made", { exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    const point = page
      .getByRole("listitem")
      .filter({ hasText: "Before the change" });
    await expect(point).toContainText("1 row");
    // Its size, in the binary units of the reader's language.
    await expect(point).toContainText(/ \d+(\.\d)? (B|KiB) · kept until /);
    expect(await accessibilityViolations(page)).toEqual([]);
    // The base may make them by itself from now on (ADR 0263).
    const points = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Restore points" }) });
    await points.getByLabel("Make one by itself").selectOption("week");
    await expect(points.getByText(/^Next one: /)).toBeVisible();
    // One choice after another, without waiting: each starts from the one
    // before, and is sent after it.
    const both = page.waitForResponse(
      (response) =>
        response.ok() &&
        /"weekday":5.*"keep":3/.test(response.request().postData() ?? ""),
    );
    await points.getByLabel(/^Day$/).selectOption("Friday");
    await points.getByLabel(/^Keep the last/).selectOption("3");
    await both;
    await expect(savedHere(points)).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.reload();
    await expect(points.getByLabel("Make one by itself")).toHaveValue("week");
    await expect(points.getByLabel(/^Day$/)).toHaveValue("5");
    await expect(points.getByLabel(/^Keep the last/)).toHaveValue("3");

    // Written after the point: the restore does not take it away.
    await page.goto(table);
    await typeName(page, "After");

    await openBaseSettings(page, base);
    await point.getByRole("button", { name: "Restore as a new base" }).click();
    await expect(page.getByText("Base restored, beside this one")).toBeVisible({
      timeout: 60_000,
    });
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Lab (restored)" }),
    ).toBeVisible();
    // Each base has the folder now: the first, and the one restored.
    await expect(folders).toHaveCount(2);
    const restored = page.url();
    await page
      .getByRole("region", { name: "Tables" })
      .getByRole("link", { name: /Samples/ })
      .click();
    await expect(nameCell(page)).toContainText("Before");
    // The row's comment came back on it.
    await expandRow();
    await expect(panel.getByText("Kept with the row")).toBeVisible();
    await panel.getByRole("button", { name: "Close" }).click();
    // Its dashboard came back too, and counts the restored base's row.
    await page.goto(restored);
    await expectDashboardCounts(page, "Follow-up", "1");
    expect(await accessibilityViolations(page)).toEqual([]);

    await page.goto(table);
    await expect(nameCell(page)).toContainText("After");

    // The first base's activity says who changed the cell, not to what.
    await page.goto(base);
    await page
      .getByRole("navigation", { name: "Base" })
      .getByRole("link", { name: "Activity" })
      .click();
    // Typed twice: both edits name the row as it reads now.
    await expect(
      page
        .getByText("Rhea Restorer changed Name of “After” in Samples")
        .first(),
    ).toBeVisible();
    await expect(
      page.getByText("Rhea Restorer created the table Samples"),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(blocked).toEqual([]);
  });

  // Exported with its data from the base's settings, the file makes the
  // base again from "New base", its dashboard with it.
  test("a backup file makes the base again, with its rows and its dashboard", async ({
    page,
  }, testInfo) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Fiona Filer", { base: "Склад" });
    const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await typeName(page, "Kept");
    await countingDashboard(page, "Follow-up");

    await openBaseSettings(page, base);
    // The file comes down by itself once it is ready, as a view's does.
    const download = page.waitForEvent("download", { timeout: 60_000 });
    await page.getByRole("button", { name: "Export with data" }).click();
    await expect(page.getByText("Export ready")).toBeVisible({
      timeout: 60_000,
    });
    const file = testInfo.outputPath("lab.tableurdb.zip");
    // Named after its base, whatever the script.
    expect((await download).suggestedFilename()).toBe("Склад.tableurdb.zip");
    await (await download).saveAs(file);

    await page.goto("/");
    await page.getByRole("button", { name: "New base" }).first().click();
    const main = page.getByRole("main");
    await main.getByRole("button", { name: "from a backup file" }).click();
    const chooser = page.waitForEvent("filechooser");
    await main.getByRole("button", { name: "Choose a file" }).click();
    await (await chooser).setFiles(file);
    // What the file holds is said before anything is made of it.
    await expect(main).toContainText(
      "File ready: 1 table, 1 dashboard, 1 row, 0 files.",
    );
    // The file names one member, the person importing it, who owns the
    // base they make: no role to give back, so nothing is asked.
    await expect(main.getByRole("checkbox")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    await main.getByLabel("Base name").fill("Lab from its file");
    await main.getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.getByText("Base created")).toBeVisible({
      timeout: 60_000,
    });
    // The page opens the base once it is in.
    await expect(
      page.getByRole("heading", { name: "Lab from its file" }),
    ).toBeVisible();
    await expectDashboardCounts(page, "Follow-up", "1");
    await page.goto(base);
    await page
      .getByRole("region", { name: "Tables" })
      .getByRole("link", { name: /Samples/ })
      .click();
    await expect(nameCell(page)).toContainText("Kept");
    expect(blocked).toEqual([]);
  });
});

/** A workbook of these tabs, each of its lines, the last one stored first. */
function workbookOf(tabs: Record<string, readonly string[]>): Buffer {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const office =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relations =
    "http://schemas.openxmlformats.org/package/2006/relationships";
  const names = Object.keys(tabs);
  const each = (part: (name: string, n: string) => string) =>
    names.map((name, at) => part(name, String(at + 1))).join("");
  return archiveOf([
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships xmlns="${relations}">${each((_, n) => `<Relationship Id="rId${n}" Type="${office}/worksheet" Target="worksheets/sheet${n}.xml"/>`)}</Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `<workbook xmlns="${main}" xmlns:r="${office}"><sheets>${each((name, n) => `<sheet name="${name}" sheetId="${n}" r:id="rId${n}"/>`)}</sheets></workbook>`,
    ],
    ["xl/sharedStrings.xml", `<sst xmlns="${main}"></sst>`],
    ...names
      .map((name, at): [string, string] => [
        `xl/worksheets/sheet${String(at + 1)}.xml`,
        `<worksheet xmlns="${main}"><sheetData>${(tabs[name] ?? []).map((text, line) => `<row r="${String(line + 1)}"><c r="A${String(line + 1)}" t="inlineStr"><is><t>${text}</t></is></c></row>`).join("")}</sheetData></worksheet>`,
      ])
      .reverse(),
  ]);
}

// A workbook made a base (ADR 0078): a table exported as .xlsx comes back
// as a new base, its sheet a table with the same rows.
test.describe("a workbook", () => {
  test("becomes a base, each sheet kept a table", async ({ page }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Wendy Workbook");
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await typeName(page, "Alpha");
    const tableId = /\/t\/([^/]+)/.exec(page.url())?.[1] ?? "";
    const bytes = await page.evaluate(async (id) => {
      const response = await fetch(
        `/api/export/${id}?format=xlsx&timeZone=UTC`,
      );
      return [...new Uint8Array(await response.arrayBuffer())];
    }, tableId);

    // The first page offers a spreadsheet: the new base's page opens on
    // a workbook.
    await page.goto("/welcome");
    const dialog = page.getByRole("main");
    await dialog.getByRole("button", { name: /^Import a spreadsheet/ }).click();
    await expect(page).toHaveURL(/from=spreadsheet/);
    // A link read with Enter, the page being one form: refused here,
    // before anything is asked of it, and the page stays on its step.
    await dialog
      .getByLabel("Or read it from a link")
      .fill("https://127.0.0.1/Samples.xlsx");
    await dialog.getByLabel("Or read it from a link").press("Enter");
    await expect(
      dialog.getByText("Only a public HTTPS address can be read."),
    ).toBeVisible();
    await expect(dialog.getByLabel("Base name")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "Samples.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: Buffer.from(bytes),
    });
    await expect(
      dialog.getByRole("checkbox", { name: /Samples/ }),
    ).toBeChecked();
    await expect(dialog.getByLabel("Base name")).toHaveValue("Samples");
    expect(await accessibilityViolations(page)).toEqual([]);
    // Sent without a name, or with no sheet kept, the page says which is
    // missing and puts the keyboard there.
    const sheet = dialog.getByRole("checkbox", { name: /Samples/ });
    const name = dialog.getByLabel("Base name");
    await name.fill("");
    await dialog.getByRole("button", { name: "Import" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Name the base.");
    await expect(name).toBeFocused();
    await name.fill("Samples");
    await sheet.uncheck();
    await dialog.getByRole("button", { name: "Import" }).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "Keep at least one sheet.",
    );
    await expect(sheet).toBeFocused();
    await sheet.check();
    await dialog.getByRole("button", { name: "Import" }).click();

    await expect(
      page.getByRole("heading", { level: 1, name: "Samples", exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    await page
      .getByRole("region", { name: "Tables" })
      .getByRole("link", { name: /Samples/ })
      .click();
    await expect(nameCell(page)).toContainText("Alpha");
    expect(blocked).toEqual([]);
  });

  test("offers its sheets as its tabs order them, and names one that is empty", async ({
    page,
  }) => {
    await signUpWithTable(page, "Tara Tabs");
    const file = {
      name: "Months.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: workbookOf({
        January: ["Name", "Alpha"],
        February: ["Name", "Beta"],
        March: [],
      }),
    };
    await page.getByRole("button", { name: "Import a file" }).click();
    await page.locator('input[type="file"]').setInputFiles(file);
    const sheet = page.getByLabel("Sheet", { exact: true });
    await sheet.selectOption({ label: "March" });
    await expect(page.getByRole("alert")).toHaveText(
      "“March” cannot be imported: the sheet is empty, or has more than 200 columns.",
    );
    await expect(sheet).toHaveValue("January");

    await page.goto("/bases/new?from=spreadsheet");
    await page.locator('input[type="file"]').setInputFiles(file);
    await expect(
      page.getByRole("main").getByRole("checkbox", { name: /uary/ }),
    ).toHaveCount(2);
    await page.getByRole("button", { name: "Import" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Months", exact: true }),
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      page
        .getByRole("region", { name: "Tables" })
        .getByRole("link", { name: /uary/ }),
    ).toHaveText([/January/, /February/]);
  });

  test("an import is told that the first row is data", async ({ page }) => {
    await signUpWithTable(page, "Hedda Headless");
    await page.getByRole("button", { name: "Import a file" }).click();
    await page.locator('input[type="file"]').setInputFiles({
      name: "names.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("sep=;\r\nAlpha;12\r\nBeta;7\r\n"),
    });
    const named = page.getByRole("checkbox", {
      name: "The first row names the columns",
    });
    await expect(named).toBeChecked();
    await expect(page.getByText("names.csv: 1 row found.")).toBeVisible(
      PREVIEW,
    );
    await named.click();
    await expect(page.getByText("names.csv: 2 rows found.")).toBeVisible(
      PREVIEW,
    );
    await expect(named).not.toBeChecked();
    await expect(named).toBeFocused();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page
      .getByRole("combobox", { name: "Destination of Field 1" })
      .selectOption({ label: "Name" });
    await page.getByRole("button", { name: "See the preview" }).click();
    await page.getByRole("button", { name: /^Import/ }).click();
    await page.getByRole("button", { name: "Open the table" }).click();
    await expect(nameCell(page)).toContainText("Alpha");
  });
});

// A gallery, a timeline, and a kanban's stacks read their rows as they
// scroll, and a map only the rows that have a place: none stops at a first
// page. A setting saved does not read the rows again.
test.describe("a gallery, a timeline, a kanban, and a map past their first page", () => {
  test("show every card, and every row that has a place", async ({ page }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Gallery Keeper");
    const tableId =
      /\/t\/([^/]+)/.exec(new URL(page.url()).pathname)?.[1] ?? "";
    for (const [name, fieldType] of [
      ["lat", "number"],
      ["lon", "number"],
      ["due", "date"],
    ] as const) {
      const status = await page.evaluate(
        async ([tableId, name, fieldType]) =>
          (
            await fetch("/trpc/catalog.addColumn", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ tableId, name, fieldType }),
            })
          ).status,
        [tableId, name, fieldType] as const,
      );
      expect(status).toBe(200);
    }
    // 1,100 cards, all due this month; the first 1,050 to do, and only the
    // last 100 have a place.
    const now = new Date();
    const due = `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, "0")}-15`;
    const added = Array.from({ length: 1100 }, (_, index) => ({
      name: `c${String(index + 1).padStart(4, "0")}`,
      due,
      ...(index < 1050 ? { status: "To do" } : {}),
      ...(index >= 1000
        ? { lat: String(40 + (index - 1000) / 10), lon: "2.35" }
        : {}),
    }));
    for (let start = 0; start < added.length; start += 500) {
      const status = await page.evaluate(
        async ([tableId, rows]) =>
          (
            await fetch("/trpc/rows.insertMany", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ tableId, rows }),
            })
          ).status,
        [tableId, added.slice(start, start + 500)] as const,
      );
      expect(status).toBe(200);
    }

    // An export job writes every row to its file as it reads them, then
    // the file downloads.
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export view as CSV" }).click();
    const exported = await downloadedText(await download);
    const lines = exported.split("\n");
    expect(lines).toHaveLength(1_101);
    expect(lines.at(-1)).toContain("c1100");

    // Printed whole, its 1,100 rows read at once, and drawn alone on the
    // sheets (ADR 0153). The print dialog is the browser's: it stands in.
    await page.evaluate(() => {
      window.print = () => {
        document.body.dataset.printed = "yes";
      };
    });
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Print the view" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-printed", "yes");
    const sheet = page.locator("[data-print-root]");
    await expect(sheet.locator("tbody tr")).toHaveCount(1_100);
    await expect(sheet.locator("header")).toContainText("1,100 rows");
    await expect(sheet.locator("header")).toContainText(
      "Printed by Gallery Keeper",
    );
    await expect(sheet.locator("tbody tr").last()).toContainText("c1100");
    await page.emulateMedia({ media: "print" });
    await expect(sheet).toBeVisible();
    await expect(page.locator("#root")).toBeHidden();
    await page.emulateMedia({ media: "screen" });
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await expect(sheet).toHaveCount(0);
    await expect(page.locator("#root")).toBeVisible();

    const newView = async (type: string) => {
      await page.getByRole("button", { name: "New view" }).click();
      await page.getByRole("menuitem", { name: type }).first().click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Create", exact: true })
        .click();
    };
    const card = (name: string) =>
      page.getByRole("button", { name: new RegExp(`^${name}`) });

    await newView("Gallery");
    await expect(card("c0001")).toBeVisible();
    const gallery = card("c0001").locator(
      "xpath=ancestor::div[contains(@class, 'overflow-y-auto')][1]",
    );
    await expect(async () => {
      await gallery.evaluate((element) => {
        element.scrollTo(0, element.scrollHeight);
      });
      await expect(card("c1100")).toBeVisible({ timeout: 2_000 });
    }).toPass();
    expect(await accessibilityViolations(page)).toEqual([]);

    // Sorted, the cards are read once, with the setting kept locally: its
    // save reads nothing more.
    let viewsAfterSave = false;
    let readsAfterSave = 0;
    let saving = false;
    page.on("response", (response) => {
      if (response.url().includes("catalog.updateView")) saving = true;
      else if (saving && response.url().includes("catalog.views")) {
        viewsAfterSave = true;
      }
    });
    page.on("request", (request) => {
      if (viewsAfterSave && request.url().includes("rows.read")) {
        readsAfterSave += 1;
      }
    });
    await page.getByRole("button", { name: "Sort", exact: true }).click();
    const sorted = page.waitForResponse(
      (response) =>
        response.url().includes("catalog.updateView") && response.ok(),
    );
    await page.getByRole("button", { name: "Add a sort" }).click();
    await sorted;
    saving = false;
    viewsAfterSave = false;
    const reversed = page.waitForResponse(
      (response) =>
        response.url().includes("catalog.updateView") && response.ok(),
    );
    await page.getByLabel("Order").selectOption("desc");
    await reversed;
    await page.keyboard.press("Escape");
    await expect(card("c1100")).toBeVisible();
    await expect.poll(() => viewsAfterSave).toBe(true);
    await page.waitForTimeout(1_000);
    expect(readsAfterSave).toBe(0);

    // The map reads the rows that have a place, past the first 1,000.
    await newView("Map");
    await expect(page.getByText("100 points")).toBeVisible();
    await expect(page.getByRole("button", { name: "c1001" })).toBeVisible();
    await expect(page.getByRole("button", { name: "c1100" })).toBeVisible();
    await expect(page.getByRole("button", { name: "c0001" })).toHaveCount(0);
    await expect(page.locator('span[title="c1100"]')).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // The timeline reads every row of the period it shows, as it scrolls,
    // and none of the period before.
    await newView("Timeline");
    await expect(card("c0001").first()).toBeVisible();
    const timeline = card("c0001")
      .last()
      .locator("xpath=ancestor::div[contains(@class, 'overflow-auto')]");
    await expect(async () => {
      await timeline.evaluate((element) => {
        element.scrollTo(0, element.scrollHeight);
      });
      await expect(card("c1100").first()).toBeVisible({ timeout: 2_000 });
    }).toPass();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Previous period" }).click();
    await expect(page.getByText("No rows in this period.")).toBeVisible();
    // The table still has rows: the period being empty is not an empty table.
    await expect(page.getByText("No rows yet.")).toHaveCount(0);
    // Back on today's, one is at the rows one had gone to.
    await page.getByRole("button", { name: "Today" }).click();
    await expect(card("c1100").first()).toBeInViewport();

    // A kanban's stack reads every card it counts, as it scrolls; a card
    // changed elsewhere moves to its new stack.
    await newView("Kanban");
    const todo = page.getByRole("region", { name: "To do" });
    await expect(todo.getByText("1,050", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "No value" }).getByText("50", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(todo.getByRole("button", { name: /^c0001/ })).toBeVisible();
    const stack = todo.locator("div.overflow-y-auto");
    await expect(async () => {
      await stack.evaluate((element) => {
        element.scrollTo(0, element.scrollHeight);
      });
      await expect(todo.getByRole("button", { name: /^c1050/ })).toBeVisible({
        timeout: 2_000,
      });
    }).toPass();
    expect(await accessibilityViolations(page)).toEqual([]);
    const first = await page.evaluate(
      async ([tableId]) => {
        const response = await fetch(
          `/trpc/rows.read?input=${encodeURIComponent(
            JSON.stringify({ tableId, limit: 1, search: "c0001" }),
          )}`,
        );
        const body = (await response.json()) as {
          result: { data: { rows: Array<{ id: string }> } };
        };
        return body.result.data.rows[0]?.id ?? "";
      },
      [tableId] as const,
    );
    const moved = await page.evaluate(
      async ([tableId, rowId]) =>
        (
          await fetch("/trpc/rows.updateMany", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              tableId,
              updates: [{ rowId, values: { status: "Done" } }],
            }),
          })
        ).status,
      [tableId, first] as const,
    );
    expect(moved).toBe(200);
    const done = page.getByRole("region", { name: "Done" });
    await expect(done.getByRole("button", { name: /^c0001/ })).toBeVisible();
    await expect(todo.getByText("1,049", { exact: true })).toBeVisible();

    // Every stack folded at once keeps its name and its count and shows
    // no card; opened again, the cards are back.
    await page
      .getByRole("button", { name: "Collapse all", exact: true })
      .click();
    await expect(done.getByRole("button", { name: /^c0001/ })).toHaveCount(0);
    await expect(todo.getByRole("button", { name: /^c\d{4}/ })).toHaveCount(0);
    await expect(page.getByText("1,049", { exact: true })).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Expand all", exact: true }).click();
    await expect(done.getByRole("button", { name: /^c0001/ })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Collapse all", exact: true }),
    ).toBeVisible();

    // The kanban, made last, moved a place left from its menu.
    const tabs = page
      .getByRole("navigation", { name: "Views" })
      .getByRole("link");
    const before = await tabs.allTextContents();
    await page.getByRole("button", { name: "View actions" }).click();
    await page.getByRole("menuitem", { name: "Move left" }).click();
    await expect(tabs).toHaveText([
      ...before.slice(0, -2),
      before.at(-1) ?? "",
      before.at(-2) ?? "",
    ]);

    // What the view is for: on its name, not in a band over its rows.
    await page.getByRole("button", { name: "View actions" }).click();
    await page.getByRole("menuitem", { name: "Describe the view" }).click();
    const describing = page.getByRole("dialog", { name: "Describe the view" });
    await describing
      .getByLabel("What this view is for (empty: no description)")
      .fill("Cards by status, for the weekly review.");
    await describing.getByRole("button", { name: "Save", exact: true }).click();
    await expect(describing).toBeHidden();
    await expect(
      page.getByText("Cards by status, for the weekly review."),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "What this view is for" }).click();
    await expect(
      page
        .getByRole("dialog", { name: "What this view is for" })
        .getByText("Cards by status, for the weekly review."),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "What this view is for" }),
    ).toBeHidden();

    // And it is found by it from anywhere in the base, which then says why.
    await page.getByRole("link", { name: "Dashboards" }).first().click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Dashboards" }),
    ).toBeVisible();
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Go to…" });
    await palette.getByRole("combobox").fill("weekly");
    const described = palette.getByRole("option", { selected: true });
    await expect(described).toContainText(
      "Cards by status, for the weekly review.",
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(
      page.getByRole("button", { name: "What this view is for" }),
    ).toBeVisible();

    expect(blocked).toEqual([]);
  });
});

// Puts earlier values back (ADR 0089).
test.describe("putting a value back", () => {
  test("an earlier cell, base name, and widget title go back", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Earlier User");
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await typeName(page, "alpha");
    await typeName(page, "beta");
    await expect(nameCell(page)).toContainText("beta");
    await page.keyboard.press(" ");
    await page.getByRole("tab", { name: "History" }).click();
    await page
      .getByRole("button", { name: "Put this value back" })
      .first()
      .click();
    await page.getByRole("button", { name: "Close" }).click();
    await expect(nameCell(page)).toContainText("alpha");

    // A history longer than a page: its latest changes, then, asked for,
    // those before, back to the row's first. The changes are written to
    // the trail itself: two hundred edits through the page would take
    // the journey's time.
    const control = new pg.Client({ connectionString: journeysDatabaseUrl() });
    await control.connect();
    try {
      await control.query(
        `insert into audit_events
           (user_id, action, table_id, record_id, old_value, new_value)
         select e.user_id, 'update', e.table_id, e.record_id,
                '{"notes":null}', '{"notes":"by hand"}'
           from (select a.user_id, a.table_id, a.record_id
                   from audit_events a
                   join users u on u.id = a.user_id
                  where u.display_name = 'Earlier User'
                    and a.table_id is not null and a.record_id is not null
                  order by a.write_order desc
                  limit 1) e, generate_series(1, 200)`,
      );
    } finally {
      await control.end();
    }
    // Read anew: the page holds the history it showed a moment ago.
    await page.reload();
    await expect(nameCell(page)).toContainText("alpha");
    await nameCell(page).click();
    await page.keyboard.press(" ");
    await page.getByRole("tab", { name: "History" }).click();
    const history = page.getByRole("tabpanel", { name: "History" });
    const showEarlier = history.getByRole("button", {
      name: "Show earlier changes",
    });
    await expect(showEarlier).toBeVisible();
    await expect(history.getByText("created the row")).toHaveCount(0);
    await showEarlier.click();
    await expect(history.getByText("created the row")).toBeVisible();
    await expect(showEarlier).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Close" }).click();

    await page
      .getByRole("button", { name: "Actions for Lab", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const rename = page.getByRole("dialog", { name: "Rename base" });
    await rename.getByLabel("Base name").fill("Lab 2");
    await rename.getByRole("button", { name: "Save" }).click();
    await expect(rename).toHaveCount(0);
    await page.getByRole("button", { name: "Actions for Lab 2" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const again = page.getByRole("dialog", { name: "Rename base" });
    await again
      .getByRole("button", { name: "Put this value back" })
      .first()
      .click();
    // The field, then what it was and what it became, written as English
    // writes them.
    await expect(again.getByText("Name: Lab 2 → Lab")).toBeVisible();
    await again.getByRole("button", { name: "Close" }).click();
    await expect(
      page
        .getByRole("navigation", { name: "Bases" })
        .getByRole("link", { name: "Lab", exact: true }),
    ).toBeVisible();

    await page.getByRole("link", { name: "Dashboards" }).click();
    await page.getByLabel("New dashboard").fill("Board");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    // An empty dashboard says how to start, and a widget left without a
    // title takes the one its form shows.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const added = page.getByRole("dialog", { name: "Add a widget" });
    expect(await accessibilityViolations(page)).toEqual([]);
    const title = added.getByLabel("Title", { exact: true });
    const suggested = (await title.getAttribute("placeholder")) ?? "";
    expect(suggested).not.toBe("");
    await added.getByRole("button", { name: "Add", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: suggested, exact: true }),
    ).toBeVisible();
    // A widget is changed while the dashboard is being edited.
    await page
      .getByRole("main")
      .getByRole("button", { name: `Actions for ${suggested}` })
      .click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const named = page.getByRole("dialog", { name: "Edit the widget" });
    await named.getByLabel("Title", { exact: true }).fill("Orders");
    await named.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
    await page.getByRole("button", { name: "Actions for Orders" }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const widget = page.getByRole("dialog", { name: "Edit the widget" });
    await widget.getByLabel("Title", { exact: true }).fill("Orders 2");
    await widget.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Orders 2" })).toBeVisible();
    await page.getByRole("button", { name: "Actions for Orders 2" }).click();
    await page.getByRole("menuitem", { name: "Earlier versions" }).click();
    const earlier = page.getByRole("dialog", { name: "Earlier versions" });
    // What was done and when are two words, to a screen reader too.
    await expect(
      earlier.getByText(/ edited \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}/).first(),
    ).toBeVisible();
    await earlier
      .getByRole("button", { name: "Put this value back" })
      .first()
      .click();
    await expect(earlier.getByText("Orders 2 → Orders")).toBeVisible();
    await earlier.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();

    // A window shorter than the page: the board, the list of dashboards,
    // and the base's home each scroll with the wheel.
    await page.getByRole("button", { name: "Done editing" }).click();
    await page.setViewportSize({ width: 1280, height: 240 });
    await expectWheelScrolls(page, "Orders");
    await page.getByRole("link", { name: "Back" }).click();
    await expectWheelScrolls(page, "Dashboards of Lab");
    await page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Lab", exact: true })
      .click();
    await expectWheelScrolls(page, "Lab");
    expect(blocked).toEqual([]);
  });
});

// What is being typed, and what is copied, stays what it is while the
// rows move.
test.describe("a cell being edited, as another person changes the rows", () => {
  test("keeps its row, and gives the text back when the row is gone", async ({
    page,
    browser,
    baseURL,
  }) => {
    await signUpWithTable(page, "Row Keeper");
    const tableId = tableOf(page);
    const ids: string[] = [];
    for (const name of ["first", "second", "third", "fourth"]) {
      ids.push(await addRow(page, tableId, { name }));
    }
    await page.reload();
    await expect(nameCells(page)).toHaveCount(4);

    // The same account, in a browser of its own.
    const other = await browser.newContext({
      baseURL: baseURL ?? "",
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { "x-forwarded-for": "198.51.100.98" },
      storageState: await page.context().storageState(),
    });

    // A row above goes away: the open editor stays on its own row.
    await page.locator('[role="gridcell"][data-column="notes"]').nth(2).click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("for the third");
    await other.request.post("/trpc/rows.deleteMany", {
      data: { tableId, rowIds: [ids[0]] },
    });
    await expect(nameCells(page)).toHaveCount(3);
    const editor = page.getByRole("textbox", { name: "Notes" });
    await expect(editor).toHaveValue("for the third");
    await expect(editor).toBeFocused();
    await page.keyboard.type(", still");
    const saved = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    // Notes is a long text: Enter is a new line there.
    await page.keyboard.press("ControlOrMeta+Enter");
    await saved;
    expect(await notesById(page, tableId)).toEqual({
      [ids[1] ?? ""]: null,
      [ids[2] ?? ""]: "for the third, still",
      [ids[3] ?? ""]: null,
    });

    // The edited row itself goes away: nothing lands anywhere else, and
    // what was typed is given back.
    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("rows.updateMany")) writes.push(request.url());
    });
    await page.locator('[role="gridcell"][data-column="notes"]').nth(2).click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("never saved");
    await other.request.post("/trpc/rows.deleteMany", {
      data: { tableId, rowIds: [ids[3]] },
    });
    await expect(
      page.getByText(
        "The row you were editing was deleted. Nothing was saved.",
      ),
    ).toBeVisible();
    await expect(page.getByText("What you typed: never saved")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Notes" })).toHaveCount(0);
    // The keys that follow start no edit of the row now in its place.
    await page.keyboard.type("more");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "Notes" })).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(await notesById(page, tableId)).toEqual({
      [ids[1] ?? ""]: null,
      [ids[2] ?? ""]: "for the third, still",
    });
    expect(await accessibilityViolations(page)).toEqual([]);
    await other.close();

    // Scrolled far from its cell, down or across, an editor stays open.
    for (let index = 0; index < 12; index += 1) {
      await call(page, "catalog.addColumn", {
        tableId,
        name: `wide_${String(index)}`,
        label: `Wide ${String(index)}`,
        fieldType: "text",
      });
    }
    for (let index = 0; index < 60; index += 1) {
      await addRow(page, tableId, { name: `more ${String(index)}` });
    }
    await page.setViewportSize({ width: 800, height: 500 });
    await page.reload();
    await expect(nameCells(page).first()).toBeVisible();
    await page
      .locator('[role="gridcell"][data-column="notes"]')
      .first()
      .click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("far away");
    const sheet = page.getByRole("grid");
    for (const [left, top] of [
      [0, 100_000],
      [100_000, 0],
    ] as const) {
      await sheet.evaluate((element, to) => element.scrollTo(to.left, to.top), {
        left,
        top,
      });
      await expect(page.getByRole("textbox", { name: "Notes" })).toHaveValue(
        "far away",
      );
    }
  });
});

test("an option is made from the cell that lacks it", async ({ page }) => {
  await signUpWithTable(page, "Nora Options");
  const tableId = tableOf(page);
  await call(page, "catalog.addColumn", {
    tableId,
    name: "tags",
    label: "Tags",
    fieldType: "multi_select",
    config: { options: [{ name: "Red", color: "red" }] },
  });
  const rowId = await addRow(page, tableId, { name: "one", tags: ["Red"] });
  await page.reload();
  const cellOf = (column: string) =>
    page.locator(`[role="gridcell"][data-column="${column}"]`).first();

  // Typed on the cell, then Enter: the option is made and picked.
  await cellOf("status").click();
  await page.keyboard.type("Blocked");
  await expect(
    page.getByRole("option", { name: "Create “Blocked”" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(cellOf("status")).toHaveText("Blocked");
  await expect
    .poll(async () => (await rowById(page, tableId, rowId)).status)
    .toBe("Blocked");

  // One the list has is found, not made again, whatever its case.
  await cellOf("status").click();
  await page.keyboard.type("done ");
  await expect(page.getByRole("option")).toHaveText(["Done"]);
  await page.keyboard.press("Escape");

  // In a list of many the panel stays, and what was picked is kept.
  await cellOf("tags").click();
  await page.keyboard.type("Blue, dark");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("option", { name: "Blue, dark", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(async () => (await rowById(page, tableId, rowId)).tags)
    .toEqual(["Red", "Blue, dark"]);
});

test.describe("what is copied, pasted, and typed in the grid", () => {
  test.use({
    // Playwright grants these in Chromium alone: another browser refuses
    // to open a page asked for them, and is asked for none. The journeys
    // that read or write the clipboard from the page run in Chromium.
    permissions: async ({ browserName }, use) => {
      await use(
        browserName === "chromium" ? ["clipboard-read", "clipboard-write"] : [],
      );
    },
  });

  test("comes back exact, or is refused and counted", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the clipboard is Chromium's alone");
    await signUpWithTable(page, "Exact Copier");
    const tableId = tableOf(page);
    for (const [name, fieldType, config] of [
      ["price", "number", { number: { precision: 2 } }],
      ["copy", "number", { number: { precision: 2 } }],
      ["spent", "duration", {}],
      ["again", "duration", {}],
      ["day", "date", {}],
      ["done", "boolean", {}],
    ] as const) {
      await call(page, "catalog.addColumn", {
        tableId,
        name,
        label: name,
        fieldType,
        config,
      });
    }
    const rowId = await addRow(page, tableId, {
      name: 'a"b',
      price: "1.23456789012",
      spent: 3661,
      day: "2026-03-14",
    });
    await page.reload();
    const cellOf = (column: string) =>
      page.locator(`[role="gridcell"][data-column="${column}"]`).first();
    await expect(cellOf("price")).toContainText("1.23");

    // From the keyboard: the figure shown rounded is written whole.
    await cellOf("price").click();
    await page.keyboard.press("ControlOrMeta+c");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("1.23");
    await cellOf("copy").click();
    await pasteAndSettle(page);
    expect((await rowById(page, tableId, rowId)).copy).toBe("1.23456789012");

    // From the menu, the same: it acts on the cell it is opened on, not
    // on the one the keyboard was on.
    await cellOf("spent").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy", exact: true }).click();
    await cellOf("again").click();
    await pasteAndSettle(page);
    expect((await rowById(page, tableId, rowId)).again).toBe(3661);

    // Opened to be edited, a duration shows its seconds, which its cell
    // leaves out: an edit starts from the whole value.
    await expect(cellOf("spent")).toHaveText("1:01");
    await cellOf("spent").click();
    await page.keyboard.press("Enter");
    const spent = page.getByRole("textbox", { name: "spent", exact: true });
    await expect(spent).toHaveValue("1:01:01");
    await page.keyboard.press("Escape");
    await expect(spent).toBeHidden();

    // A text changed elsewhere is read as what it says.
    await page.evaluate(() => navigator.clipboard.writeText("2.50"));
    await cellOf("copy").click();
    await pasteAndSettle(page);
    expect((await rowById(page, tableId, rowId)).copy).toBe("2.5");

    // A quote stays one quote.
    await cellOf("name").click();
    await page.keyboard.press("ControlOrMeta+c");
    await cellOf("notes").click();
    await pasteAndSettle(page);
    expect((await rowById(page, tableId, rowId)).notes).toBe('a"b');

    // More than the sheet holds is counted.
    await page.evaluate(() =>
      navigator.clipboard.writeText("false\ty\tz\tu\tv\tw\tp\tq\tr\ts"),
    );
    await cellOf("done").click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(page.getByText(/9 pasted values have no place/)).toBeVisible();

    // A letter typed on a checkbox changes nothing; Enter does.
    await cellOf("done").click();
    await page.keyboard.press("y");
    await page.keyboard.press("n");
    expect((await rowById(page, tableId, rowId)).done ?? false).toBe(false);
    const toggled = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    await page.keyboard.press("Enter");
    await toggled;
    expect((await rowById(page, tableId, rowId)).done).toBe(true);

    // A date that does not exist is refused, by each way out of the cell.
    const refused = page.getByText(/“31\/04\/2026” does not exist/).first();
    for (const leave of ["Enter", "Tab"]) {
      await cellOf("day").click();
      await page.keyboard.press("Enter");
      await page.keyboard.type("31042026");
      await page.keyboard.press(leave);
      await expect(refused).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await cellOf("day").click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("31042026");
    await cellOf("notes").click();
    await expect(page.getByRole("spinbutton")).toHaveCount(0);
    expect((await rowById(page, tableId, rowId)).day).toBe("2026-03-14");

    // A letter opens the cell and writes nothing: the date stays.
    await cellOf("day").click();
    await page.keyboard.press("a");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("spinbutton")).toHaveCount(0);
    expect((await rowById(page, tableId, rowId)).day).toBe("2026-03-14");

    // Typed with its separators, a day or a month of one digit is that day
    // and that month: the second was December 0027.
    const typesDay = async (text: string) => {
      await cellOf("day").click();
      await page.keyboard.press("Enter");
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
    };
    for (const [text, kept] of [
      ["5/1/2027", "2027-01-05"],
      ["1.5.2027", "2027-05-01"],
      ["05/01/2027", "2027-01-05"],
    ] as const) {
      await typesDay(text);
      await expect
        .poll(async () => (await rowById(page, tableId, rowId)).day)
        .toBe(kept);
    }
    // A year of two digits reads two ways: it is asked whole.
    await typesDay("05/01/28");
    await expect(page.getByRole("alert")).toContainText(
      "needs its year in four digits. Nothing was saved.",
    );
    await page.keyboard.press("Escape");
    expect((await rowById(page, tableId, rowId)).day).toBe("2027-01-05");

    // A date that does exist, its day typed before its month, is kept.
    await cellOf("day").click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("31032026");
    const dated = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    await page.keyboard.press("Enter");
    await dated;
    expect((await rowById(page, tableId, rowId)).day).toBe("2026-03-31");
  });

  test("a paste asks before it makes the options a list lacks", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the clipboard is Chromium's alone");
    await signUpWithTable(page, "Olga Options");
    const tableId = tableOf(page);
    const rowId = await addRow(page, tableId, { name: "kept" });
    await page.reload();
    const status = page
      .locator('[role="gridcell"][data-column="status"]')
      .first();
    const clip = (text: string) =>
      page.evaluate((value) => navigator.clipboard.writeText(value), text);
    const asked = page.getByRole("dialog", {
      name: "Create the missing options?",
    });
    const optionsNow = async () => {
      await page.keyboard.press("Enter");
      const list = page.getByRole("listbox", { name: "Status" });
      await expect(list).toBeVisible();
      const names = await list.getByRole("option").allInnerTexts();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();
      return names;
    };

    // Closed without an answer: nothing is pasted, nor made.
    await clip("Blocked\nin progress\nLate");
    await status.click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(asked.getByRole("listitem")).toHaveText(["Blocked", "Late"]);
    await page.keyboard.press("Escape");
    await expect(asked).toBeHidden();
    expect((await rowById(page, tableId, rowId)).status).toBeNull();

    // Without them: the one the list knows is pasted, the others are told.
    await page.keyboard.press("ControlOrMeta+v");
    await asked.getByRole("button", { name: "Paste without them" }).click();
    await expect(page.getByText(/2 pasted values were refused/)).toBeVisible();
    await status.click();
    expect(await optionsNow()).toEqual(["To do", "In progress", "Done"]);

    // With them: the cells, the rows added below, in one step.
    await page.keyboard.press("ControlOrMeta+v");
    await asked
      .getByRole("button", { name: "Create 2 options and paste" })
      .click();
    await expect(status).toHaveText("Blocked");
    await expect
      .poll(async () => (await rowById(page, tableId, rowId)).status)
      .toBe("Blocked");
    await expect(
      page.locator('[role="gridcell"][data-column="status"]', {
        hasText: "Late",
      }),
    ).toHaveCount(1);
    await status.click();
    expect(await optionsNow()).toEqual([
      "To do",
      "In progress",
      "Done",
      "Blocked",
      "Late",
    ]);
  });

  test("reads what is pasted in the reader's language, or refuses it", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the clipboard is Chromium's alone");
    await signUpWithTable(page, "Lena Language");
    const tableId = tableOf(page);
    for (const [name, fieldType] of [
      ["qty", "number"],
      ["stars", "rating"],
      ["day", "date"],
    ] as const) {
      await call(page, "catalog.addColumn", {
        tableId,
        name,
        label: name,
        fieldType,
        config: {},
      });
    }
    const rowId = await addRow(page, tableId, { name: "kept", qty: "5" });
    await page.reload();
    const cellOf = (column: string) =>
      page.locator(`[role="gridcell"][data-column="${column}"]`).first();
    const clip = (text: string) =>
      page.evaluate((value) => navigator.clipboard.writeText(value), text);
    await expect(cellOf("qty")).toContainText("5");

    await clip("1,234");
    await cellOf("qty").click();
    await pasteAndSettle(page);
    expect((await rowById(page, tableId, rowId)).qty).toBe("1234");

    // What does not fit is counted, and the cell stays as it was.
    await clip("x".repeat(4_001));
    await cellOf("name").click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(
      page.getByText(/^Row 1, “x+…”: “Name” holds at most 4000 characters$/),
    ).toBeVisible();
    expect((await rowById(page, tableId, rowId)).name).toBe("kept");
    await clip("x".repeat(4_000));
    await cellOf("name").click();
    await pasteAndSettle(page);
    expect(String((await rowById(page, tableId, rowId)).name)).toHaveLength(
      4_000,
    );
    await clip("2.5");
    await cellOf("stars").click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(
      page.getByText(/^Row 1, “2.5”: “stars” takes a whole number/),
    ).toBeVisible();
    expect((await rowById(page, tableId, rowId)).stars ?? null).toBeNull();

    // English is written both ways: a date with two readings is refused.
    await clip("03/04/2026");
    await cellOf("day").click();
    await page.keyboard.press("ControlOrMeta+v");
    await expect(page.getByText(/this date reads two ways/)).toBeVisible();
    expect((await rowById(page, tableId, rowId)).day ?? null).toBeNull();
    await clip("13/04/2026");
    await cellOf("day").click();
    await pasteAndSettle(page);
    expect((await rowById(page, tableId, rowId)).day).toBe("2026-04-13");

    // The same characters, in French, are a decimal.
    await readIn(page, "fr");
    await expect(cellOf("qty")).toContainText("1");
    await clip("1,234");
    await cellOf("qty").click();
    await pasteAndSettle(page);
    expect((await rowById(page, tableId, rowId)).qty).toBe("1.234");

    // French puts the day first.
    await clip("03/04/2026");
    await cellOf("day").click();
    await pasteAndSettle(page);
    expect((await rowById(page, tableId, rowId)).day).toBe("2026-04-03");

    // Where a comma is the decimal, a point before three digits is refused.
    await clip("5.678");
    await cellOf("qty").click();
    await page.keyboard.press("ControlOrMeta+v");
    const refusal = page.getByText(/^Ligne 1, «\s5\.678\s»\s: .*1234 ou 1,234/);
    await expect(refusal).toBeVisible();
    expect((await rowById(page, tableId, rowId)).qty).toBe("1.234");

    // Typed, it is refused and said; the stored value opens with its comma.
    await cellOf("qty").click();
    await page.keyboard.press("Enter");
    const editor = page.getByRole("textbox", { name: "qty", exact: true });
    await expect(editor).toHaveValue("1,234");
    await editor.fill("5.678");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/Écrivez-le 1234 ou 1,234/)).toHaveCount(2);
    await page.keyboard.press("Escape");
    expect((await rowById(page, tableId, rowId)).qty).toBe("1.234");

    // A filter reads the comma as a cell does, and shows it. Kept as text,
    // it said it filtered and showed every row.
    const filterOn = async (
      value: string,
      whileTyped?: () => Promise<void>,
    ) => {
      await page.getByRole("button", { name: /^(1 filtre|Filtrer)$/ }).click();
      const add = page.getByRole("button", { name: "Ajouter une condition" });
      const typed = page.getByRole("textbox", { name: "Valeur" });
      if ((await typed.count()) === 0) {
        await add.click();
        await page
          .getByLabel("Champ", { exact: true })
          .selectOption({ label: "qty" });
      }
      await typed.fill(value);
      await whileTyped?.();
      await typed.press("Enter");
      await expect(add).toBeHidden();
      await expect(
        page.getByRole("group", { name: "Filtres actifs" }),
      ).toContainText(`qty est ${value}`);
    };
    // The view, read again once the first filter is stored, comes back
    // while the next one is typed: what is typed stays. It was put back to
    // the filter just stored, and Enter applied that one again.
    // It may go with another read, in one request.
    const viewRead = /\/trpc\/[^?]*\bcatalog\.views\b/;
    const heldReads: Request[] = [];
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(viewRead, async (route) => {
      heldReads.push(route.request());
      await released;
      await route.continue();
    });
    await filterOn("2,5");
    await expect(cellOf("qty")).toHaveCount(0);
    await filterOn("1,234", async () => {
      await expect.poll(() => heldReads.length).toBeGreaterThan(0);
      release();
      await Promise.all(heldReads.map((read) => read.response()));
      await page.unroute(viewRead);
      // Two frames: the page has drawn what the view read brought.
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
    });
    await expect(cellOf("qty")).toContainText("1,234");
  });

  test("adds one row for a double click, and two for two clicks", async ({
    page,
  }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.100" });
    await signUpWithTable(page, "Double Clicker");
    await page.route("**/trpc/rows.insert*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.continue();
    });
    const add = page.getByRole("button", { name: "Add a row", exact: true });
    await add.dblclick();
    await expect(nameCells(page)).toHaveCount(1);
    await expect(add).not.toHaveAttribute("aria-disabled", "true");
    await expect(nameCells(page)).toHaveCount(1);
    await add.click();
    await expect(nameCells(page)).toHaveCount(2);
  });

  test("writes a long list of rows in parts, and acts on the whole selection", async ({
    page,
    browserName,
  }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.133" });
    await signUpWithTable(page, "Long Lists");
    const tableId = tableOf(page);
    for (let part = 0; part < 2; part += 1)
      await call(page, "rows.insertMany", {
        tableId,
        rows: Array.from({ length: 300 }, (_, index) => ({
          name: `Row ${part * 300 + index + 1}`,
        })),
      });
    await page.reload();
    const total = page.getByRole("grid");
    await expect(total).toHaveAttribute("aria-rowcount", "602");
    const clipboardLines = () =>
      page.evaluate(
        async () => (await navigator.clipboard.readText()).split("\n").length,
      );

    // The rows not read yet are copied with the others, and counted.
    await nameCell(page).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("ControlOrMeta+c");
    if (browserName === "chromium") {
      await expect.poll(clipboardLines).toBe(600);
    }

    // Cleared whole, and put back whole: the rows read for it included.
    const names = async () => {
      const input = encodeURIComponent(
        JSON.stringify({ tableId, offset: 0, limit: 1000, timeZone: "UTC" }),
      );
      const response = await page.request.get(`/trpc/rows.read?input=${input}`);
      const body = (await response.json()) as {
        result: { data: { rows: Array<{ name?: string | null }> } };
      };
      return new Set(body.result.data.rows.map((row) => row.name)).size;
    };
    await page.reload();
    await nameCell(page).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    await expect.poll(names).toBe(1);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(names).toBe(600);

    // The menu acts on what it is opened on, and says how many rows.
    await nameCell(page).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete 600 rows" }).click();
    await expect(
      page.getByText("600 rows deleted", { exact: true }),
    ).toBeVisible();
    await expect(nameCells(page)).toHaveCount(0);
    await page
      .getByRole("region", { name: /^Notifications/ })
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(total).toHaveAttribute("aria-rowcount", "602");
    await expect(nameCell(page)).toHaveText("Row 1");

    // A part refused keeps those before it, and says how many they are.
    let parts = 0;
    await page.route("**/trpc/rows.deleteMany*", async (route) => {
      parts += 1;
      if (parts > 1) await route.abort();
      else await route.continue();
    });
    await nameCell(page).click();
    await page.keyboard.press("ControlOrMeta+a");
    await nameCell(page).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete 600 rows" }).click();
    await expect(
      page.getByText("Done for the first 500 rows, not for the others."),
    ).toBeVisible();
    await expect(total).toHaveAttribute("aria-rowcount", "102");
    await page.unroute("**/trpc/rows.deleteMany*");
    await nameCell(page).click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Delete 100 rows" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // Ticked rows elsewhere are left alone by the menu of another row, and
    // let go of by a search.
    await page
      .getByRole("checkbox", { name: "Select row 1", exact: true })
      .check();
    await page
      .getByRole("checkbox", { name: "Select row 2", exact: true })
      .check();
    await nameCells(page).nth(3).click();
    await nameCells(page).nth(3).click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Delete row", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await nameCell(page).click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Delete 2 rows" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByLabel("Search this view").fill("Row 60");
    await expect(page.getByText("2 rows selected")).toHaveCount(0);

    // On a field's name, the menu is the field's.
    await page
      .getByRole("columnheader")
      .filter({ hasText: "Name" })
      .click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Edit field" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: /^Delete row/ }),
    ).toHaveCount(0);
  });

  test("goes on with the first letter typed on a list, and keeps what is held", async ({
    page,
  }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.134" });
    await signUpWithTable(page, "First Letters");
    const tableId = tableOf(page);
    await call(page, "catalog.addColumn", {
      tableId,
      name: "stage",
      label: "Stage",
      fieldType: "single_select",
      options: ["Draft", "Review", "Done"],
    });
    await call(page, "catalog.addColumn", {
      tableId,
      name: "level",
      label: "Level",
      fieldType: "single_select",
      options: ["Low", "Mid", "High"],
      config: { appearance: "radio" },
    });
    await call(page, "catalog.addColumn", {
      tableId,
      name: "keeper",
      label: "Keeper",
      fieldType: "user",
    });
    await addRow(page, tableId, { name: "One" });
    await page.reload();
    const cell = (name: string) =>
      page.locator(`[role="gridcell"][data-column="${name}"]`).first();
    await cell("stage").click();
    await page.keyboard.type("do");
    await page.keyboard.press("Enter");
    await expect(cell("stage")).toHaveText("Done");
    // One letter is enough, and the option held is kept, not let go of.
    await cell("stage").click();
    await page.keyboard.type("v");
    await page.keyboard.press("Enter");
    await expect(cell("stage")).toHaveText("Review");
    await cell("stage").click();
    await page.keyboard.type("rev");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox", { name: "Stage" })).toHaveCount(0);
    await expect(cell("stage")).toHaveText("Review");
    // A person is searched for the same way, and the only one of a base too:
    // what is typed leaves the list as it was.
    await cell("keeper").click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("first");
    await expect(
      page.getByRole("option", { name: "First Letters" }),
    ).toHaveAttribute("data-focused", "true");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox", { name: "Keeper" })).toHaveCount(0);
    await expect(cell("keeper")).toContainText("First Letters");
    await page.keyboard.press("Delete");
    await expect(cell("keeper")).toHaveText("");
    await page.keyboard.type("f");
    await expect(
      page.getByRole("textbox", { name: "Search a person" }),
    ).toHaveValue("f");
    await page.keyboard.press("Enter");
    await expect(cell("keeper")).toContainText("First Letters");

    // Options shown as radios take the keyboard: the arrows go through
    // them, Enter keeps the one they stopped at.
    await cell("level").click();
    await page.keyboard.press("Enter");
    const radios = page.getByRole("radiogroup", { name: "Level" });
    await expect(radios.getByRole("radio").first()).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(radios).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(radios).toHaveCount(0);
    await expect(cell("level")).toHaveText("High");
  });

  test("the active cell stays clear of the grid's head and foot", async ({
    page,
  }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.113" });
    await signUpWithTable(page, "Arrow Keys");
    await call(page, "rows.insertMany", {
      tableId: tableOf(page),
      rows: Array.from({ length: 200 }, () => ({ name: "Plain" })),
    });
    await page.reload();
    await nameCell(page).click();
    const grid = page.getByRole("grid");
    const rows = page.getByRole("row");
    /** Where the active cell is, between the grid's first and last lines. */
    const clear = async () => {
      const id = await grid.getAttribute("aria-activedescendant");
      const cell = await page.locator(`[id="${id}"]`).boundingBox();
      const head = await rows.first().boundingBox();
      const foot = await rows.last().boundingBox();
      if (!cell || !head || !foot) return null;
      return (
        cell.y >= head.y + head.height - 1 && cell.y + cell.height <= foot.y + 1
      );
    };
    for (let press = 0; press < 40; press += 1)
      await page.keyboard.press("ArrowDown");
    await expect.poll(clear).toBe(true);
    await page.keyboard.press("ControlOrMeta+End");
    await expect.poll(clear).toBe(true);
    for (let press = 0; press < 40; press += 1)
      await page.keyboard.press("ArrowUp");
    await expect.poll(clear).toBe(true);
    await page.keyboard.press("ControlOrMeta+Home");
    await expect.poll(clear).toBe(true);
  });

  test("says that the rows further down could not be read, and reads them once asked; keeps those it has while the server is away", async ({
    page,
  }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.113" });
    await signUpWithTable(page, "Later Rows");
    const tableId = tableOf(page);
    for (let part = 0; part < 2; part += 1)
      await call(page, "rows.insertMany", {
        tableId,
        rows: Array.from({ length: 300 }, (_, index) => ({
          name: `Row ${part * 300 + index + 1}`,
        })),
      });
    await page.reload();
    await expect(page.getByText("Row 1", { exact: true })).toBeVisible();
    // The first page answers as ever: only the rows after it are refused.
    const later = (url: URL) =>
      url.pathname.includes("rows.read") &&
      /"offset":[1-9]/.test(url.searchParams.get("input") ?? "");
    const readLater = await refuseUntilPressed(page, later, (route) =>
      route.abort(),
    );
    await nameCell(page).click();
    await page.keyboard.press("ControlOrMeta+End");
    const notice = page
      .getByRole("alert")
      .filter({ hasText: "The rows could not be read" });
    await expect(notice).toBeVisible();
    await readLater(notice.getByRole("button", { name: "Try again" }));
    // The place is kept: the last row shows where the grid was scrolled.
    await expect(page.getByText("Row 600", { exact: true })).toBeVisible();
    await expect(notice).toHaveCount(0);

    // The server goes away under someone who writes: the rows already read
    // stay, and so does what is being typed.
    const every = (url: URL) => url.pathname.includes("rows.read");
    const readAll = await refuseUntilPressed(page, every, (route) =>
      route.abort(),
    );
    await page.getByText("Row 600", { exact: true }).dblclick();
    await page.keyboard.press("End");
    await page.keyboard.type(" and more");
    await addRow(page, tableId, { name: "Row 601" });
    const outdated = page
      .getByRole("alert")
      .filter({ hasText: "These rows may have changed" });
    await expect(outdated).toBeVisible();
    await expect(page.getByRole("grid").getByRole("textbox")).toHaveValue(
      "Row 600 and more",
    );
    await readAll(outdated.getByRole("button", { name: "Try again" }));
    await expect(page.getByText("Row 601", { exact: true })).toBeVisible();
    await expect(page.getByText("Row 600 and more")).toBeVisible();
    await expect(outdated).toHaveCount(0);
  });

  test("a long table's numbers leave each row its mark and its button", async ({
    page,
  }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.112" });
    await signUpWithTable(page, "Long Numbers");
    const tableId = tableOf(page);
    for (let part = 0; part < 4; part += 1)
      await call(page, "rows.insertMany", {
        tableId,
        rows: Array.from({ length: 300 }, () => ({ name: "Plain" })),
      });
    const locked = await addRow(page, tableId, { name: "Locked" });
    for (const transitionKey of ["submit", "lock"])
      await call(page, "rows.transition", {
        tableId,
        rowId: locked,
        transitionKey,
      });
    const discussed = await addRow(page, tableId, { name: "Discussed" });
    await call(page, "rows.addComment", {
      tableId,
      rowId: discussed,
      body: "Seen",
    });
    await page.reload();
    await nameCell(page).click();
    await page.keyboard.press("ControlOrMeta+End");
    const row = (name: string) =>
      page.getByRole("row").filter({ hasText: name });

    await expect(row("Locked").getByRole("img")).toBeVisible();
    for (const [name, button] of [
      ["Locked", "Expand row"],
      ["Discussed", "Expand row, 1 comment"],
    ] as const) {
      const opens = row(name).getByRole("button", { name: button });
      const edge = await opens.boundingBox();
      const cell = await row(name)
        .locator('[data-column="name"]')
        .boundingBox();
      expect(edge && edge.x + edge.width).toBeLessThanOrEqual(cell?.x ?? 0);
    }
    await row("Discussed")
      .getByRole("button", { name: "Expand row, 1 comment" })
      .click();
    await expect(page.getByText("Seen", { exact: true })).toBeVisible();
  });

  test("a ? typed on a cell is its text, and the help is a key away without touching it", async ({
    page,
  }) => {
    await signUpWithTable(page, "Question Mark");
    const tableId = tableOf(page);
    const rowId = await addRow(page, tableId, { name: "Kept" });
    await page.reload();
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    const held = async () => (await rowById(page, tableId, rowId)).name;

    await nameCell(page).click();
    await page.keyboard.press("?");
    await expect(nameCell(page).getByRole("textbox")).toHaveValue("?");
    await expect(help).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(nameCell(page)).toHaveText("Kept");

    await page.keyboard.press("Control+/");
    await expect(help).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
    await expect(page.getByRole("grid")).toBeFocused();
    await expect(nameCell(page)).toHaveText("Kept");
    expect(await held()).toBe("Kept");

    // No cell chosen: the key asks for the help, as it says.
    await page.reload();
    await expect(nameCell(page)).toHaveText("Kept");
    await page.keyboard.press("?");
    await expect(help).toBeFocused();
    expect(await held()).toBe("Kept");
  });

  test("a paste of more rows than one request is one step, kept up to a refusal", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "the clipboard is Chromium's alone");
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.111" });
    await signUpWithTable(page, "Long Paster");
    const tableId = tableOf(page);
    await call(page, "catalog.addColumn", {
      tableId,
      name: "code",
      label: "code",
      fieldType: "text",
      unique: true,
    });
    // 600 rows, then one whose code a paste may not take again.
    for (let part = 0; part < 2; part += 1)
      await call(page, "rows.insertMany", {
        tableId,
        rows: Array.from({ length: 300 }, (_, index) => ({
          name: `Row ${part * 300 + index + 1}`,
        })),
      });
    await addRow(page, tableId, { name: "Holder", code: "Taken" });
    const codes = async () => {
      const input = encodeURIComponent(
        JSON.stringify({ tableId, offset: 0, limit: 1000, timeZone: "UTC" }),
      );
      const response = await page.request.get(`/trpc/rows.read?input=${input}`);
      const body = (await response.json()) as {
        result: { data: { rows: Array<{ code?: string | null }> } };
      };
      return body.result.data.rows.filter((row) => row.code).length;
    };
    await page.reload();
    const firstCode = page
      .locator('[role="gridcell"][data-column="code"]')
      .first();
    const paste = async (lines: string[]) => {
      await page.evaluate(
        (text) => navigator.clipboard.writeText(text),
        lines.join("\n"),
      );
      await firstCode.click();
      await page.keyboard.press("ControlOrMeta+v");
    };
    const lines = Array.from({ length: 600 }, (_, index) => `C${index + 1}`);

    // Written in two requests, undone at once.
    await paste(lines);
    await expect.poll(codes, { timeout: 30_000 }).toBe(601);
    await expect(firstCode).toHaveText("C1");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(codes, { timeout: 30_000 }).toBe(1);
    await expect(firstCode).toHaveText("");

    // The second request refused: the first stays written and shown, the
    // page says so, and undo takes it back.
    const refused = page.waitForResponse(
      (response) =>
        response.url().includes("rows.updateMany") && !response.ok(),
    );
    await paste(lines.map((line, index) => (index === 549 ? "Taken" : line)));
    await refused;
    await expect(
      page.getByText(
        "Row 550 is the one refused. The first 500 rows were saved, the others were not.",
      ),
    ).toBeVisible();
    await expect.poll(codes).toBe(501);
    await expect(firstCode).toHaveText("C1");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(codes, { timeout: 30_000 }).toBe(1);
  });

  test("ticks the rows from one box to another, and changes a field in all of them", async ({
    page,
  }) => {
    await signUpWithTable(page, "Ticked Rows");
    const tableId = tableOf(page);
    await call(page, "catalog.addColumn", {
      tableId,
      name: "stage",
      label: "Stage",
      fieldType: "single_select",
      options: ["Draft", "Paid"],
    });
    await call(page, "rows.insertMany", {
      tableId,
      rows: Array.from({ length: 250 }, (_, index) => ({
        name: `Row ${index + 1}`,
        stage: "Draft",
      })),
    });
    const paid = async (field = "stage", value: string | null = "Paid") => {
      const input = encodeURIComponent(
        JSON.stringify({ tableId, offset: 0, limit: 1000, timeZone: "UTC" }),
      );
      const response = await page.request.get(`/trpc/rows.read?input=${input}`);
      const body = (await response.json()) as {
        result: { data: { rows: Array<Record<string, string | null>> } };
      };
      return body.result.data.rows.filter((row) => row[field] === value).length;
    };
    await page.reload();
    const box = (row: number) =>
      page.getByRole("checkbox", { name: `Select row ${row}`, exact: true });
    const grid = page.getByRole("grid");

    // From one box to another with Shift, over pages the grid had not read.
    await box(2).check();
    await expect(page.getByText("1 row selected")).toBeVisible();
    // The first arrow takes a cell: without one, the grid leaves the key to
    // the browser, and WebKit does not scroll with it.
    await grid.press("ArrowDown");
    // A row still being read cannot be ticked: the press would be lost.
    let give = () => {};
    const held = new Promise<void>((resolve) => (give = resolve));
    const reads = "**/trpc/rows.read**";
    await page.route(reads, async (route) => {
      await held;
      await route.continue();
    });
    await grid.press("ControlOrMeta+End");
    await expect(box(240)).toBeDisabled();
    give();
    await box(240).click({ modifiers: ["Shift"] });
    await expect(page.getByText("239 rows selected")).toBeVisible();
    // And back: a box let go with Shift lets the others go.
    await box(236).click({ modifiers: ["Shift"] });
    await expect(page.getByText("234 rows selected")).toBeVisible();

    await page.getByRole("button", { name: "Change a field" }).click();
    const dialog = page.getByRole("dialog", {
      name: "Change a field in 234 rows",
    });
    await expect(dialog.getByLabel("Field", { exact: true })).toBeFocused();
    await dialog.getByLabel("Field", { exact: true }).selectOption("Stage");
    await expect(
      dialog.getByRole("button", { name: "Empty the field in 234 rows" }),
    ).toBeVisible();
    await dialog.getByLabel("New value").selectOption("Paid");
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Change 234 rows" }).click();
    await expect(page.getByText("234 rows changed")).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(await paid()).toBe(234);

    // One step to undo; the rows stay ticked, for another field.
    await expect(grid).toBeFocused();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => paid()).toBe(0);
    await expect(page.getByText("234 rows selected")).toBeVisible();

    // At the narrowest the grid is drawn, the bar keeps to the screen.
    await page.setViewportSize({ width: 770, height: 640 });
    for (const name of ["Deselect", "Change a field", "Duplicate", "Delete"]) {
      await expect(
        page.getByRole("button", { name, exact: true }),
      ).toBeInViewport({ ratio: 1 });
    }
    await page.setViewportSize({ width: 1280, height: 720 });

    // A row that leaves the view is no longer one of them.
    // Each word is looked for by itself, in any field, and marked where it
    // is, whatever its accents; between quotes, they are looked for together.
    const search = page.getByLabel("Search this view");
    await search.fill("dräft 24");
    await expect(grid).toHaveAttribute("aria-rowcount", "15");
    await expect(nameCell(page).locator("mark")).toHaveText("24");
    await expect(
      page.locator('[role="gridcell"][data-column="stage"] mark').first(),
    ).toHaveText("Draft");
    await search.fill('"Row 24"');
    await expect(grid).toHaveAttribute("aria-rowcount", "13");
    await expect(nameCell(page).locator("mark")).toHaveText("Row 24");
    await box(1).check();
    await box(3).click({ modifiers: ["Shift"] });
    await expect(page.getByText("3 rows selected")).toBeVisible();
    await page.getByRole("button", { name: "Change a field" }).click();
    const three = page.getByRole("dialog", {
      name: "Change a field in 3 rows",
    });
    await three.getByLabel("Field", { exact: true }).selectOption("Name");
    await three.getByLabel("New value").fill("Moved");
    await three.getByRole("button", { name: "Change 3 rows" }).click();
    await expect(page.getByText("3 rows changed")).toBeVisible();
    expect(await paid("name", "Moved")).toBe(3);
  });

  test("fits a column to what it shows, by its edge or its menu", async ({
    page,
  }) => {
    await signUpWithTable(page, "Fitted Width");
    const tableId = tableOf(page);
    for (const column of [
      {
        name: "stage",
        label: "Stage",
        fieldType: "multi_select",
        options: ["Waiting for the customer", "Sent", "Paid in full"],
      },
      { name: "amount", label: "Amount", fieldType: "number" },
    ]) {
      await call(page, "catalog.addColumn", { tableId, ...column });
    }
    const long = "A name long enough that its column cuts it before the end";
    await call(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Short", notes: "One line. ".repeat(60), amount: 7 },
        {
          name: long,
          stage: ["Waiting for the customer", "Sent", "Paid in full"],
          amount: 12,
        },
      ],
    });
    await page.reload();
    const header = (label: string) =>
      page.getByRole("columnheader").filter({ hasText: label });
    const width = (label: string) =>
      header(label).evaluate(
        (element) => element.getBoundingClientRect().width,
      );
    const cut = (name: RegExp) =>
      page
        .getByRole("gridcell", { name })
        .evaluate((cell) =>
          [cell, ...cell.querySelectorAll("*")].some(
            (part) =>
              part.scrollWidth > part.clientWidth + 1 && part.clientWidth > 0,
          ),
        );
    const edge = (label: string) => header(label).getByRole("separator");

    await expect(page.getByRole("gridcell", { name: long })).toBeVisible();
    expect(await cut(/^Name: A name long/)).toBe(true);
    await edge("Name").dblclick();
    await expect.poll(() => cut(/^Name: A name long/)).toBe(false);
    // No wider than it has to be.
    const fitted = await width("Name");
    expect(fitted).toBeLessThan(480);

    // Options side by side, and a long text held to a width of its own.
    expect(await cut(/^Stage: Waiting/)).toBe(true);
    await edge("Stage").dblclick();
    await expect.poll(() => cut(/^Stage: Waiting/)).toBe(false);
    await edge("Notes").dblclick();
    await expect.poll(() => width("Notes")).toBe(600);

    // A column wider than its figures is narrowed to its name, by its menu.
    const before = await width("Amount");
    await header("Amount").getByRole("button").click();
    await page
      .getByRole("menuitem", { name: "Fit the width to the content" })
      .click();
    await expect.poll(() => width("Amount")).toBeLessThan(before);
    await expect(
      header("Amount").getByText("Amount", { exact: true }),
    ).toHaveJSProperty(
      "scrollWidth",
      await header("Amount")
        .getByText("Amount", { exact: true })
        .evaluate((element) => element.clientWidth),
    );

    // The view keeps them.
    await page.reload();
    await expect.poll(() => width("Name")).toBe(fitted);

    // All at once, one far out of sight too, which nothing had drawn.
    for (let n = 1; n <= 12; n += 1) {
      const last = n === 12;
      await call(page, "catalog.addColumn", {
        tableId,
        name: last ? "remark" : `figure_${n}`,
        label: last ? "Remark" : `Figure ${n}`,
        fieldType: last ? "text" : "number",
      });
    }
    await call(page, "rows.insertMany", {
      tableId,
      rows: [{ name: "Noted", remark: long }],
    });
    await page.reload();
    await expect(header("Figure 1")).toHaveCount(1);
    await expect(header("Remark")).toHaveCount(0);
    const figure = await width("Figure 1");
    await header("Figure 1").getByRole("button").click();
    await page
      .getByRole("menuitem", { name: "Fit every column to its content" })
      .click();
    await expect.poll(() => width("Figure 1")).toBeLessThan(figure);
    expect(await width("Name")).toBe(fitted);
    await expect(header("Figure 1").getByRole("button")).toBeFocused();
    await page.getByRole("grid").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await expect(header("Remark")).toHaveCount(1);
    await expect.poll(() => width("Remark")).toBeGreaterThan(300);
    expect(await cut(/^Remark: A name long/)).toBe(false);
  });

  test("replaces a text in the view or the selection, shown first and undone at once", async ({
    page,
  }) => {
    await signUpWithTable(page, "Find Replace");
    const tableId = tableOf(page);
    await call(page, "rows.insertMany", {
      tableId,
      rows: Array.from({ length: 150 }, (_, index) => ({
        name: index % 3 === 0 ? `Lyon ${index}` : `Paris ${index}`,
      })),
    });
    await page.reload();
    const grid = page.getByRole("grid");
    const dialog = page.getByRole("dialog", { name: "Find and replace" });
    const names = async () => {
      const input = encodeURIComponent(
        JSON.stringify({ tableId, offset: 0, limit: 1000, timeZone: "UTC" }),
      );
      const response = await page.request.get(`/trpc/rows.read?input=${input}`);
      const body = (await response.json()) as {
        result: { data: { rows: Array<{ id: string; name: string }> } };
      };
      return body.result.data.rows;
    };
    const starting = async (word: string) =>
      (await names()).filter(({ name }) => name.startsWith(word)).length;

    // From the keyboard alone, over rows the page has not read yet.
    await nameCell(page).click();
    await page.keyboard.press("ControlOrMeta+Shift+h");
    await expect(dialog.getByLabel("Find", { exact: true })).toBeFocused();
    await page.keyboard.type("paris");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Lille");
    await page.keyboard.press("Enter");
    const write = dialog.getByRole("button", { name: "Replace in 100 cells" });
    await expect(write).toBeVisible();
    await expect(write).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("status")).toContainText("Paris 1");
    await expect(dialog.getByRole("status")).toContainText("and 97 more cells");
    expect(await accessibilityViolations(page)).toEqual([]);
    // Another word is found again before anything is written.
    await dialog.getByLabel("Match upper and lower case").check();
    await expect(write).toHaveCount(0);
    await dialog.getByRole("button", { name: "Find", exact: true }).click();
    await expect(dialog.getByText("Nothing to replace")).toBeVisible();
    await dialog.getByLabel("Match upper and lower case").uncheck();
    await dialog.getByRole("button", { name: "Find", exact: true }).click();
    expect(await starting("Lille")).toBe(0);
    await write.click();
    await expect(page.getByText("Replaced in 100 cells")).toBeVisible();
    await expect(dialog).toHaveCount(0);
    expect(await starting("Lille")).toBe(100);
    expect(await starting("Lyon")).toBe(50);
    await expect(grid).toBeFocused();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => starting("Paris")).toBe(100);

    // The cells selected, and no other.
    await nameCell(page).click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Find and replace…" }).click();
    await expect(dialog.getByLabel("Look in")).toHaveValue("selected");
    await dialog.getByLabel("Find", { exact: true }).fill("Paris");
    await dialog.getByLabel("Replace with").fill("Nice");
    await page.keyboard.press("Enter");
    const some = dialog.getByRole("button", { name: "Replace in 2 cells" });
    await expect(some).toBeVisible();

    // A value someone else wrote since it was found is not written over.
    const found = (await names()).filter(({ name }) => name === "Paris 1");
    await call(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: found[0]?.id, values: { name: "Theirs" } }],
    });
    const refused = page.waitForResponse(
      (response) =>
        response.url().includes("rows.updateMany") && !response.ok(),
    );
    await some.click();
    await refused;
    expect(await starting("Theirs")).toBe(1);
    expect(await starting("Nice")).toBe(0);
  });
});

const nameCells = (page: Page) =>
  page.locator('[role="gridcell"][data-column="name"]');

/** The id of the table whose page is open. */
const tableOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

/** Calls the server as the page's session. */
async function call(page: Page, path: string, data: unknown) {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { result: { data: { id: string } } };
}

async function addRow(
  page: Page,
  tableId: string,
  values: Record<string, unknown>,
): Promise<string> {
  const made = await call(page, "rows.insert", { tableId, values });
  return made.result.data.id;
}

/** The rows as the server holds them. */
async function readRows(page: Page, tableId: string) {
  const input = encodeURIComponent(
    JSON.stringify({ tableId, offset: 0, limit: 100, timeZone: "UTC" }),
  );
  const response = await page.request.get(`/trpc/rows.read?input=${input}`);
  expect(response.ok(), await response.text()).toBe(true);
  const body = (await response.json()) as {
    result: { data: { rows: Array<Record<string, unknown> & { id: string }> } };
  };
  return body.result.data.rows;
}

async function rowById(page: Page, tableId: string, rowId: string) {
  const row = (await readRows(page, tableId)).find((item) => item.id === rowId);
  if (!row) throw new Error("no such row");
  return row;
}

async function notesById(page: Page, tableId: string) {
  return Object.fromEntries(
    (await readRows(page, tableId)).map((row) => [row.id, row.notes ?? null]),
  );
}

/** Pastes on the active cell and waits for what it writes. */
async function pasteAndSettle(page: Page) {
  const saved = page.waitForResponse(
    (response) => response.url().includes("rows.updateMany") && response.ok(),
  );
  await page.keyboard.press("ControlOrMeta+v");
  await saved;
}

// A table's circuit is edited from its own menu (ADR 0124, 0130): it
// starts from a shipped one, is named, saved, and its row moves along it
// from the row's panel, in the words of the circuit.
test("a table takes another status circuit, and a row moves along it", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Circuit Keeper");
  const [, base = "", tableId = ""] =
    /^(.*\/b\/[^/]+)\/t\/([^/?]+)/.exec(page.url()) ?? [];

  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Status circuit" }).click();
  // The circuit is a page under the table's address.
  const editor = page.getByRole("main");
  await expect(page).toHaveURL(/\/circuit$/);
  await editor.getByLabel("Start from").selectOption("simple_review");
  await expect(editor.getByLabel("Name of state 2")).toHaveValue("In review");
  await editor
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Reviews");
  expect(await accessibilityViolations(page)).toEqual([]);
  // A name left empty is said in words, where it is: the keyboard goes there.
  const save = editor.getByRole("button", { name: "Save", exact: true });
  for (const [name, word] of [
    ["Name of state 2", "In review"],
    ["Name of step 1", "Submit"],
  ] as const) {
    const box = editor.getByLabel(name);
    await expect(box).toHaveValue(word);
    await box.fill("");
    await save.click();
    await expect(editor.getByRole("alert")).toHaveText("This cannot be empty.");
    await expect(box).toBeFocused();
    await expect(box).toHaveAttribute("aria-invalid", "true");
    await box.fill(word);
  }
  // One found without a name and then removed takes what was said with it:
  // the one that has its place now bears a name.
  const refused = async (name: string) => {
    await editor.getByLabel(name).fill("");
    await save.click();
    await expect(editor.getByLabel(name)).toHaveAttribute("aria-invalid");
  };
  const nothingSaid = async () => {
    await expect(editor.getByRole("alert")).toHaveCount(0);
    await expect(editor.locator("[aria-invalid]")).toHaveCount(0);
  };
  await refused("Name of step 1");
  await editor
    .getByRole("button", { name: /^Remove the step/ })
    .first()
    .press("Enter");
  // The button pressed is gone: the keyboard goes to what adds another.
  await expect(
    editor.getByRole("button", { name: "Add a step" }),
  ).toBeFocused();
  await expect(editor.getByLabel("Name of step 1")).not.toHaveValue("");
  await nothingSaid();
  await refused("Name of state 2");
  await editor
    .getByRole("button", { name: /^Remove the state/ })
    .nth(1)
    .click();
  await expect(
    editor.getByRole("button", { name: "Add a state" }),
  ).toBeFocused();
  await expect(editor.getByLabel("Name of state 2")).toHaveValue("Approved");
  await nothingSaid();
  await refused("Name of state 1");
  const start = editor.getByLabel("Start from");
  await start.selectOption({ label: "The circuit in place" });
  await nothingSaid();
  await start.selectOption("simple_review");
  await expect(editor.getByLabel("Name of state 2")).toHaveValue("In review");
  // Chosen from the keyboard, a state leaves it on its list.
  const from = editor.getByLabel("From", { exact: true }).first();
  for (const state of ["in_review", "draft"]) {
    await from.focus();
    await from.selectOption(state);
    await expect(from).toBeFocused();
    await expect(from).toHaveValue(state);
  }
  await editor
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Reviews");
  await save.click();
  await expect(savedHere(editor)).toBeVisible();

  await page.goto(`${base}/t/${tableId}`);
  // Pressed twice, as many do: one row is asked for, and opened.
  let asked = 0;
  page.on("request", (request) => {
    asked += request.url().split("rows.insert").length - 1;
  });
  await page.getByRole("button", { name: "Add a row and open it" }).dblclick();
  const panel = page.getByRole("complementary", { name: "Row details" });
  await expect(panel).toBeVisible();
  expect(asked).toBe(1);
  await panel.getByRole("button", { name: "More actions" }).click();
  await page
    .getByRole("menuitem", { name: "Submit the row for review" })
    .click();
  const status = panel.getByRole("region", { name: "Row status" });
  await expect(status).toContainText("In review");
  await status.getByRole("button", { name: "Approve" }).click();
  await expect(status).toContainText("Approved");
  await expect(status.getByRole("button", { name: "Approve" })).toHaveCount(0);

  // The row's state as a field (ADR 0133): each row's in the circuit's
  // words, no editor on it, and a filter that chooses among its states.
  await page.goto(`${base}/t/${tableId}`);
  const addField = page.getByRole("button", { name: "Add a field" });
  await expect(addField).toBeVisible();
  const before = await addField.boundingBox();
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  // The bar says the row is saved, and nothing moves under a click for it.
  await expect(page.getByText(/Saved at/)).toBeAttached();
  expect((await addField.boundingBox())?.y).toBe(before?.y);
  await expect(
    page.locator('[role="gridcell"][data-column="name"]'),
  ).toHaveCount(2);
  await addField.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Field name").fill("State");
  await pickFieldType(page, dialog, "Row state");
  await dialog.getByRole("button", { name: "Create field" }).click();
  await expect(dialog).toBeHidden();
  const states = page.locator('[role="gridcell"][data-column="state"]');
  await expect(states).toHaveCount(2);
  await expect(states.first()).toContainText("Approved");
  await expect(states.nth(1)).toContainText("Draft");
  await states.first().dblclick();
  await expect(page.getByRole("textbox", { name: "State" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: /Filter/ })
    .first()
    .click();
  const filters = page.getByRole("dialog");
  await filters.getByRole("button", { name: "Add a condition" }).click();
  await filters.getByLabel("Field", { exact: true }).selectOption("state");
  await expect(
    filters.getByLabel("Value", { exact: true }).locator("option"),
  ).toHaveText(["—", "Draft", "In review", "Approved"]);
  await filters.getByLabel("Value", { exact: true }).selectOption("approved");
  expect(await accessibilityViolations(page)).toEqual([]);
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(states).toHaveCount(1);
  await expect(states.first()).toContainText("Approved");
  // Said by its word under the bar too, not by its key.
  await expect(
    page.getByRole("group", { name: "Active filters" }),
  ).toContainText("State is Approved");

  // Drawn further on its page, on a phone and by the keyboard: a state, and
  // two steps out of one that is not the first.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/t/${tableId}/circuit`);
  const press = async (name: string) => {
    await editor.getByRole("button", { name, exact: true }).focus();
    await page.keyboard.press("Enter");
  };
  await press("Add a state");
  await editor.getByLabel("Name of state 4").fill("With the lawyers");
  const steps = editor.getByLabel(/^Name of step/);
  const shipped = await steps.count();
  for (const [index, name] of ["Ask the lawyers", "Send back"].entries()) {
    const place = shipped + index;
    await press("Add a step");
    await steps.nth(place).fill(name);
    await editor
      .getByLabel("From", { exact: true })
      .nth(place)
      .selectOption("In review");
    await editor
      .getByLabel("To", { exact: true })
      .nth(place)
      .selectOption(index === 0 ? "With the lawyers" : "Draft");
  }
  await press("Save");
  await expect(savedHere(editor)).toBeVisible();
  await expect(editor.getByRole("alert")).toHaveCount(0);

  // Removed while a row is in it, its rows are asked about, and still are
  // once another state is added in the same change.
  const rowId =
    (await readRows(page, tableId)).find(
      (row) => row.tableurdb_status === "draft",
    )?.id ?? "";
  for (const key of ["submit", "new_step"]) {
    await call(page, "rows.transition", { tableId, rowId, transitionKey: key });
  }
  await page.reload();
  await press("Remove the state With the lawyers");
  const going = editor.getByLabel("Rows in “With the lawyers” (1) move to");
  await expect(going).toBeVisible();
  await press("Add a state");
  await editor.getByLabel("Name of state 4").fill("Paid out");
  await expect(going).toBeVisible();
  await expect(
    editor.getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();
  await going.selectOption("Draft");
  expect(await accessibilityViolations(page)).toEqual([]);
  await press("Save");
  await expect(savedHere(editor)).toBeVisible();
  expect((await rowById(page, tableId, rowId)).tableurdb_status).toBe("draft");
  expect(blocked).toEqual([]);
});

// What the server refuses of a step is said where the step was asked, and a
// row's history names the row a link led to once the link is gone.
test("a step refused keeps what was typed, and a history names a link removed", async ({
  page,
}) => {
  await signUpWithTable(page, "Step Refused");
  const tableId = tableOf(page);
  await call(page, "catalog.addRelation", {
    tableId,
    name: "partner",
    label: "Partner",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  const state = (key: string, label: string, initial: boolean) => ({
    key,
    label,
    initial,
    writable: true,
    writableFields: null,
    delete: true,
    seal: false,
  });
  const step = (key: string, label: string, from: string, to: string) => ({
    key,
    label,
    from,
    to,
    reason: false,
    fields: [] as string[],
    signature: "none",
    fourEyes: false,
    roles: ["owner"],
    madeRoles: [],
  });
  const circuit = {
    name: "Two people",
    states: [
      state("draft", "Draft", true),
      state("review", "In review", false),
      state("approved", "Approved", false),
      state("shelved", "Shelved", false),
    ],
    steps: [
      {
        ...step("submit", "Submit", "draft", "review"),
        fields: ["notes"],
        reason: true,
      },
      {
        ...step("approve", "Approve", "review", "approved"),
        reason: true,
        fourEyes: true,
      },
      step("shelve", "Shelve", "draft", "shelved"),
    ],
  };
  await call(page, "catalog.saveCircuit", { tableId, circuit });
  const first = await addRow(page, tableId, { name: "Opening" });
  const partner = await addRow(page, tableId, { name: "Closing" });
  const link = (targetIds: string[]) =>
    call(page, "rows.setLinks", {
      tableId,
      rowId: first,
      column: "partner",
      targetIds,
    });
  await link([partner]);
  await link([]);
  await page.goto(`${page.url().split("?")[0]}?row=${first}`);
  const panel = page.getByRole("complementary", { name: "Row details" });
  const status = panel.getByRole("region", { name: "Row status" });
  await expect(panel.getByText("No. 1", { exact: true })).toBeVisible();

  // Every step out of the first state is offered, not the first alone; what
  // one wants filled is said before anything is asked or sent.
  await panel.getByRole("button", { name: "More actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Shelve" })).toBeVisible();
  await page
    .getByRole("menuitem", { name: "Submit the row for review" })
    .click();
  await expect(
    page.getByText("“Submit” needs a value in: Notes"),
  ).toBeVisible();
  await expect(status).toHaveCount(0);
  await call(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: first, values: { notes: "Checked" } }],
  });
  await expect(panel.getByText("Checked")).toBeVisible();
  await panel.getByRole("button", { name: "More actions" }).click();
  await page
    .getByRole("menuitem", { name: "Submit the row for review" })
    .click();
  // The step from the menu asks for its reason as any other does.
  const dialog = page.getByRole("dialog");
  const reason = dialog.getByRole("textbox");
  await reason.fill("Ready");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(status).toContainText("In review");
  await expect(dialog).toHaveCount(0);

  // Another person must take the next one: said in the dialog, the reason
  // still there, and nowhere else.
  const approve = status.getByRole("button", { name: "Approve" });
  await approve.click();
  await expect(dialog).toHaveAccessibleName("Approve");
  await reason.fill("Read twice");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(reason).toHaveValue("Read twice");
  const refusal = page.locator("[data-sonner-toast][data-type=error]");
  await expect(refusal).toHaveCount(1);
  // In the product's own letters, not those of the library that draws it.
  const letters = (element: Element) => getComputedStyle(element).fontFamily;
  expect(await refusal.evaluate(letters)).toBe(
    await page.locator("body").evaluate(letters),
  );
  expect(await accessibilityViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(status).toContainText("In review");

  // An owner saves the circuit while the reason is being written, then takes
  // this very step away: the row open follows it, and the words stay.
  await approve.click();
  await reason.fill("Read twice");
  const review = (label: string, steps = circuit.steps) =>
    call(page, "catalog.saveCircuit", {
      tableId,
      circuit: {
        ...circuit,
        states: circuit.states.map((one) =>
          one.key === "review" ? { ...one, label } : one,
        ),
        steps,
      },
    });
  await review("Being read");
  await expect(page.getByText("Being read", { exact: true })).toBeAttached();
  await expect(reason).toHaveValue("Read twice");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(approve).toBeFocused();
  await page.keyboard.press("Enter");
  await reason.fill("Read twice");
  await review(
    "Read by nobody",
    circuit.steps.filter(({ key }) => key !== "approve"),
  );
  await expect(page.getByText("Read by nobody")).toBeAttached();
  await expect(reason).toHaveValue("Read twice");
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(reason).toHaveValue("Read twice");
  // The circuit in place names the state its save moved the row to.
  await call(page, "catalog.saveCircuit", {
    tableId,
    circuit: {
      ...circuit,
      states: [circuit.states[0], state("aside", "Set aside", false)],
      steps: [step("return", "Return", "aside", "draft")],
    },
    remap: { review: "aside" },
  });
  await expect(
    dialog.getByText(
      "Someone moved this row on meanwhile: it is now “Set aside”.",
    ),
  ).toBeVisible();
  await expect(reason).toHaveValue("Read twice");
  await call(page, "catalog.saveCircuit", {
    tableId,
    circuit,
    remap: { aside: "review" },
  });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(status).toContainText("In review");

  await panel.getByRole("tab", { name: "History" }).click();
  const history = panel.getByRole("tabpanel", { name: "History" });
  await expect(history.getByText("Closing").first()).toBeVisible();
  await expect(history).not.toContainText("no longer linked");

  // A step that is none of the shipped ones says its two states.
  await call(page, "rows.transition", {
    tableId,
    rowId: partner,
    transitionKey: "shelve",
  });
  await page.goto(`${page.url().split("?")[0]}?row=${partner}`);
  await expect(status).toContainText("Shelved");
  await panel.getByRole("tab", { name: "History" }).click();
  await expect(history).toContainText(
    "moved the row from Draft to Shelved: Shelve",
  );

  // An owner gives the state and its step other names and adds a step out of
  // it: the row open follows, its history with it.
  await call(page, "catalog.saveCircuit", {
    tableId,
    circuit: {
      ...circuit,
      states: [
        ...circuit.states.slice(0, 3),
        state("shelved", "Put aside", false),
      ],
      steps: [
        step("submit", "Send", "draft", "review"),
        step("shelve", "Put away", "draft", "shelved"),
        step("resume", "Resume", "shelved", "draft"),
      ],
    },
  });
  await expect(status).toContainText("Put aside");
  await expect(history).toContainText(
    "moved the row from Draft to Put aside: Put away",
  );
  await status.getByRole("button", { name: "Resume" }).click();
  await expect(status).toHaveCount(0);
  await panel.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Send", exact: true }).click();
  await expect(status).toContainText("In review");
  // One of the steps the first circuit ships says as much as the others.
  await page.reload();
  await panel.getByRole("tab", { name: "History" }).click();
  await expect(history).toContainText(
    "moved the row from Draft to In review: Send",
  );
});

// A shipped name reads in the owner's language until another is typed, which
// is kept letter for letter.
test("a circuit's names are kept as they are typed, in the owner's language", async ({
  page,
}) => {
  await signUpWithTable(page, "Circuit Namer");
  const [, table = "", tableId = ""] =
    /^(.*\/t\/([^/?]+))/.exec(page.url()) ?? [];
  await call(page, "auth.setLanguage", { locale: "fr" });
  await page.goto(`${table}/circuit`);
  const main = page.getByRole("main");
  const name = (what: "de l’état" | "de l’étape", n: number) =>
    main.getByLabel(`Nom ${what} ${n}`, { exact: true });
  await expect(name("de l’état", 1)).toHaveValue("Brouillon");
  const typed = [
    ["de l’état", 2, "Submitted to QA"],
    ["de l’état", 3, "Locked by law"],
    ["de l’état", 4, "Signed by both"],
    ["de l’étape", 2, "Lock for good"],
  ] as const;
  for (const [what, n, words] of typed) {
    const box = name(what, n);
    await box.press("ControlOrMeta+a");
    await box.pressSequentially(words);
    await expect(box).toHaveValue(words);
  }
  await main.getByRole("button", { name: "Enregistrer", exact: true }).click();
  await expect(main.getByText(/^Enregistré à /)).toBeVisible();
  for (const [what, n, words] of typed) {
    await expect(name(what, n)).toHaveValue(words);
  }
  // One left as it was stays the shipped one, in each reader's language.
  const stored = await page.request.get(
    `/trpc/catalog.getCircuit?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
  );
  const words = JSON.stringify(await stored.json());
  for (const label of ["Draft", "Submit", ...typed.map(([, , said]) => said)]) {
    expect(words).toContain(`"label":"${label}"`);
  }
  await expect(name("de l’étape", 1)).toHaveValue("Soumettre");
});

test("a value typed is kept when the page is left at once", async ({
  page,
}) => {
  await signUpWithTable(page, "Quick Leaver");
  const table = page.url();
  const names = page.locator('[role="gridcell"][data-column="name"]');
  // The save went out a task later, behind the drawing of the value: an
  // address typed at once never sent it, one time in a few. Three tries.
  for (const name of ["Alpha", "Bravo", "Charlie"]) {
    const before = await names.count();
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await names.nth(before).click();
    await page.keyboard.type(name);
    await page.keyboard.press("Enter");
    await names.nth(before).getByText(name, { exact: true }).waitFor();
    await page.goto("/");
    await page.goto(table);
    await expect(names.nth(before)).toHaveText(name);
  }
  // A value still being typed has not gone: closing the tab asks first,
  // and the page stays to send it.
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.dismiss();
  });
  await names.nth(0).click();
  await page.keyboard.type("Delta");
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toEqual(["beforeunload"]);
  expect(page.isClosed()).toBe(false);
  await page.keyboard.press("Enter");
  await expect(names.nth(0)).toHaveText("Delta");
  await page.reload();
  await expect(names.nth(0)).toHaveText("Delta");

  // Behind a slow save of its row, a value waits for its turn: it is asked
  // about too, until it has gone.
  asked.length = 0;
  let answer = () => undefined as void;
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(
    "**/trpc/rows.updateMany",
    async (route) => {
      await slow;
      await route.continue();
    },
    { times: 1 },
  );
  await names.nth(0).click();
  await page.keyboard.type("Echo");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Waiting");
  await page.keyboard.press("Tab");
  const notes = page.locator('[role="gridcell"][data-column="notes"]');
  await expect(notes.nth(0)).toHaveText("Waiting");
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => asked).toEqual(["beforeunload"]);
  answer();
  await page.reload();
  await expect(names.nth(0)).toHaveText("Echo");
  await expect(notes.nth(0)).toHaveText("Waiting");
});

test("two edits of a cell lost on the way show what it held", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.51.100.112" });
  await signUpWithTable(page, "Cut Off");
  await addRow(page, tableOf(page), { name: "Kept" });
  await page.reload();
  const name = page.locator('[role="gridcell"][data-column="name"]').first();
  await expect(name).toHaveText("Kept");
  // The server out of reach for rows: both edits are held on their way,
  // then lost, and no read can say what the row holds. Lost only once the
  // second shows: lost as it is sent, the cell could be back before the
  // test looks. The second goes once the first has answered.
  const held: Route[] = [];
  await page.route("**/trpc/rows.updateMany*", (route) => {
    held.push(route);
  });
  await page.route("**/trpc/rows.get*", (route) =>
    route.abort("internetdisconnected"),
  );
  for (const value of ["One", "Two"]) {
    await name.click();
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
    await expect(name).toHaveText(value);
  }
  await expect.poll(() => held.length).toBe(1);
  await held[0]?.abort("internetdisconnected");
  await expect.poll(() => held.length).toBe(2);
  await held[1]?.abort("internetdisconnected");
  await expect(name).toHaveText("Kept");
  // What was typed is not lost with them: each notice gives it back, and
  // stays, and once the server is back the last one sends it again.
  const lost = (value: string) =>
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: `What you typed: ${value}` });
  await expect(lost("One")).toBeVisible();
  await expect(lost("Two")).toBeVisible();
  await page.unrouteAll();
  const saved = page.waitForResponse(
    (response) => response.url().includes("rows.updateMany") && response.ok(),
  );
  await lost("Two").getByRole("button", { name: "Try again" }).click();
  await saved;
  await expect(name).toHaveText("Two");
  await page.reload();
  await expect(name).toHaveText("Two");
});
