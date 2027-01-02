import { writeFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "./journey";
import {
  accessibilityViolations,
  answered,
  readIn,
  signUpWithTable,
} from "./setup.ts";

const tableOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

/** Calls the server as the page's session. */
async function call<Answer = { id: string }>(
  page: Page,
  path: string,
  data: unknown,
): Promise<Answer> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: Answer } }).result.data;
}

type Row = Record<string, unknown> & { id: string };

/** The rows as the server holds them. */
async function readRows(page: Page): Promise<Row[]> {
  const input = encodeURIComponent(
    JSON.stringify({
      tableId: tableOf(page),
      offset: 0,
      limit: 100,
      timeZone: "UTC",
    }),
  );
  const response = await page.request.get(`/trpc/rows.read?input=${input}`);
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: { rows: Row[] } } })
    .result.data.rows;
}

/** What a field holds, row by row, as the server has it. */
const held = async (page: Page, field: string) =>
  (await readRows(page)).map((row) => row[field] ?? null);

/** The names of the files a field holds, row by row. */
const filesIn = async (page: Page, field: string) =>
  (await held(page, field)).map((files) =>
    ((files ?? []) as Array<{ filename: string }>).map(
      ({ filename }) => filename,
    ),
  );

/** Sends a file ahead of the row that will hold it, and gives its key. */
async function upload(
  page: Page,
  field: string,
  file: { name: string; mimeType: string; buffer: Buffer },
): Promise<string> {
  const sent = await page.request.post(
    `/api/attachments?tableId=${tableOf(page)}&field=${field}`,
    { multipart: { file } },
  );
  expect(sent.ok(), await sent.text()).toBe(true);
  return ((await sent.json()) as { key: string }).key;
}

/**
 * Holds back the files of this name until the answer is called: what the page
 * does while one is long to send.
 */
async function holdFile(page: Page, name: string): Promise<() => void> {
  let send = () => {};
  const slow = new Promise<void>((resolve) => {
    send = resolve;
  });
  await page.route("**/api/attachments?**", async (route) => {
    if (route.request().postDataBuffer()?.includes(name)) await slow;
    await route.fallback();
  });
  return () => {
    send();
  };
}

const cell = (page: Page, row: number, field: string) =>
  page.locator(`[role="gridcell"][data-column="${field}"]`).nth(row);

type Carried = { text?: string; html?: string; files?: string[] };

/**
 * Pastes on the sheet, or on `where`, what a clipboard would hold. Only
 * Chromium lets a page write one: the event is the same in the three browsers,
 * and Firefox takes what it holds from its property alone.
 */
async function paste(page: Page, carried: Carried, where?: Locator) {
  await (where ?? page.getByRole("grid")).evaluate(
    (place, { text, html, files }) => {
      const data = new DataTransfer();
      if (text !== undefined) data.setData("text/plain", text);
      if (html !== undefined) data.setData("text/html", html);
      for (const name of files ?? [])
        data.items.add(new File([`In ${name}`], name, { type: "text/plain" }));
      const event = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "clipboardData", { value: data });
      place.dispatchEvent(event);
    },
    carried,
  );
}

/**
 * Drags files over `where` and lets them go there: from outside the page, or
 * from a picture of it, `from`, which a browser carries as a file too. Says
 * whether the page answered for them: left to itself, the browser opens one
 * in its place.
 */
async function drop(
  where: Locator,
  files: string[],
  from?: Locator,
): Promise<boolean> {
  const picture = await from?.elementHandle();
  return where.evaluate(
    (place, { names, picture }) => {
      const dataTransfer = new DataTransfer();
      for (const name of names)
        dataTransfer.items.add(
          new File([`In ${name}`], name, { type: "text/plain" }),
        );
      const send = (type: string, to: Element = place) =>
        !to.dispatchEvent(
          new DragEvent(type, {
            dataTransfer,
            bubbles: true,
            cancelable: true,
          }),
        );
      if (picture) send("dragstart", picture);
      send("dragenter");
      const answered = send("dragover") && send("drop");
      if (picture) send("dragend", picture);
      return answered;
    },
    { names: files, picture },
  );
}

