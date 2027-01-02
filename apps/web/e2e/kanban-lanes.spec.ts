import { expect, test, type Locator, type Page } from "./journey";
import {
  accessibilityViolations,
  allSent,
  signUp,
  signUpWithTable,
  uniqueStamp,
} from "./setup.ts";

// Every lane is on the screen: a card is carried from one to another.
test.use({ viewport: { width: 1740, height: 1000 } });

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

/**
 * Carries a card over an element, and lets go there: `at` from its top, once
 * what happens `meanwhile` has.
 */
async function carry(
  page: Page,
  card: Locator,
  onto: Locator,
  at: number,
  meanwhile?: () => Promise<void>,
): Promise<void> {
  const start = await card.boundingBox();
  if (!start) throw new Error("nothing to carry");
  await page.mouse.move(start.x + 30, start.y + 8);
  await page.mouse.down();
  await page.mouse.move(start.x + 40, start.y + 20, { steps: 4 });
  await meanwhile?.();
  const end = await onto.boundingBox();
  if (!end) throw new Error("nowhere to carry it");
  await page.mouse.move(end.x + 60, end.y + at, { steps: 12 });
  await page.mouse.up();
}

/** A board of tasks by their status, in a lane for each team. */
async function openTeams(
  page: Page,
  person: string,
  rows: readonly Record<string, unknown>[],
  prepare: (tableId: string) => Promise<unknown> = () => Promise.resolve(),
) {
  await signUpWithTable(page, person);
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "catalog.addColumn", {
    tableId,
    name: "team",
    label: "Team",
    fieldType: "single_select",
    config: {
      options: [
        { name: "Red", color: "red" },
        { name: "Blue", color: "blue" },
      ],
    },
  });
  await prepare(tableId);
  await send(page, "rows.insertMany", { tableId, rows });
  await send(page, "catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "kanban",
  });
  await page.reload();
  await page.getByRole("link", { name: "Steps", exact: true }).click();
  const main = page.getByRole("main");
  const lane = (name: string) =>
    main.getByRole("region", { name, exact: true });
  return {
    tableId,
    lane,
    head: (name: string) =>
      main.getByRole("group", { name: `Lane ${name}`, exact: true }),
    /** The names of the lanes drawn, from the top. */
    lanes: () =>
      main
        .locator("[data-lane]")
        .evaluateAll((all) =>
          all.map((one) => one.getAttribute("aria-label") ?? ""),
        ),
    /** The cards of a stack in a lane, from the top. */
    cards: (stack: string, name: string) =>
      lane(`${stack}, ${name}`)
        .getByRole("button", { name: /^Move / })
        .evaluateAll((handles) =>
          handles.map((item) =>
            (item.getAttribute("aria-label") ?? "").replace("Move ", ""),
          ),
        ),
    card: (name: string) => main.getByRole("button", { name, exact: true }),
    actions: (name: string) =>
      main.getByRole("button", { name: `Actions for ${name}`, exact: true }),
    choose: (name: string) =>
      page.getByRole("menuitem", { name, exact: true }).click(),
    undo: page.getByRole("button", { name: /^Undo/ }),
    lanesBy: page.getByRole("combobox", { name: "Lanes by" }),
  };
}

test("a kanban puts its cards in lanes, and a card goes to another by the pointer, its menu and the keyboard", async ({
  page,
}) => {
  const { lane, head, lanes, cards, card, actions, choose, undo, lanesBy } =
    await openTeams(page, "Lane Keeper", [
      { name: "Ash", status: "To do", team: "Red" },
      { name: "Birch", status: "To do", team: "Red" },
      { name: "Cedar", status: "To do", team: "Blue" },
      { name: "Oak", status: "Done", team: "Blue" },
      { name: "Pine", status: "Done" },
    ]);
  await expect(lane("To do")).toBeVisible();
  await lanesBy.selectOption({ label: "Team" });
  await expect.poll(lanes).toEqual(["No value", "Red", "Blue"]);
  await expect.poll(() => cards("To do", "Red")).toEqual(["Ash", "Birch"]);
  await expect.poll(() => cards("To do", "Blue")).toEqual(["Cedar"]);
  await expect.poll(() => cards("Done", "Blue")).toEqual(["Oak"]);
  await expect.poll(() => cards("Done", "No value")).toEqual(["Pine"]);
  await expect(
    head("Red").getByRole("button", { name: "Red 2" }),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Both of its fields at once, beside the card it is dropped by, and one
  // step to undo.
  await carry(page, card("Ash"), lane("Done, Blue"), 130);
  await expect.poll(() => cards("Done", "Blue")).toEqual(["Oak", "Ash"]);
  await expect.poll(() => cards("To do", "Red")).toEqual(["Birch"]);
  await undo.click();
  await expect.poll(() => cards("To do", "Red")).toEqual(["Ash", "Birch"]);
  await expect.poll(() => cards("Done", "Blue")).toEqual(["Oak"]);

  // On a lane's name, it keeps its column.
  await carry(page, card("Pine"), head("Red"), 12);
  await expect.poll(() => cards("Done", "Red")).toEqual(["Pine"]);

  // From its menu: the columns of its lane, then its column elsewhere.
  await card("Cedar").hover();
  await actions("Cedar").click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "No value",
    "In progress",
    "Done",
    "No value",
    "Red",
  ]);
  expect(await accessibilityViolations(page)).toEqual([]);
  await choose("Red");
  await expect(page.getByText("Moved to Red", { exact: true })).toBeVisible();
  await expect
    .poll(() => cards("To do", "Red"))
    .toEqual(["Ash", "Birch", "Cedar"]);

  // From the keyboard, to a lane's name.
  await page.getByRole("button", { name: "Move Birch" }).focus();
  await page.keyboard.press("Enter");
  for (let step = 0; step < 40; step += 1) {
    if (await head("Blue").evaluate((it) => it === document.activeElement))
      break;
    await page.keyboard.press("Tab");
  }
  await expect(head("Blue")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => cards("To do", "Blue")).toEqual(["Birch"]);

  // A card added there holds what both say.
  await lane("In progress, Blue")
    .getByRole("button", { name: "Add a card" })
    .click();
  await page.keyboard.type("Elm");
  await page.keyboard.press("Enter");
  await expect.poll(() => cards("In progress", "Blue")).toEqual(["Elm"]);
  await page.keyboard.press("Escape");

  // Folded, a lane keeps its name and its count, for whoever folded it.
  await head("Red")
    .getByRole("button", { name: /^(?!Actions)/ })
    .click();
  await expect(lane("To do, Red")).toHaveCount(0);
  await page.reload();
  await expect.poll(() => cards("To do", "Blue")).toEqual(["Birch"]);
  await expect(
    head("Red").getByRole("button", { name: /^(?!Actions)/ }),
  ).toHaveAttribute("aria-expanded", "false");
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Collapse all" }).click();
  await expect(card("Birch")).toHaveCount(0);
  await expect.poll(lanes).toEqual(["No value", "Red", "Blue"]);
  await main.getByRole("button", { name: "Expand all" }).click();
  await expect(card("Birch")).toBeVisible();

  // The empty lanes go with the empty columns.
  await page.getByLabel("Hide empty columns and lanes").check();
  await expect.poll(lanes).toEqual(["Red", "Blue"]);
  await page.getByLabel("Hide empty columns and lanes").uncheck();

  // One field does not go both ways: the columns take it, the lanes go.
  await page
    .getByRole("combobox", { name: "Columns by" })
    .selectOption({ label: "Team" });
  await expect.poll(lanes).toEqual([]);
  await expect(lanesBy).toHaveValue("");
  await expect(lane("Red")).toBeVisible();
});

