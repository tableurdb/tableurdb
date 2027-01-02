import { expect, test, type Page } from "./journey";
import {
  accessibilityViolations,
  openBaseSettings,
  pickFieldType,
  signUpWithTable,
} from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(
  page: Page,
  path: string,
  data: unknown,
): Promise<{ result: { data: unknown } }> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { result: { data: unknown } };
}

const tableIdOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

async function newAutomation(page: Page, name: string) {
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill(name);
  return main;
}

/** Nothing to scroll sideways on a phone, and nothing a check complains of. */
async function fitsAPhone(page: Page) {
  await page.setViewportSize({ width: 320, height: 700 });
  const beyond = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(beyond).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
}

test("an automation starts on a field gone from one value to another", async ({
  page,
}) => {
  await signUpWithTable(page, "Change Watcher");
  const tableId = tableIdOf(page);
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  const main = await newAutomation(page, "Reopened");
  await main
    .getByLabel("When")
    .selectOption({ label: "A field goes from one value to another" });
  await expect(main.getByLabel("Field", { exact: true })).toHaveValue("status");
  const before = main.getByRole("group", { name: "From (none: any value)" });
  const after = main.getByRole("group", { name: "To (none: any value)" });
  await before.getByLabel("Done").check();
  await after.getByLabel("To do").check();
  await after.getByLabel("No value").check();
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Back: {{name}}");
  expect(await accessibilityViolations(page)).toEqual([]);
  await fitsAPhone(page);
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  // Opened again, it says what was saved.
  await page.reload();
  await expect(before.getByLabel("Done")).toBeChecked();
  await expect(after.getByLabel("To do")).toBeChecked();
  await expect(after.getByLabel("No value")).toBeChecked();
  await expect(after.getByLabel("In progress")).not.toBeChecked();

  const made = async (name: string, status: string) => {
    const answer = await send(page, "rows.insert", {
      tableId,
      values: { name, status },
    });
    const id = /[0-9a-f-]{36}/.exec(JSON.stringify(answer.result.data))?.[0];
    if (!id) throw new Error("no row");
    return id;
  };
  const put = (rowId: string, status: string | null) =>
    send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId, values: { status } }],
    });
  const onward = await made("Onward", "To do");
  const back = await made("Roof", "Done");
  await put(onward, "Done");
  await put(back, "To do");
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples" })
    .click();
  const notes = page.locator('[role="gridcell"][data-column="notes"]');
  await expect(notes.filter({ hasText: "Back: Roof" })).toHaveCount(1, {
    timeout: 30_000,
  });
  await expect(notes.filter({ hasText: "Back: Onward" })).toHaveCount(0);
});

test("an automation and its actions say what they are there for", async ({
  page,
}) => {
  await signUpWithTable(page, "Next Reader");
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  const main = await newAutomation(page, "Stamp");
  await main
    .getByLabel("Description", { exact: true })
    .fill("Asked by the auditors");
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Seen");
  // The button gives its place, and the keyboard, to what it opens.
  const add = main.getByRole("button", { name: "Add a description" });
  await add.click();
  const said = main.getByLabel("Description of the action");
  await expect(said).toBeFocused();
  await expect(add).toBeHidden();
  await page.keyboard.type("Kept until the audit is over");
  await fitsAPhone(page);
  // Another kind of action is there for the same reason.
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Delete row" });
  await expect(said).toHaveValue("Kept until the audit is over");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  await page.reload();
  await expect(said).toHaveValue("Kept until the audit is over");
  await expect(
    page
      .getByRole("region", { name: "Automations of Samples" })
      .getByText("Asked by the auditors"),
  ).toBeVisible();
  // Emptied, it is none: the button is back.
  await said.fill("");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText("Saved")).toBeVisible();
  await page.reload();
  await expect(add).toBeVisible();
  await expect(said).toBeHidden();
});

