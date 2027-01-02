/**
 * What is said of one cell, and what it held (ADR 0248): from the cell's
 * menu, from the keyboard, and from the row's panel.
 */
import { expect, test, type Page } from "./journey";
import { accessibilityViolations, allSent, signUpWithTable } from "./setup.ts";

/** One call of the API as the page's own session. */
async function send<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

/** One read of the API, as the page's own session. */
async function read<T>(page: Page, path: string, input: unknown): Promise<T> {
  const response = await page.request.get(
    `/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input))}`,
  );
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

const cellOf = (page: Page, row: string, column: string) =>
  page
    .getByRole("row")
    .filter({ hasText: row })
    .locator(`[role="gridcell"][data-column="${column}"]`);
const panelOf = (page: Page) =>
  page.getByRole("complementary", { name: "Row details" });

/** A table of two rows, the first one's notes written, then corrected. */
async function open(page: Page, name: string) {
  await signUpWithTable(page, name);
  const tableId = /\/t\/([0-9a-f-]+)/.exec(page.url())?.[1] ?? "";
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Alpha", notes: "First" }, { name: "Bravo" }],
  });
  const rowId = ids[0] ?? "";
  const write = (values: Record<string, string>) =>
    send(page, "rows.updateMany", { tableId, updates: [{ rowId, values }] });
  await write({ name: "Alpha 1" });
  await write({ notes: "Second" });
  await page.reload();
  await expect(cellOf(page, "Alpha 1", "notes")).toHaveText("Second");
  return { tableId, rowId };
}

test("a cell is commented from its menu, marked while the thread is open", async ({
  page,
}) => {
  await open(page, "Cell Notes");
  const cell = cellOf(page, "Alpha 1", "notes");
  const panel = panelOf(page);
  const mark = cell.locator("[data-commented]");
  await expect(mark).toHaveCount(0);

  await cell.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Comment on this cell…" }).click();
  // The keyboard is in the box, on that cell.
  const box = panel.getByRole("textbox", { name: "Comment on Notes" });
  await expect(box).toBeFocused();
  await expect(panel.getByLabel("About")).toHaveValue("notes");
  await page.keyboard.type("Which one is right?");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(panel.getByText("Which one is right?")).toBeVisible();
  await expect(mark).toBeVisible();
  await expect(cell).toHaveAccessibleName("Notes: Second, 1 comment");
  expect(await accessibilityViolations(page)).toEqual([]);

  // The whole row's comments say what each is about.
  await panel.getByLabel("About").selectOption({ label: "The whole row" });
  await expect(panel.getByText("On Notes", { exact: true })).toBeVisible();
  // Another field's have none.
  await panel.getByLabel("About").selectOption({ label: "Name" });
  await expect(panel.getByText("No comments")).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("grid")).toBeFocused();

  // Found again from the cell, and settled: the mark goes.
  await cell.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Comments on this cell (1)" })
    .click();
  await expect(panel.getByText("Which one is right?")).toBeVisible();
  await panel.getByRole("button", { name: "Resolve" }).click();
  await expect(panel.getByRole("button", { name: "Reopen" })).toBeVisible();
  await expect(mark).toHaveCount(0);
  await expect(cell).toHaveAccessibleName("Notes: Second");
});

