import pg from "pg";
import { journeysDatabaseUrl } from "./database-url";
import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
  type WebSocketRoute,
} from "./journey";
import {
  accessibilityViolations,
  allSent,
  fitsAPhone,
  holdReplies,
  readIn,
  refuseUntilPressed,
  signUp,
  signUpWithTable,
  uniqueStamp,
  watchPolicy,
  makingAs,
} from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

const tableIdOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

/** A view of the open table, made from the tabs. */
async function newView(page: Page, type: string): Promise<void> {
  await page.getByRole("button", { name: "New view" }).click();
  await page.getByRole("menuitem", { name: type }).first().click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
}

/** The day of this month, as the API takes a date. */
function dayOfThisMonth(day: number): string {
  const now = new Date();
  return `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The fifteenth of the month two months back, as the API takes a date. */
function twoMonthsAgo(): string {
  const now = new Date();
  const then = new Date(now.getFullYear(), now.getMonth() - 2, 15);
  return `${String(then.getFullYear())}-${String(then.getMonth() + 1).padStart(2, "0")}-15`;
}

/**
 * Four rows, three to do and one in progress, each due this month; the
 * first has a site, which its card shows as a link.
 */
async function fourRows(page: Page): Promise<void> {
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "due",
    label: "Due",
    fieldType: "date",
  });
  await send(page, "catalog.addColumn", {
    tableId,
    name: "site",
    label: "Site",
    fieldType: "url",
  });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      {
        name: "Alpha",
        status: "To do",
        due: dayOfThisMonth(10),
        site: "https://example.org/alpha",
      },
      { name: "Bravo", status: "To do", due: dayOfThisMonth(11) },
      { name: "Charlie", status: "To do", due: dayOfThisMonth(12) },
      { name: "Delta", status: "In progress", due: dayOfThisMonth(13) },
    ],
  });
  await expect(page.getByRole("gridcell", { name: "Delta" })).toBeVisible();
}

/** Presses on one element, carries it over another, and lets go there. */
async function carry(
  page: Page,
  from: Locator,
  onto: Locator,
  at: { x: number; y: number },
): Promise<void> {
  const start = await from.boundingBox();
  const end = await onto.boundingBox();
  if (!start || !end) throw new Error("nothing to carry, or nowhere");
  await page.mouse.move(start.x + 12, start.y + 8);
  await page.mouse.down();
  // A drag starts once the pointer has moved, and a target takes it once
  // it has moved over it.
  await page.mouse.move(start.x + 40, start.y + 24, { steps: 4 });
  await page.mouse.move(end.x + at.x, end.y + at.y, { steps: 12 });
  await page.mouse.up();
}

// A kanban stacked by the row's state (ADR 0133): its stacks are the
// circuit's states, a card moves by a step, a step it cannot take is said,
// and one that asks a signature asks it.
test.describe("a kanban by the row's state", () => {
  test("moves a card by a step of its circuit", async ({ page }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "State Mover");
    await fourRows(page);
    await send(page, "catalog.addColumn", {
      tableId: tableIdOf(page),
      name: "state",
      label: "State",
      fieldType: "row_state",
    });
    await page.reload();
    await newView(page, "Kanban");
    await page.getByLabel("Columns by").selectOption("state");
    const stack = (name: string) =>
      page.getByRole("region", { name, exact: true });
    const handle = (name: string) =>
      page.getByRole("button", { name: `Move ${name}`, exact: true });
    const cardsOf = (name: string) =>
      stack(name)
        .getByRole("button", { name: /^Move / })
        .evaluateAll((handles) =>
          handles.map((item) =>
            (item.getAttribute("aria-label") ?? "").replace("Move ", ""),
          ),
        );
    await expect
      .poll(() => cardsOf("Draft"))
      .toEqual(["Alpha", "Bravo", "Charlie", "Delta"]);
    // A new row starts in the first state: only its stack adds one.
    await expect(
      stack("Draft").getByRole("button", { name: "Add a card" }),
    ).toHaveCount(1);
    await expect(
      stack("Submitted").getByRole("button", { name: "Add a card" }),
    ).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);

    // From the keyboard, into the next state: the step is taken.
    const carryTo = async (card: string, target: string) => {
      await handle(card).focus();
      await page.keyboard.press("Enter");
      await expect(async () => {
        await page.keyboard.press("Tab");
        await expect(stack(target)).toBeFocused({ timeout: 500 });
      }).toPass();
      await page.keyboard.press("Enter");
    };
    await carryTo("Alpha", "Submitted");
    await expect.poll(() => cardsOf("Submitted")).toEqual(["Alpha"]);

    // Back to a draft, no step leads: it is said, and the card stays.
    await carryTo("Alpha", "Draft");
    await expect(
      page.getByText("No step you may take leads from Submitted to Draft."),
    ).toBeVisible();
    await expect.poll(() => cardsOf("Submitted")).toEqual(["Alpha"]);

    // Its menu offers the states a step leads to, and no other.
    await page.getByRole("button", { name: "Actions for Alpha" }).focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("group", { name: "Move to" }).getByRole("menuitem"),
    ).toHaveText(["Locked"]);
    await page.keyboard.press("Escape");
    const placedThere = () => page.waitForResponse(/\/trpc\/rows\.move/);
    await page.getByRole("button", { name: "Actions for Bravo" }).focus();
    await page.keyboard.press("Enter");
    const last = placedThere();
    await page.getByRole("menuitem", { name: "Submitted" }).click();
    await expect.poll(() => cardsOf("Submitted")).toEqual(["Alpha", "Bravo"]);
    await last;

    // Dropped under another card, it stays there once the step is taken.
    const first = stack("Submitted").getByRole("group", { name: "Alpha" });
    const { height } = (await first.boundingBox()) ?? { height: 0 };
    // A page left between the step and its place would lose the place.
    const held: Array<() => void> = [];
    await page.route("**/trpc/rows.move**", async (route) => {
      await new Promise<void>((go) => held.push(go));
      await route.continue();
    });
    await expect.poll(() => allSent(page)).toBe(true);
    const saved = placedThere();
    await carry(
      page,
      stack("Draft").getByRole("group", { name: "Charlie" }),
      first,
      { x: 60, y: height - 6 },
    );
    const placed = ["Alpha", "Charlie", "Bravo"];
    await expect.poll(() => cardsOf("Submitted")).toEqual(placed);
    await expect.poll(() => held.length).toBe(1);
    expect(await allSent(page)).toBe(false);
    held[0]?.();
    await saved;
    await expect.poll(() => allSent(page)).toBe(true);
    await page.unroute("**/trpc/rows.move**");
    await page.reload();
    await expect.poll(() => cardsOf("Submitted")).toEqual(placed);

    // Locked, then a signature: the step asks it, and nothing moves unsigned.
    await carryTo("Alpha", "Locked");
    await expect.poll(() => cardsOf("Locked")).toEqual(["Alpha"]);
    // Its rows are sealed: no card there is a place to drop another beside.
    await expect(stack("Submitted").getByRole("group")).toHaveCount(2);
    await expect(stack("Locked").getByRole("group")).toHaveCount(0);
    await carryTo("Alpha", "Signed");
    const sign = page.getByRole("dialog", { name: "Sign" });
    await expect(sign).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(sign).toBeHidden();
    await page.reload();
    await expect.poll(() => cardsOf("Locked")).toEqual(["Alpha"]);

    // A state whose rows are done with is hidden, its column with them.
    await stack("Submitted")
      .getByRole("button", { name: "Actions for the column Submitted" })
      .click();
    await page.getByRole("menuitem", { name: "Hide this column" }).click();
    await expect(stack("Submitted")).toHaveCount(0);
    await expect.poll(() => cardsOf("Locked")).toEqual(["Alpha"]);
    expect(blocked).toEqual([]);
  });
});

// The views that draw rows as cards: what a person does to a card with the
// keyboard and with the pointer, and what stays after a reload.
test.describe("a kanban, a gallery, and a calendar", () => {
  test("open a card's row and move the card, from the keyboard and by the pointer", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Card Mover");
    await fourRows(page);
    const panel = page.getByRole("complementary", { name: "Row details" });
    // What a screen reader is told when a drag starts.
    const dragStarted = page.getByText(/Started dragging/);

    await newView(page, "Kanban");
    const stack = (name: string) =>
      page.getByRole("region", { name, exact: true });
    const card = (name: string) =>
      page.getByRole("button", { name: new RegExp(`^${name}`) });
    const handle = (name: string) =>
      page.getByRole("button", { name: `Move ${name}`, exact: true });
    /** The cards of a stack, in its order, by their handles. */
    const cardsOf = (name: string) =>
      stack(name)
        .getByRole("button", { name: /^Move / })
        .evaluateAll((handles) =>
          handles.map((item) =>
            (item.getAttribute("aria-label") ?? "").replace("Move ", ""),
          ),
        );
    await expect
      .poll(() => cardsOf("To do"))
      .toEqual(["Alpha", "Bravo", "Charlie"]);
    // A card is opened by its name, and an address among its fields stays
    // a link beside it: neither holds the other.
    await expect(card("Alpha")).toHaveAccessibleName("Alpha");
    await expect(
      stack("To do").getByRole("link", { name: "https://example.org/alpha" }),
    ).toHaveAttribute("href", "https://example.org/alpha");
    expect(await accessibilityViolations(page)).toEqual([]);

    // Enter on a card opens its row and nothing else: no drag starts under
    // it. The row's panel takes the keyboard, and Escape gives it back to
    // the card.
    for (const key of ["Enter", " "]) {
      // Reached as a keyboard user reaches it, by Tab from the card above:
      // a browser may draw the focus ring for the keyboard alone.
      await handle("Alpha").focus();
      await page.keyboard.press("Tab");
      await expect(card("Bravo")).toBeFocused();
      await page.keyboard.press(key);
      await expect(panel.getByRole("heading", { name: "Bravo" })).toBeVisible();
      await expect(panel).toBeFocused();
      await expect(panel).toHaveCSS("outline-style", "solid");
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
      await expect(card("Bravo")).toBeFocused();
    }
    // Nothing was said of a drag: what is said stays a few seconds.
    await expect(dragStarted).toHaveCount(0);

    // A card is picked up by its handle, the stop after the card and its menu,
    // carried to a stack with Tab, and dropped there with Enter: last, as
    // it is put beside no card. The stack keeps the keyboard.
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Actions for Bravo" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(handle("Bravo")).toBeFocused();
    await expect(handle("Bravo")).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Enter");
    await expect(dragStarted).toHaveCount(1);
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(stack("In progress")).toBeFocused({ timeout: 500 });
    }).toPass();
    await page.keyboard.press("Enter");
    await expect.poll(() => cardsOf("In progress")).toEqual(["Delta", "Bravo"]);
    await expect.poll(() => cardsOf("To do")).toEqual(["Alpha", "Charlie"]);
    await expect(stack("In progress")).toBeFocused();

    // Carried onto another card, it lands beside it: after the one below.
    await handle("Alpha").focus();
    await page.keyboard.press("Enter");
    const besideCharlie = stack("To do").getByRole("group", {
      name: "Charlie",
      exact: true,
    });
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(besideCharlie).toBeFocused({ timeout: 500 });
    }).toPass();
    await page.keyboard.press("Enter");
    await expect.poll(() => cardsOf("To do")).toEqual(["Charlie", "Alpha"]);

    // Escape puts a card back down where it was. Picked up, a card's own
    // stack is the first place offered.
    await handle("Charlie").focus();
    await page.keyboard.press("Enter");
    await expect(stack("To do")).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(handle("Charlie")).toBeFocused();
    await expect.poll(() => cardsOf("To do")).toEqual(["Charlie", "Alpha"]);
    expect(await accessibilityViolations(page)).toEqual([]);

    // By the pointer: onto the upper half of a card of another stack, the
    // card goes into that stack, above it. The order is the table's.
    await carry(page, card("Charlie"), card("Delta"), { x: 40, y: 6 });
    await expect
      .poll(() => cardsOf("In progress"))
      .toEqual(["Charlie", "Delta", "Bravo"]);
    // The first press after a drop is taken like any other: a browser may
    // send it without the pointer's own event, which a control follows
    // from the press to its release.
    await page.getByRole("button", { name: "Card fields" }).click();
    const shownOnCards = page.getByText("Shown on cards");
    await expect(shownOnCards).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shownOnCards).toBeHidden();
    await page.reload();
    await expect
      .poll(() => cardsOf("In progress"))
      .toEqual(["Charlie", "Delta", "Bravo"]);
    await expect.poll(() => cardsOf("To do")).toEqual(["Alpha"]);

    // A stack that asks why a card comes in, and is not told, refuses it:
    // the card keeps its place among the table's rows too.
    const status = { tableId: tableIdOf(page), name: "status" };
    await send(page, "catalog.updateColumn", {
      ...status,
      requireReason: true,
    });
    await page.reload();
    const ordered: string[] = [];
    page.on("requestfinished", (request) => {
      if (request.url().includes("rows.move")) ordered.push(request.url());
    });
    const why = page.getByRole("dialog", { name: "Reason for the change" });
    await carry(page, card("Alpha"), card("Bravo"), { x: 40, y: 6 });
    await expect(why).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(why).toBeHidden();
    await expect.poll(() => cardsOf("To do")).toEqual(["Alpha"]);
    expect(ordered).toEqual([]);
    // Told why, it comes in, above the card it was dropped on.
    await carry(page, card("Alpha"), card("Bravo"), { x: 40, y: 6 });
    await why.getByRole("textbox").fill("Started today");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => cardsOf("In progress"))
      .toEqual(["Charlie", "Delta", "Alpha", "Bravo"]);
    // The card is drawn there as it is dropped, and saved a moment later.
    await expect.poll(() => ordered.length).toBe(1);
    await send(page, "catalog.updateColumn", {
      ...status,
      requireReason: false,
    });
    await page.reload();

    // A gallery's card opens its row by a click in its middle, and from
    // the keyboard, and stays where it is.
    await newView(page, "Gallery");
    await card("Alpha").click();
    await expect(panel.getByRole("heading", { name: "Alpha" })).toBeVisible();
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
    await card("Delta").focus();
    await page.keyboard.press("Enter");
    await expect(panel.getByRole("heading", { name: "Delta" })).toBeVisible();
    await expect(panel).toBeFocused();
    const comment = panel.getByRole("textbox", { name: "Comment" });
    // A person chosen is written by their name, and what is typed at once
    // follows it. The comment sent mentions them; a deletion takes the
    // name whole.
    await comment.click();
    await page.keyboard.type("Ask @Card");
    await expect(
      page.getByRole("listbox", { name: "People to mention" }),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await page.keyboard.type("before Friday, @Card");
    await page.keyboard.press("Enter");
    await expect(comment).toHaveValue(
      "Ask @Card Mover before Friday, @Card Mover ",
    );
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await expect(comment).toHaveValue("Ask @Card Mover before Friday, ");
    await page.keyboard.type("please");
    await panel.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(
      panel.getByText("Ask @Card Mover before Friday, please"),
    ).toBeVisible();
    await expect(comment).toHaveValue("");
    // A person being mentioned is chosen or not: Escape closes that list
    // and keeps the comment being written, and the row.
    await comment.click();
    await page.keyboard.type("Seen with @Card");
    await expect(
      page.getByRole("listbox", { name: "People to mention" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("listbox", { name: "People to mention" }),
    ).toHaveCount(0);
    await expect(comment).toHaveValue("Seen with @Card");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(card("Delta")).toBeFocused();
    await expect(dragStarted).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);

    // A calendar names each day, and what it holds that day. An event is
    // carried to another day, and a day asked twice takes a new row.
    await newView(page, "Calendar");
    const month = new Intl.DateTimeFormat("en-GB", {
      month: "long",
      year: "numeric",
    }).format(new Date());
    const day = (number: number) =>
      page.getByRole("group", {
        name: new RegExp(`\\b${String(number)} ${month}$`),
      });
    await expect(day(10).getByRole("button", { name: "Alpha" })).toBeVisible();
    await carry(page, day(10).getByRole("button", { name: "Alpha" }), day(20), {
      x: 30,
      y: 60,
    });
    await expect(day(20).getByRole("button", { name: "Alpha" })).toBeVisible();
    // The day it left holds nothing: it went on counting the row, "+1".
    await expect(day(10).getByRole("button")).toHaveCount(0);
    await day(20).getByRole("button", { name: "Alpha" }).focus();
    await page.keyboard.press("Enter");
    await expect(panel).toBeFocused();
    // Enter opens the event, and adds no row to its day.
    await expect(panel.getByRole("heading", { name: "Alpha" })).toBeVisible();
    await expect(day(20).getByRole("button")).toHaveCount(1);
    const [year, monthNumber] = dayOfThisMonth(20).split("-");
    await expect(
      panel.getByText(`20/${monthNumber ?? ""}/${year ?? ""}`, { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(day(20).getByRole("button", { name: "Alpha" })).toBeFocused();
    await day(22).dblclick({ position: { x: 30, y: 60 } });
    await expect(
      panel.getByRole("heading", { name: "Untitled" }),
    ).toBeVisible();
    await expect(day(22).getByRole("button")).toHaveCount(1);
    // A row added from the bar takes today, so that the calendar shows
    // the row it just made. The page's clock is set to a day that holds
    // no row of this journey.
    await page.clock.setFixedTime(new Date(`${dayOfThisMonth(25)}T10:00:00`));
    // The day last clicked is the bar's choice until "Today" clears it.
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await page.getByRole("button", { name: "Add a row and open it" }).click();
    await expect(day(25).getByRole("button")).toHaveCount(1);
    await expect(
      panel.getByText(`25/${monthNumber ?? ""}/${year ?? ""}`, { exact: true }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // A day shows its events whole, however short the window: its week
    // grows with them, and the month scrolls. Where the month had no room
    // to spare, a day's fourth event was cut by the day's edge, and the
    // fifth was not drawn, with nothing to say they were there.
    for (let events = 2; events <= 5; events += 1) {
      await page.getByRole("button", { name: "Add a row and open it" }).click();
      await expect(day(25).getByRole("button")).toHaveCount(events);
    }
    const cutByTheDay = () =>
      day(25).evaluate((cell) => {
        const edge = cell.getBoundingClientRect().bottom;
        return [...cell.querySelectorAll("button")].filter(
          (event) => event.getBoundingClientRect().bottom > edge,
        ).length;
      });
    await page.setViewportSize({ width: 1280, height: 600 });
    await expect.poll(cutByTheDay).toBe(0);
    await page.setViewportSize({ width: 1280, height: 720 });

    // A day draws six of its rows and counts the others. The count is the
    // way to them: it opens the day's rows, and a row is opened from there.
    await send(page, "rows.insertMany", {
      tableId: tableIdOf(page),
      rows: Array.from({ length: 8 }, (_, index) => ({
        name: `Busy ${String(index + 1)}`,
        due: dayOfThisMonth(17),
      })),
    });
    const more = day(17).getByRole("button", { name: /^\+2 rows on / });
    await expect(more).toHaveText("+2");
    await more.click();
    // The day was not picked, and took no new row, by the click on its count.
    const busiest = page.getByRole("button", { name: "Busy 8", exact: true });
    await expect(busiest).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await busiest.click();
    await expect(panel.getByRole("heading", { name: "Busy 8" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(day(17).getByRole("button", { name: /^Busy / })).toHaveCount(
      6,
    );

    // A Saturday and a Sunday stand out from the days between them.
    const colours = await page.locator("[data-day]").evaluateAll((all) =>
      all.slice(7, 14).map((it) => ({
        weekend: new Date(it.dataset.day ?? "").getUTCDay() % 6 === 0,
        colour: getComputedStyle(it).backgroundColor,
      })),
    );
    const coloursOf = (weekend: boolean) =>
      new Set(
        colours
          .filter((one) => one.weekend === weekend)
          .map(({ colour }) => colour),
      );
    expect(coloursOf(true).size).toBe(1);
    expect([...coloursOf(true)]).not.toEqual([...coloursOf(false)]);

    // From the keyboard the month is one stop: the arrows walk its days,
    // the bar adds to the day reached, and Enter on a day adds there too.
    await page.keyboard.press("Escape");
    await day(3).click({ position: { x: 30, y: 60 } });
    await expect(day(3)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(day(4)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(day(11)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(day(10)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(day(3)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(day(4)).toBeFocused();
    await expect(page.locator('[data-day][tabindex="0"]')).toHaveCount(1);
    await expect(page.locator('[data-day][tabindex="0"]')).toHaveAttribute(
      "data-day",
      dayOfThisMonth(4),
    );
    await page.getByRole("button", { name: "Add a row and open it" }).click();
    await expect(day(4).getByRole("button")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await day(5).click({ position: { x: 30, y: 60 } });
    await page.keyboard.press("Enter");
    await expect(day(5).getByRole("button")).toHaveCount(1);
    await page.keyboard.press("Escape");
    expect(await accessibilityViolations(page)).toEqual([]);

    // A row that lasts several days is on each of them once the calendar
    // is given the date it ends on: it was on its first day alone. Each
    // of its days says which it is, to who does not see their edges join.
    await send(page, "catalog.addColumn", {
      tableId: tableIdOf(page),
      name: "until",
      label: "Until",
      fieldType: "date",
    });
    await send(page, "rows.insertMany", {
      tableId: tableIdOf(page),
      rows: [
        {
          name: "Workshop",
          due: dayOfThisMonth(6),
          until: dayOfThisMonth(8),
        },
        // Begun two months ago, and over on the second of this one.
        { name: "Voyage", due: twoMonthsAgo(), until: dayOfThisMonth(2) },
      ],
    });
    const workshop = (on: number, part?: string) =>
      day(on).getByRole("button", {
        name: part ? `Workshop, day ${part}` : "Workshop",
        exact: true,
      });
    await expect(workshop(6)).toBeVisible();
    await expect(day(7).getByRole("button")).toHaveCount(0);
    await expect(day(2).getByRole("button")).toHaveCount(0);
    await page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label: "Until" });
    await expect(workshop(6, "1 of 3")).toBeVisible();
    await expect(workshop(7, "2 of 3")).toBeVisible();
    await expect(workshop(8, "3 of 3")).toBeVisible();
    await expect(day(9).getByRole("button")).toHaveCount(0);
    // A row begun before the weeks shown is on those of its days they hold.
    await expect(
      day(2).getByRole("button", { name: /^Voyage, day (\d+) of \1$/ }),
    ).toBeVisible();
    await expect(day(3).getByRole("button")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    // Taken by its second day and dropped on the next, it starts a day
    // later and still lasts three: its end moved with its start.
    await carry(page, workshop(7, "2 of 3"), day(8), { x: 30, y: 60 });
    await expect(workshop(9, "3 of 3")).toBeVisible();
    await expect(workshop(7, "1 of 3")).toBeVisible();
    await expect(day(6).getByRole("button")).toHaveCount(0);
    // Opened from its last day, the row holds both dates as they were
    // written: the end was moved in the table, not only on the page.
    await workshop(9, "3 of 3").click();
    await expect(
      panel.getByRole("heading", { name: "Workshop" }),
    ).toBeVisible();
    for (const written of ["07", "09"]) {
      await expect(
        panel.getByText(`${written}/${monthNumber ?? ""}/${year ?? ""}`, {
          exact: true,
        }),
      ).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    // A day counts the row that goes on through it with those that start
    // there, and draws it first among the six it shows.
    await send(page, "rows.insertMany", {
      tableId: tableIdOf(page),
      rows: Array.from({ length: 7 }, (_, index) => ({
        name: `Full ${String(index + 1)}`,
        due: dayOfThisMonth(8),
      })),
    });
    await expect(
      day(8).getByRole("button", { name: /^\+2 rows on / }),
    ).toHaveText("+2");
    await expect(day(8).getByRole("button").first()).toHaveAccessibleName(
      "Workshop, day 2 of 3",
    );
    // Without an end, each row is on its first day again.
    await page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label: "None" });
    await expect(workshop(7)).toBeVisible();
    await expect(day(9).getByRole("button")).toHaveCount(0);
    await page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label: "Until" });
    await expect(workshop(9, "3 of 3")).toBeVisible();

    // Six weeks that hold more rows than the calendar reads: it says so,
    // and each day still counts every row that covers it, the day a row
    // goes on to as the day it starts, by what the database counts.
    const crowd: string[] = [];
    for (let batch = 0; batch < 2; batch += 1) {
      const made = await page.request.post("/trpc/rows.insertMany", {
        data: {
          tableId: tableIdOf(page),
          rows: Array.from({ length: 500 }, (_, index) => ({
            name: `Crowd ${String(batch * 500 + index + 1)}`,
            due: dayOfThisMonth(26),
            until: dayOfThisMonth(27),
          })),
        },
      });
      expect(made.ok(), await made.text()).toBe(true);
      crowd.push(
        ...((await made.json()) as { result: { data: { ids: string[] } } })
          .result.data.ids,
      );
    }
    await expect(
      page.getByText(/^The first 1,000 of 1,0\d\d rows$/),
    ).toBeVisible();
    for (const crowded of [26, 27]) {
      await expect(
        day(crowded).getByRole("button", { name: /^\+994 rows on / }),
      ).toHaveText("+994");
    }
    // The count of a day the rows go on to opens that day's rows too.
    await day(27)
      .getByRole("button", { name: /^\+994 rows on / })
      .click();
    await expect(page.getByText("The first 200 of 1,000 rows")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("The first 200 of 1,000 rows")).toBeHidden();
    await expect(
      day(8).getByRole("button", { name: /^\+2 rows on / }),
    ).toHaveText("+2");
    // Past its page the calendar's counts are the database's: they are
    // read again when rows go, where they said what the month first read.
    const few = await page.request.post("/trpc/rows.deleteMany", {
      data: { tableId: tableIdOf(page), rowIds: crowd.slice(0, 10) },
    });
    expect(few.ok(), await few.text()).toBe(true);
    for (const crowded of [26, 27]) {
      await expect(
        day(crowded).getByRole("button", { name: /^\+984 rows on / }),
      ).toHaveText("+984");
    }
    // Once they are gone, the page holds every row again and says so no more.
    const rest = crowd.slice(10);
    for (let from = 0; from < rest.length; from += 500) {
      const gone = await page.request.post("/trpc/rows.deleteMany", {
        data: {
          tableId: tableIdOf(page),
          rowIds: rest.slice(from, from + 500),
        },
      });
      expect(gone.ok(), await gone.text()).toBe(true);
    }
    await expect(page.getByText(/^The first 1,000 of /)).toHaveCount(0);
    await expect(day(27).getByRole("button")).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 600 });

    // On a phone the calendar's bar holds the month and its feed on one
    // line, over the days. The fields it places rows by wait with the
    // view's settings: they took two lines more from every month looked at.
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    const feed = page.getByRole("button", { name: "Subscribe" });
    await expect(feed).toBeInViewport({ ratio: 1 });
    const middle = async (of: Locator) => {
      const box = await of.boundingBox();
      return box ? Math.round(box.y + box.height / 2) : null;
    };
    expect(await middle(feed)).toBe(
      await middle(page.getByRole("button", { name: "Next month" })),
    );
    const placedBy = page.getByRole("combobox", { name: "Date" });
    await expect(placedBy).toHaveCount(0);
    const settings = page.getByRole("button", { name: "View settings" });
    await settings.click();
    await expect(placedBy).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByRole("combobox", { name: "End", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    expect(await accessibilityViolations(page)).toEqual([]);
    await settings.click();
    await expect(placedBy).toHaveCount(0);
    // A day there is too narrow to name its rows: each read "Row…". It
    // counts them, and the day chosen lists them under the month, whole,
    // each opening its row; tapping another day lists its own.
    const chosenDay = (number: number) =>
      page.getByRole("region", {
        name: new RegExp(`\\b${String(number)} ${month}$`),
      });
    await expect(chosenDay(5).getByRole("listitem")).toHaveCount(1);
    await expect(day(17).getByText("8 rows", { exact: true })).toHaveCount(1);
    await expect(day(17).getByRole("button")).toHaveCount(0);
    await day(17).click({ position: { x: 20, y: 30 } });
    await expect(chosenDay(17).getByRole("listitem")).toHaveCount(8);
    const lastBusy = chosenDay(17).getByRole("button", {
      name: "Busy 8",
      exact: true,
    });
    await lastBusy.scrollIntoViewIfNeeded();
    await expect(lastBusy).toBeInViewport({ ratio: 1 });
    expect(await accessibilityViolations(page)).toEqual([]);
    await lastBusy.click();
    await expect(panel.getByRole("heading", { name: "Busy 8" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(chosenDay(5)).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 720 });

    expect(blocked).toEqual([]);
  });
});

// A chart on a table that has no row yet says so, and is drawn once there is
// one: a dashboard is often made before its rows.
test.describe("a chart with nothing to draw", () => {
  test("is drawn once its table has a row, each time", async ({ page }) => {
    await signUpWithTable(page, "Early Charter");
    const tableId = tableIdOf(page);
    await page.getByRole("link", { name: "Dashboards" }).click();
    await page.getByLabel("New dashboard").fill("Board");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("button", { name: "Add a widget" }).click();
    const added = page.getByRole("dialog", { name: "Add a widget" });
    await added.getByLabel("Title", { exact: true }).fill("By status");
    await added.getByLabel("Type").selectOption({ label: "Chart" });
    await added.getByLabel("Group by").selectOption({ label: "Status" });
    await added.getByRole("button", { name: "Add", exact: true }).click();
    await expect(added).toBeHidden();
    const chart = page.getByRole("article", { name: "By status", exact: true });
    const nothing = chart.getByText("No row to count.");
    const drawn = chart.locator("svg text", { hasText: "To do" });
    await expect(nothing).toBeVisible();
    for (const name of ["Alpha", "Bravo"]) {
      const made = await page.request.post("/trpc/rows.insertMany", {
        data: { tableId, rows: [{ name, status: "To do" }] },
      });
      expect(made.ok(), await made.text()).toBe(true);
      const { ids } = (
        (await made.json()) as { result: { data: { ids: string[] } } }
      ).result.data;
      await expect(drawn).toBeVisible();
      await expect(nothing).toBeHidden();
      const gone = await page.request.post("/trpc/rows.deleteMany", {
        data: { tableId, rowIds: ids },
      });
      expect(gone.ok(), await gone.text()).toBe(true);
      await expect(nothing).toBeVisible();
    }
  });
});

// What failed to be read while the server was away is read once it is back,
// by itself: the page waited for "Try again", its connection long restored.
test.describe("a page read while the server is away", () => {
  test("is read once it is back", async ({ page }) => {
    await signUpWithTable(page, "Reed Again");
    let away = false;
    const links: WebSocketRoute[] = [];
    await page.routeWebSocket(/\/ws$/, (route) => {
      if (away) {
        void route.close({ code: 1000 });
        return;
      }
      links.push(route);
      route.connectToServer();
    });
    await page.route("**/trpc/**", (route) =>
      away ? route.abort("connectionrefused") : route.continue(),
    );
    await page.goto(page.url().replace(/\/t\/.*$/, ""));
    const activity = page
      .getByRole("main")
      .getByRole("link", { name: "Activity" });
    await expect(activity).toBeVisible();

    away = true;
    for (const link of links.splice(0)) await link.close({ code: 1000 });
    await activity.click();
    const failed = page
      .getByRole("alert")
      .filter({ hasText: "This page could not be loaded" });
    await expect(failed).toBeVisible();

    away = false;
    await expect(failed).toBeHidden({ timeout: 20_000 });
    await expect(
      page.getByRole("main").getByText("Reed Again").first(),
    ).toBeVisible();
  });
});

// Each view keeps its place in the tab, as each sheet of a workbook does:
// another view opens at its own top, and one comes back to the same rows and
// the same cell, by the browser's button, after a search, or once the page
// is drawn again.
test.describe("the place kept in a view", () => {
  test("is the row chosen in a search, once the search is cleared", async ({
    page,
  }) => {
    await signUpWithTable(page, "Found Reader");
    await send(page, "rows.insertMany", {
      tableId: tableIdOf(page),
      rows: Array.from({ length: 400 }, (_, index) => ({
        name: `Row ${String(index + 1)}`,
      })),
    });
    await page.reload();
    const grid = page.getByRole("grid");
    const named = (number: number) =>
      grid.getByRole("gridcell", {
        name: `Name: Row ${String(number)}`,
        exact: true,
      });
    const search = page.getByLabel("Search this view");
    await expect(named(1)).toBeInViewport();

    // Chosen among the eleven found: seen among its neighbours after.
    await search.fill("Row 37");
    await expect(named(1)).toHaveCount(0);
    await named(375).click();
    await search.fill("");
    await expect(named(375)).toBeInViewport();
    await expect(named(375)).toHaveAttribute("aria-selected", "true");
    // Two the search did not find: it is cleared once they are there.
    await expect(named(369)).toBeInViewport();
    await expect(named(380)).toBeInViewport();
    // The keyboard stays where the search was cleared.
    await expect(search).toBeFocused();

    // A search that chooses nothing leads back to where one was: no row it
    // finds is taken for chosen, whatever cell was active before it.
    await search.fill("Row 12");
    await expect(named(12)).toBeInViewport();
    await expect(grid).not.toHaveAttribute("aria-activedescendant", /./);
    await search.fill("");
    await expect(named(375)).toBeInViewport();

    // A row opened from what was found counts as chosen.
    await search.fill("Row 20");
    await expect(named(20)).toBeInViewport();
    await grid.getByRole("row", { name: /Row 205/ }).hover();
    await grid
      .getByRole("row", { name: /Row 205/ })
      .getByRole("button", { name: "Expand row" })
      .click();
    await expect(
      page.getByRole("complementary").getByText("Row 205").first(),
    ).toBeVisible();
    await search.fill("");
    await expect(named(205)).toBeInViewport();
    await expect(named(199)).toBeInViewport();
    await expect(named(210)).toBeInViewport();
  });

  test("is found again, whichever way one comes back", async ({ page }) => {
    await signUpWithTable(page, "Placed Reader");
    const tableId = tableIdOf(page);
    await send(page, "rows.insertMany", {
      tableId,
      rows: Array.from({ length: 400 }, (_, index) => ({
        name: `Row ${String(index + 1)}`,
      })),
    });
    for (const viewType of ["grid", "gallery"]) {
      await send(page, "catalog.createView", {
        tableId,
        name: `Another ${viewType}`,
        viewType,
        config: {},
      });
    }
    await page.reload();
    const grid = page.getByRole("grid");
    const row = (number: number) =>
      page.getByRole("main").getByText(`Row ${String(number)}`, {
        exact: true,
      });
    await expect(row(1)).toBeVisible();
    await grid.hover();
    await page.mouse.wheel(0, 32 * 250);
    await row(256).click();
    const isThere = async () => {
      await expect(row(256)).toBeInViewport();
      await expect(
        grid.locator('[role="gridcell"][aria-selected="true"]'),
      ).toHaveText("Row 256");
    };
    await isThere();

    // Another grid starts at its first row, with no cell chosen in it.
    await page.getByRole("link", { name: "Another grid" }).click();
    await expect(row(1)).toBeInViewport();
    await expect(grid).not.toHaveAttribute("aria-activedescendant", /./);
    await page.goBack();
    await isThere();
    // Left before its rows have come, it takes nothing of the first one's place.
    const letGo = await holdReplies(page, /^rows\.read$/);
    await page.getByRole("link", { name: "Another grid" }).click();
    await expect(grid).toHaveCount(0);
    await page.goBack();
    await letGo();
    await isThere();

    // What a search finds is shown from its first row; cleared, one is back.
    const search = page.getByLabel("Search this view");
    await search.fill("Row 1");
    await expect(
      grid.getByRole("gridcell", { name: "Name: Row 1", exact: true }),
    ).toBeInViewport();
    // It is still made when one comes back from another page, and once the
    // page is drawn again; the address never tells it.
    const address = page.url();
    await page
      .getByRole("main")
      .getByRole("link", { name: "Lab", exact: true })
      .click();
    await expect(grid).toHaveCount(0);
    await page.goBack();
    await expect(search).toHaveValue("Row 1");
    await expect(row(256)).toHaveCount(0);
    expect(page.url()).toBe(address);
    await page.reload();
    await expect(search).toHaveValue("Row 1");
    await search.fill("");
    await isThere();

    // Cards, as many to a line as the window takes.
    await page.getByRole("link", { name: "Another gallery" }).click();
    await expect(row(1)).toBeInViewport();
    await row(1).hover();
    await page.mouse.wheel(0, 6_000);
    await expect(row(1)).toHaveCount(0);
    const cards = page.getByRole("main").getByText(/^Row \d+$/);
    const inView = () =>
      cards.evaluateAll((all) =>
        all
          .filter((card) => {
            const { top, bottom } = card.getBoundingClientRect();
            return top > 300 && bottom < window.innerHeight;
          })
          .map((card) => card.textContent),
      );
    // Read once the wheel has run its course: some browsers glide.
    let seen = "";
    await expect
      .poll(async () => {
        const before = seen;
        [seen = ""] = await inView();
        return seen !== "" && seen === before;
      })
      .toBe(true);

    // Away from the table and back, then drawn again.
    await page.getByRole("link", { name: "TableurDB" }).first().click();
    await expect(cards).toHaveCount(0);
    await page.goBack();
    await expect.poll(inView).toContain(seen);
    await page.goBack();
    await isThere();
    await page.reload();
    await isThere();
  });

  // Cards take their own height as they are drawn, and are read on the way.
  test("is the first row, or the last, at one press of Home or End", async ({
    page,
  }) => {
    await signUpWithTable(page, "End Presser");
    const tableId = tableIdOf(page);
    const fields = ["points", "weight", "length", "width"];
    for (const name of fields) {
      await send(page, "catalog.addColumn", {
        tableId,
        name,
        label: name,
        fieldType: "number",
      });
    }
    await send(page, "rows.insertMany", {
      tableId,
      rows: Array.from({ length: 300 }, (_, at) => ({
        name: `Row ${String(at + 1)}`,
        status: "To do",
        ...Object.fromEntries(
          fields.slice(0, at % 2 ? 1 : 4).map((name) => [name, at]),
        ),
      })),
    });
    for (const [viewType, config] of [
      ["gallery", {}],
      ["list", { cardFields: fields }],
      ["kanban", { stackColumn: "status", cardFields: fields }],
      ["grid", {}],
    ] as const) {
      await send(page, "catalog.createView", {
        tableId,
        name: `By ${viewType}`,
        viewType,
        config,
      });
    }
    await page.reload();
    const main = page.getByRole("main");
    const row = (number: number) =>
      main.getByText(`Row ${String(number)}`, { exact: true });
    // The last ones are drawn a few frames before they are read.
    await page.route("**/trpc/*rows.read*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      await route.continue();
    });
    for (const [viewType, width] of [
      ["gallery", 1280],
      ["list", 1280],
      ["kanban", 1280],
      // Cards too on a phone.
      ["grid", 390],
    ] as const) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page
        .getByRole("link", { name: `By ${viewType}`, exact: true })
        .click();
      await expect(row(1)).toBeVisible();
      await page.setViewportSize({ width, height: 800 });
      await expect(row(1)).toBeInViewport();
      // On what scrolls the cards, as a click between two of them puts it.
      await row(1).evaluate((name) => {
        let over = name.parentElement;
        while (over && !/auto/.test(getComputedStyle(over).overflowY)) {
          over = over.parentElement;
        }
        if (over) over.tabIndex = -1;
        over?.focus();
      });
      await page.keyboard.press("End");
      await expect(row(300)).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Home");
      await expect(row(1)).toBeInViewport({ ratio: 1 });
    }
  });

  // A timeline and a calendar go by days: one comes back to those one had gone
  // to, and a row opened by its address is drawn on its own.
  test("is found again with its days, which are those of the row opened", async ({
    page,
    browser,
  }) => {
    await signUpWithTable(page, "Dated Reader");
    const tableId = tableIdOf(page);
    for (const [name, fieldType] of [
      ["start", "date"],
      ["due", "date"],
      ["opens", "datetime"],
    ]) {
      await send(page, "catalog.addColumn", { tableId, name, fieldType });
    }
    const inserted = await page.request.post("/trpc/rows.insertMany", {
      data: {
        tableId,
        rows: [
          ...Array.from({ length: 300 }, (_, index) => ({
            name: `Row ${String(index + 1)}`,
            start: "2027-04-05",
            due: "2027-04-07",
          })),
          { name: "Far", start: "2027-04-28", due: "2027-04-29" },
          { name: "Undated" },
        ],
      },
    });
    const { ids } = (
      (await inserted.json()) as { result: { data: { ids: string[] } } }
    ).result.data;
    const dated = { startColumn: "start", endColumn: "due" };
    for (const [name, viewType, config] of [
      ["Season", "timeline", { ...dated, timelineScale: "day" }],
      ["Agenda", "calendar", dated],
      ["Hours", "calendar", { startColumn: "opens", calendarScale: "week" }],
    ] as const) {
      await send(page, "catalog.createView", {
        tableId,
        name,
        viewType,
        config,
      });
    }
    await page.clock.setFixedTime(new Date("2027-02-10T10:00:00"));
    await page.reload();
    const main = page.getByRole("main");
    const tab = (name: string) =>
      page.getByRole("link", { name, exact: true }).click();
    const on = (period: string) => main.getByText(period, { exact: true });
    const next = async (button: string, times: number) => {
      for (let time = 0; time < times; time += 1) {
        await main.getByRole("button", { name: button }).click();
      }
    };

    await tab("Season");
    await expect(on("February 2027")).toBeVisible();
    await next("Next period", 2);
    await expect(on("April 2027")).toBeVisible();
    const line = (name: string) =>
      main.getByRole("button", { name, exact: true }).first();
    await line("Row 1").hover();
    await page.mouse.wheel(0, 36 * 120);
    const seen = line("Row 126");
    await expect(seen).toBeInViewport();
    const placeOf = async () => Math.round((await seen.boundingBox())?.y ?? 0);
    // Read once the wheel has run its course: some browsers glide.
    let place = 0;
    await expect
      .poll(async () => {
        const before = place;
        place = await placeOf();
        return place === before;
      })
      .toBe(true);

    await tab("Hours");
    const midnight = main.locator("[data-hours]").first();
    await expect(midnight).toBeVisible();
    // Once its rows are read, it opens on the first of them.
    await expect(main.locator("[aria-busy=true]")).toHaveCount(0);
    await midnight.hover();
    await page.mouse.wheel(0, 2_000);
    const evening = async () =>
      Math.round((await midnight.boundingBox())?.y ?? 0);
    let hours = 0;
    await expect
      .poll(async () => {
        const before = hours;
        hours = await evening();
        return hours === before;
      })
      .toBe(true);

    await tab("Agenda");
    await expect(on("February 2027")).toBeVisible();
    await next("Next month", 1);
    await expect(on("March 2027")).toBeVisible();

    await tab("Hours");
    await expect.poll(evening).toBe(hours);
    // So too through a view left before its rows have come.
    const letGo = await holdReplies(page, /^rows\.read$/);
    await tab("Agenda");
    await expect(on("March 2027")).toBeVisible();
    await tab("Hours");
    await expect(midnight).toBeVisible();
    await letGo();
    await expect.poll(evening).toBe(hours);
    await page.reload();
    await expect.poll(evening).toBe(hours);
    await tab("Season");
    await expect(on("April 2027")).toBeVisible();
    await expect.poll(placeOf).toBe(place);
    await page.reload();
    await expect(on("April 2027")).toBeVisible();
    await expect.poll(placeOf).toBe(place);
    await tab("Agenda");
    await expect(on("March 2027")).toBeVisible();
    await page.reload();
    await expect(on("March 2027")).toBeVisible();
    await main.getByRole("button", { name: "Today", exact: true }).click();
    await expect(on("February 2027")).toBeVisible();

    // The address of a row opens the days it is on, as far down as it is; that
    // of a row without a date opens the view as it was left.
    const panel = page.getByRole("complementary", { name: "Row details" });
    const opened = (index: number, name: string) => {
      const address = new URL(page.url());
      address.searchParams.set("row", ids[index] ?? "");
      return page
        .goto(address.href)
        .then(() => expect(panel.getByRole("heading", { name })).toBeVisible());
    };
    const far = main.getByRole("button", { name: /^Far/ });
    await opened(300, "Far");
    await expect(on("April 2027")).toBeVisible();
    await expect(far).toHaveCount(2);
    await main.getByRole("button", { name: "Today", exact: true }).click();
    await expect(on("February 2027")).toBeVisible();
    await opened(301, "Undated");
    await expect(on("February 2027")).toBeVisible();
    await tab("Season");
    await main.getByRole("button", { name: "Today", exact: true }).click();
    await expect(on("February 2027")).toBeVisible();
    await opened(300, "Far");
    await expect(on("April 2027")).toBeVisible();
    await expect(far.first()).toBeInViewport({ ratio: 1 });
    await expect(far.last()).toBeInViewport({ ratio: 1 });
    expect(await accessibilityViolations(page)).toEqual([]);

    // A finger's lists write larger: the scale's word is read whole there too.
    await main.getByRole("combobox", { name: "Scale" }).selectOption("weeks");
    await expect.poll(() => allSent(page)).toBe(true);
    await readIn(page, "fr");
    const own = await browser.newContext({
      storageState: await page.context().storageState(),
      viewport: { width: 1440, height: 900 },
      hasTouch: true,
    });
    const touch = await own.newPage();
    const scale = touch.getByRole("combobox", { name: "Échelle" });
    await touch.goto(page.url());
    for (const [view, word] of [
      ["Season", "4 semaines"],
      ["Hours", "Semaine"],
    ] as const) {
      await touch.getByRole("link", { name: view, exact: true }).click();
      await expect(scale.locator("option:checked")).toHaveText(word);
      // As wide as its longest word asks, the arrow's room with it.
      expect(
        await scale.evaluate((list) => {
          const given = list.getBoundingClientRect().width;
          list.style.width = "max-content";
          const whole = list.getBoundingClientRect().width;
          list.style.width = "";
          return whole - given;
        }),
      ).toBeLessThanOrEqual(0);
    }
    await own.close();
  });
});

// The row's panel is one step from its table: the browser's button closes it,
// where it covers a phone's whole screen too, and never leaves the table for
// it. Whatever rows it showed in turn, one step is all it adds.
test.describe("the row's panel and the browser's buttons", () => {
  test("is closed by Back, and opened again by Forward or by its address", async ({
    page,
  }) => {
    await signUpWithTable(page, "Stella Step");
    const tableId = tableIdOf(page);
    await send(page, "rows.insertMany", {
      tableId,
      rows: ["Alpha", "Bravo", "Charlie"].map((name) => ({ name })),
    });
    // Come to from the base's page, which one more step back leads to.
    const table = new URL(page.url()).pathname;
    const base = table.replace(/\/t\/.*$/, "");
    await page.goto(base);
    // Named twice there once it has been opened: among the last ones, too.
    await page
      .getByRole("main")
      .locator(`a[href^="${base}/t/"]`)
      .first()
      .click();
    const panel = page.getByLabel("Row details");
    const title = (name: string) => panel.getByRole("heading", { name });
    const names = page.locator('[role="gridcell"][data-column="name"]');
    await expect(names).toHaveText(["Alpha", "Bravo", "Charlie"]);

    await page
      .getByRole("button", { name: /^Expand row/ })
      .first()
      .click();
    await expect(title("Alpha")).toBeVisible();
    for (const next of ["Bravo", "Charlie"]) {
      await panel.getByRole("button", { name: "Next row" }).click();
      await expect(title(next)).toBeVisible();
    }
    // Beside another view, it stays open.
    await send(page, "catalog.createView", {
      tableId,
      name: "Beside",
      viewType: "gallery",
      config: {},
    });
    await expect(page).toHaveURL(/\?row=/);
    await page.goBack();
    await expect(panel).toHaveCount(0);
    await expect(names).toHaveText(["Alpha", "Bravo", "Charlie"]);
    await page.goForward();
    await expect(title("Charlie")).toBeVisible();
    await page.reload();
    await expect(title("Charlie")).toBeVisible();
    await page.getByRole("link", { name: "Beside" }).click();
    await expect(names).toHaveCount(0);
    await expect(title("Charlie")).toBeVisible();
    await page.goBack();
    await expect(names).toHaveCount(3);
    // Closed by its button after a reload, it still leaves no step behind.
    await panel.getByRole("button", { name: "Close" }).click();
    await expect(panel).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`${table}$`));

    // On a phone it covers the table. What was being typed in it is saved as
    // one goes back, as it is by its button.
    await page.setViewportSize({ width: 390, height: 844 });
    const card = (name: string) =>
      page.getByRole("main").getByRole("button", { name, exact: true });
    await card("Bravo").click();
    await expect(title("Bravo")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await panel.getByRole("button", { name: "Edit Name" }).click();
    await panel.getByRole("textbox", { name: "Name" }).fill("Bravissimo");
    await page.goBack();
    await expect(panel).toHaveCount(0);
    await expect(card("Bravissimo")).toBeVisible();

    // A cell of the grid too, when one leaves the table; and no step is left
    // of the rows opened: this one leaves it.
    await page.setViewportSize({ width: 1280, height: 720 });
    await names.nth(2).dblclick();
    await page.getByRole("textbox", { name: "Name" }).fill("Carlotta");
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${base}$`));
    await page.goForward();
    await expect(names).toHaveText(["Alpha", "Bravissimo", "Carlotta"]);
  });
});