// While a card is held, someone else puts its row elsewhere: dropped, it does
// not take their change back.
test("a lane tells its figures, folded or not, and is hidden or shown alone from its head", async ({
  page,
}) => {
  const { tableId, lane, head, lanes, cards, lanesBy } = await openTeams(
    page,
    "Lane Counter",
    [
      { name: "Ash", status: "To do", team: "Red", points: 3 },
      { name: "Birch", status: "Done", team: "Red", points: 5 },
      { name: "Cedar", status: "To do", team: "Blue", points: 2 },
      { name: "Daisy", status: "To do" },
    ],
    (id) =>
      send(page, "catalog.addColumn", {
        tableId: id,
        name: "points",
        label: "Points",
        fieldType: "number",
      }),
  );
  await lanesBy.selectOption({ label: "Team" });
  await expect.poll(lanes).toEqual(["No value", "Red", "Blue"]);

  // The figure chosen for the columns is told of each lane too.
  await page.getByRole("button", { name: "Figures", exact: true }).click();
  await expect(
    page.getByText("Shown at the head of each column and each lane"),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "Points" }).selectOption("sum");
  await page.keyboard.press("Escape");
  /** The figures a lane tells under its name, its columns' left out. */
  const told = (name: string) =>
    lane(name).locator("dl").first().locator("dd").textContent();
  await expect.poll(() => told("Red")).toBe("8");
  await expect.poll(() => told("Blue")).toBe("2");
  await expect.poll(() => told("No value")).toBe("—");
  await expect(lane("To do, Red").locator("dd").first()).toHaveText("3");
  expect(await accessibilityViolations(page)).toEqual([]);

  // Folded, it keeps them, and they follow what someone else adds.
  await head("Red").getByRole("button", { name: /^Red/ }).click();
  await expect(lane("To do, Red")).toHaveCount(0);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Elder", status: "Done", team: "Red", points: 4 }],
  });
  await expect.poll(() => told("Red")).toBe("12");
  await expect(lane("Red").locator("dd")).toHaveCount(1);

  // Hidden, its rows leave the board, and the keyboard goes to the lane after
  // it, folded or not; to the one before it from the last.
  const act = async (name: string, action: string) => {
    await head(name)
      .getByRole("button", { name: `Actions for the lane ${name}` })
      .press("Enter");
    await page.getByRole("menuitem", { name: action }).press("Enter");
  };
  await act("No value", "Hide this lane");
  await expect.poll(lanes).toEqual(["Red", "Blue"]);
  await expect(head("Red")).toBeFocused();
  await act("Blue", "Hide this lane");
  await expect.poll(lanes).toEqual(["Red"]);
  await expect(head("Red")).toBeFocused();
  // Nothing is left to hide, but for its columns.
  await expect(
    page.getByRole("button", { name: /^Actions for the lane/ }),
  ).toHaveCount(0);

  // The filter says it, and taken away brings every lane back.
  const clear = page.getByRole("button", { name: "Remove filter" });
  await clear.first().click();
  await clear.first().click();
  await expect.poll(lanes).toEqual(["No value", "Red", "Blue"]);

  // A column hidden beside a lane shown alone: the one leaves the other.
  await act("Blue", "Show only this lane");
  await expect.poll(lanes).toEqual(["Blue"]);
  await expect(head("Blue")).toBeFocused();
  await lane("Done, Blue")
    .getByRole("button", { name: "Actions for the column Done" })
    .press("Enter");
  await page.getByRole("menuitem", { name: "Hide this column" }).press("Enter");
  await expect(lane("Done, Blue")).toHaveCount(0);
  await expect.poll(lanes).toEqual(["Blue"]);
  expect(await cards("To do", "Blue")).toEqual(["Cedar"]);
});