test("a cell is commented from the keyboard, and from the row's panel", async ({
  page,
}) => {
  await open(page, "Cell Keys");
  const panel = panelOf(page);
  await cellOf(page, "Bravo", "name").click();
  await page.keyboard.press("Shift+F2");
  await expect(
    panel.getByRole("textbox", { name: "Comment on Name" }),
  ).toBeFocused();
  await page.keyboard.type("Begun");
  // What was begun on a cell is found again on it.
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await cellOf(page, "Bravo", "status").click();
  await page.keyboard.press(" ");
  await expect(
    panel.getByRole("textbox", { name: "Comment on Name" }),
  ).toHaveValue("Begun");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(panel.getByText("Begun", { exact: true })).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "1 comment on Name" }),
  ).toBeVisible();

  // From a field's own line, another tab open.
  await panel.getByRole("tab", { name: "History" }).click();
  await panel.getByText("Status", { exact: true }).first().hover();
  await panel.getByRole("button", { name: "Comment on Status" }).click();
  const onStatus = panel.getByRole("textbox", { name: "Comment on Status" });
  await expect(onStatus).toBeFocused();

  // Words begun as a reply, taken to another field, answer that thread no more.
  await panel.getByLabel("About").selectOption({ label: "Name" });
  await panel.getByRole("button", { name: "Reply" }).click();
  await page.keyboard.type("For its status");
  await expect(panel.getByText(/^Reply to/)).toBeVisible();
  await panel.getByLabel("About").selectOption({ label: "Status" });
  await expect(onStatus).toHaveValue("For its status");
  await expect(panel.getByText(/^Reply to/)).toHaveCount(0);
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "1 comment on Status" }),
  ).toBeVisible();
});

