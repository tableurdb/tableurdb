import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
  type Response,
  type Route,
} from "./journey";
import {
  accessibilityViolations,
  signUpWithTable,
  watchPolicy,
  uniqueStamp,
} from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
/** Asks the API for a change, as the page's reader, and gives its answer. */
async function send<Answer = unknown>(
  page: Page,
  path: string,
  data: unknown,
): Promise<Answer> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: Answer } }).result.data;
}

const tableIdOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

const cells = (page: Page, column: string) =>
  page.locator(`[role="gridcell"][data-column="${column}"]`);

/** Picks an entry of a field's menu, in the grid's header. */
async function fieldMenu(page: Page, field: string, entry: string) {
  await page.getByRole("button", { name: `${field} field menu` }).click();
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
}

/**
 * Takes the only level of a sort or of the groups away, with the mouse or
 * from the keyboard, and leaves the tool by Escape. The keyboard goes from
 * the button that went away to what adds a level, `add`, and the key goes
 * there, as a person's does. Sent to the popover itself it needs a focus
 * given by script, taken for a screen reader's: half a second after it
 * opened, a popover then leaves the keyboard to the page for a frame, and
 * the key with it.
 */
async function takeLevelAway(
  page: Page,
  add: string,
  by: "mouse" | "keyboard" = "mouse",
): Promise<void> {
  const remove = page
    .getByRole("dialog")
    .getByRole("button", { name: /^Remove \S/ });
  if (by === "mouse") await remove.click();
  else {
    await remove.focus();
    await page.keyboard.press("Enter");
  }
  await expect(page.getByRole("button", { name: add })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
}

/** A table with an amount, and three rows not in the alphabet's order. */
async function threeRows(page: Page): Promise<void> {
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "amount",
    label: "Amount",
    fieldType: "number",
  });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Bravo", status: "To do", amount: "20" },
      { name: "Alpha", status: "Done", amount: "10" },
      { name: "Charlie", status: "To do", amount: "30" },
    ],
  });
  await expect(cells(page, "name")).toHaveText(["Bravo", "Alpha", "Charlie"]);
}

/** The id of the first row a search of the open table finds. */
async function firstRowId(page: Page, search: string): Promise<string> {
  const input = { tableId: tableIdOf(page), limit: 1, search };
  const response = await page.request.get(
    `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify(input))}`,
  );
  expect(response.ok(), await response.text()).toBe(true);
  const body = (await response.json()) as {
    result: { data: { rows: Array<{ id: string }> } };
  };
  return body.result.data.rows[0]?.id ?? "";
}