// A dashboard's widgets are moved the same way while it is arranged: by
// a handle, onto another widget, whose place the one moved takes. One of
// them shows a view of a table.
test.describe("a dashboard", () => {
  test("moves a widget from the keyboard, and shows a table's only view", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    // A part of a chart with no place is written "NaN", and the browser says so.
    const misdrawn: string[] = [];
    page.on("console", (message) => {
      if (message.text().includes("NaN")) misdrawn.push(message.text());
    });
    await signUpWithTable(page, "Board Mover");
    const samplesId = tableIdOf(page);
    await send(page, "catalog.addColumn", {
      tableId: tableIdOf(page),
      name: "amount",
      label: "Amount",
      fieldType: "number",
      config: { number: { style: "currency", currency: "EUR", precision: 2 } },
    });
    await send(page, "catalog.addColumn", {
      tableId: tableIdOf(page),
      name: "due",
      label: "Due",
      fieldType: "date",
    });
    await send(page, "rows.insertMany", {
      tableId: tableIdOf(page),
      rows: [
        { name: "Alpha", status: "To do", amount: "34.2", due: "2026-01-09" },
        { name: "Bravo", status: "Done", amount: "1200.5", due: "2026-03-31" },
      ],
    });
    // A second table, which has none of the first one's fields.
    const made = await page.request.post("/trpc/catalog.createTable", {
      data: {
        baseId: /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
        name: "Ledger",
        columns: [{ name: "title", label: "Title", fieldType: "text" }],
      },
    });
    expect(made.ok(), await made.text()).toBe(true);
    await send(page, "rows.insertMany", {
      tableId: ((await made.json()) as { result: { data: { id: string } } })
        .result.data.id,
      rows: [{ title: "Opening" }],
    });
    await page.getByRole("link", { name: "Dashboards" }).click();
    await page.getByLabel("New dashboard").fill("Board");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    for (const title of ["First", "Second", "Third"]) {
      await page.getByRole("button", { name: "Add a widget" }).click();
      const added = page.getByRole("dialog", { name: "Add a widget" });
      await added.getByLabel("Title", { exact: true }).fill(title);
      await added.getByRole("button", { name: "Add", exact: true }).click();
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
    }
    const widget = (title: string) =>
      page.getByRole("article", { name: title, exact: true });
    /** The widgets as they are read: by row, then by column. */
    const board = () =>
      page.getByRole("article").evaluateAll((articles) =>
        articles
          .map((article) => ({
            title: article.getAttribute("aria-label") ?? "",
            box: article.getBoundingClientRect(),
          }))
          .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)
          .map((item) => item.title),
      );
    await expect.poll(board).toEqual(["First", "Second", "Third"]);

    // A widget's menu opens from the keyboard, and nothing is picked up.
    await page.getByRole("button", { name: "Actions for First" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Actions for First" }),
    ).toBeFocused();
    await expect(page.getByText(/Started dragging/)).toHaveCount(0);

    // Picked up by its handle, the first widget is offered the others in
    // turn, and takes the place of the one it is dropped on.
    await page.keyboard.press("Shift+Tab");
    await expect(
      page.getByRole("button", { name: "Move First" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(widget("Second")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(widget("Third")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(board).toEqual(["Second", "Third", "First"]);
    await expect(widget("Third")).toBeFocused();
    expect(await accessibilityViolations(page)).toEqual([]);

    // Its size goes a step at a time from its menu, said once it is kept,
    // and taken back as a move is.
    const widthOf = async () =>
      Math.round((await widget("First").boundingBox())?.width ?? 0);
    const before = await widthOf();
    await page.getByRole("button", { name: "Actions for First" }).click();
    // A figure starts two rows tall, the least a widget may be.
    await expect(
      page.getByRole("menuitem", { name: "Shorter" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("menuitem", { name: "Wider" }).click();
    await expect(
      page.getByText("First: 4 columns of 12 wide, 2 rows tall"),
    ).toBeAttached();
    await expect.poll(widthOf).toBeGreaterThan(before);
    await expect.poll(board).toEqual(["Second", "Third", "First"]);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(widthOf).toBe(before);
    // Made again under another name, it takes the keyboard where it stands.
    await page.getByRole("button", { name: "Actions for First" }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(widget("First (copy)")).toBeFocused();
    await expect(widget("First (copy)")).toBeInViewport({ ratio: 1 });
    await expect
      .poll(board)
      .toEqual(["Second", "Third", "First", "First (copy)"]);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(board).toEqual(["Second", "Third", "First"]);
    // On a phone, where widgets go one under another, no size is offered.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Actions for First" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Move later" }),
    ).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Wider" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1280, height: 720 });

    // A widget that shows a view takes the one its list shows: a table's
    // only view, with nothing to choose.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const added = page.getByRole("dialog", { name: "Add a widget" });
    await added.getByLabel("Title", { exact: true }).fill("Every sample");
    await added.getByLabel("Type").selectOption({ label: "Embedded view" });
    await expect(added.getByLabel("View", { exact: true })).toHaveValue(/.+/);
    await added.getByRole("button", { name: "Add", exact: true }).click();
    await expect(added).toBeHidden();
    await expect(
      page.getByRole("heading", { name: "Every sample" }),
    ).toBeVisible();
    // It shows the view's rows, each with the fields the view shows, and
    // says how many it holds.
    const sample = page.getByRole("table", { name: "Every sample" });
    await expect(
      sample.getByRole("columnheader").filter({ hasText: /^(Name|Status)$/ }),
    ).toHaveCount(2);
    await expect(sample.getByRole("row")).toHaveCount(3);
    await expect(
      sample.getByRole("row", { name: /Bravo/ }).getByText("Done"),
    ).toBeVisible();
    await expect(widget("Every sample").getByText("2 rows")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    // A figure and a chart are written as the field they measure is: a
    // sum of euros is euros, where it read as a bare number.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const figure = page.getByRole("dialog", { name: "Add a widget" });
    await figure.getByLabel("Title", { exact: true }).fill("Billed");
    // A sum reads a number: the list of fields holds the table's one,
    // and what it shows is what is measured.
    await figure
      .getByLabel("Measure", { exact: true })
      .selectOption({ label: "Sum" });
    await expect(figure.getByLabel("Measured field")).toHaveValue("amount");
    await figure.getByRole("button", { name: "Add", exact: true }).click();
    await expect(figure).toBeHidden();
    await expect(widget("Billed").getByText("€1,234.70")).toBeVisible();
    // A figure reads the last value of a field: the amount of the row
    // due last, written as the field writes it.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const latest = page.getByRole("dialog", { name: "Add a widget" });
    await latest.getByLabel("Title", { exact: true }).fill("Last billed");
    await latest
      .getByLabel("Measure", { exact: true })
      .selectOption({ label: "Last value" });
    await latest.getByLabel("Measured field").selectOption({ label: "Amount" });
    // The table's one date puts its rows in order, as the list shows.
    await expect(latest.getByLabel("Rows ordered by")).toHaveValue("due");
    expect(await accessibilityViolations(page)).toEqual([]);
    await latest.getByRole("button", { name: "Add", exact: true }).click();
    await expect(latest).toBeHidden();
    await expect(widget("Last billed").getByText("€1,200.50")).toBeVisible();
    // A widget's lists follow its table. A figure started on one table,
    // then given another, measures the field the other's list shows: the
    // form kept the first table's field, which the second does not have.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const moved = page.getByRole("dialog", { name: "Add a widget" });
    await moved.getByLabel("Title", { exact: true }).fill("Entries named");
    await moved
      .getByLabel("Measure", { exact: true })
      .selectOption({ label: "Filled" });
    await moved.getByLabel("Measured field").selectOption({ label: "Amount" });
    await moved.getByLabel("Table").selectOption({ label: "Ledger" });
    await expect(moved.getByLabel("Measured field")).toHaveValue("title");
    // A sum has nothing to read there, and the form says so.
    await moved
      .getByLabel("Measure", { exact: true })
      .selectOption({ label: "Sum" });
    await expect(
      moved.getByText("This table has no field this measure can read."),
    ).toBeVisible();
    await expect(
      moved.getByRole("button", { name: "Add", exact: true }),
    ).toBeDisabled();
    expect(await accessibilityViolations(page)).toEqual([]);
    await moved
      .getByLabel("Measure", { exact: true })
      .selectOption({ label: "Filled" });
    await moved.getByRole("button", { name: "Add", exact: true }).click();
    await expect(moved).toBeHidden();
    await expect(
      widget("Entries named").getByText("1", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Add a widget" }).click();
    const chart = page.getByRole("dialog", { name: "Add a widget" });
    await chart.getByLabel("Title", { exact: true }).fill("Billed by status");
    await chart.getByLabel("Type").selectOption({ label: "Chart" });
    await chart
      .getByLabel("Measure", { exact: true })
      .selectOption({ label: "Sum" });
    await chart.getByLabel("Measured field").selectOption({ label: "Amount" });
    await chart.getByLabel("Group by").selectOption({ label: "Status" });
    await chart.getByRole("button", { name: "Add", exact: true }).click();
    await expect(chart).toBeHidden();
    await widget("Billed by status")
      .getByRole("button", { name: "Show the table of values" })
      .click();
    const values = widget("Billed by status").getByRole("table");
    await expect(values.getByRole("cell", { name: "€1,200.50" })).toBeVisible();
    // The categories stand in their field's order, a list's options:
    // "To do" before "Done".
    await expect(values.getByRole("rowheader")).toHaveText(["To do", "Done"]);
    expect(await accessibilityViolations(page)).toEqual([]);
    // By value, the largest first, and the first alone: the rest is
    // counted under the chart.
    await page
      .getByRole("button", { name: "Actions for Billed by status" })
      .click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const ordered = page.getByRole("dialog", { name: "Edit the widget" });
    await ordered
      .getByLabel("Order", { exact: true })
      .selectOption({ label: "Largest value first" });
    await ordered.getByLabel("Categories shown").fill("1");
    expect(await accessibilityViolations(page)).toEqual([]);
    await ordered.getByRole("button", { name: "Save", exact: true }).click();
    await expect(ordered).toBeHidden();
    await expect(
      widget("Billed by status").getByText("1 more category is not shown."),
    ).toBeVisible();
    await expect(values.getByRole("rowheader")).toHaveText(["Done"]);
    // Dates are grouped by their month, each named by it: the days of
    // January together, those of March, and the month without any.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const monthly = page.getByRole("dialog", { name: "Add a widget" });
    await monthly.getByLabel("Title", { exact: true }).fill("Due by month");
    await monthly.getByLabel("Type").selectOption({ label: "Chart" });
    await monthly.getByLabel("Group by").selectOption({ label: "Due" });
    await monthly
      .getByLabel("Dates grouped by")
      .selectOption({ label: "Month" });
    expect(await accessibilityViolations(page)).toEqual([]);
    await monthly.getByRole("button", { name: "Add", exact: true }).click();
    await expect(monthly).toBeHidden();
    await widget("Due by month")
      .getByRole("button", { name: "Show the table of values" })
      .click();
    await expect(
      widget("Due by month").getByRole("table").getByRole("rowheader"),
    ).toHaveText(["Jan 2026", "Feb 2026", "Mar 2026"]);
    // Several lines are told apart by a legend: each name at a place
    // of its own, beside its mark. They were all drawn on one corner.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const lines = page.getByRole("dialog", { name: "Add a widget" });
    await lines.getByLabel("Title", { exact: true }).fill("Due by status");
    await lines.getByLabel("Type").selectOption({ label: "Chart" });
    await lines.getByLabel("Style").selectOption({ label: "Line" });
    await lines.getByLabel("Group by").selectOption({ label: "Due" });
    await lines.getByLabel("Dates grouped by").selectOption({ label: "Month" });
    await lines
      .getByLabel("Series (optional)")
      .selectOption({ label: "Status" });
    await lines.getByRole("button", { name: "Add", exact: true }).click();
    await expect(lines).toBeHidden();
    const legend = widget("Due by status").getByRole("list", {
      name: "Series",
    });
    await expect(legend.getByRole("button")).toHaveText(["To do", "Done"]);
    const places = await legend
      .getByRole("button")
      .evaluateAll((names) =>
        names.map((name) => name.getBoundingClientRect()),
      );
    expect(places[1]?.x).toBeGreaterThan((places[0]?.right ?? 0) - 1);
    // Each name takes its line off the chart, and puts it back.
    const strokes = widget("Due by status").locator("svg path[stroke-linecap]");
    // The names are there before the chart is drawn: counted then, none was.
    await expect(strokes.first()).toBeAttached();
    const drawnLines = await strokes.count();
    await legend.getByRole("button", { name: "Done" }).click();
    await expect(
      legend.getByRole("button", { name: "Done", pressed: false }),
    ).toBeVisible();
    await expect(strokes).toHaveCount(drawnLines - 1);
    expect(await accessibilityViolations(page)).toEqual([]);
    await legend.getByRole("button", { name: "Done" }).click();
    await expect(strokes).toHaveCount(drawnLines);
    // One of these lines starts on a month where it has no value: past the
    // time it takes to appear, nothing of it was left without a place.
    await page.waitForTimeout(600);
    expect(misdrawn).toEqual([]);
    // Two figures of the same groups, euros and rows: a band for each,
    // with its own scale, its name above it, and both values as a table.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const paired = page.getByRole("dialog", { name: "Add a widget" });
    await paired.getByLabel("Title", { exact: true }).fill("Billed, counted");
    await paired.getByLabel("Type").selectOption({ label: "Chart" });
    await paired
      .getByLabel("Measure", { exact: true })
      .selectOption({ label: "Sum" });
    await paired
      .getByLabel("Measured field", { exact: true })
      .selectOption({ label: "Amount" });
    await paired.getByLabel("Group by").selectOption({ label: "Status" });
    await paired
      .getByLabel("Second measure (optional)")
      .selectOption({ label: "Row count" });
    expect(await accessibilityViolations(page)).toEqual([]);
    // A chart of series draws one figure: the second list goes, and comes back.
    await paired.getByLabel("Series (optional)").selectOption({ label: "Due" });
    await expect(paired.getByLabel("Second measure (optional)")).toHaveCount(0);
    await paired
      .getByLabel("Series (optional)")
      .selectOption({ label: "None" });
    await expect(paired.getByLabel("Second measure (optional)")).toHaveValue(
      "count_all",
    );
    await paired.getByRole("button", { name: "Add", exact: true }).click();
    await expect(paired).toBeHidden();
    const bands = widget("Billed, counted");
    for (const name of ["Sum · Amount", "Row count"]) {
      await expect(bands.locator("svg").getByText(name)).toBeVisible();
    }
    await expect(bands.locator("svg").getByText("Done")).toHaveCount(1);
    await bands
      .getByRole("button", { name: "Show the table of values" })
      .click();
    await expect(bands.getByRole("table").getByRole("columnheader")).toHaveText(
      ["Category", "Sum · Amount", "Row count"],
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(misdrawn).toEqual([]);
    // A pivot table: a line for each status, a column for each month of
    // its due dates, a sum of euros in each cell, and the totals.
    await page.getByRole("button", { name: "Add a widget" }).click();
    const crossed = page.getByRole("dialog", { name: "Add a widget" });
    await crossed
      .getByLabel("Title", { exact: true })
      .fill("Billed by status and month");
    await crossed.getByLabel("Type").selectOption({ label: "Pivot table" });
    await crossed
      .getByLabel("Measure", { exact: true })
      .selectOption({ label: "Sum" });
    await crossed
      .getByLabel("Measured field")
      .selectOption({ label: "Amount" });
    await crossed
      .getByLabel("Lines by", { exact: true })
      .selectOption({ label: "Status" });
    await crossed
      .getByLabel("Columns by (optional)")
      .selectOption({ label: "Due" });
    await crossed
      .getByLabel("Dates of the columns grouped by")
      .selectOption({ label: "Month" });
    expect(await accessibilityViolations(page)).toEqual([]);
    await crossed.getByRole("button", { name: "Add", exact: true }).click();
    await expect(crossed).toBeHidden();
    const pivot = page.getByRole("table", {
      name: "Billed by status and month",
    });
    // The lines in their field's order, then the totals' line.
    await expect(pivot.getByRole("rowheader")).toHaveText([
      "To do",
      "Done",
      "Total",
    ]);
    await expect(
      pivot.getByRole("row", { name: /^Done/ }).getByRole("cell"),
    ).toHaveText(["—", "€1,200.50", "€1,200.50"]);
    await expect(
      pivot.getByRole("row", { name: /^Total/ }).getByRole("cell"),
    ).toHaveText(["€34.20", "€1,200.50", "€1,234.70"]);
    // Its lines put in order by their total, the largest first; the
    // totals' line stays last.
    const byTotal = pivot.getByRole("button", { name: "Total" });
    await byTotal.click();
    await byTotal.click();
    await expect(pivot.getByRole("rowheader")).toHaveText([
      "Done",
      "To do",
      "Total",
    ]);
    expect(await accessibilityViolations(page)).toEqual([]);
    // A dashboard follows its tables. A row is added elsewhere: the sum,
    // the last value, the chart, and the view's rows are read again,
    // and nobody reloads the page.
    await send(page, "rows.insertMany", {
      tableId: samplesId,
      rows: [
        { name: "Charlie", status: "Done", amount: "100", due: "2026-04-15" },
      ],
    });
    await expect(widget("Billed").getByText("€1,334.70")).toBeVisible();
    await expect(widget("Last billed").getByText("€100.00")).toBeVisible();
    await expect(
      widget("Due by month").getByRole("table").getByRole("rowheader"),
    ).toHaveText(["Jan 2026", "Feb 2026", "Mar 2026", "Apr 2026"]);
    await expect(widget("Every sample").getByText("3 rows")).toBeVisible();
    // The pivot table too: April has its column, and the totals count it.
    await expect(
      pivot.getByRole("row", { name: /^Total/ }).getByRole("cell"),
    ).toHaveText(["€34.20", "€1,200.50", "€100.00", "€1,334.70"]);
    // In a narrow window and on a phone, the widgets stand one under
    // another, each as wide as the page: twelve columns have no room there.
    for (const [width, room] of [
      [700, 652],
      [390, 342],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      for (const title of ["First", "Every sample"]) {
        await expect
          .poll(async () => (await widget(title).boundingBox())?.width ?? 0)
          .toBeGreaterThan(room - 40);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    }
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 1280, height: 720 });
    // A figure that could not be read says so, keeps the icon of its kind,
    // and is read again when asked.
    const isFigure = (url: URL) =>
      url.pathname.includes("dashboards.widgetData");
    const pressAndRead = await refuseUntilPressed(page, isFigure, (route) =>
      route.abort(),
    );
    await page.reload();
    // Out of arranging, a widget is found by its heading.
    const billed = page.getByRole("article").filter({
      has: page.getByRole("heading", { name: "Billed", exact: true }),
    });
    const again = billed.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    await expect(billed.locator("svg.lucide-hash")).toBeVisible();
    await expect(billed.getByText("€1,334.70")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    await pressAndRead(again);
    await expect(billed.getByText("€1,334.70")).toBeVisible();
    await expect(again).toHaveCount(0);
    await page.reload();
    await expect(sample.getByRole("link", { name: "Bravo" })).toBeVisible();
    // A row's name opens that row in its table.
    await sample.getByRole("link", { name: "Bravo" }).click();
    await expect(
      page
        .getByRole("complementary", { name: "Row details" })
        .getByRole("heading", { name: "Bravo" }),
    ).toBeVisible();

    // A dashboard is copied from the list of the base's, and the copy shown.
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Dashboards" }).click();
    await page
      .getByRole("button", {
        name: "Duplicate the dashboard Board",
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("heading", { name: "Board (copy)", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Billed", exact: true }),
    ).toBeVisible();
    await page
      .getByRole("link", { name: "Dashboards", exact: true })
      .first()
      .click();

    // It is deleted there too, once that is confirmed: to the trash, from
    // which the notice brings it back at once, and the trash later.
    const listed = page
      .getByRole("main")
      .getByRole("link", { name: "Board", exact: true });
    await page
      .getByRole("button", { name: "Delete the dashboard Board", exact: true })
      .click();
    const asking = page.getByRole("dialog", {
      name: "Delete the dashboard “Board”?",
    });
    await expect(asking).toContainText("its public links answer no more");
    expect(await accessibilityViolations(page)).toEqual([]);
    await asking.getByRole("button", { name: "Cancel" }).click();
    await expect(listed).toBeVisible();
    await page
      .getByRole("button", { name: "Delete the dashboard Board", exact: true })
      .click();
    await asking.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(asking).toBeHidden();
    await expect(listed).toHaveCount(0);
    // The navigation forgets it too.
    await expect(
      page.getByRole("link", { name: "Board", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(listed).toBeVisible();
    await page
      .getByRole("button", { name: "Delete the dashboard Board", exact: true })
      .click();
    await asking.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(listed).toHaveCount(0);
    await page
      .getByRole("button", { name: /^Actions for / })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Trash" }).click();
    const trash = page.getByRole("dialog", { name: /^Trash of/ });
    const thrown = trash.getByRole("listitem").filter({ hasText: "Dashboard" });
    await expect(thrown).toContainText("Board");
    expect(await accessibilityViolations(page)).toEqual([]);
    await thrown.getByRole("button", { name: "Restore" }).click();
    await expect(trash.getByText("The trash is empty.")).toBeVisible();
    await trash.getByRole("button", { name: "Close" }).last().click();
    await expect(listed).toBeVisible();

    // Opened again, it shows nothing of its list of before while it is read.
    await page
      .getByRole("button", { name: "Delete the dashboard Board", exact: true })
      .click();
    await asking.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(listed).toHaveCount(0);
    const release = await holdReplies(page, /^catalog\.trash$/);
    await page
      .getByRole("button", { name: /^Actions for / })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "Trash" }).click();
    await expect(trash).toBeVisible();
    await expect(trash.getByText("The trash is empty.")).toHaveCount(0);
    await release();
    await expect(thrown).toContainText("Board");

    expect(blocked).toEqual([]);
  });
});

// An extension the operator installed (ADR 0240) is a page of its own on a
// dashboard: it is given the view's rows as its reader reads them, opens
// one of them, and reaches nothing else.
test("an extension draws a view's rows in a frame without an origin", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Extension Reader");
  const tableId = tableIdOf(page);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Alpha", status: "To do" },
      { name: "Bravo", status: "Done" },
    ],
  });
  await page.getByRole("link", { name: "Dashboards" }).click();
  await page.getByLabel("New dashboard").fill("Board");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Add a widget" }).click();
  const added = page.getByRole("dialog", { name: "Add a widget" });
  await added.getByLabel("Type", { exact: true }).selectOption("Extension");
  await expect(added.getByLabel("Extension", { exact: true })).toHaveValue(
    "row-cards",
  );
  // What it will be given is said before it is placed.
  await expect(
    added.getByText(/It is given the rows of this view/),
  ).toBeVisible();
  await added.getByLabel("When the view is empty").fill("Nothing to ship");
  expect(await accessibilityViolations(page)).toEqual([]);
  await added.getByLabel("Title", { exact: true }).fill("Cards");
  await added.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Cards" })).toBeVisible();

  const cards = page.frameLocator('iframe[title="Cards"]');
  await expect(cards.getByRole("button")).toHaveText([
    /^Alpha.*Status: To do/,
    /^Bravo.*Status: Done/,
  ]);
  // Nothing of the page or of the frame was refused by a policy so far.
  expect(blocked).toEqual([]);
  expect(await accessibilityViolations(page)).toEqual([]);

  // The frame has no origin: no session, no storage, nothing of the page
  // that draws it.
  const drawn = page.locator('iframe[title="Cards"]');
  await expect(drawn).toHaveAttribute("sandbox", "allow-scripts");
  const frame = page.frame({ url: /\/extensions\/row-cards\// });
  if (!frame) throw new Error("the extension's frame is not there");

  // Every row the page opens from here on, by its address.
  const visited: string[] = [];
  page.on("framenavigated", (moved) => {
    if (moved === page.mainFrame()) visited.push(moved.url());
  });
  /** The frame's page asks for its first row, with nobody's hand on it. */
  const askByItself = () =>
    frame.evaluate(() => {
      document.querySelector("button")?.click();
    });
  // While the dashboard is arranged the frame is left alone: a widget
  // carried over it is dropped on its card, and it opens no row, were the
  // keyboard on it.
  await expect(drawn).toHaveCSS("pointer-events", "none");
  await drawn.focus();
  await askByItself();
  await page.getByRole("button", { name: "Done editing" }).click();
  await expect(drawn).toHaveCSS("pointer-events", "auto");
  // And a page that asks by itself, as one would when it loads, takes
  // nobody away from the dashboard.
  await askByItself();
  const reached = await frame.evaluate(async () => {
    const refusedBy: string[] = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      refusedBy.push(event.effectiveDirective);
    });
    const tried = (act: () => unknown) => {
      try {
        act();
        return "done";
      } catch (error) {
        return error instanceof Error ? error.name : "refused";
      }
    };
    const asked = await fetch("/trpc/session.current").then(
      () => "answered",
      () => "refused",
    );
    const sent = await new Promise<string>((done) => {
      const image = new Image();
      image.onload = () => done("loaded");
      image.onerror = () => done("refused");
      image.src = "https://collector.invalid/rows.png?name=Alpha";
    });
    return {
      origin: window.origin,
      cookie: tried(() => document.cookie),
      storage: tried(() => window.localStorage.length),
      parent: tried(() => window.parent.document.title),
      top: tried(() => {
        if (window.top) window.top.location.href = "about:blank";
      }),
      asked,
      sent,
      refusedBy: [...new Set(refusedBy)].sort(),
    };
  });
  expect(reached).toMatchObject({
    origin: "null",
    cookie: "SecurityError",
    storage: "SecurityError",
    parent: "SecurityError",
    asked: "refused",
    sent: "refused",
    refusedBy: ["connect-src", "img-src"],
  });
  // Whatever the browser answered the frame, the page did not move.
  await expect(page).toHaveURL(/\/dashboards\//);
  await expect(page.getByRole("heading", { name: "Cards" })).toBeVisible();

  // The frame is told the theme the page takes, when it takes it.
  await expect(cards.locator("html")).toHaveAttribute("data-theme", "light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(cards.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(cards.locator("html")).toHaveAttribute("data-theme", "light");

  // A dashboard follows its tables: a row added elsewhere is told to the
  // frame, and nobody reloads the page.
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Charlie", status: "Done" }],
  });
  await expect(cards.getByRole("button")).toHaveCount(3);
  await expect(cards.getByRole("button", { name: /^Charlie/ })).toBeVisible();

  // A frame that loads its page again is told again.
  await frame.evaluate(() => {
    window.location.reload();
  });
  await expect(cards.getByRole("button")).toHaveCount(3);
  await expect(cards.locator("html")).toHaveAttribute("data-theme", "light");

  // Opened by its own address, outside any dashboard, the extension's
  // page has no origin either: its answer says so, not the frame alone.
  const alone = await page.context().newPage();
  await alone.goto("/extensions/row-cards/index.html");
  expect(await alone.evaluate(() => window.origin)).toBe("null");
  await alone.close();

  // A card asks the page to open its row, in its table; a row the frame
  // was not given is not opened, whatever it asks, the keyboard on it.
  await drawn.focus();
  // (`dashboard` is the port the example's script keeps.)
  await frame.evaluate(
    'dashboard.postMessage({ tableurdb: 1, type: "open", rowId: "not-a-row" })',
  );
  // And a row is asked for through the port alone: said to the window, as
  // any page could, it is not heard.
  await frame.evaluate(() => {
    window.parent.postMessage(
      { tableurdb: 1, type: "open", rowId: "not-a-row-either" },
      "*",
    );
  });
  await cards.getByRole("button", { name: /^Bravo/ }).click();
  await expect(page).toHaveURL(new RegExp(`/t/${tableId}.*[?&]row=`));
  await expect(
    page.getByRole("complementary", { name: "Row details" }),
  ).toBeVisible();
  // One row was opened, the one pressed: none asked for before was. Each is
  // counted once, however often a browser tells of its address.
  const opened = visited.flatMap(
    (url) => new URL(url).searchParams.get("row") ?? [],
  );
  expect([...new Set(opened)]).toHaveLength(1);

  // The frame cannot lead itself to another site either, with what it was
  // given in the address: the page that draws it refuses, and nothing is
  // asked of that site.
  await page.goBack();
  await expect(cards.getByRole("button")).toHaveCount(3);
  const asked: string[] = [];
  await page.route("https://collector.invalid/**", async (route) => {
    asked.push(route.request().url());
    await route.fulfill({ contentType: "text/html", body: "<p>out</p>" });
  });
  await page.evaluate(() => {
    const refused: string[] = [];
    Object.assign(window, { refusedByPolicy: refused });
    document.addEventListener("securitypolicyviolation", (event) => {
      refused.push(event.effectiveDirective);
    });
  });
  const again = page.frame({ url: /\/extensions\/row-cards\// });
  if (!again) throw new Error("the extension's frame is not there");
  await again
    .evaluate(() => {
      window.location.href = "https://collector.invalid/?name=Alpha";
    })
    // The frame may be gone before its answer comes back.
    .catch(() => undefined);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { refusedByPolicy: string[] }).refusedByPolicy,
      ),
    )
    .toContain("frame-src");
  expect(asked).toEqual([]);
});

// A timeline is wider than the page at the scale of a year: it opens on
// today, where what is under way shows. A bar too short for its row's
// name leaves it to the head of its line.
test.describe("a timeline", () => {
  test("opens on today at every scale, and leaves a short bar bare", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Timeline Reader");
    const tableId = tableIdOf(page);
    for (const name of ["start", "due"]) {
      await send(page, "catalog.addColumn", {
        tableId,
        name,
        fieldType: "date",
      });
    }
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Harvest", start: "2026-11-16", due: "2026-11-27" },
        { name: "Tasting", start: "2026-11-19", due: "2026-11-19" },
      ],
    });
    // A day of the autumn: at the scale of a year it lies past the page's
    // right edge, whatever the day the journey runs.
    await page.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
    await page.reload();
    await newView(page, "Timeline");
    await page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label: "due" });
    // A row is named at the head of its line, then by its bar.
    const bar = (name: string) =>
      page.getByRole("button", { name, exact: true }).nth(1);
    const scale = page.getByRole("combobox", { name: "Scale" });

    // A quarter: the fortnight's bar is named, the day's is too short.
    await expect(bar("Harvest")).toBeInViewport();
    await expect(bar("Harvest")).toHaveText("Harvest");
    await expect(bar("Tasting")).toBeInViewport();
    // The name a bar holds, inside what is drawn of it.
    const nameWidth = async (name: string) =>
      (await bar(name).locator("span > span").boundingBox())?.width ?? 0;
    const widthOf = async (name: string) =>
      (await bar(name).boundingBox())?.width ?? 0;
    expect(await nameWidth("Tasting")).toBeLessThanOrEqual(1);
    await expect(bar("Tasting")).toHaveAccessibleName("Tasting");
    // The axis says the month, and the Monday each week begins on, over the
    // day it is; the week-end inside the bar's twelve days is tinted.
    const leftOf = async (it: Locator) => (await it.boundingBox())?.x ?? 0;
    await expect(page.getByText("Nov", { exact: true })).toBeVisible();
    const from = await leftOf(bar("Harvest"));
    const monday = await leftOf(page.getByText("16", { exact: true }));
    expect(monday - from).toBeGreaterThanOrEqual(0);
    expect(monday - from).toBeLessThan(8);
    const aDay = (await widthOf("Harvest")) / 12;
    const tinted = await page
      .locator("[data-weekend]")
      .evaluateAll((all) => all.map((it) => it.getBoundingClientRect().x));
    expect(tinted.filter((x) => x > from && x < from + 12 * aDay)).toHaveLength(
      1,
    );
    expect(tinted.some((x) => Math.abs(x - from - 5 * aDay) < 1)).toBe(true);
    // Its days are said where a pointer rests, and after its name from the
    // keyboard.
    const inWords = /16\s?–\s?27 Nov 2026/;
    const days = page.getByRole("tooltip", { name: inWords });
    await bar("Harvest").hover();
    await expect(days).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(days).toBeHidden();
    await bar("Harvest").focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(bar("Harvest")).toBeFocused();
    await expect(bar("Harvest")).toHaveAccessibleDescription(inWords);
    await page.keyboard.press("Escape");
    await expect(days).toBeHidden();

    await page.getByLabel("Search this view").fill("zulu");
    await expect(
      page.getByText(
        "No row of this period matches this view's filters or search.",
      ),
    ).toBeVisible();
    await page.getByLabel("Search this view").fill("");
    await expect(bar("Harvest")).toBeInViewport();

    // The scale is named by the span it shows.
    await expect(scale.locator("option")).toHaveText([
      "4 weeks",
      "Month",
      "Quarter",
      "Year",
    ]);

    // A year, four pixels a day: November is past the page's width.
    await scale.selectOption("month");
    await expect(page.getByText("2026", { exact: true })).toBeVisible();
    await expect(bar("Harvest")).toBeInViewport();
    expect(await nameWidth("Harvest")).toBeLessThanOrEqual(1);
    // The page scrolled to January, another scale opens on November, and this
    // one again after it.
    const toJanuary = () =>
      bar("Harvest").evaluate((element) => {
        let axis = element.parentElement;
        while (axis && getComputedStyle(axis).overflowX !== "auto") {
          axis = axis.parentElement;
        }
        axis?.scrollTo({ left: 0 });
      });
    await toJanuary();
    await expect(bar("Harvest")).not.toBeInViewport();
    await scale.selectOption("day");
    await expect(page.getByText("November 2026")).toBeVisible();
    await expect(bar("Harvest")).toBeInViewport();
    await scale.selectOption("month");
    await expect(page.getByText("2026", { exact: true })).toBeVisible();
    await expect.poll(() => allSent(page)).toBe(true);
    await expect(bar("Harvest")).toBeInViewport();
    // "Today" goes back there too.
    await toJanuary();
    await expect(bar("Harvest")).not.toBeInViewport();
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(bar("Harvest")).toBeInViewport();
    // A day's bar is drawn four pixels wide there, and is opened by a
    // width a pointer finds.
    expect(await widthOf("Tasting")).toBeGreaterThanOrEqual(24);

    // A month, forty pixels a day: both bars are named, and each day has
    // the letter of its weekday over its number.
    await scale.selectOption("day");
    await expect(page.getByText("W", { exact: true })).toHaveCount(4);
    await expect(bar("Tasting")).toBeInViewport();
    await expect(bar("Harvest")).toHaveText("Harvest");
    expect(await nameWidth("Tasting")).toBeLessThanOrEqual(1);

    // A bar moves by its middle, and each of its dates by its edge, under
    // the pointer: it says the days while it is carried, and the row takes
    // them once it is dropped. A press that does not move still opens it.
    const slide = async (name: string, at: number, by: number) => {
      const box = await bar(name).boundingBox();
      if (!box) throw new Error(`no bar ${name}`);
      const y = box.y + box.height / 2;
      const x = at < 0 ? box.x + box.width + at : box.x + at;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + by, y, { steps: 8 });
      return {
        drop: async () => {
          await page.mouse.up();
        },
      };
    };
    const harvestWidth = await widthOf("Harvest");
    const carried = await slide("Harvest", 200, 80);
    await expect(page.getByText("18/11/2026 – 29/11/2026")).toBeVisible();
    await carried.drop();
    await expect(page.getByText("18/11/2026 – 29/11/2026")).toHaveCount(0);
    // Its right edge a day back, its left edge a day out.
    await (await slide("Harvest", -3, -40)).drop();
    await (await slide("Harvest", 3, -40)).drop();
    await expect.poll(() => widthOf("Harvest")).toBe(harvestWidth);
    await bar("Harvest").click();
    const details = page.getByRole("complementary", { name: "Row details" });
    await expect(
      details.getByText("17/11/2026", { exact: true }),
    ).toBeVisible();
    await expect(
      details.getByText("28/11/2026", { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // Four weeks begin with this one, whatever the month they end in, and
    // move by two.
    await scale.selectOption("weeks");
    await expect(page.getByText("16 Nov – 13 Dec 2026")).toBeVisible();
    await expect(bar("Harvest")).toBeInViewport();
    await page.getByRole("button", { name: "Next period" }).click();
    await expect(page.getByText("30 Nov – 27 Dec 2026")).toBeVisible();
    await page.getByRole("button", { name: "Previous period" }).click();
    await page.getByRole("button", { name: "Previous period" }).click();
    await expect(page.getByText(/^2\s?–\s?29 Nov 2026$/)).toBeVisible();
    await expect(bar("Harvest")).toBeInViewport();
    // Gone back to a month by its arrows, the weeks begin with today's again.
    await scale.selectOption("day");
    await page.getByRole("button", { name: "Next period" }).click();
    await page.getByRole("button", { name: "Previous period" }).click();
    await expect(page.getByText("November 2026")).toBeVisible();
    await scale.selectOption("weeks");
    await expect(page.getByText("16 Nov – 13 Dec 2026")).toBeVisible();
    await scale.selectOption("day");

    // Another period starts at its first day; back to this one, on today.
    await page.getByRole("button", { name: "Next period" }).click();
    await expect(page.getByText("December 2026")).toBeVisible();
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(bar("Tasting")).toBeInViewport();

    // A row added from the bar starts today: the timeline draws the bar
    // of the row it just made, named by its number while it has no name,
    // and the row's panel says the day.
    await page.getByRole("button", { name: "Add a row and open it" }).click();
    await expect(bar("#3")).toBeInViewport();
    await expect(
      page
        .getByRole("complementary", { name: "Row details" })
        .getByText("19/11/2026", { exact: true }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // On a wide screen a quarter fills its axis: it left the right fifth
    // of it empty. A day takes the width the axis gives it, and nothing
    // scrolls sideways.
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1920, height: 1080 });
    await scale.selectOption("week");
    await expect(bar("Harvest")).toBeInViewport();
    const filled = () =>
      bar("Harvest").evaluate((element) => {
        let axis = element.parentElement;
        while (axis && getComputedStyle(axis).overflowX !== "auto") {
          axis = axis.parentElement;
        }
        const sheet = axis?.firstElementChild?.getBoundingClientRect();
        return axis && sheet
          ? {
              empty: axis.clientWidth - sheet.width,
              sideways: axis.scrollWidth > axis.clientWidth,
            }
          : null;
      });
    // Under a pixel is all that is left over.
    await expect
      .poll(async () => (await filled())?.empty ?? Number.POSITIVE_INFINITY)
      .toBeLessThan(1);
    expect(await filled()).toMatchObject({ sideways: false });

    // On a phone the names leave the axis most of the page: they took
    // more than half of it. A day's bar beside them is still a target.
    // Its scale waits there with the view's settings.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(scale).toBeHidden();
    await page.getByRole("button", { name: "View settings" }).click();
    await scale.selectOption("week");
    const head = page.getByRole("button", { name: "Tasting", exact: true });
    await expect(head.first()).toBeInViewport();
    expect((await head.first().boundingBox())?.width).toBeLessThanOrEqual(130);
    await expect(bar("Tasting")).toBeInViewport();
    expect(await accessibilityViolations(page)).toEqual([]);

    expect(blocked).toEqual([]);
  });

  // What a row comes after (ROADMAP 10): drawn by a link of the table to
  // itself, once the view chose it; a row that starts before a row it
  // comes after has ended is drawn and said apart, and is no longer once
  // it starts after.
  test("draws what a row comes after, and says one that starts too soon", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Timeline Planner");
    const tableId = tableIdOf(page);
    for (const name of ["start", "due"]) {
      await send(page, "catalog.addColumn", {
        tableId,
        name,
        fieldType: "date",
      });
    }
    await send(page, "catalog.addRelation", {
      tableId,
      name: "after",
      label: "After",
      kind: "many_to_many",
      targetTableId: tableId,
    });
    const ids: Record<string, string> = {};
    for (const [name, start, due] of [
      ["Design", "2026-11-16", "2026-11-20"],
      ["Build", "2026-11-19", "2026-11-26"],
      ["Ship", "2026-11-27", "2026-11-27"],
    ] as const) {
      const inserted = await page.request.post("/trpc/rows.insert", {
        data: { tableId, values: { name, start, due } },
      });
      expect(inserted.ok(), await inserted.text()).toBe(true);
      ids[name] = (
        (await inserted.json()) as { result: { data: { id: string } } }
      ).result.data.id;
    }
    for (const [later, earlier] of [
      ["Build", "Design"],
      ["Ship", "Build"],
    ] as const) {
      await send(page, "rows.setLinks", {
        tableId,
        rowId: ids[later],
        column: "after",
        targetIds: [ids[earlier]],
      });
    }
    await page.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
    await page.reload();
    await newView(page, "Timeline");
    await page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label: "due" });
    const early = page.locator("path.stroke-danger");
    const onTime = page.locator("path.stroke-muted-foreground");
    // Nothing is drawn by a link the view did not choose.
    await expect(
      page.getByRole("button", { name: "Build", exact: true }).nth(1),
    ).toBeInViewport();
    await expect(early).toHaveCount(0);
    // The page shows the setting at once and stores it behind: the reload
    // below reads what was stored.
    const stored = page.waitForResponse(
      (response) =>
        response.url().includes("/trpc/catalog.updateView") &&
        response.request().postData()?.includes("dependencyColumn") === true,
    );
    await page
      .getByRole("combobox", { name: "Comes after" })
      .selectOption({ label: "After" });
    expect((await stored).ok()).toBe(true);
    await expect(
      page.getByRole("button", {
        name: "Build, comes after Design, starts before Design ends",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Ship, comes after Build" }),
    ).toBeVisible();
    await expect(early).toHaveCount(1);
    await expect(onTime).toHaveCount(1);
    expect(await accessibilityViolations(page)).toEqual([]);
    // Build moved past Design's end: on time, and drawn so.
    await send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: ids.Build, values: { start: "2026-11-21" } }],
    });
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Build, comes after Design" }),
    ).toBeVisible();
    await expect(onTime).toHaveCount(2);
    await expect(early).toHaveCount(0);

    // Someone else puts Design off to another quarter: it leaves this one,
    // and what comes after it is still said to start too soon.
    const design = page.getByRole("button", { name: "Design", exact: true });
    await expect(design).toHaveCount(2);
    const putDesign = (start: string, due: string) =>
      send(page, "rows.updateMany", {
        tableId,
        updates: [{ rowId: ids.Design, values: { start, due } }],
      });
    await putDesign("2027-02-01", "2027-02-05");
    await expect(design).toHaveCount(0);
    await expect(onTime).toHaveCount(1);
    await expect(
      page.getByRole("button", {
        name: "Build, comes after Design, starts before Design ends",
      }),
    ).toBeVisible();
    // Brought back, it is drawn again without a reload.
    await putDesign("2026-11-16", "2026-11-20");
    await expect(design).toHaveCount(2);
    await expect(onTime).toHaveCount(2);
    await expect(
      page.getByRole("button", { name: "Build, comes after Design" }),
    ).toBeVisible();
    expect(blocked).toEqual([]);
  });
});

// An empty kanban, and a search that finds nothing, say so as the grid does.
test.describe("an empty view", () => {
  test("says how to start, and that a search found nothing", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Empty Board");
    await newView(page, "Kanban");
    await expect(page.getByText("No rows yet.")).toBeVisible();
    await expect(page.getByText("Add a first card")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await send(page, "rows.insertMany", {
      tableId: tableIdOf(page),
      rows: [{ name: "Alpha", status: "To do" }],
    });
    await page.reload();
    await expect(page.getByText("Alpha", { exact: true })).toBeVisible();
    await expect(page.getByText("No rows yet.")).toHaveCount(0);
    await page.getByLabel("Search this view").fill("zulu");
    await expect(
      page.getByText("No row matches this view's filters or search."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(page.getByLabel("Search this view")).toHaveValue("");
    await expect(page.getByText("Alpha", { exact: true })).toBeVisible();
    expect(blocked).toEqual([]);
  });
});

test("a form says which setting it refuses and keeps the others, and asks before an answer is left", async ({
  page,
}) => {
  await signUpWithTable(page, "Form Builder");
  await newView(page, "Form");
  const redirect = page.getByLabel("Redirect after submit");
  const submit = page.getByLabel("Submit button label");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("catalog.updateView")) {
      writes.push(request.postData() ?? "");
    }
  });
  // An address the server refuses stays in its field, and is said there:
  // what is set next was refused with it.
  await redirect.fill("example.org/thanks");
  await submit.click();
  await expect(
    page.getByText("Give an address that starts with https://."),
  ).toBeVisible();
  await expect(redirect).toHaveAttribute("aria-invalid", "true");
  expect(await accessibilityViolations(page)).toEqual([]);
  expect(writes).toEqual([]);
  await submit.fill("Send it");
  await redirect.click();
  await expect.poll(() => writes.length).toBe(1);
  await redirect.fill("");
  await submit.click();
  await expect(
    page.getByText("Give an address that starts with https://."),
  ).toBeHidden();
  await page.reload();
  await expect(submit).toHaveValue("Send it");
  await expect(page.getByRole("button", { name: "Send it" })).toBeVisible();

  // An answer begun is not lost by a look at another view.
  const form = page.locator("form").filter({ hasText: "Send it" });
  await form.getByRole("textbox").first().fill("Half an answer");
  const grid = page
    .getByRole("navigation", { name: "Views" })
    .getByRole("link", { name: "Grid" });
  await grid.click();
  const asking = page.getByRole("dialog", { name: "Leave without saving?" });
  await asking.getByRole("button", { name: "Cancel" }).click();
  await expect(form.getByRole("textbox").first()).toHaveValue("Half an answer");
  await form.getByRole("button", { name: "Send it" }).click();
  await expect(
    page.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  await grid.click();
  await expect(asking).toBeHidden();
  await expect(
    page.getByRole("gridcell", { name: "Half an answer" }),
  ).toBeVisible();
});

// A delivery whose day alone is known: it is on that day, it says it ends
// then, and it is carried by that date. It was counted without a date.
test("a row that only ends is on the day it does, and is carried by its end", async ({
  page,
}) => {
  await signUpWithTable(page, "Deadline Keeper");
  const tableId = tableIdOf(page);
  for (const name of ["start", "due"]) {
    await send(page, "catalog.addColumn", { tableId, name, fieldType: "date" });
  }
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Course", start: "2026-11-16", due: "2026-11-18" },
      { name: "Order", due: "2026-11-20" },
      { name: "Idea" },
    ],
  });
  const dates = { startColumn: "start", endColumn: "due" };
  for (const [name, viewType] of [
    ["Agenda", "calendar"],
    ["Plan", "timeline"],
  ] as const) {
    await send(page, "catalog.createView", {
      tableId,
      name,
      viewType,
      config: { ...dates, timelineScale: "day" },
    });
  }
  await page.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await page.reload();
  await page.getByRole("link", { name: "Agenda" }).click();
  const day = (number: number) =>
    page.getByRole("group", {
      name: new RegExp(`\\b${String(number)} November 2026$`),
    });
  const order = (number: number) =>
    day(number).getByRole("button", { name: "Order", exact: true });
  await expect(order(20)).toBeVisible();
  await expect(page.getByRole("button", { name: "Order" })).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "1 without a date" }),
  ).toBeVisible();
  // It is told from a row that begins that day, by the eye and in words.
  await expect(order(20)).toHaveCSS("border-style", "dashed");
  await expect(
    day(16).getByRole("button", { name: "Course, day 1 of 3" }),
  ).not.toHaveCSS("border-style", "dashed");
  await page.mouse.move(0, 0);
  await order(20).hover();
  const told = page.getByRole("tooltip");
  await expect(told.getByText("Ends on 20 Nov 2026")).toBeVisible();
  // Dropped on another day, it ends there, and has no more of a start.
  const written = page.waitForResponse((response) =>
    response.url().includes("/trpc/rows.updateMany"),
  );
  await carry(page, order(20), day(24), { x: 30, y: 60 });
  await expect(order(24)).toBeVisible();
  expect((await written).ok()).toBe(true);
  await page.reload();
  await expect(order(24)).toBeVisible();
  await expect(page.getByRole("button", { name: "Order" })).toHaveCount(1);

  await page.getByRole("link", { name: "Plan" }).click();
  /** A row's name at the head of its line, then its bar. */
  const bar = (name: string) =>
    page.getByRole("button", { name, exact: true }).nth(1);
  await expect(bar("Order")).toBeVisible();
  const [long, short] = await Promise.all(
    [bar("Course"), bar("Order")].map((item) => item.boundingBox()),
  );
  if (!long || !short) throw new Error("a row has no bar");
  // Three days, and one, eight days after the first of them.
  expect(long.width / short.width).toBeCloseTo(3, 1);
  expect((short.x - long.x) / short.width).toBeCloseTo(8, 1);
  await page.mouse.move(0, 0);
  await bar("Order").hover();
  await expect(told.getByText("Ends on 24 Nov 2026")).toBeVisible();
  await expect(bar("Course").locator("span").first()).not.toHaveCSS(
    "border-style",
    "dashed",
  );
  await expect(bar("Order").locator("span").first()).toHaveCSS(
    "border-style",
    "dashed",
  );
  expect(await accessibilityViolations(page)).toEqual([]);
  // By its middle it goes on ending, two days sooner.
  const at = { x: short.x + short.width / 2, y: short.y + short.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x - 2 * short.width, at.y, { steps: 8 });
  await page.mouse.up();
  await expect
    .poll(async () => (await bar("Order").boundingBox())?.x)
    .toBeCloseTo(short.x - 2 * short.width, 0);
  await bar("Order").click();
  const panel = page.getByRole("complementary", { name: "Row details" });
  await expect(panel.getByText("22/11/2026", { exact: true })).toBeVisible();
});