/** A picture of one pixel, as a capture of the screen is pasted. */
const SHOT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("a comment carries a picture pasted and a file chosen, and lets them go", async ({
  page,
}) => {
  await open(page, "Comment Files");
  const panel = panelOf(page);
  await cellOf(page, "Bravo", "name").click();
  await page.keyboard.press(" ");
  const box = panel.getByRole("textbox", { name: "Comment" });
  const comment = panel.getByRole("button", { name: "Comment", exact: true });
  await expect(comment).toBeDisabled();
  // Two captures one after the other: the second does not wait for the first.
  await box.evaluate((field, bytes) => {
    const shot = Uint8Array.from(atob(bytes), (char) => char.charCodeAt(0));
    for (const name of ["image.png", "wrong.png"]) {
      const held = new DataTransfer();
      held.items.add(new File([shot], name, { type: "image/png" }));
      // Firefox takes nothing from the clipboard an event is made with.
      const paste = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(paste, "clipboardData", { value: held });
      field.dispatchEvent(paste);
    }
  }, SHOT);
  await expect(panel.getByText("image.png")).toBeVisible();
  await panel.getByRole("button", { name: "Remove wrong.png" }).click();
  await expect(panel.getByText("wrong.png")).toHaveCount(0);
  await expect(box).toBeFocused();
  // It says something without a word, and a file is chosen beside it.
  await expect(comment).toBeEnabled();
  const choose = (name: string, words: string) =>
    panel.locator('input[type="file"]').setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from(words),
    });
  await choose("notes.txt", "North is up");
  await expect(panel.getByText("notes.txt")).toBeVisible();
  // Those refused are all named, and the keyboard stays where they were asked.
  const add = panel.getByRole("button", { name: "Add a file" });
  const chooser = page.waitForEvent("filechooser");
  await add.focus();
  await page.keyboard.press("Enter");
  await (
    await chooser
  ).setFiles(
    ["none.txt", "nothing.txt"].map((name) => ({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from(""),
    })),
  );
  await expect(panel.getByRole("alert").locator("p")).toHaveText([
    "“none.txt” was not kept. This file is empty.",
    "“nothing.txt” was not kept. This file is empty.",
  ]);
  await expect(add).toBeFocused();
  await box.fill("What I see");
  expect(await accessibilityViolations(page)).toEqual([]);
  await comment.click();
  const said = panel.getByRole("listitem").filter({ hasText: "What I see" });
  const picture = said.getByRole("button", { name: "Preview: image.png" });
  await expect(picture).toBeVisible();
  await expect(box).toHaveValue("");
  await expect(panel.getByRole("button", { name: /^Remove / })).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Read large, one after the other; closed, the panel stays.
  await picture.click();
  const preview = page.getByRole("dialog", { name: "image.png" });
  await expect(preview.getByRole("img", { name: "image.png" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("dialog", { name: "notes.txt" }).getByText("North is up"),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(said).toBeVisible();

  // Corrected: one goes, the other stays.
  await said.getByRole("button", { name: "Edit" }).click();
  await panel.getByRole("button", { name: "Remove image.png" }).click();
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(picture).toHaveCount(0);
  const kept = said.getByRole("button", { name: "Preview: notes.txt" });
  await expect(kept).toBeVisible();

  // Deleted, it lets the file go: nobody reads it any more.
  const { comments } = await read<{
    comments: Array<{ files: Array<{ key: string }> }>;
  }>(page, "rows.comments", {
    tableId: /\/t\/([0-9a-f-]+)/.exec(page.url())?.[1] ?? "",
    rowId: new URL(page.url()).searchParams.get("row") ?? "",
  });
  const file = `/api/attachments/${comments[0]?.files[0]?.key ?? ""}`;
  expect((await page.request.get(file)).status()).toBe(200);
  await said.getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("dialog", { name: "Delete this comment?" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(panel.getByText("Comment deleted")).toBeVisible();
  await expect(kept).toHaveCount(0);
  expect((await page.request.get(file)).status()).toBe(404);
});

test("a file sent for a comment waits for it, on its row and its field", async ({
  page,
}) => {
  const { tableId } = await open(page, "Files Waiting");
  const panel = panelOf(page);
  await cellOf(page, "Bravo", "name").click();
  await page.keyboard.press(" ");
  const about = panel.getByLabel("About");
  await about.selectOption({ label: "Notes" });
  const comment = panel.getByRole("button", { name: "Comment", exact: true });

  // On its way, whichever tab is looked at: the comment does not leave without it.
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (arrive = resolve));
  await page.route("**/api/attachments?*", async (route) => {
    await held;
    await route.continue();
  });
  await panel.locator('input[type="file"]').setInputFiles({
    name: "north.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("North is up"),
  });
  await panel.getByRole("tab", { name: "History" }).click();
  await panel.getByRole("tab", { name: "Comments" }).click();
  const box = panel.getByRole("textbox", { name: "Comment on Notes" });
  await box.fill("Look");
  await expect(comment).toBeDisabled();
  arrive();
  const file = panel.getByRole("button", { name: "Remove north.txt" });
  await expect(file).toBeVisible();
  await expect(comment).toBeEnabled();

  // Without a word it is still a comment begun on that field, found again there.
  await box.fill("");
  await panel.getByRole("button", { name: "Previous row" }).click();
  await about.selectOption({ label: "The whole row" });
  await expect(file).toHaveCount(0);
  await panel.getByRole("button", { name: "Next row" }).click();
  await expect(file).toBeVisible();
  await expect(about).toHaveValue("notes");

  // Its row deleted by someone else: what was sent is said, for it to be sent again.
  const rowId = new URL(page.url()).searchParams.get("row") ?? "";
  await send(page, "rows.deleteMany", { tableId, rowIds: [rowId] });
  await expect(
    panel.getByText("Files your comment carried: north.txt"),
  ).toBeVisible();
});

test("a row's comments are followed, and no longer", async ({ page }) => {
  await open(page, "Row Follower");
  const panel = panelOf(page);
  await cellOf(page, "Bravo", "name").click();
  await page.keyboard.press(" ");
  const follow = panel.getByRole("button", { name: "Follow" });
  await expect(follow).toHaveAttribute("aria-pressed", "false");
  await follow.focus();
  await page.keyboard.press("Enter");
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await expect(
    panel.getByText("You are told of every comment on this row."),
  ).toBeVisible();
  await expect(follow).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Kept, and of the row, not of one of its fields.
  await page.reload();
  await expect(follow).toHaveAttribute("aria-pressed", "true");
  await panel.getByLabel("About").selectOption({ label: "Name" });
  await expect(follow).toHaveCount(0);
  await panel.getByLabel("About").selectOption({ label: "The whole row" });
  await follow.click();
  await expect(follow).toHaveAttribute("aria-pressed", "false");
});

test("a cell's history holds what changed it alone, and puts a value back", async ({
  page,
}) => {
  await open(page, "Cell Past");
  const cell = cellOf(page, "Alpha 1", "notes");
  await cell.click({ button: "right" });
  await page.getByRole("menuitem", { name: "History of this cell" }).click();
  const panel = panelOf(page);
  const history = panel.getByRole("tabpanel", { name: "History" });
  await expect(panel.getByLabel("About")).toHaveValue("notes");
  // Corrected, and first written with its row; the name's change is not here.
  await expect(history.getByRole("listitem").getByText("First")).toHaveCount(2);
  await expect(history.getByText("created the row")).toBeVisible();
  await expect(history).not.toContainText("Alpha 1");
  await expect(
    history.getByRole("button", { name: "Put the row back" }),
  ).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  await history.getByRole("button", { name: "Put this value back" }).click();
  await expect(cell).toHaveText("First");
  await expect(history.getByText("put back")).toBeVisible();
  // The whole row's own history is a choice away.
  await panel.getByLabel("About").selectOption({ label: "The whole row" });
  await expect(history).toContainText("Alpha 1");
});

// An identifier of twenty digits inside a document: the page's own numbers
// would round it, and two that differ by their last digit would read the same.
test("a row's history shows a document's numbers digit for digit, and names the field", async ({
  page,
}) => {
  const { tableId, rowId } = await open(page, "Json Past");
  await send(page, "catalog.addColumn", {
    tableId,
    name: "document",
    label: "Document",
    fieldType: "json",
  });
  const one = '{"id": 12345678901234567890}';
  const other = '{"id": 12345678901234567891}';
  for (const document of [one, other]) {
    await send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId, values: { document } }],
    });
  }
  await page.reload();
  const cell = cellOf(page, "Alpha 1", "document");
  await expect(cell).toHaveText(other);
  await cell.click({ button: "right" });
  await page.getByRole("menuitem", { name: "History of this cell" }).click();
  const history = panelOf(page).getByRole("tabpanel", { name: "History" });
  await expect(history).toContainText(one);
  await expect(history).toContainText(other);
  await expect(history).not.toContainText("12345678901234567000");
  await history
    .getByRole("button", { name: "Put this value back" })
    .first()
    .click();
  await expect(cell).toHaveText(one);
});

