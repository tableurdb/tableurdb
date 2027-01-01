import { expect, test, type Page } from "./journey";
import {
  accessibilityViolations,
  answered,
  loseWrites,
  readIn,
  signUp,
  signUpWithTable,
  uniqueStamp,
} from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

const firstRow = (page: Page) =>
  page.locator('[role="gridcell"][data-column="name"]').first();

test("a view is set for oneself alone, then given up or saved for everyone", async ({
  page,
}) => {
  await signUpWithTable(page, "View Trier");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Chair" }, { name: "Lamp" }, { name: "Table" }],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Second",
    viewType: "grid",
  });
  await page.reload();
  const views = page.getByRole("navigation", { name: "Views" });
  await expect(firstRow(page)).toHaveText("Chair");
  // Whoever else has the view open.
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(firstRow(other)).toHaveText("Chair");

  // The tool says whom it changes the view for, and offers the reader alone.
  await page.getByRole("button", { name: "Sort", exact: true }).click();
  const tool = page.getByRole("dialog");
  await expect(
    tool.getByText("Everyone sees this view as you set it."),
  ).toBeVisible();
  await tool.getByRole("button", { name: "Set it for me alone" }).click();
  await expect(tool.getByText(/^Shown to you alone/)).toBeVisible();
  await tool.getByRole("button", { name: "Add a sort" }).click();
  await tool.getByLabel("Order").selectOption({ label: "Z → A" });
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(firstRow(page)).toHaveText("Table");
  await other.reload();
  await expect(firstRow(other)).toHaveText("Chair");

  // Theirs through the other views and back, until they give it up.
  await views.getByRole("link", { name: "Second" }).click();
  await expect(firstRow(page)).toHaveText("Chair");
  await views.getByRole("link", { name: "Grid", exact: true }).click();
  await expect(firstRow(page)).toHaveText("Table");
  const mark = page.getByRole("button", { name: "For you alone" });
  await mark.click();
  const choice = page.getByRole("dialog", { name: "For you alone" });
  await expect(choice.getByText(/leave the table/)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await choice
    .getByRole("button", { name: "Go back to the saved view" })
    .click();
  await expect(firstRow(page)).toHaveText("Chair");
  await expect(mark).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The keyboard is left on the bar, its mark gone.
  await expect(
    page.getByRole("button", { name: "Filter", exact: true }),
  ).toBeFocused();

  // A filter tried, then saved: the view is so for whoever opens it.
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await tool.getByRole("button", { name: "Set it for me alone" }).click();
  await tool.getByRole("button", { name: "Add a condition" }).click();
  await tool.getByLabel("Value").fill("Lamp");
  await tool.getByRole("button", { name: "Apply" }).click();
  await expect(firstRow(page)).toHaveText("Lamp");
  await other.reload();
  await expect(firstRow(other)).toHaveText("Chair");
  await mark.click();
  const saved = answered(page, "catalog.updateView");
  await choice.getByRole("button", { name: "Save for everyone" }).click();
  await saved;
  await expect(mark).toHaveCount(0);
  await expect(firstRow(page)).toHaveText("Lamp");
  await other.reload();
  await expect(firstRow(other)).toHaveText("Lamp");

  // On a phone the mark is a sign alone, and the bar holds in the screen.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole("button", { name: "1 filter" }).click();
  await page.getByRole("button", { name: "Set it for me alone" }).click();
  await page.keyboard.press("Escape");
  await expect(mark).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
});

/** Whether the browser would ask before it leaves the page. */
const asksToLeave = (page: Page) =>
  page.evaluate(
    () =>
      !window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );

// Drawn as if it were stored, a setting that was not saved was gone after a
// reload, with nothing on the page to say which.
test("a setting that is not saved says so until it is", async ({ page }) => {
  await signUpWithTable(page, "Nora Network");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Ash", status: "Done" }],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Board",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Board", exact: true }).click();
  const hide = page.getByLabel("Hide empty columns");
  const unsaved = page
    .getByRole("listitem")
    .filter({ hasText: "Your change to the view was not saved." });
  const again = unsaved.getByRole("button", { name: "Try again" });
  const reconnect = await loseWrites(page, /^catalog\.updateView$/);
  await hide.click();
  await expect(unsaved).toBeVisible();
  await expect(hide).toBeChecked();
  expect(await accessibilityViolations(page)).toEqual([]);
  // One notice for a view, however often it is refused, and the page asks
  // before it is left.
  const cut = page.waitForEvent("requestfailed", (request) =>
    request.url().includes("catalog.updateView"),
  );
  await again.click();
  await cut;
  await expect(unsaved).toHaveCount(1);
  await expect.poll(() => asksToLeave(page)).toBe(true);
  // Found again from another view.
  await page.getByRole("link", { name: "Grid", exact: true }).click();
  await expect(firstRow(page)).toHaveText("Ash");
  await page.getByRole("link", { name: "Board", exact: true }).click();
  await expect(hide).toBeChecked();

  await reconnect();
  const saved = answered(page, "catalog.updateView");
  await again.click();
  await saved;
  await expect(unsaved).toHaveCount(0);
  await expect.poll(() => asksToLeave(page)).toBe(false);
  await page.reload();
  await expect(hide).toBeChecked();

  // A notice is named, and closed, in the language the app is read in.
  await readIn(page, "de");
  await loseWrites(page, /^catalog\.updateView$/);
  await page.getByLabel("Leere Spalten ausblenden").click();
  const notices = page.getByRole("region", { name: /^Benachrichtigungen/ });
  const close = notices.getByRole("button", { name: "Hinweis schließen" });
  await expect(close).toBeVisible();
  await close.click();
  await expect(notices.getByRole("listitem")).toHaveCount(0);
});

// A form's texts are one setting: each change carries them all, and the one
// after a title that was not saved left it behind, its notice gone with it.
test("a form's title that was not saved goes with the next change, over what others set", async ({
  page,
}) => {
  await signUpWithTable(page, "Fay Former");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = await page.request.post("/trpc/catalog.createView", {
    data: { tableId, name: "Orders", viewType: "form" },
  });
  const viewId = ((await made.json()) as { result: { data: { id: string } } })
    .result.data.id;
  await page.reload();
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  const title = page.getByLabel("Form title");
  const about = page.getByLabel("Form description");
  const unsaved = page
    .getByRole("listitem")
    .filter({ hasText: "Your change to the view was not saved." });
  const reconnect = await loseWrites(page, /^catalog\.updateView$/);
  await title.fill("Order a cake");
  await about.focus();
  await expect(unsaved).toBeVisible();
  // Someone else names the button meanwhile.
  await send(page, "catalog.updateView", {
    viewId,
    patch: { form: { submitLabel: "Order" } },
  });
  await reconnect();
  await about.fill("Tell us which one");
  await title.focus();
  await expect(unsaved).toHaveCount(0);
  await expect.poll(() => asksToLeave(page)).toBe(false);
  await page.reload();
  await expect(title).toHaveValue("Order a cake");
  await expect(about).toHaveValue("Tell us which one");
  await expect(page.getByRole("button", { name: "Order" })).toBeVisible();
});

