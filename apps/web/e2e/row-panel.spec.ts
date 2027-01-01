/**
 * Writing in the panel of a row: a long text where it is clicked, and the
 * fields one after the other from the keyboard.
 */
import { expect, test, type Locator, type Page } from "./journey";
import { accessibilityViolations, allSent, signUpWithTable } from "./setup.ts";

/** One call of the API as the page's own session. */
async function send<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

const panelOf = (page: Page) =>
  page.getByRole("complementary", { name: "Row details" });
const edit = (panel: Locator, field: string) =>
  panel.getByRole("button", { name: `Edit ${field}`, exact: true });

/** A table with these fields and one row, its address with the row open. */
async function open(
  page: Page,
  name: string,
  fields: object[],
  values: Record<string, unknown>,
) {
  await signUpWithTable(page, name);
  const tableId = /\/t\/([0-9a-f-]+)/.exec(page.url())?.[1] ?? "";
  for (const field of fields) {
    await send(page, "catalog.addColumn", { tableId, ...field });
  }
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Alpha", ...values }],
  });
  await page.goto(`${page.url().split("?")[0] ?? ""}?row=${ids[0] ?? ""}`);
  await expect(panelOf(page)).toBeVisible();
  return { tableId };
}

const LINES = Array.from(
  { length: 40 },
  (_, line) =>
    `Line ${String(line + 1)} tells of the house, and of its garden.`,
);
const NOTES = LINES.join("\n");

/** What of a text area is chosen, and its height. */
const written = (area: Locator) =>
  area.evaluate((element: HTMLTextAreaElement) => ({
    from: element.selectionStart,
    to: element.selectionEnd,
    high: element.offsetHeight,
    top: element.getBoundingClientRect().top,
  }));

/** The point of the page just before these words, drawn in one piece. */
const pointBefore = (drawn: Locator, words: string) =>
  drawn.evaluate((element, sought) => {
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const at = node.textContent?.indexOf(sought) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const { left, top, height } = range.getBoundingClientRect();
      return { x: left + 1, y: top + height / 2 };
    }
    throw new Error(`"${sought}" is not drawn`);
  }, words);