// What a field's menu does to the view and to the table: each entry, as a
// person picks it, and what stays after a reload.
test.describe("a field's menu", () => {
  test("sorts, groups, filters, hides, and freezes the view, and adds, copies, and deletes fields", async ({
    page,
    browser,
  }) => {
    test.setTimeout(240_000);
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Mona Menu");

    // An empty table says where to start, and offers to bring a file.
    await expect(page.getByText("No rows yet.")).toBeVisible();
    // The import is a page under the table's address: the browser's back
    // returns to the table.
    await page.getByRole("button", { name: "Import a file" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Import rows" }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/t\/[^/]+\/import$/);
    await page.goBack();
    await expect(page.getByText("No rows yet.")).toBeVisible();
    // A phone draws the same empty table as cards: it says how to start too.
    const wide = page.viewportSize() ?? { width: 1280, height: 720 };
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText("No rows yet.")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Import a file" }),
    ).toBeVisible();
    await page.setViewportSize(wide);
    await expect(page.getByRole("grid")).toBeVisible();

    await threeRows(page);
    const names = cells(page, "name");
    await expect(page.getByText("No rows yet.")).toHaveCount(0);

    // Every tool of the bar runs from the command palette, from the
    // keyboard alone, and a command shows its keys when it has some.
    const palette = page.getByRole("dialog", { name: "Go to…" });
    const command = async (name: string) => {
      await page.keyboard.press("Control+k");
      await palette.getByRole("combobox").fill(name);
      await expect(
        palette.getByRole("option", { name, selected: true }),
      ).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(palette).toBeHidden();
    };
    await command("Sort the rows");
    await expect(
      page.getByRole("button", { name: "Add a sort" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await command("Group the rows");
    await expect(
      page.getByRole("button", { name: "Add a level" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await command("Filter the rows");
    await expect(
      page.getByRole("button", { name: "Add a condition" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    await palette.getByRole("combobox").fill("Keyboard shortcuts");
    await expect(
      palette.getByRole("option", { name: /^Keyboard shortcuts/ }),
    ).toContainText("Ctrl/");
    // What it offers is found by the very name it is offered by.
    await palette.getByRole("combobox").fill("");
    const actions = palette
      .getByRole("group", { name: "Actions" })
      .getByRole("option");
    await expect(actions.first()).toBeVisible();
    for (const offered of await actions.allInnerTexts()) {
      const named = offered.split("\n")[0] ?? "";
      await palette.getByRole("combobox").fill(named);
      await expect(
        palette.getByRole("option", { name: named }).first(),
      ).toBeVisible();
    }
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");

    // A search that finds nothing says so, rather than how to start.
    // It is told too, as is how many it finds: the keyboard is in its field.
    await page.getByLabel("Search this view").fill("zulu");
    await expect(
      page.getByText("No row matches this view's filters or search."),
    ).toBeVisible();
    const statuses = page.getByRole("status");
    await expect(
      statuses.filter({ hasText: "No row matches this search." }),
    ).toHaveCount(1);
    await page.getByLabel("Search this view").fill("bravo");
    await expect(statuses.filter({ hasText: /^1 row$/ })).toHaveCount(1);
    await page.getByLabel("Search this view").fill("");
    await expect(statuses.filter({ hasText: /^[0-9]+ rows?$/ })).toHaveCount(0);
    await expect(names).toHaveCount(3);

    // Sorted from the menu: the order holds after a reload, a second
    // choice replaces the first, and rows no longer move by hand. The
    // network changes under that read and loses it: the rows are asked for
    // again and come, with nothing to click.
    let lost = 0;
    await page.route(
      "**/trpc/*rows.read*",
      (route) => {
        lost += 1;
        return route.abort("connectionfailed");
      },
      { times: 1 },
    );
    await fieldMenu(page, "Name", "Sort Z → A");
    await expect(names).toHaveText(["Charlie", "Bravo", "Alpha"]);
    expect(lost).toBe(1);
    const sorted = page.getByRole("button", { name: "Sorted by 1 field" });
    await expect(sorted).toBeVisible();
    await names.first().click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Copy", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Insert a row above" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(names).toHaveText(["Charlie", "Bravo", "Alpha"]);
    await fieldMenu(page, "Name", "Sort A → Z");
    await expect(names).toHaveText(["Alpha", "Bravo", "Charlie"]);
    // The rows to fill come to the top, whichever way the others go.
    const amountOfBravo = async (amount: string | null) =>
      send(page, "rows.updateMany", {
        tableId: tableIdOf(page),
        updates: [
          { rowId: await firstRowId(page, "Bravo"), values: { amount } },
        ],
      });
    await amountOfBravo(null);
    await sorted.click();
    await page
      .getByLabel("Field", { exact: true })
      .selectOption({ label: "Amount" });
    await expect(names).toHaveText(["Alpha", "Charlie", "Bravo"]);
    await page
      .getByLabel("Order", { exact: true })
      .selectOption("Z → A, empty first");
    await expect(names).toHaveText(["Bravo", "Charlie", "Alpha"]);
    expect(await accessibilityViolations(page)).toEqual([]);
    await takeLevelAway(page, "Add a sort", "keyboard");
    await expect(names).toHaveText(["Bravo", "Alpha", "Charlie"]);
    await amountOfBravo("20");

    // Grouped from the menu: a header a value, with its count; all folded
    // and opened again from a header.
    await fieldMenu(page, "Status", "Group by this field");
    const grid = page.getByRole("grid");
    const group = (label: string) =>
      grid
        .locator('[role="row"]')
        .filter({ has: page.locator("button[aria-expanded]") })
        .filter({ hasText: label });
    await expect(group("To do")).toContainText("2");
    await expect(group("Done")).toContainText("1");
    await group("To do").hover();
    await group("To do").getByRole("button", { name: "Collapse all" }).click();
    await expect(names).toHaveCount(0);
    await group("To do").hover();
    await group("To do").getByRole("button", { name: "Expand all" }).click();
    await expect(names).toHaveCount(3);
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Grouped by 1 field" }).click();
    await takeLevelAway(page, "Add a level");
    await expect(group("To do")).toHaveCount(0);

    // Hidden from the menu, and shown again from the toolbar.
    const header = (label: string) =>
      page.getByRole("columnheader", { name: new RegExp(`^${label}`) });
    await fieldMenu(page, "Notes", "Hide");
    await expect(header("Notes")).toHaveCount(0);
    await page.getByRole("button", { name: "1 hidden field" }).click();
    await page.getByRole("button", { name: "Show all" }).click();
    await page.keyboard.press("Escape");
    await expect(header("Notes")).toBeVisible();

    // Frozen up to a field, which then offers to free them all.
    await expect(header("Notes")).not.toHaveCSS("position", "sticky");
    await fieldMenu(page, "Notes", "Freeze up to here");
    await expect(header("Notes")).toHaveCSS("position", "sticky");
    await fieldMenu(page, "Notes", "Unfreeze columns");
    await expect(header("Notes")).not.toHaveCSS("position", "sticky");
    await expect(header("Name")).not.toHaveCSS("position", "sticky");

    // Filtered from the menu: the condition opens ready to fill. A row
    // added while the view asks for one value takes it, and stays in view.
    await fieldMenu(page, "Name", "Filter by this field");
    await page.getByLabel("Operator").selectOption({ label: "is" });
    await page.getByLabel("Value").fill("Alpha");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(names).toHaveText(["Alpha"]);
    await expect(page.getByRole("button", { name: "1 filter" })).toBeVisible();
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await expect(names).toHaveText(["Alpha", "Alpha"]);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(names).toHaveCount(4);

    // A condition written, then left without Apply, goes: the next
    // opening shows the filter the view applies, never the one dropped.
    const filterButton = page.getByRole("button", {
      name: "Filter",
      exact: true,
    });
    await filterButton.click();
    await page.getByRole("button", { name: "Add a condition" }).click();
    await expect(page.getByLabel("Operator")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByLabel("Operator")).toHaveCount(0);
    await filterButton.click();
    await expect(
      page.getByRole("button", { name: "Add a condition" }),
    ).toBeVisible();
    await expect(page.getByLabel("Operator")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // A condition with nothing typed filters nothing, and is not kept as a
    // filter: every row shows, and a row is added as before.
    await fieldMenu(page, "Amount", "Filter by this field");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(filterButton).toBeVisible();
    await expect(names).toHaveCount(4);
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await expect(names).toHaveCount(5);

    // What is no number is said beside it, and the filter stays open: it
    // applied, and showed every row. Another operator keeps what was typed,
    // and Enter applies it.
    await fieldMenu(page, "Amount", "Filter by this field");
    const value = page.getByRole("textbox", { name: "Value" });
    await value.fill("ten");
    await value.press("Enter");
    await expect(value).toHaveAttribute("aria-invalid", "true");
    await expect(value).toHaveAccessibleDescription(
      "“Amount” takes a number, such as 1234.5",
    );
    await value.fill("10");
    await page.getByLabel("Operator").selectOption({ label: ">" });
    await expect(value).toHaveValue("10");
    await value.press("Enter");
    await expect(value).toBeHidden();
    await expect(names).toHaveText(["Bravo", "Charlie"]);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(names).toHaveCount(5);

    // A number asked to be empty compares with nothing, and applies.
    await fieldMenu(page, "Amount", "Filter by this field");
    await page.getByLabel("Operator").selectOption({ label: "is empty" });
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(page.getByRole("button", { name: "1 filter" })).toBeVisible();
    await expect(names).toHaveCount(2);
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(names).toHaveCount(5);

    // A field added beside another lands there.
    await fieldMenu(page, "Name", "Insert right");
    const dialog = page.getByRole("dialog", { name: "New field" });
    await dialog.getByLabel("Field name").fill("Extra");
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(dialog).toBeHidden();
    await expect(header("Extra")).toHaveAttribute("aria-colindex", "3");

    // A copy of a field comes with its values.
    await fieldMenu(page, "Amount", "Duplicate field");
    await expect(header("Amount \\(copy\\)")).toBeVisible();
    await expect(cells(page, "amount_copy")).toHaveText([
      "20",
      "10",
      "30",
      "",
      "",
    ]);

    // The primary field names the row and comes first; another takes its
    // place, and gives it back.
    await fieldMenu(page, "Extra", "Set as primary field");
    await expect(header("Extra ?, Primary field")).toHaveAttribute(
      "aria-colindex",
      "2",
    );
    await fieldMenu(page, "Name", "Set as primary field");
    await expect(header("Name ?, Primary field")).toHaveAttribute(
      "aria-colindex",
      "2",
    );

    // Deleted, a field goes to the trash, and the page says so. A view
    // that filters on it shows no rows until its filter is saved without
    // it: without its condition, it would let rows through that it kept
    // out.
    await fieldMenu(page, "Amount (copy)", "Filter by this field");
    await page.getByLabel("Operator").selectOption({ label: ">" });
    await page.getByLabel("Value").fill("15");
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(names).toHaveText(["Bravo", "Charlie"]);
    await page.keyboard.press("Escape");
    await fieldMenu(page, "Amount (copy)", "Delete field");
    const deleting = page.getByRole("dialog", {
      name: "Delete the field “Amount (copy)”?",
    });
    // What stops without it is named before it goes.
    await expect(deleting).toContainText("Views and forms that use it: Grid");
    expect(await accessibilityViolations(page)).toEqual([]);
    await deleting.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByText("Field moved to the trash")).toBeVisible();
    await expect(header("Amount \\(copy\\)")).toHaveCount(0);
    const notice = page
      .getByRole("status")
      .filter({ hasText: "This view filters on a field that was deleted" });
    await expect(notice).toBeVisible();
    await expect(names).toHaveCount(0);
    await expect(
      page.getByText("No row matches this view's filters or search."),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await notice
      .getByRole("button", { name: "Save the filter without it" })
      .click();
    await expect(notice).toBeHidden();
    await expect(names).toHaveCount(5);
    await page.reload();
    await expect(header("Extra")).toBeVisible();
    await expect(header("Amount \\(copy\\)")).toHaveCount(0);

    // A menu offers what its field can do: files sort and filter a view,
    // and make no group. The entry was there, and the rows could no
    // longer be read once it was taken.
    await send(page, "catalog.addColumn", {
      tableId: tableIdOf(page),
      name: "files",
      label: "Files",
      fieldType: "attachment",
    });
    await page.reload();
    const entry = (name: string) =>
      page.getByRole("menuitem", { name, exact: true });
    await page.getByRole("button", { name: "Files field menu" }).click();
    await expect(entry("Sort A → Z")).toBeVisible();
    await expect(entry("Filter by this field")).toBeVisible();
    await expect(entry("Group by this field")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Status field menu" }).click();
    await expect(entry("Group by this field")).toBeVisible();
    await page.keyboard.press("Escape");
    // The toolbar's own list of groups leaves files out as well.
    await page.getByRole("button", { name: "Group", exact: true }).click();
    await page.getByRole("button", { name: "Add a level" }).click();
    const levels = page.getByRole("dialog").getByLabel("Field");
    await expect(levels.locator("option", { hasText: "Status" })).toHaveCount(
      1,
    );
    await expect(levels.locator("option", { hasText: "Files" })).toHaveCount(0);
    await takeLevelAway(page, "Add a level");

    // A tool left open as the bar folds closes with its button: it stays
    // closed once the settings unfold, until someone opens it.
    await page.getByRole("button", { name: "Group", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Add a level" }),
    ).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 720 });
    const settings = page.getByRole("button", { name: "View settings" });
    await settings.click();
    await expect(
      page.getByRole("button", { name: "Group", exact: true }),
    ).toHaveAttribute("aria-expanded", "false");
    await settings.click();
    await page.setViewportSize({ width: 1280, height: 720 });

    // Frozen columns leave the others room to scroll. Frozen up to its
    // last field, a table wider than its window kept every column in
    // place: the last ones, their menus and the column that adds a field
    // lay under the others, and nothing scrolled them into view.
    await page.setViewportSize({ width: 1024, height: 720 });
    // Beside the navigation, the bar keeps one line: the view's settings
    // fold behind one button.
    const lineOf = async (name: string) =>
      (await page.getByRole("button", { name, exact: true }).boundingBox())?.y;
    await expect(
      page.getByRole("button", { name: "View settings" }),
    ).toBeVisible();
    expect(await lineOf("Rules")).toBeCloseTo(
      (await lineOf("Add a row and open it")) ?? 0,
      0,
    );
    await fieldMenu(page, "Files", "Freeze up to here");
    await expect(header("Name")).toHaveCSS("position", "sticky");
    await expect(header("Files")).not.toHaveCSS("position", "sticky");
    await page.getByRole("button", { name: "Add a field" }).click();
    const added = page.getByRole("dialog", { name: "New field" });
    await expect(added).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(added).toBeHidden();
    // What takes the keyboard among the columns that scroll is brought
    // clear of those that stay: it stood under them.
    const labels = ["Name", "Extra", "Notes", "Status", "Amount", "Files"];
    const places = await Promise.all(
      labels.map((label) =>
        header(label).evaluate((node) => getComputedStyle(node).position),
      ),
    );
    const firstToScroll =
      labels[places.findIndex((place) => place !== "sticky")];
    expect(firstToScroll).toBeDefined();
    await page
      .getByRole("grid")
      .evaluate((node) => node.scrollTo({ left: node.scrollWidth }));
    const control = page.getByRole("button", {
      name: `${firstToScroll ?? ""} field menu`,
    });
    await control.focus();
    await expect
      .poll(() =>
        control.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const top = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return top === node || node.contains(top);
        }),
      )
      .toBe(true);
    // The margin as it is drawn frees the columns, whatever the view froze.
    const kept = labels[places.lastIndexOf("sticky")] ?? "";
    await fieldMenu(page, kept, "Unfreeze columns");
    await expect(header("Name")).not.toHaveCSS("position", "sticky");
    await page.setViewportSize({ width: 1280, height: 720 });

    // A look at the rules leaves the colour by field as it is: it went as
    // soon as they were opened.
    await page.getByRole("button", { name: "Colour", exact: true }).click();
    await page.getByRole("menuitem", { name: "Status", exact: true }).click();
    await page.getByRole("button", { name: "Colour", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit colour rules" }).click();
    const rules = page.getByRole("dialog", { name: "Colour rules" });
    await rules.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Colour", exact: true }).click();
    await expect(
      page.getByRole("menuitem", { name: "Status ✓" }),
    ).toBeVisible();

    // Rows coloured by rules: the first rule a row matches tints its
    // margin.
    await page.getByRole("menuitem", { name: "Edit colour rules" }).click();
    await rules.getByRole("button", { name: "Add a colour rule" }).click();
    await rules.getByLabel("Operator").selectOption({ label: "is" });
    await rules.getByLabel("Value").fill("Alpha");
    await rules
      .getByRole("radiogroup", { name: "Colour of rule 1" })
      .getByRole("radio", { name: "Green" })
      .check();
    expect(await accessibilityViolations(page)).toEqual([]);
    await rules.getByRole("button", { name: "Save" }).click();
    await expect(rules).toBeHidden();
    await expect(page.locator('[role="rowheader"].row-tint-green')).toHaveCount(
      2,
    );
    // Opened again, the dialog starts from the rules as they are: a rule
    // added then cancelled is gone. It stayed in the dialog, and a save
    // made later wrote it.
    const ruleCount = rules.getByRole("button", { name: "Delete rule" });
    await page.getByRole("button", { name: "Colour", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit colour rules" }).click();
    await expect(ruleCount).toHaveCount(1);
    await rules.getByRole("button", { name: "Add a colour rule" }).click();
    await expect(ruleCount).toHaveCount(2);
    await rules.getByRole("button", { name: "Cancel" }).click();
    await expect(rules).toBeHidden();
    await page.getByRole("button", { name: "Colour", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit colour rules" }).click();
    await expect(rules.getByLabel("Value")).toHaveValue("Alpha");
    await expect(ruleCount).toHaveCount(1);
    await rules.getByRole("button", { name: "Cancel" }).click();
    await expect(rules).toBeHidden();

    // Format rules paint a cell: a threshold in red and bold, another
    // range in orange. The row's colour band stays.
    await page.getByRole("button", { name: "Colour", exact: true }).click();
    await page.getByRole("menuitem", { name: "Format rules" }).click();
    const formats = page.getByRole("dialog", { name: "Format rules" });
    await formats.getByRole("button", { name: "Add a format rule" }).click();
    await formats.getByRole("checkbox", { name: "Amount" }).check();
    await formats
      .getByRole("checkbox", { name: "Name", exact: true })
      .uncheck();
    await formats
      .getByLabel("Field", { exact: true })
      .selectOption({ label: "Amount" });
    await formats.getByLabel("Operator", { exact: true }).selectOption("gte");
    await formats.getByLabel("Value", { exact: true }).fill("25");
    await formats
      .getByRole("radiogroup", { name: "Fill of rule 1" })
      .getByRole("radio", { name: "Red" })
      .check();
    await formats.getByRole("checkbox", { name: "Bold" }).check();
    await formats.getByRole("button", { name: "Add a format rule" }).click();
    const second = formats.locator("li").nth(1);
    await second.getByRole("checkbox", { name: "Amount" }).check();
    await second.getByRole("checkbox", { name: "Name", exact: true }).uncheck();
    await second
      .getByLabel("Field", { exact: true })
      .selectOption({ label: "Amount" });
    await second
      .getByLabel("Operator", { exact: true })
      .selectOption("is_between");
    await second.getByLabel("From", { exact: true }).fill("15");
    await second.getByLabel("To", { exact: true }).fill("24");
    await second
      .getByRole("radiogroup", { name: "Fill of rule 2" })
      .getByRole("radio", { name: "Orange" })
      .check();
    expect(await accessibilityViolations(page)).toEqual([]);
    await formats.getByRole("button", { name: "Save" }).click();
    await expect(formats).toBeHidden();
    const amounts = cells(page, "amount");
    await expect(amounts.nth(0)).toHaveAttribute("data-fill", "orange");
    await expect(amounts.nth(1)).not.toHaveAttribute("data-fill");
    await expect(amounts.nth(2)).toHaveAttribute("data-fill", "red");
    await expect(amounts.nth(2)).toHaveAttribute("data-bold", "true");
    await expect(page.locator('[role="rowheader"].row-tint-green')).toHaveCount(
      2,
    );

    // The printed sheet carries the same fill and the same weight.
    await page.evaluate(() => {
      window.print = () => {
        document.body.dataset.printed = "yes";
      };
    });
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Print the view" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-printed", "yes");
    const sheet = page.locator("[data-print-root]");
    const printed = sheet.locator('td[data-column="amount"]');
    await expect(printed.nth(2)).toHaveClass(/opt-red/);
    await expect(printed.nth(2)).toHaveClass(/font-semibold/);
    await expect(printed.nth(0)).toHaveClass(/opt-orange/);
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await expect(sheet).toHaveCount(0);

    // A public link shows the painted cells, and is never given the rules.
    await page.getByRole("button", { name: "View actions" }).click();
    await page.getByRole("menuitem", { name: "Share view" }).click();
    const sharing = page.getByRole("dialog");
    await sharing.getByRole("button", { name: "Create a link" }).click();
    const link = (await sharing.locator("code").textContent()) ?? "";
    expect(link).toMatch(/\/s\/[A-Za-z0-9_-]{32,64}$/);
    await page.keyboard.press("Escape");
    const visitorContext = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": "198.51.100.86" },
    });
    const visitor = await visitorContext.newPage();
    const told: string[] = [];
    visitor.on("response", (response) => {
      if (
        response.url().includes("share.") &&
        response.request().method() !== "OPTIONS"
      ) {
        void response.text().then((text) => told.push(text));
      }
    });
    await visitor.goto(link);
    const shown = visitor.locator('td[data-column="amount"]');
    await expect(shown.nth(2)).toHaveClass(/opt-red/);
    await expect(shown.nth(2)).toHaveClass(/font-semibold/);
    await expect(shown.nth(0)).toHaveClass(/opt-orange/);
    await expect(shown.nth(1)).not.toHaveClass(/opt-/);
    await expect.poll(() => told.join("\n")).toContain("tableurdb_format");
    expect(told.join("\n")).not.toContain('"format"');
    expect(told.join("\n")).not.toContain("gte");
    await visitorContext.close();

    // A rule on a field the view then hides goes on colouring: its colour
    // went with the field.
    await page.getByRole("button", { name: "Colour", exact: true }).click();
    await page.getByRole("menuitem", { name: "Edit colour rules" }).click();
    await rules.getByLabel("Field").selectOption({ label: "Amount" });
    await rules.getByLabel("Operator").selectOption({ label: "is not empty" });
    await rules.getByRole("button", { name: "Save" }).click();
    await expect(rules).toBeHidden();
    const tinted = page.locator('[role="rowheader"].row-tint-green');
    await expect(tinted).toHaveCount(3);
    await fieldMenu(page, "Amount", "Hide");
    await expect(header("Amount")).toHaveCount(0);
    await expect(tinted).toHaveCount(3);

    // The palette finds the base's rows too, after what it names by its
    // own text: Enter takes the table "Samples", not a row that holds the
    // word, and a row opens from its own option.
    await send(page, "rows.insertMany", {
      tableId: tableIdOf(page),
      rows: [{ name: "Samples to send" }],
    });
    await page.keyboard.press("Control+k");
    const typed = palette.getByRole("combobox");
    await typed.fill("Samples");
    const found = palette.getByRole("option", { name: /^Samples to send/ });
    await expect(found).toBeVisible();
    const chosen = palette.getByRole("option", { selected: true });
    await expect(chosen).toContainText("Lab");
    await expect(chosen).not.toContainText("to send");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(palette).toBeHidden();
    // Opened again, it starts from nothing: no row of the search before.
    await page.keyboard.press("Control+k");
    await expect(typed).toHaveValue("");
    await expect(found).toHaveCount(0);
    await typed.fill("to send");
    await found.click();
    await expect(palette).toBeHidden();
    await expect(page).toHaveURL(/[?&]row=/);
    await expect(
      page.getByRole("complementary", { name: "Row details" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("complementary", { name: "Row details" })
        .getByText("Samples to send"),
    ).toBeVisible();
    // A view of the base is one name away, as a table is: found by its
    // name, said with its table, and opened there.
    await send(page, "catalog.createView", {
      tableId: tableIdOf(page),
      name: "Deadlines",
      viewType: "kanban",
    });
    await page.keyboard.press("Control+k");
    await typed.fill("deadl");
    const view = palette.getByRole("option", { name: /^Deadlines/ });
    await expect(view).toContainText("Samples");
    await expect(view).toHaveAttribute("aria-selected", "true");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
    await expect(
      page
        .getByRole("navigation", { name: "Views" })
        .getByRole("link", { name: "Deadlines" }),
    ).toHaveAttribute("aria-current", "page");

    // From home, the same word still finds the row.
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Hello Mona Menu" }),
    ).toBeVisible();
    await page.keyboard.press("Control+k");
    await expect(typed).toBeVisible();
    await typed.fill("to send");
    await expect(found).toBeVisible();
    await found.click();
    await expect(palette).toBeHidden();
    // The address takes the view shown, and still names the row: loaded
    // again, it opens it.
    await expect(page).toHaveURL(/\/t\/[^/?]+\/[^/?]+\?row=/);
    await page.reload();
    await expect(
      page
        .getByRole("complementary", { name: "Row details" })
        .getByText("Samples to send"),
    ).toBeVisible();

    expect(blocked).toEqual([]);
  });
});

// What happens to rows on a table's page, whichever view shows them: a
// reason asked for, a summary under a field, rows ticked, copied, deleted,
// brought back, and walked through in the row's panel.
test("a field says what goes without it before it is deleted", async ({
  page,
}) => {
  await signUpWithTable(page, "Una Used");
  const tableId = tableIdOf(page);
  const asked = async () => {
    await fieldMenu(page, "Notes", "Delete field");
    return page.getByRole("dialog", { name: "Delete the field “Notes”?" });
  };
  const dialog = await asked();
  await expect(dialog).toContainText("Nothing else in the base uses it.");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await send(page, "catalog.addColumn", {
    tableId,
    name: "go",
    label: "Go",
    fieldType: "button",
    config: {
      button: {
        label: "Go",
        action: "open_url",
        url: "https://example.org/{{notes}}",
      },
    },
  });
  await send(page, "catalog.createRowTemplate", {
    tableId,
    name: "First visit",
    values: { notes: "To call" },
  });
  const state = (key: string, label: string) => ({
    key,
    label,
    initial: key === "draft",
    writable: key !== "held",
    writableFields: key === "held" ? ["notes"] : null,
    delete: true,
    seal: false,
  });
  // One step out of two states, as is usual: its name is said once.
  const hold = (from: string) => ({
    key: "hold",
    label: "Hold",
    from,
    to: "held",
    reason: false,
    fields: ["notes"],
    signature: "none",
    fourEyes: false,
    roles: ["owner"],
    madeRoles: [],
  });
  await send(page, "catalog.saveCircuit", {
    tableId,
    circuit: {
      name: "Visits",
      states: [
        state("draft", "Draft"),
        state("seen", "Seen"),
        state("held", "Held"),
      ],
      steps: [hold("draft"), hold("seen")],
    },
  });
  await page.reload();
  await asked();
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Buttons whose address it fills in, which will open without it: Go",
    "Steps that ask for its value, and will go without: Hold",
    "States in which it can still be changed: Held",
    "Row templates that fill it in: First visit",
  ]);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(dialog).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
});

test.describe("a table's rows", () => {
  test("ask for a reason, add up, go to the trash and come back, and open one after another", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Rowan Rows");
    await threeRows(page);
    const names = cells(page, "name");
    const amounts = cells(page, "amount");
    const grid = page.getByRole("grid");

    // A change to a value someone else changed meanwhile is refused. The
    // editor opens on "Charlie"; by the time its change is sent, the row
    // holds "Delta". The page says so and shows what the row holds; made
    // again on that, the change is taken.
    const charlieId = await firstRowId(page, "Charlie");
    await names.nth(2).click();
    await page.keyboard.press("F2");
    const nameEditor = page.getByRole("textbox", { name: "Name" });
    await expect(nameEditor).toHaveValue("Charlie");
    await send(page, "rows.updateMany", {
      tableId: tableIdOf(page),
      updates: [{ rowId: charlieId, values: { name: "Delta" } }],
    });
    await nameEditor.fill("Echo");
    await page.keyboard.press("Enter");
    await expect(page.getByText(/^Someone changed this value/)).toBeVisible();
    await expect(names).toHaveText(["Bravo", "Alpha", "Delta"]);
    await names.nth(2).click();
    await page.keyboard.press("F2");
    await expect(nameEditor).toHaveValue("Delta");
    await nameEditor.fill("Charlie");
    await page.keyboard.press("Enter");
    await expect(names).toHaveText(["Bravo", "Alpha", "Charlie"]);

    // A summary under a field.
    await grid.getByRole("button", { name: "Summary of Amount" }).click();
    await page.getByRole("menuitem", { name: "Sum", exact: true }).click();
    const sum = grid.getByRole("button", { name: /^Sum(?!mary)/ });
    await expect(sum).toContainText("60");

    // The row's panel walks the rows one after another, in the view's
    // order.
    await names.first().click();
    await page.keyboard.press(" ");
    const panel = page.getByRole("complementary", { name: "Row details" });
    const title = (name: string) => panel.getByRole("heading", { name });
    await expect(title("Bravo")).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Previous row" }),
    ).toBeDisabled();
    const next = panel.getByRole("button", { name: "Next row" });
    await next.press("Enter");
    await expect(title("Alpha")).toBeVisible();
    await next.press("Enter");
    await expect(title("Charlie")).toBeVisible();
    // At the last row the arrow goes no further, and keeps the keyboard:
    // Escape still closes the panel it is in.
    await expect(next).toBeDisabled();
    await expect(next).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(title("Charlie")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await names.nth(2).click();
    await page.keyboard.press(" ");
    await expect(title("Charlie")).toBeVisible();
    await panel.getByRole("button", { name: "Previous row" }).click();
    await expect(title("Alpha")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // An edit left open ends with its row, which keeps it: it went on with
    // the next row, and was saved there. A comment being written waits on
    // the row it is about.
    const comment = panel.getByRole("textbox", { name: "Comment" });
    await comment.fill("About Alpha");
    await panel.getByRole("button", { name: "Edit Amount" }).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("21");
    await panel.getByRole("button", { name: "Next row" }).click();
    await expect(title("Charlie")).toBeVisible();
    await expect(panel.getByRole("textbox", { name: "Amount" })).toHaveCount(0);
    await expect(comment).toHaveValue("");
    await panel.getByRole("button", { name: "Previous row" }).click();
    await expect(comment).toHaveValue("About Alpha");
    await comment.fill("");
    await expect(sum).toContainText("71");
    await panel.getByRole("button", { name: "Edit Amount" }).click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("10");
    await page.keyboard.press("Enter");
    await expect(sum).toContainText("60");

    // Copied from its panel, a row lands under the one it copies, the panel
    // goes to the copy and says so, and the summary counts it.
    const copied = new URL(page.url()).searchParams.get("row") ?? "";
    await panel.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Duplicate row" }).click();
    await expect(names).toHaveText(["Bravo", "Alpha", "Alpha", "Charlie"]);
    await expect(
      page.getByText("Row duplicated: this is its copy"),
    ).toBeVisible();
    await expect(page).not.toHaveURL(new RegExp(`row=${copied}`));
    await expect(page).toHaveURL(/row=[0-9a-f-]{36}/);
    await expect(sum).toContainText("70");

    // Deleted from its panel: the panel closes, and the notice brings the
    // row back.
    await panel.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete row" }).click();
    await expect(panel).toHaveCount(0);
    await expect(names).toHaveText(["Bravo", "Alpha", "Charlie"]);
    await expect(
      page.getByText("1 row deleted", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("region", { name: /^Notifications/ })
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(names).toHaveText(["Bravo", "Alpha", "Alpha", "Charlie"]);
    // The delete is taken back: the next undo is the copy's.
    await names.first().click();
    await page.keyboard.press("Control+z");
    await expect(names).toHaveText(["Bravo", "Alpha", "Charlie"]);
    await page.keyboard.press("Control+Shift+z");
    await expect(names).toHaveText(["Bravo", "Alpha", "Alpha", "Charlie"]);

    // A row's link opens the table with the row's panel.
    const charlie = await firstRowId(page, "Charlie");
    await page.goto(`${new URL(page.url()).pathname}?row=${charlie}`);
    await expect(title("Charlie")).toBeVisible();
    // Out of what the view shows, the row stays open and shows what is
    // changed in it: here, here again over that change, and elsewhere.
    const searched = page.getByLabel("Search this view");
    await searched.fill("Bravo");
    await expect(names).toHaveText(["Bravo"]);
    const amount = panel.getByRole("button", { name: "Edit Amount" });
    let changesSaved = 0;
    page.on("response", (response) => {
      if (response.url().includes("rows.updateMany") && response.ok()) {
        changesSaved += 1;
      }
    });
    for (const value of ["31", "32"]) {
      await amount.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(value);
      await page.keyboard.press("Enter");
      await expect(panel.getByText(value, { exact: true })).toBeVisible();
    }
    // Shown before they are saved: written over between the two, the second
    // would rightly be refused.
    await expect.poll(() => changesSaved).toBe(2);
    const elsewhere = (path: string, data: object) =>
      send(page, path, { tableId: tableIdOf(page), ...data });
    await elsewhere("rows.updateMany", {
      updates: [{ rowId: charlie, values: { amount: "30" } }],
    });
    await expect(panel.getByText("30", { exact: true })).toBeVisible();
    await expect(page.getByText(/^Someone changed this value/)).toHaveCount(0);
    // Deleted under someone who writes on it: the panel says so, and what
    // they typed comes back; so does the comment, once the row does.
    await comment.fill("Half a thought");
    await amount.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("33");
    await elsewhere("rows.deleteMany", { rowIds: [charlie] });
    await expect(panel.getByText(/^This row was deleted/)).toBeVisible();
    await expect(
      panel.getByText("What you typed: Half a thought"),
    ).toBeVisible();
    await expect(page.getByText("What you typed: 33")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await elsewhere("rows.restore", { rowIds: [charlie] });
    await expect(comment).toHaveValue("Half a thought");
    await expect(panel.getByText("30", { exact: true })).toBeVisible();
    await comment.fill("");
    // So does what is typed in a field when the field itself goes.
    const lot = { name: "lot", label: "Lot", fieldType: "text" };
    await elsewhere("catalog.addColumn", lot);
    await panel.getByRole("button", { name: "Edit Lot" }).click();
    await page.keyboard.type("L-7");
    await elsewhere("catalog.deleteColumn", { name: "lot" });
    await expect(page.getByText("What you typed: L-7")).toBeVisible();
    await searched.fill("");
    await expect(names).toHaveCount(4);
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
    // Closed, the address lets go of the row: asked again, it opens again.
    await expect(page).not.toHaveURL(/[?&]row=/);

    // The view sorted otherwise, then deleted, under someone who writes in
    // a cell: the grid is drawn anew each time, and the edit goes on.
    const table = new URL(page.url()).pathname;
    const made = await page.request.post("/trpc/catalog.createView", {
      data: { tableId: tableIdOf(page), name: "Shared", viewType: "grid" },
    });
    const viewId = /"id":"([0-9a-f-]{36})"/.exec(await made.text())?.[1] ?? "";
    // The rows are read as the page opens, and once more when its live link
    // does: past that second read, only the view's change has them read.
    let reads = 0;
    const settled = page.waitForResponse(
      (answer) => answer.url().includes("rows.read") && ++reads === 2,
    );
    await page.goto(
      `${/^\/b\/[^/]+\/t\/[^/]+/.exec(table)?.[0] ?? ""}/${viewId}`,
    );
    await expect(names).toHaveText(["Bravo", "Alpha", "Alpha", "Charlie"]);
    await settled;
    await names.last().dblclick();
    await page.keyboard.press("End");
    await page.keyboard.type(" the");
    const editor = page.getByRole("gridcell").getByRole("textbox");
    const sort = [{ column: "name", direction: "asc" }];
    await elsewhere("catalog.updateView", { viewId, patch: { sort } });
    await expect(names).toHaveText(["Alpha", "Alpha", "Bravo", "Charlie"]);
    await expect(editor).toHaveValue("Charlie the");
    await expect(editor).toBeFocused();
    await page.keyboard.type(" first");
    await elsewhere("catalog.deleteView", { viewId });
    await expect(names).toHaveText(["Bravo", "Alpha", "Alpha", "Charlie"]);
    await expect(editor).toHaveValue("Charlie the first");
    await page.keyboard.press("Enter");
    await expect(names.last()).toHaveText("Charlie the first");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(names.last()).toHaveText("Charlie");
    await page.goto(table);

    // A link to a row that is gone says so, rather than opening nothing.
    await page.goto(
      `${new URL(page.url()).pathname}?row=00000000-0000-4000-8000-000000000099`,
    );
    await expect(page.getByText("This row could not be opened.")).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByText("This row could not be opened.")).toHaveCount(
      0,
    );

    // Rows ticked in the margin are counted, copied, and deleted together.
    await page.getByRole("checkbox", { name: "Select row 1" }).check();
    await page.getByRole("checkbox", { name: "Select row 4" }).check();
    const ticked = page.getByText("2 rows selected");
    await expect(ticked).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    // Clicked twice in a row, they are copied once.
    await page
      .getByRole("button", { name: "Duplicate", exact: true })
      .dblclick();
    await expect(names).toHaveCount(6);
    await expect(ticked).toHaveCount(0);

    // The last change is undone, and done again, from the toolbar.
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(names).toHaveCount(4);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await expect(names).toHaveCount(6);

    // Deleted rows wait in the table's trash, and come back from it.
    await page.getByRole("checkbox", { name: "Select row 5" }).check();
    await page.getByRole("checkbox", { name: "Select row 6" }).check();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(
      page.getByText("2 rows deleted", { exact: true }),
    ).toBeVisible();
    await expect(names).toHaveCount(4);
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Row trash" }).click();
    const trash = page.getByRole("dialog", { name: "Row trash" });
    await expect(trash.getByRole("listitem")).toHaveCount(2);
    expect(await accessibilityViolations(page)).toEqual([]);
    await trash.getByRole("checkbox", { name: "Select all 2 rows" }).check();
    await expect(
      trash.getByRole("button", { name: "Restore 2 rows" }),
    ).toBeEnabled();
    await trash.getByRole("listitem").last().getByRole("checkbox").uncheck();
    await trash.getByRole("button", { name: "Restore" }).click();
    await expect(
      page.getByText("1 row restored", { exact: true }),
    ).toBeVisible();
    await expect(trash.getByRole("listitem")).toHaveCount(1);
    const closeTrash = trash
      .getByRole("button", { name: "Close" })
      .filter({ hasText: "Close" });
    await closeTrash.click();
    await expect(names).toHaveCount(5);
    // Opened again at once, it holds the row deleted in between.
    const deletedName = await names.first().innerText();
    await page.getByRole("checkbox", { name: "Select row 1" }).check();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(names).toHaveCount(4);
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Row trash" }).click();
    await expect(trash.getByRole("listitem")).toHaveCount(2);
    await expect(trash.getByRole("listitem").first()).toContainText(
      deletedName,
    );
    await trash.getByRole("listitem").first().getByRole("checkbox").check();
    await trash.getByRole("button", { name: "Restore" }).click();
    await expect(trash.getByRole("listitem")).toHaveCount(1);
    await closeTrash.click();
    await expect(names).toHaveCount(5);

    // A field that asks why: without a reason nothing changes; with one,
    // the change is written, the summary follows, and the row's history
    // keeps the reason.
    await fieldMenu(page, "Amount", "Edit field");
    const editing = page.getByRole("dialog", { name: "Edit field" });
    await editing.getByLabel("Require a reason for every change").check();
    await editing.getByRole("button", { name: "Save" }).click();
    await expect(editing).toBeHidden();
    const reason = page.getByRole("dialog", { name: "Reason for the change" });
    await amounts.first().click();
    await page.keyboard.type("25");
    await page.keyboard.press("Enter");
    await expect(reason).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await reason.getByRole("button", { name: "Cancel" }).click();
    await expect(reason).toBeHidden();
    await expect(amounts.first()).toHaveText("20");
    // What was typed is given back, to be saved with a reason after all.
    const unsaved = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "this field asks for a reason" });
    await expect(unsaved).toContainText("What you typed: 25");
    await unsaved.getByRole("button", { name: "Give a reason" }).click();
    await reason
      .getByLabel("This field needs a reason, kept in the audit trail.")
      .fill("Recount");
    const saved = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    await reason.getByRole("button", { name: "Confirm" }).click();
    await saved;
    await expect(amounts.first()).toHaveText("25");
    await names.first().click();
    await page.keyboard.press(" ");
    await panel.getByRole("tab", { name: "History" }).click();
    await expect(panel.getByText("Reason: Recount")).toBeVisible();
    // Past its table, the notice has no reason to ask for: it gives the text.
    await panel.getByRole("button", { name: "Close" }).click();
    await amounts.first().click();
    await page.keyboard.type("26");
    await page.keyboard.press("Enter");
    await reason.getByRole("button", { name: "Cancel" }).click();
    await expect(unsaved).toContainText("What you typed: 26");
    const here = page.url();
    await page.getByRole("link", { name: "TableurDB" }).click();
    await expect(page.getByRole("heading", { name: /Hello/ })).toBeVisible();
    await expect(
      unsaved.getByRole("button", { name: "Give a reason" }),
    ).toHaveCount(0);
    await unsaved.getByRole("button", { name: "Copy" }).click();
    await page.goBack();
    await expect(page).toHaveURL(here);
    await expect(amounts.first()).toHaveText("25");
    await names.first().click();
    await page.keyboard.press(" ");
    await panel.getByRole("tab", { name: "History" }).click();
    // A field's name and its colon, as the reader's language writes them.
    await expect(panel.getByText("Amount:", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Close" }).click();

    // Where a field asks why, a row that comes back says why too: from
    // the notice of its delete, from the keyboard, and from the trash.
    const why = reason.getByLabel(/needs a reason/);
    const confirm = reason.getByRole("button", { name: "Confirm" });
    const deleteSecond = async (because: string) => {
      await names.nth(1).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Delete row" }).click();
      await why.fill(because);
      await confirm.click();
      await expect(names).toHaveCount(4);
    };
    await deleteSecond("One too many");
    await page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "1 row deleted" })
      .getByRole("button", { name: "Undo" })
      .first()
      .click();
    await why.fill("Needed after all");
    await confirm.click();
    await expect(names).toHaveCount(5);

    // An undo left without its reason changes nothing, and can be asked
    // again.
    await deleteSecond("Twice now");
    await names.first().click();
    await page.keyboard.press("Control+z");
    await expect(reason).toBeVisible();
    await reason.getByRole("button", { name: "Cancel" }).click();
    await expect(reason).toBeHidden();
    await expect(names).toHaveCount(4);
    await page.keyboard.press("Control+z");
    await why.fill("Undone");
    await confirm.click();
    await expect(names).toHaveCount(5);

    await deleteSecond("Third time");
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Row trash" }).click();
    await trash.getByRole("listitem").first().getByRole("checkbox").check();
    await trash.getByRole("button", { name: "Restore" }).click();
    await why.fill("Back from the trash");
    await confirm.click();
    await expect(
      page.getByText("1 row restored", { exact: true }).last(),
    ).toBeVisible();
    await closeTrash.click();
    await expect(names).toHaveCount(5);

    expect(blocked).toEqual([]);
  });
});

// The grid's own gestures: the keys that move the selection, a range
// copied, pasted, cleared, filled down, and dragged further, a row's menu,
// the rows' height, and a field moved by its header.
test.describe("the grid", () => {
  test("is walked by keys, copies and fills ranges, and moves its rows and fields", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Greta Grid");
    const tableId = tableIdOf(page);
    await send(page, "catalog.addColumn", {
      tableId,
      name: "amount",
      label: "Amount",
      fieldType: "number",
    });
    await send(page, "catalog.addColumn", {
      tableId,
      name: "done",
      label: "Done",
      fieldType: "boolean",
    });
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "One", notes: "n1", amount: "1" },
        { name: "Two", notes: "n2", amount: "2" },
        { name: "Three", notes: "n3", amount: "30" },
        { name: "Four", notes: "n4", amount: "40" },
      ],
    });
    const grid = page.getByRole("grid");
    const names = cells(page, "name");
    const notes = cells(page, "notes");
    const amounts = cells(page, "amount");
    await expect(names).toHaveText(["One", "Two", "Three", "Four"]);
    // The rows and the fields are read apart: the last field may come after.
    await expect(cells(page, "done")).toHaveCount(4);
    const selected = grid.locator('[role="gridcell"][aria-selected="true"]');
    const saved = () =>
      page.waitForResponse(
        (response) =>
          response.url().includes("rows.updateMany") && response.ok(),
      );

    // The keys that jump: to the ends of a column and of a row, a page
    // down, and back to the first cell.
    await names.first().click();
    await page.keyboard.press("Control+ArrowDown");
    await expect(selected).toHaveAccessibleName("Name: Four");
    await page.keyboard.press("End");
    await expect(selected).toHaveAttribute("data-column", "done");
    await page.keyboard.press("Control+Home");
    await expect(selected).toHaveAccessibleName("Name: One");
    await page.keyboard.press("PageDown");
    await expect(selected).toHaveAccessibleName("Name: Four");
    await page.keyboard.press("Control+ArrowUp");
    await page.keyboard.press("Control+ArrowRight");
    await expect(selected).toHaveAttribute("data-column", "done");

    // Enter ticks a checkbox where it stands; F2 opens a text, which
    // Escape leaves as it was.
    const ticked = saved();
    await page.keyboard.press("Enter");
    await ticked;
    await expect(selected).toHaveAccessibleName("Done: ✓");
    await page.keyboard.press("Home");
    await page.keyboard.press("F2");
    const editor = page.getByRole("textbox", { name: "Name" });
    await expect(editor).toHaveValue("One");
    await page.keyboard.press("Escape");
    await expect(editor).toBeHidden();
    await expect(names.first()).toHaveText("One");

    // Shift Enter opens the row.
    await page.keyboard.press("Shift+Enter");
    const panel = page.getByRole("complementary", { name: "Row details" });
    await expect(panel.getByRole("heading", { name: "One" })).toBeVisible();
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);

    // From the cell's menu too. Closed, the panel gives the keyboard back
    // to the cell the menu was opened on: the entry went with its menu.
    await names.first().click();
    await page.keyboard.press("Shift+F10");
    await page.keyboard.type("Expand");
    await expect(
      page.getByRole("menuitem", { name: "Expand row" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(panel).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(grid).toBeFocused();
    await expect(selected).toHaveText("One");

    // A range, extended with Shift: its cells are counted and added up.
    await amounts.first().click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await expect(selected).toHaveCount(3);
    const statistics = page.getByRole("status", {
      name: "Selection statistics",
    });
    await expect(statistics).toHaveText(
      "Filled: 3 of 3 · Sum: 33 · Mean: 11 · Min: 1 · Max: 30",
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    // Its statistics go with it.
    await page.keyboard.press("Escape");
    await expect(selected).toHaveCount(1);
    await expect(statistics).toHaveCount(0);
    await amounts.first().click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await expect(selected).toHaveCount(3);

    // Copied, the range is pasted from another cell down; past the last
    // row, what is pasted adds rows.
    await page.keyboard.press("Control+c");
    await expect(page.getByText("3 cells copied")).toBeVisible();
    await notes.nth(1).click();
    await expect(selected).toHaveCount(1);
    await page.keyboard.press("Control+v");
    await expect(notes).toHaveText(["n1", "1", "2", "30"]);
    // What was pasted is the selection, once it is saved.
    await expect(selected).toHaveCount(3);
    await notes.nth(3).click();
    await expect(selected).toHaveCount(1);
    await page.keyboard.press("Control+v");
    await expect(notes).toHaveText(["n1", "1", "2", "1", "2", "30"]);
    await expect(names).toHaveCount(6);
    await expect(selected).toHaveCount(3);
    // The cell written over and the rows added are one step.
    await page.keyboard.press("Control+z");
    await expect(notes).toHaveText(["n1", "1", "2", "30"]);
    await page.keyboard.press("Control+Shift+z");
    await expect(notes).toHaveText(["n1", "1", "2", "1", "2", "30"]);

    // A text pasted on a number is left out, and said.
    await names.first().click();
    await page.keyboard.press("Control+c");
    await expect(page.getByText("1 cell copied")).toBeVisible();
    await amounts.first().click();
    await page.keyboard.press("Control+v");
    await expect(page.getByText(/1 pasted value was refused/)).toBeVisible();
    await expect(
      page.getByText(/^Row 1, “.+”: “.+” takes a number, such as /),
    ).toBeVisible();
    await expect(amounts.first()).toHaveText("1");

    // Delete empties the range, and Ctrl Z brings it back.
    await notes.nth(4).click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Delete");
    await expect(notes).toHaveText(["n1", "1", "2", "1", "", ""]);
    await page.keyboard.press("Control+z");
    await expect(notes).toHaveText(["n1", "1", "2", "1", "2", "30"]);

    // Ctrl D copies the range's first row down it.
    await notes.first().click();
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Control+d");
    await expect(notes).toHaveText(["n1", "n1", "n1", "1", "2", "30"]);

    // The range's corner, dragged down, carries its series on.
    const dragCornerTo = async (row: number) => {
      const corner = await grid.locator(".cursor-ns-resize").boundingBox();
      const last = await amounts.nth(row).boundingBox();
      if (!corner || !last) throw new Error("the range has no corner to drag");
      await page.mouse.move(
        corner.x + corner.width / 2,
        corner.y + corner.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, {
        steps: 8,
      });
      await page.mouse.up();
    };
    await amounts.first().click();
    await page.keyboard.press("Shift+ArrowDown");
    await dragCornerTo(3);
    await expect(amounts).toHaveText(["1", "2", "3", "4", "", ""]);
    // The range grows over what it filled, once that is saved.
    await expect(selected).toHaveCount(4);

    // A cell chosen while a fill is being saved stays chosen: the save,
    // held here until the cell is clicked, does not take the selection
    // back when it ends.
    let letThrough: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      letThrough = resolve;
    });
    const isUpdate = (url: URL) => url.pathname.includes("rows.updateMany");
    await page.route(isUpdate, async (route) => {
      await held;
      await route.continue();
    });
    await amounts.nth(2).click();
    await page.keyboard.press("Shift+ArrowDown");
    await dragCornerTo(5);
    await expect(amounts).toHaveText(["1", "2", "3", "4", "5", "6"]);
    await names.first().click();
    const written = saved();
    letThrough();
    await written;
    await page.unroute(isUpdate);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveAccessibleName("Name: One");

    // Ctrl A takes every cell; Escape gives the range up.
    await page.keyboard.press("Control+a");
    await expect(selected).toHaveCount(30);
    await expect(statistics).toContainText("of 30");
    await page.keyboard.press("Escape");
    await expect(selected).toHaveCount(1);

    // A row's menu: its link, a row under it, the row moved down, opened,
    // and copied.
    await names.nth(1).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy row link" }).click();
    await expect(page.getByText("Link copied")).toBeVisible();
    await names.nth(1).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Insert a row below" }).click();
    await expect(names).toHaveCount(7);
    await expect(names.nth(2)).toHaveText("");
    await names.first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Move the row down" }).click();
    await expect(names.first()).toHaveText("Two");
    await expect(names.nth(1)).toHaveText("One");
    await names.first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Expand row" }).click();
    await expect(panel.getByRole("heading", { name: "Two" })).toBeVisible();
    await panel.getByRole("button", { name: "Close" }).click();
    await names.first().click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Duplicate row", exact: true })
      .click();
    await expect(names).toHaveCount(8);
    await expect(names.nth(1)).toHaveText("Two");

    // The header's box ticks every row read, and they are let go at once.
    await page.getByRole("checkbox", { name: "Select 8 loaded rows" }).check();
    await expect(page.getByText("8 rows selected")).toBeVisible();
    await page.getByRole("button", { name: "Deselect" }).click();
    await expect(page.getByText("8 rows selected")).toHaveCount(0);

    // Taller rows, kept by the view.
    await page.getByRole("button", { name: "Row height" }).click();
    await page.getByRole("menuitem", { name: "Tall", exact: true }).click();
    await expect(names.first()).toHaveCSS("height", "88px");

    // A field dragged by its header onto another takes its place.
    const header = (label: string) =>
      page.getByRole("columnheader", { name: new RegExp(`^${label}`) });
    await expect(header("Amount")).toHaveAttribute("aria-colindex", "5");
    // The save of the fields' order, and not that of the rows' height just
    // before it: a view's saves go one after another, and the first to
    // answer after this line may still be the other.
    const stored = page.waitForResponse(
      (response) =>
        response.url().includes("catalog.updateView") &&
        (response.request().postData() ?? "").includes("fieldOrder") &&
        response.ok(),
    );
    await header("Amount").dragTo(header("Notes"));
    await expect(header("Amount")).toHaveAttribute("aria-colindex", "3");
    await expect(header("Notes")).toHaveAttribute("aria-colindex", "4");
    // The page shows a change at once and saves it behind: what is asked
    // of a reload is what was stored.
    await stored;
    await page.reload();
    await expect(header("Amount")).toHaveAttribute("aria-colindex", "3");
    await expect(names.first()).toHaveCSS("height", "88px");

    expect(blocked).toEqual([]);
  });

  test("offers the keyboard what the pointer drags: a field's place, its width, a series", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Kim Keys");
    const tableId = tableIdOf(page);
    await send(page, "catalog.addColumn", {
      tableId,
      name: "amount",
      label: "Amount",
      fieldType: "number",
    });
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "One", amount: "1" },
        { name: "Two", amount: "2" },
        { name: "Three" },
        { name: "Four" },
      ],
    });
    const amounts = cells(page, "amount");
    await expect(amounts).toHaveText(["1", "2", "", ""]);
    const grid = page.getByRole("grid");
    const headerAt = (place: number) =>
      page.locator(`[role="columnheader"][aria-colindex="${place + 2}"]`);
    const entry = (name: string) =>
      page.getByRole("menuitem", { name, exact: true });
    /** Opens the active field's menu, and picks an entry by typing it. */
    const pick = async (name: string) => {
      await page.keyboard.press("Alt+ArrowDown");
      await expect(page.getByRole("menu").locator(":focus")).toHaveCount(1);
      await page.keyboard.type(name.replace("…", ""));
      await expect(entry(name)).toBeFocused();
      await page.keyboard.press("Enter");
    };

    // The primary field stays first: its menu offers no move, and Escape
    // gives the keyboard back to the grid.
    await grid.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Alt+ArrowDown");
    await expect(page.getByRole("menu").locator(":focus")).toHaveCount(1);
    await expect(entry("Set the width…")).toBeVisible();
    await expect(entry("Move right")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(grid).toBeFocused();

    // The field beside it cannot go past it.
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Alt+ArrowDown");
    await expect(entry("Move left")).toHaveAttribute("aria-disabled", "true");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(grid).toBeFocused();

    // It moves, and the active cell moves with it.
    await pick("Move right");
    await expect(headerAt(2)).toContainText("Notes");
    await expect(headerAt(1)).toContainText("Status");
    await expect(grid).toBeFocused();
    await pick("Move left");
    await expect(headerAt(1)).toContainText("Notes");
    await expect(grid).toBeFocused();

    // At the last place, no further right.
    await page.keyboard.press("End");
    await page.keyboard.press("Alt+ArrowDown");
    await expect(entry("Move right")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await expect(grid).toBeFocused();

    // A width in figures: out of bounds it is refused and said.
    const amountHeader = headerAt(3);
    await expect(amountHeader).toContainText("Amount");
    const widthBefore = await amountHeader.evaluate(
      (element) => getComputedStyle(element).width,
    );
    await pick("Set the width…");
    const sizing = page.getByRole("dialog", { name: "Width of Amount" });
    const width = sizing.getByLabel("Width in pixels");
    await expect(width).toBeFocused();
    expect(await accessibilityViolations(page)).toEqual([]);
    for (const refused of ["59", "1201", "1e3"]) {
      await width.fill(refused);
      await page.keyboard.press("Enter");
      await expect(sizing.getByRole("alert")).toContainText("60 to 1200");
      await expect(width).toHaveAttribute("aria-invalid", "true");
    }
    await expect(amountHeader).toHaveCSS("width", widthBefore);
    await width.fill("240");
    await page.keyboard.press("Enter");
    await expect(sizing).toHaveCount(0);
    await expect(amountHeader).toHaveCSS("width", "240px");
    await expect(grid).toBeFocused();

    // A series goes on, by as many rows as there are under it and no more.
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("End");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu").locator(":focus")).toHaveCount(1);
    await page.keyboard.type("Continue");
    await expect(entry("Continue the series…")).toBeFocused();
    await page.keyboard.press("Enter");
    const series = page.getByRole("dialog", { name: "Continue the series" });
    const count = series.getByLabel("Rows to fill below");
    await expect(count).toBeFocused();
    await count.fill("3");
    await page.keyboard.press("Enter");
    await expect(series.getByRole("alert")).toContainText("1 to 2");
    await expect(amounts).toHaveText(["1", "2", "", ""]);
    await count.fill("2");
    await page.keyboard.press("Enter");
    await expect(series).toHaveCount(0);
    await expect(amounts).toHaveText(["1", "2", "3", "4"]);
    await expect(grid).toBeFocused();

    // Under the last row there is nothing to fill.
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Shift+F10");
    await expect(entry("Continue the series…")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.keyboard.press("Escape");

    expect(blocked).toEqual([]);
  });

  test("goes on with the months and the numbered names a range begins", async ({
    page,
  }) => {
    await signUpWithTable(page, "Sam Series");
    const tableId = tableIdOf(page);
    await send(page, "catalog.addColumn", {
      tableId,
      name: "due",
      label: "Due",
      fieldType: "date",
    });
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Lot 9", due: "2026-01-31" },
        { name: "Lot 10", due: "2026-02-28" },
        { name: "a" },
        { name: "b" },
      ],
    });
    const names = cells(page, "name");
    const days = cells(page, "due");
    await expect(names).toHaveText(["Lot 9", "Lot 10", "a", "b"]);
    await expect(days).toHaveText(["31/01/2026", "28/02/2026", "", ""]);

    // Both fields at once, each by its own step.
    await page.getByRole("grid").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+End");
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu").locator(":focus")).toHaveCount(1);
    await page.keyboard.type("Continue");
    await page.keyboard.press("Enter");
    const series = page.getByRole("dialog", { name: "Continue the series" });
    await series.getByLabel("Rows to fill below").fill("2");
    await page.keyboard.press("Enter");
    await expect(series).toHaveCount(0);
    await expect(names).toHaveText(["Lot 9", "Lot 10", "Lot 11", "Lot 12"]);
    const filled = ["31/01/2026", "28/02/2026", "31/03/2026", "30/04/2026"];
    await expect(days).toHaveText(filled);
    await page.reload();
    await expect(days).toHaveText(filled);
  });

  test("keeps the keyboard's menus right on a wide and long table", async ({
    page,
  }) => {
    await signUpWithTable(page, "Kit Keys");
    const tableId = tableIdOf(page);
    for (let index = 0; index < 24; index += 1) {
      await send(page, "catalog.addColumn", {
        tableId,
        name: `extra_${index}`,
        label: index < 4 ? `Après ${index}` : `Extra ${index}`,
        fieldType: "text",
      });
    }
    for (let batch = 0; batch < 3; batch += 1) {
      await send(page, "rows.insertMany", {
        tableId,
        rows: Array.from({ length: 400 }, (_, index) => ({
          name: `Row ${batch}-${index}`,
        })),
      });
    }
    const grid = page.getByRole("grid");
    const notesMenu = page.getByRole("button", { name: "Notes field menu" });
    const entry = (name: string) =>
      page.getByRole("menuitem", { name, exact: true });
    await expect(notesMenu).toBeVisible();
    await expect(cells(page, "name").first()).toHaveText("Row 0-0");

    // The list where so many fields are hidden is searched, and hides those
    // found together.
    await page.getByRole("button", { name: "Fields", exact: true }).click();
    const fields = page.getByRole("dialog");
    const box = (name: string) => fields.getByRole("checkbox", { name });
    const search = fields.getByRole("searchbox", { name: "Find a field" });
    await search.fill("apres");
    await expect(fields.getByRole("checkbox")).toHaveCount(4);
    await fields.getByRole("button", { name: "Hide those found" }).click();
    await expect(box("Après 3")).not.toBeChecked();
    await search.fill("extra 4");
    await expect(box("Extra 4")).toBeChecked();
    await search.fill("nowhere");
    await expect(fields.getByRole("status")).toHaveText(
      "No field has that in its name.",
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await search.fill("");
    await fields.getByRole("button", { name: "Show all" }).click();
    await expect(box("Après 3")).toBeChecked();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "Fields", exact: true }),
    ).toBeVisible();

    // The active cell's field has scrolled away: its menu still opens.
    await grid.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await expect(grid).toHaveAttribute("aria-activedescendant", /.+/);
    await grid.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await expect(notesMenu).toHaveCount(0);
    await page.keyboard.press("Alt+ArrowDown");
    await expect(page.getByRole("menu").locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(grid).toBeFocused();

    // A dialog opened from that menu does not leave the next menu, opened
    // by the pointer, sending the keyboard to the grid when it closes.
    await page.keyboard.press("Alt+ArrowDown");
    await expect(entry("Edit field")).toBeVisible();
    await page.keyboard.type("Edit");
    await expect(entry("Edit field")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await notesMenu.click();
    await expect(entry("Edit field")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    await expect(notesMenu).toBeFocused();

    // A series reaches a thousand rows at most, however many lie below.
    await grid.focus();
    await page.keyboard.press("Shift+F10");
    await page.keyboard.type("Continue");
    await expect(entry("Continue the series…")).toBeFocused();
    await page.keyboard.press("Enter");
    const series = page.getByRole("dialog", { name: "Continue the series" });
    const count = series.getByLabel("Rows to fill below");
    await count.fill("1001");
    await page.keyboard.press("Enter");
    await expect(series.getByRole("alert")).toContainText("1 to 1000");
    await page.keyboard.press("Escape");
    await expect(series).toHaveCount(0);
  });
});

/** What each read of rows asked, as the page sent it. */
function rowReads(page: Page): Array<{ viewId?: string }> {
  const reads: Array<{ viewId?: string }> = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/trpc/")) return;
    const input = JSON.parse(url.searchParams.get("input") ?? "{}") as Record<
      string,
      { viewId?: string }
    >;
    const calls = url.pathname.slice("/trpc/".length).split(",");
    for (const [index, call] of calls.entries()) {
      if (call !== "rows.read") continue;
      reads.push(
        url.searchParams.has("batch") ? (input[String(index)] ?? {}) : input,
      );
    }
  });
  return reads;
}

/**
 * Whether `shown` comes true while the page's clock, stopped, is run
 * 100 ms at most. Calls go out on a timer of 0 ms and the grid measures
 * on a frame, so the clock runs a few milliseconds at a time; the
 * server's answers get real time, which is not the page's.
 */
async function inStillTime(
  page: Page,
  shown: () => Promise<boolean>,
): Promise<boolean> {
  for (let ran = 0; ran < 100; ran += 5) {
    await page.clock.runFor(5);
    for (let tries = 0; tries < 10; tries += 1) {
      if (await shown()) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return false;
}

/** The app's script files a first visit of `address` asks for. */
async function scriptsAsked(
  context: BrowserContext,
  address: string,
  shown: (visitor: Page) => Locator,
): Promise<string[]> {
  const visitor = await context.newPage();
  const asked: string[] = [];
  visitor.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (/^\/assets\/[^/]+\.js$/.test(pathname)) asked.push(pathname);
  });
  await visitor.goto(address);
  await expect(shown(visitor)).toBeVisible();
  await context.close();
  return asked;
}

// A page's code loads with its route, and its rows are read once its view
// is known. React holds back what follows a wait with a timer of up to
// 300 ms, however soon what was waited for came, and the router shows its
// own wait after 150 ms: with the page's clock stopped, then run 100 ms at
// most, neither timer ends. A page drawn meanwhile showed no wait. Code
// that failed to load is asked for again at the next visit. A browser
// asks the server for six files at a time, each round a round trip: a
// first visit asks for few, and for its code and who asks while its
// words are on their way.
test.describe("a table's page", () => {
  // An upgrade takes the server away for some tens of seconds, and the
  // browser, whose network is there, says nothing of it.
  test("keeps the app when it is opened while the server is away, and opens once it is back", async ({
    page,
    browser,
  }) => {
    await signUpWithTable(page, "Wade Waiting");
    await threeRows(page);
    const [, baseId = ""] = /\/b\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
    // In a browser that never had the table's code.
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { "x-forwarded-for": "198.51.100.90" },
      storageState: await page.context().storageState(),
    });
    const other = await context.newPage();
    const loads: string[] = [];
    other.on("request", (request) => {
      if (request.isNavigationRequest()) loads.push(request.url());
    });
    await other.goto(`/b/${baseId}`);
    const bases = other.getByRole("navigation", { name: "Bases" });
    const table = bases.getByRole("link", { name: "Samples" });
    const home = bases.getByRole("link", { name: "Lab", exact: true });
    await expect(table).toBeVisible();
    await other.waitForLoadState("networkidle");
    const away = "**/*";
    await other.route(away, (route) => route.abort("connectionrefused"));

    await table.click();
    const said = other.getByRole("alert");
    await expect(said).toContainText("The server does not answer");
    await expect(table).toBeVisible();
    expect(await accessibilityViolations(other)).toEqual([]);
    await other.getByRole("button", { name: "Try again" }).click();
    await expect(said).toBeVisible();

    // Someone who went elsewhere meanwhile is left where they are.
    await home.click();
    await expect(other).toHaveURL(new RegExp(`/b/${baseId}$`));
    await expect(said).toBeHidden();
    await table.click();
    await expect(said).toBeVisible();
    expect(loads).toHaveLength(1);

    await other.unroute(away);
    await expect(cells(other, "name").first()).toHaveText("Bravo");
    expect(loads).toHaveLength(2);
    await context.close();
  });

  test("is drawn with no wait shown, reads its rows once it knows its view, comes back after its code was lost, and asks for few files, its code and who asks beside its words", async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    await signUpWithTable(page, "Paige Pace");
    await threeRows(page);
    const table = page.url();
    const [, baseId] = /\/b\/([0-9a-f-]{36})/.exec(table) ?? [];
    const reads = rowReads(page);
    const first = cells(page, "name").first();

    // From the base's page, whose document has not run the table's code.
    await page.clock.install();
    await page.goto(`/b/${baseId ?? ""}`);
    const link = page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Samples" });
    await expect(link).toBeVisible();
    await page.clock.pauseAt(Date.now() + 60_000);
    await link.click();
    expect(await inStillTime(page, () => first.isVisible())).toBe(true);
    await expect(first).toHaveText("Bravo");

    // At the table's own address, the clock stopped from the start.
    await page.goto(table);
    expect(await inStillTime(page, () => first.isVisible())).toBe(true);
    await page.clock.resume();

    // The table's code lost on the way, the base's page drawn: the page
    // reloads once for it, then says so beside the navigation. In a
    // browser that never had that code: one that has it may give it back
    // from its own memory, with no request for a route to refuse.
    const fresh = {
      ignoreHTTPSErrors: true,
      extraHTTPHeaders: { "x-forwarded-for": "198.51.100.89" },
    };
    const without = await browser.newContext({
      ...fresh,
      storageState: await page.context().storageState(),
    });
    const other = await without.newPage();
    const readsThere = rowReads(other);
    const firstThere = cells(other, "name").first();
    const had = new Set<string>();
    const keep = (response: Response) => had.add(response.url());
    other.on("response", keep);
    await other.goto(`/b/${baseId ?? ""}`);
    const linkThere = other
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Samples" });
    await expect(linkThere).toBeVisible();
    await other.waitForLoadState("networkidle");
    other.off("response", keep);
    await other.route("**/assets/*.js", (route) =>
      had.has(route.request().url()) ? route.continue() : route.abort(),
    );
    await linkThere.click();
    await expect(other.getByRole("alert")).toContainText(
      "This page stopped working",
    );
    await expect(linkThere).toBeVisible();
    expect(await firstThere.count()).toBe(0);

    // Once the code can be had, the next visit asks for it again.
    await other.unroute("**/assets/*.js");
    await other
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Lab", exact: true })
      .click();
    await expect(other).toHaveURL(new RegExp(`/b/${baseId ?? ""}$`));
    await linkThere.click();
    await expect(firstThere).toHaveText("Bravo");
    await without.close();

    // Each visit read the rows, and never before their view was known.
    const visits = [...reads, ...readsThere];
    expect(visits.length).toBeGreaterThanOrEqual(3);
    expect(visits.filter((read) => !read.viewId)).toEqual([]);

    // A first visit, nothing in the browser's cache: the sign-in page's
    // scripts come in one round of six, a table's in five at most.
    const signIn = await scriptsAsked(
      await browser.newContext(fresh),
      new URL("/login", table).href,
      (visitor) => visitor.getByLabel("Email"),
    );
    expect(signIn.length, signIn.join(" ")).toBeLessThanOrEqual(6);
    const opened = await scriptsAsked(
      await browser.newContext({
        ...fresh,
        storageState: await page.context().storageState(),
      }),
      table,
      (visitor) => cells(visitor, "name").first(),
    );
    expect(opened.length, opened.join(" ")).toBeLessThanOrEqual(30);

    // Its words held on their way, a first visit asks meanwhile for what
    // comes after them: who asks, with what is shared with them and the
    // table's first reads in the same answer, and its routes' code.
    const early = await browser.newContext({
      ...fresh,
      storageState: await page.context().storageState(),
    });
    const visitor = await early.newPage();
    const words: Route[] = [];
    await visitor.route("**/assets/messages-*.js", (route) => {
      words.push(route);
    });
    const asked: string[] = [];
    visitor.on("request", (request) =>
      asked.push(new URL(request.url()).pathname),
    );
    const scripts = (paths: string[]) =>
      paths.filter((path) => /^\/assets\/[^/]+\.js$/.test(path));
    await visitor.goto(table, { waitUntil: "commit" });
    await expect.poll(() => words.length).toBe(1);
    await expect
      .poll(() => asked.some((path) => path.includes("firstPage.read")))
      .toBe(true);
    // More scripts than the sign-in page's: the document's, and its words.
    await expect
      .poll(() => scripts(asked).length)
      .toBeGreaterThan(signIn.length);
    // Its words were asked for before any of that code: they are all a
    // waiting page needs to say that it waits.
    expect(
      scripts(asked)
        .slice(0, signIn.length)
        .some((path) => path.includes("/messages-")),
    ).toBe(true);
    // Who asks left before the code too, some twenty files that the
    // browser sends six at a time: behind them, its answer came last.
    const session = asked.findIndex((path) => path.includes("firstPage.read"));
    expect(session).toBeGreaterThan(-1);
    expect(scripts(asked.slice(0, session)).length).toBeLessThanOrEqual(
      signIn.length,
    );
    expect(await cells(visitor, "name").count()).toBe(0);
    for (const route of words) await route.continue();
    await expect(cells(visitor, "name").first()).toHaveText("Bravo");
    // That one answer held who asks, their bases, the table's views, its
    // circuit, and its base's people and dashboards: the page, drawn to
    // its first row, asked for none of them again. Each was a round trip
    // of its own, one waiting for the other.
    const calls = asked
      .filter((path) => path.startsWith("/trpc/"))
      .flatMap((path) => decodeURIComponent(path.slice(6)).split(","));
    expect(calls.filter((call) => call === "firstPage.read")).toHaveLength(1);
    expect(
      calls.filter((call) =>
        [
          "session.current",
          "catalog.list",
          "catalog.workspaces",
          "catalog.views",
          "catalog.collaborators",
          "catalog.getCircuit",
          "dashboards.list",
        ].includes(call),
      ),
    ).toEqual([]);
    expect(calls).toContain("rows.read");
    await early.close();
  });
});