test("a picture pasted over cells leaves them as they are", async ({
  page,
}) => {
  await signUpWithTable(page, "Paula Picture");
  const tableId = tableOf(page);
  await call(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Alpha" }, { name: "Bravo" }, { notes: "Unnamed" }],
  });
  await page.reload();
  await cell(page, 0, "name").click();
  await cell(page, 1, "name").click({ modifiers: ["Shift"] });
  const where = page.getByText(
    "Nothing was added: a file goes into a field of files",
  );
  await paste(page, { files: ["screen.png"] });
  await expect(where).toBeVisible();
  // One copied from a page comes as its address too, and still no text.
  await paste(page, { html: "<img alt=''>", files: ["screen.png"] });
  await expect(where).toHaveCount(2);
  // Nor has what this page cannot read.
  await paste(page, { html: "<hr>" });
  await expect(
    page.getByText("Nothing was pasted: what was copied holds no text"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  expect((await held(page, "name")).slice(0, 2)).toEqual(["Alpha", "Bravo"]);

  // By the keys alone, a text goes where it is pasted.
  await cell(page, 0, "name").click();
  await page.keyboard.press("ControlOrMeta+c");
  await expect(page.getByText("1 cell copied")).toBeVisible();
  await cell(page, 2, "notes").click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect.poll(async () => (await held(page, "notes"))[2]).toBe("Alpha");

  // An empty cell copied empties the one it is pasted on, as it did.
  await cell(page, 2, "name").click();
  await page.keyboard.press("ControlOrMeta+c");
  await cell(page, 1, "name").click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect
    .poll(async () => (await held(page, "name")).slice(0, 2))
    .toEqual(["Alpha", null]);
  // And in another tab, which knows of the copy by the clipboard alone.
  const other = await page.context().newPage();
  await other.goto(page.url());
  await cell(other, 0, "name").click();
  await other.keyboard.press("ControlOrMeta+v");
  await expect
    .poll(async () => (await held(page, "name")).slice(0, 2))
    .toEqual([null, null]);
});

test("files pasted or dropped on a cell join those it holds", async ({
  page,
  browserName,
}) => {
  await signUpWithTable(page, "Fiona Files");
  const tableId = tableOf(page);
  await call(page, "catalog.addColumn", {
    tableId,
    name: "papers",
    label: "Papers",
    fieldType: "attachment",
  });
  await call(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Alpha" }, { name: "Bravo" }],
  });
  await page.reload();
  const names = () => filesIn(page, "papers");
  const papers = cell(page, 0, "papers");

  // Two pasted one after the other: the second waits for the first, which is
  // long to send, and each is a step of its own to undo.
  const send = await holdFile(page, "north.txt");
  await papers.click();
  await paste(page, { files: ["north.txt"] });
  // A folder gives its files with their names beside them.
  await paste(page, {
    text: "east.txt\nwest.txt",
    files: ["east.txt", "west.txt"],
  });
  await expect(papers.getByRole("status", { name: "Saving…" })).toBeVisible();
  expect(await names()).toEqual([[], []]);
  send();
  await expect.poll(names).toEqual([["north.txt", "east.txt", "west.txt"], []]);
  await expect(papers).toContainText("west.txt");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(names).toEqual([["north.txt"], []]);
  await expect(papers).not.toContainText("west.txt");

  // Several cells chosen, they go to the active one alone.
  await papers.click();
  await cell(page, 1, "papers").click({ modifiers: ["Shift"] });
  await paste(page, { files: ["south.txt"] });
  await expect.poll(names).toEqual([["north.txt"], ["south.txt"]]);

  // Dropped on a cell, which is then the one chosen; on its open editor,
  // wherever in it.
  await cell(page, 0, "name").click();
  expect(await drop(cell(page, 1, "papers"), ["low.txt"])).toBe(true);
  await expect.poll(names).toEqual([["north.txt"], ["south.txt", "low.txt"]]);
  await expect(cell(page, 1, "papers")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await papers.dblclick();
  const add = page.getByRole("button", { name: "Add a file" });
  expect(await drop(add, ["high.txt"])).toBe(true);
  await expect.poll(async () => (await names())[0]).toHaveLength(2);
  await expect(add).toBeEnabled();
  await paste(page, { files: ["higher.txt"] }, add);
  await expect.poll(async () => (await names())[0]).toHaveLength(3);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  // Elsewhere, nothing is written, and the page stays where it is.
  const where = page.getByText(
    "Nothing was added: a file goes into a field of files",
  );
  expect(await drop(cell(page, 0, "name"), ["lost.txt"])).toBe(true);
  await expect(where).toBeVisible();
  for (const beside of [
    page.getByRole("columnheader", { name: "Papers" }),
    page.getByRole("button", { name: "Add a row", exact: true }),
    page.getByRole("navigation", { name: "Views" }),
  ])
    expect(await drop(beside, ["lost.txt"])).toBe(true);
  expect((await held(page, "name")).slice(0, 2)).toEqual(["Alpha", "Bravo"]);

  // Let go for real, which Chromium alone lets a journey do: it opens the file
  // where the page does not answer for it, which the end of this one tells.
  if (browserName === "chromium") {
    const file = test.info().outputPath("real.txt");
    await writeFile(file, "In real.txt");
    const browser = await page.context().newCDPSession(page);
    for (const place of [
      page.getByRole("navigation", { name: "Views" }),
      cell(page, 0, "name"),
    ]) {
      const box = await place.boundingBox();
      for (const type of ["dragEnter", "dragOver", "drop"] as const)
        await browser.send("Input.dispatchDragEvent", {
          type,
          x: (box?.x ?? 0) + (box?.width ?? 0) / 2,
          y: (box?.y ?? 0) + (box?.height ?? 0) / 2,
          data: { items: [], files: [file], dragOperationsMask: 1 },
        });
    }
  }

  // One the instance does not take is named, and stops none of the others.
  await page.route("**/api/attachments?**", async (route) => {
    if (!route.request().postDataBuffer()?.includes("tool.bin")) {
      await route.fallback();
      return;
    }
    await route.fulfill({
      status: 400,
      json: { code: "attachment_type_refused", error: "Not allowed" },
    });
  });
  await cell(page, 1, "papers").click();
  const tools = ["1", "2", "3", "4"].map((at) => `${at} tool.bin`);
  await paste(page, { files: [...tools, "last.txt"] });
  // All of them at once, one a line: one after the other, the first were gone.
  await expect(page.getByText(/“1 tool.bin” was not kept/)).toContainText(
    new RegExp(
      tools.map((name) => `“${name}” was not kept.*`).join("\\n"),
      "u",
    ),
  );
  await expect
    .poll(async () => (await names())[1])
    .toEqual(["south.txt", "low.txt", "last.txt"]);

  // Of many it names a few and counts the others: its close button stays in
  // the window, and nothing else puts such a notice away.
  const closes = async (said: string) => {
    const notice = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: said });
    await notice.getByRole("button", { name: "Close the notice" }).click();
    await expect(notice).toHaveCount(0);
  };
  await closes("“4 tool.bin” was not kept");
  const many = Array.from(
    { length: 17 },
    (_, at) => `a picture of the workshop, number ${String(at + 1)} tool.bin`,
  );
  await paste(page, { files: many });
  await expect(page.getByText(/number 4 tool.bin” was not kept/)).toHaveText(
    /\n13 other files were not kept$/,
  );
  await closes("13 other files were not kept");

  // On a phone, in the editor of the row's panel, and by its keyboard alone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Bravo", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Row details" });
  await panel.getByRole("button", { name: "Edit Papers" }).focus();
  await page.keyboard.press("Enter");
  const first = panel.getByRole("button", { name: "south.txt", exact: true });
  await expect(first).toBeFocused();
  await paste(page, { files: ["phone.txt"] }, first);
  await expect.poll(async () => (await names())[1]).toContain("phone.txt");
  await expect(panel.getByText("phone.txt").first()).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // One chosen leaves the keyboard on what asked for it, while it is sent and
  // once it is there or refused, and Escape closes the editor.
  const ask = panel.getByRole("button", { name: "Add a file" }).first();
  for (const [name, comes] of [
    ["chosen.txt", true],
    ["5 tool.bin", false],
  ] as const) {
    const answer = page.waitForResponse("**/api/attachments?**");
    const chooser = page.waitForEvent("filechooser");
    await ask.focus();
    await page.keyboard.press("Enter");
    await (
      await chooser
    ).setFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
    await expect(ask).toBeFocused();
    await answer;
    await expect(
      comes
        ? panel.getByRole("button", { name, exact: true })
        : page.getByText(`“${name}” was not kept`),
    ).toBeVisible();
    await expect(ask).toBeFocused();
  }
  await page.keyboard.press("Escape");
  await expect(
    panel.getByRole("button", { name: "Edit Papers" }),
  ).toBeFocused();
  expect(page.context().pages()).toHaveLength(1);
});

