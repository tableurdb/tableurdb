import { MAKE_ADMINISTRATOR } from "./setup";
import { journeysDatabaseUrl } from "./database-url";
import { expect, test, type Locator, type Page } from "./journey";
import pg from "pg";
import {
  accessibilityViolations,
  readIn,
  holdReplies,
  loseReplies,
  signUpWithTable,
  watchPolicy,
} from "./setup.ts";

// Where the journeys' own PostgreSQL listens (`scripts/e2e.sh`).
const controlUrl = journeysDatabaseUrl();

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

/** Adds a field to the open table through the API, as the app does. */
async function addField(
  page: Page,
  tableId: string,
  field: Record<string, unknown>,
): Promise<void> {
  await send(page, "catalog.addColumn", { tableId, ...field });
}

/** The values a cell edit sends, once the API has taken them. */
function savedValues(page: Page) {
  return page
    .waitForRequest((request) => request.url().includes("rows.updateMany"))
    .then((request) => request.postData() ?? "");
}

const cell = (page: Page, column: string) =>
  page.locator(`[role="gridcell"][data-column="${column}"]`).first();

/** A field's text size, in pixels, as the browser draws it. */
const textSize = (field: Locator) =>
  field.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).fontSize),
  );

/**
 * The pixels between a refusal and the field it speaks of, under it or over
 * it, read in one evaluation: a notice at the foot of the screen is far.
 */
async function noteGap(note: Locator, field: Locator): Promise<number> {
  const target = await field.elementHandle();
  return note.evaluate((element, other) => {
    const said = element.getBoundingClientRect();
    const typed = (other as Element).getBoundingClientRect();
    return Math.min(
      Math.abs(said.top - typed.bottom),
      Math.abs(typed.top - said.bottom),
    );
  }, target);
}

// A field's order is not a language: its parts and its calendar keep the
// reader's words.
test("a date is typed in its field's order, in the reader's language", async ({
  page,
}) => {
  await signUpWithTable(page, "Order User");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  for (const format of ["iso", "us"]) {
    await addField(page, tableId, {
      name: format,
      label: format,
      fieldType: "date",
      config: { date: { format } },
    });
  }
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await readIn(page, "de");
  for (const { format, typed, parts } of [
    { format: "iso", typed: "20260314", parts: ["Jahr", "Monat", "Tag"] },
    { format: "us", typed: "03142026", parts: ["Monat", "Tag", "Jahr"] },
  ]) {
    await cell(page, format).click();
    await page.keyboard.press("Enter");
    const drawn = page.getByRole("spinbutton");
    await expect(drawn).toHaveCount(3);
    for (const [index, part] of parts.entries()) {
      await expect(drawn.nth(index)).toHaveAccessibleName(
        new RegExp(`^${part}`, "u"),
      );
    }
    const saved = savedValues(page);
    await page.keyboard.type(typed);
    await page.keyboard.press("Alt+ArrowDown");
    const calendar = page.getByRole("dialog");
    await expect(calendar.getByRole("heading")).toHaveText("März 2026");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    expect(await saved).toContain(`"${format}":"2026-03-14"`);
  }
  await expect(cell(page, "iso")).toContainText("2026-03-14");
  await expect(cell(page, "us")).toContainText("03/14/2026");
});

// Cell editors: dates in segments and a calendar, lists filtered by
// typing and walked with the arrows, a rating as a slider of icons;
// every one ends with Enter, Tab, or Escape.
test("dates, lists, and ratings are edited from the keyboard", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Editor User");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await addField(page, tableId, {
    name: "due",
    label: "Due",
    fieldType: "date",
  });
  await addField(page, tableId, {
    name: "meeting",
    label: "Meeting",
    fieldType: "datetime",
    config: { date: { timeZone: "America/New_York" } },
  });
  await addField(page, tableId, {
    name: "stage",
    label: "Stage",
    fieldType: "single_select",
    options: ["Lead", "Won", "Lost"],
  });
  await addField(page, tableId, {
    name: "tags",
    label: "Tags",
    fieldType: "multi_select",
    options: ["Red", "Green", "Blue"],
  });
  await addField(page, tableId, {
    name: "score",
    label: "Score",
    fieldType: "rating",
    config: { ratingMax: 5 },
  });
  await page.reload();
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  const grid = page.getByRole("grid");

  // A date typed from the grid: the first key opens the editor and goes
  // into the day, the next ones fill the month and the year.
  await cell(page, "due").click();
  let saved = savedValues(page);
  await page.keyboard.type("14032026");
  await expect(
    page.getByRole("spinbutton", { name: /day/i }).first(),
  ).toHaveText("14");
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"due":"2026-03-14"');
  await expect(cell(page, "due")).toContainText("14/03/2026");
  await expect(grid).toBeFocused();

  // The calendar: Alt+ArrowDown opens it on the cell's day, the arrows
  // walk the days, Enter picks one, and the cell keeps it.
  await cell(page, "due").click();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Alt+ArrowDown");
  const calendar = page.getByRole("dialog");
  await expect(calendar.getByRole("grid")).toBeVisible();
  await expect(calendar.getByRole("heading")).toHaveText("March 2026");
  saved = savedValues(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"due":"2026-03-20"');
  await expect(cell(page, "due")).toContainText("20/03/2026");

  // A date and time in its field's zone, not the reader's.
  await cell(page, "meeting").click();
  saved = savedValues(page);
  await page.keyboard.type("140320261030");
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"meeting":"2026-03-14T14:30:00.000Z"');

  // Escape leaves the value as it was.
  await cell(page, "due").click();
  await page.keyboard.press("Enter");
  await page.keyboard.type("01");
  await page.keyboard.press("Escape");
  await expect(cell(page, "due")).toContainText("20/03/2026");

  // A single option: typed to filter, the first match is picked by Enter.
  await cell(page, "stage").click();
  await page.keyboard.press("Enter");
  const search = page.getByRole("textbox", { name: "Search an option" });
  await expect(search).toBeFocused();
  saved = savedValues(page);
  await page.keyboard.type("wo");
  await expect(page.getByRole("option", { name: "Won" })).toBeVisible();
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"stage":"Won"');
  await expect(cell(page, "stage")).toContainText("Won");

  // Several options: the arrows move, Enter toggles, Escape closes.
  await cell(page, "tags").click();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  saved = savedValues(page);
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"tags":["Red"]');
  await page.keyboard.press("ArrowDown");
  saved = savedValues(page);
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"tags":["Red","Green"]');
  await expect(page.getByRole("option", { name: "Red" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("listbox")).toBeHidden();
  await expect(cell(page, "tags")).toContainText("Green");

  // A rating: typed, then raised with the arrow on the icon slider.
  await cell(page, "score").click();
  saved = savedValues(page);
  await page.keyboard.type("3");
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"score":3');
  await cell(page, "score").click();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("slider", { name: "Score" })).toBeFocused();
  saved = savedValues(page);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"score":4');
  // Tab keeps it too and goes sideways, as from any cell: Shift+Tab to the
  // field before. It went down, as Enter does.
  await cell(page, "score").click();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("slider", { name: "Score" })).toBeFocused();
  saved = savedValues(page);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Tab");
  expect(await saved).toContain('"score":3');
  await expect(grid).toBeFocused();
  const before = await grid.getAttribute("aria-activedescendant");
  await expect(page.locator(`[id="${before ?? ""}"]`)).toHaveAttribute(
    "data-column",
    "tags",
  );

  expect(blocked).toEqual([]);
});

