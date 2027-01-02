import { expect, test, type Page } from "./journey";
import {
  accessibilityViolations,
  signUp,
  signUpWithTable,
  uniqueStamp,
} from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

const tableIdOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

test("a gallery draws its cards group by group, folds them, and keeps its place", async ({
  page,
}) => {
  await signUpWithTable(page, "Gallery Grouper");
  const tableId = tableIdOf(page);
  const states = ["To do", "In progress", "Done"];
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 300 }, (_, index) => ({
      name: `Row ${String(index + 1)}`,
      status: states[index % 3],
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Cards",
    viewType: "gallery",
    config: {},
  });
  await page.reload();
  await page.getByRole("link", { name: "Cards" }).click();
  const main = page.getByRole("main");
  const card = (number: number) =>
    main.getByText(`Row ${String(number)}`, { exact: true });
  await expect(card(1)).toBeInViewport();

  // Grouped from the bar, as a grid is.
  await page.getByRole("button", { name: "Group", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add a level" }).click();
  await dialog.getByRole("combobox").first().selectOption({ label: "Status" });
  await page.keyboard.press("Escape");
  const header = (name: string) =>
    main.getByRole("button", { name: `${name} 100`, exact: true });
  await expect(header("To do")).toHaveAttribute("aria-expanded", "true");
  await expect(card(4)).toBeVisible();
  await expect(card(2)).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Folded, a group keeps its header, and the next one comes up under it.
  await header("To do").focus();
  await page.keyboard.press("Enter");
  await expect(header("To do")).toHaveAttribute("aria-expanded", "false");
  await expect(card(1)).toHaveCount(0);
  await expect(header("In progress")).toBeInViewport();
  await expect(card(2)).toBeInViewport();
  const below = await card(2).boundingBox();
  const above = await header("In progress").boundingBox();
  expect(below?.y ?? 0).toBeGreaterThan(above?.y ?? Number.POSITIVE_INFINITY);
  await header("In progress").click();
  await expect(header("Done")).toBeInViewport();

  // The last group's last card, then the card that adds one, on its line.
  await card(3).hover();
  await page.mouse.wheel(0, 40_000);
  await expect(card(300)).toBeInViewport();
  const add = main.getByRole("button", { name: "Add a card" });
  await expect(add).toBeInViewport();
  const last = await card(300).boundingBox();
  const adds = await add.boundingBox();
  expect(adds?.y ?? 0).toBeGreaterThan(last?.y ?? Number.POSITIVE_INFINITY);

  // On a phone too, with nothing to scroll sideways.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.reload();
  await expect(header("To do")).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
});

// The field the cards are grouped by, or filtered by, is changed on a card: it
// goes where it now belongs, as on a kanban, and the counts with it.
test("a card whose group is changed on it goes there, on a phone too", async ({
  page,
}) => {
  await signUpWithTable(page, "Card Regrouper");
  const tableId = tableIdOf(page);
  for (const [name, label, fieldType] of [
    ["amount", "Amount", "number"],
    ["paid", "Paid", "boolean"],
  ])
    await send(page, "catalog.addColumn", { tableId, name, label, fieldType });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Ash", status: "To do", amount: 10, paid: false },
      { name: "Birch", status: "To do", amount: 20, paid: false },
      { name: "Cedar", status: "Done", amount: 30, paid: false },
    ],
  });
  const groupBy = [{ column: "status", direction: "asc" }];
  const cardFields = ["status", "paid"];
  const unpaid = {
    conjunction: "and",
    conditions: [{ column: "paid", op: "is", value: false }],
  };
  for (const [name, viewType, config] of [
    ["Shelves", "gallery", { groupBy, cardFields }],
    ["Unpaid", "gallery", { cardFields, filter: unpaid }],
    ["Sums", "grid", { groupBy, aggregations: { amount: "sum" } }],
  ] as const)
    await send(page, "catalog.createView", { tableId, name, viewType, config });
  await page.reload();
  const main = page.getByRole("main");
  /** The headers and the cards, as they are read. */
  const shelves = () =>
    main
      .locator(
        "[data-index] button[aria-expanded]:not([data-card] *), [data-opens-card]",
      )
      .evaluateAll((all) => all.map((one) => one.textContent));
  const card = (name: string) =>
    main
      .locator("[data-card]")
      .filter({ has: page.getByText(name, { exact: true }) });
  const status = (name: string) =>
    card(name).getByRole("button", { name: /^Status / });
  const regroup = async (name: string, next: string) => {
    await status(name).click();
    await page
      .getByRole("dialog", { name: "Status" })
      .getByRole("option", { name: next })
      .click();
  };
  const opener = (name: string) =>
    main.getByRole("button", { name, exact: true });

  await page.getByRole("link", { name: "Shelves", exact: true }).click();
  await expect
    .poll(shelves)
    .toEqual(["To do2", "Ash", "Birch", "Done1", "Cedar"]);
  await regroup("Ash", "Done");
  await expect
    .poll(shelves)
    .toEqual(["To do1", "Birch", "Done2", "Ash", "Cedar"]);
  await expect(status("Ash")).toBeFocused();

  // Filtered out, it goes, and the keyboard goes on with the next one.
  await page.getByRole("link", { name: "Unpaid", exact: true }).click();
  await expect.poll(shelves).toEqual(["Ash", "Birch", "Cedar"]);
  const paid = (name: string) =>
    card(name).getByRole("checkbox", { name: "Paid" });
  await paid("Birch").press("Space");
  await expect.poll(shelves).toEqual(["Ash", "Cedar"]);
  await expect(opener("Cedar")).toBeFocused();
  await paid("Cedar").press("Space");
  await expect.poll(shelves).toEqual(["Ash"]);
  await expect(opener("Ash")).toBeFocused();

  // On a phone, whose headers tell the sums beside the counts.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: "Sums", exact: true }).click();
  await expect
    .poll(shelves)
    .toEqual(["To do1", "Birch", "Done2", "Ash", "Cedar"]);
  await regroup("Birch", "Done");
  await expect.poll(shelves).toEqual(["Done3", "Ash", "Birch", "Cedar"]);
  await expect(status("Birch")).toBeFocused();
  await expect(main.getByRole("list", { name: "Rows" })).toContainText(
    "Amount · Sum60",
  );
  expect(await accessibilityViolations(page)).toEqual([]);
});