test("a file on its way is undone as any change, and said until it is there", async ({
  page,
}) => {
  await signUpWithTable(page, "Una Undo");
  const tableId = tableOf(page);
  await call(page, "catalog.addColumn", {
    tableId,
    name: "papers",
    label: "Papers",
    fieldType: "attachment",
  });
  // One more, and the cell is full.
  const papers: string[] = [];
  for (let at = 1; at < 20; at += 1)
    papers.push(
      await upload(page, "papers", {
        name: `${at}.txt`,
        mimeType: "text/plain",
        buffer: Buffer.from(`In ${at}`),
      }),
    );
  await call(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Alpha", papers }, { name: "Bravo" }],
  });
  await page.reload();
  const added = async () => (await filesIn(page, "papers"))[0]?.slice(19);
  const saving = page.getByRole("status").filter({ hasText: "Saving…" });

  await cell(page, 0, "name").click();
  await page.keyboard.type("Typed");
  await page.keyboard.press("Enter");
  await expect.poll(() => held(page, "name")).toEqual(["Typed", "Bravo"]);
  const send = await holdFile(page, "wrong.txt");
  await cell(page, 0, "papers").click();
  await paste(page, { files: ["wrong.txt"] });
  await expect(saving).toBeVisible();

  // Something else saved meanwhile does not say that the file is.
  await cell(page, 1, "name").click();
  await page.keyboard.type("Meanwhile");
  const read = answered(page, "rows.get");
  await page.keyboard.press("Enter");
  await expect.poll(() => held(page, "name")).toEqual(["Typed", "Meanwhile"]);
  await read;
  await expect(saving).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => held(page, "name")).toEqual(["Typed", "Bravo"]);

  // The next undo is the file's, and waits for it: not the name typed before.
  await page.keyboard.press("ControlOrMeta+z");
  send();
  await expect(saving).toHaveCount(0);
  await expect.poll(added).toEqual([]);
  expect(await held(page, "name")).toEqual(["Typed", "Bravo"]);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(added).toEqual(["wrong.txt"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(added).toEqual([]);

  // One pasted after such an undo has the room it gives back, and its place
  // before what is done while it waits for its turn.
  const sendLate = await holdFile(page, "late.txt");
  await cell(page, 0, "papers").click();
  await paste(page, { files: ["late.txt"] });
  await page.keyboard.press("ControlOrMeta+z");
  await paste(page, { files: ["right.txt"] });
  await cell(page, 1, "name").click();
  await page.keyboard.type("After");
  await page.keyboard.press("Enter");
  await expect.poll(() => held(page, "name")).toEqual(["Typed", "After"]);
  sendLate();
  await expect.poll(added).toEqual(["right.txt"]);
  await expect(page.getByText(/was not added/)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => held(page, "name")).toEqual(["Typed", "Bravo"]);
  expect(await added()).toEqual(["right.txt"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(added).toEqual([]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => held(page, "name")).toEqual(["Alpha", "Bravo"]);
});

test("a picture drawn in a cell is not a file to carry to another", async ({
  page,
}) => {
  await signUpWithTable(page, "Thea Thumb");
  const tableId = tableOf(page);
  await call(page, "catalog.addColumn", {
    tableId,
    name: "papers",
    label: "Papers",
    fieldType: "attachment",
  });
  const photo = await upload(page, "papers", {
    name: "photo.png",
    mimeType: "image/png",
    buffer: await page.screenshot(),
  });
  await call(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Alpha", papers: [photo] }, { name: "Bravo" }],
  });
  await page.reload();
  const picture = cell(page, 0, "papers").getByRole("img", {
    name: "photo.png",
  });
  const below = cell(page, 1, "papers");

  // Pressed on it and moved down, the cells are chosen, as from any value.
  await picture.hover();
  await page.mouse.down();
  const box = await below.boundingBox();
  await page.mouse.move((box?.x ?? 0) + 20, (box?.y ?? 0) + 10, { steps: 5 });
  await page.mouse.up();
  await expect(
    page.locator('[role="gridcell"][aria-selected="true"]'),
  ).toHaveCount(2);

  // Carried by the browser all the same, from wherever the page draws one, it
  // goes nowhere; the file from outside let go after it does.
  expect(await drop(below, ["photo.webp"], picture)).toBe(true);
  expect(await drop(below, ["real.txt"])).toBe(true);
  await expect
    .poll(() => filesIn(page, "papers"))
    .toEqual([["photo.png"], ["real.txt"]]);
});

test("rows pasted past the last one are of the view, or said not to be", async ({
  page,
}) => {
  await signUpWithTable(page, "Petra Past");
  const tableId = tableOf(page);
  await call(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Alpha", status: "To do" },
      { name: "Hidden", status: "Done" },
    ],
  });
  await call(page, "catalog.createView", {
    tableId,
    name: "Open ones",
    viewType: "grid",
    config: {
      filter: {
        conjunction: "and",
        conditions: [{ column: "status", op: "is", value: "To do" }],
      },
    },
  });
  await call(page, "catalog.createView", {
    tableId,
    name: "By name",
    viewType: "grid",
    config: { sort: [{ column: "name", direction: "asc" }] },
  });
  await page.reload();
  await page.getByRole("link", { name: "Open ones", exact: true }).click();
  const drawn = page.locator('[role="gridcell"][data-column="name"]');
  await expect(drawn).toHaveText(["Alpha"]);

  // They take what the view asks for, and are chosen with the one over them.
  await drawn.first().click();
  await paste(page, { text: "Alpha\nBravo\nCharlie" });
  await expect(drawn).toHaveText(["Alpha", "Bravo", "Charlie"]);
  await expect(
    page.locator('[role="gridcell"][aria-selected="true"]'),
  ).toHaveCount(3);
  expect(await held(page, "status")).toEqual([
    "To do",
    "Done",
    "To do",
    "To do",
  ]);
  const leftOut = page.getByText(/added (is|are) not shown by this view/);
  await expect(leftOut).toHaveCount(0);
  // One step takes them back.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(drawn).toHaveText(["Alpha"]);

  // A value pasted wins over the view's, an empty cell does not: the one the
  // view leaves out is counted, and opens from there when it is alone.
  await drawn.first().click();
  await paste(page, {
    text: "Alpha\t\tTo do\nDelta\t\tDone\nEcho\t\t\nFoxtrot\t\tIn progress",
  });
  await expect(drawn).toHaveText(["Alpha", "Echo"]);
  await expect(
    page.getByText("2 rows added are not shown by this view"),
  ).toBeVisible();
  await expect
    .poll(async () =>
      (await readRows(page)).map(({ name, status }) => [name, status]),
    )
    .toEqual([
      ["Alpha", "To do"],
      ["Hidden", "Done"],
      ["Delta", "Done"],
      ["Echo", "To do"],
      ["Foxtrot", "In progress"],
    ]);
  await drawn.last().click();
  await paste(page, {
    text: "Echo\t\tTo do\nFinch\t\tTo do\nGolf\t\tDone\nHeron\t\tTo do",
  });
  const alone = page
    .getByRole("listitem")
    .filter({ hasText: "1 row added is not shown by this view" });
  await expect(alone).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await alone.getByRole("button", { name: "Open" }).click();
  await expect(
    page
      .getByRole("complementary", { name: "Row details" })
      .getByText("Golf")
      .first(),
  ).toBeVisible();

  // Sent elsewhere by the view's order, an added row is not chosen in place of
  // the one that stands where it was pasted.
  await page.getByRole("link", { name: "By name", exact: true }).click();
  await expect(drawn).toHaveCount(8);
  await drawn.last().click();
  await paste(page, { text: "Hidden\nCarl" });
  await expect(drawn).toHaveCount(9);
  await expect(drawn.nth(1)).toHaveText("Carl");
  await expect(
    page.locator('[role="gridcell"][aria-selected="true"]'),
  ).toHaveCount(1);
});