test("an automation keeps its actions, says what they lack, and tells its author that it failed", async ({
  page,
}) => {
  await signUpWithTable(page, "Flow Author");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "amount",
    label: "Amount",
    fieldType: "number",
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "papers",
    label: "Papers",
    fieldType: "attachment",
  });
  await page.reload();
  await page.getByRole("grid").waitFor();
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Copy the name");
  await main.getByRole("button", { name: "Save" }).waitFor();

  // A trigger without a row: the action stays, and says what it lacks.
  const trigger = main.getByLabel("When");
  const action = main.getByLabel("Action", { exact: true });
  const started = await trigger.inputValue();
  const lacks = main.getByText(/This action needs a row/);
  await expect(action).toHaveValue("update_record");
  await trigger.selectOption("webhook");
  await expect(lacks).toBeVisible();
  await expect(action).toHaveValue("update_record");
  expect(await accessibilityViolations(page)).toEqual([]);
  await trigger.selectOption(started);
  await expect(lacks).toBeHidden();

  // A name that nothing gives is refused, and named.
  await trigger.selectOption("row_created");
  await action.selectOption("send_email");
  await main.getByLabel("Recipients", { exact: true }).fill("ada@example.com");
  await main.getByLabel("Copy to", { exact: true }).fill("bo@example.com");
  await main.getByLabel("Replies go to", { exact: true }).fill("sales");
  await main.getByLabel("Subject", { exact: true }).fill("{{Full name}}");
  await main.getByRole("button", { name: "Save" }).click();
  // Nor is what answers cannot go to.
  const unreachable = main.getByText("Give one email address, or a field");
  await expect(unreachable).toBeVisible();
  await main
    .getByLabel("Replies go to", { exact: true })
    .fill("sales@example.com");
  await expect(unreachable).toBeHidden();
  // The files it carries are a row's: without one, it says so, and lets go.
  const papers = main
    .getByRole("group", { name: "Attach the files the row holds in" })
    .getByRole("checkbox", { name: "Papers" });
  await papers.check();
  await expect(lacks).toBeHidden();
  await trigger.selectOption("webhook");
  await expect(lacks).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await papers.click();
  await expect(lacks).toBeHidden();
  await expect(papers).toHaveCount(0);
  await trigger.selectOption("row_created");
  await papers.check();
  await main.getByRole("button", { name: "Save" }).click();
  await expect(
    main.getByText(/A text puts in \{\{Full name\}\}, which nothing gives/),
  ).toBeVisible();

  // One that fails, and the bell that opens it.
  await send(page, "automations.create", {
    tableId,
    name: "Name as a number",
    enabled: true,
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { amount: "{{name}}" } }],
    secrets: [],
  });
  await send(page, "rows.insert", { tableId, values: { name: "Bravo" } });
  await page
    .getByRole("button", { name: /^Notifications, \d+ unread$/ })
    .click({ timeout: 30_000 });
  await page
    .getByText(/Name as a number failed in .+: Invalid value.*amount/)
    .click();
  await page.getByRole("button", { name: "Leave" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await expect(main.getByRole("textbox", { name: "Name" })).toHaveValue(
    "Name as a number",
  );
  await main.getByRole("link", { name: "Runs" }).click();
  const steps = main.getByRole("list", { name: "Steps of this run" });
  await expect(steps.getByText(/Update the row/)).toBeVisible();
  await expect(steps.getByText(/Failed/)).toBeVisible();
  await expect(steps.getByText(/Invalid value.*amount/)).toBeVisible();
  // On which row, and the list says it too, before anything is opened.
  await expect(main.getByRole("link", { name: "Bravo" })).toBeVisible();
  await expect(main.getByText(/^Failed \d/)).toBeVisible();
});

