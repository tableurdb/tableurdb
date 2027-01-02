import {
  expect,
  type Locator,
  type Page,
  type Response,
  test,
} from "./journey";
import {
  accessibilityViolations,
  pickFieldType,
  signUpWithTable,
  watchPolicy,
} from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send<T = { id: string; name: string }>(
  page: Page,
  path: string,
  data: unknown,
): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  const body = await response.text();
  expect(response.ok(), body).toBe(true);
  return (JSON.parse(body) as { result: { data: T } }).result.data;
}

const cells = (page: Page, column: string) =>
  page.locator(`[role="gridcell"][data-column="${column}"]`);

// The field dialog: each kind of field made as a person makes it, with its
// settings; the dialog opened again shows them as they were kept, and the
// grid draws its values by them. A window wide enough to draw every field
// at once: a grid draws only the columns in view.
test.describe("the field dialog", () => {
  test.use({
    viewport: { width: 3600, height: 900 },
  });

  test("makes each kind of field with its settings, and changes them", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Fiona Fields");
    const samples = page.url();
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(samples)?.[1] ?? "";
    const dialog = page.getByRole("dialog");
    const header = (label: string) =>
      page.getByRole("columnheader", { name: new RegExp(`^${label}`) });

    /** Opens the dialog on a new field, named and typed: a text if not. */
    const newField = async (name: string, type?: string) => {
      await page.getByRole("button", { name: "Add a field" }).click();
      await dialog.getByLabel("Field name").fill(name);
      if (type) await pickFieldType(page, dialog, type);
    };
    const create = async () => {
      await dialog.getByRole("button", { name: "Create field" }).click();
      await expect(dialog).toBeHidden();
    };
    const edit = async (name: string) => {
      await page
        .getByRole("button", { name: `${name} field menu`, exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Edit field" }).click();
      await expect(dialog.getByLabel("Field name")).toHaveValue(name);
    };
    const cancel = async () => {
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
    };

    // A second table, with a row, for the links to reach.
    await page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("button", { name: "Add a table" })
      .click();
    // A name taken is said in the dialog, which keeps what was typed; a
    // name is held to the length the server keeps.
    await dialog.getByLabel("Table name").fill("Samples");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "A table already has this name",
    );
    await expect(dialog.getByLabel("Table name")).toHaveValue("Samples");
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByLabel("Table name").fill("x".repeat(100));
    await expect(dialog.getByLabel("Table name")).toHaveValue("x".repeat(80));
    await dialog.getByLabel("Table name").fill("Projects");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Projects" }),
    ).toBeVisible();
    const projects = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await send(page, "rows.insertMany", {
      tableId: projects,
      rows: [{ name: "Apollo" }],
    });
    await page.goto(samples);
    await page.getByRole("grid").waitFor();

    // A list of options: each named once, coloured, and drawn as asked.
    await newField("Stage", "Single select");
    const option = dialog.getByLabel("New option");
    await option.fill("Open");
    await option.press("Enter");
    await option.fill("Closed");
    await option.press("Enter");
    await option.fill("Open");
    await option.press("Enter");
    await expect(dialog.getByLabel("Option name")).toHaveCount(2);
    // A name stops where the server does.
    await option.fill("x".repeat(100));
    await expect(option).toHaveValue("x".repeat(80));
    await option.fill("");
    // The options keep the order they are put in: the last one moved up,
    // from the keyboard, which stays on the button it pressed.
    const names = dialog.getByLabel("Option name");
    await expect(names.first()).toHaveValue("Open");
    const up = dialog.getByRole("button", { name: "Move Closed up" });
    await up.focus();
    await page.keyboard.press("Enter");
    await expect(names.first()).toHaveValue("Closed");
    await expect(up).toBeFocused();
    await expect(up).toHaveAttribute("aria-disabled", "true");
    // An option's colour is one swatch, which opens the ten.
    await dialog.getByRole("button", { name: "Colour of Open: Grey" }).click();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("radio", { name: "Purple" }).click();
    await expect(
      dialog.getByRole("button", { name: "Colour of Open: Purple" }),
    ).toBeVisible();
    await dialog.getByLabel("Display").selectOption({ label: "Radio buttons" });
    expect(await accessibilityViolations(page)).toEqual([]);
    await create();

    // A number as money.
    await newField("Price", "Number");
    await dialog.getByLabel("Format").selectOption({ label: "Currency" });
    await dialog.getByLabel("Decimals").selectOption("2");
    // A currency cut short is said where it is, and typed again there.
    const currency = dialog.getByLabel("Currency", { exact: true }).last();
    await currency.fill("us");
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(currency).toBeFocused();
    await expect(currency).toHaveAttribute("aria-invalid", "true");
    await expect(currency).toHaveAccessibleDescription(
      "Write a currency's three letters, such as EUR.",
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await currency.fill("usd");
    await create();
    // The next one starts in the currency the table's money is in.
    await newField("Cost", "Number");
    await dialog.getByLabel("Format").selectOption({ label: "Currency" });
    await expect(
      dialog.getByLabel("Currency", { exact: true }).last(),
    ).toHaveValue("USD");
    await create();

    // A day, written as the standard writes it.
    await newField("Due", "Date");
    await dialog.getByLabel("Date format").selectOption("iso");
    await dialog.getByLabel("Earliest").fill("2020-01-01");
    await dialog.getByLabel("Latest").fill("2030-12-31");
    await create();

    // A score out of three hearts.
    await newField("Score", "Rating");
    await dialog.getByLabel("Maximum rating").selectOption("3");
    await dialog.getByLabel("Icon").selectOption({ label: "Heart" });
    await dialog.getByLabel("Colour").selectOption("red");
    await create();

    // A length of time, to the second.
    await newField("Length", "Duration");
    await dialog.getByLabel("Format").selectOption("h:mm:ss");
    await create();

    // Several people, who are not told.
    await newField("Owners", "Collaborator");
    await dialog.getByLabel("Allow several people").check();
    await dialog.getByLabel("Notify people when they are assigned").uncheck();
    await create();

    // A button that opens an address made from the row.
    await newField("Go", "Button");
    await dialog.getByLabel("Button text").fill("Open it");
    await dialog.getByLabel("URL").fill("https://example.org/{{record_id}}");
    await dialog
      .getByRole("button", { name: "Colour of the button: Blue" })
      .click();
    await page.getByRole("radio", { name: "Red" }).click();
    expect(await accessibilityViolations(page)).toEqual([]);
    await create();

    // A checkbox drawn as a switch.
    await newField("Ok", "Checkbox");
    await dialog.getByLabel("Display").selectOption({ label: "Switch" });
    await create();

    // A link to the other table, which gets the field that leads back.
    await newField("Project", "Link to another table");
    await dialog.getByLabel("Linked table").selectOption({ label: "Projects" });
    await expect(
      dialog.getByLabel("Also create the inverse field in the other table"),
    ).toBeChecked();
    await create();

    // A field of the linked rows, and a count of them under a condition.
    await newField("Project name", "Lookup");
    await dialog.getByLabel("Through link").selectOption({ label: "Project" });
    await dialog.getByLabel("Field to look up").selectOption({ label: "Name" });
    await create();
    await newField("Projects kept", "Rollup");
    await dialog.getByLabel("Through link").selectOption({ label: "Project" });
    await dialog.getByLabel("Field to look up").selectOption({ label: "Name" });
    await dialog
      .getByLabel("Aggregation")
      .selectOption({ label: "Count of values" });
    await dialog.getByRole("button", { name: "Add a condition" }).click();
    await dialog.getByLabel("Value").fill("Apollo");
    expect(await accessibilityViolations(page)).toEqual([]);
    await create();

    // A text nobody else may hold, described, and one that names the row.
    await newField("Ref");
    await dialog.getByLabel("Unique values").check();
    await dialog.getByLabel("Description").fill("A reference of its own");
    await create();
    await expect(
      header("Ref").getByTitle("A reference of its own"),
    ).toBeVisible();
    await newField("Title");
    await dialog.getByLabel("Primary field").check();
    await create();
    await expect(header("Title ?, Primary field")).toHaveAttribute(
      "aria-colindex",
      "2",
    );

    // The grid draws each value by its field's settings.
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        {
          title: "First",
          name: "A",
          notes: "abc",
          stage: "Open",
          price: "1234.5",
          due: "2026-03-04",
          ref: "R1",
        },
        { title: "Second", name: "B", notes: "12", ref: "R2" },
      ],
    });
    await expect(cells(page, "title")).toHaveText(["First", "Second"]);
    await expect(cells(page, "stage").first()).toHaveText("Open");
    await expect(cells(page, "price").first()).toContainText("1,234.50");
    await expect(cells(page, "due").first()).toHaveText("2026-03-04");
    await expect(
      cells(page, "go").first().getByRole("button", { name: "Open it" }),
    ).toBeVisible();

    // A value another row holds is refused where values are unique.
    await cells(page, "ref").nth(1).click();
    await page.keyboard.type("R1");
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(/^Another row already holds this value.*: Ref$/),
    ).toBeVisible();
    await page.reload();
    await expect(cells(page, "ref")).toHaveText(["R1", "R2"]);

    // Opened again, each dialog shows what was kept.
    await edit("Stage");
    await expect(dialog.getByLabel("Display")).toHaveValue("radio");
    await expect(dialog.getByLabel("Option name")).toHaveCount(2);
    await expect(dialog.getByLabel("Option name").first()).toHaveValue(
      "Closed",
    );
    await expect(
      dialog.getByRole("button", { name: "Colour of Open: Purple" }),
    ).toBeVisible();
    await expect(dialog.getByText("API key")).toContainText("stage");
    // An option named as another, or not named, is said where it stands,
    // and nothing is sent.
    const second = dialog.getByLabel("Option name").nth(1);
    const refused: string[] = [];
    const noteRefusal = (response: Response) => {
      if (response.status() >= 400) refused.push(response.url());
    };
    page.on("response", noteRefusal);
    for (const name of ["Closed", " "]) {
      await second.fill(name);
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(
        dialog.getByText("Give each option a name of its own."),
      ).toBeVisible();
      await expect(second).toBeFocused();
      await expect(second).toHaveAttribute("aria-invalid", "true");
    }
    expect(await accessibilityViolations(page)).toEqual([]);
    page.off("response", noteRefusal);
    expect(refused).toEqual([]);
    // An option renamed takes the rows that held it along.
    await second.fill("Opened");
    await expect(
      dialog.getByText("Give each option a name of its own."),
    ).toBeHidden();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(cells(page, "stage").first()).toHaveText("Opened");
    await edit("Price");
    await expect(dialog.getByLabel("Format")).toHaveValue("currency");
    await expect(dialog.getByLabel("Decimals")).toHaveValue("2");
    await expect(
      dialog.getByLabel("Currency", { exact: true }).last(),
    ).toHaveValue("USD");
    await cancel();
    await edit("Due");
    await expect(dialog.getByLabel("Date format")).toHaveValue("iso");
    await expect(dialog.getByLabel("Earliest")).toHaveValue("2020-01-01");
    await expect(dialog.getByLabel("Latest")).toHaveValue("2030-12-31");
    await cancel();
    await edit("Score");
    await expect(dialog.getByLabel("Maximum rating")).toHaveValue("3");
    await expect(dialog.getByLabel("Icon")).toHaveValue("heart");
    await expect(dialog.getByLabel("Colour")).toHaveValue("red");
    await cancel();
    await edit("Length");
    await expect(dialog.getByLabel("Format")).toHaveValue("h:mm:ss");
    await cancel();
    await edit("Owners");
    await expect(dialog.getByLabel("Allow several people")).toBeChecked();
    await expect(
      dialog.getByLabel("Notify people when they are assigned"),
    ).not.toBeChecked();
    await cancel();
    await edit("Go");
    await expect(dialog.getByLabel("Button text")).toHaveValue("Open it");
    await expect(dialog.getByLabel("URL")).toHaveValue(
      "https://example.org/{{record_id}}",
    );
    await expect(
      dialog.getByRole("button", { name: "Colour of the button: Red" }),
    ).toBeVisible();
    await cancel();
    await edit("Ok");
    await expect(dialog.getByLabel("Display")).toHaveValue("switch");
    await cancel();
    await edit("Projects kept");
    await expect(dialog.getByLabel("Value")).toHaveValue("Apollo");
    await cancel();
    await edit("Ref");
    await expect(dialog.getByLabel("Unique values")).toBeChecked();
    await expect(dialog.getByLabel("Description")).toHaveValue(
      "A reference of its own",
    );
    await cancel();

    // The first field takes its place back, from its own dialog.
    await edit("Name");
    await dialog.getByLabel("Primary field").check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(header("Name ?, Primary field")).toHaveAttribute(
      "aria-colindex",
      "2",
    );

    // A type changed where a value cannot follow says how many are lost,
    // and asks before it clears them.
    await edit("Notes");
    // A field that becomes a list starts with its own values as options.
    await pickFieldType(page, dialog, "Single select");
    await expect(
      dialog.getByText("These options are the field's values."),
    ).toBeVisible();
    await expect(dialog.getByLabel("Option name")).toHaveCount(2);
    expect(await accessibilityViolations(page)).toEqual([]);
    await pickFieldType(page, dialog, "Number");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      /1 value out of \d+ cannot be converted and will be cleared\. Save anyway\?/,
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Convert" }).click();
    await expect(dialog).toBeHidden();
    await expect(cells(page, "notes")).toHaveText(["", "12"]);

    // The other table has the field that leads back here.
    await page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Projects", exact: true })
      .click();
    await expect(header("Samples")).toBeVisible();

    expect(blocked).toEqual([]);
  });
});