// A choice is written as it is made, and may take its card out of the view: not
// before the others are made. What is changed here is read once.
test("a card given several values goes once its editor closes, on a phone too", async ({
  page,
}) => {
  await signUpWithTable(page, "Card Tagger");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "tags",
    label: "Tags",
    fieldType: "multi_select",
    options: ["Brick", "Wood"],
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "paid",
    label: "Paid",
    fieldType: "boolean",
  });
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: ["Ash", "Birch", "Cedar", "Dogwood", "Elm"].map((name) => ({
        name,
        paid: false,
      })),
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const [rowId, birch = ""] = (
    (await added.json()) as { result: { data: { ids: string[] } } }
  ).result.data.ids;
  const config = {
    cardFields: ["tags", "paid"],
    filter: {
      conjunction: "and",
      conditions: [{ column: "tags", op: "is_empty" }],
    },
  };
  for (const [name, viewType] of [
    ["Untagged", "gallery"],
    ["Bare", "grid"],
  ])
    await send(page, "catalog.createView", { tableId, name, viewType, config });
  await page.reload();
  const main = page.getByRole("main");
  const names = () =>
    main
      .locator("[data-opens-card]")
      .evaluateAll((all) => all.map((one) => one.textContent));
  const card = (name: string) =>
    main
      .locator("[data-card]")
      .filter({ has: page.getByText(name, { exact: true }) });
  const tags = page.getByRole("dialog", { name: "Tags" });
  /** The reads of its pages, and those of Birch by itself. */
  let reads = 0;
  let alone = 0;
  page.on("request", (request) => {
    const url = decodeURIComponent(request.url());
    if (/rows\.read\b/.test(url)) reads += 1;
    if (/rows\.get\b/.test(url) && url.includes(birch)) alone += 1;
  });
  // Someone else names the first row again: once the page tells it, what it
  // had to read for the changes before that one is asked.
  let times = 0;
  const renamed = async () => {
    times += 1;
    const values = { name: `Ash ${String(times)}` };
    await send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId, values }],
    });
    await expect(card(values.name)).toHaveCount(1);
  };

  const saves = /rows\.updateMany/;
  const left = ["Birch", "Cedar", "Dogwood", "Elm"];
  for (const [view, width] of [
    ["Untagged", 1280],
    ["Bare", 390],
  ] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole("link", { name: view, exact: true }).click();
    await expect(card("Elm")).toHaveCount(1);
    await renamed();
    reads = 0;
    alone = 0;
    // A box that says nothing of where its card goes has its row read alone,
    // and once: the page is told of its own change before it is answered.
    await page.route(saves, async (route) => {
      const response = await route.fetch();
      await new Promise((go) => setTimeout(go, 500));
      await route.fulfill({ response });
    });
    const saved = page.waitForResponse(saves);
    await card("Birch").getByRole("checkbox", { name: "Paid" }).click();
    await saved;
    await renamed();
    expect({ reads, alone }).toEqual({ reads: 0, alone: 1 });
    // Not before: a request made as a route is taken away is told to nobody.
    await page.unroute(saves);

    const name = left[1] ?? "";
    await card(name)
      .getByRole("button", { name: `Actions for ${name}` })
      .click();
    await page.getByRole("menuitem", { name: "Tags" }).click();
    await tags.getByRole("option", { name: "Brick" }).click();
    await expect(card(name)).toContainText("Brick");
    await renamed();
    await tags.getByRole("option", { name: "Wood" }).click();
    await expect(card(name)).toContainText("Wood");
    await renamed();
    expect(reads).toBe(0);
    await page.keyboard.press("Escape");
    left.splice(1, 1);
    await expect.poll(names).toEqual([`Ash ${String(times)}`, ...left]);
    await expect(
      main.getByRole("button", { name: left[1] ?? "", exact: true }),
    ).toBeFocused();
    await renamed();
    expect(reads).toBe(1);
  }
});