// A cell changed again before the server answered its first change: the
// second says it saw the first's value, and would be refused as changed by
// someone else had it arrived first. The first is held on its way.
test("a cell changed twice before the server answers keeps both changes", async ({
  page,
}) => {
  await signUpWithTable(page, "Order User");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await addField(page, tableId, {
    name: "score",
    label: "Score",
    fieldType: "rating",
    config: { ratingMax: 5 },
  });
  await page.reload();
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(cell(page, "score")).toBeVisible();

  const answers: number[] = [];
  page.on("response", (response) => {
    if (response.url().includes("rows.updateMany"))
      answers.push(response.status());
  });
  let held = false;
  await page.route("**/trpc/rows.updateMany**", async (route) => {
    if (!held) {
      held = true;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    await route.continue();
  });

  let saved = savedValues(page);
  await cell(page, "score").click();
  await page.keyboard.type("3");
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"score":3');
  saved = savedValues(page);
  await cell(page, "score").click();
  await page.keyboard.type("4");
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"score":4');
  await expect.poll(() => answers).toEqual([200, 200]);

  await page.reload();
  await expect(
    page.getByRole("gridcell", { name: "Score: 4", exact: true }),
  ).toBeVisible();

  // The first of two lost on its way: the second says it saw what the
  // server still holds, and is kept.
  answers.length = 0;
  let lost = false;
  await page.unrouteAll();
  await page.route("**/trpc/rows.updateMany**", async (route) => {
    if (lost) return route.continue();
    lost = true;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return route.abort("internetdisconnected");
  });
  saved = savedValues(page);
  await cell(page, "score").click();
  await page.keyboard.type("5");
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"score":5');
  saved = savedValues(page);
  await cell(page, "score").click();
  await page.keyboard.type("2");
  await page.keyboard.press("Enter");
  const second = await saved;
  expect(second).toContain('"score":2');
  expect(second).toContain('"expected":{"score":4}');
  await expect.poll(() => answers).toEqual([200]);
  await page.reload();
  await expect(
    page.getByRole("gridcell", { name: "Score: 2", exact: true }),
  ).toBeVisible();
});

// The record panel and a form from the keyboard, and checked by axe
// (WCAG 2.2 AA) with an editor open, as a screen reader would meet them.
test("the grid, the record panel, and a form pass axe and work by keyboard", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Panel User");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await addField(page, tableId, {
    name: "tag",
    label: "Tag",
    fieldType: "text",
  });
  await addField(page, tableId, {
    name: "due",
    label: "Due",
    fieldType: "date",
  });
  await addField(page, tableId, {
    name: "done",
    label: "Done",
    fieldType: "boolean",
  });
  await addField(page, tableId, {
    name: "score",
    label: "Score",
    fieldType: "rating",
  });
  await addField(page, tableId, {
    name: "stage",
    label: "Stage",
    fieldType: "single_select",
    options: ["Lead", "Won"],
  });
  // A link drawn as a QR code, and a row whose texts the codes hold.
  await addField(page, tableId, {
    name: "page",
    label: "Page",
    fieldType: "url",
    config: { appearance: "qr" },
  });
  await send(page, "rows.insert", {
    tableId,
    values: { tag: "LOT-0042", page: "https://example.org/s/42" },
  });
  await page.reload();

  // A text is set to be drawn as a barcode from its field's settings.
  await page.getByRole("button", { name: "Tag field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  const settings = page.getByRole("dialog");
  await settings.getByLabel("Display").selectOption("Barcode");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toBeHidden();

  // The sidebar is resized by keyboard and keeps its width; by a drag too.
  const resize = page.getByRole("separator", { name: "Resize the sidebar" });
  await resize.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(resize).toHaveAttribute("aria-valuenow", "272");
  await page.reload();
  await expect(resize).toHaveAttribute("aria-valuenow", "272");
  const strip = await resize.boundingBox();
  if (!strip) throw new Error("the sidebar has no resize strip");
  await page.mouse.move(strip.x + strip.width / 2, strip.y + 300);
  await page.mouse.down();
  await page.mouse.move(strip.x + strip.width / 2 + 50, strip.y + 300, {
    steps: 5,
  });
  await page.mouse.up();
  await expect(resize).toHaveAttribute("aria-valuenow", "322");
  await resize.focus();
  await page.keyboard.press("Enter");
  await expect(resize).toHaveAttribute("aria-valuenow", "240");

  // A column is resized by dragging its edge. One near the left, so that
  // the release falls inside the window: Firefox under test is told of no
  // release past its edge, and the drag would end on the next click.
  const notesHeader = page.getByRole("columnheader", { name: /Notes/ });
  const before = (await notesHeader.boundingBox())?.width ?? 0;
  const edge = await notesHeader
    .getByRole("separator", { name: "Resize", exact: true })
    .boundingBox();
  if (!edge) throw new Error("the column has no resize edge");
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    edge.x + edge.width / 2 + 40,
    edge.y + edge.height / 2,
    {
      steps: 5,
    },
  );
  await page.mouse.up();
  await expect
    .poll(async () => (await notesHeader.boundingBox())?.width ?? 0)
    .toBeGreaterThan(before + 30);

  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await expect(page.getByText(/Saved at/)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  await cell(page, "due").click();
  await page.keyboard.press("Enter");
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await cell(page, "stage").click();
  await page.keyboard.press("Enter");
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  // Space opens the row; each field has its button, and focus comes back
  // to it when the edit ends.
  await page.keyboard.press(" ");
  const panel = page.getByRole("complementary", { name: "Row details" });
  await expect(panel).toBeVisible();
  // The row's codes are drawn there, each named by the text it holds.
  await expect(
    panel.getByRole("img", { name: "Barcode of LOT-0042" }),
  ).toBeVisible();
  await expect(
    panel.getByRole("img", { name: "QR code of https://example.org/s/42" }),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  const editDue = panel.getByRole("button", { name: "Edit Due" });
  await editDue.focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("spinbutton", { name: /day/i })).toBeFocused();
  // With a mouse, a field keeps the panel's small text (a touch screen's
  // is the journey "a touch screen").
  expect(
    await textSize(panel.getByRole("spinbutton", { name: /day/i })),
  ).toBeLessThan(16);
  expect(await accessibilityViolations(page)).toEqual([]);
  // Half a date is refused under the field, which the refusal describes;
  // the rest typed after it is taken.
  await page.keyboard.type("14");
  await page.keyboard.press("Enter");
  const halfDate = panel
    .getByRole("alert")
    .filter({ hasText: "Invalid value for Due" });
  await expect(halfDate).toBeVisible();
  await expect(
    panel.getByRole("spinbutton", { name: /month/i }),
  ).toHaveAccessibleDescription(/Invalid value for Due/);
  await expect
    .poll(() => noteGap(halfDate, panel.getByRole("group", { name: "Due" })))
    .toBeLessThanOrEqual(8);
  expect(await accessibilityViolations(page)).toEqual([]);
  let saved = savedValues(page);
  await page.keyboard.type("032026");
  await expect(halfDate).toBeHidden();
  await page.keyboard.press("Enter");
  expect(await saved).toContain('"due":"2026-03-14"');
  await expect(editDue).toBeFocused();

  // A thread of comments is resolved, said with who did it, and opened
  // again: by its own action, or by a reply.
  await panel.getByLabel("Comment", { exact: true }).fill("Check the label");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(panel.getByText("Check the label")).toBeVisible();
  await panel.getByRole("button", { name: "Resolve" }).click();
  await expect(panel.getByText("resolved by Panel User")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await panel.getByRole("button", { name: "Reopen" }).click();
  await expect(panel.getByText("resolved by Panel User")).toBeHidden();
  await panel.getByRole("button", { name: "Resolve" }).click();
  await panel.getByRole("button", { name: "Reply" }).click();
  await expect(panel.getByText("Reply to Panel User")).toBeVisible();
  await expect(panel.getByLabel("Comment", { exact: true })).toBeFocused();
  await page.keyboard.type("One more thing");
  const answering = page.waitForRequest(/rows\.addComment/);
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  // Its place, without its id: under that one, it would be the same comment.
  const answer = {
    ...((await answering).postDataJSON() as object),
    id: undefined,
  };
  await expect(panel.getByText("One more thing")).toBeVisible();
  await expect(panel.getByText("resolved by Panel User")).toBeHidden();
  await expect(panel.getByRole("button", { name: "Resolve" })).toBeVisible();

  // What is said from elsewhere shows with the row open, beside the
  // comment being written, and the grid counts it.
  const writing = panel.getByLabel("Comment", { exact: true });
  await writing.fill("Half a thought");
  await send(page, "rows.addComment", {
    ...answer,
    body: "Seen from elsewhere",
  });
  await expect(panel.getByText("Seen from elsewhere")).toBeVisible();
  await expect(writing).toHaveValue("Half a thought");
  await expect(
    page.getByRole("button", { name: "Expand row, 3 comments" }),
  ).toBeVisible();
  await writing.fill("");

  // Deleting a comment asks first and says what stays. A delete that
  // fails leaves the question open; one that passes leaves its mark.
  const reply = panel
    .getByRole("listitem")
    .filter({ hasText: "One more thing" })
    .last();
  await reply.getByRole("button", { name: "Delete" }).click();
  const asking = page.getByRole("dialog", { name: "Delete this comment?" });
  await expect(asking).toContainText("“Comment deleted”");
  expect(await accessibilityViolations(page)).toEqual([]);
  await asking.getByRole("button", { name: "Cancel" }).click();
  await expect(asking).toBeHidden();
  await expect(panel.getByText("One more thing")).toBeVisible();
  const isDelete = (url: URL) => url.pathname.includes("rows.deleteComment");
  await page.route(isDelete, (route) => route.abort());
  await reply.getByRole("button", { name: "Delete" }).click();
  const refused = page.waitForEvent("requestfailed", (request) =>
    request.url().includes("rows.deleteComment"),
  );
  const confirm = asking.getByRole("button", { name: "Delete", exact: true });
  await confirm.click();
  await refused;
  await expect(confirm).toBeEnabled();
  await expect(asking).toBeVisible();
  await page.unroute(isDelete);
  await confirm.click();
  await expect(asking).toBeHidden();
  await expect(panel.getByText("Comment deleted")).toBeVisible();
  await expect(panel.getByText("One more thing")).toHaveCount(0);

  // A checkbox never ticked and a rating never given draw what they
  // are: a box not ticked, and none of the stars. Each line was empty.
  const done = panel.getByRole("checkbox", { name: "Done" });
  await expect(panel.getByRole("img", { name: "unchecked" })).toBeVisible();
  await expect(panel.getByRole("img", { name: "0/5" })).toBeVisible();
  await done.focus();
  saved = savedValues(page);
  await page.keyboard.press(" ");
  expect(await saved).toContain('"done":true');
  await expect(done).toHaveAttribute("aria-checked", "true");
  await expect(panel.getByRole("img", { name: "checked" })).toBeVisible();
  await expect(panel.getByRole("img", { name: "unchecked" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // Tab moves along a row; past its last field it leaves the grid, and
  // Shift Tab before its first leaves it backward, past the controls the
  // grid holds: the keyboard is never held in it (WCAG 2.1.2).
  const grid = page.getByRole("grid");
  const focusInGrid = () =>
    grid.evaluate((element) => element.contains(document.activeElement));
  await cell(page, "due").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Tab");
  expect(await focusInGrid()).toBe(false);
  await cell(page, "due").click();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+Tab");
  expect(await focusInGrid()).toBe(false);
  await cell(page, "due").click();
  await page.keyboard.press("Tab");
  await expect(grid).toBeFocused();

  // A map on a table with no number field says what it needs, rather than
  // an empty sheet.
  await page.getByRole("button", { name: "New view" }).click();
  await page.getByRole("menuitem", { name: "Map" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await expect(
    page.getByText("Add a place field, or two number fields"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // A form: its date field is named by its label and filled by keyboard.
  await page.getByRole("button", { name: "New view" }).click();
  await page.getByRole("menuitem", { name: "Form" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  const due = page.getByRole("group", { name: "Due" });
  await expect(due).toBeVisible();
  // A web address is asked as one, as the grid asks it: a phone offers
  // its keyboard for addresses.
  await expect(page.getByLabel("Page", { exact: true })).toHaveAttribute(
    "type",
    "url",
  );
  // A form draws no row: its bar keeps what acts on the table, and none
  // of what chooses or arranges rows.
  await expect(
    page.getByRole("button", { name: "Data", exact: true }),
  ).toBeVisible();
  for (const tool of ["Add a row and open it", "Fields", "Filter", "Sort"]) {
    await expect(
      page.getByRole("button", { name: tool, exact: true }),
    ).toHaveCount(0);
  }
  await expect(page.getByLabel("Search this view")).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  // A rating in a form lets the keyboard go on: Tab leaves it for the
  // next field (WCAG 2.1.2). It held Tab, there and in a new row's dialog.
  const score = page.getByRole("slider", { name: "Score" });
  await score.focus();
  await page.keyboard.press("ArrowUp");
  await expect(score).toHaveAttribute("aria-valuenow", "1");
  await page.keyboard.press("Tab");
  await expect(score).not.toBeFocused();
  await expect(score).toHaveAttribute("aria-valuenow", "1");
  await due.getByRole("spinbutton").first().focus();
  await page.keyboard.type("15032026");
  const inserted = page.waitForRequest((request) =>
    request.url().includes("rows.insert"),
  );
  await page.getByRole("button", { name: "Submit" }).click();
  expect((await inserted).postData() ?? "").toContain('"due":"2026-03-15"');

  expect(blocked).toEqual([]);
});

// A colour and a place (ROADMAP #95): each typed as a person types it and
// kept in its one spelling. The grid draws the colour with its swatch, its
// picker writes the same cell, and a map reads the place with no field to
// choose.
test.describe("a colour and a place", () => {
  test("a colour is typed or picked, and a map reads a place", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Place User");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await addField(page, tableId, {
      name: "tint",
      label: "Tint",
      fieldType: "color",
    });
    await addField(page, tableId, {
      name: "spot",
      label: "Spot",
      fieldType: "place",
    });
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Paris" },
        { name: "Nowhere" },
        { name: "Lyon", spot: "45.764,4.8357" },
      ],
    });
    await page.reload();
    await page.getByRole("grid").waitFor();

    // Three digits and capitals: kept as six, in lower case.
    let saved = savedValues(page);
    await cell(page, "tint").click();
    await page.keyboard.type("#ABC");
    await page.keyboard.press("Enter");
    expect(await saved).toContain('"tint":"#aabbcc"');
    await expect(cell(page, "tint")).toContainText("#aabbcc");
    // What is no colour is refused, said with one that would do, and the
    // cell keeps what it had.
    await cell(page, "tint").click();
    await page.keyboard.type("blue");
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("“Tint” takes a colour, such as #1f3fae"),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cell(page, "tint")).toContainText("#aabbcc");
    // The picker writes the same cell, and going to it does not end the edit.
    saved = savedValues(page);
    await cell(page, "tint").click();
    await page.keyboard.press("Enter");
    const picker = page.getByLabel("Pick a colour");
    await expect(picker).toHaveValue("#aabbcc");
    await picker.fill("#1f3fae");
    await picker.press("Enter");
    expect(await saved).toContain('"tint":"#1f3fae"');
    await expect(cell(page, "tint")).toContainText("#1f3fae");

    // A decimal comma and a semicolon, as some type it: one spelling kept.
    saved = savedValues(page);
    await cell(page, "spot").click();
    await page.keyboard.type("48,8566; 2,3522");
    await page.keyboard.press("Enter");
    expect(await saved).toContain('"spot":"48.8566,2.3522"');
    await expect(cell(page, "spot")).toContainText("48.8566, 2.3522");
    // A place off the globe is none, said under the cell, whose field the
    // refusal describes.
    await cell(page, "spot").click();
    await page.keyboard.type("95, 2");
    await page.keyboard.press("Enter");
    const offGlobe = page
      .getByRole("alert")
      .filter({ hasText: "Invalid value for Spot" });
    const spot = page.getByRole("textbox", { name: "Spot", exact: true });
    await expect(offGlobe).toBeVisible();
    await expect(spot).toHaveAccessibleDescription("Invalid value for Spot");
    await expect.poll(() => noteGap(offGlobe, spot)).toBeLessThanOrEqual(8);
    await page.keyboard.press("Escape");
    expect(await accessibilityViolations(page)).toEqual([]);

    // A map has nothing to ask: it reads the place field, and leaves out
    // the row that has none.
    await page.getByRole("button", { name: "New view" }).click();
    await page.getByRole("menuitem", { name: "Map" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Create", exact: true })
      .click();
    await expect(page.getByTitle("Paris", { exact: true })).toBeVisible();
    await expect(page.getByText("2 points", { exact: true })).toBeVisible();
    // Framed on its places, with no basemap as with one: two cities of one
    // country stand apart, where the whole globe drew them as one blot.
    const paris = await page.getByTitle("Paris", { exact: true }).boundingBox();
    const lyon = await page.getByTitle("Lyon", { exact: true }).boundingBox();
    expect(
      Math.hypot(
        (paris?.x ?? 0) - (lyon?.x ?? 0),
        (paris?.y ?? 0) - (lyon?.y ?? 0),
      ),
    ).toBeGreaterThan(150);
    await expect(page.getByLabel("Place")).toHaveValue("spot");
    await expect(page.getByLabel("Latitude")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);

    // A search of it looks at the rows that have a place, and says so.
    const search = page.getByLabel("Search this view");
    await search.fill("nowhere");
    await expect(
      page.getByText("No row with a place matches this search."),
    ).toHaveCount(2);
    await search.fill("lyon");
    await expect(
      page.getByRole("status").filter({ hasText: "1 row with a place" }),
    ).toHaveCount(1);
    await search.fill("");
    await expect(page.getByText("2 points", { exact: true })).toBeVisible();

    // On a phone the map stands over its list, each as wide as the page:
    // beside its list it was a strip a hundred pixels wide.
    await page.setViewportSize({ width: 390, height: 844 });
    const pin = page.getByTitle("Paris", { exact: true });
    const listed = page.getByRole("button", { name: "Paris", exact: true });
    await expect(pin).toBeInViewport();
    await expect(listed).toBeInViewport();
    const sheet = await pin.locator("..").boundingBox();
    const line = await listed.boundingBox();
    expect(sheet?.width).toBeGreaterThan(300);
    expect(line?.width).toBeGreaterThan(300);
    expect(line?.y).toBeGreaterThan((sheet?.y ?? 0) + (sheet?.height ?? 0));
    expect(await accessibilityViolations(page)).toEqual([]);

    expect(blocked).toEqual([]);
  });
});

// A JSON field (ROADMAP #97): a document typed however it is spaced and
// kept in one spelling, folded on the grid's line and laid out to be
// edited, and read into by a formula. What is no document is refused.
test.describe("a JSON field", () => {
  test("a document is typed, folded, laid out to be edited, and read by a formula", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Document User");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await addField(page, tableId, {
      name: "meta",
      label: "Meta",
      fieldType: "json",
    });
    await addField(page, tableId, {
      name: "city",
      label: "City",
      fieldType: "formula",
      formulaSource: 'JSON_EXTRACT({Meta}, "$.address.city")',
    });
    await send(page, "rows.insertMany", { tableId, rows: [{ name: "Order" }] });
    await page.reload();
    await page.getByRole("grid").waitFor();

    // Typed without a care for spaces: one spelling kept, as the database
    // gives it, and the formula reads into it.
    const saved = savedValues(page);
    await cell(page, "meta").click();
    await page.keyboard.type('{"tags":["a","b"],"address":{"city":"Paris"}}');
    // Enter is a new line in a document: Ctrl+Enter ends the edit.
    await page.keyboard.press("Control+Enter");
    expect(await saved).toContain(
      String.raw`"meta":"{\"tags\": [\"a\", \"b\"], \"address\": {\"city\": \"Paris\"}}"`,
    );
    await expect(cell(page, "meta")).toContainText(
      '{"tags": ["a", "b"], "address": {"city": "Paris"}}',
    );
    await expect(cell(page, "city")).toContainText("Paris");

    // Opened again, it is laid out, a member a line.
    await cell(page, "meta").click();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "Meta" })).toHaveValue(
      [
        "{",
        '  "tags": [',
        '    "a",',
        '    "b"',
        "  ],",
        '  "address": {',
        '    "city": "Paris"',
        "  }",
        "}",
      ].join("\n"),
    );
    await page.keyboard.press("Escape");

    // A bare value is no document: refused, and the cell keeps its own.
    await cell(page, "meta").click();
    await page.keyboard.type("12");
    await page.keyboard.press("Control+Enter");
    const noDocument = page
      .getByRole("alert")
      .filter({ hasText: "Invalid value for Meta" });
    const meta = page.getByRole("textbox", { name: "Meta" });
    await expect(noDocument).toBeVisible();
    await expect(meta).toHaveAccessibleDescription("Invalid value for Meta");
    // Under what is typed, which is taller than its cell.
    await expect.poll(() => noteGap(noDocument, meta)).toBeLessThanOrEqual(8);
    await page.keyboard.press("Escape");
    await expect(cell(page, "meta")).toContainText('"city": "Paris"');
    expect(await accessibilityViolations(page)).toEqual([]);

    expect(blocked).toEqual([]);
  });
});