test("a long text is written where it is clicked, and given back on Escape", async ({
  page,
}) => {
  const { tableId } = await open(page, "Long Writer", [], { notes: NOTES });
  const panel = panelOf(page);
  const notes = panel.getByRole("textbox", { name: "Notes", exact: true });
  const notice = page.getByText("What you were typing was not saved.");

  // The caret is where the click was, and the words do not move under it.
  const seventh = panel.getByText("Line 7 tells");
  await expect(seventh).toBeVisible();
  const point = await pointBefore(seventh, "Line 7 tells");
  await page.mouse.click(point.x, point.y);
  await expect(notes).toBeFocused();
  const line = NOTES.indexOf("Line 7 ");
  expect(await written(notes)).toMatchObject({ from: line, to: line });
  await page.keyboard.type("New ");
  await expect(notes).toHaveValue(NOTES.replace("Line 7 ", "New Line 7 "));

  // Escape gives back what was typed, and the keyboard stays on the field.
  await page.keyboard.press("Escape");
  await expect(notice).toBeVisible();
  await expect(edit(panel, "Notes")).toBeFocused();
  await expect(panel.getByText("New Line 7")).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Close the notice" }).click();
  await expect(notice).toHaveCount(0);

  // Unchanged, it closes without a word; from the keyboard the caret is at
  // the end, and what is typed goes after the rest.
  await edit(panel, "Notes").focus();
  await page.keyboard.press("Enter");
  await expect(notes).toBeFocused();
  expect(await written(notes)).toMatchObject({
    from: NOTES.length,
    to: NOTES.length,
  });
  await page.keyboard.press("Escape");
  await expect(edit(panel, "Notes")).toBeFocused();
  await expect(notice).toHaveCount(0);
  await page.keyboard.press("Enter");
  await page.keyboard.type(" The end.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(edit(panel, "Notes")).toBeFocused();
  await expect.poll(() => allSent(page)).toBe(true);
  const read = await page.request.get(
    `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
  );
  expect(await read.text()).toContain(JSON.stringify(`${NOTES} The end.`));

  // A value of one line is chosen whole, to be typed over.
  await panel.getByText("Alpha", { exact: true }).click();
  const named = panel.getByRole("textbox", { name: "Name", exact: true });
  await expect(named).toBeFocused();
  expect(await written(named)).toMatchObject({ from: 0, to: 5 });
  await page.keyboard.type("Beta");
  await page.keyboard.press("Escape");
  await expect(edit(panel, "Name")).toBeFocused();
  await expect(notice).toHaveCount(0);
  await expect(panel.getByText("Alpha", { exact: true })).toBeVisible();

  // The same in the grid's cell, from a double click and from the keyboard.
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await expect(panel).toHaveCount(0);
  const cell = page.locator('[role="gridcell"][data-column="notes"]').first();
  const typed = cell.getByRole("textbox", { name: "Notes" });
  const word = await pointBefore(cell, "tells");
  await page.mouse.dblclick(word.x, word.y);
  await expect(typed).toBeFocused();
  const tells = NOTES.indexOf("tells");
  expect(await written(typed)).toMatchObject({ from: tells, to: tells });
  expect((await written(typed)).high).toBeLessThanOrEqual(320);
  // A word chosen in the editor by another double click stays chosen.
  const second = await typed.boundingBox();
  await page.mouse.dblclick((second?.x ?? 0) + 20, (second?.y ?? 0) + 16);
  expect(
    await typed.evaluate((area: HTMLTextAreaElement) =>
      area.value.slice(area.selectionStart, area.selectionEnd).trim(),
    ),
  ).toBe("Line");
  await page.keyboard.press("Escape");
  await expect(typed).toHaveCount(0);
  await expect(notice).toHaveCount(0);
  await page.keyboard.press("F2");
  await expect(typed).toBeFocused();
  expect((await written(typed)).from).toBe(`${NOTES} The end.`.length);
  await page.keyboard.type("!");
  await page.keyboard.press("Escape");
  await expect(notice).toBeVisible();
  await expect(page.getByRole("grid")).toBeFocused();
});

test("a long text's editor grows with it, to the room there is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, "Growing Text", [], { notes: "One line" });
  const panel = panelOf(page);
  const notes = panel.getByRole("textbox", { name: "Notes", exact: true });
  const high = async () => (await written(notes)).high;
  const status = edit(panel, "Status");

  await edit(panel, "Notes").focus();
  await page.keyboard.press("Enter");
  await expect(notes).toBeFocused();
  const short = await high();
  expect(short).toBeLessThan(100);
  await notes.fill(LINES.slice(0, 12).join("\n"));
  const taller = await high();
  expect(taller).toBeGreaterThan(short + 100);
  // What is under it goes down as it grows, and is never covered.
  const below = async () => (await status.boundingBox())?.y ?? 0;
  const { top } = await written(notes);
  expect(await below()).toBeGreaterThan(top + taller);

  // Beside the view it stops at half the window; enlarged, it takes the most
  // of it, and what it holds is scrolled past that.
  await notes.fill(NOTES);
  expect(await high()).toBeLessThanOrEqual(451);
  expect(await high()).toBeGreaterThan(taller);
  await page.keyboard.press("ControlOrMeta+Enter");
  await panel.getByRole("button", { name: "Enlarge" }).click();
  await edit(panel, "Notes").focus();
  await page.keyboard.press("Enter");
  await expect(notes).toBeFocused();
  const whole = await written(notes);
  expect(whole.high).toBeGreaterThan(600);
  await expect(notes).toBeInViewport({ ratio: 0.95 });
  expect(await accessibilityViolations(page)).toEqual([]);

  // A phone keeps room for its own keyboard.
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  const page390 = page.getByRole("dialog", { name: "Row details" });
  await edit(page390, "Notes").click();
  const small = page390.getByRole("textbox", { name: "Notes", exact: true });
  await expect(small).toBeFocused();
  expect((await written(small)).high).toBeLessThanOrEqual(423);
  expect(await accessibilityViolations(page)).toEqual([]);
});

test("Tab goes from field to field, and on past the last one", async ({
  page,
}) => {
  const { tableId } = await open(
    page,
    "Tab Walker",
    [
      { name: "photos", label: "Photos", fieldType: "attachment" },
      { name: "paid", label: "Paid", fieldType: "boolean" },
      {
        name: "shout",
        label: "Shout",
        fieldType: "formula",
        formulaSource: "UPPER({Name})",
      },
      { name: "due", label: "Due", fieldType: "date" },
      { name: "code", label: "Code", fieldType: "text" },
    ],
    { notes: "As it was", status: null },
  );
  const views = await page.request.get(
    `/trpc/catalog.views?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
  );
  const viewId = /"id":"([0-9a-f-]{36})"/.exec(await views.text())?.[1] ?? "";
  await send(page, "catalog.updateView", {
    viewId,
    patch: { hiddenFields: ["code"] },
  });
  await page.reload();
  const panel = panelOf(page);
  const focused = page.locator(":focus");
  const field = (name: string) =>
    panel.getByRole("textbox", { name, exact: true });

  // Each value is saved as it is left, however slow the server is to say so.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/trpc/rows.updateMany**", async (route) => {
    await held;
    await route.continue();
  });
  await edit(panel, "Name").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Beta");
  await page.keyboard.press("Tab");
  await expect(field("Notes")).toBeFocused();
  await page.keyboard.type(", and more");
  await page.keyboard.press("Tab");
  await expect(field("Search an option")).toBeFocused();
  release();
  await page.keyboard.press("Tab");
  await expect(
    panel.getByRole("button", { name: "Add a file" }).first(),
  ).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Tab");
  // A box is come to, to be ticked or not: nothing opens, nothing changes.
  const paid = panel.getByRole("checkbox", { name: "Paid" });
  await expect(paid).toBeFocused();
  await expect(paid).not.toBeChecked();
  await page.keyboard.press("Space");
  await expect(paid).toBeChecked();
  // The computed field is passed over.
  await page.keyboard.press("Tab");
  await expect(panel.getByRole("spinbutton", { name: /day/i })).toBeFocused();
  // Nor does it open the folded ones: past the last, the keyboard goes on.
  await page.keyboard.press("Tab");
  await expect(panel.getByRole("button", { name: /hidden/i })).toBeFocused();
  await expect(panel.getByRole("spinbutton")).toHaveCount(0);

  // Back the same way, from the last one.
  await edit(panel, "Due").focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("spinbutton", { name: /day/i })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(paid).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    panel.getByRole("button", { name: "Add a file" }).first(),
  ).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(field("Notes")).toHaveValue("As it was, and more");
  await page.keyboard.press("Shift+Tab");
  await expect(field("Name")).toBeFocused();
  await expect(field("Name")).toHaveValue("Beta");
  // Before the first, it is out of the fields.
  await page.keyboard.press("Shift+Tab");
  await expect(
    panel.getByRole("button", { name: "Close", exact: true }),
  ).toBeFocused();

  // Saved with Enter, the keyboard is on the field and Tab opens the next.
  await edit(panel, "Name").focus();
  await page.keyboard.press("Enter");
  await expect(field("Name")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(edit(panel, "Name")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(field("Notes")).toBeFocused();
  // Left with Escape, Tab is the page's: it goes to the next control.
  await page.keyboard.press("Escape");
  await expect(edit(panel, "Notes")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(focused).toHaveAccessibleName(/Status/);
  await expect(
    panel.getByRole("textbox", { name: "Search an option" }),
  ).toHaveCount(0);
  await expect.poll(() => allSent(page)).toBe(true);
});

/** Lets files go over an element; says whether the page kept them. */
const drop = (where: Locator, files: string[]) =>
  where.evaluate((place, names) => {
    const dataTransfer = new DataTransfer();
    for (const name of names)
      dataTransfer.items.add(
        new File([`In ${name}`], name, { type: "text/plain" }),
      );
    const tell = (type: string) =>
      !place.dispatchEvent(
        new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }),
      );
    tell("dragenter");
    return tell("dragover") && tell("drop");
  }, files);