// Many databases write the last day of 9999 for "no end", and an import may
// hold a year of two digits: a view goes to them as to any other day.
test("a calendar and a timeline open on a row at either end of the calendar", async ({
  page,
}) => {
  await signUpWithTable(page, "Era Keeper");
  const tableId = tableIdOf(page);
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "start",
    fieldType: "date",
  });
  const days = { Never: "9999-12-31", Coin: "0027-02-14" };
  const ids = new Map<string, string>();
  for (const [name, start] of Object.entries(days)) {
    const { id } = await made("rows.insert", {
      tableId,
      values: { name, start },
    });
    ids.set(name, id);
  }
  const table = new URL(page.url()).pathname.split("/").slice(0, 5).join("/");
  for (const viewType of ["calendar", "timeline"] as const) {
    const view = await made("catalog.createView", {
      tableId,
      name: viewType,
      viewType,
      config: { startColumn: "start" },
    });
    for (const [name, title] of [
      ["Never", /9999/],
      ["Coin", /\b0?0?27\b/],
    ] as const) {
      await page.goto(`${table}/${view.id}?row=${ids.get(name) ?? ""}`);
      const row = page
        .getByRole("main")
        .getByRole("button", { name, exact: true });
      await expect(row.last()).toBeVisible();
      await expect(page.getByText("The rows could not be read")).toHaveCount(0);
      await expect(page.getByText(title).first()).toBeVisible();
    }
    // Past the last day there is nothing to go to, and "Today" comes back.
    await page.goto(`${table}/${view.id}?row=${ids.get("Never") ?? ""}`);
    await page.getByRole("button", { name: /^Next/ }).first().click();
    await expect(page.getByText("The rows could not be read")).toHaveCount(0);
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(
      page.getByText(new RegExp(String(new Date().getFullYear()))).first(),
    ).toBeVisible();
  }
});