// Ctrl Z and Ctrl Y take back a list's last choice and a link while their
// panel is still open, as the toolbar's Undo and Redo do.
test.describe("undo with the panel open", () => {
  test("a choice and a link are undone from the keyboard, the panel open", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Undo User");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await addField(page, tableId, {
      name: "tags",
      label: "Tags",
      fieldType: "multi_select",
      options: ["Red", "Green"],
    });
    const relation = await page.request.post("/trpc/catalog.addRelation", {
      data: {
        tableId,
        name: "related",
        label: "Related",
        kind: "many_to_many",
        targetTableId: tableId,
      },
    });
    expect(relation.ok(), await relation.text()).toBe(true);
    for (const name of ["Ada", "Bob"]) {
      const inserted = await page.request.post("/trpc/rows.insert", {
        data: { tableId, values: { name } },
      });
      expect(inserted.ok(), await inserted.text()).toBe(true);
    }
    await page.reload();

    await cell(page, "tags").click();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    let saved = savedValues(page);
    await page.keyboard.press("Enter");
    expect(await saved).toContain('"tags":["Red"]');
    await page.keyboard.press("ArrowDown");
    saved = savedValues(page);
    await page.keyboard.press("Enter");
    expect(await saved).toContain('"tags":["Red","Green"]');
    saved = savedValues(page);
    await page.keyboard.press("Control+z");
    expect(await saved).toContain('"tags":["Red"]');
    await expect(page.getByRole("option", { name: "Green" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    saved = savedValues(page);
    await page.keyboard.press("Control+y");
    expect(await saved).toContain('"tags":["Red","Green"]');
    await page.keyboard.press("Escape");
    await expect(cell(page, "tags")).toContainText("Green");

    const links = () =>
      page
        .waitForRequest((request) => request.url().includes("rows.setLinks"))
        .then((request) => request.postData() ?? "");
    await cell(page, "related").click();
    await page.keyboard.press("Enter");
    const bob = page.getByRole("option", { name: "Bob" });
    let sent = links();
    await bob.click();
    expect(await sent).toMatch(/"add":\["[^"]+"\],"remove":\[\]/);
    sent = links();
    await page.keyboard.press("Control+z");
    expect(await sent).toMatch(/"add":\[\],"remove":\["[^"]+"\]/);
    await expect(bob).toHaveAttribute("aria-selected", "false");
    sent = links();
    await page.keyboard.press("Control+y");
    expect(await sent).toMatch(/"add":\["[^"]+"\],"remove":\[\]/);
    await expect(bob).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(cell(page, "related")).toContainText("Bob");

    // A link is copied down a range and emptied with the range's other
    // cells, each in one step that Ctrl Z takes back.
    const related = page.locator('[role="gridcell"][data-column="related"]');
    await related.first().click();
    await page.keyboard.press("Shift+ArrowDown");
    saved = savedValues(page);
    await page.keyboard.press("Control+d");
    expect(await saved).toMatch(/"related":\["[^"]+"\]/);
    await expect(related.nth(1)).toContainText("Bob");
    saved = savedValues(page);
    await page.keyboard.press("Delete");
    expect(await saved).toContain('"related":[]');
    await expect(related.first()).toHaveText("");
    await expect(related.nth(1)).toHaveText("");
    saved = savedValues(page);
    await page.keyboard.press("Control+z");
    expect(await saved).toMatch(/"related":\["[^"]+"\]/);
    await expect(related.first()).toContainText("Bob");
    await expect(related.nth(1)).toContainText("Bob");
    // A cell that holds several things is named by them, one after
    // another, and shows the same words: its chips, read as text, ran
    // together ("RedGreen"), which its name does not hold.
    await expect(cell(page, "tags")).toHaveAccessibleName("Tags: Red, Green");
    await expect(cell(page, "tags")).toHaveText("Red Green");
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(blocked).toEqual([]);
  });
});

// A link's rows are chosen as any cell is changed: shown at once, saved
// behind, each choice a step of its own.
test.describe("rows chosen in a link's list", () => {
  test("show at once, go back when refused, and are undone one by one", async ({
    page,
  }) => {
    await signUpWithTable(page, "Lina Links");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await send(page, "catalog.addRelation", {
      tableId,
      name: "related",
      label: "Related",
      kind: "many_to_many",
      targetTableId: tableId,
    });
    const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
      tableId,
      rows: ["Ada", "Bob", "Cleo"].map((name) => ({ name })),
    });
    await page.reload();
    const related = cell(page, "related");
    // The rows the closed cell shows, whatever their order.
    const linked = async () =>
      (await related.textContent())?.split(/\s+/).filter(Boolean).sort();
    const option = (name: string) => page.getByRole("option", { name });
    // Every save of links waits until it is let go.
    let release: () => void = () => undefined;
    let held = new Promise<void>((resolve) => (release = resolve));
    let reached = true;
    await page.route(/rows\.setLinks/, async (route) => {
      await held;
      if (reached) await route.continue();
      else await route.abort();
    });

    const choose = async (...names: string[]) => {
      await related.click();
      await page.keyboard.press("Enter");
      for (const name of names) {
        await option(name).click();
        await expect(option(name)).toHaveAttribute("aria-selected", "true");
      }
    };

    // Two rows chosen, one after the other, before the first is saved.
    await choose("Bob", "Cleo");
    await page.keyboard.press("Escape");
    await expect(related).toHaveText("Bob Cleo");
    await expect(page.getByText("Saving…")).toBeVisible();
    // Someone else adds one before they are saved, which this page is yet to
    // read: it stays, and each undo takes back its own choice alone.
    await send(page, "rows.setLinks", {
      tableId,
      rowId: ids[0],
      column: "related",
      add: [ids[0]],
    });
    release();
    await expect(page.getByText("Saved at")).toBeVisible();
    await expect.poll(linked).toEqual(["Ada", "Bob", "Cleo"]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(linked).toEqual(["Ada", "Bob"]);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(linked).toEqual(["Ada"]);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect.poll(linked).toEqual(["Ada", "Bob"]);

    // The server out of reach: the list and the cell go back, and the choice
    // is sent again from its notice.
    reached = false;
    held = new Promise<void>((resolve) => (release = resolve));
    await choose("Cleo");
    release();
    const again = page.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    await expect(option("Cleo")).toHaveAttribute("aria-selected", "false");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect.poll(linked).toEqual(["Ada", "Bob"]);
    reached = true;
    await again.click();
    await expect.poll(linked).toEqual(["Ada", "Bob", "Cleo"]);
    await expect(page.getByText("Saved at")).toBeVisible();
    await page.reload();
    await expect.poll(linked).toEqual(["Ada", "Bob", "Cleo"]);

    // On a phone, in the row's panel: the choice shows while it is being sent.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Ada", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Row details" });
    held = new Promise<void>((resolve) => (release = resolve));
    await panel.getByRole("button", { name: "Edit Related" }).click();
    await option("Bob").click();
    await expect(option("Bob")).toHaveAttribute("aria-selected", "false");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(option("Bob")).toHaveCount(0);
    const shown = panel
      .getByRole("button", { name: "Edit Related" })
      .locator("..");
    await expect(shown).toContainText("Cleo");
    await expect(shown).not.toContainText("Bob");
    const taken = page.waitForResponse(/rows\.setLinks/);
    release();
    expect((await taken).ok()).toBe(true);
    await expect(shown).not.toContainText("Bob");
  });
});

// The row looked for is under Enter as soon as it is listed, and none is
// offered as new until the search has answered: it was made a second time.
test.describe("a linked row searched from the keyboard", () => {
  test("is linked, not created again, however slow the search", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Link User");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await send(page, "catalog.addRelation", {
      tableId,
      name: "related",
      label: "Related",
      kind: "many_to_many",
      targetTableId: tableId,
    });
    for (const name of ["Ada", "Bob"]) {
      await send(page, "rows.insert", { tableId, values: { name } });
    }
    await page.reload();
    // Every search by a word waits until it is let go.
    let release: () => void = () => undefined;
    let held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/rows\.linkCandidates/, async (route) => {
      const asked = decodeURIComponent(route.request().url());
      if (asked.includes('"search"')) await held;
      await route.continue();
    });
    const option = (name: string) => page.getByRole("option", { name });
    const related = page
      .locator('[role="gridcell"][data-column="related"]')
      .first();

    await related.click();
    await page.keyboard.press("Enter");
    await expect(option("Ada")).toBeVisible();
    await page.keyboard.type("bo");
    await expect(option("Ada")).toHaveCount(0);
    await expect(option("Bob")).toBeVisible();
    await expect(option("Create")).toHaveCount(0);
    release();
    await expect(option("Create “bo”")).toBeVisible();
    const linked = page.waitForRequest((request) =>
      request.url().includes("rows.setLinks"),
    );
    await page.keyboard.press("Enter");
    await linked;
    await expect(option("Bob")).toHaveAttribute("aria-selected", "true");

    // A name no row has: waited for, then offered, and under Enter.
    held = new Promise<void>((resolve) => (release = resolve));
    await page.keyboard.press("Control+a");
    await page.keyboard.type("Zoe");
    await expect(option("Bob")).toHaveCount(0);
    await expect(option("Create")).toHaveCount(0);
    release();
    await expect(option("Create “Zoe”")).toBeVisible();
    const created = page.waitForResponse((response) =>
      response.url().includes("rows.insert"),
    );
    await page.keyboard.press("Enter");
    expect((await created).ok()).toBe(true);
    await expect(option("Zoe")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(related).toHaveText("Bob Zoe");
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(blocked).toEqual([]);
  });

  test("is asked what else its table requires before it is made", async ({
    page,
  }) => {
    await signUpWithTable(page, "Whole Maker");
    const place = page.url();
    const ids = /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(place) ?? [];
    const [, baseId, tableId = ""] = ids;
    const made = await page.request.post("/trpc/catalog.createTable", {
      data: {
        baseId,
        name: "Companies",
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      },
    });
    expect(made.ok(), await made.text()).toBe(true);
    const companies =
      /"id":"([0-9a-f-]{36})"/.exec(await made.text())?.[1] ?? "";
    await addField(page, companies, {
      name: "city",
      label: "City",
      fieldType: "text",
      required: true,
    });
    await send(page, "catalog.addRelation", {
      tableId,
      name: "client",
      label: "Client",
      kind: "one_to_many",
      targetTableId: companies,
    });
    await send(page, "catalog.addRelation", {
      tableId,
      name: "partners",
      label: "Partners",
      kind: "many_to_many",
      targetTableId: companies,
    });
    await send(page, "rows.insertMany", { tableId, rows: [{ name: "Order" }] });
    await page.reload();
    const named = async () => {
      const read = await page.request.get(
        `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId: companies }))}`,
      );
      const { rows } = (
        (await read.json()) as {
          result: {
            data: { rows: Array<{ name: string | null; city: string }> };
          };
        }
      ).result.data;
      return rows.map(({ name, city }) => `${name ?? ""}, ${city}`).sort();
    };
    const dialog = page.getByRole("dialog", { name: "New row in Companies" });
    const option = (name: string) =>
      page.getByRole("option", { name, exact: true });
    const city = dialog.getByLabel("City");

    // From the grid, by the keyboard. Given up, nothing is made, and the list
    // is there with what was typed.
    const partners = cell(page, "partners");
    await partners.click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("Acme");
    await expect(option("Create “Acme”")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(dialog.getByLabel("Name")).toHaveValue("Acme");
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.getByRole("textbox", { name: "Search a linked row" }),
    ).toBeFocused();
    await expect(option("Create “Acme”")).toBeVisible();
    expect(await named()).toEqual([]);

    // Sent without it, the form says what is missing; refused by the server,
    // it keeps what was typed.
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    const adds = dialog.getByRole("button", { name: "Add the row" });
    await adds.click();
    await expect(city).toHaveAttribute("aria-invalid", "true");
    await city.fill("Lyon");
    // A right click in it is the browser's, to paste: the grid's menu, which
    // deletes the row in view, stays closed.
    await page.evaluate(() => {
      window.addEventListener(
        "contextmenu",
        (event) =>
          setTimeout(() => {
            document.body.dataset.menu = event.defaultPrevented
              ? "grid"
              : "own";
          }),
        { once: true, capture: true },
      );
    });
    await city.click({ button: "right" });
    await expect(page.locator("body")).toHaveAttribute("data-menu", "own");
    await expect(page.getByRole("menu")).toHaveCount(0);
    // Its answer lost on the way, the row is asked for again, and made once.
    const repliesBack = await loseReplies(page, /^rows\.insert/);
    await adds.click();
    await expect(page.getByText(/connection/i).first()).toBeVisible();
    await expect(city).toHaveValue("Lyon");
    await repliesBack();
    await adds.click();
    await expect(dialog).toHaveCount(0);
    // With what tells it from its namesakes, once the list is read again.
    await expect(
      page.getByRole("option", { name: /^Acme( Lyon)?$/ }),
    ).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(partners).toHaveText("Acme");
    expect(await named()).toEqual(["Acme, Lyon"]);

    // From the row's panel, one row at most: made, it is linked, and the
    // keyboard is back on the field.
    await cell(page, "name").click();
    await page.keyboard.press(" ");
    const panel = page.getByRole("complementary", { name: "Row details" });
    await panel.getByRole("button", { name: "Edit Client" }).click();
    await page.keyboard.type("Bolt");
    await option("Create “Bolt”").click();
    await city.fill("Nice");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(panel.getByText("Bolt")).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Edit Client" }),
    ).toBeFocused();
    await expect(cell(page, "client")).toHaveText("Bolt");
    expect(await named()).toEqual(["Acme, Lyon", "Bolt, Nice"]);

    // From the grid, the same one: the keyboard is the grid's again.
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await cell(page, "client").click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("Cord");
    await expect(option("Create “Cord”")).toBeVisible();
    await page.keyboard.press("Enter");
    await city.fill("Metz");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(cell(page, "client")).toHaveText("Cord");
    await expect(page.getByRole("grid")).toBeFocused();
    await page.keyboard.press("F2");
    await expect(
      page.getByRole("textbox", { name: "Search a linked row" }),
    ).toBeFocused();
  });

  test("tells two rows of one name apart, and finds one by what it shows", async ({
    page,
  }) => {
    await signUpWithTable(page, "Homer Namesake");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await send(page, "catalog.addColumn", {
      tableId,
      name: "city",
      label: "City",
      fieldType: "text",
      config: {},
    });
    await send(page, "catalog.addRelation", {
      tableId,
      name: "related",
      label: "Related",
      kind: "many_to_many",
      targetTableId: tableId,
    });
    for (const [name, city] of [
      ["Martin", "Lyon"],
      ["Martin", "Paris"],
      ["Lyonel", "Nice"],
    ]) {
      await send(page, "rows.insert", { tableId, values: { name, city } });
    }
    await page.reload();
    const related = page
      .locator('[role="gridcell"][data-column="related"]')
      .first();
    const options = page.getByRole("option");

    await related.click();
    await page.keyboard.press("Enter");
    await expect(options).toHaveText([
      /^Martin\s*Lyon$/,
      /^Martin\s*Paris$/,
      /^Lyonel\s*Nice$/,
    ]);
    // The rows of that name, then a new one, then those that say it below.
    await page.keyboard.type("lyon");
    await expect(options).toHaveText([
      /^Lyonel\s*Nice$/,
      "Create “lyon”",
      /^Martin\s*Lyon$/,
    ]);
    expect(await accessibilityViolations(page)).toEqual([]);
    const linked = page.waitForResponse((response) =>
      response.url().includes("rows.setLinks"),
    );
    await options.nth(2).click();
    expect((await linked).ok()).toBe(true);
    await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(related).toHaveText("Martin");
  });
});