test("a cell chosen while a paste is being saved stays the one chosen", async ({
  page,
}) => {
  await signUpWithTable(page, "Chloe Meanwhile");
  await call(page, "rows.insertMany", {
    tableId: tableOf(page),
    rows: [{ name: "Alpha" }, { name: "Bravo" }],
  });
  await page.reload();
  const drawn = page.locator('[role="gridcell"][data-column="name"]');
  const chosen = page.locator('[role="gridcell"][aria-selected="true"]');
  await expect(drawn).toHaveText(["Alpha", "Bravo"]);

  // Two lines on the last row: it is written, then one is added under it.
  let add = () => {};
  const held = new Promise<void>((resolve) => {
    add = resolve;
  });
  await page.route("**/trpc/rows.insertMany**", async (route) => {
    await held;
    await route.fallback();
  });
  await drawn.nth(1).click();
  const asked = page.waitForRequest(/rows\.insertMany/);
  await paste(page, { text: "Bravo two\nCharlie" });
  await asked;
  await drawn.nth(0).click();
  await expect(chosen).toHaveAccessibleName("Name: Alpha");
  const read = page.waitForResponse(/rows\.read/);
  add();
  await read;
  await expect(drawn).toHaveText(["Alpha", "Bravo two", "Charlie"]);
  // What the paste has left to do follows the read.
  await page.evaluate(async () => {
    for (let turn = 0; turn < 2; turn += 1)
      await new Promise((next) => setTimeout(next));
  });
  await expect(chosen).toHaveCount(1);
  await expect(chosen).toHaveAccessibleName("Name: Alpha");
});