test("an automation runs at the pace chosen", async ({ page }) => {
  await signUpWithTable(page, "Pace Setter");
  const tableId = tableIdOf(page);
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  const main = await newAutomation(page, "Each month");
  await main.getByLabel("When").selectOption({ label: "On a schedule" });
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Create a row" });
  await main.getByLabel("Field to fill").selectOption({ label: "Name" });
  await main.getByLabel("Value", { exact: true }).fill("Made {{now}}");
  const pace = main.getByLabel("Frequency");
  const time = main.getByLabel("Time", { exact: true });

  await pace.selectOption({ label: "Every 5 minutes" });
  await expect(time).toBeHidden();
  await pace.selectOption({ label: "Monday to Friday" });
  await expect(time).toHaveValue("09:00");
  await pace.selectOption({ label: "Every month" });
  const day = main.getByLabel("Day of the month");
  await expect(day).toHaveValue("1");
  const short = main.getByText("A month without that day runs on its last.");
  await day.selectOption("30");
  await expect(short).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await fitsAPhone(page);
  await day.selectOption({ label: "Last day" });
  await expect(short).toBeHidden();
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(pace).toHaveValue("month");
  await expect(day).toHaveValue("31");
  const list = main.getByRole("region", { name: "Automations of Samples" });
  await expect(list.getByText(/Next run/)).toBeVisible();

  // A row made starts an automation that watches changes, when asked.
  await newAutomation(page, "Any change");
  await main.getByLabel("When").selectOption("row_updated");
  await main.getByLabel("Also when a row is created").check();
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Seen: {{name}}");
  await main.getByLabel("Status", { exact: true }).check();
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await send(page, "rows.insert", { tableId, values: { name: "Bravo" } });
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples" })
    .click();
  await expect(
    page
      .locator('[role="gridcell"][data-column="notes"]')
      .filter({ hasText: "Seen: Bravo" }),
  ).toHaveCount(1, { timeout: 30_000 });
});

test("an automation starts as a figure passes a value, and says when it was read", async ({
  page,
}) => {
  // The figures of the tables that changed are read once a minute.
  test.setTimeout(180_000);
  await signUpWithTable(page, "Stock Keeper");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "stock",
    label: "Stock",
    fieldType: "number",
    config: {
      number: { style: "currency", currency: "EUR", precision: 2 },
    },
  });
  const made = async (name: string, stock: string) => {
    const answer = await send(page, "rows.insert", {
      tableId,
      values: { name, stock, status: "To do" },
    });
    const id = /[0-9a-f-]{36}/.exec(JSON.stringify(answer.result.data))?.[0];
    if (!id) throw new Error("no row");
    return id;
  };
  const bolts = await made("Bolts", "900");
  await made("Nuts", "600.5");
  await page.reload();
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  const main = await newAutomation(page, "Order again");
  await main
    .getByLabel("When")
    .selectOption({ label: "A figure passes a value" });
  const figure = main.getByLabel("Figure", { exact: true });
  const value = main.getByLabel("Value", { exact: true }).first();
  await expect(figure).toHaveValue("count_all");
  await expect(main.getByLabel("Field", { exact: true })).toHaveCount(0);
  await figure.selectOption({ label: "Sum" });
  await expect(main.getByLabel("Field", { exact: true })).toHaveValue("stock");
  await main
    .getByLabel("How it passes the value")
    .selectOption({ label: "falls below" });
  // No row passes a value: an action on one is not for it.
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Create a row" });
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  const noted = main.getByLabel("Value", { exact: true }).last();
  await noted.fill("Only {{figure}} left");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(
    main.getByText("Give the value the figure is to pass."),
  ).toBeVisible();
  await expect(value).toBeFocused();
  await value.fill("a thousand");
  await expect(main.getByText("Write a number.")).toBeVisible();
  await value.fill("1,000");
  await expect(main.getByText("Read as €1,000.00.")).toBeVisible();
  await fitsAPhone(page);

  // Tried, it says the figure as it is, and does as if it had passed.
  await main.getByRole("button", { name: "Try", exact: true }).click();
  const trial = main.getByRole("region", { name: "Trial" });
  await expect(
    trial.getByText(
      "The figure is €1,500.50 now, not past the value: it was tried as if it were.",
    ),
  ).toBeVisible();
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(value).toHaveValue("1000");
  await expect(figure).toHaveValue("sum");
  await main.getByRole("button", { name: "Cancel" }).click();
  await expect(main.getByText(/^Figure read /)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: bolts, values: { stock: "100" } }],
  });
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples" })
    .click();
  // Kept as it was read: a field that is a number takes it as one.
  const notes = page.locator('[role="gridcell"][data-column="notes"]');
  await expect(notes.filter({ hasText: "Only 700.5" })).toHaveCount(1, {
    timeout: 90_000,
  });
});