test("a run that failed is started again, once what stopped it is put right", async ({
  page,
}) => {
  await signUpWithTable(page, "Rae Rerun");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "amount",
    label: "Amount",
    fieldType: "number",
  });
  const { id } = await send<{ id: string }>(page, "automations.create", {
    tableId,
    name: "Name as a number",
    enabled: true,
    trigger: { type: "row_created" },
    actions: [
      { type: "update_record", values: { notes: "seen" } },
      { type: "update_record", values: { amount: "{{name}}" } },
    ],
    secrets: [],
  });
  const row = await send<{ id: string }>(page, "rows.insert", {
    tableId,
    values: { name: "Bravo" },
  });
  const table = /^.*\/t\/[0-9a-f-]{36}/.exec(page.url())?.[0] ?? "";
  const main = page.getByRole("main");
  const again = main.getByRole("button", { name: /^Run again/ });
  await expect(async () => {
    await page.goto(`${table}/automations/${id}?runs=true`);
    await expect(again).toBeVisible({ timeout: 2_000 });
  }).toPass();

  // As it is, it fails again: said above the runs, and one more among them.
  await again.click();
  const asked = page.getByRole("dialog", { name: "Run it again?" });
  await expect(asked.getByRole("listitem")).toHaveText(["1. Update the row"]);
  expect(await accessibilityViolations(page)).toEqual([]);
  await asked.getByRole("button", { name: "Run again" }).click();
  await expect(asked).toBeHidden();
  await expect(main.getByRole("alert")).toHaveText(/^Failed: Invalid value/);
  await expect(again).toHaveCount(2);

  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: row.id, values: { name: "12" } }],
  });
  await again.first().click();
  await asked.getByRole("button", { name: "Run again" }).click();
  await expect(page.getByText("The automation ran")).toBeVisible();
  await expect(main.getByRole("alert")).toHaveCount(0);
  await expect(main.getByRole("row", { name: /Run by hand/ })).toHaveCount(2);
  await expect(again).toHaveCount(2);
});