// A long text drawn from its Markdown: titles and lists in the row's panel,
// its words alone in a cell, and what was typed in the editor.
test.describe("a formatted text", () => {
  test("is drawn in the panel, read in a cell, and kept as typed", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Fay Formatted");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    const typed =
      "# Plan\n- **one**\n- [x] two\n\nSee [the site](https://example.org/a) <b>now</b>\n\n| Kind | Price |\n|---|---|\n| One | 2 |";
    await send(page, "rows.insert", {
      tableId,
      values: { name: "First", notes: typed },
    });
    await page.reload();
    const cell = cells(page, "notes").first();
    await expect(cell).toContainText("# Plan");

    const dialog = page.getByRole("dialog");
    await page
      .getByRole("button", { name: "Notes field menu", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "Edit field" }).click();
    await dialog.getByLabel("Display").selectOption("formatted");
    await expect(dialog.getByText("Type **bold**")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(cell).toHaveText(
      "Plan\n• one\n☑ two\n\nSee the site <b>now</b>\n\nKind · Price\nOne · 2",
      { useInnerText: false },
    );

    await page.getByRole("button", { name: "Expand row" }).first().click();
    const panel = page.getByRole("complementary", { name: "Row details" });
    await expect(
      panel.getByRole("heading", { name: "Plan", level: 3 }),
    ).toBeVisible();
    await expect(panel.getByRole("listitem").first()).toHaveText("one");
    await expect(panel.getByRole("img", { name: "checked" })).toBeVisible();
    const link = panel.getByRole("link", { name: "the site" });
    await expect(link).toHaveAttribute("href", "https://example.org/a");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(panel.getByText("<b>now</b>")).toBeVisible();
    await expect(panel.getByRole("cell", { name: "One" })).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // On paper, its words alone. The print dialog is the browser's: it
    // stands in.
    await page.evaluate(() => {
      window.print = () => undefined;
    });
    await panel.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Print the row" }).click();
    const sheet = page.locator("[data-print-root]");
    await expect(sheet).toContainText("☑ two");
    await expect(sheet).not.toContainText("# Plan");
    await expect(sheet).not.toContainText("**one**");
    await expect(sheet).not.toContainText("|");
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await expect(sheet).toHaveCount(0);

    // The editor holds what was typed, and leaves it so.
    await panel.getByRole("button", { name: "Edit Notes" }).click();
    const editor = panel.getByRole("textbox", { name: "Notes" });
    await expect(editor).toHaveValue(typed);
    await expect(panel.getByText("Type **bold**")).toBeVisible();
    await editor.fill("## Next\n1. three");
    const saved = page.waitForResponse((response) =>
      response.url().includes("rows.update"),
    );
    await page.keyboard.press("Control+Enter");
    expect((await saved).ok()).toBe(true);
    await expect(
      panel.getByRole("heading", { name: "Next", level: 4 }),
    ).toBeVisible();
    await expect(cell).toHaveText("Next\n1. three");
    expect(blocked).toEqual([]);
  });
});