test("an automation starts on a comment, and on a thread resolved", async ({
  page,
}) => {
  await signUpWithTable(page, "Comment Listener");
  const tableId = tableIdOf(page);
  const { result } = await send(page, "rows.insert", {
    tableId,
    values: { name: "Roof" },
  });
  const rowId = /[0-9a-f-]{36}/.exec(JSON.stringify(result.data))?.[0] ?? "";
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  const main = page.getByRole("main");
  const starts = main.getByLabel("What starts it");
  const text = "{{comment_by}} on {{comment_field}}: {{comment_text}}";
  for (const [name, on, written] of [
    ["Said", "added", text],
    ["Settled", "resolved", `Settled, ${text}`],
  ] as const) {
    await newAutomation(page, name);
    await main
      .getByLabel("When")
      .selectOption({ label: "A row is commented on, or a thread resolved" });
    await expect(starts).toHaveValue("added");
    await starts.selectOption(on);
    await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
    await main.getByLabel("Value", { exact: true }).fill(written);
    await expect(main.getByText("comment_text")).toBeVisible();
    if (on === "added") {
      // Nobody said anything yet: the trial says so.
      await main.getByRole("button", { name: "Try" }).click();
      await expect(
        main.getByText("No comment to try on yet, so its texts are empty."),
      ).toBeVisible();
      await fitsAPhone(page);
    }
    await main.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  }
  await page.reload();
  await expect(starts).toHaveValue("resolved");

  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples" })
    .click();
  const notes = page.locator('[role="gridcell"][data-column="notes"]');
  const thread = await send(page, "rows.addComment", {
    tableId,
    rowId,
    body: "Is it dry?",
    field: "name",
  });
  await expect(
    notes.filter({ hasText: "Comment Listener on Name: Is it dry?" }),
  ).toHaveCount(1, { timeout: 30_000 });
  const commentId =
    /[0-9a-f-]{36}/.exec(JSON.stringify(thread.result.data))?.[0] ?? "";
  await send(page, "rows.resolveComment", { commentId, resolved: true });
  await expect(notes.filter({ hasText: /^Settled, Comment/ })).toHaveCount(1, {
    timeout: 30_000,
  });
});