// Seen to be wrong, undone, and pasted again from the same cells.
test("a paste undone leaves chosen the cells it was made on", async ({
  page,
}) => {
  await signUpWithTable(page, "Una Undo");
  const rows = ["Ash", "Birch", "Cedar", "Dogwood"];
  await call(page, "rows.insertMany", {
    tableId: tableOf(page),
    rows: rows.map((name) => ({ name })),
  });
  await page.reload();
  const drawn = page.locator('[role="gridcell"][data-column="name"]');
  const chosen = page.locator('[role="gridcell"][aria-selected="true"]');
  await expect(drawn).toHaveText(rows);

  // Two rows written and three added: the rows added go, the two stay chosen.
  await drawn.nth(2).click();
  await paste(page, { text: "A\nB\nC\nD\nE" });
  await expect(chosen).toHaveText(["A", "B", "C", "D", "E"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(drawn).toHaveText(rows);
  await expect(chosen).toHaveText(["Cedar", "Dogwood"]);
  await expect(page.getByRole("grid")).toBeFocused();

  await paste(page, { text: "F\nG\nH" });
  await expect(drawn).toHaveText(["Ash", "Birch", "F", "G", "H"]);
  await expect(chosen).toHaveText(["F", "G", "H"]);
  await expect
    .poll(() => held(page, "name"))
    .toEqual(["Ash", "Birch", "F", "G", "H"]);
});

test("rows pasted among those a link names are linked too", async ({
  page,
}) => {
  await signUpWithTable(page, "Lena Linked");
  const bikes = tableOf(page);
  const { id: parts } = await call(page, "catalog.createTable", {
    baseId: /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1],
    name: "Parts",
    columns: [{ name: "name", label: "Name", fieldType: "text" }],
  });
  await call(page, "catalog.addRelation", {
    tableId: bikes,
    name: "parts",
    label: "Parts",
    kind: "many_to_many",
    targetTableId: parts,
    twoWay: true,
    inverseLabel: "Bike",
  });
  const { ids } = await call<{ ids: string[] }>(page, "rows.insertMany", {
    tableId: parts,
    rows: [{ name: "Wheel" }, { name: "Saddle" }],
  });
  await call(page, "rows.insertMany", {
    tableId: bikes,
    rows: [{ name: "Tandem", parts: ids.slice(0, 1) }],
  });
  await page.reload();
  await cell(page, 0, "parts").click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Open these rows in Parts" })
    .click();
  const drawn = page.locator('[role="gridcell"][data-column="name"]');
  await expect(drawn).toHaveText(["Wheel"]);
  await drawn.first().click();
  await paste(page, { text: "Wheel\nBrake\nChain" });
  await expect(drawn).toHaveText(["Wheel", "Brake", "Chain"]);
});

test("a block pasted on more cells is repeated while it fits them", async ({
  page,
}) => {
  await signUpWithTable(page, "Rita Repeat");
  await call(page, "rows.insertMany", {
    tableId: tableOf(page),
    rows: Array.from({ length: 6 }, (_, at) => ({ name: `Row ${at + 1}` })),
  });
  await page.reload();
  const chosen = page.locator('[role="gridcell"][aria-selected="true"]');
  const extend = async (down: number, across = 0) => {
    for (let at = 0; at < down; at += 1)
      await page.keyboard.press("Shift+ArrowDown");
    for (let at = 0; at < across; at += 1)
      await page.keyboard.press("Shift+ArrowRight");
  };
  const names = () => held(page, "name");
  const once = page.getByText("Pasted once:");

  // Two lines on four rows: twice, and the four stay chosen.
  await cell(page, 0, "name").click();
  await extend(3);
  await paste(page, { text: "North\nSouth" });
  await expect
    .poll(names)
    .toEqual(["North", "South", "North", "South", "Row 5", "Row 6"]);
  await expect(chosen).toHaveCount(4);
  await expect(once).toHaveCount(0);

  // One value on them all: they stay chosen, to be emptied in one key.
  await paste(page, { text: "East" });
  await expect
    .poll(names)
    .toEqual(["East", "East", "East", "East", "Row 5", "Row 6"]);
  await expect(chosen).toHaveCount(4);

  // Two lines on three rows: once, which is said, and what it wrote is chosen.
  await cell(page, 0, "name").click();
  await extend(2);
  await paste(page, { text: "North\nSouth" });
  await expect
    .poll(names)
    .toEqual(["North", "South", "East", "East", "Row 5", "Row 6"]);
  await expect(once).toBeVisible();
  await expect(chosen).toHaveCount(2);
  expect(await accessibilityViolations(page)).toEqual([]);

  // A block goes past a narrower choice, and adds no row it was not copied with.
  await cell(page, 4, "name").click();
  await extend(1);
  await paste(page, { text: "West\tnote" });
  await expect
    .poll(names)
    .toEqual(["North", "South", "East", "East", "West", "West"]);
  await expect(chosen).toHaveCount(4);
  await page.keyboard.press("ControlOrMeta+z");
  await expect
    .poll(names)
    .toEqual(["North", "South", "East", "East", "Row 5", "Row 6"]);
});

// Copied in one window and pasted in another, which has the text alone.
test("a number is typed and pasted as the sheet shows it, in German", async ({
  page,
}) => {
  await signUpWithTable(page, "Paul Punkt");
  const tableId = tableOf(page);
  await call(page, "catalog.addColumn", {
    tableId,
    name: "price",
    label: "Price",
    fieldType: "number",
    config: { number: { style: "currency", currency: "JPY", precision: 0 } },
  });
  await call(page, "rows.insertMany", {
    tableId,
    rows: [{ price: "1000" }, { price: "1234567" }, {}, {}],
  });
  await readIn(page, "de");
  const shown = await Promise.all(
    [0, 1].map(async (row) =>
      (await cell(page, row, "price").innerText()).trim(),
    ),
  );
  expect(shown.map((text) => text.replace(/\s/g, " "))).toEqual([
    "1.000 ¥",
    "1.234.567 ¥",
  ]);
  await cell(page, 2, "price").click();
  await paste(page, { text: shown.join("\n") });
  await expect
    .poll(() => held(page, "price"))
    .toEqual(["1000", "1234567", "1000", "1234567"]);

  await cell(page, 0, "price").click();
  await page.keyboard.type("12.000");
  await page.keyboard.press("Enter");
  await expect(cell(page, 0, "price")).toContainText("12.000");
  await expect.poll(async () => (await held(page, "price"))[0]).toBe("12000");

  // A point writes the decimals of what is pasted: it is not taken for both.
  await cell(page, 2, "price").click();
  await paste(page, { text: "2.500\n2.5" });
  await expect(page.getByText(/Zeile 3, „2.500“/)).toBeVisible();
  await expect
    .poll(() => held(page, "price"))
    .toEqual(["12000", "1234567", "1000", "2.5"]);
});

test("several cells are copied as a table too, named when asked", async ({
  page,
}) => {
  await signUpWithTable(page, "Tabitha Table");
  await call(page, "rows.insertMany", {
    tableId: tableOf(page),
    rows: [{ name: "Ada <b>" }, { name: "Bob" }],
  });
  await page.reload();
  const grid = page.getByRole("grid");
  /** What a copy on the sheet puts on the clipboard. */
  const copied = () =>
    grid.evaluate((place) => {
      const data = new DataTransfer();
      const event = new ClipboardEvent("copy", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "clipboardData", { value: data });
      place.dispatchEvent(event);
      return {
        text: data.getData("text/plain"),
        html: data.getData("text/html"),
      };
    });

  await cell(page, 0, "name").click();
  expect(await copied()).toEqual({ text: "Ada <b>", html: "" });
  await page.keyboard.press("Shift+ArrowDown");
  const both = await copied();
  expect(both).toEqual({
    text: "Ada <b>\nBob",
    html: "<table><tr><td>Ada &lt;b&gt;</td></tr><tr><td>Bob</td></tr></table>",
  });
  // Pasted here, it is read as the text it always was.
  await cell(page, 0, "notes").click();
  await paste(page, both);
  await expect.poll(() => held(page, "notes")).toEqual(["Ada <b>", "Bob"]);

  // The cell's menu, from the keyboard: the names of the fields come first.
  await cell(page, 0, "name").click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.evaluate(() => {
    const wrote: string[] = [];
    Object.assign(window, { wrote });
    navigator.clipboard.write = async (items) => {
      for (const type of ["text/plain", "text/html"])
        wrote.push(await ((await items[0]?.getType(type))?.text() ?? ""));
    };
  });
  await page.keyboard.press("Shift+F10");
  const named = page.getByRole("menuitem", {
    name: "Copy with the field names",
  });
  await expect(named).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await named.click();
  await expect(page.getByText("2 cells copied").first()).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { wrote: string[] }).wrote),
  ).toEqual([
    "Name\nAda <b>\nBob",
    "<table><tr><th>Name</th></tr><tr><td>Ada &lt;b&gt;</td></tr>" +
      "<tr><td>Bob</td></tr></table>",
  ]);
});