test("files dropped on their field join those it holds", async ({ page }) => {
  await open(
    page,
    "Panel Files",
    [{ name: "papers", label: "Papers", fieldType: "attachment" }],
    { notes: "As it was" },
  );
  const panel = panelOf(page);
  const label = panel.getByText("Papers", { exact: true }).first();
  const files = panel.getByRole("button", { name: /\.txt$/ });

  // Its editor closed, while the server is long to take them.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/attachments?**", async (route) => {
    await held;
    await route.continue();
  });
  expect(await drop(label, ["north.txt", "south.txt"])).toBe(true);
  await expect(
    label.locator("xpath=..").getByRole("status", { name: "Loading" }),
  ).toBeVisible();
  expect(await allSent(page)).toBe(false);
  release();
  await expect(files).toHaveCount(2);
  await expect.poll(() => allSent(page)).toBe(true);
  await page.unroute("**/api/attachments?**");

  // Its editor open, on the list and beside it: one more each time.
  await edit(panel, "Papers").click();
  const add = label
    .locator("xpath=../..")
    .getByRole("button", { name: "Add a file" });
  await expect(add).toBeVisible();
  expect(await drop(add, ["east.txt"])).toBe(true);
  await expect(
    panel.getByRole("button", { name: "Remove east.txt" }),
  ).toBeVisible();
  expect(await drop(label, ["west.txt"])).toBe(true);
  await expect(
    panel.getByRole("button", { name: "Remove west.txt" }),
  ).toBeVisible();
  await expect(panel.getByRole("button", { name: /^Remove / })).toHaveCount(4);
  expect(await accessibilityViolations(page)).toEqual([]);
  // From a button without a tooltip, which takes the first Escape.
  await add.focus();
  await page.keyboard.press("Escape");
  await expect(add).toHaveCount(0);

  // Refused, it is said, and the field keeps what it held.
  await page.route("**/api/attachments?**", (route) =>
    route.fulfill({ status: 413, json: {} }),
  );
  expect(await drop(label, ["heavy.txt"])).toBe(true);
  await expect(page.getByText(/heavy\.txt/)).toBeVisible();
  await expect(files).toHaveCount(4);

  // Elsewhere in the panel the page stays, with what is being typed in it.
  await edit(panel, "Notes").focus();
  await page.keyboard.press("Enter");
  const notes = panel.getByRole("textbox", { name: "Notes", exact: true });
  await page.keyboard.type(", and more");
  for (const beside of [
    notes,
    panel.getByText("Status", { exact: true }).first(),
    panel,
  ])
    expect(await drop(beside, ["lost.txt"])).toBe(true);
  await expect(notes).toHaveValue("As it was, and more");
  await expect(files).toHaveCount(4);
});