test("a button acts on the rows its condition keeps, asks first, and says why elsewhere", async ({
  page,
}) => {
  await signUpWithTable(page, "Button Keeper");
  const tableId = tableIdOf(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Roof", status: "To do" },
      { name: "Door", status: "Done" },
    ],
  });
  const dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "Add a field" }).click();
  await dialog.getByLabel("Field name").fill("Sign off");
  await pickFieldType(page, dialog, "Button");
  await dialog.getByLabel("Button text").fill("Approve");
  await dialog
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Run an automation" });
  const condition = dialog.getByRole("group", {
    name: "Acts only on the rows that match",
  });
  await condition.getByRole("button", { name: "Add a condition" }).click();
  await condition
    .getByLabel("Field", { exact: true })
    .selectOption({ label: "Status" });
  await condition
    .getByLabel("Value", { exact: true })
    .selectOption({ label: "Done" });
  await dialog
    .getByLabel("Question asked first")
    .fill("Is this row right to the last cent?");
  await fitsAPhone(page);
  await dialog.getByRole("button", { name: "Create field" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  const main = await newAutomation(page, "Sign");
  await main.getByLabel("When").selectOption({ label: "A button is clicked" });
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Signed: {{name}}");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples" })
    .click();

  // Greyed where the row is not done, still reached, and it says why.
  const reason = "This row does not meet the button’s condition.";
  const refused = page.getByRole("button", { name: `Approve: ${reason}` });
  await expect(refused).toHaveCount(1);
  await expect(refused).toHaveAttribute("aria-disabled", "true");
  const told = page.locator("[data-sonner-toast]").filter({ hasText: reason });
  // Pressed all the same, by a pointer and by a key.
  await refused.click({ force: true });
  await expect(told).toHaveCount(1);
  await refused.press("Enter");
  await expect(told).toHaveCount(2);
  expect(await accessibilityViolations(page)).toEqual([]);

  const signed = page
    .locator('[role="gridcell"][data-column="notes"]')
    .filter({ hasText: "Signed: " });
  const offered = page.getByRole("button", { name: "Run Approve" });
  await expect(offered).toHaveCount(1);
  const question = page.getByRole("dialog", { name: "Approve" });
  await offered.click();
  await expect(question).toContainText("Is this row right to the last cent?");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(question).toBeHidden();
  await expect(signed).toHaveCount(0);
  await offered.click();
  expect(await accessibilityViolations(page)).toEqual([]);
  await question.getByRole("button", { name: "Approve" }).click();
  await expect(question).toBeHidden();
  await expect(signed).toHaveText("Signed: Door");

  // Its settings opened again say them, and a new option of the condition
  // is followed at once by the rows on the page.
  await page.getByRole("button", { name: "Sign off field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  await expect(
    condition.getByLabel("Value", { exact: true }).locator("option:checked"),
  ).toHaveText("Done");
  await expect(dialog.getByLabel("Question asked first")).toHaveValue(
    "Is this row right to the last cent?",
  );
  await dialog.getByLabel("Question asked first").fill("");
  await condition
    .getByLabel("Value", { exact: true })
    .selectOption({ label: "To do" });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await offered.click();
  await expect(signed).toHaveText(["Signed: Roof", "Signed: Door"]);

  // The field it names deleted, the buttons act nowhere, and say so.
  await page.getByRole("button", { name: "Status field menu" }).click();
  await page.getByRole("menuitem", { name: "Delete field" }).click();
  await expect(dialog).toContainText(
    "Buttons whose condition names it, which will act on no row: Sign off",
  );
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("button", {
      name: "Approve: The button’s condition names a field that is gone",
    }),
  ).toHaveCount(2);
});