test("a phone's row says what is said of each field", async ({ page }) => {
  const { tableId, rowId } = await open(page, "Cell Phone");
  await send(page, "rows.addComment", {
    tableId,
    rowId,
    body: "Too short",
    field: "notes",
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`${page.url().split("?")[0] ?? ""}?row=${rowId}`);
  const sheet = page.getByRole("dialog", { name: "Row details" });
  await sheet.getByRole("button", { name: "1 comment on Notes" }).click();
  await expect(sheet.getByText("Too short")).toBeVisible();
  await expect(
    sheet.getByRole("textbox", { name: "Comment on Notes" }),
  ).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);
});

test("a comment begun is asked about before the page is left", async ({
  page,
}) => {
  const { tableId, rowId } = await open(page, "Half Said");
  await page.goto(`${page.url().split("?")[0] ?? ""}?row=${rowId}`);
  const panel = panelOf(page);
  const box = panel.getByRole("textbox", { name: "Comment", exact: true });
  const sends = panel.getByRole("button", { name: "Comment", exact: true });
  await expect(box).toBeVisible();
  expect(await allSent(page)).toBe(true);

  // Begun, then sent.
  await box.fill("Half a thought");
  expect(await allSent(page)).toBe(false);
  // The panel closed on it, it is kept still, and would be lost still.
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel).toHaveCount(0);
  expect(await allSent(page)).toBe(false);
  await cellOf(page, "Alpha 1", "name").click();
  await page.keyboard.press(" ");
  await expect(box).toHaveValue("Half a thought");
  // Refused, it is neither sent nor lost.
  await page.route("**/trpc/rows.addComment**", (route) => route.abort());
  await sends.click();
  await expect(page.getByText(/connection/i).first()).toBeVisible();
  await expect(box).toHaveValue("Half a thought");
  expect(await allSent(page)).toBe(false);
  await page.unroute("**/trpc/rows.addComment**");
  await sends.click();
  await expect(
    panel.getByText("Half a thought", { exact: true }),
  ).toBeVisible();
  await expect.poll(() => allSent(page)).toBe(true);

  // An answer, and a comment being corrected, no less.
  await panel.getByRole("button", { name: "Reply" }).click();
  expect(await allSent(page)).toBe(true);
  await box.fill("An answer");
  expect(await allSent(page)).toBe(false);
  await box.fill("");
  expect(await allSent(page)).toBe(true);
  await panel.getByRole("button", { name: "Edit", exact: true }).click();
  expect(await allSent(page)).toBe(true);
  const corrected = box.first();
  await corrected.fill("A whole thought");
  expect(await allSent(page)).toBe(false);
  // Left for another tab of the panel, its words are given back.
  await panel.getByRole("tab", { name: "History" }).click();
  await expect(page.getByText("What you typed: A whole thought")).toBeVisible();
  expect(await allSent(page)).toBe(true);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Its row deleted by someone else, a comment is given back in the panel:
  // nothing can be sent any more, and nothing is asked.
  await panel.getByRole("tab", { name: "Comments" }).click();
  await box.fill("Too late");
  expect(await allSent(page)).toBe(false);
  await send(page, "rows.deleteMany", { tableId, rowIds: [rowId] });
  await expect(panel.getByText("What you typed: Too late")).toBeVisible();
  expect(await allSent(page)).toBe(true);
});