test("a new row takes the values its fields give it", async ({ page }) => {
  await signUpWithTable(page, "Dora Default");
  const dialog = page.getByRole("dialog", { name: /field$/ });
  const byDefault = dialog.getByLabel("Default value");
  const newField = async (name: string, type?: string) => {
    await page.getByRole("button", { name: "Add a field" }).click();
    await dialog.getByLabel("Field name").fill(name);
    if (type) await pickFieldType(page, dialog, type);
  };
  const create = async () => {
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(dialog).toBeHidden();
  };
  const cell = (row: number, field: string) =>
    cells(page, field.toLowerCase()).nth(row - 1);

  // A default its field refuses is said under it, and typed again there.
  await newField("Code");
  await dialog.getByLabel("Pattern").fill("AA-##");
  await byDefault.fill("none");
  await dialog.getByRole("button", { name: "Create field" }).click();
  await expect(byDefault).toBeFocused();
  await expect(byDefault).toHaveAttribute("aria-invalid", "true");
  await expect(
    dialog.getByText("This text does not follow the field’s own rules."),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await byDefault.fill("FR-01");
  await create();
  await newField("Hours", "Number");
  await dialog.getByLabel("Largest value").fill("1,500");
  await byDefault.fill("7.5");
  await create();
  // Kept as it was read: fifteen hundred, in English.
  await page.getByRole("button", { name: "Hours field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  await expect(dialog.getByLabel("Largest value")).toHaveValue("1500");
  await expect(byDefault).toHaveValue("7.5");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await newField("Due", "Date");
  await byDefault.selectOption({ label: "The day the row is added" });
  await create();
  await newField("Seen", "Date and time");
  await byDefault.selectOption({ label: "The moment the row is added" });
  await create();
  await newField("Lead", "Collaborator");
  await byDefault.selectOption({ label: "Whoever adds the row" });
  await create();
  await newField("Step", "Single select");
  const option = dialog.getByLabel("New option");
  for (const name of ["Asked", "Done"]) {
    await option.fill(name);
    await option.press("Enter");
  }
  await byDefault.selectOption({ label: "Asked" });
  // The default is the option, whatever it is called.
  await dialog.getByLabel("Option name").first().fill("Asked for");
  await expect(byDefault.locator("option:checked")).toHaveText("Asked for");
  await create();

  // A row added in one press holds them all.
  const today = new Intl.DateTimeFormat("en-GB").format(new Date());
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(cell(1, "Code")).toHaveText("FR-01");
  await expect(cell(1, "Hours")).toHaveText("7.5");
  await expect(cell(1, "Due")).toHaveText(today);
  await expect(cell(1, "Seen")).toContainText(today);
  await expect(cell(1, "Lead")).toContainText("Dora Default");
  await expect(cell(1, "Step")).toHaveText("Asked for");

  // Filled before it is added, once a field must be: the window opens on
  // the same values, and one emptied there stays empty.
  await newField("Client");
  await dialog.getByLabel("Require a value in every row").check();
  await create();
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  const added = page.getByRole("dialog", { name: "New row" });
  await expect(added.getByLabel(/^Code/)).toHaveValue("FR-01");
  await expect(added.getByLabel(/^Hours/)).toHaveValue("7.5");
  await expect(
    added.getByText("Left empty, it takes the moment the row is added."),
  ).toBeVisible();
  await expect(added.getByLabel(/^Lead/).locator("option:checked")).toHaveText(
    "Dora Default",
  );
  await expect(added.getByLabel(/^Step/).locator("option:checked")).toHaveText(
    "Asked for",
  );
  expect(await accessibilityViolations(page)).toEqual([]);
  await added.getByLabel(/^Code/).fill("");
  await added.getByLabel(/^Client/).fill("Lise");
  await added.getByRole("button", { name: "Add the row" }).click();
  await expect(added).toBeHidden();
  await expect(cell(2, "Client")).toHaveText("Lise");
  await expect(cell(2, "Code")).toHaveText("");
  await expect(cell(2, "Due")).toHaveText(today);
  await expect(cell(2, "Seen")).toContainText(today);

  // Opened again, the window shows the default, and takes it away.
  await page.getByRole("button", { name: "Lead field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  await expect(byDefault.locator("option:checked")).toHaveText(
    "Whoever adds the row",
  );
  await byDefault.selectOption({ label: "None" });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Lead field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  await expect(byDefault).toHaveValue("");
  // The field's history says the rule in words.
  await expect(
    dialog.getByRole("listitem").filter({ hasText: "Whoever adds the row" }),
  ).not.toHaveCount(0);
});

// What has waited the longest is read from the last change of one field, not
// of the row: corrected elsewhere, the row's own date would say it moved.
test("a field tells when the fields chosen last changed, and by whom", async ({
  page,
}) => {
  await signUpWithTable(page, "Flora Follows");
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  for (const label of ["Stage", "Note"]) {
    await send(page, "catalog.addColumn", {
      tableId,
      label,
      fieldType: "text",
    });
  }
  await send(page, "rows.insertMany", { tableId, rows: [{ name: "Apollo" }] });
  await page.reload();
  await page.getByRole("grid").waitFor();

  const dialog = page.getByRole("dialog", { name: /field$/ });
  const followed = dialog.getByRole("group", { name: "Fields followed" });
  for (const [name, type] of [
    ["Moved", "Last modified time"],
    ["Mover", "Last modified by"],
  ] as const) {
    await page.getByRole("button", { name: "Add a field" }).click();
    await dialog.getByLabel("Field name").fill(name);
    await pickFieldType(page, dialog, type);
    await expect(followed).toContainText("With nothing ticked");
    await followed.getByLabel("Stage").check();
    await expect(followed).toContainText("from now on");
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Create field" }).click();
    await expect(dialog).toBeHidden();
  }

  const cell = (column: string) => cells(page, column).first();
  const type = async (column: string, value: string) => {
    await cell(column).click();
    const written = page.waitForResponse(/rows\.updateMany/);
    await page.keyboard.type(value);
    await page.keyboard.press("Enter");
    expect((await written).ok()).toBe(true);
    await expect(cell(column)).toHaveText(value);
  };
  await type("note", "Called back");
  await expect(cell("moved")).toHaveText("");
  await expect(cell("mover")).toHaveText("");
  await type("stage", "Signed");
  await expect(cell("moved")).toContainText(
    new Intl.DateTimeFormat("en-GB").format(new Date()),
  );
  await expect(cell("mover")).toContainText("Flora Follows");

  // What it follows is read and changed again, at a phone's width too.
  await page.getByRole("button", { name: "Moved field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(followed.getByLabel("Stage")).toBeChecked();
  await expect(followed.getByLabel("Note", { exact: true })).not.toBeChecked();
  expect(
    await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await followed.getByLabel("Note", { exact: true }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // A link it follows goes with the table it leads to: the field still
  // tells the rest, and says what it follows no more.
  const clients = await send(page, "catalog.createTable", {
    baseId,
    name: "Clients",
    columns: [{ name: "name", label: "Name", fieldType: "text" }],
  });
  const link = await send(page, "catalog.addRelation", {
    tableId,
    label: "Client",
    kind: "one_to_many",
    targetTableId: clients.id,
  });
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "moved",
    config: { watch: ["stage", link.name] },
  });
  await send(page, "catalog.deleteTable", { tableId: clients.id });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.reload();
  await expect(cell("moved")).not.toHaveText("");
  await page.getByRole("button", { name: "Moved field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  await expect(followed.getByLabel("Deleted field")).toBeChecked();
  expect(await accessibilityViolations(page)).toEqual([]);
  await followed.getByLabel("Deleted field").click();
  await expect(followed.getByLabel("Deleted field")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(cell("moved")).not.toHaveText("");
});

// Rows of another table are chosen the same way wherever a row is filled
// before it is written: a new row, and one field changed in several.
test("a new row and several rows at once take rows of another table", async ({
  page,
}) => {
  await signUpWithTable(page, "Nils Newrow");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = async (procedure: string, data: object) => {
    const answer = await page.request.post(`/trpc/${procedure}`, { data });
    expect(answer.ok(), await answer.text()).toBe(true);
    return ((await answer.json()) as { result: { data: { id: string } } })
      .result.data;
  };
  const clients = await made("catalog.createTable", {
    baseId,
    name: "Clients",
    columns: [
      { name: "company", label: "Company", fieldType: "text" },
      { name: "city", label: "City", fieldType: "text" },
    ],
  });
  for (const [company, city] of [
    ["Acme", "Lyon"],
    ["Fjord", "Oslo"],
  ]) {
    await made("rows.insert", {
      tableId: clients.id,
      values: { company, city },
    });
  }
  await made("catalog.addRelation", {
    tableId,
    name: "client",
    label: "Client",
    kind: "one_to_many",
    targetTableId: clients.id,
  });
  await made("catalog.addColumn", {
    tableId,
    name: "code",
    label: "Code",
    fieldType: "text",
    required: true,
  });
  await page.reload();
  const pick = async (dialog: Locator, field: RegExp, name: string) => {
    await dialog.getByRole("button", { name: field }).click();
    const list = page.getByRole("listbox");
    await expect(list.getByRole("option")).toHaveCount(2);
    // To whoever reads the table, its other fields tell the rows apart.
    await expect(list.getByRole("option", { name })).toContainText(
      name === "Acme" ? "Lyon" : "Oslo",
    );
    await list.getByRole("option", { name }).click();
    await expect(list).toBeHidden();
    await expect(dialog.getByRole("button", { name: field })).toHaveText(name);
  };
  for (const code of ["A-1", "A-2"]) {
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    const added = page.getByRole("dialog", { name: "New row" });
    await added.getByLabel(/^Code/).fill(code);
    await pick(added, /^Client/, "Fjord");
    expect(await accessibilityViolations(page)).toEqual([]);
    await added.getByRole("button", { name: "Add the row" }).click();
    await expect(added).toBeHidden();
  }
  await expect(cells(page, "client")).toHaveText(["Fjord", "Fjord"]);

  for (const row of [1, 2]) {
    await page
      .getByRole("checkbox", { name: `Select row ${row}`, exact: true })
      .check();
  }
  await page.getByRole("button", { name: "Change a field" }).click();
  const change = page.getByRole("dialog", { name: "Change a field in 2 rows" });
  await change.getByLabel("Field", { exact: true }).selectOption("Client");
  await expect(
    change.getByRole("button", { name: "Empty the field in 2 rows" }),
  ).toBeVisible();
  await pick(change, /^New value/, "Acme");
  await change.getByRole("button", { name: "Change 2 rows" }).click();
  await expect(page.getByText("2 rows changed")).toBeVisible();
  await expect(cells(page, "client")).toHaveText(["Acme", "Acme"]);
});