// The shared views they are kept to are their rule, which they do not change:
// each setting was offered as to any editor, and refused.
test("someone kept to some views sets them for themselves alone", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Olga Owner");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const baseId = /\/b\/([^/]+)/.exec(page.url())?.[1] ?? "";
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Ash", status: "To do" },
      { name: "Birch", status: "Done" },
    ],
  });
  const ids: string[] = [];
  for (const [name, viewType] of [
    ["Board", "kanban"],
    ["Rows", "grid"],
  ]) {
    const made = await page.request.post("/trpc/catalog.createView", {
      data: { tableId, name, viewType },
    });
    ids.push(
      ((await made.json()) as { result: { data: { id: string } } }).result.data
        .id,
    );
  }
  const own = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.212" },
  });
  const kept = await own.newPage();
  const email = `e2e-kept-${uniqueStamp()}@example.com`;
  await signUp(kept, {
    email,
    name: "Kim Kept",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  await send(page, "catalog.invite", { baseId, email, role: "editor" });
  await kept.goto("/");
  await kept
    .getByRole("region", { name: "Invitations" })
    .getByRole("button", { name: "Accept" })
    .click();
  await expect(kept.getByText("You joined Lab")).toBeVisible();
  const session = await kept.request.get("/trpc/session.current");
  const userId = (
    (await session.json()) as { result: { data: { id: string } } }
  ).result.data.id;
  await send(page, "catalog.splitBaseRole", { baseId, userId });
  await send(page, "catalog.setTableAcl", {
    tableId,
    userId,
    rowFilter: null,
    columns: [],
    viewIds: ids,
  });

  const refused: string[] = [];
  kept.on("response", (response) => {
    if (response.status() >= 400) refused.push(response.url());
  });
  await kept.goto(page.url());
  await kept.getByRole("link", { name: "Board", exact: true }).click();
  const column = (name: string) => kept.getByRole("region", { name });
  await expect(column("Done")).toBeVisible();
  const local = kept.getByText("Local settings", { exact: true });
  await expect(local).toBeVisible();
  await column("Done")
    .getByRole("button", { name: "Actions for the column Done" })
    .click();
  await kept.getByRole("menuitem", { name: "Hide this column" }).click();
  await expect(column("Done")).toHaveCount(0);
  await kept.getByRole("button", { name: "Sort", exact: true }).click();
  await expect(kept.getByRole("button", { name: "Add a sort" })).toBeVisible();
  await expect(
    kept.getByText("Everyone sees this view as you set it."),
  ).toHaveCount(0);
  await kept.keyboard.press("Escape");

  // What its menu would have refused is not offered; a link still is.
  await kept.getByRole("button", { name: "View actions" }).click();
  const offered = (name: string) =>
    kept.getByRole("menuitem", { name, exact: true });
  await expect(offered("Share view")).toBeEnabled();
  for (const name of ["Rename", "Delete view"]) {
    await expect(offered(name)).toBeDisabled();
  }
  for (const name of ["Move left", "Move right", "Lock view"]) {
    await expect(offered(name)).toHaveCount(0);
  }
  expect(await accessibilityViolations(kept)).toEqual([]);
  await kept.keyboard.press("Escape");

  // A view they add is their own, and keeps what they set.
  await kept.getByRole("button", { name: "New view" }).click();
  await kept.getByRole("menuitem", { name: "Kanban" }).click();
  const adding = kept.getByRole("dialog");
  await expect(adding.getByLabel("Personal view")).toHaveCount(0);
  await adding.getByLabel("Name").fill("Mine");
  await adding.getByRole("button", { name: "Create", exact: true }).click();
  await expect(kept.getByRole("link", { name: "Mine" })).toBeVisible();
  const stored = answered(kept, "catalog.updateView");
  await kept.getByLabel("Hide empty columns").check();
  await stored;
  await expect(local).toHaveCount(0);
  expect(refused).toEqual([]);

  // For everyone else the board is as it was.
  await page.reload();
  await page.getByRole("link", { name: "Board", exact: true }).click();
  await expect(page.getByRole("region", { name: "Done" })).toBeVisible();
  await own.close();
});

test("a view takes the settings of another, those left aside staying its own", async ({
  page,
}) => {
  await signUpWithTable(page, "View Taker");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Chair" }, { name: "Lamp" }, { name: "Table" }],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Reversed",
    viewType: "grid",
    config: {
      sort: [{ column: "name", direction: "desc" }],
      hiddenFields: ["notes"],
      rowHeight: "tall",
    },
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "By month",
    viewType: "calendar",
  });
  await page.reload();
  await expect(firstRow(page)).toHaveText("Chair");
  const notes = page.getByRole("columnheader", { name: "Notes" });
  await expect(notes).toBeVisible();

  await page.getByRole("button", { name: "View actions" }).click();
  await page
    .getByRole("menuitem", { name: "Take another view's settings" })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Take another view's settings",
  });
  // It opens on the first view that differs, and lists what does.
  await expect(dialog.getByLabel("View", { exact: true })).toHaveValue(/.+/);
  await expect(dialog.getByRole("checkbox")).toHaveCount(3);
  await expect(
    dialog.getByText("Everyone sees this view as you set it."),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  // One set alike has nothing to give.
  await dialog
    .getByLabel("View", { exact: true })
    .selectOption({ label: "By month" });
  await expect(dialog.getByText(/^Both views are set alike/)).toBeVisible();
  const take = dialog.getByRole("button", { name: "Apply" });
  await expect(take).toBeDisabled();
  await dialog
    .getByLabel("View", { exact: true })
    .selectOption({ label: "Reversed" });
  await dialog.getByLabel("Fields shown, and their order").click();
  const saved = answered(page, "catalog.updateView");
  await take.click();
  await saved;
  await expect(dialog).toHaveCount(0);
  await expect(firstRow(page)).toHaveText("Table");
  await expect(notes).toBeVisible();
  await page.reload();
  await expect(firstRow(page)).toHaveText("Table");

  // From the other side: a view with no sort takes this one's off.
  const views = page.getByRole("navigation", { name: "Views" });
  await views.getByRole("link", { name: "By month" }).click();
  await page.getByRole("button", { name: "View actions" }).click();
  await page.setViewportSize({ width: 320, height: 640 });
  await page
    .getByRole("menuitem", { name: "Take another view's settings" })
    .click();
  await expect(dialog.getByLabel("Order of the rows")).toBeChecked();
  // A calendar has no widths, nor rows to group.
  await expect(dialog.getByLabel("Column widths and row height")).toHaveCount(
    0,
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