test("an automation keeps a call's headers and a secret's name", async ({
  page,
}) => {
  await signUpWithTable(page, "Call Author");
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Call the desk");
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Call a URL" });
  await main
    .getByLabel("URL", { exact: true })
    .fill("https://example.org/hook");
  // A call that only reads sends nothing; another may send a form.
  const method = main.getByLabel("HTTP method");
  const body = main.getByLabel("Request body", { exact: true });
  await expect(method).toHaveValue("POST");
  await method.selectOption("GET");
  await expect(body).toHaveCount(0);
  await method.selectOption("PUT");
  await body.fill("name={{name}}");
  await main.getByRole("checkbox", { name: /Send as a form/ }).check();
  await main.getByRole("button", { name: "Add a header" }).click();
  await main.getByLabel("HTTP header").fill("Authorization");
  await main
    .getByLabel("Header value", { exact: true })
    .fill("Bearer {{secret.TOKEN}}");
  await main.getByRole("button", { name: "Add a secret" }).click();
  await main.getByLabel("Secret name").fill("TOKEN");
  await main.getByLabel("Host the secret is sent to").fill("example.org");
  await main.getByLabel("Secret value").fill("never-shown");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await expect(method).toHaveValue("PUT");
  await expect(body).toHaveValue("name={{name}}");
  await expect(
    main.getByRole("checkbox", { name: /Send as a form/ }),
  ).toBeChecked();
  await expect(main.getByLabel("HTTP header")).toHaveValue("Authorization");
  await expect(main.getByLabel("Header value", { exact: true })).toHaveValue(
    "Bearer {{secret.TOKEN}}",
  );
  await expect(main.getByLabel("Secret name")).toHaveValue("TOKEN");
  await expect(main.getByLabel("Secret value")).toHaveValue("");
  await expect(main.getByText("never-shown")).toHaveCount(0);

  // A copy of it starts with the same call, under a name of its own, and
  // without the value of its secret; it stays off until it is switched on.
  await main
    .getByRole("button", { name: "Duplicate: Call the desk", exact: true })
    .click();
  await expect(
    main.getByRole("heading", { name: "Copy of Call the desk" }),
  ).toBeVisible();
  await expect(
    main.getByRole("textbox", { name: "Name", exact: true }),
  ).toHaveValue("Call the desk (copy)");
  await expect(main.getByLabel("Header value", { exact: true })).toHaveValue(
    "Bearer {{secret.TOKEN}}",
  );
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByLabel("Secret value")).toBeFocused();
  await main.getByLabel("Secret value").fill("typed-again");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await expect(
    main.getByRole("checkbox", { name: "Active: Call the desk (copy)" }),
  ).not.toBeChecked();
  await expect(
    main.getByRole("checkbox", { name: "Active: Call the desk", exact: true }),
  ).toBeChecked();
});