test("the link of a board in lanes draws them, and folds them for its visitor", async ({
  page,
  browser,
}) => {
  const { lanesBy, lanes } = await openTeams(page, "Lane Lender", [
    { name: "Ash", status: "To do", team: "Red" },
    { name: "Birch", status: "Done", team: "Red" },
    { name: "Cedar", status: "To do", team: "Blue" },
  ]);
  await lanesBy.selectOption({ label: "Team" });
  await expect.poll(lanes).toEqual(["No value", "Red", "Blue"]);
  await allSent(page);
  const viewId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  const { token } = await send<{ token: string }>(page, "catalog.createShare", {
    viewId,
  });

  const visitor = await browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.61" },
  });
  const reader = await visitor.newPage();
  await reader.goto(`/s/${token}`);
  const region = (name: string) =>
    reader.getByRole("region", { name, exact: true });
  const drawn = () =>
    reader
      .locator("[data-lane]")
      .evaluateAll((all) =>
        all.map((one) => one.getAttribute("aria-label") ?? ""),
      );
  // The lane of no value holds no row: nothing is carried there from a link.
  await expect.poll(drawn).toEqual(["Red", "Blue"]);
  const card = (stack: string, name: string) =>
    region(stack).getByRole("button", { name, exact: true });
  await expect(card("To do, Red", "Ash")).toBeVisible();
  await expect(card("Done, Red", "Birch")).toBeVisible();
  await expect(card("To do, Blue", "Cedar")).toBeVisible();
  await expect(
    region("To do, Blue").getByText("1", { exact: true }),
  ).toBeVisible();
  expect(await accessibilityViolations(reader)).toEqual([]);

  // Folded by its name, then all of them at once, and opened again.
  const fold = (name: string) =>
    region(name).getByRole("button", { name: new RegExp(`^${name}`) });
  await fold("Red").first().click();
  await expect(region("To do, Red")).toHaveCount(0);
  await expect(card("To do, Blue", "Cedar")).toBeVisible();
  await reader.getByRole("button", { name: "Collapse all" }).click();
  await expect(region("To do, Blue")).toHaveCount(0);
  await reader.getByRole("button", { name: "Expand all" }).click();
  await expect(card("To do, Red", "Ash")).toBeVisible();

  // A search is counted in each lane; a card opens on its row.
  await reader.getByRole("textbox", { name: "Search" }).fill("Cedar");
  await expect(card("To do, Red", "Ash")).toHaveCount(0);
  await card("To do, Blue", "Cedar").click();
  await expect(reader.getByRole("dialog")).toContainText("Cedar");
  await reader.keyboard.press("Escape");

  // Its field hidden in the view, the lanes go, and the columns stay.
  await send(page, "catalog.updateView", {
    viewId,
    patch: { hiddenFields: ["team"] },
  });
  await reader.reload();
  await expect(card("To do", "Ash")).toBeVisible();
  await expect.poll(drawn).toEqual([]);
  await visitor.close();
});