// A start shown on some rows alone reads empty on the others: carried by its
// end, such a row could be made to end before a start the reader never saw.
test("a row whose start is kept from its reader stays on its day", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Odette Owner");
  const tableId = tableIdOf(page);
  const baseId = /\/b\/([^/]+)/.exec(page.url())?.[1] ?? "";
  for (const name of ["start", "due"]) {
    await send(page, "catalog.addColumn", { tableId, name, fieldType: "date" });
  }
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Course", start: "2026-11-16", due: "2026-11-18" },
      { name: "Order", start: "2026-11-12", due: "2026-11-20" },
      { name: "Parcel", due: "2026-11-25" },
    ],
  });
  await send(page, "catalog.createView", {
    tableId,
    name: "Agenda",
    viewType: "calendar",
    config: { startColumn: "start", endColumn: "due" },
  });
  const own = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.194" },
  });
  const reader = await own.newPage();
  const email = `e2e-reader-${uniqueStamp()}@example.com`;
  await signUp(reader, {
    email,
    name: "Rita Reader",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  await send(page, "catalog.invite", { baseId, email, role: "editor" });
  await reader.goto("/");
  await reader
    .getByRole("region", { name: "Invitations" })
    .getByRole("button", { name: "Accept" })
    .click();
  await expect(reader.getByText("You joined Lab")).toBeVisible();
  const session = await reader.request.get("/trpc/session.current");
  const userId = (
    (await session.json()) as { result: { data: { id: string } } }
  ).result.data.id;
  await send(page, "catalog.splitBaseRole", { baseId, userId });
  await send(page, "catalog.setTableAcl", {
    tableId,
    userId,
    rowFilter: null,
    columns: [
      { column: "name", access: "write" },
      { column: "due", access: "write" },
      {
        column: "start",
        access: "write",
        rows: {
          conjunction: "and",
          conditions: [{ column: "name", op: "is_not", value: "Order" }],
        },
      },
    ],
  });

  await reader.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await reader.goto(page.url());
  await reader.getByRole("link", { name: "Agenda" }).click();
  const day = (number: number) =>
    reader.getByRole("group", {
      name: new RegExp(`\\b${String(number)} November 2026$`),
    });
  const row = (number: number, name: string) =>
    day(number).getByRole("button", { name, exact: true });
  await expect(row(20, "Order")).toBeVisible();
  // One that truly has no start still gives its edge, as one that has both.
  await expect(day(25).locator("[data-stretch]")).toHaveCount(1);
  await expect(day(18).locator("[data-stretch]")).toHaveCount(1);
  await expect(day(20).locator("[data-stretch]")).toHaveCount(0);
  await carry(reader, row(20, "Order"), day(5), { x: 30, y: 60 });
  await carry(reader, row(25, "Parcel"), day(26), { x: 30, y: 60 });
  await expect(row(26, "Parcel")).toBeVisible();
  await expect(row(20, "Order")).toBeVisible();
  await reader.reload();
  await expect(row(26, "Parcel")).toBeVisible();
  await expect(row(20, "Order")).toBeVisible();
  await own.close();
});