test("a button is pressed on every row ticked, and says which it left or failed on", async ({
  page,
}) => {
  await signUpWithTable(page, "Button Presser");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "count",
    label: "Count",
    fieldType: "number",
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "sign_off",
    label: "Sign off",
    fieldType: "button",
    config: {
      button: {
        label: "Approve",
        action: "run_automation",
        confirm: "Is every row right to the last cent?",
        when: {
          conjunction: "and",
          conditions: [{ column: "status", op: "is", value: "Done" }],
        },
      },
    },
  });
  // The name of a row is no number: there, its automation fails.
  await send(page, "automations.create", {
    tableId,
    name: "Name as a number",
    enabled: true,
    trigger: { type: "button", column: "sign_off" },
    actions: [{ type: "update_record", values: { count: "{{name}}" } }],
    secrets: [],
  });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "12", status: "Done" },
      { name: "Roof", status: "Done" },
      { name: "16", status: "To do" },
      { name: "17", status: "To do" },
    ],
  });
  await page.reload();

  await page.getByRole("checkbox", { name: "Select 4 loaded rows" }).check();
  await expect(page.getByText("4 rows selected")).toBeVisible();
  await page.getByRole("button", { name: "Press a button" }).click();
  const dialog = page.getByRole("dialog", { name: "Press a button on 4 rows" });
  await expect(dialog).toContainText(
    "2 rows do not meet the button’s condition: they stay as they are.",
  );
  await expect(dialog).toContainText("Is every row right to the last cent?");
  expect(await accessibilityViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Press on 2 rows" }).click();
  await expect(dialog).toContainText("The button ran on 1 row.");
  await expect(dialog).toContainText("It failed on 1 row:");
  await expect(dialog.getByRole("listitem")).toHaveText(/^Roof: .*count/i);
  expect(await accessibilityViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(dialog).toBeHidden();
  const counts = page.locator('[role="gridcell"][data-column="count"]');
  await expect(counts).toHaveText(["12", "", "", ""]);

  // Where it ran on every row, the page says so and goes on.
  await page.getByRole("button", { name: "Deselect" }).click();
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "20", status: "Done" },
      { name: "21", status: "Done" },
    ],
  });
  await expect(counts).toHaveCount(6);
  await page.getByRole("checkbox", { name: "Select row 5" }).check();
  await page.getByRole("checkbox", { name: "Select row 6" }).check();
  await page.getByRole("button", { name: "Press a button" }).click();
  await page
    .getByRole("dialog", { name: "Press a button on 2 rows" })
    .getByRole("button", { name: "Press on 2 rows" })
    .click();
  await expect(page.getByText("The button ran on 2 rows.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(counts).toHaveText(["12", "", "", "", "20", "21"]);

  // An answer that never came is not told as a button that was not pressed.
  await page.route("**/trpc/automations.pressButtonOnRows**", (route) =>
    route.abort("internetdisconnected"),
  );
  await page.getByRole("button", { name: "Press a button" }).click();
  const cut = page.getByRole("dialog", { name: "Press a button on 2 rows" });
  await cut.getByRole("button", { name: "Press on 2 rows" }).click();
  await expect(cut.getByRole("alert")).toHaveText(
    /^No answer came for 2 rows: the button may have run/,
  );
  await expect(cut).not.toContainText("It was not pressed");
  await cut.getByRole("button", { name: "Close" }).last().click();
});

// What a formula is worth changes when a field of its row does: waited for,
// it starts what waits. What nothing tells of is not offered, and a formula
// that became such a field since is said on the page of what waits for it.
test("what waits for a formula starts once it is worth something else, and says what nothing tells of", async ({
  page,
}) => {
  await signUpWithTable(page, "Total Watcher");
  const tableId = tableIdOf(page);
  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
  const formula = async (name: string, label: string, formulaSource: string) =>
    send(page, "catalog.addColumn", {
      tableId,
      name,
      label,
      fieldType: "formula",
      formulaSource,
    });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "qty",
    label: "Quantity",
    fieldType: "number",
  });
  await formula("total", "Total", "{qty} * 2");
  await formula("age", "Age", "TODAY()");
  await send(page, "catalog.addColumn", {
    tableId,
    name: "num",
    label: "Number",
    fieldType: "autonumber",
  });
  await formula("code", "Code", '{num} & "-" & {name}');
  const made = await send(page, "rows.insert", {
    tableId,
    values: { name: "Bolts", qty: 3 },
  });
  const rowId = /[0-9a-f-]{36}/.exec(JSON.stringify(made.result.data))?.[0];
  const write = (values: Record<string, unknown>) =>
    send(page, "rows.updateMany", { tableId, updates: [{ rowId, values }] });
  await page.reload();
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  const main = await newAutomation(page, "Recount");
  await main.getByLabel("When").selectOption("row_updated");
  const watched = main.getByRole("group", {
    name: "Watched fields (none checked: all)",
  });
  const not =
    "not offered, since a change that comes from other rows, from today's date or from the instance starts nothing.";
  await expect(watched.getByText(`Age: ${not}`)).toBeVisible();
  await expect(watched).toHaveAccessibleDescription(`Age: ${not}`);
  await expect(watched.getByLabel("Age")).toHaveCount(0);
  // The number of a row never changes: what it is joined to may.
  await expect(watched.getByLabel("Code")).toBeVisible();
  await watched.getByLabel("Total").focus();
  await page.keyboard.press("Space");
  await expect(watched.getByLabel("Total")).toBeChecked();
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Now {{total}}");
  await fitsAPhone(page);
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  const waits = page.url();

  // A field it does not read, then the one it does.
  await write({ notes: "Before" });
  await write({ qty: 5 });
  await page.goto(`${base}/t/${tableId}`);
  const notes = page.locator('[role="gridcell"][data-column="notes"]');
  await expect(notes).toHaveText(["Now 10"], { timeout: 30_000 });

  // A webhook is asked in the same words.
  await openBaseSettings(page, base);
  await page.getByRole("button", { name: "New webhook" }).click();
  const form = page.getByRole("form", { name: "New webhook" });
  await form.getByLabel("Channel").selectOption({ label: "Email" });
  await form.getByLabel("Target").fill("totals@example.org");
  await expect(form.getByText(`Age: ${not}`)).toBeVisible();
  await form.getByLabel("Total").check();
  await fitsAPhone(page);
  await form.getByRole("button", { name: "Add webhook" }).click();
  const hook = page.getByRole("listitem").filter({
    hasText: "totals@example.org",
  });
  await expect(hook).toBeVisible();
  const starts = /^It waits for a change of Total, .* starts nothing:/;
  await expect(hook.getByText(starts)).toHaveCount(0);

  // The formula reads today's date from now on: nothing tells of it.
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "total",
    formulaSource: "{qty} * 2 + DAY(TODAY())",
  });
  await page.reload();
  await expect(hook.getByText(starts)).toBeVisible();
  await page.goto(waits);
  const list = main.getByRole("region", { name: "Automations of Samples" });
  await expect(list.getByText(starts)).toBeVisible();
  await expect(main.getByText(starts)).toHaveCount(2);
  await fitsAPhone(page);
  // Still chosen, so that it can be taken out; then it is offered no more.
  await watched.getByLabel("Total").click();
  await expect(watched.getByLabel("Total")).toHaveCount(0);
  await expect(watched.getByText(`Total, Age: ${not}`)).toBeVisible();
  await watched.getByLabel("Quantity").check();
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText("Saved")).toBeVisible();
  await expect(main.getByText(starts)).toHaveCount(0);
});