test("a card that someone else moves while it is carried stays where they put it", async ({
  page,
}) => {
  const { tableId, lane, head, cards, card, lanesBy } = await openTeams(
    page,
    "Card Holder",
    [
      { name: "Ash", status: "To do", team: "Red" },
      { name: "Birch", status: "To do", team: "Red" },
    ],
  );
  await lanesBy.selectOption({ label: "Team" });
  await expect.poll(() => cards("To do", "Red")).toEqual(["Ash", "Birch"]);
  const asked = encodeURIComponent(JSON.stringify({ tableId, limit: 10 }));
  const read = await page.request.get(`/trpc/rows.read?input=${asked}`);
  const { result } = (await read.json()) as {
    result: { data: { rows: Array<{ id: string; name: string }> } };
  };
  const ash = result.data.rows.find(({ name }) => name === "Ash")?.id;
  /** Someone else's change, once the board shows it. */
  const puts = async (status: string, team: string) => {
    const held = team === "No value" ? null : team;
    await send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: ash, values: { status, team: held } }],
    });
    await expect.poll(() => cards(status, team)).toContain("Ash");
  };
  const told = page.getByText(
    /^Someone changed this value while you were changing it/,
  );
  const close = async () => {
    await expect(told).toBeVisible();
    await page
      .getByRole("button", { name: "Close the notice" })
      .first()
      .click();
    await expect(told).toHaveCount(0);
  };

  // Meant for another lane alone.
  await carry(page, card("Ash"), lane("To do, Blue"), 90, () =>
    puts("Done", "Red"),
  );
  await close();
  await expect.poll(() => cards("Done", "Red")).toEqual(["Ash"]);
  // Let go of in the column it was taken from.
  await carry(page, card("Ash"), lane("Done, Red"), 90, () =>
    puts("In progress", "Red"),
  );
  await close();
  await expect.poll(() => cards("In progress", "Red")).toEqual(["Ash"]);
  // From the keyboard.
  await page.getByRole("button", { name: "Move Ash" }).focus();
  await page.keyboard.press("Enter");
  await puts("Done", "Red");
  const target = lane("To do, Blue");
  for (let step = 0; step < 40; step += 1) {
    if (await target.evaluate((it) => it === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
  await page.keyboard.press("Enter");
  await close();
  await expect.poll(() => cards("Done", "Red")).toEqual(["Ash"]);

  // A lane's name takes the team alone: their column stays, unless it is the
  // team they have changed.
  await carry(page, card("Ash"), head("Blue"), 12, () =>
    puts("In progress", "Red"),
  );
  await expect.poll(() => cards("In progress", "Blue")).toEqual(["Ash"]);
  await expect(told).toHaveCount(0);
  await carry(page, card("Ash"), head("Red"), 12, () =>
    puts("In progress", "No value"),
  );
  await close();
  await expect.poll(() => cards("In progress", "No value")).toEqual(["Ash"]);
  await page.reload();
  await expect.poll(() => cards("In progress", "No value")).toEqual(["Ash"]);

  // Gone from the board altogether, it is not dropped in silence.
  await carry(page, card("Ash"), lane("To do, Blue"), 90, async () => {
    await send(page, "rows.deleteMany", { tableId, rowIds: [ash] });
    await expect.poll(() => cards("In progress", "No value")).toEqual([]);
  });
  await expect(
    page.getByText("Not moved: this view no longer shows this row"),
  ).toBeVisible();
});

/** A state of a circuit, as it is saved. */
const state = (key: string, label: string, writable = true) => ({
  key,
  label,
  initial: key === "draft",
  writable,
  writableFields: null,
  delete: true,
  seal: false,
});
/** A step from a state to another, which its owner takes. */
const step = (
  key: string,
  label: string,
  from: string,
  to: string,
  more: { reason?: boolean; fields?: string[]; roles?: string[] } = {},
) => ({
  key,
  label,
  from,
  to,
  reason: false,
  fields: [],
  signature: "none",
  fourEyes: false,
  roles: ["owner"],
  madeRoles: [],
  ...more,
});
/** Gives a table's rows a circuit, and a field that shows their state. */
async function addCircuit(
  page: Page,
  tableId: string,
  states: ReturnType<typeof state>[],
  steps: ReturnType<typeof step>[],
): Promise<void> {
  await send(page, "catalog.saveCircuit", {
    tableId,
    circuit: { name: "Reviews", states, steps },
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "state",
    label: "State",
    fieldType: "row_state",
  });
}

// A card that goes to another state as well takes the step first, which may
// be given up, then its lane.
test("a kanban by the rows' state has lanes too, and a card takes its step before it changes lanes", async ({
  page,
}) => {
  const states = [
    state("draft", "Draft"),
    state("review", "In review"),
    state("kept", "Kept", false),
    state("ready", "Ready"),
  ];
  const steps = [
    step("submit", "Submit", "draft", "review", {
      reason: true,
      fields: ["team"],
    }),
    step("keep", "Keep", "draft", "kept"),
    step("prepare", "Prepare", "draft", "ready"),
    step("resume", "Resume", "ready", "draft"),
  ];
  const { tableId, cards, card, lanesBy, undo } = await openTeams(
    page,
    "State Lanes",
    [
      { name: "Ash", team: "Red" },
      { name: "Birch", team: "Red" },
      { name: "Cedar", team: "Blue" },
      { name: "Dogwood" },
    ],
    (tableId) => addCircuit(page, tableId, states, steps),
  );
  await page
    .getByRole("combobox", { name: "Columns by" })
    .selectOption({ label: "State" });
  await lanesBy.selectOption({ label: "Team" });
  await expect.poll(() => cards("Draft", "Red")).toEqual(["Ash", "Birch"]);
  // A row's state is what its columns say, never its lanes.
  await expect(lanesBy.locator("option")).toHaveText([
    "None",
    "Status",
    "Team",
  ]);
  const main = page.getByRole("main");
  const place = (name: string) => main.getByRole("region", { name });

  // Given up at the reason, nothing has moved.
  await carry(page, card("Ash"), place("In review, Blue"), 90);
  const asked = page.getByRole("dialog");
  await expect(asked).toBeVisible();
  await asked.getByRole("button", { name: "Cancel" }).click();
  // Closing, it still takes the press meant for a card.
  await expect(asked).toHaveCount(0);
  await expect.poll(() => cards("Draft", "Red")).toEqual(["Ash", "Birch"]);
  await expect(undo).toBeDisabled();

  await carry(page, card("Cedar"), place("Draft, Red"), 90);
  await expect
    .poll(async () => (await cards("Draft", "Red")).toSorted())
    .toEqual(["Ash", "Birch", "Cedar"]);
  await carry(page, card("Ash"), place("In review, Blue"), 90);
  await asked.getByRole("textbox").fill("Ready");
  await asked.getByRole("button", { name: "Confirm" }).click();
  await expect(asked).toHaveCount(0);
  await expect.poll(() => cards("In review", "Blue")).toEqual(["Ash"]);
  // A step is not undone, nor the lane it took the card to: said once, then
  // Undo goes on to the change before it.
  await expect.poll(() => allSent(page)).toBe(true);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(
    page.getByText(
      "“Submit” is a step of the circuit: Undo does not take it back, only another step does.",
    ),
  ).toBeVisible();
  await expect.poll(() => cards("In review", "Blue")).toEqual(["Ash"]);
  await expect(card("Cedar")).toBeVisible();
  await expect
    .poll(async () => (await cards("Draft", "Red")).toSorted())
    .toEqual(["Birch", "Cedar"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => cards("Draft", "Blue")).toEqual(["Cedar"]);
  await expect.poll(() => cards("In review", "Blue")).toEqual(["Ash"]);

  // A state that lets nothing change would leave it in its lane: said, and
  // the step is not taken.
  await carry(page, card("Birch"), place("Kept, Blue"), 90);
  await expect(
    page.getByText(
      "A row no longer changes lanes once it is Kept: change its lane first.",
    ),
  ).toBeVisible();
  await expect.poll(() => cards("Draft", "Red")).toEqual(["Birch"]);

  // Sent back before the first step is saved, it is in its own lane again.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/rows\.transition/, async (route) => {
    await held;
    await route.continue();
  });
  await carry(page, card("Birch"), place("Ready, Blue"), 90);
  await expect.poll(() => cards("Ready", "Blue")).toEqual(["Birch"]);
  await carry(page, card("Birch"), place("Draft, Red"), 90);
  await expect.poll(() => cards("Draft", "Red")).toEqual(["Birch"]);
  release();
  await expect.poll(() => allSent(page)).toBe(true);
  await page.unroute(/rows\.transition/);
  await page.reload();
  await expect.poll(() => cards("Draft", "Red")).toEqual(["Birch"]);

  // On its way to a lane, behind another card, it is in it: its step is not
  // refused for that.
  const saved = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/rows\.update/, async (route) => {
    await saved;
    await route.continue();
  });
  await carry(page, card("Ash"), place("In review, Red"), 90);
  await expect.poll(() => cards("In review", "Red")).toEqual(["Ash"]);
  await carry(page, card("Birch"), place("Draft, Blue"), 130);
  await expect.poll(() => cards("Draft", "Blue")).toEqual(["Cedar", "Birch"]);
  await carry(page, card("Birch"), place("Kept, Blue"), 90);
  const kept = place("Kept, Blue").getByRole("button", {
    name: "Birch",
    exact: true,
  });
  await expect(kept).toBeVisible();
  release();
  await expect(page.getByText("Saved at")).toBeVisible();
  await expect.poll(() => allSent(page)).toBe(true);
  await page.unroute(/rows\.update/);
  await page.reload();
  await expect(kept).toBeVisible();
  // Nothing changes there, and no step leads out of it: it has no handle.
  await expect.poll(() => cards("Draft", "Blue")).toEqual(["Cedar"]);
  await expect.poll(() => cards("Kept", "Blue")).toEqual([]);

  // An owner takes a step away and adds another: the board follows at once.
  const offered = page
    .getByRole("group", { name: "Move to", exact: true })
    .getByRole("menuitem");
  const offers = async (to: string[]) => {
    await page.getByRole("button", { name: "Actions for Ash" }).click();
    await expect(offered).toHaveText(to, { timeout: 2_000 });
    await page.keyboard.press("Escape");
    await expect(offered).toHaveCount(0);
  };
  const back = step("return", "Return", "review", "draft");
  const save = (more: typeof steps) =>
    send(page, "catalog.saveCircuit", {
      tableId,
      circuit: { name: "Reviews", states, steps: [...steps, ...more] },
    });
  await save([back]);
  await expect(() => offers(["Draft"])).toPass();
  await save([step("prefer", "Prefer", "review", "ready")]);
  await expect(() => offers(["Ready"])).toPass();

  // A step that wants the lane's field filled reads the row as it is.
  await carry(page, card("Dogwood"), place("In review, Red"), 90);
  await expect(
    page.getByText("“Submit” needs a value in Team: change its lane first."),
  ).toBeVisible();
  await expect.poll(() => cards("Draft", "No value")).toEqual(["Dogwood"]);
  await carry(page, card("Dogwood"), place("Draft, Red"), 90);
  await expect.poll(() => cards("Draft", "Red")).toEqual(["Dogwood"]);

  // What would refuse the lane is said before the step asks for anything, and
  // the reason its field wants is asked before the step is taken.
  await expect(undo).toBeEnabled();
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "team",
    required: true,
    requireReason: true,
  });
  await page.reload();
  await carry(page, card("Cedar"), place("In review, No value"), 90);
  await expect(page.getByText("A value is required")).toBeVisible();
  await expect(asked).toHaveCount(0);
  await expect.poll(() => cards("Draft", "Blue")).toEqual(["Cedar"]);
  await carry(page, card("Cedar"), place("Ready, Red"), 90);
  await expect(asked).toContainText("Reason for the change");
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
  await expect.poll(() => cards("Draft", "Blue")).toEqual(["Cedar"]);
  await page.reload();
  await expect.poll(() => cards("Draft", "Blue")).toEqual(["Cedar"]);
  await carry(page, card("Cedar"), place("Ready, Red"), 90);
  await asked.getByRole("textbox").fill("Lent");
  await asked.getByRole("button", { name: "Confirm" }).click();
  await expect(asked).toHaveCount(0);
  await expect.poll(() => cards("Ready", "Red")).toEqual(["Cedar"]);
});