test("rows grouped by a field their view hides are named as its cells name them", async ({
  page,
}) => {
  await signUpWithTable(page, "Olga Owner");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "owner",
    label: "Owner",
    fieldType: "user",
  });
  const session = await page.request.get("/trpc/session.current");
  const { id } = (
    (await session.json()) as { result: { data: { id: string } } }
  ).result.data;
  await send(page, "rows.insert", {
    tableId,
    values: { name: "Bravo", owner: [id] },
  });
  for (const viewType of ["grid", "gallery"]) {
    await send(page, "catalog.createView", {
      tableId,
      name: `By owner, ${viewType}`,
      viewType,
      config: {
        groupBy: [{ column: "owner", direction: "asc" }],
        hiddenFields: ["owner"],
      },
    });
  }
  await page.reload();
  const main = page.getByRole("main");
  for (const viewType of ["grid", "gallery"]) {
    await page.getByRole("link", { name: `By owner, ${viewType}` }).click();
    await expect(main.getByText("Bravo").first()).toBeVisible();
    await expect(main.getByText("Olga Owner").first()).toBeVisible();
    await expect(main.getByText(id)).toHaveCount(0);
  }
});

// A folded group is not drawn: its rows are not read either, however many,
// though the groups before and after it are both on the screen.
test("a folded group between two others is not read", async ({ page }) => {
  await signUpWithTable(page, "Group Folder");
  const tableId = tableIdOf(page);
  const day = { start: "2026-11-19" };
  await send(page, "catalog.addColumn", {
    tableId,
    name: "start",
    label: "Start",
    fieldType: "date",
  });
  for (const [status, count] of [
    ["To do", 3],
    ["In progress", 300],
    ["In progress", 300],
    ["In progress", 300],
    ["Done", 3],
  ] as const) {
    await send(page, "rows.insertMany", {
      tableId,
      rows: Array.from({ length: count }, (_, index) => ({
        name: `${status} ${String(index + 1)}`,
        status,
        ...day,
      })),
    });
  }
  for (const viewType of ["grid", "gallery", "timeline"]) {
    await send(page, "catalog.createView", {
      tableId,
      name: `Folded ${viewType}`,
      viewType,
      config: { groupBy: [{ column: "status", direction: "asc" }] },
    });
  }
  await page.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await page.reload();
  const read = new Set<number>();
  page.on("request", (request) => {
    if (!request.url().includes("rows.read")) return;
    const asked =
      decodeURIComponent(request.url()) + (request.postData() ?? "");
    for (const [, offset] of asked.matchAll(/"offset":(\d+)/g)) {
      read.add(Number(offset));
    }
  });
  const main = page.getByRole("main");
  // On a phone, a grid is drawn as cards.
  const phone = { width: 390, height: 844 };
  const wide = { width: 1280, height: 720 };
  for (const [viewType, size] of [
    ["grid", wide],
    ["gallery", wide],
    ["timeline", wide],
    ["grid", phone],
  ] as const) {
    read.clear();
    await page.setViewportSize(size);
    await page.getByRole("link", { name: `Folded ${viewType}` }).click();
    await expect(
      main.getByText("To do 3", { exact: true }).first(),
    ).toBeVisible();
    const group = main.getByRole("button", { name: /^In progress/ }).first();
    if (size === wide) {
      read.clear();
      await group.click();
    }
    // The grid's group is on a phone as it was left.
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(
      main.getByText("Done 3", { exact: true }).first(),
    ).toBeVisible();
    expect([...read].filter((offset) => offset !== 0)).toEqual([900]);
  }

  // A timeline draws the days of a folded group on its line: its rows are
  // read for that, up to a number of them.
  await page.setViewportSize(wide);
  read.clear();
  await page.reload();
  await page.getByRole("link", { name: "Folded timeline" }).click();
  await expect(
    main.getByText("To do 3", { exact: true }).first(),
  ).toBeVisible();
  await main.getByRole("button", { name: "Collapse all" }).click();
  await expect(main.locator('[data-taken="3"]')).toHaveCount(2);
  await expect(main.getByText("Unfold to see its days")).toHaveCount(1);
  expect([...read].filter((offset) => offset !== 0)).toEqual([900]);
});