// A list (ROADMAP #96): each row under the row its link to the same table
// names, with nothing to choose, folded and walked from the keyboard as a
// tree is.
test.describe("a list", () => {
  test("nests rows under their parent, and folds from the keyboard", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "List User");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await send(page, "catalog.addRelation", {
      tableId,
      name: "parent",
      label: "Parent",
      kind: "one_to_many",
      targetTableId: tableId,
    });
    const ids: Record<string, string> = {};
    for (const name of ["Fruit", "Apple", "Gala", "Leek"]) {
      const inserted = await page.request.post("/trpc/rows.insert", {
        data: { tableId, values: { name } },
      });
      expect(inserted.ok(), await inserted.text()).toBe(true);
      ids[name] = (
        (await inserted.json()) as { result: { data: { id: string } } }
      ).result.data.id;
    }
    for (const [child, parent] of [
      ["Apple", "Fruit"],
      ["Gala", "Apple"],
    ] as const) {
      await send(page, "rows.setLinks", {
        tableId,
        rowId: ids[child],
        column: "parent",
        targetIds: [ids[parent]],
      });
    }
    await page.reload();
    await page.getByRole("button", { name: "New view" }).click();
    await page.getByRole("menuitem", { name: "List" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Create", exact: true })
      .click();

    const tree = page.getByRole("tree", { name: "Rows" });
    const line = (name: string) =>
      tree.getByRole("treeitem", { name: new RegExp(`^${name}`) });
    await expect(page.getByLabel("Rows under")).toHaveValue("parent");
    await expect(line("Fruit")).toHaveAttribute("aria-level", "1");
    await expect(line("Apple")).toHaveAttribute("aria-level", "2");
    await expect(line("Gala")).toHaveAttribute("aria-level", "3");
    await expect(line("Leek")).toHaveAttribute("aria-level", "1");
    await expect(line("Fruit")).toHaveAttribute("aria-expanded", "true");
    await expect(line("Leek")).not.toHaveAttribute("aria-expanded");
    expect(await accessibilityViolations(page)).toEqual([]);

    // A line keeps its own height when those above it go: none lies over the
    // next, one field drawn under some names and not under others.
    const sown = await page.request.post("/trpc/rows.insertMany", {
      data: {
        tableId,
        rows: ["Oats", "Rye", "Wheat"].map((name) => ({
          name,
          notes: "Sown in autumn",
        })),
      },
    });
    expect(sown.ok(), await sown.text()).toBe(true);
    const wheat =
      ((await sown.json()) as { result: { data: { ids: string[] } } }).result
        .data.ids[2] ?? "";
    await expect(line("Wheat")).toBeVisible();
    const overlaps = async () => {
      const boxes = await tree
        .getByRole("treeitem")
        .evaluateAll((lines) =>
          lines.map((item) => item.getBoundingClientRect().toJSON() as DOMRect),
        );
      return boxes
        .toSorted((left, right) => left.top - right.top)
        .filter(
          ({ top }, at, all) => at > 0 && top < (all[at - 1]?.bottom ?? 0) - 1,
        ).length;
    };
    const height = async (name: string) =>
      (await line(name).boundingBox())?.height ?? 0;
    expect(await height("Oats")).toBeGreaterThan((await height("Gala")) + 8);
    await expect.poll(overlaps).toBe(0);
    await line("Fruit").locator("svg").first().click();
    await expect(line("Gala")).toHaveCount(0);
    await expect.poll(overlaps).toBe(0);
    await line("Fruit").locator("svg").first().click();
    await expect(line("Gala")).toBeVisible();

    // Left folds a row, and says how many it holds; Right unfolds it, then
    // goes to its first row; Left on a row with nothing to fold goes up.
    await line("Fruit").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(line("Fruit")).toHaveAttribute("aria-expanded", "false");
    await expect(line("Fruit")).toContainText("1 row under it");
    await expect(line("Apple")).toHaveCount(0);
    await expect(line("Gala")).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(line("Apple")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(line("Apple")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(line("Gala")).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(line("Apple")).toBeFocused();
    await page.keyboard.press("End");
    await expect(line("Wheat")).toBeFocused();

    // The panel goes from a row to the next as they are drawn, one made last
    // among those of its parent, and its line is the one marked.
    await send(page, "rows.setLinks", {
      tableId,
      rowId: wheat,
      column: "parent",
      targetIds: [ids.Fruit],
    });
    await expect(line("Wheat")).toHaveAttribute("aria-level", "2");
    await line("Gala").click();
    const panel = page.getByRole("complementary", { name: "Row details" });
    const marked = tree.locator("[aria-current=true]");
    await expect(marked).toContainText("Gala");
    await panel.getByRole("button", { name: "Next row" }).click();
    await expect(panel.getByRole("heading", { name: "Wheat" })).toBeVisible();
    await expect(marked).toHaveCount(1);
    await expect(marked).toContainText("Wheat");
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(marked).toHaveCount(0);
    await send(page, "rows.setLinks", {
      tableId,
      rowId: wheat,
      column: "parent",
      targetIds: [],
    });
    await expect(line("Wheat")).toHaveAttribute("aria-level", "1");

    // The pointer folds by the arrow, and a row opens from the keyboard.
    await line("Apple").locator("svg").first().click();
    await expect(line("Apple")).toHaveAttribute("aria-expanded", "false");
    await expect(line("Gala")).toHaveCount(0);
    await line("Leek").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Row details")).toContainText("Leek");

    // A copy keeps the links of the row it copies: it nests beside it, and
    // what is under the first one stays there.
    await line("Apple").focus();
    await page.keyboard.press("Enter");
    const details = page.getByLabel("Row details");
    await expect(details).toContainText("Apple");
    await details.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Duplicate row" }).click();
    await expect(line("Apple")).toHaveCount(2);
    await expect(line("Apple").nth(0)).toHaveAttribute("aria-level", "2");
    await expect(line("Apple").nth(1)).toHaveAttribute("aria-level", "2");
    await expect(
      tree.locator("[role=treeitem][aria-expanded]", { hasText: "Apple" }),
    ).toHaveCount(1);

    // End goes to a row that is not drawn yet, and Home comes back.
    await send(page, "rows.insertMany", {
      tableId,
      rows: Array.from({ length: 200 }, (_, index) => ({
        name: `Row ${String(index + 1)}`,
      })),
    });
    await page.reload();
    await line("Fruit").focus();
    await page.keyboard.press("End");
    await expect(line("Row 200")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(line("Fruit")).toBeFocused();

    expect(blocked).toEqual([]);
  });
});

// A map over the tiles of the server an administrator names (ADR 0068):
// moved by its buttons, by dragging, and by the wheel, brought back to
// its rows by one button; and a pin still opens its row.
test.describe("a map over tiles", () => {
  test("moves by its buttons, by dragging, and by the wheel", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    const { email } = await signUpWithTable(page, "Map User");
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    // Naming a tile server is an administrator's setting, and the journeys'
    // first account alone is one: this one is made one in the database.
    const control = new pg.Client({ connectionString: controlUrl });
    await control.connect();
    try {
      await control.query(MAKE_ADMINISTRATOR, [email]);
    } finally {
      await control.end();
    }
    await send(page, "admin.stepUp", { password: "correct-horse-battery" });
    await send(page, "admin.updateSettings", {
      mapTileUrl: "https://tiles.example.org/{z}/{x}/{y}.png",
      mapTileCredit: "Example tiles",
    });
    try {
      await addField(page, tableId, {
        name: "latitude",
        label: "Latitude",
        fieldType: "number",
      });
      await addField(page, tableId, {
        name: "longitude",
        label: "Longitude",
        fieldType: "number",
      });
      await send(page, "rows.insertMany", {
        tableId,
        rows: [
          { name: "Paris", latitude: "48.85", longitude: "2.35" },
          { name: "Tokyo", latitude: "35.68", longitude: "139.69" },
          // The map's top right, where its buttons once covered the pin.
          { name: "Khabarovsk", latitude: "48.48", longitude: "135.08" },
        ],
      });
      // The page's policy names the tile server once it is read again.
      await page.reload();
      await page.getByRole("button", { name: "New view" }).click();
      await page.getByRole("menuitem", { name: "Map" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Create", exact: true })
        .click();

      const controls = page.getByRole("group", { name: "Move the map" });
      const reset = controls.getByRole("button", { name: "Reset the map" });
      const paris = page.getByTitle("Paris", { exact: true });
      await expect(controls).toBeVisible();
      await expect(paris).toBeVisible();
      await expect(reset).toBeDisabled();
      // The buttons stand in one line off the map: over it, they covered its
      // top right and the pin there.
      const far = page.getByTitle("Khabarovsk", { exact: true });
      const covered = async () => {
        const pin = await far.boundingBox();
        const buttons = await controls.boundingBox();
        if (!pin || !buttons) return true;
        return (
          pin.x < buttons.x + buttons.width &&
          buttons.x < pin.x + pin.width &&
          pin.y < buttons.y + buttons.height &&
          buttons.y < pin.y + pin.height
        );
      };
      await expect(far).toBeVisible();
      await expect.poll(covered).toBe(false);
      const place = async () => (await paris.boundingBox())?.x ?? 0;
      const fitted = await place();

      // By its buttons, which a keyboard reaches: east, and the pin goes west.
      await controls.getByRole("button", { name: "Move east" }).focus();
      await page.keyboard.press("Enter");
      await expect(reset).toBeEnabled();
      expect(await place()).toBeLessThan(fitted);
      await reset.click();
      await expect(reset).toBeDisabled();
      expect(await place()).toBeCloseTo(fitted, 0);

      // By dragging: the map follows the pointer.
      const sheet = paris.locator("..");
      const box = (await sheet.boundingBox()) ?? {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
      };
      const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await page.mouse.move(middle.x, middle.y);
      await page.mouse.down();
      await page.mouse.move(middle.x - 60, middle.y, { steps: 4 });
      await page.mouse.up();
      await expect(reset).toBeEnabled();
      expect(await place()).toBeLessThan(fitted);
      await reset.click();

      // By the wheel: closer, and the page itself does not scroll.
      await page.mouse.move(middle.x, middle.y);
      await page.mouse.wheel(0, -120);
      await expect(reset).toBeEnabled();
      await reset.click();
      await expect(reset).toBeDisabled();

      // Out past the whole world, the map keeps its shape: a tile stays
      // as wide as it is high.
      const out = controls.getByRole("button", { name: "Zoom out" });
      for (let step = 0; step < 8; step += 1) await out.click();
      const tile = sheet.locator("img").first();
      const skew = async () => {
        const drawn = await tile.boundingBox();
        return drawn ? Math.abs(drawn.width - drawn.height) : Infinity;
      };
      await expect.poll(skew).toBeLessThan(1);
      await reset.click();
      await expect(reset).toBeDisabled();

      // A press that does not drag is still a click: the pin opens its row.
      await paris.click();
      await expect(
        page.getByRole("complementary", { name: "Row details" }),
      ).toBeVisible();
      expect(await accessibilityViolations(page)).toEqual([]);

      // On a phone they stand under the map.
      await page.keyboard.press("Escape");
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(far).toBeVisible();
      await expect(controls).toBeInViewport({ ratio: 1 });
      await expect.poll(covered).toBe(false);
      await controls.getByRole("button", { name: "Zoom in" }).click();
      await expect(reset).toBeEnabled();
      expect(await accessibilityViolations(page)).toEqual([]);
      await page.setViewportSize({ width: 1280, height: 720 });
    } finally {
      await send(page, "admin.updateSettings", {
        mapTileUrl: null,
        mapTileCredit: null,
      });
    }
    expect(blocked).toEqual([]);
  });
});

// On a touch screen what is typed is at least 16 px: an iPhone zooms the
// page into a field whose text is smaller as it takes the keyboard, and
// leaves it zoomed.
test.describe("a touch screen", () => {
  test.use({ hasTouch: true });

  test("a phone types in text it does not zoom into", async ({ page }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Touch User");
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    await addField(page, tableId, {
      name: "due",
      label: "Due",
      fieldType: "date",
    });
    await send(page, "rows.insertMany", { tableId, rows: [{ name: "Order" }] });
    // A phone's width: the rows are cards, and a row covers the page.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();

    await page.getByRole("button", { name: "Order", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Row details" });
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Edit Notes" }).click();
    const notes = panel.getByRole("textbox", { name: "Notes" });
    await expect(notes).toBeFocused();
    expect(await textSize(notes)).toBeGreaterThanOrEqual(16);
    await page.keyboard.press("Escape");
    await panel.getByRole("button", { name: "Edit Due" }).click();
    const day = panel.getByRole("spinbutton", { name: /day/i });
    await expect(day).toBeFocused();
    expect(await textSize(day)).toBeGreaterThanOrEqual(16);
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(blocked).toEqual([]);
  });
});

// A notice pressed takes the keyboard. It gives it back as it goes away, unless
// one has gone on to something else: what one types then goes there.
test("the keyboard stays in the cell one goes to from a notice", async ({
  page,
}) => {
  await signUpWithTable(page, "Notice Reader");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 6 }, (_, index) => ({
      name: `Row ${String(index + 1)}`,
    })),
  });
  const names = page.locator('[role="gridcell"][data-column="name"]');
  const search = page.getByLabel("Search this view");
  const notices = page.locator("[data-sonner-toast]");
  const deleteLast = async (left: number) => {
    await names.last().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete row" }).click();
    await expect(names).toHaveCount(left);
  };
  await expect(names).toHaveCount(6);

  // One closed and another still there: a cell is being written in as the last
  // of them goes.
  await deleteLast(5);
  await deleteLast(4);
  await expect(notices).toHaveCount(2);
  await search.click();
  await notices
    .first()
    .getByRole("button", { name: "Close the notice" })
    .click();
  await names.first().click();
  await page.keyboard.type("Ty");
  await expect(notices).toHaveCount(0);
  await page.keyboard.type("ped");
  await page.keyboard.press("Enter");
  await expect(names.first()).toHaveText("Typed");

  // Gone on to from the notice itself, before it goes.
  await deleteLast(3);
  await search.click();
  await notices.getByText("1 row deleted").click();
  await names.first().click();
  await page.keyboard.type("Again");
  await page.keyboard.press("Enter");
  await expect(names.first()).toHaveText("Again");
  await expect(search).toHaveValue("");

  // Nowhere else to be, one is where one was.
  await expect(notices).toHaveCount(0);
  await deleteLast(2);
  await search.click();
  await notices.getByRole("button", { name: "Close the notice" }).click();
  await expect(notices).toHaveCount(0);
  await expect(search).toBeFocused();
});

// What a dialog edits has a history, which comes after the dialog: drawn above
// its buttons, it took "Save" from under a button already pressed, and the
// click reached nothing.
test("a dialog's button stays under the pointer as its history comes", async ({
  page,
}) => {
  await signUpWithTable(page, "Quick Hand");
  /** Presses "Save", has the history come, and lets the button go. */
  const saveAsItComes = async (
    dialog: Locator,
    answer: () => Promise<void>,
  ) => {
    await dialog.getByRole("button", { name: "Save", exact: true }).hover();
    await page.mouse.down();
    await answer();
    await expect(dialog.getByRole("region", { name: "Earlier" })).toBeVisible();
    await page.mouse.up();
    await expect(dialog).toBeHidden();
  };

  const field = await holdReplies(page, /^catalog\.earlier$/);
  await page.getByRole("button", { name: "Name field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  const settings = page.getByRole("dialog", { name: "Edit field" });
  await settings.getByLabel("Field name").fill("Title");
  await saveAsItComes(settings, field);
  await expect(
    page.getByRole("button", { name: "Title field menu" }),
  ).toBeVisible();

  const base = await holdReplies(page, /^catalog\.earlier$/);
  await page
    .getByRole("button", { name: "Actions for Lab", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const rename = page.getByRole("dialog", { name: "Rename base" });
  await rename.getByLabel("Base name").fill("Workshop");
  await saveAsItComes(rename, base);
  await expect(
    page.getByRole("button", { name: "Actions for Workshop", exact: true }),
  ).toBeVisible();
});