// A step is taken or not as the server says, though its question has gone: the
// next Undo finds it, or what was done after it.
test("a step whose question is closed on its way ends as the server answers", async ({
  page,
  browser,
}) => {
  const team = ["owner", "validator"];
  const { tableId, lane, cards, card, lanesBy, undo } = await openTeams(
    page,
    "Step Taker",
    [
      { name: "Ash", team: "Red" },
      { name: "Birch", team: "Red" },
      { name: "Cedar", team: "Red" },
    ],
    (id) =>
      addCircuit(
        page,
        id,
        [
          state("draft", "Draft"),
          state("review", "In review"),
          state("done", "Over"),
        ],
        [
          step("submit", "Hand in", "draft", "review", {
            reason: true,
            roles: team,
          }),
          step("end", "End it", "review", "done", { reason: true }),
          step("back", "Send back", "review", "draft"),
        ],
      ),
  );
  await page
    .getByRole("combobox", { name: "Columns by" })
    .selectOption({ label: "State" });
  await lanesBy.selectOption({ label: "Team" });
  await expect
    .poll(() => cards("Draft", "Red"))
    .toEqual(["Ash", "Birch", "Cedar"]);
  const asked = page.getByRole("dialog");
  /** Answers the question, and holds the step until what it gives is called. */
  const answer = async () => {
    let letGo = () => {};
    const held = new Promise<void>((done) => (letGo = done));
    await page.route(
      "**/trpc/rows.transition**",
      async (route) => {
        await held;
        await route.continue();
      },
      { times: 1 },
    );
    const sent = page.waitForRequest(/rows\.transition/);
    await asked.getByRole("textbox").fill("Checked");
    await asked.getByRole("button", { name: "Confirm" }).click();
    await sent;
    return () => {
      const done = page.waitForResponse(/rows\.transition/);
      letGo();
      return done;
    };
  };

  // Closed by the person, the step taken all the same.
  await carry(page, card("Ash"), lane("In review, Red"), 90);
  let letGo = await answer();
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
  await letGo();
  await expect.poll(() => cards("In review", "Red")).toEqual(["Ash"]);
  await expect(undo).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(
    page.getByText(
      "“Hand in” is a step of the circuit: Undo does not take it back, only another step does.",
    ),
  ).toBeVisible();
  await expect(undo).toBeDisabled();

  // Closed once someone else has taken another, which leaves what was typed:
  // refused, it says so, and holds back no Undo.
  await card("Ash").click();
  await page.getByRole("button", { name: "End it" }).click();
  letGo = await answer();
  const rowId = new URL(page.url()).searchParams.get("row");
  await send(page, "rows.transition", {
    tableId,
    rowId,
    transitionKey: "back",
  });
  await expect.poll(() => cards("In review", "Red")).toEqual([]);
  await expect(asked.getByRole("textbox")).toHaveValue("Checked");
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
  await letGo();
  await expect(page.getByText("Status change refused")).toBeVisible();
  await expect(undo).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect
    .poll(async () => (await cards("Draft", "Red")).toSorted())
    .toEqual(["Ash", "Birch", "Cedar"]);
  await carry(page, card("Birch"), lane("Draft, Blue"), 90);
  await expect.poll(() => cards("Draft", "Blue")).toEqual(["Birch"]);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => cards("Draft", "Blue")).toEqual([]);

  // Who takes steps and writes no row carries what a step of theirs moves, and
  // nothing else, in a lane too.
  await send(page, "rows.transition", {
    tableId,
    rowId,
    transitionKey: "submit",
    reason: "Checked",
  });
  const own = await browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.171" },
  });
  const reader = await own.newPage();
  const email = `e2e-steps-${uniqueStamp()}@example.com`;
  await signUp(reader, {
    email,
    name: "Bo Steps",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  const baseId = /\/b\/([^/]+)/.exec(page.url())?.[1];
  await send(page, "catalog.invite", { baseId, email, role: "validator" });
  await reader.goto("/");
  await reader
    .getByRole("region", { name: "Invitations" })
    .getByRole("button", { name: "Accept" })
    .click();
  await expect(reader.getByText("You joined Lab")).toBeVisible();
  await reader.goto(page.url());
  const board = reader.getByRole("main");
  await expect(
    board.getByRole("button", { name: "Ash", exact: true }),
  ).toBeVisible();
  await expect(board.getByRole("button", { name: /^Move / })).toHaveCount(2);
  await expect(board.getByRole("button", { name: "Move Ash" })).toHaveCount(0);
  await own.close();
});