// A field hidden from someone reads as empty wherever a view reads it: the
// rows, or their order, are then not those its maker sees, and the page says
// so, without naming the field.
test("a view that reads a field hidden from its reader says so", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Hilda Hides");
  const tableId = tableIdOf(page);
  const baseId = /\/b\/([^/]+)/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "region",
    label: "Region",
    fieldType: "text",
  });
  await made("catalog.addColumn", {
    tableId,
    name: "stage",
    label: "Stage",
    fieldType: "single_select",
    config: { options: [{ name: "Draft", color: "blue" }] },
  });
  await made("rows.insertMany", {
    tableId,
    rows: [
      { name: "Alpha", region: "North", stage: "Draft" },
      { name: "Beta", region: "South" },
    ],
  });
  const kept = (op: string) => ({
    filter: {
      conjunction: "and",
      conditions: [{ column: "region", op, value: "North" }],
    },
  });
  const views = [
    { name: "North", config: kept("is") },
    { name: "Not South", config: kept("is_not") },
    {
      name: "By region",
      config: { sort: [{ column: "region", direction: "desc" }] },
    },
    {
      name: "By name",
      config: { sort: [{ column: "name", direction: "asc" }] },
    },
  ];
  for (const view of views) {
    await made("catalog.createView", { tableId, viewType: "grid", ...view });
  }
  await made("catalog.createView", {
    tableId,
    name: "By stage",
    viewType: "kanban",
    config: { stackColumn: "stage" },
  });
  const theirs = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.196" },
  });
  const reader = await theirs.newPage();
  const email = `e2e-hidden-${uniqueStamp()}@example.com`;
  await signUp(reader, {
    email,
    name: "Rita Reader",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  const { token } = await made("catalog.invite", {
    baseId,
    email,
    role: "editor",
  });
  await makingAs(reader)("auth.acceptInvitation", { token });
  const session = await reader.request.get("/trpc/session.current");
  const userId = (
    (await session.json()) as { result: { data: { id: string } } }
  ).result.data.id;
  await send(page, "catalog.splitBaseRole", { baseId, userId });
  await send(page, "catalog.setTableAcl", {
    tableId,
    userId,
    rowFilter: null,
    columns: ["name", "status"].map((column) => ({ column, access: "write" })),
  });

  const filters = reader.getByText(
    "This view filters on a field hidden from you",
  );
  const orders = reader.getByText(
    "This view sorts or groups by a field hidden from you",
  );
  await reader.goto(page.url());
  const open = async (view: string) => {
    await reader.getByRole("link", { name: view, exact: true }).click();
    await expect(
      reader.getByRole("link", { name: view, exact: true }),
    ).toHaveAttribute("aria-current", "page");
  };
  const row = (name: string) => reader.getByRole("gridcell", { name });
  await open("North");
  await expect(filters).toBeVisible();
  await expect(
    reader.getByText("No row matches this view's filters or search."),
  ).toBeVisible();
  await expect(reader.getByText("No rows yet.")).toHaveCount(0);
  await expect(reader.getByText("Region", { exact: true })).toHaveCount(0);
  await fitsAPhone(reader);
  await open("Not South");
  await expect(row("Beta")).toBeVisible();
  await expect(filters).toBeVisible();
  await open("By region");
  await expect(row("Beta")).toBeVisible();
  await expect(orders).toBeVisible();
  // Their board is drawn by another field, which looked like the view's own.
  const places = reader.getByText(
    "This view places its rows by a field hidden from you",
  );
  await open("By stage");
  await expect(reader.getByText("Alpha")).toBeVisible();
  await expect(places).toBeVisible();
  // A view that reads only what they see says nothing, nor does any to its
  // maker.
  await open("By name");
  await expect(row("Beta")).toBeVisible();
  await expect(filters.or(orders).or(places)).toHaveCount(0);
  await page.goto(page.url());
  await page.getByRole("link", { name: "North", exact: true }).click();
  await expect(page.getByRole("gridcell", { name: "Alpha" })).toBeVisible();
  await expect(page.getByText("hidden from you")).toHaveCount(0);
  await page.getByRole("link", { name: "By stage", exact: true }).click();
  await expect(page.getByText("Draft")).toBeVisible();
  await expect(page.getByText("hidden from you")).toHaveCount(0);
  await theirs.close();
});

// A row without a date is on no day: a calendar and a timeline say how many
// there are, list them beside their days, and give one the day it is dropped
// on.
test("the rows without a date are listed, and dropped on a day", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Undated Planner");
  const tableId = tableIdOf(page);
  for (const name of ["start", "due"]) {
    await send(page, "catalog.addColumn", {
      tableId,
      name,
      fieldType: "date",
    });
  }
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      {
        name: "Harvest",
        notes: "Hillside",
        start: "2026-11-16",
        due: "2026-11-27",
      },
      { name: "Pruning" },
      { name: "Tasting", due: "2026-11-20" },
      { name: "Racking" },
    ],
  });
  await page.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await page.reload();
  await newView(page, "Calendar");
  const day = (number: number) =>
    page.getByRole("group", {
      name: new RegExp(`\\b${String(number)} November 2026$`),
    });
  const list = page.getByRole("region", { name: "Rows without a date" });
  const waiting = (name: string) => list.getByRole("button", { name });
  const counted = (label: string) =>
    page.getByRole("button", { name: label, exact: true });
  const panel = page.getByRole("complementary", { name: "Row details" });
  await expect(day(16).getByRole("button", { name: "Harvest" })).toBeVisible();
  // A row someone else brings into the month is drawn there at once: the
  // page read its rows with Labels, and without Bottling.
  const ids: string[] = [];
  for (const [name, start] of [
    ["Bottling", "2027-03-02"],
    ["Labels", "2026-11-11"],
  ]) {
    const inserted = await page.request.post("/trpc/rows.insert", {
      data: { tableId, values: { name, start } },
    });
    ids.push(
      ((await inserted.json()) as { result: { data: { id: string } } }).result
        .data.id,
    );
  }
  const on = (number: number, name: string) =>
    day(number).getByRole("button", { name });
  await expect(on(11, "Labels")).toBeVisible();
  const bottle = (start: string) =>
    send(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: ids[0], values: { start } }],
    });
  await bottle("2026-11-12");
  await expect(on(12, "Bottling")).toBeVisible();
  await send(page, "rows.deleteMany", { tableId, rowIds: ids });
  await expect(on(11, "Labels")).toHaveCount(0);
  await expect(list).toHaveCount(0);
  await counted("3 without a date").click();
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(waiting("Harvest")).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  // A row goes by the field chosen to name it, wherever its view lists it.
  const title = page.getByRole("combobox", { name: "Row title" });
  await title.selectOption("notes");
  await expect(day(16).getByRole("button", { name: "Hillside" })).toBeVisible();
  await expect(waiting("Pruning")).toHaveCount(0);
  // Hidden from the view, that field is still the one the picker says.
  const hide = async (shown: boolean) => {
    await page.getByRole("button", { name: /^(Fields|\d+ hidden)/ }).click();
    await page.getByRole("checkbox", { name: "Notes" }).setChecked(shown);
    await page.keyboard.press("Escape");
  };
  await hide(false);
  await expect(title.locator("option:checked")).toHaveText("Notes");
  await title.selectOption({ label: "Primary field" });
  await expect(title.getByRole("option", { name: "Notes" })).toHaveCount(0);
  await hide(true);
  await expect(day(16).getByRole("button", { name: "Harvest" })).toBeVisible();
  await expect(waiting("Pruning")).toBeVisible();

  // Dropped on a day, the row is on it and has left the list.
  await carry(page, waiting("Pruning"), day(10), { x: 30, y: 60 });
  await expect(day(10).getByRole("button", { name: "Pruning" })).toBeVisible();
  await expect(waiting("Pruning")).toHaveCount(0);
  await expect(counted("2 without a date")).toBeVisible();
  // Undone, it waits for a date again.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(waiting("Pruning")).toBeVisible();
  await expect(day(10).getByRole("button")).toHaveCount(0);
  await expect(counted("3 without a date")).toBeVisible();

  // Carried back to the list, a row of the days loses the date it is on.
  const emptied = page.waitForRequest((request) =>
    request.url().includes("/trpc/rows.updateMany"),
  );
  await carry(page, on(16, "Harvest"), list, { x: 60, y: 200 });
  expect((await emptied).postDataJSON()).toMatchObject({
    updates: [{ values: { start: null } }],
  });
  await expect(waiting("Harvest")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Harvest/ })).toHaveCount(1);
  await expect(counted("4 without a date")).toBeVisible();
  // One of the list, dropped on it, is written nothing.
  await carry(page, waiting("Harvest"), list, { x: 60, y: 200 });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(day(16).getByRole("button", { name: "Harvest" })).toBeVisible();
  await expect(waiting("Harvest")).toHaveCount(0);
  await expect(counted("3 without a date")).toBeVisible();
  // Taken off again, it is one of the list for whoever drops it on a day.
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(waiting("Harvest")).toBeVisible();
  await carry(page, waiting("Harvest"), day(19), { x: 30, y: 60 });
  await expect(day(19).getByRole("button", { name: "Harvest" })).toBeVisible();
  await expect(waiting("Harvest")).toHaveCount(0);
  for (const left of [4, 3]) {
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(counted(`${String(left)} without a date`)).toBeVisible();
  }
  await expect(day(16).getByRole("button", { name: "Harvest" })).toBeVisible();

  // Opened from the list and given a date there, it goes to its day too.
  await waiting("Racking").click();
  await expect(panel.getByRole("heading", { name: "Racking" })).toBeVisible();
  await send(page, "rows.updateMany", {
    tableId,
    updates: [
      {
        rowId: new URL(page.url()).searchParams.get("row"),
        values: { start: "2026-11-12" },
      },
    ],
  });
  await expect(day(12).getByRole("button", { name: "Racking" })).toBeVisible();
  await expect(waiting("Racking")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // The list follows the search, as the days do. What is told of them says
  // that it speaks of the days: one without a date was found.
  const told = page.getByRole("status");
  await page.getByLabel("Search this view").fill("prun");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(
    told.filter({ hasText: "No row of this period matches this search." }),
  ).toHaveCount(1);
  await page.getByLabel("Search this view").fill("harv");
  await expect(list.getByText("No row without a date.")).toBeVisible();
  await expect(told.filter({ hasText: "1 row in this period" })).toHaveCount(1);
  await page.getByLabel("Search this view").fill("");
  await expect(list.getByRole("listitem")).toHaveCount(2);

  // On a phone the list takes the place of the month, and gives it back.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(waiting("Pruning")).toBeInViewport({ ratio: 1 });
  await expect(day(12)).toHaveCount(0);
  // Its button stays on the line of the month, the feed's beside it.
  const middle = async (name: string) => {
    const box = await counted(name).boundingBox();
    return box && Math.round(box.y + box.height / 2);
  };
  const lines = async () =>
    new Set([
      await middle("Next month"),
      await middle("2 without a date"),
      await middle("Subscribe"),
    ]).size;
  await expect.poll(lines).toBe(1);
  expect(await accessibilityViolations(page)).toEqual([]);
  await counted("2 without a date").click();
  await expect(day(12)).toBeVisible();
  await expect(list).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 720 });

  // A timeline drops a row on the day under the pointer, and says which.
  await newView(page, "Timeline");
  await page
    .getByRole("combobox", { name: "End", exact: true })
    .selectOption({ label: "due" });
  await page.getByRole("combobox", { name: "Scale" }).selectOption("day");
  // One that has an end is on that day, once the view reads it.
  await counted("1 without a date").click();
  // At the head of its line, then by its bar.
  const bar = (name: string) =>
    page.getByRole("button", { name, exact: true }).nth(1);
  await title.selectOption("notes");
  await expect(bar("Hillside")).toBeVisible();
  await title.selectOption({ label: "Primary field" });
  const harvest = await bar("Harvest").boundingBox();
  const from = await waiting("Pruning").boundingBox();
  if (!harvest || !from) throw new Error("no bar, or nothing to carry");
  const first = { x: harvest.x + 10, y: harvest.y + 90 };
  await page.mouse.move(from.x + 12, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(from.x + 4, from.y + 24, { steps: 4 });
  await page.mouse.move(first.x, first.y, { steps: 12 });
  await expect(page.getByText("16/11/2026", { exact: true })).toBeVisible();
  await page.mouse.up();
  await expect(waiting("Pruning")).toHaveCount(0);
  await expect
    .poll(async () => (await bar("Pruning").boundingBox())?.x)
    .toBeCloseTo(harvest.x, 0);
  await expect(list.getByText("No row without a date.")).toBeVisible();
  // Its left edge gives it a start: it lasts from there to that end.
  const tasting = await bar("Tasting").boundingBox();
  if (!tasting) throw new Error("no bar on the day it ends");
  await page.mouse.move(tasting.x + 2, tasting.y + 10);
  await page.mouse.down();
  await page.mouse.move(tasting.x - 3 * tasting.width, tasting.y + 10, {
    steps: 8,
  });
  await page.mouse.up();
  await expect
    .poll(async () => (await bar("Tasting").boundingBox())?.width)
    .toBeCloseTo(4 * tasting.width, 0);
  await bar("Tasting").click();
  for (const written of ["17/11/2026", "20/11/2026"]) {
    await expect(panel.getByText(written, { exact: true })).toBeVisible();
  }
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();

  // A bar carried to the list leaves the axis with both its dates.
  const inList = await list.boundingBox();
  const held = await bar("Tasting").boundingBox();
  if (!inList || !held) throw new Error("no list, or no bar");
  await page.mouse.move(held.x + held.width / 2, held.y + 10);
  await page.mouse.down();
  await page.mouse.move(inList.x + 60, inList.y + 200, { steps: 12 });
  await expect(list).toHaveClass(/bg-selection/);
  // It is drawn on its days still, not pushed ahead of the pointer.
  expect((await bar("Tasting").boundingBox())?.x).toBeCloseTo(held.x, 0);
  // Escape puts it back, and nothing is written.
  await page.keyboard.press("Escape");
  await expect(list).not.toHaveClass(/bg-selection/);
  await page.mouse.up();
  await expect(waiting("Tasting")).toHaveCount(0);
  await page.mouse.move(held.x + held.width / 2, held.y + 10);
  await page.mouse.down();
  await page.mouse.move(inList.x + 60, inList.y + 200, { steps: 12 });
  await page.mouse.up();
  await expect(waiting("Tasting")).toBeVisible();
  await expect(page.getByRole("button", { name: "Tasting" })).toHaveCount(1);
  await expect(list).not.toHaveClass(/bg-selection/);
  await page.reload();
  await counted("1 without a date").click();
  await expect(waiting("Tasting")).toBeVisible();

  // An end the table works out keeps each row on its days: the list does not
  // offer to take one, and a bar let go of over it stays where it was.
  const offer = list.getByText("A row dropped here loses its dates.");
  await expect(offer).toBeVisible();
  await send(page, "catalog.addColumn", {
    tableId,
    name: "until",
    fieldType: "formula",
    formulaSource: 'DATE_ADD({start}, 5, "days")',
  });
  await page
    .getByRole("combobox", { name: "End", exact: true })
    .selectOption({ label: "until" });
  await expect
    .poll(async () => (await bar("Harvest").boundingBox())?.width)
    .toBeCloseTo(6 * tasting.width, 0);
  const stays = await bar("Harvest").boundingBox();
  if (!stays) throw new Error("no bar");
  await page.mouse.move(stays.x + 60, stays.y + 10);
  await page.mouse.down();
  await page.mouse.move(inList.x + 60, inList.y + 200, { steps: 12 });
  await expect(list).not.toHaveClass(/bg-selection/);
  expect((await bar("Harvest").boundingBox())?.x).toBeCloseTo(stays.x, 0);
  await page.mouse.up();
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  await expect(offer).toHaveCount(0);

  // A calendar says the same of its own list.
  await newView(page, "Calendar");
  await counted("1 without a date").click();
  await expect(offer).toBeVisible();
  await page
    .getByRole("combobox", { name: "End", exact: true })
    .selectOption({ label: "until" });
  await expect(offer).toHaveCount(0);
  await expect(waiting("Tasting")).toBeVisible();
  expect(blocked).toEqual([]);
});