// What one folds stays folded for them on this browser, however they come back
// to the view, and is forgotten with their session. Nothing of it is written
// in words: a group is named by what its rows hold.
test("what is folded is found again, until one signs out", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Fold Keeper");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addRelation", {
    tableId,
    name: "parent",
    label: "Parent",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "start",
    label: "Start",
    fieldType: "date",
  });
  const start = new Date().toISOString().slice(0, 10);
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: [
        { name: "Fruit", status: "To do", notes: "To do", start },
        { name: "Apple", status: "To do", notes: "To do", start },
        { name: "Leek", status: "Done", notes: "To do", start },
      ],
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const [fruit, apple] = (
    (await added.json()) as { result: { data: { ids: string[] } } }
  ).result.data.ids;
  await send(page, "rows.setLinks", {
    tableId,
    rowId: apple,
    column: "parent",
    targetIds: [fruit],
  });
  const by = (column: string) => ({
    groupBy: [{ column, direction: "asc" }],
  });
  for (const [viewType, config] of [
    ["grid", by("status")],
    ["gallery", by("status")],
    ["timeline", by("status")],
    ["list", {}],
  ] as const) {
    await send(page, "catalog.createView", {
      tableId,
      name: `Kept ${viewType}`,
      viewType,
      config,
    });
  }
  await page.reload();
  const main = page.getByRole("main");
  const show = (view: string) => page.getByRole("link", { name: view }).click();
  const toDo = main.getByRole("button", { name: /^To do/ }).first();
  const line = main.getByRole("treeitem", { name: /^Fruit/ });

  await show("Kept grid");
  await toDo.click();
  await expect(toDo).toHaveAttribute("aria-expanded", "false");
  await show("Kept list");
  await line.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(line).toHaveAttribute("aria-expanded", "false");

  // From one view to the other, then once the page is drawn again.
  await show("Kept grid");
  await expect(toDo).toHaveAttribute("aria-expanded", "false");
  await expect(main.getByText("Leek")).toBeVisible();
  await expect(main.getByText("Apple")).toHaveCount(0);
  await page.reload();
  await expect(toDo).toHaveAttribute("aria-expanded", "false");
  for (const view of ["Kept gallery", "Kept timeline"]) {
    await show(view);
    await expect(toDo).toHaveAttribute("aria-expanded", "true");
    await toDo.click();
    await expect(toDo).toHaveAttribute("aria-expanded", "false");
    await page.reload();
    await expect(toDo).toHaveAttribute("aria-expanded", "false");
  }
  await show("Kept grid");
  await expect(toDo).toHaveAttribute("aria-expanded", "false");

  // Another field's group of the same name is another group.
  const viewId = page.url().split("/").at(-1);
  await send(page, "catalog.updateView", { viewId, config: by("notes") });
  await page.reload();
  await expect(toDo).toHaveAttribute("aria-expanded", "true");
  await expect(main.getByText("Leek")).toBeVisible();
  await show("Kept list");
  await expect(line).toHaveAttribute("aria-expanded", "false");

  // A session that ends while no page is open forgets nothing: the next to
  // sign in on this browser has folded nothing all the same, and one who comes
  // back finds what they folded.
  const own = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.143" },
  });
  const guest = await own.newPage();
  const email = `e2e-guest-${uniqueStamp()}@example.com`;
  await signUp(guest, {
    email,
    name: "Bo Guest",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  const baseId = /\/b\/([^/]+)/.exec(page.url())?.[1] ?? "";
  await send(page, "catalog.invite", { baseId, email, role: "viewer" });
  await guest.goto("/");
  await guest
    .getByRole("region", { name: "Invitations" })
    .getByRole("button", { name: "Accept" })
    .click();
  await expect(guest.getByText("You joined Lab")).toBeVisible();
  const list = page.url();
  const here = page.context();
  const [first, next] = [await here.cookies(), await own.cookies()];
  for (const [session, expanded] of [
    [next, "true"],
    [first, "false"],
  ] as const) {
    await page.goto("about:blank");
    await here.clearCookies();
    await here.addCookies(session);
    await page.goto(list);
    await expect(line).toHaveAttribute("aria-expanded", expanded);
  }
  await own.close();

  const kept = () =>
    page.evaluate(() => localStorage.getItem("tableurdb_folds"));
  expect(await kept()).toContain('[["');
  expect(await kept()).not.toContain("To do");
  await page.getByRole("button", { name: /Fold Keeper/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByLabel("Email")).toBeVisible();
  expect(await kept()).toBeNull();
});

// What one folds is kept for the next visit: a colleague's link to a row under
// it opened the row, and its place in the view was nowhere to be seen.
test("a row opened by its address is shown where it is, whatever one folded", async ({
  page,
}) => {
  test.slow();
  await signUpWithTable(page, "Link Follower");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addRelation", {
    tableId,
    name: "parent",
    label: "Parent",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "start",
    label: "Start",
    fieldType: "date",
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "part",
    label: "Part",
    fieldType: "single_select",
    options: ["First", "Then"],
  });
  const start = new Date().toISOString().slice(0, 10);
  const add = async (rows: object[]) => {
    const response = await page.request.post("/trpc/rows.insertMany", {
      data: { tableId, rows },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const made = (await response.json()) as {
      result: { data: { ids: string[] } };
    };
    return made.result.data.ids;
  };
  const [top = ""] = await add([{ name: "Top", status: "To do", start }]);
  const ids = await add(
    Array.from({ length: 24 }, (_, at) => ({
      name: `Row ${String(at + 1)}`,
      status: "Done",
      part: at < 4 ? "First" : "Then",
      parent: [top],
      start,
    })),
  );
  const table = new URL(page.url()).pathname.split("/").slice(0, 5).join("/");
  const main = page.getByRole("main");
  const group = (name: string) =>
    main.getByRole("button", { name: new RegExp(`^${name} \\d+$`) });
  const branch = main.getByRole("treeitem", { name: /^Top/ });
  const byStatus = [{ column: "status", direction: "asc" }];
  const folds = {
    grid: {
      config: {
        groupBy: [...byStatus, { column: "part", direction: "asc" }],
      },
      // One in the other: both are in the way.
      fold: async () => {
        await group("Then").click();
        await group("Done").click();
      },
      folded: group("Done"),
    },
    gallery: {
      config: { groupBy: byStatus },
      fold: () => group("Done").click(),
      folded: group("Done"),
    },
    timeline: {
      config: { groupBy: byStatus },
      fold: () => group("Done").click(),
      folded: group("Done"),
    },
    list: {
      config: {},
      fold: () => branch.press("ArrowLeft"),
      folded: branch,
    },
    kanban: {
      config: { stackColumn: "status" },
      fold: () =>
        main.getByRole("button", { name: "Collapse column Done" }).click(),
      folded: main
        .getByRole("region", { name: "Done", exact: true })
        .locator("[aria-expanded]:not([aria-haspopup])"),
    },
    "kanban of lanes": {
      config: { stackColumn: "status", laneColumn: "part" },
      fold: async () => {
        await main
          .getByRole("button", { name: "Collapse column Done" })
          .first()
          .click();
        await main.getByRole("button", { name: "Collapse all" }).click();
      },
      folded: main
        .locator('[data-lane="Then"]')
        .locator("[aria-expanded]")
        .first(),
    },
  };
  for (const [name, { config, fold, folded }] of Object.entries(folds)) {
    await test.step(name, async () => {
      const made = await page.request.post("/trpc/catalog.createView", {
        data: { tableId, name, viewType: name.split(" ")[0], config },
      });
      expect(made.ok(), await made.text()).toBe(true);
      const { id } = (
        (await made.json()) as { result: { data: { id: string } } }
      ).result.data;
      const address = `${table}/${id}`;
      await page.goto(address);
      await expect(folded).toHaveAttribute("aria-expanded", "true");
      await fold();
      await expect(folded).toHaveAttribute("aria-expanded", "false");

      await page.goto(`${address}?row=${ids.at(-1) ?? ""}`);
      const opened = main
        .locator('[aria-current="true"]')
        .filter({ hasText: "Row 24" })
        .first();
      await expect(opened).toBeInViewport();
      const panel = page.getByRole("complementary", { name: "Row details" });
      if (name === "grid" || name === "kanban") {
        expect(await accessibilityViolations(page)).toEqual([]);
      }

      // Folded again under the row still open, it stays so.
      await opened.hover();
      await page.mouse.wheel(0, -9999);
      await expect(folded).toHaveAttribute("aria-expanded", "true");
      await fold();
      await expect(folded).toHaveAttribute("aria-expanded", "false");
      await expect(opened).toHaveCount(0);
      await expect(panel).toBeVisible();

      // It was for that visit alone: what one folded is found folded.
      await page.goto(`${address}?row=${ids.at(-1) ?? ""}`);
      await expect(opened).toBeInViewport();
      await page.goto(address);
      await expect(folded).toHaveAttribute("aria-expanded", "false");
    });
  }
});

// The panel that opens beside the cards takes some of their width, and each
// line then holds fewer of them.
test("a row opened by its address has its card brought into view in a gallery", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpWithTable(page, "Card Finder");
  const tableId = tableIdOf(page);
  // Cards taller than the place kept for one that is not read yet.
  const fields = ["points", "weight", "length", "width"];
  for (const name of fields) {
    await send(page, "catalog.addColumn", {
      tableId,
      name,
      label: name,
      fieldType: "number",
    });
  }
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: Array.from({ length: 240 }, (_, at) => ({
        name: `Row ${String(at + 1)}`,
        status: at % 2 ? "Done" : "To do",
        ...Object.fromEntries(fields.map((name) => [name, at])),
      })),
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const { ids } = (
    (await added.json()) as { result: { data: { ids: string[] } } }
  ).result.data;
  for (const [name, config] of [
    ["Cards", {}],
    ["Grouped", { groupBy: [{ column: "status", direction: "asc" }] }],
  ] as const) {
    await send(page, "catalog.createView", {
      tableId,
      name,
      viewType: "gallery",
      config,
    });
  }
  await page.reload();
  const main = page.getByRole("main");
  for (const name of ["Cards", "Grouped"]) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(/\/t\/[^/?]+\/[^/?]+$/);
    const address = new URL(page.url()).pathname;
    for (const at of [31, 91, 201]) {
      await page.goto(`${address}?row=${ids[at - 1] ?? ""}`);
      await expect(
        page.getByRole("complementary", { name: "Row details" }),
      ).toBeVisible();
      // Whole, its last field included.
      await expect(
        main.locator("[data-card]").filter({
          has: page.getByRole("button", {
            name: `Row ${String(at)}`,
            exact: true,
          }),
        }),
      ).toBeInViewport({ ratio: 1 });
    }
    // Closed, the cards take the width again, and it is on another line.
    await page.getByRole("button", { name: "Close" }).click();
    await expect(
      main.getByRole("button", { name: "Row 201", exact: true }),
    ).toBeInViewport();
  }
});