// A board has as many lanes as its field has values: those near the screen
// are drawn, and that of the row open in the panel.
test("a board of many lanes draws those in sight, and goes to the row opened by its link", async ({
  page,
}) => {
  await signUpWithTable(page, "Many Lanes");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const phases = Array.from({ length: 60 }, (_, at) => `Phase ${String(at)}`);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "phase",
    label: "Phase",
    fieldType: "single_select",
    config: { options: phases.map((name) => ({ name, color: "gray" })) },
  });
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: phases.flatMap((phase) =>
      ["a", "b", "c", "d"].map((part) => ({
        name: `${phase} ${part}`,
        status: "Done",
        phase,
      })),
    ),
  });
  const { id } = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Phases",
    viewType: "kanban",
    config: { stackColumn: "status", laneColumn: "phase" },
  });
  const address = `${page.url().split("/t/")[0] ?? ""}/t/${tableId}/${id}`;
  await page.goto(address);
  const lane = (name: string) => page.locator(`[data-lane="${name}"]`);
  const drawn = () => page.locator("[data-lane]:has([data-stack])").count();
  const card = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await expect(card("Phase 0 a")).toBeVisible();
  await expect(page.locator("[data-lane]")).toHaveCount(61);
  expect(await drawn()).toBeLessThan(15);

  // Gone through to its end, it draws no more of them than at first, and
  // each keeps its place: the way back is as long.
  const board = lane("Phase 0").locator("xpath=../..");
  const height = () => board.evaluate((it) => it.scrollHeight);
  const before = await height();
  await expect(async () => {
    await board.evaluate((it) => {
      it.scrollTop += 900;
    });
    await expect(card("Phase 59 a")).toBeInViewport({ timeout: 50 });
  }).toPass({ intervals: [50] });
  await expect.poll(drawn).toBeLessThan(15);
  expect(Math.abs((await height()) - before)).toBeLessThan(before / 20);

  await page.goto(`${address}?row=${ids[4 * 30 + 1] ?? ""}`);
  await expect(card("Phase 30 b")).toBeInViewport();
  await page
    .getByRole("complementary", { name: "Row details" })
    .getByRole("button", { name: "Next" })
    .click();
  await expect(card("Phase 30 c")).toHaveAttribute("aria-current", "true");
  await expect(card("Phase 30 c")).toBeInViewport();

  // Folded all, the board is far shorter: the lane one was on is still there.
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Collapse all" }).click();
  await expect(card("Phase 30 c")).toHaveCount(0);
  await expect(lane("Phase 30")).toBeInViewport();
  await main.getByRole("button", { name: "Expand all" }).click();
  await page
    .getByRole("complementary", { name: "Row details" })
    .getByRole("button", { name: "Close" })
    .click();

  // Opened from the keyboard, a card has it back, wherever one has gone.
  await board.evaluate((it) => {
    it.scrollTop = 0;
  });
  await card("Phase 0 b").press("Enter");
  const panel = page.getByRole("complementary", { name: "Row details" });
  await expect(panel).toBeFocused();
  await board.hover({ position: { x: 300, y: 300 } });
  await expect(async () => {
    await page.mouse.wheel(0, 900);
    await expect(lane("Phase 12")).toBeInViewport({ timeout: 50 });
  }).toPass({ intervals: [50] });
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(card("Phase 0 b")).toBeFocused();
});

// A lane is as tall as its tallest stack, and those further across are not drawn
// yet: what they will take is told from the cards that are.
test("the lanes of a board keep their height as one goes across it", async ({
  page,
}) => {
  await signUpWithTable(page, "Lane Crosser");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const stages = Array.from({ length: 20 }, (_, at) => `Stage ${String(at)}`);
  const teams = ["North", "South"];
  for (const [name, label, options] of [
    ["stage", "Stage", stages],
    ["team", "Team", teams],
  ] as const)
    await send(page, "catalog.addColumn", {
      tableId,
      name,
      label,
      fieldType: "single_select",
      options,
    });
  // Two cards in each stack but the first ones, taller than one with no field.
  await send(page, "rows.insertMany", {
    tableId,
    rows: teams.flatMap((team) =>
      stages.flatMap((stage, at) =>
        Array.from({ length: at < 10 ? 1 : 2 }, (_, card) => ({
          name: `${team} ${stage} ${String(card)}`,
          notes: "What is left to do there before the next team comes. ".repeat(
            4,
          ),
          stage,
          team,
        })),
      ),
    ),
  });
  const { id } = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Stages",
    viewType: "kanban",
    config: {
      stackColumn: "stage",
      laneColumn: "team",
      cardFields: ["status", "stage", "team", "notes"],
    },
  });
  await page.goto(`${page.url().split("/t/")[0] ?? ""}/t/${tableId}/${id}`);
  const card = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const heights = () =>
    page
      .locator("[data-lane]")
      .evaluateAll((all) =>
        all.map((one) => Math.round(one.getBoundingClientRect().height)),
      );
  await expect(card("South Stage 0 0")).toBeVisible();
  const before = await heights();
  const board = page.locator('[data-lane="North"]').locator("xpath=../..");
  const goAcross = () =>
    expect(async () => {
      await board.evaluate((it) => {
        it.scrollLeft += 600;
      });
      await expect(card("South Stage 19 1")).toBeInViewport({ timeout: 50 });
    }).toPass({ intervals: [50] });
  await goAcross();
  expect(await heights()).toEqual(before);

  // Once its cards show less, they are shorter, those across it too.
  await board.evaluate((it) => {
    it.scrollLeft = 0;
  });
  await expect(card("South Stage 0 0")).toBeVisible();
  await send(page, "catalog.updateView", {
    viewId: id,
    config: {
      stackColumn: "stage",
      laneColumn: "team",
      cardFields: ["status"],
    },
  });
  await expect(page.getByText("What is left to do").first()).toBeHidden();
  const shorter = await heights();
  expect(shorter.at(-1)).toBeLessThan(before.at(-1) ?? 0);
  await goAcross();
  expect(await heights()).toEqual(shorter);
});