test("words left for another comment, or with their row, are given back", async ({
  page,
}) => {
  const { tableId, rowId } = await open(page, "Twice Corrected");
  for (const body of ["First said", "Said after"])
    await send(page, "rows.addComment", { tableId, rowId, body });
  await page.goto(`${page.url().split("?")[0] ?? ""}?row=${rowId}`);
  const panel = panelOf(page);
  const said = (text: string) =>
    panel.getByRole("listitem").filter({ hasText: text });
  const corrects = panel.getByRole("listitem").getByRole("textbox");

  // Another comment corrected in the place of the first.
  await said("First said").getByRole("button", { name: "Edit" }).click();
  await corrects.fill("First said, and at length");
  await said("Said after").getByRole("button", { name: "Edit" }).click();
  await expect(corrects).toHaveValue("Said after");
  await expect(
    page.getByText("What you typed: First said, and at length"),
  ).toBeVisible();
  await expect(said("First said")).toHaveCount(1);
  expect(await allSent(page)).toBe(true);
  // "Edit" on the one being corrected leaves it as it is.
  await corrects.fill("Said after that");
  await said("Said after").getByRole("button", { name: "Edit" }).click();
  await expect(corrects).toHaveValue("Said after that");
  await panel.getByRole("button", { name: "Cancel" }).click();
  await expect(corrects).toHaveCount(0);

  // Its row deleted from the panel, a comment begun goes with it.
  await panel
    .getByRole("textbox", { name: "Comment", exact: true })
    .fill("Begun in vain");
  expect(await allSent(page)).toBe(false);
  await panel.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByText("What you typed: Begun in vain")).toBeVisible();
  await expect.poll(() => allSent(page)).toBe(true);
});

test("an address written in a comment opens in a tab of its own", async ({
  page,
}) => {
  const { tableId, rowId } = await open(page, "Address Giver");
  await send(page, "rows.addComment", {
    tableId,
    rowId,
    body: "See https://example.org/plan?of=it, ask ada@example.org, not javascript:alert(1).",
  });
  await page.goto(`${page.url().split("?")[0] ?? ""}?row=${rowId}`);
  const panel = panelOf(page);
  const links = panel.getByRole("listitem").getByRole("link");
  await expect(links).toHaveText([
    "https://example.org/plan?of=it",
    "ada@example.org",
  ]);
  await expect(links.first()).toHaveAttribute(
    "href",
    "https://example.org/plan?of=it",
  );
  await expect(links.last()).toHaveAttribute("href", "mailto:ada@example.org");
  for (const link of await links.all()) {
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
  }
  await expect(
    panel.getByText("not javascript:alert(1).", { exact: false }),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
});