test("the card one is on stays in sight as the panel opens and closes beside a gallery", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signUpWithTable(page, "Card Holder");
  const tableId = tableIdOf(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: Array.from({ length: 500 }, (_, at) => ({
      name: `Row ${String(at + 1)}`,
      status: "To do",
    })),
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Cards",
    viewType: "gallery",
  });
  await page.reload();
  await page.getByRole("link", { name: "Cards", exact: true }).click();
  const main = page.getByRole("main");
  const names = main.getByRole("button", { name: /^Row \d+$/ });
  const panel = page.getByRole("complementary", { name: "Row details" });
  /** The first card whole in sight, once the cards have come to rest. */
  const first = async () => {
    let seen = "";
    await expect
      .poll(async () => {
        const before = seen;
        seen = await names.evaluateAll(
          (all) =>
            all.find((one) => one.getBoundingClientRect().top > 200)
              ?.textContent ?? "",
        );
        return seen !== "" && seen === before;
      })
      .toBe(true);
    return main.getByRole("button", { name: seen, exact: true });
  };
  await expect(names.first()).toBeVisible();
  await names.first().hover();
  await page.mouse.wheel(0, 9_000);
  await expect(main.getByText("Row 1", { exact: true })).toHaveCount(0);

  const card = await first();
  await card.click();
  await expect(panel).toBeVisible();
  await expect(card).toBeInViewport();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);
  await expect(card).toBeInViewport();

  // Gone on in the cards meanwhile, it is where one has come to that stays.
  await card.click();
  await expect(panel).toBeVisible();
  await card.hover();
  await page.mouse.wheel(0, 4_000);
  await expect(card).toHaveCount(0);
  const further = await first();
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toHaveCount(0);
  await expect(further).toBeInViewport();
});