test("a trial says what the automation on screen would write, and leaves the grid as it is", async ({
  page,
}) => {
  await signUpWithTable(page, "Trial Author");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "amount",
    label: "Amount",
    fieldType: "number",
  });
  await send(page, "rows.insert", {
    tableId,
    values: { name: "Bravo", amount: 3 },
  });
  await send(page, "automations.create", {
    tableId,
    name: "Raise the amount",
    enabled: false,
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { amount: "99" } }],
    secrets: [],
  });
  await page.reload();
  await page.getByRole("grid").waitFor();
  const main = page.getByRole("main");
  await expect(cells(page, "amount")).toHaveText("3");
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  await main.getByRole("link", { name: "Raise the amount" }).click();
  // What is tried is what is on screen, not what was saved.
  await main.getByLabel("Value", { exact: true }).fill("98");
  await main.getByRole("button", { name: "Try", exact: true }).click();
  const trial = main.getByRole("region", { name: "Trial" });
  await expect(
    trial.getByRole("heading", {
      name: "Trial: nothing was written or sent",
    }),
  ).toBeVisible();
  await expect(trial.getByRole("link", { name: "Bravo" })).toBeVisible();
  await expect(trial.getByRole("listitem")).toContainText([
    /^1\. Update the row.*Amount.*98/,
  ]);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples" })
    .click();
  await page.getByRole("button", { name: "Leave" }).click();
  await page.getByRole("grid").waitFor();
  await expect(cells(page, "amount")).toHaveText("3");
});