// A field that keeps its own zone shows its days there, whoever reads: what
// places, groups or moves its rows counts the same days. The reader is in
// Paris, the field in New York.
test.describe("a date and time field with a zone of its own", () => {
  test.use({ timezoneId: "Europe/Paris" });

  test("is drawn, grouped and moved by the days its cells show", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Zone Keeper");
    const tableId = tableIdOf(page);
    await send(page, "catalog.addColumn", {
      tableId,
      name: "opens",
      label: "Opens",
      fieldType: "datetime",
      config: { date: { format: "eu" } },
    });
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Night", opens: "2026-07-01T03:30:00Z" },
        { name: "Noon", opens: "2026-07-02T16:00:00Z" },
      ],
    });
    await page.clock.setFixedTime(new Date("2026-07-05T10:00:00Z"));
    await page.reload();
    const cell = (text: string) => page.getByRole("gridcell", { name: text });
    await expect(cell("01/07/2026 05:30")).toBeVisible();

    // Chosen in the field's dialog.
    await page.getByRole("button", { name: "Opens field menu" }).click();
    await page
      .getByRole("menuitem", { name: "Edit field", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Edit field" });
    const zone = dialog.getByLabel("Time zone");
    await expect(zone).toHaveValue("");
    await zone.selectOption("America/New_York");
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(cell("30/06/2026 23:30")).toBeVisible();

    // Grouped, each row is under the day it shows.
    await page.getByRole("button", { name: "Opens field menu" }).click();
    await page.getByRole("menuitem", { name: "Group by this field" }).click();
    for (const day of ["30/06/2026", "02/07/2026"]) {
      await expect(page.getByText(day, { exact: true })).toBeVisible();
    }

    // On a calendar, at the hour it shows, and dropped with that hour.
    await newView(page, "Calendar");
    const day = (name: string) =>
      page.getByRole("group", { name: new RegExp(`\\b${name} 2026$`) });
    const night = (name: string) =>
      day(name).getByRole("button", { name: /Night/ });
    await expect(night("30 June")).toContainText("23:30");
    await expect(night("1 July")).toHaveCount(0);
    await carry(page, night("30 June"), day("2 July"), { x: 30, y: 60 });
    await expect(night("2 July")).toContainText("23:30");

    // On a timeline, both are on the 2nd, whole days.
    await newView(page, "Timeline");
    await page.getByRole("combobox", { name: "Scale" }).selectOption("day");
    const bar = (name: string) =>
      page.getByRole("button", { name, exact: true }).nth(1);
    const drawn = async (name: string) => {
      const box = await bar(name).boundingBox();
      return box && { x: Math.round(box.x), width: Math.round(box.width) };
    };
    await expect(bar("Night")).toBeVisible();
    expect(await drawn("Night")).toEqual(await drawn("Noon"));
    await bar("Night").click();
    await expect(
      page
        .getByRole("complementary", { name: "Row details" })
        .getByText("02/07/2026 23:30"),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(blocked).toEqual([]);
  });

  // In Santiago the clocks skip the midnight of 5 September 2027: that day
  // begins at one.
  test("keeps the last of its whole days where one begins at one in the morning", async ({
    page,
  }) => {
    await signUpWithTable(page, "Santiago Keeper");
    const tableId = tableIdOf(page);
    for (const name of ["opens", "closes"]) {
      await send(page, "catalog.addColumn", {
        tableId,
        name,
        fieldType: "datetime",
        config: { date: { timeZone: "America/Santiago" } },
      });
    }
    const [fifth, sixth, seventh] = [
      "2027-09-05T04:00:00Z",
      "2027-09-06T03:00:00Z",
      "2027-09-07T03:00:00Z",
    ];
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Fair", opens: fifth, closes: seventh },
        { name: "Visit", opens: fifth, closes: sixth },
        { name: "Concert", opens: "2027-09-04T22:00:00Z", closes: fifth },
      ],
    });
    await send(page, "catalog.createView", {
      tableId,
      name: "Agenda",
      viewType: "calendar",
      config: { startColumn: "opens", endColumn: "closes" },
    });
    await page.clock.setFixedTime(new Date("2027-09-08T10:00:00Z"));
    await page.reload();
    await page.getByRole("link", { name: "Agenda", exact: true }).click();
    const day = (number: number) =>
      page.getByRole("group", {
        name: new RegExp(`\\b${String(number)} September 2027$`),
      });
    const on = (number: number, name: string) =>
      expect(day(number).getByRole("button", { name })).toBeVisible();
    await on(5, "Fair, day 1 of 3");
    await on(7, "Fair, day 3 of 3");
    await on(6, "Visit, day 2 of 2");
    // An evening until that hour takes nothing of the day it begins.
    await on(4, "18:00 Concert");
    await expect(page.getByRole("button", { name: /Concert/ })).toHaveCount(1);
    // By the week they stand over the hours, as any other whole day.
    await page.getByRole("combobox", { name: "Scale" }).selectOption("week");
    await page.getByRole("button", { name: "Previous week" }).click();
    await expect(
      day(4)
        .locator("[data-hours]")
        .getByRole("button", { name: /Concert/ }),
    ).toHaveCount(1);
    await on(5, "Visit, day 1 of 2");
    await expect(
      day(5).locator("[data-hours]").getByRole("button"),
    ).toHaveCount(0);
  });
});