/** The rows of twelve phases, wider and longer than the window. */
async function openPhases(page: Page, person: string) {
  await signUpWithTable(page, person);
  await page.setViewportSize({ width: 1000, height: 720 });
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const phases = Array.from({ length: 12 }, (_, at) => `Phase ${String(at)}`);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "phase",
    label: "Phase",
    fieldType: "single_select",
    config: { options: phases.map((name) => ({ name, color: "gray" })) },
  });
  for (const [name, fieldType] of [
    ["site", "text"],
    ["client", "text"],
    ["paid", "boolean"],
    ["due", "date"],
  ]) {
    await send(page, "catalog.addColumn", {
      tableId,
      name,
      label: `${name?.[0]?.toUpperCase() ?? ""}${name?.slice(1) ?? ""}`,
      fieldType,
    });
  }
  const told = { notes: "Dry", site: "North", client: "Acme" };
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [
      ...phases.flatMap((phase) => [
        { name: `${phase} a`, status: "To do", phase, ...told },
        { name: `${phase} b`, status: "Done", phase, ...told },
      ]),
      // A stack one goes through.
      ...Array.from({ length: 12 }, (_, at) => ({
        name: `Long ${String(at)}`,
        status: "In progress",
        phase: "Phase 2",
      })),
    ],
  });
  const { id } = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Phases",
    viewType: "kanban",
    // A lane is as tall as what its cards show, known once it is drawn.
    config: {
      stackColumn: "status",
      laneColumn: "phase",
      cardFields: ["notes", "site", "client", "paid"],
    },
  });
  const address = `${page.url().split("/t/")[0] ?? ""}/t/${tableId}/${id}`;
  await page.goto(address);
  const main = page.getByRole("main");
  const board = page.locator('[data-lane="Phase 0"]').locator("xpath=../..");
  await expect(board).toBeVisible();
  return {
    tableId,
    ids,
    address,
    board,
    /** How far across it is, and the lane at its top. */
    at: () =>
      board.evaluate((it) => ({
        left: it.scrollLeft,
        lane: [...it.querySelectorAll("[data-lane]")]
          .find(
            (lane) =>
              lane.getBoundingClientRect().bottom >
              it.getBoundingClientRect().top + 1,
          )
          ?.getAttribute("data-lane"),
      })),
    card: (name: string) => page.getByRole("button", { name, exact: true }),
    stack: (name: string) => main.getByRole("region", { name, exact: true }),
    head: (name: string) =>
      main
        .getByRole("group", { name: `Lane ${name}`, exact: true })
        .getByRole("button", { name: /^(?!Actions)/ }),
  };
}

test("a board in lanes is gone through across and down, and comes back where it was", async ({
  page,
}) => {
  const { tableId, ids, address, board, at, card, head } = await openPhases(
    page,
    "Lane Walker",
  );
  // Across to its last column, then down: the lanes reached are drawn.
  await head("Phase 1").click();
  await board.evaluate((it) => {
    it.scrollLeft = it.scrollWidth;
  });
  await expect(head("Phase 0")).toBeInViewport();
  await expect(head("Phase 1")).toBeInViewport();
  await expect(async () => {
    await board.evaluate((it) => {
      it.scrollTop += 300;
    });
    await expect(card("Phase 11 b")).toBeInViewport({ timeout: 50 });
  }).toPass({ intervals: [50] });
  await expect(head("Phase 11")).toBeInViewport();

  // Folded from its middle, a lane keeps its name under the pointer: pressed
  // again, it opens.
  await expect(async () => {
    await board.evaluate((it) => {
      it.scrollTop -= 90;
    });
    expect((await at()).lane).toBe("Phase 5");
  }).toPass({ intervals: [50] });
  const name = await head("Phase 5").boundingBox();
  if (!name) throw new Error("no name to press");
  const press = () => page.mouse.click(name.x + 20, name.y + name.height / 2);
  await press();
  await expect(head("Phase 5")).toHaveAttribute("aria-expanded", "false");
  await expect(head("Phase 5")).toBeInViewport();
  // Drawn with its cards: what is under it is pushed once, and not again as
  // they come.
  const heights = await page
    .locator('[data-lane="Phase 5"]')
    .evaluateHandle((it) => {
      const told: number[] = [];
      new ResizeObserver(() => {
        if (it.querySelector("[data-list]"))
          told.push(it.getBoundingClientRect().height);
      }).observe(it);
      return told;
    });
  await press();
  await expect(head("Phase 5")).toHaveAttribute("aria-expanded", "true");
  await expect(head("Phase 5")).toBeInViewport();
  await expect(card("Phase 5 a")).toBeVisible();
  await page.evaluate(
    () =>
      new Promise((drawn) => {
        requestAnimationFrame(() => requestAnimationFrame(drawn));
      }),
  );
  expect(await heights.evaluate((told) => told.length)).toBe(1);

  // Lanes that go over what is shown do not move it.
  const place = () =>
    head("Phase 6").evaluate((it) => it.getBoundingClientRect().top);
  const top = await place();
  const hides = page.getByLabel("Hide empty columns and lanes");
  await hides.check();
  await expect(page.locator('[data-lane=""]')).toHaveCount(0);
  expect(Math.abs((await place()) - top)).toBeLessThan(2);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Loose", status: "To do" }],
  });
  await expect(page.locator('[data-lane=""]')).toHaveCount(1);
  expect(Math.abs((await place()) - top)).toBeLessThan(2);
  await hides.uncheck();
  await expect(page.locator('[data-lane=""]')).toHaveCount(1);
  expect(Math.abs((await place()) - top)).toBeLessThan(2);

  // A stack gone through is where one left it.
  const long = page
    .locator('[data-lane="Phase 2"]')
    .getByRole("region", { name: "In progress, Phase 2", exact: true })
    .locator("[data-list]");
  await expect(async () => {
    await board.evaluate((it) => {
      it.scrollTop -= 200;
    });
    await expect(long).toBeInViewport({ timeout: 50 });
  }).toPass({ intervals: [50] });
  await long.evaluate((it) => {
    it.scrollTop = 300;
  });
  await expect(card("Long 0")).not.toBeInViewport();
  await expect(async () => {
    await board.evaluate((it) => {
      it.scrollTop += 300;
    });
    await expect(card("Phase 11 b")).toBeInViewport({ timeout: 50 });
  }).toPass({ intervals: [50] });
  await expect(card("Phase 3 a")).toHaveCount(0);
  expect(await long.evaluate((it) => it.scrollTop)).toBe(300);

  // Another view, and back.
  await board.evaluate((it) => {
    it.scrollLeft = it.scrollWidth;
  });
  const before = await at();
  expect(before.left).toBeGreaterThan(200);
  await page.getByRole("link", { name: "Grid", exact: true }).click();
  await expect(page.getByRole("grid")).toBeVisible();
  await page.getByRole("link", { name: "Phases", exact: true }).click();
  await expect(card(`${before.lane ?? ""} b`)).toBeInViewport();
  expect(await at()).toEqual(before);

  // A row opened by its link in a tab that was nowhere yet; sent far from
  // there, its card does not take the board along.
  const other = await page.context().newPage();
  await other.setViewportSize({ width: 1400, height: 720 });
  await other.goto(`${address}?row=${ids[2 * 9 + 1] ?? ""}`);
  const same = (name: string) =>
    other.getByRole("button", { name, exact: true });
  // The lanes over it are drawn after it, taller than was thought.
  await expect(same("Phase 8 b")).toBeInViewport({ ratio: 0.01 });
  await expect(same("Phase 7 b")).toBeAttached();
  await expect(same("Phase 9 b")).toBeInViewport();
  await same("Phase 9 b").hover();
  await other.getByRole("button", { name: "Actions for Phase 9 b" }).click();
  await other.getByRole("menuitem", { name: "Phase 0", exact: true }).click();
  await expect(other.getByText("Moved to Phase 0")).toBeVisible();
  await expect(same("Phase 9 a")).toBeInViewport();
});