test("an automation tells whoever its row names, where a row starts it", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Row Teller");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "owner",
    label: "Owner",
    fieldType: "user",
  });
  await page.reload();
  await page.getByRole("grid").waitFor();
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Tell the owner");
  const trigger = main.getByLabel("When");
  await trigger.selectOption("row_created");
  await main.getByLabel("Action", { exact: true }).selectOption("notify");
  await main.getByLabel("Message", { exact: true }).fill("{{name}} is yours");

  // Nobody to tell yet: a field of the row is enough.
  const nobody = main.getByText("Choose at least one person to notify.");
  const named = main.getByRole("group", {
    name: "And whoever the row names in",
  });
  const owner = named.getByRole("checkbox", { name: "Owner" });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(nobody).toBeVisible();
  await owner.check();
  await expect(nobody).toBeHidden();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Where no row starts the run, the field stays to be taken out, and the
  // action says what it lacks.
  const lacks = main.getByText(/This action needs a row/);
  await trigger.selectOption("webhook");
  await expect(lacks).toBeVisible();
  await expect(owner).toBeChecked();
  // Taken out, it leaves the page with its group: a click, not an uncheck,
  // which would wait for the box to say it is empty.
  await owner.click();
  await expect(lacks).toBeHidden();
  await expect(named).toBeHidden();
  await trigger.selectOption("row_created");
  await owner.check();
  const refused: string[] = [];
  page.on("response", (response) => {
    if (response.status() >= 400) refused.push(response.url());
  });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  expect(refused).toEqual([]);

  // A row that names its author tells them, in the automation's words.
  const session = await page.request.get("/trpc/session.current");
  const { id } = (
    (await session.json()) as { result: { data: { id: string } } }
  ).result.data;
  await send(page, "rows.insert", {
    tableId,
    values: { name: "Bravo", owner: [id] },
  });
  await page
    .getByRole("button", { name: /^Notifications, \d+ unread$/ })
    .click({ timeout: 30_000 });
  const told = page.getByText(/Bravo is yours/);
  await expect(told).toBeVisible();

  // A network brings the app's files in any order. Whichever runs first,
  // what one draws is there for the others: a page whose own code came
  // before the shell's lost the icons of this list, and ended with it. In
  // a browser that never had these files: one that has them may give them
  // back from its own memory, with no request to hold.
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    storageState: await page.context().storageState(),
  });
  const fresh = await context.newPage();
  let held = 0;
  await fresh.route(/\/assets\/app-shell-[^/]+\.js$/, async (route) => {
    held += 1;
    // Long enough for every other file to have come, and run.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  const base = /^\/b\/[^/]+/.exec(new URL(page.url()).pathname)?.[0] ?? "";
  await fresh.goto(`${base}/settings`);
  await fresh.getByRole("button", { name: /^Notifications/ }).click();
  await expect(fresh.getByText(/Bravo is yours/)).toBeVisible();
  expect(held).toBe(1);
  await context.close();

  // A burst hides it under the latest thirty: the list reads back to it,
  // the keyboard going on from where it was.
  await page.keyboard.press("Escape");
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 35 }, (_, index) => ({
      name: `Burst ${String(index)}`,
      owner: [id],
    })),
  });
  await page
    .getByRole("button", { name: "Notifications, 36 unread" })
    .click({ timeout: 60_000 });
  const listed = page.getByRole("dialog").getByRole("listitem");
  const earlier = page.getByRole("button", { name: "Show earlier" });
  await expect(told).toBeHidden();
  await earlier.press("Enter");
  await expect(told).toBeVisible();
  await expect(listed).toHaveCount(36);
  await expect(listed.nth(30).getByRole("button")).toBeFocused();
  await expect(earlier).toBeHidden();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Closed, it starts again from the latest; read, one is no longer unread.
  await told.click();
  const bell = page.getByRole("button", { name: "Notifications, 35 unread" });
  await bell.click();
  await expect(earlier).toBeVisible();
  await expect(told).toBeHidden();
  await page.getByRole("checkbox", { name: "Unread only" }).check();
  await earlier.click();
  await expect(listed).toHaveCount(35);
  await expect(told).toBeHidden();
});