// A week and a day are drawn by their hours, where the field keeps some: a
// row stands at its own, and is carried to another by where it is dropped.
test.describe("a calendar by the week and by the day", () => {
  test.use({ timezoneId: "Europe/Paris" });

  /** An hour of July 2026 in Paris, as the API takes it. */
  const at = (day: number, hour: number, minute = 0) =>
    new Date(Date.UTC(2026, 6, day, hour - 2, minute)).toISOString();

  /** Gives a table the fields a calendar goes by: when a row opens and closes. */
  async function opensAndCloses(
    page: Page,
    tableId: string,
    field: Record<string, unknown> = {
      fieldType: "datetime",
      config: { date: { format: "eu" } },
    },
  ): Promise<void> {
    for (const [name, label] of [
      ["opens", "Opens"],
      ["closes", "Closes"],
    ])
      await send(page, "catalog.addColumn", { tableId, name, label, ...field });
  }

  /** Makes a calendar of the table's rows, read at that moment. */
  async function calendarAt(page: Page, moment: string): Promise<void> {
    await page.clock.setFixedTime(new Date(moment));
    await page.reload();
    await newView(page, "Calendar");
  }

  /** Has the calendar say when its rows end. */
  const endBy = (page: Page, label: string) =>
    page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label });

  test("draws rows at their hours, and moves them by the hour", async ({
    page,
  }) => {
    const blocked = watchPolicy(page);
    await signUpWithTable(page, "Wanda Week");
    const tableId = tableIdOf(page);
    await opensAndCloses(page, tableId);
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Review", opens: at(1, 9), closes: at(1, 11) },
        { name: "Interview", opens: at(1, 10), closes: at(1, 11, 30) },
        { name: "Call", opens: at(1, 14) },
        { name: "Night", opens: at(2, 22), closes: at(3, 6) },
        { name: "Fair", opens: at(1, 8), closes: at(3, 18) },
        { name: "Later", opens: at(8, 9) },
        { name: "Loose" },
      ],
    });
    await calendarAt(page, at(3, 11, 20));
    await endBy(page, "Closes");
    const scale = page.getByRole("combobox", { name: "Scale" });
    await expect(scale).toHaveValue("month");
    await scale.selectOption("week");
    await expect(page.getByText("29 Jun – 5 Jul 2026")).toBeVisible();

    // Seven days, each with its rows: at their hours, side by side where they
    // share a moment, over the hours for what lasts days.
    const day = (number: number) =>
      page.getByRole("group", {
        name: new RegExp(`\\b${String(number)} (June|July) 2026$`),
      });
    const event = (number: number, name: string | RegExp) =>
      day(number).getByRole("button", { name });
    await expect(page.getByRole("group", { name: / 2026$/ })).toHaveCount(7);
    await expect(event(1, "09:00–11:00 Review")).toHaveCount(0);
    await expect(event(1, "09:00 Review")).toBeVisible();
    await expect(event(1, "14:00 Call")).toBeVisible();
    await expect(event(2, "Fair, day 2 of 3")).toBeVisible();
    await expect(event(2, "22:00–06:00 Night, day 1 of 2")).toBeAttached();
    await expect(event(3, "Night, day 2 of 2")).toBeAttached();
    await expect(page.getByRole("button", { name: /Later/ })).toHaveCount(0);
    const box = async (number: number, name: string | RegExp) => {
      const found = await event(number, name).boundingBox();
      if (!found) throw new Error("not drawn");
      return found;
    };
    const review = await box(1, /Review/);
    const interview = await box(1, /Interview/);
    const call = await box(1, /Call/);
    // Two hours are twice as tall as one, five hours further down from nine
    // to two in the afternoon; the hour they share, they share its width.
    const hour = review.height / 2;
    expect(Math.round(interview.y - review.y)).toBe(Math.round(hour));
    expect(Math.round(call.y - review.y)).toBe(Math.round(5 * hour));
    expect(interview.x).toBeGreaterThanOrEqual(review.x + review.width - 1);
    expect(call.width).toBeGreaterThan(1.8 * review.width);
    expect(await accessibilityViolations(page)).toEqual([]);

    // Carried by its middle to the next day, two hours later: it lands where
    // its top is, and lasts as long.
    const panel = page.getByRole("complementary", { name: "Row details" });
    const thursday = await day(2).boundingBox();
    if (!thursday) throw new Error("no Thursday");
    await page.mouse.move(review.x + 8, review.y + hour);
    await page.mouse.down();
    await page.mouse.move(review.x + 24, review.y + hour + 12, { steps: 4 });
    await page.mouse.move(thursday.x + 40, review.y + 3 * hour, { steps: 12 });
    await page.mouse.up();
    await event(2, "11:00–13:00 Review").click();
    await expect(panel.getByText("02/07/2026 11:00")).toBeVisible();
    await expect(panel.getByText("02/07/2026 13:00")).toBeVisible();
    await page.keyboard.press("Escape");
    // Over the hours, it takes the day and keeps its hour.
    const over = day(4).locator("> div").first();
    await carry(page, event(1, /Call/), over, { x: 30, y: 12 });
    await expect(event(4, "14:00 Call")).toBeVisible();

    // A row without a date takes the hour it is dropped on.
    await page.getByRole("button", { name: "1 without a date" }).click();
    const beside = await box(4, /Call/);
    const saturday = await day(4).boundingBox();
    const loose = page
      .getByRole("region", { name: "Rows without a date" })
      .getByRole("button", { name: "Loose" });
    await carry(page, loose, day(4), {
      x: 30,
      y: beside.y - (saturday?.y ?? 0) + 2 * hour,
    });
    await expect(event(4, "16:00 Loose")).toBeVisible();
    await page.getByRole("button", { name: "0 without a date" }).click();

    // Pressed twice, an hour takes a new row; so does a day, from the
    // keyboard, at nine.
    const friday = await day(3).boundingBox();
    const lands = await box(4, /Call/);
    if (!friday) throw new Error("no Friday");
    await page.mouse.dblclick(friday.x + 60, lands.y + hour / 2 + 4);
    await expect(panel.getByText("03/07/2026 14:30")).toBeVisible();
    await page.keyboard.press("Escape");
    await day(4).focus();
    await page.keyboard.press("ArrowRight");
    await expect(day(5)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(panel.getByText("05/07/2026 09:00")).toBeVisible();
    await page.keyboard.press("Escape");

    // The day chosen is the one a day's calendar opens on; the steps go day
    // by day, and week by week.
    await day(1).focus();
    await scale.selectOption("day");
    await expect(page.getByText("Wed, 1 Jul 2026")).toBeVisible();
    await expect(page.getByRole("group", { name: / 2026$/ })).toHaveCount(1);
    await expect(event(1, "10:00–11:30 Interview")).toBeVisible();
    await page.getByRole("button", { name: "Next day" }).click();
    await expect(event(2, "11:00–13:00 Review")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await scale.selectOption("week");
    await page.getByRole("button", { name: "Next week" }).click();
    await expect(event(8, "09:00 Later")).toBeVisible();
    // Loaded again, it is on that week still, until today's is asked for.
    await page.reload();
    await expect(scale).toHaveValue("week");
    await expect(event(8, "09:00 Later")).toBeVisible();
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(event(4, "14:00 Call")).toBeVisible();

    // A phone draws the week as seven days that count their rows, over the
    // rows of the one chosen; a day keeps its hours.
    await page.setViewportSize({ width: 320, height: 640 });
    await day(1).click();
    await expect(day(1).getByText("2 rows")).toBeAttached();
    await expect(
      page
        .getByRole("region", { name: /\b1 July 2026$/ })
        .getByRole("button", { name: "10:00 Interview" }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(blocked).toEqual([]);
  });

  test("a row lasts longer or less by its edge", async ({ page }) => {
    await signUpWithTable(page, "Stella Stretch");
    const tableId = tableIdOf(page);
    await opensAndCloses(page, tableId);
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Review", opens: at(1, 9), closes: at(1, 11) },
        { name: "Call", opens: at(2, 14) },
        { name: "Fair", opens: at(6, 8), closes: at(7, 18) },
        { name: "Concert", opens: at(13, 20), closes: at(14, 0) },
      ],
    });
    await calendarAt(page, at(3, 11, 20));
    await endBy(page, "Closes");
    const day = (number: number) =>
      page.getByRole("group", {
        name: new RegExp(`\\b${String(number)} July 2026$`),
      });
    const event = (number: number, name: string | RegExp) =>
      day(number).getByRole("button", { name });
    /** The edge of a row's last day, and the middle of it. */
    const take = async (number: number, name: RegExp) => {
      const edge = day(number)
        .locator("div", { has: page.getByRole("button", { name }) })
        .last()
        .locator("[data-stretch]");
      const box = await edge.boundingBox();
      if (!box) throw new Error("no edge");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      return box;
    };
    const over = async (number: number) => {
      const box = await day(number).boundingBox();
      if (!box) throw new Error("no such day");
      await page.mouse.move(box.x + 40, box.y + 40, { steps: 8 });
    };

    // On a month, by the day: drawn on each as the edge goes over them.
    await expect(event(7, "Fair, day 2 of 2")).toBeVisible();
    await expect(day(6).locator("[data-stretch]")).toHaveCount(0);
    await take(7, /Fair/);
    await over(9);
    await expect(event(9, "Fair, day 4 of 4")).toBeVisible();
    // Given up, it is as it was.
    await page.keyboard.press("Escape");
    await expect(event(7, "Fair, day 2 of 2")).toBeVisible();
    await page.mouse.up();
    await expect(event(9, /Fair/)).toHaveCount(0);
    await take(7, /Fair/);
    await over(9);
    await page.mouse.up();
    await expect(event(9, "Fair, day 4 of 4")).toBeVisible();
    // Neither opened nor a day chosen by it.
    const panel = page.getByRole("complementary", { name: "Row details" });
    await expect(panel).toHaveCount(0);
    // Never before the day it starts.
    await take(9, /Fair/);
    await over(3);
    await page.mouse.up();
    await expect(event(6, "08:00 Fair")).toBeVisible();
    await expect(event(7, /Fair/)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(event(9, "Fair, day 4 of 4")).toBeVisible();
    // To the day it is let go on, for an evening that ends at midnight too.
    await take(13, /Concert/);
    await over(14);
    await page.mouse.up();
    await expect(event(14, "Concert, day 2 of 2")).toBeVisible();
    await expect(event(15, /Concert/)).toHaveCount(0);

    // Along the hours, by the quarter; a row without an end is given one.
    await page.getByRole("combobox", { name: "Scale" }).selectOption("week");
    const review = await event(1, /Review/).boundingBox();
    if (!review) throw new Error("not drawn");
    const hour = review.height / 2;
    const edge = await take(1, /Review/);
    await page.mouse.move(edge.x + 10, review.y + 3.25 * hour, { steps: 8 });
    await page.mouse.up();
    // The day "Add a row" would take stays today.
    await expect(day(3)).toHaveAttribute("tabindex", "0");
    await event(1, "09:00–12:15 Review").click();
    await expect(panel.getByText("01/07/2026 12:15")).toBeVisible();
    await page.keyboard.press("Escape");
    const call = await event(2, "14:00 Call").boundingBox();
    if (!call) throw new Error("not drawn");
    await take(2, /Call/);
    await page.mouse.move(call.x + 10, call.y + 2 * hour, { steps: 8 });
    await page.mouse.up();
    await expect(event(2, "14:00–16:00 Call")).toBeVisible();
    // Past midnight, over the hours of the next day.
    await take(2, /Call/);
    const friday = await day(3).boundingBox();
    if (!friday) throw new Error("no Friday");
    await page.mouse.move(friday.x + 40, call.y - 2 * hour, { steps: 8 });
    await page.mouse.up();
    await expect(event(2, "14:00–12:00 Call, day 1 of 2")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    // Read again as the database keeps it.
    await page.reload();
    await expect(event(1, "09:00–12:15 Review")).toBeVisible();
    await expect(event(2, "14:00–12:00 Call, day 1 of 2")).toBeVisible();
  });

  // The panel that opens beside the days makes them narrower: the second press
  // of a double click falls on the next day's row.
  test("a row pressed twice on a calendar stays the one open", async ({
    page,
  }) => {
    await signUpWithTable(page, "Tully Twice");
    const tableId = tableIdOf(page);
    await send(page, "catalog.addColumn", {
      tableId,
      name: "starts",
      label: "Starts",
      fieldType: "date",
    });
    const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
    await send(page, "rows.insertMany", {
      tableId,
      rows: names.map((name, index) => ({
        name,
        starts: `2026-07-${String(6 + index).padStart(2, "0")}`,
      })),
    });
    const { id } = await makingAs(page)("catalog.createView", {
      tableId,
      name: "Week by week",
      viewType: "calendar",
      config: { startColumn: "starts" },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.setFixedTime(new Date("2026-07-08T10:00:00"));
    const panel = page.getByRole("complementary", { name: "Row details" });
    for (const name of ["Wed", "Thu", "Fri"]) {
      await page.goto(
        `${page.url().replace(/\/t\/.*/, "")}/t/${tableId}/${id}`,
      );
      const row = page.getByRole("button", { name, exact: true });
      await row.click({ trial: true });
      const box = await row.boundingBox();
      if (!box) throw new Error("no such row");
      await page.mouse.move(box.x + 30, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.up();
      // As a hand does: the panel is there by the second press.
      await expect(panel.getByRole("heading", { name })).toBeVisible();
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
      await expect(panel.getByRole("heading", { name })).toBeVisible();
      // The keyboard is in its panel still, which Escape closes.
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);
    }
  });

  test("a row is drawn over free days, and down free hours", async ({
    page,
    browser,
  }) => {
    await signUpWithTable(page, "Tracy Trace");
    const tableId = tableIdOf(page);
    await opensAndCloses(page, tableId);
    await send(page, "catalog.addColumn", {
      tableId,
      name: "until",
      label: "Until",
      fieldType: "date",
      config: { date: { format: "eu" } },
    });
    await send(page, "rows.insertMany", {
      tableId,
      rows: [{ name: "Fair", opens: at(6, 8), closes: at(7, 18) }],
    });
    await calendarAt(page, at(3, 11, 20));
    const day = (number: number) =>
      page.getByRole("group", {
        name: new RegExp(`\\b${String(number)} July 2026$`),
      });
    const press = async (number: number, y: number) => {
      const box = await day(number).boundingBox();
      if (!box) throw new Error("no such day");
      await page.mouse.move(box.x + 40, y > 0 ? y : box.y + box.height + y, {
        steps: 8,
      });
      return box;
    };
    const panel = page.getByRole("complementary", { name: "Row details" });
    const events = page.getByRole("button", { name: /day \d of|^\d\d:\d\d/ });

    await page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label: "Closes" });
    // Pressed twice, a row of a day is that row's: the day adds none.
    await expect(events).toHaveCount(2);
    await day(7).getByRole("button", { name: /Fair/ }).dblclick();
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await expect(events).toHaveCount(2);

    // Given up, nothing is added; let go, a row of three days is.
    await press(14, -20);
    await page.mouse.down();
    await press(16, -20);
    // The day pressed is of the row as the others are, though it is chosen.
    for (const number of [14, 15, 16]) {
      await expect(day(number)).toHaveClass(/bg-selection(?!\/)/);
    }
    await page.keyboard.press("Escape");
    await expect(day(15)).not.toHaveClass(/bg-selection/);
    await page.mouse.up();
    await expect(events).toHaveCount(2);
    await press(16, -20);
    await page.mouse.down();
    await press(14, -20);
    await page.mouse.up();
    await expect(panel.getByText("14/07/2026 09:00")).toBeVisible();
    await expect(panel.getByText("16/07/2026 09:00")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(events).toHaveCount(5);

    // Its days stay marked until it is on them; cut off on the way, it is
    // asked for again.
    const asked: Route[] = [];
    await page.route(/\/trpc\/rows\.insert/, (route) => {
      asked.push(route);
    });
    await press(21, -20);
    await page.mouse.down();
    await press(23, -20);
    await page.mouse.up();
    await expect.poll(() => asked.length).toBe(1);
    for (const number of [21, 22, 23]) {
      await expect(day(number)).toHaveClass(/bg-selection(?!\/)/);
    }
    await asked[0]?.abort("internetdisconnected");
    const again = page.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    await expect(day(22)).not.toHaveClass(/bg-selection/);
    await page.unrouteAll();
    await again.click();
    await expect(panel.getByText("21/07/2026 09:00")).toBeVisible();
    await expect(panel.getByText("23/07/2026 09:00")).toBeVisible();
    await expect(panel).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(events).toHaveCount(8);
    await expect(day(22)).not.toHaveClass(/bg-selection/);

    // Down the hours of a day, every quarter gone over.
    await day(3).click();
    await page.getByRole("combobox", { name: "Scale" }).selectOption("week");
    // Opened on its morning once its rows are read.
    const clock = day(3).locator(".bg-margin");
    await expect(clock).toBeInViewport();
    const now = await clock.boundingBox();
    if (!now) throw new Error("no time drawn");
    // Forty-eight pixels an hour, from twenty past eleven.
    const hour = (at: number) => now.y + (at - 11 - 20 / 60) * 48;
    await press(2, hour(14.1));
    await page.mouse.down();
    await press(2, hour(15.9));
    await expect(day(2).locator("[data-new-row]")).toHaveText("14:00–16:00");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.mouse.up();
    await expect(panel.getByText("02/07/2026 14:00")).toBeVisible();
    await expect(panel.getByText("02/07/2026 16:00")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      day(2).getByRole("button", { name: /^14:00–16:00/ }),
    ).toBeVisible();
    // A click chooses the day, and adds nothing.
    await press(1, hour(14));
    await page.mouse.down();
    await page.mouse.up();
    await expect(day(1)).toHaveAttribute("tabindex", "0");
    await expect(panel).toHaveCount(0);
    await expect(events).toHaveCount(1);
    // An end that keeps no time takes the day.
    const ends = page.getByRole("combobox", { name: "End", exact: true });
    await ends.selectOption({ label: "Until" });
    await expect(clock).toBeInViewport();
    await press(4, hour(14));
    await page.mouse.down();
    await press(4, hour(16));
    await page.mouse.up();
    await expect(panel.getByText("04/07/2026 14:00")).toBeVisible();
    await expect(panel.getByText("04/07/2026", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await ends.selectOption({ label: "Closes" });

    // Who may only read finds no edge to drag, and draws nothing.
    const own = await browser.newContext({
      timezoneId: "Europe/Paris",
      extraHTTPHeaders: { "x-forwarded-for": "198.51.100.189" },
    });
    const reader = await own.newPage();
    const email = `e2e-reader-${uniqueStamp()}@example.com`;
    await signUp(reader, {
      email,
      name: "Rita Reader",
      password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
    });
    const baseId = /\/b\/([^/]+)/.exec(page.url())?.[1] ?? "";
    await send(page, "catalog.invite", { baseId, email, role: "viewer" });
    await reader.goto("/");
    await reader
      .getByRole("region", { name: "Invitations" })
      .getByRole("button", { name: "Accept" })
      .click();
    await expect(reader.getByText("You joined Lab")).toBeVisible();
    await reader.clock.setFixedTime(new Date(at(3, 11, 20)));
    await reader.goto(page.url());
    await expect(
      reader.getByRole("button", { name: /^14:00–16:00/ }),
    ).toBeVisible();
    await expect(reader.locator("[data-stretch]")).toHaveCount(0);
    const free = await reader
      .getByRole("group", { name: /\b1 July 2026$/ })
      .locator("[data-hours]")
      .boundingBox();
    if (!free) throw new Error("no hours");
    await reader.mouse.move(free.x + 40, 400);
    await reader.mouse.down();
    await reader.mouse.move(free.x + 40, 500, { steps: 8 });
    await expect(reader.locator("[data-new-row]")).toHaveCount(0);
    await reader.mouse.up();
    await own.close();
  });

  // Asked for while another is on its way, a row waits its turn; it opens over
  // nothing opened since, and a calendar gone on to other days stays there.
  test("rows asked for one after the other are all added, and cover nothing", async ({
    page,
  }) => {
    await signUpWithTable(page, "Quentin Queue");
    const tableId = tableIdOf(page);
    await opensAndCloses(page, tableId);
    await send(page, "rows.insertMany", {
      tableId,
      rows: [{ name: "Fair", opens: at(7, 8), closes: at(8, 18) }],
    });
    await calendarAt(page, at(3, 11, 20));
    await endBy(page, "Closes");
    const day = (number: number) =>
      page.getByRole("group", {
        name: new RegExp(`\\b${String(number)} July 2026$`),
      });
    const rowsOn = (number: number) =>
      day(number).getByRole("button", { name: /day \d of|^\d\d:\d\d/ });
    await expect(rowsOn(7)).toHaveCount(1);
    const free = async (number: number) => {
      const box = await day(number).boundingBox();
      if (!box) throw new Error("no such day");
      return [box.x + 40, box.y + box.height - 20] as const;
    };
    const draw = async (from: number, to: number) => {
      await page.mouse.move(...(await free(from)), { steps: 8 });
      await page.mouse.down();
      await page.mouse.move(...(await free(to)), { steps: 8 });
      await page.mouse.up();
    };
    const marked = (number: number) =>
      expect(day(number)).toHaveClass(/bg-selection(?!\/)/);
    const panel = page.getByRole("complementary", { name: "Row details" });
    const added = page.getByText("Row added", { exact: true });
    const openRow = () => new URL(page.url()).searchParams.get("row");
    /** One press closes the panel, and nothing opens in its place. */
    const closes = async () => {
      await expect.poll(openRow).not.toBeNull();
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await expect.poll(openRow).toBeNull();
      await expect(panel).toHaveCount(0);
    };
    const held: Route[] = [];
    await page.route(/\/trpc\/rows\.insert/, (route) => {
      held.push(route);
    });
    /** What the page asks for next, once it has asked. */
    const next = async () => {
      await expect.poll(() => held.length).toBe(1);
      const route = held.pop();
      if (!route) throw new Error("nothing asked for");
      return route;
    };

    // Two drawn: the first opens, and what is typed there stays typed.
    await draw(14, 16);
    await draw(21, 23);
    await marked(15);
    await marked(22);
    await (await next()).continue();
    await expect(panel.getByText("14/07/2026 09:00")).toBeVisible();
    await panel.getByText("No value").first().click();
    await page.keyboard.type("Set up ");
    await (await next()).continue();
    await expect(added).toBeVisible();
    await expect(rowsOn(22)).toHaveCount(1);
    await page.keyboard.type("the night before");
    await page.keyboard.press("Tab");
    await expect(panel.getByText("Set up the night before")).toBeVisible();
    await expect(panel.getByText("14/07/2026 09:00")).toBeVisible();
    await closes();
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(panel.getByText("21/07/2026 09:00")).toBeVisible();
    await closes();

    // The bar's, a day pressed twice and one drawn take their turn. Asked for
    // once more while the first is on its way, the bar and a day add none.
    const bar = page.getByRole("button", { name: "Add a row and open it" });
    await page.mouse.click(...(await free(13)));
    await bar.click();
    await bar.click();
    await page.mouse.dblclick(...(await free(9)));
    await page.mouse.dblclick(...(await free(10)));
    await draw(24, 25);
    for (const number of [13, 9, 24]) await marked(number);
    await (await next()).continue();
    await expect(panel.getByText("13/07/2026 09:00")).toBeVisible();
    await (await next()).continue();
    await (await next()).continue();
    for (const number of [13, 9, 24, 25]) {
      await expect(rowsOn(number)).toHaveCount(1);
    }
    await expect(rowsOn(10)).toHaveCount(0);
    await expect(panel.getByText("13/07/2026 09:00")).toBeVisible();
    await closes();

    // Cut off on the way, and asked for again once another row is open.
    await draw(1, 2);
    await (await next()).abort("internetdisconnected");
    const again = page.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    await day(7).getByRole("button", { name: /Fair/ }).click();
    await expect(panel.getByRole("heading", { name: "Fair" })).toBeVisible();
    await again.click();
    await (await next()).continue();
    await expect(rowsOn(2)).toHaveCount(1);
    await expect(panel.getByRole("heading", { name: "Fair" })).toBeVisible();
    await closes();

    // Gone on to another month meanwhile, one stays there, whether the row
    // was drawn or asked for from the bar.
    const month = (name: string) => page.getByText(name, { exact: true });
    await draw(17, 18);
    await page.getByRole("button", { name: "Next month" }).click();
    await expect(month("August 2026")).toBeVisible();
    await (await next()).continue();
    await expect(panel.getByText("17/07/2026 09:00")).toBeVisible();
    await expect(month("August 2026")).toBeVisible();
    await closes();
    await expect(month("August 2026")).toBeVisible();
    // Opened again by its address, a row has its days.
    await page.goForward();
    await expect(panel.getByText("17/07/2026 09:00")).toBeVisible();
    await expect(month("July 2026")).toBeVisible();
    await closes();
    await page.getByRole("button", { name: "Next month" }).click();
    await expect(month("August 2026")).toBeVisible();
    await bar.click();
    await page.getByRole("button", { name: "Next month" }).click();
    await expect(month("September 2026")).toBeVisible();
    await (await next()).continue();
    await expect(panel.getByText("01/08/2026 09:00")).toBeVisible();
    await expect(month("September 2026")).toBeVisible();
    await closes();
  });

  test("a row that arrives late cuts nobody off, and brings nobody back", async ({
    page,
  }) => {
    await signUpWithTable(page, "Lena Leaver");
    await send(page, "rows.insertMany", {
      tableId: tableIdOf(page),
      rows: [{ name: "Fair" }],
    });
    const held: Route[] = [];
    await page.route(/\/trpc\/rows\.insert/, (route) => {
      held.push(route);
    });
    const bar = page.getByRole("button", { name: "Add a row and open it" });
    const added = page.getByText("Row added", { exact: true });
    const panel = page.getByRole("complementary", { name: "Row details" });
    const close = panel.getByRole("button", { name: "Close", exact: true });

    // Asked for, then a row open since before is written in.
    await page.getByRole("gridcell", { name: "Name: Fair" }).click();
    await page.keyboard.press("Space");
    await expect(panel.getByRole("heading", { name: "Fair" })).toBeVisible();
    await bar.click();
    await expect.poll(() => held.length).toBe(1);
    await panel.getByText("No value").first().click();
    await page.keyboard.type("Set up ");
    await held[0]?.continue();
    await expect(added).toBeVisible();
    await page.keyboard.type("the night before");
    await page.keyboard.press("Tab");
    await expect(panel.getByText("Set up the night before")).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Fair" })).toBeVisible();
    await close.click();
    await expect(panel).toHaveCount(0);
    await page.getByRole("button", { name: "Close the notice" }).click();
    await expect(added).toHaveCount(0);

    await bar.click();
    await expect.poll(() => held.length).toBe(2);
    await page.getByRole("link", { name: "Lab", exact: true }).first().click();
    await expect(page).not.toHaveURL(/\/t\//);
    await held[1]?.continue();
    await expect(added).toBeVisible();
    await expect(page).not.toHaveURL(/\/t\//);
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect(page).toHaveURL(/\/t\/.*row=/);
    await expect(panel).toBeVisible();
  });

  // Its own opening is nobody's place: it opens on the first row again until
  // one has scrolled. A row opened by its address is at an hour in sight.
  test("the hours open on the first row until one scrolls them, and on a row's own", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await signUpWithTable(page, "Hanna Hours");
    const tableId = tableIdOf(page);
    await opensAndCloses(page, tableId);
    const inserted = await page.request.post("/trpc/rows.insertMany", {
      data: {
        tableId,
        rows: [
          { name: "Review", opens: at(1, 9) },
          { name: "Dawn", opens: at(15, 5), closes: at(15, 11) },
        ],
      },
    });
    const { ids } = (
      (await inserted.json()) as { result: { data: { ids: string[] } } }
    ).result.data;
    await send(page, "catalog.createView", {
      tableId,
      name: "Hours",
      viewType: "calendar",
      config: {
        startColumn: "opens",
        endColumn: "closes",
        calendarScale: "week",
      },
    });
    const grid = page.url();
    await page.clock.setFixedTime(new Date(at(1, 10)));
    await page.reload();
    const open = () =>
      page.getByRole("link", { name: "Hours", exact: true }).click();
    const event = (name: string) => page.getByRole("button", { name });
    const midnight = page.locator("[data-hours]").first();
    const far = async () => Math.round((await midnight.boundingBox())?.y ?? 0);

    await open();
    await expect(event("09:00 Review")).toBeInViewport({ ratio: 1 });
    await page.goto(grid);
    await send(page, "rows.insertMany", {
      tableId,
      rows: [{ name: "Early", opens: at(2, 4, 30) }],
    });
    await open();
    await expect(event("04:30 Early")).toBeInViewport({ ratio: 1 });
    await page.reload();
    await expect(event("04:30 Early")).toBeInViewport({ ratio: 1 });

    // Scrolled by hand to the evening, which is kept.
    await midnight.hover();
    await page.mouse.wheel(0, 2_000);
    await expect(event("04:30 Early")).not.toBeInViewport();
    await expect(event("09:00 Review")).not.toBeInViewport();
    let evening = 0;
    await expect
      .poll(async () => {
        const before = evening;
        evening = await far();
        return evening === before;
      })
      .toBe(true);
    await page.goto(grid);
    await open();
    await expect.poll(far).toBe(evening);

    // The first line of the row is read, on a week then on a day.
    const address = new URL(page.url());
    address.searchParams.set("row", ids[1] ?? "");
    /** Whether the top of the row is drawn, under nothing. */
    const topOf = (name: string) =>
      event(name).evaluate((it) => {
        const { left, width, top } = it.getBoundingClientRect();
        return it.contains(
          document.elementFromPoint(left + width / 2, top + 4),
        );
      });
    const scale = page.getByRole("combobox", { name: "Scale" });
    await page.goto(address.href);
    await expect(page.getByText(/^13\s?–\s?19 Jul 2026$/)).toBeVisible();
    await expect.poll(() => topOf("05:00–11:00 Dawn")).toBe(true);
    const panel = page.getByRole("complementary", { name: "Row details" });
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(panel).toHaveCount(0);
    // Pressed on what shows of it, it stays there.
    const down = () =>
      midnight.evaluate((element) => {
        let hours = element.parentElement;
        while (hours && getComputedStyle(hours).overflowY !== "auto") {
          hours = hours.parentElement;
        }
        return hours?.scrollTop;
      });
    const opening = (await down()) ?? 0;
    await event("05:00–11:00 Dawn").hover();
    await page.mouse.wheel(0, 200);
    await expect.poll(down).toBe(opening + 200);
    const dawn = await event("05:00–11:00 Dawn").boundingBox();
    if (!dawn) throw new Error("no such event");
    await page.mouse.click(dawn.x + 20, dawn.y + dawn.height - 20);
    await expect(panel).toBeVisible();
    expect(await down()).toBe(opening + 200);
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(panel).toHaveCount(0);
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await scale.selectOption("day");
    await expect.poll(() => allSent(page)).toBe(true);
    await expect(page.getByText("Wed, 1 Jul 2026")).toBeVisible();
    await page.goto(address.href);
    await expect(page.getByText("Wed, 15 Jul 2026")).toBeVisible();
    await expect.poll(() => topOf("05:00–11:00 Dawn")).toBe(true);
  });

  // What the page does by itself leaves the hours where one has them, and is
  // kept for no one.
  test("the hours stay under the pointer, and each calendar has its own", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await signUpWithTable(page, "Paula Pointer");
    const tableId = tableIdOf(page);
    await opensAndCloses(page, tableId);
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Review", opens: at(6, 9) },
        { name: "Late", opens: at(6, 21) },
      ],
    });
    for (const name of ["Agenda", "Other"])
      await send(page, "catalog.createView", {
        tableId,
        name,
        viewType: "calendar",
        config: {
          startColumn: "opens",
          endColumn: "closes",
          calendarScale: "week",
        },
      });
    const grid = page.url();
    // A Monday: its day is the first of the week.
    await page.clock.setFixedTime(new Date(at(6, 10)));
    await page.reload();
    const open = (name: string) =>
      page.getByRole("link", { name, exact: true }).click();
    const event = (name: string) => page.getByRole("button", { name });
    const hours = page.locator("[data-hours]");
    const pane = page.locator("[aria-busy]", { has: hours });
    const down = () => pane.evaluate((element) => element.scrollTop);
    const panel = page.getByRole("complementary", { name: "Row details" });
    const close = async () => {
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await expect(panel).toHaveCount(0);
    };
    /** Turns the wheel to the end of the day, and waits for it to stop. */
    const toEvening = async () => {
      await hours.first().hover();
      await page.mouse.wheel(0, 2_000);
      const end = () =>
        pane.evaluate(
          ({ scrollTop, scrollHeight, clientHeight }) =>
            scrollHeight - clientHeight - scrollTop,
        );
      await expect.poll(end).toBeLessThanOrEqual(1);
      return down();
    };

    // One scrolled leaves the other on its first row.
    await open("Agenda");
    await expect(event("09:00 Review")).toBeInViewport({ ratio: 1 });
    const opening = await down();
    await open("Other");
    await expect(event("09:00 Review")).toBeInViewport({ ratio: 1 });
    expect(await toEvening()).toBeGreaterThan(opening);
    await open("Agenda");
    await expect.poll(down).toBe(opening);

    // "Next" brought the evening, which no one scrolled to.
    await event("09:00 Review").click();
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Next" }).click();
    await expect(event("21:00 Late")).toBeInViewport({ ratio: 1 });
    await close();
    await page.goto(grid);
    await send(page, "rows.insertMany", {
      tableId,
      rows: [{ name: "Early", opens: at(7, 3) }],
    });
    await open("Agenda");
    await expect(event("03:00 Early")).toBeInViewport({ ratio: 1 });

    // A free hour pressed at the bottom of the page stays there, but for what
    // the page loses of its height as the panel opens.
    const first = await down();
    const column = await hours.nth(2).boundingBox();
    if (!column) throw new Error("no hours");
    await page.mouse.dblclick(column.x + 20, 690);
    await expect(panel).toBeVisible();
    await expect(hours.nth(2).getByRole("button")).toBeInViewport({ ratio: 1 });
    expect(Math.abs((await down()) - first)).toBeLessThan(60);
    await close();

    // Scrolled while a row is on its way, they stay there too.
    const held: Route[] = [];
    await page.route(/\/trpc\/rows\.insert/, (route) => {
      held.push(route);
    });
    await page.mouse.dblclick(column.x + 20 + column.width, 400);
    await expect.poll(() => held.length).toBe(1);
    const evening = await toEvening();
    await held[0]?.continue();
    await expect(panel).toBeVisible();
    await expect(hours.nth(3).getByRole("button")).toHaveCount(1);
    expect(await down()).toBe(evening);

    // Beside the panel the week is wider than its page: "Today" puts its day
    // beside the hours at the left, not under them.
    const monday = page.locator('[data-day="2026-07-06"]');
    await pane.evaluate((element) => element.scrollTo({ left: 2_000 }));
    await page.getByRole("button", { name: "Today", exact: true }).click();
    const uncovered = () =>
      monday.evaluate((element) => {
        const { left, width, bottom } = element.getBoundingClientRect();
        const y = Math.min(bottom, window.innerHeight) - 30;
        return [left + 3, left + width - 3].every((x) =>
          element.contains(document.elementFromPoint(x, y)),
        );
      });
    await expect.poll(uncovered).toBe(true);
  });

  test("today's day is in sight once it is asked for", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 560 });
    await signUpWithTable(page, "Theo Today");
    await opensAndCloses(page, tableIdOf(page));
    await calendarAt(page, at(3, 11, 20));
    const today = page.getByRole("group", { name: /\b3 July 2026$/ });
    const last = page.getByRole("group", { name: /\b31 July 2026$/ });
    const press = (name: string) =>
      page.getByRole("button", { name, exact: true }).click();
    await expect(today).toBeInViewport({ ratio: 1 });
    await today.hover();
    await page.mouse.wheel(0, 2_000);
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(today).not.toBeInViewport({ ratio: 1 });
    await press("Next month");
    await expect(page.getByText("August 2026", { exact: true })).toBeVisible();
    await press("Today");
    await expect(page.getByText("July 2026", { exact: true })).toBeVisible();
    await expect(today).toBeInViewport({ ratio: 1 });
    // Asked for on its own month too.
    await last.hover();
    await page.mouse.wheel(0, 2_000);
    await expect(today).not.toBeInViewport({ ratio: 1 });
    await press("Today");
    await expect(today).toBeInViewport({ ratio: 1 });

    // And by a visitor, on the calendar's link.
    const viewId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
    const { token } = await makingAs(page)("catalog.createShare", { viewId });
    await page.goto(`/s/${token}`);
    await expect(today).toBeInViewport({ ratio: 1 });
    await last.hover();
    await page.mouse.wheel(0, 2_000);
    await expect(today).not.toBeInViewport({ ratio: 1 });
    await press("Today");
    await expect(today).toBeInViewport({ ratio: 1 });
  });

  test("a row pointed at tells what the view chose of it", async ({ page }) => {
    await signUpWithTable(page, "Peter Point");
    const tableId = tableIdOf(page);
    for (const [name, label, fieldType] of [
      ["opens", "Opens", "datetime"],
      ["closes", "Closes", "datetime"],
      ["phone", "Phone", "text"],
      ["room", "Room", "text"],
    ]) {
      await send(page, "catalog.addColumn", {
        tableId,
        name,
        label,
        fieldType,
      });
    }
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        {
          name: "Review",
          opens: at(1, 9),
          closes: at(1, 11),
          status: "Done",
          phone: "555-0100",
        },
      ],
    });
    await page.clock.setFixedTime(new Date(at(3, 11, 20)));
    await page.reload();
    await newView(page, "Calendar");
    await page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label: "Closes" });
    const tip = page.getByRole("tooltip");
    const event = page.getByRole("button", { name: "09:00 Review" });
    // From the keyboard as under a pointer; a field that holds nothing is
    // left out.
    await event.hover();
    await expect(tip).toContainText("1 Jul 2026, 09:00–11:00");
    await expect(tip).toContainText("Status: Done");
    await expect(tip).toContainText("Phone: 555-0100");
    await expect(tip).not.toContainText("Room");
    await page.mouse.move(0, 0);
    await expect(tip).toHaveCount(0);
    await page.getByRole("group", { name: /\b3 July 2026$/ }).focus();
    await page.keyboard.press("Shift+Tab");
    await expect(event).toBeFocused();
    await expect(event).toHaveAccessibleDescription(
      /1 Jul 2026.*Status: Done.*Phone: 555-0100/,
    );
    expect(await accessibilityViolations(page)).toEqual([]);

    // The fields are chosen by the view, which keeps them.
    await page.getByRole("button", { name: "Details" }).click();
    await page
      .getByRole("dialog")
      .getByRole("checkbox", { name: "Status" })
      .uncheck();
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(event).toBeVisible();
    // A mouse that has moved, as any does on its way to a row.
    await page.mouse.move(0, 0);
    await event.hover();
    await expect(tip).toContainText("Phone: 555-0100");
    await expect(tip).not.toContainText("Status");

    // On a timeline too, under the hours of its bar.
    await newView(page, "Timeline");
    await page
      .getByRole("combobox", { name: "End", exact: true })
      .selectOption({ label: "Closes" });
    await page.getByRole("button", { name: "Review" }).last().hover();
    await expect(tip).toContainText("1 Jul 2026, 09:00–11:00");
    await expect(tip).toContainText("Status: Done");
    await expect(tip).toContainText("Phone: 555-0100");
  });

  test("weekends are left out, and what they hold is counted", async ({
    page,
    browser,
  }) => {
    await signUpWithTable(page, "Wendy Weekend");
    const tableId = tableIdOf(page);
    await opensAndCloses(page, tableId, { fieldType: "date" });
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Fair", opens: "2026-07-10", closes: "2026-07-13" },
        { name: "Match", opens: "2026-07-11" },
        { name: "Review", opens: "2026-07-14" },
        { name: "Camp", opens: "2026-07-16", closes: "2026-07-18" },
      ],
    });
    // A Sunday.
    await calendarAt(page, at(12, 11));
    await endBy(page, "Closes");
    const days = page.getByRole("group", { name: / 2026$/ });
    const day = (number: number, of: Page = page) =>
      of.getByRole("group", {
        name: new RegExp(`\\b${String(number)} July 2026$`),
      });
    await expect(days).toHaveCount(42);
    await expect(
      day(11).getByRole("button", { name: "Match", exact: true }),
    ).toBeVisible();
    const hide = page.getByRole("checkbox", { name: "Hide weekends" });
    await hide.check();
    await expect(days).toHaveCount(30);
    await expect(page.getByText("Sat", { exact: true })).toHaveCount(0);
    // Four days, of which two are drawn.
    await expect(
      day(10).getByRole("button", { name: "Fair, day 1 of 4" }),
    ).toBeVisible();
    await expect(
      day(13).getByRole("button", { name: "Fair, day 4 of 4" }),
    ).toBeVisible();
    // One that ends on the Saturday is dragged by its Friday, where it stays
    // until it is let go on another day.
    const camp = (number: number, part: string) =>
      day(number).getByRole("button", { name: `Camp, day ${part}` });
    const stretch = async (from: number, to: number) => {
      const edge = await day(from).locator("[data-stretch]").boundingBox();
      const box = await day(to).boundingBox();
      if (!edge || !box) throw new Error("no edge");
      await page.mouse.move(edge.x + 2, edge.y + 5);
      await page.mouse.down();
      await page.mouse.move(box.x + 40, box.y + 40, { steps: 8 });
    };
    await stretch(17, 17);
    await expect(camp(17, "2 of 3")).toBeVisible();
    await page.mouse.up();
    await expect(camp(17, "2 of 3")).toBeVisible();
    await stretch(17, 20);
    await page.mouse.up();
    await expect(camp(20, "5 of 5")).toBeVisible();
    // The keyboard enters on the Monday, and goes by weeks of five days.
    await expect(day(13)).toHaveAttribute("tabindex", "0");
    await day(13).focus();
    await page.keyboard.press("ArrowDown");
    await expect(day(20)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(day(17)).toBeFocused();
    expect(await accessibilityViolations(page)).toEqual([]);

    // By the week too, not by the day; kept with the view, and its link.
    const scale = page.getByRole("combobox", { name: "Scale" });
    await scale.selectOption("week");
    await expect(days).toHaveCount(5);
    await scale.selectOption("day");
    await expect(hide).toHaveCount(0);
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(day(12)).toBeVisible();
    // A row added this Sunday is on the Monday, where it is seen.
    await scale.selectOption("month");
    await page.getByRole("button", { name: "Add a row" }).first().click();
    await expect(day(13).getByRole("button")).toHaveCount(2);
    await page.reload();
    await expect(days).toHaveCount(30);
    const onWeekends = (rows: string, of: Page = page) =>
      of.getByRole("button", { name: rows, exact: true });
    await expect(onWeekends("1 row on a hidden weekend")).toBeVisible();
    // Past the rows it reads, a calendar counts those of its weekends as its
    // table does, and so does its link.
    for (const crowd of [
      Array.from({ length: 500 }, () => ({ opens: "2026-07-01" })),
      Array.from({ length: 500 }, () => ({ opens: "2026-07-02" })),
      Array.from({ length: 3 }, () => ({ opens: "2026-07-18" })),
    ]) {
      await send(page, "rows.insertMany", { tableId, rows: crowd });
    }
    await expect(onWeekends("4 rows on hidden weekends")).toBeVisible();
    const made = await page.request.post("/trpc/catalog.createShare", {
      data: { viewId: new URL(page.url()).pathname.split("/").at(-1) },
    });
    expect(made.ok(), await made.text()).toBe(true);
    const { token } = (
      (await made.json()) as { result: { data: { token: string } } }
    ).result.data;
    const own = await browser.newContext({
      timezoneId: "Europe/Paris",
      extraHTTPHeaders: { "x-forwarded-for": "198.51.100.190" },
    });
    const visitor = await own.newPage();
    await visitor.clock.setFixedTime(new Date(at(12, 11)));
    await visitor.goto(`/s/${token}`);
    const theirs = visitor.getByRole("group", { name: / 2026$/ });
    await expect(theirs).toHaveCount(30);
    await onWeekends("4 rows on hidden weekends", visitor).click();
    await expect(theirs).toHaveCount(42);
    await expect(
      day(11, visitor).getByRole("button", { name: "Match", exact: true }),
    ).toBeVisible();
    await own.close();
    await page.keyboard.press("Escape");
    await onWeekends("4 rows on hidden weekends").click();
    await expect(hide).not.toBeChecked();
    await expect(days).toHaveCount(42);
  });

  test("lists a week's rows whole for a field of days", async ({ page }) => {
    await signUpWithTable(page, "Dora Days");
    const tableId = tableIdOf(page);
    await send(page, "catalog.addColumn", {
      tableId,
      name: "due",
      label: "Due",
      fieldType: "date",
    });
    await send(page, "rows.insertMany", {
      tableId,
      rows: Array.from({ length: 9 }, (_, index) => ({
        name: `Task ${String(index + 1)}`,
        due: "2026-07-01",
      })),
    });
    await calendarAt(page, at(3, 11));
    await page.getByRole("combobox", { name: "Scale" }).selectOption("week");
    const day = (name: string) =>
      page.getByRole("group", { name: new RegExp(`\\b${name} 2026$`) });
    // A month's day names six of them, and counts the others.
    await expect(
      day("1 July").getByRole("button", { name: /^Task/ }),
    ).toHaveCount(9);
    // Without a date to end on, none has an edge to drag.
    await expect(page.locator("[data-stretch]")).toHaveCount(0);
    await carry(
      page,
      day("1 July").getByRole("button", { name: "Task 9" }),
      day("30 June"),
      { x: 40, y: 200 },
    );
    await expect(
      day("30 June").getByRole("button", { name: "Task 9" }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // Left open overnight, it is seen again on the new day.
    await expect(day("3 July")).toHaveAttribute("aria-current", "date");
    await page.clock.setFixedTime(new Date(at(4, 8)));
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(day("4 July")).toHaveAttribute("aria-current", "date");
    await expect(day("3 July")).not.toHaveAttribute("aria-current");
  });
});