test("an automation says that its step was taken out of the circuit, on its page and to its author", async ({
  page,
}) => {
  await signUpWithTable(page, "Step Watcher");
  const tableId = tableIdOf(page);
  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
  await page.goto(`${base}/t/${tableId}/circuit`);
  const main = page.getByRole("main");
  const start = main.getByLabel("Start from");
  const save = main.getByRole("button", { name: "Save", exact: true });
  await start.selectOption("simple_review");
  await expect(main.getByLabel("Name of state 2")).toHaveValue("In review");
  await main
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Reviews");
  await save.click();
  await expect(main.getByText("Saved")).toBeVisible();

  await page.goto(`${base}/t/${tableId}/automations`);
  await newAutomation(page, "Tell the committee");
  await main.getByLabel("When").selectOption("step_taken");
  const step = main.getByLabel("Step", { exact: true });
  await step.selectOption({ label: "Submit" });
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Seen");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  const gone =
    "The step it starts on is no longer in the circuit: it does not start until another is chosen.";
  await expect(main.getByText(gone)).toHaveCount(0);

  // The step goes from the circuit: its author hears of it.
  await page.goto(`${base}/t/${tableId}/circuit`);
  await main
    .getByRole("button", { name: /^Remove the step/ })
    .first()
    .click();
  await save.click();
  await expect(main.getByText("Saved")).toBeVisible();
  await page.getByRole("button", { name: "Notifications, 1 unread" }).click();
  await page
    .getByText(
      "Tell the committee no longer starts: its step was taken out of the circuit of Samples",
    )
    .click();
  // It leads to the automation, whose page shows no other step for its own.
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await expect(main.getByText(gone)).toHaveCount(2);
  await expect(step.locator("option:checked")).toHaveText(
    "Step no longer in the circuit",
  );
  await fitsAPhone(page);
  await step.selectOption({ label: "Approve" });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText("Saved")).toBeVisible();
  await expect(main.getByText(gone)).toHaveCount(0);
});