test("the keyboard is never lost on a board in lanes, nor hidden under a lane's name", async ({
  page,
}) => {
  const { tableId, ids, board, card, stack, head } = await openPhases(
    page,
    "Lane Typist",
  );
  /** Whether what has the keyboard is drawn over what is around it. */
  const seen = () =>
    page.evaluate(() => {
      const holds = document.activeElement;
      const box = holds?.getBoundingClientRect();
      if (!holds || !box) return false;
      const top = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2,
      );
      return holds.contains(top);
    });
  // The heads of the first lane's columns are under its name.
  await board.evaluate((it) => {
    it.scrollTop = 50;
  });
  await stack("To do, Phase 0")
    .getByRole("button", { name: "Collapse column To do" })
    .focus();
  await expect.poll(seen).toBe(true);
  // The name itself is in its place already.
  await board.evaluate((it) => {
    it.scrollTop = 60;
  });
  await head("Phase 0").focus();
  expect(await board.evaluate((it) => it.scrollTop)).toBe(60);

  // A column hidden from its head, in a lane that is not the first.
  await stack("To do, Phase 2")
    .getByRole("button", { name: "Actions for the column To do" })
    .press("Enter");
  await page.getByRole("menuitem", { name: "Hide this column" }).press("Enter");
  await expect(card("Phase 0 a")).toHaveCount(0);
  await expect(stack("In progress, Phase 2")).toBeFocused();
  await expect(stack("In progress, Phase 2")).toBeInViewport();
  await page.getByRole("button", { name: "Remove filter" }).click();
  await expect(card("Phase 0 a")).toBeVisible();

  const choose = async (name: string, entry: string) => {
    await page
      .getByRole("button", { name: `Actions for ${name}`, exact: true })
      .press("Enter");
    await page
      .getByRole("menuitem", { name: entry, exact: true })
      .press("Enter");
  };
  const sendTo = async (name: string, to: string) => {
    await choose(name, to);
    await expect(page.getByText(`Moved to ${to}`).first()).toBeVisible();
  };
  // A card sent to a column that has none, from the board's last one.
  await board.evaluate((it) => {
    it.scrollTop = it.scrollHeight;
  });
  await sendTo("Phase 11 b", "In progress");
  await expect(stack("Done, Phase 11")).toBeFocused();

  // The last card of a column, then of a lane, leaves with it.
  await board.evaluate((it) => {
    it.scrollTop = 0;
  });
  await page.getByLabel("Hide empty columns and lanes").check();
  await sendTo("Phase 1 b", "Phase 2");
  await sendTo("Phase 1 a", "Phase 2");
  await expect(head("Phase 1")).toHaveCount(0);
  await expect(stack("To do, Phase 2")).toBeFocused();

  // So does a lane whose one column is hidden: the next one has the keyboard.
  await sendTo("Phase 3 b", "Phase 4");
  await stack("To do, Phase 3")
    .getByRole("button", { name: "Actions for the column To do" })
    .press("Enter");
  await page.getByRole("menuitem", { name: "Hide this column" }).press("Enter");
  await expect(head("Phase 3")).toHaveCount(0);
  await expect(stack("In progress, Phase 4")).toBeFocused();
  await page.getByRole("button", { name: "Remove filter" }).click();
  await expect(card("Phase 3 a")).toBeVisible();

  // What is being typed stays where it is, out of sight.
  const adding = stack("To do, Phase 0");
  await adding.getByRole("button", { name: "Add a card" }).click();
  await page.keyboard.type("Elm");
  await page.getByText("Lanes by").click();
  await board.evaluate((it) => {
    it.scrollTop = it.scrollHeight;
  });
  await expect(card("Phase 10 a")).toBeVisible();
  await expect(card("Phase 0 b")).toBeAttached();
  await expect(adding.getByRole("textbox")).toHaveValue("Elm");
  await board.evaluate((it) => {
    it.scrollTop = 0;
  });
  await adding.getByRole("textbox").press("Escape");

  // A card changed so that the view has it no more, the last of its lane.
  const { id } = await send<{ id: string }>(page, "catalog.createView", {
    tableId,
    name: "Unpaid",
    viewType: "kanban",
    config: {
      stackColumn: "status",
      laneColumn: "phase",
      cardFields: ["paid", "due"],
      hideEmptyStacks: true,
      filter: {
        conjunction: "and",
        conditions: [{ column: "paid", op: "is", value: false }],
      },
    },
  });
  await page.goto(`${page.url().split("/t/")[0] ?? ""}/t/${tableId}/${id}`);
  await choose("Phase 0 a", "Paid");
  await expect(card("Phase 0 a")).toHaveCount(0);
  await expect(stack("To do, Phase 0")).toBeFocused();
  await choose("Phase 0 b", "Paid");
  await expect(head("Phase 0")).toHaveCount(0);
  await expect(stack("Done, Phase 2")).toBeFocused();

  // A change given up, and one goes on: a lane that goes later, by someone
  // else, asks nothing of the keyboard.
  await choose("Phase 4 a", "Due");
  const editor = page.getByRole("dialog", { name: "Due" });
  await expect(editor).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(editor).toHaveCount(0);
  await stack("To do, Phase 4").click({ position: { x: 100, y: 3 } });
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await send(page, "rows.updateMany", {
    tableId,
    updates: [ids[8], ids[9], ids[7]].map((rowId) => ({
      rowId,
      values: { paid: true },
    })),
  });
  await expect(head("Phase 4")).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(
    "BODY",
  );
});