test("a new row starts from a template, written by hand or made from a row", async ({
  page,
}) => {
  await signUpWithTable(page, "Row Templates");
  await threeRows(page);
  const dialog = page.getByRole("dialog");
  const menu = page.getByRole("button", { name: "Add a row from a template" });

  // Beside "Add a row", it leaves the bar on one line.
  await page.setViewportSize({ width: 1280, height: 720 });
  const top = async (name: string) =>
    (await page.getByRole("button", { name }).boundingBox())?.y;
  expect(await top("Undo")).toBe(await top("Add a row and open it"));

  // From nothing: the list, its form, then the list again.
  await menu.click();
  await page.getByRole("menuitem", { name: "Row templates…" }).click();
  await expect(dialog.getByText("No template yet.")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "New template" }).click();
  await dialog.getByRole("button", { name: "Save the template" }).click();
  await expect(dialog.getByText("Give the template a name.")).toBeVisible();
  await dialog.getByLabel("Template name").fill("Visit");
  await dialog.getByLabel("Name", { exact: true }).fill("Visit of ");
  await dialog.getByLabel("Amount", { exact: true }).fill("1,234.5");
  expect(await accessibilityViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Save the template" }).click();
  await expect(
    dialog.getByRole("button", { name: "Edit Visit" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).last().click();

  // The row is added with its values, and opens.
  await menu.click();
  await page.getByRole("menuitem", { name: "Visit", exact: true }).click();
  await expect(cells(page, "name")).toHaveCount(4);
  await expect(cells(page, "name").last()).toHaveText("Visit of");
  await expect(cells(page, "amount").last()).toHaveText(/1,?234\.5/);

  // From a row, by its menu in the grid.
  await cells(page, "name").nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Save as a template…" }).click();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Alpha");
  await dialog.getByLabel("Template name").fill("Closed");
  await dialog.getByRole("button", { name: "Save the template" }).click();
  await expect(dialog).toHaveCount(0);
  await menu.click();
  await page.getByRole("menuitem", { name: "Closed", exact: true }).click();
  await expect(cells(page, "name").last()).toHaveText("Alpha");
  await expect(cells(page, "status").last()).toHaveText("Done");

  // Deleted, it is offered no more, and its rows stay.
  await menu.click();
  await page.getByRole("menuitem", { name: "Row templates…" }).click();
  await dialog.getByRole("button", { name: "Delete Closed" }).click();
  await page
    .getByRole("dialog", { name: "Delete the template" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(dialog.getByRole("button", { name: "Edit Closed" })).toHaveCount(
    0,
  );
  await expect(cells(page, "name")).toHaveCount(5);
});

test("the rows a link names open in their own table, alone", async ({
  page,
}) => {
  await signUpWithTable(page, "Linked Opener");
  const clients = tableIdOf(page);
  const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = async <Made>(path: string, data: unknown): Promise<Made> => {
    const response = await page.request.post(`/trpc/${path}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return ((await response.json()) as { result: { data: Made } }).result.data;
  };
  const { id: orders } = await made<{ id: string }>("catalog.createTable", {
    baseId,
    name: "Orders",
    columns: [{ name: "name", label: "Name", fieldType: "text" }],
  });
  await send(page, "catalog.addRelation", {
    tableId: clients,
    name: "orders",
    label: "Purchases",
    kind: "many_to_many",
    targetTableId: orders,
    twoWay: true,
    inverseLabel: "Client",
  });
  const { ids } = await made<{ ids: string[] }>("rows.insertMany", {
    tableId: orders,
    rows: [{ name: "O-1" }, { name: "O-2" }, { name: "O-3" }],
  });
  await send(page, "rows.insertMany", {
    tableId: clients,
    rows: [{ name: "Ada", orders: ids.slice(0, 2) }, { name: "Bob" }],
  });
  await page.reload();

  // From a cell: a link that names no row offers nothing.
  const names = cells(page, "name");
  const kept = page.getByRole("group", { name: "Linked rows" });
  const open = page.getByRole("menuitem", {
    name: "Open these rows in Orders",
  });
  await cells(page, "orders").nth(1).click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Copy row link" }),
  ).toBeVisible();
  await expect(open).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await cells(page, "orders").first().click({ button: "right" });
  await open.click();
  await expect(page).toHaveURL(new RegExp(orders));
  await expect(kept).toContainText(
    "Only the rows linked to Ada (Samples, Purchases)",
  );
  await expect(names).toHaveText(["O-1", "O-2"]);
  expect(await accessibilityViolations(page)).toEqual([]);

  // A row added there is linked to the same one, and the address says it all.
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(names).toHaveCount(3);
  await page.reload();
  await expect(names).toHaveCount(3);
  // Its other views are kept to them too.
  await page.getByRole("button", { name: "New view" }).click();
  await page.getByRole("menuitem", { name: "Gallery" }).first().click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "O-2", exact: true }),
  ).toBeVisible();
  await expect(kept).toBeVisible();
  await expect(
    page.getByRole("button", { name: "O-3", exact: true }),
  ).toHaveCount(0);

  // The whole table again, then back to the row the link is on.
  await kept.getByRole("link", { name: "Show every row" }).click();
  await expect(
    page.getByRole("button", { name: "O-3", exact: true }),
  ).toBeVisible();
  await expect(kept).toHaveCount(0);
  await page.goBack();
  await kept.getByRole("link", { name: "Ada" }).click();
  const panel = page.getByRole("complementary", { name: "Row details" });
  await expect(panel.getByRole("heading", { name: "Ada" })).toBeVisible();
  // From the row's panel, the same rows.
  await panel
    .getByRole("link", { name: "Open the rows of Purchases in Orders" })
    .click();
  await expect(kept).toContainText(
    "Only the rows linked to Ada (Samples, Purchases)",
  );
  await expect(panel).toBeHidden();
  await page.goBack();
  await expect(panel.getByRole("heading", { name: "Ada" })).toBeVisible();
});

test("two options that exchange their names keep their rows, and the view its own", async ({
  page,
}) => {
  await signUpWithTable(page, "Option Names");
  await threeRows(page);
  const tableId = tableIdOf(page);
  const listed = await page.request.get(
    `/trpc/catalog.views?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
  );
  const { result } = (await listed.json()) as {
    result: { data: { views: Array<{ id: string }> } };
  };
  await send(page, "catalog.updateView", {
    viewId: result.data.views[0]?.id,
    config: {
      filter: {
        conjunction: "and",
        conditions: [{ column: "status", op: "is", value: "To do" }],
      },
    },
  });
  await page.reload();
  await expect(cells(page, "name")).toHaveText(["Bravo", "Charlie"]);

  await fieldMenu(page, "Status", "Edit field");
  const dialog = page.getByRole("dialog", { name: "Edit field" });
  const names = dialog.getByLabel("Option name");
  await expect(names).toHaveCount(3);
  await names.nth(0).fill("Done");
  await names.nth(2).fill("To do");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // The same rows, under the other name, with nothing read again by hand.
  await expect(cells(page, "status")).toHaveText(["Done", "Done"]);
  await expect(cells(page, "name")).toHaveText(["Bravo", "Charlie"]);
  await page.reload();
  await expect(cells(page, "name")).toHaveText(["Bravo", "Charlie"]);
});

test("a value another row has is said under its field, wherever the row is filled", async ({
  page,
}) => {
  await signUpWithTable(page, "Taken Value");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "code",
    label: "Code",
    fieldType: "text",
    required: true,
    unique: true,
  });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Bolt", code: "B-1" }],
  });
  await send(page, "catalog.addRelation", {
    tableId,
    name: "part_of",
    label: "Part of",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  const taken =
    "Another row already holds this value, in a field of unique values: Code";
  /** Sends a code another row has: said under it, which the keyboard is in. */
  const refused = async (form: Locator, submit: string) => {
    const code = form.getByLabel("Code");
    await code.fill("B-1");
    await form.getByRole("button", { name: submit }).click();
    await expect(code).toHaveAttribute("aria-invalid", "true");
    await expect(code).toHaveAccessibleDescription(new RegExp(taken));
    await expect(code).toBeFocused();
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    // Another is taken, with the rest as it was typed.
    await code.fill(`B-${uniqueStamp()}`);
    await form.getByRole("button", { name: submit }).click();
  };
  await page.reload();
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  const filling = page.getByRole("dialog", { name: "New row" });
  await filling.getByLabel("Name", { exact: true }).fill("Nut");
  await refused(filling, "Add the row");
  await expect(filling).toHaveCount(0);
  await expect(cells(page, "name")).toHaveText(["Bolt", "Nut"]);

  // The same for a row made from a link, and in a form.
  const link = page
    .locator('[role="gridcell"][data-column^="part_of"]')
    .first();
  await link.click();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Box");
  await page.getByRole("option", { name: "Create “Box”" }).click();
  const linked = page.getByRole("dialog", { name: /^New row in / });
  await refused(linked, "Add the row");
  await expect(linked).toHaveCount(0);
  await expect(link).toContainText("Box");

  const { id } = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Ask",
    viewType: "form",
    config: { form: { fields: [{ column: "name" }, { column: "code" }] } },
  });
  const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await page.goto(`/b/${baseId}/t/${tableId}/${id}`);
  await refused(page.getByRole("main").locator("form").first(), "Submit");
  await expect(page.getByText("Thank you")).toBeVisible();
});

test("a view of many conditions says them on one line, and keeps its rows", async ({
  page,
}) => {
  await signUpWithTable(page, "Many Conditions");
  await threeRows(page);
  const tableId = tableIdOf(page);
  const { id } = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Sifted",
    viewType: "grid",
    config: {
      filter: {
        conjunction: "and",
        conditions: Array.from({ length: 60 }, (_, at) => ({
          column: "name",
          op: "is_not",
          value: `Nobody ${String(at + 1)}`,
        })),
      },
    },
  });
  const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await page.goto(`/b/${baseId}/t/${tableId}/${id}`);
  const line = page.getByRole("group", { name: "Active filters" });
  const chips = line.getByRole("button", { name: /^Name / });
  const more = line.getByRole("button", { name: /more$/ });
  const row = page.getByRole("main").getByText("Alpha").first();
  for (const [width, height] of [
    [1280, 640],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(row).toBeInViewport({ ratio: 1 });
    await expect
      .poll(async () => (await line.boundingBox())?.height)
      .toBeLessThan(40);
    // Those shown and those counted make them all.
    await expect
      .poll(
        async () =>
          (await chips.count()) + parseInt((await more.textContent()) ?? ""),
      )
      .toBe(60);
    await expect(
      line.getByRole("button", { name: "Clear filters" }),
    ).toBeInViewport({ ratio: 1 });
    expect(await accessibilityViolations(page)).toEqual([]);
  }
  await more.click();
  const filter = page.getByRole("dialog");
  await expect(filter.getByRole("button", { name: "Apply" })).toBeVisible();
  await expect(filter.getByLabel("Value", { exact: true })).toHaveCount(60);
  await page.keyboard.press("Escape");
  await expect(filter).toHaveCount(0);

  // A few are all said.
  await send(page, "catalog.updateView", {
    viewId: id,
    config: {
      filter: {
        conjunction: "and",
        conditions: [{ column: "name", op: "is_not", value: "Nobody" }],
      },
    },
  });
  await expect(chips).toHaveCount(1);
  await expect(more).toHaveCount(0);
});

test.describe("a row's panel", () => {
  test("takes the whole view when it is asked to, and stays so", async ({
    page,
  }) => {
    await signUpWithTable(page, "Wide Panel");
    await threeRows(page);
    const grid = page.getByRole("grid");
    const panel = page.getByRole("complementary", { name: "Row details" });
    const widthOf = async () => (await panel.boundingBox())?.width ?? 0;
    const open = () =>
      grid.getByRole("button", { name: "Expand row" }).first().click();
    await open();
    await expect(panel).toBeVisible();
    const beside = await widthOf();

    // The fields on the left, what is said of the row on the right. The view
    // under it is out of reach.
    await panel.getByRole("button", { name: "Enlarge" }).click();
    await expect.poll(widthOf).toBeGreaterThan(beside * 1.5);
    const fields = await panel.getByRole("heading").first().boundingBox();
    const comments = await panel.getByRole("tablist").boundingBox();
    expect(comments?.x).toBeGreaterThan(
      (fields?.x ?? 0) + (fields?.width ?? 0),
    );
    const reached = () =>
      grid.evaluate((element) => element.closest("[inert]") === null);
    expect(await reached()).toBe(false);
    expect(await accessibilityViolations(page)).toEqual([]);

    // It goes from row to row, and the next one opened is as large.
    const name = await panel.getByRole("heading").first().textContent();
    await panel.getByRole("button", { name: "Next row" }).click();
    await expect(panel.getByRole("heading").first()).not.toHaveText(name ?? "");
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
    expect(await reached()).toBe(true);

    // Opened from a cell's menu, by the keyboard: closed, it gives it back to
    // the grid.
    await cells(page, "name").nth(1).click();
    await expect(grid).toBeFocused();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Expand row" }).press("Enter");
    await expect(panel).toBeFocused();
    await expect.poll(widthOf).toBeGreaterThan(beside * 1.5);
    await expect.poll(reached).toBe(false);
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(grid).toBeFocused();
    await page.reload();
    await open();
    await expect.poll(widthOf).toBeGreaterThan(beside * 1.5);
    await panel.getByRole("button", { name: "Show beside the view" }).click();
    await expect.poll(widthOf).toBe(beside);
    expect(await reached()).toBe(true);
  });
});