test("a view's figures are of the rows it shows, column by column on a kanban", async ({
  page,
}) => {
  await signUpWithTable(page, "Sigma Counter");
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
      { name: "Alpha", status: "To do", amount: "10.5" },
      { name: "Bravo", status: "To do", amount: "20" },
      { name: "Charlie", status: "Done", amount: "1000" },
      { name: "Delta", status: "Done" },
    ],
  });
  await page.reload();
  const grid = page.getByRole("grid");
  await grid.getByRole("button", { name: "Summary of Amount" }).click();
  await page.getByRole("menuitem", { name: "Sum", exact: true }).click();
  const sum = grid.getByRole("button", { name: /^Sum(?!mary)/ });
  await expect(sum).toContainText("1,030.5");
  // A filter that is not stored, as one of a reader who may not change the
  // view never is: the figure is of the rows on the screen all the same.
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("button", { name: "Set it for me alone" }).click();
  await page.getByRole("button", { name: "Add a condition" }).click();
  await page
    .getByRole("combobox", { name: "Field" })
    .selectOption({ label: "Amount" });
  await page.getByLabel("Operator").selectOption({ label: "<" });
  await page.getByLabel("Value").fill("100");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(sum).toContainText("30.5");
  await expect(sum).not.toContainText("1,030.5");
  await page.reload();

  await newView(page, "Kanban");
  const column = (name: string) =>
    page.getByRole("region", { name, exact: true });
  await expect(column("To do").getByText("Alpha")).toBeVisible();
  await page.getByRole("button", { name: "Figures", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("combobox", { name: "Amount" })
    .selectOption({ label: "Sum" });
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  // Under the column's name, before its cards' own fields.
  const figure = (name: string) => column(name).getByRole("definition").first();
  await expect(column("To do").getByText("Amount · Sum")).toBeVisible();
  await expect(figure("To do")).toHaveText("30.5");
  await expect(figure("Done")).toHaveText("1,000");
  await expect(figure("In progress")).toHaveText("—");
  // A card that changes column takes its amount with it.
  await carry(page, column("To do").getByText("Bravo"), column("In progress"), {
    x: 40,
    y: 80,
  });
  await expect(figure("In progress")).toHaveText("20");
  await expect(figure("To do")).toHaveText("10.5");
  // Kept with the view.
  await page.reload();
  await expect(figure("In progress")).toHaveText("20");
});

test("a date and time is filtered by hours and minutes from now", async ({
  page,
}) => {
  await signUpWithTable(page, "Minute Watcher");
  const tableId = tableIdOf(page);
  for (const [name, fieldType] of [
    ["seen", "datetime"],
    ["due", "date"],
  ] as const) {
    await send(page, "catalog.addColumn", {
      tableId,
      name,
      label: name === "seen" ? "Seen" : "Due",
      fieldType,
    });
  }
  const at = (minutes: number) =>
    new Date(Date.now() + minutes * 60_000).toISOString();
  await send(page, "rows.insertMany", {
    tableId,
    rows: [
      { name: "Long ago", seen: at(-600) },
      { name: "Lately", seen: at(-20) },
      { name: "Soon", seen: at(20) },
      { name: "Never" },
    ],
  });
  await page.reload();
  const names = page.locator('[role="gridcell"][data-column="name"]');
  const shown = (...rows: string[]) => expect(names).toHaveText(rows);
  await shown("Long ago", "Lately", "Soon", "Never");

  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("button", { name: "Add a condition" }).click();
  const field = page.getByRole("combobox", { name: "Field" });
  const operator = page.getByLabel("Operator");
  const period = page.getByLabel("Period");
  const apply = page.getByRole("button", { name: "Apply", exact: true });
  await field.selectOption({ label: "Seen" });
  await operator.selectOption({ label: "is within" });
  await period.selectOption({ label: "the past N hours" });
  await expect(page.getByLabel("Hours")).toHaveValue("24");
  // No hour is no window: it is said, and nothing is applied.
  await page.getByLabel("Hours").fill("0");
  await expect(
    page.getByText("Write a whole number of hours, from 1 to 36,500."),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByLabel("Hours").fill("2");
  await apply.click();
  await shown("Lately");
  await expect(page.getByText("the past 2 hours")).toBeVisible();

  // What the view keeps opens again as it was left.
  await page.reload();
  await shown("Lately");
  await page.getByRole("button", { name: "1 filter" }).click();
  await expect(page.getByLabel("Hours")).toHaveValue("2");
  await period.selectOption({ label: "the next N minutes" });
  await expect(page.getByLabel("Minutes")).toHaveValue("30");
  await apply.click();
  await shown("Soon");

  await page.getByRole("button", { name: "1 filter" }).click();
  await operator.selectOption({ label: "is before" });
  await period.selectOption({ label: "now" });
  await apply.click();
  await shown("Long ago", "Lately");

  // A field of days has no clock to offer.
  await page.getByRole("button", { name: "1 filter" }).click();
  await field.selectOption({ label: "Due" });
  await operator.selectOption({ label: "is before" });
  await expect(period.getByRole("option", { name: "today" })).toHaveCount(1);
  await expect(period.getByRole("option", { name: "now" })).toHaveCount(0);
});

test("a calendar's address is cut only once it is confirmed", async ({
  page,
}) => {
  const { email } = await signUpWithTable(page, "Feed Keeper");
  await fourRows(page);
  await newView(page, "Calendar");
  await page.getByRole("button", { name: "Subscribe" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Subscribe to this calendar",
  });
  const address = dialog.getByLabel("Calendar address");
  // Read at 400 %, what it explains leaves its button in reach.
  const create = dialog.getByRole("button", { name: "Create the address" });
  await page.setViewportSize({ width: 320, height: 256 });
  await dialog.hover();
  await page.mouse.wheel(0, 2_000);
  await expect(create).toBeInViewport({ ratio: 1 });
  expect(await accessibilityViolations(page)).toEqual([]);
  await create.click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(address).toHaveValue(/^https:\/\//);
  const first = await address.inputValue();
  const says = async (of: string) =>
    (await (await page.request.get(of)).text()).replaceAll("\r\n ", "");
  expect(await says(first)).not.toMatch(/LOCATION|DESCRIPTION/);
  // What each event says besides its days and its name is its person's to
  // choose, and the address stays.
  await dialog
    .getByRole("combobox", { name: "Place" })
    .selectOption({ label: "Name" });
  await dialog.getByRole("checkbox", { name: "Status" }).check();
  await expect
    .poll(() => says(first))
    .toMatch(/LOCATION:.+\r\nDESCRIPTION:Status: /);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.reload();
  await page.getByRole("button", { name: "Subscribe" }).click();
  await expect(dialog.getByRole("checkbox", { name: "Status" })).toBeChecked();
  await expect(dialog.getByRole("combobox", { name: "Place" })).toHaveValue(
    "name",
  );
  await expect(address).toHaveCount(0);
  await dialog.getByRole("button", { name: "New address" }).click();
  const asking = page.getByRole("dialog", {
    name: "Replace this calendar address?",
  });
  expect(await accessibilityViolations(page)).toEqual([]);
  await asking.getByRole("button", { name: "Cancel" }).click();
  expect((await page.request.get(first)).status()).toBe(200);
  await dialog.getByRole("button", { name: "New address" }).click();
  await asking.getByRole("button", { name: "New address" }).click();
  await expect(asking).toBeHidden();
  await expect(address).not.toHaveValue(first);
  expect((await page.request.get(first)).status()).toBe(404);

  // Kept to reading, which takes no row out, this account is offered none.
  const control = new pg.Client({ connectionString: journeysDatabaseUrl() });
  await control.connect();
  try {
    await control.query("begin");
    await control.query(
      "select set_config('tableurdb.user_id', id::text, true) from users where email = $1",
      [email],
    );
    const keeper = await control.query<{ id: string }>(
      "insert into users (email, display_name) values ($1, 'Feed owner') returning id",
      [`owner-of-${email}`],
    );
    const given = await control.query<{ id: string }>(
      "update attributions set user_id = $1 where scope = 'base' and user_id = (select id from users where email = $2) returning scope_id as id",
      [keeper.rows[0]?.id, email],
    );
    for (const { id } of given.rows) {
      await control.query(
        "insert into attributions (user_id, role, scope, scope_id) select id, 'reader', 'base', $2 from users where email = $1",
        [email, id],
      );
    }
    await control.query("commit");
  } finally {
    await control.end();
  }
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Scale" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Subscribe" })).toHaveCount(0);
});

test.describe("a calendar of hours, and a list of many tables", () => {
  test("a day reads in its order, the months go by from the keyboard, and the open table is in view", async ({
    page,
  }) => {
    await signUpWithTable(page, "Hour Reader");
    const tableId = tableIdOf(page);
    await send(page, "catalog.addColumn", {
      tableId,
      name: "starts",
      label: "Starts",
      fieldType: "datetime",
    });
    // Written out of order, as an agenda fills.
    const at = (hour: number) =>
      new Date(
        `${dayOfThisMonth(16)}T${String(hour).padStart(2, "0")}:30:00`,
      ).toISOString();
    await send(page, "rows.insertMany", {
      tableId,
      rows: [
        { name: "Closing", starts: at(17) },
        { name: "Lunch", starts: at(12) },
        { name: "Opening", starts: at(9) },
      ],
    });
    await expect(page.getByRole("gridcell", { name: "Lunch" })).toBeVisible();
    await newView(page, "Calendar");
    const month = new Intl.DateTimeFormat("en-GB", {
      month: "long",
      year: "numeric",
    }).format(new Date());
    const events = page
      .getByRole("group", { name: new RegExp(`\\b16 ${month}$`) })
      .getByRole("button");
    await expect(events).toHaveText([
      /^0?9:30.*Opening$/,
      /^12:30.*Lunch$/,
      /^(17:30|5:30).*Closing$/,
    ]);
    expect(await accessibilityViolations(page)).toEqual([]);
    // A fuller day counts what it does not draw, and lists it with its hours.
    await send(page, "rows.insertMany", {
      tableId,
      rows: [10, 11, 13, 14, 15].map((hour) => ({
        name: `Visit ${String(hour)}`,
        starts: at(hour),
      })),
    });
    await page.getByRole("button", { name: /^\+2 rows on / }).click();
    await expect(page.getByRole("dialog").getByRole("listitem")).toHaveText([
      /^0?9:30.*Opening$/,
      /^10:30.*Visit 10$/,
      /^11:30.*Visit 11$/,
      /^12:30.*Lunch$/,
      /^(13|1):30.*Visit 13$/,
      /^(14|2):30.*Visit 14$/,
      /^(15|3):30.*Visit 15$/,
      /^(17|5):30.*Closing$/,
    ]);
    await page.keyboard.press("Escape");

    // The button pressed stays under the finger while the month is read:
    // pressed twice, it goes two months on.
    await page.route("**/trpc/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.continue();
    });
    const next = page.getByRole("button", { name: "Next month" });
    await next.focus();
    await page.keyboard.press("Enter");
    await expect(next).toBeFocused();
    await page.keyboard.press("Enter");
    const now = new Date();
    const later = new Intl.DateTimeFormat("en-GB", {
      month: "long",
      year: "numeric",
    }).format(new Date(now.getFullYear(), now.getMonth() + 2, 1));
    await expect(page.getByText(later, { exact: true })).toBeVisible();
    await expect(next).toBeFocused();
    await page.unrouteAll({ behavior: "wait" });
    // Gone elsewhere and back, the calendar is on the same month.
    await page.getByRole("link", { name: "TableurDB" }).first().click();
    await expect(next).toHaveCount(0);
    await page.goBack();
    await expect(page.getByText(later, { exact: true })).toBeVisible();

    // A table opened by its address, far down the list, is shown in it.
    const baseId = /\/b\/([^/]+)\//.exec(page.url())?.[1] ?? "";
    for (let number = 1; number <= 40; number += 1) {
      await send(page, "catalog.createTable", {
        baseId,
        name: `sheet_${String(number)}`,
        columns: [{ name: "name", label: "Name", fieldType: "text" }],
      });
    }
    const calendar = page.url().slice(-36);
    const bases = page.getByRole("navigation", { name: "Bases" });
    const last = bases.getByRole("link", { name: "sheet_40", exact: true });
    await last.click();
    // It opens on a view of its own, not on the one it was opened from.
    await expect(page).not.toHaveURL(new RegExp(tableId));
    await expect(page).toHaveURL(/\/t\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/);
    await expect(page).not.toHaveURL(new RegExp(`${calendar}$`));
    await page.reload();
    await expect(last).toBeInViewport({ ratio: 1 });
    // A line already in view is left where it is.
    const above = bases.getByRole("link", { name: "sheet_39", exact: true });
    const before = await above.boundingBox();
    await above.click();
    await expect(above).toHaveAttribute("aria-current", "page");
    expect((await above.boundingBox())?.y).toBe(before?.y);
  });
});

// Who else is on the table, each by their letters; past the sixth they are
// counted, and named together.
test("the header counts the people it has no room to name", async ({
  page,
}) => {
  await signUpWithTable(page, "Crowd Watcher");
  // What the server would say of eight other people's tabs.
  const others = ["Ada", "Bob", "Cid", "Dee", "Eve", "Fay", "Gus", "Hal"];
  const come: Array<(name: string) => void> = [];
  await page.routeWebSocket(/\/ws$/, (route) => {
    const server = route.connectToServer();
    route.onMessage((message) => {
      const { type, channel } = JSON.parse(String(message)) as {
        type: string;
        channel?: string;
      };
      if (type === "presence") {
        come.push((name) =>
          route.send(
            JSON.stringify({
              type: "presence",
              channel,
              tab: `tab-${name}`,
              userId: `user-${name}`,
              name,
            }),
          ),
        );
      }
      server.send(message);
    });
  });
  await page.reload();
  const here = page.getByRole("group", { name: "People here" });
  await expect.poll(() => come.length).toBeGreaterThan(0);
  const arrive = (names: string[]) => {
    for (const name of names) come.at(-1)?.(name);
  };
  // Whoever comes is told at once who was there: once for all who come at
  // once, and not again for those already heard of.
  const answered = async (names: string[]) => {
    const before = come.length;
    arrive(names);
    await expect.poll(() => come.length, { timeout: 5_000 }).toBe(before + 1);
  };
  await answered(others.slice(0, 6));
  await expect(here.getByRole("button")).toHaveCount(6);
  await answered([...others.slice(6), "Ada"]);
  const more = here.getByRole("button", { name: "+2 Gus and Hal" });
  await expect(more).toHaveText("+2");
  await expect(here.getByRole("button")).toHaveCount(7);
  await more.focus();
  await expect(page.getByRole("tooltip")).toHaveText("Gus and Hal");
  expect(await accessibilityViolations(page)).toEqual([]);
});
