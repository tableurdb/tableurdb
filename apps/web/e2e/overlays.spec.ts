import type { Locator } from "@playwright/test";
import { expect, test } from "./journey";
import {
  accessibilityViolations,
  allSent,
  readIn,
  signUpWithTable,
  watchPolicy,
} from "./setup.ts";

// Menus, popovers, and dialogs by keyboard (ADR 0012): each opens with its
// role, moves focus into itself, and closes with Escape.
test("menus, submenus, a context menu, and a popover work from the keyboard", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Menu User");

  // A page has one main part, and the keyboard's first stop leads to it,
  // past the navigation.
  await page.reload();
  await expect(page.getByRole("grid")).toBeVisible();
  const main = page.getByRole("main");
  await expect(main).toHaveCount(1);
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to the content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(main).toBeFocused();
  await page.keyboard.press("Tab");
  expect(
    await main.evaluate(
      (element) =>
        element !== document.activeElement &&
        element.contains(document.activeElement),
    ),
  ).toBe(true);

  // Under the pointer, a base's line shows its small buttons (pin it,
  // its menu): each is a target of 24 pixels.
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Lab", exact: true })
    .hover();
  await expect(page.getByRole("button", { name: "Pin Lab" })).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  await page.getByRole("button", { name: "Menu User" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.getByRole("menuitem", { name: "Theme" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("menuitem", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("menu")).toBeHidden();

  await page.getByRole("button", { name: "New view" }).click();
  await expect(page.getByRole("menuitem", { name: "Kanban" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  // The keyboard is back on the button, which shows it: a ring is drawn.
  await expect(page.getByRole("button", { name: "New view" })).toBeFocused();
  await expect(page.getByRole("button", { name: "New view" })).toHaveCSS(
    "outline-style",
    "solid",
  );
  // So does the button that closes a dialog.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Go to…" });
  await expect(palette.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(palette.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(palette.getByRole("button", { name: "Close" })).toHaveCSS(
    "outline-style",
    "solid",
  );
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();

  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await page
    .locator('[role="gridcell"][data-column="name"]')
    .first()
    .click({ button: "right" });
  const actions = page.getByRole("menu", { name: "Actions" });
  await expect(actions).toBeVisible();
  await expect(actions.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(actions).toBeHidden();

  await page
    .getByRole("button", { name: /Filter/ })
    .first()
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();

  // French catalog loads; the chrome follows; the choice survives reload.
  await page.getByRole("button", { name: "Menu User" }).click();
  await page.getByRole("menuitem", { name: "Language" }).focus();
  await page.keyboard.press("ArrowRight");
  const kept = page.waitForResponse(/auth\.setLanguage/u);
  await page.getByRole("menuitem", { name: "Français" }).click();
  await expect(
    page.getByRole("button", { name: "Ajouter une ligne", exact: true }),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  expect((await kept).status()).toBe(200);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Ajouter une ligne", exact: true }),
  ).toBeVisible();
  // It is the account's: another browser, whose own language is English,
  // opens the same page in French, and does not make the account English.
  const elsewhere = await browser.newContext({
    locale: "en-US",
    storageState: { cookies: await page.context().cookies(), origins: [] },
  });
  const there = await elsewhere.newPage();
  await there.goto(page.url());
  await expect(there.locator("html")).toHaveAttribute("lang", "fr");
  await expect(
    there.getByRole("button", { name: "Ajouter une ligne", exact: true }),
  ).toBeVisible();
  await elsewhere.close();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");

  // So does each other language, whose catalog is asked when it is chosen.
  const addRow = {
    de: "Zeile hinzufügen",
    es: "Añadir una fila",
    pt: "Adicionar uma linha",
  };
  for (const [language, name] of Object.entries(addRow)) {
    await readIn(page, language);
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
    expect(await accessibilityViolations(page), language).toEqual([]);
  }

  // Two chosen quickly, the first answered last: the account keeps the last
  // chosen, and the page never goes back to the first.
  let asked = 0;
  let answered = 0;
  await page.route("**/trpc/auth.setLanguage*", async (route) => {
    asked += 1;
    if (asked === 1) await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.fulfill({ response: await route.fetch() });
    answered += 1;
  });
  const choose = async (language: string) => {
    await page.getByRole("button", { name: "Menu User" }).click();
    await page
      .getByRole("menuitem", { name: /^(Idioma|Langue|Sprache)$/ })
      .focus();
    await page.keyboard.press("ArrowRight");
    await page.getByRole("menuitem", { name: language, exact: true }).click();
  };
  await choose("Français");
  await expect(page.locator("html")).toHaveAttribute("lang", "fr");
  await choose("Deutsch");
  await expect(page.locator("html")).toHaveAttribute("lang", "de");
  const seen = await page.evaluateHandle(() => {
    const languages: string[] = [];
    new MutationObserver(() => {
      languages.push(document.documentElement.lang);
    }).observe(document.documentElement, { attributeFilter: ["lang"] });
    return languages;
  });
  await expect.poll(() => answered, { timeout: 10_000 }).toBe(2);
  await expect.poll(() => allSent(page)).toBe(true);
  expect(await seen.jsonValue()).toEqual([]);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");

  expect(blocked).toEqual([]);
});

// What was typed in a dialog is not lost to a stray key or click: a click
// beside it does nothing, Escape asks, and one with nothing typed closes.
test("a dialog left with text in it asks before it loses it", async ({
  page,
}) => {
  await signUpWithTable(page, "Careful User");
  const dialog = page.getByRole("dialog", { name: "New field" });
  const question = page.getByRole("alertdialog", {
    name: "Discard your changes?",
  });
  const open = () =>
    page.getByRole("button", { name: "Add a field", exact: true }).click();

  await open();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await open();
  const name = dialog.getByLabel("Field name");
  await name.fill("Margin");
  await page.mouse.click(4, 4);
  await expect(dialog).toBeVisible();
  await expect(question).toBeHidden();
  // Escape asks, and once more keeps the text.
  await page.keyboard.press("Escape");
  await expect(question).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(name).toHaveValue("Margin");
  // Taken back, there is nothing to ask.
  await name.fill("");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await open();
  await name.fill("Margin");
  await dialog.getByRole("button", { name: "Close" }).click();
  await question.getByRole("button", { name: "Discard" }).click();
  await expect(question).toBeHidden();
  await expect(dialog).toBeHidden();
  await open();
  await expect(name).toHaveValue("");
  await page.keyboard.press("Escape");

  // A search holds nothing to lose.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Go to…" });
  await palette.getByRole("combobox").fill("Careful");
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
});

// A formula is written in an editor of its own, and a rule or a chart is made
// of lists: none of it shows in a text field, and all of it is work.
test("a dialog left with a formula or rules in it asks before it loses them", async ({
  page,
}) => {
  await signUpWithTable(page, "Careful Maker");
  const tableId = /\/t\/([^/]+)/.exec(new URL(page.url()).pathname)?.[1] ?? "";
  const added = await page.request.post("/trpc/catalog.addColumn", {
    data: {
      tableId,
      name: "twice",
      label: "Twice",
      fieldType: "formula",
      formulaSource: "LEN({Name}) * 2",
    },
  });
  expect(added.ok()).toBe(true);
  await page.reload();
  const question = page.getByRole("alertdialog", {
    name: "Discard your changes?",
  });
  /** Left as it opened, it closes; changed by `change`, it is kept. */
  const kept = async (
    dialog: Locator,
    open: () => Promise<void>,
    change: () => Promise<void>,
  ) => {
    await open();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await open();
    await change();
    await page.mouse.click(4, 4);
    await expect(dialog).toBeVisible();
    await expect(question).toBeHidden();
    await dialog.getByRole("button", { name: "Close" }).click();
    await question.getByRole("button", { name: "Discard" }).click();
    await expect(question).toBeHidden();
    await expect(dialog).toBeHidden();
  };

  const field = page.getByRole("dialog", { name: "Edit field" });
  const formula = field.getByRole("textbox", { name: "Formula" });
  await kept(
    field,
    async () => {
      await page.getByRole("button", { name: "Twice field menu" }).click();
      await page.getByRole("menuitem", { name: "Edit field" }).click();
      await expect(formula).toHaveText("LEN({Name}) * 2");
    },
    async () => {
      await formula.click();
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.type(" + 1000");
      await expect(formula).toHaveText("LEN({Name}) * 2 + 1000");
    },
  );

  const rules = page.getByRole("dialog", { name: "Colour rules" });
  await kept(
    rules,
    async () => {
      await page.getByRole("button", { name: "Colour", exact: true }).click();
      await page.getByRole("menuitem", { name: "Edit colour rules" }).click();
    },
    () => rules.getByRole("button", { name: "Add a colour rule" }).click(),
  );
});

// A page read at 400 % is a window of 320 by 256 (WCAG 1.4.10): nothing a
// person uses lies past its edge, and the rows have more than what is left
// under the bars.
test("a page read at 400 % keeps its tools and its rows", async ({ page }) => {
  await signUpWithTable(page, "Zoom User");
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId: /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
      rows: [
        { name: "First", status: "To do" },
        { name: "Second", status: "To do" },
      ],
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  for (const type of ["Gallery", "List", "Kanban"]) {
    await page.getByRole("button", { name: "New view" }).click();
    await page.getByRole("menuitem", { name: type }).click();
    const naming = page.getByRole("dialog", { name: "New view" });
    await naming.getByRole("button", { name: "Create" }).click();
    await expect(naming).toBeHidden();
  }
  await page.setViewportSize({ width: 320, height: 256 });
  const views = page.getByRole("navigation", { name: "Views" });
  const outside = () =>
    page.evaluate(() => {
      // What scrolls sideways shows its ends by itself.
      const scrolled = (element: Element) =>
        element.closest("nav, [class*=overflow-x-auto]") !== null;
      return [...document.querySelectorAll("button, a, input, select")]
        .filter((element) => {
          const { left, right, width } = element.getBoundingClientRect();
          return (
            width > 1 &&
            (left < 0 || right > innerWidth) &&
            element.checkVisibility({ visibilityProperty: true }) &&
            !element.closest("[inert]") &&
            !scrolled(element)
          );
        })
        .map(
          (element) => element.getAttribute("aria-label") ?? element.outerHTML,
        );
    });

  for (const type of ["Gallery", "List", "Kanban"]) {
    await views.getByRole("link", { name: type }).click();
    // The open view is marked where it is seen, wherever the bar began.
    const open = views.getByRole("link", { name: type });
    await expect(open).toHaveAttribute("aria-current", "page");
    await expect(open).toBeInViewport();
    await expect.poll(outside).toEqual([]);
    // The last row comes into the window whole; a list's is a branch of a tree.
    const last = page
      .getByRole(type === "List" ? "treeitem" : "button", { name: /^Second/ })
      .first();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Rules" }).scrollIntoViewIfNeeded();
  }
  // A menu opened from the bar's end leaves the page where it was.
  await page.getByRole("button", { name: "Rules" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await outside()).toEqual([]);
  expect(await accessibilityViolations(page)).toEqual([]);
});

// Windows' contrast themes put one background everywhere, draw the borders
// meant to be transparent, and no shadow: what is chosen is still seen.
test("a contrast theme shows what is chosen", async ({ page }) => {
  await signUpWithTable(page, "Contrast User");
  await page.emulateMedia({ forcedColors: "active" });
  test.skip(
    !(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)),
    "This browser does not imitate a contrast theme.",
  );
  const styles = (of: Locator, property: string) =>
    of.evaluateAll(
      (elements, name) =>
        elements.map((element) =>
          getComputedStyle(element).getPropertyValue(name),
        ),
      property,
    );

  await page.getByRole("button", { name: "New view" }).click();
  const types = page.getByRole("menu").getByRole("menuitem");
  await expect(types.first()).toBeVisible();
  await page.keyboard.press("ArrowDown");
  const at = types.and(page.locator(":focus"));
  await expect(at).toHaveCount(1);
  // The entry the keyboard is on has a fill of its own, and text to match.
  const [marked] = await styles(at, "background-color");
  const fills = await styles(types, "background-color");
  expect(fills.filter((fill) => fill === marked)).toHaveLength(1);
  expect(await styles(at, "color")).not.toEqual([marked]);
  await page.getByRole("menuitem", { name: "Kanban" }).click();
  const naming = page.getByRole("dialog", { name: "New view" });
  await naming.getByRole("button", { name: "Create" }).click();
  await expect(naming).toBeHidden();

  // Two views: the open one alone is underlined.
  const views = page.getByRole("navigation", { name: "Views" });
  await expect(views.getByRole("link")).toHaveCount(2);
  await expect(views.getByRole("link", { name: "Kanban" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const lines = await styles(
    views.locator("div").filter({ has: page.getByRole("link") }),
    "border-bottom-color",
  );
  expect(new Set(lines).size).toBe(2);

  // The navigation fills the table one is in, as the menu its entry.
  const entries = page
    .getByRole("navigation", { name: "Bases" })
    .locator("div:has(> a)");
  const filled = await styles(entries, "background-color");
  expect(filled.filter((fill) => fill === marked)).toHaveLength(1);
});

// A phone, or a narrow window: the navigation folds away, opens over the
// page from its button, and closes with Escape, giving the page back.
test.describe("a narrow screen", () => {
  test("the navigation folds away on a narrow screen", async ({ page }) => {
    await signUpWithTable(page, "Narrow User", { gridTips: true });
    const navigation = page.locator("aside");
    await expect(navigation).toBeInViewport();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(navigation).not.toBeInViewport();
    // A phone has no room for a grid's columns: its rows are cards.
    const cards = page.getByRole("list", { name: "Rows" });
    await expect(cards).toBeVisible();
    await expect(page.getByRole("grid")).toHaveCount(0);

    // The grid's toolbar keeps one line, within the screen: the view's
    // settings fold behind one button, the filter and the search stay.
    const settings = page.getByRole("button", { name: "View settings" });
    await expect(settings).toHaveAttribute("aria-expanded", "false");
    const sort = page.getByRole("button", { name: "Sort", exact: true });
    await expect(sort).toHaveCount(0);
    const middle = async (name: string) => {
      const box = await page
        .getByRole("button", { name, exact: true })
        .boundingBox();
      return box
        ? { y: box.y + box.height / 2, right: box.x + box.width }
        : null;
    };
    const first = await middle("Add a row and open it");
    const last = await middle("Rules");
    expect(last?.y).toBeCloseTo(first?.y ?? 0, 0);
    expect(last?.right).toBeLessThanOrEqual(390);
    await settings.click();
    await expect(settings).toHaveAttribute("aria-expanded", "true");
    await sort.click();
    const addSort = page.getByRole("button", { name: "Add a sort" });
    await expect(addSort).toBeVisible();
    // A popover is no wider than the screen: the sort's took 384 pixels.
    const sortPopover = page
      .getByRole("dialog")
      .filter({ has: addSort })
      .locator("..");
    expect(
      await sortPopover.evaluate(
        (popover) => popover.getBoundingClientRect().right,
      ),
    ).toBeLessThanOrEqual(390);
    await page.keyboard.press("Escape");
    expect(await accessibilityViolations(page)).toEqual([]);
    // Nor a header to its columns: a field's settings open from the list
    // of fields.
    await page.getByRole("button", { name: "Fields", exact: true }).click();
    await page
      .getByRole("button", { name: /^Edit the field / })
      .first()
      .click();
    const fieldSettings = page.getByRole("dialog", { name: "Edit field" });
    await expect(fieldSettings).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(fieldSettings).toBeHidden();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(390);

    // In the other languages, whose words are longer, the bar still keeps
    // within the screen: the filter shows its funnel alone there, named all
    // the same.
    const longer = {
      fr: ["Règles", "Filtrer"],
      de: ["Regeln", "Filter"],
      es: ["Reglas", "Filtrar"],
      pt: ["Regras", "Filtrar"],
    };
    for (const [language, names] of Object.entries(longer)) {
      await readIn(page, language);
      for (const name of names) {
        await expect(
          page.getByRole("button", { name, exact: true }),
          language,
        ).toBeInViewport({ ratio: 1 });
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        language,
      ).toBeLessThanOrEqual(390);
    }
    await readIn(page, "en");
    await expect(cards).toBeVisible();

    // A row opens over the whole page, which waits under it until Escape.
    await page.getByRole("button", { name: "Add a row and open it" }).click();
    const row = page.getByRole("dialog", { name: "Row details" });
    await expect(row).toBeInViewport();
    expect(
      await cards.evaluate((list) => list.closest("[inert]") !== null),
    ).toBe(true);
    for (let step = 0; step < 3; step += 1) {
      await page.keyboard.press("Shift+Tab");
      expect(
        await row.evaluate((dialog) => dialog.contains(document.activeElement)),
      ).toBe(true);
    }
    expect(await accessibilityViolations(page)).toEqual([]);
    await row.getByRole("button", { name: "Close", exact: true }).click();
    await expect(row).toHaveCount(0);

    // A first visit's tip names the gesture a phone has: no keys there.
    const tip = page.getByRole("region", {
      name: "Tap a card to open the row.",
    });
    await expect(tip).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await tip.getByRole("button", { name: "Hide the tips" }).click();
    await expect(tip).toHaveCount(0);

    // The row is a card, which opens it; the last card adds one.
    const items = cards.getByRole("listitem");
    await expect(items).toHaveCount(2);
    await items.first().getByRole("button").first().click();
    await expect(row).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(row).toHaveCount(0);
    await cards.getByRole("button", { name: "Add a row", exact: true }).click();
    await expect(row).toBeInViewport();
    await row.getByRole("button", { name: "Close", exact: true }).click();
    await expect(items).toHaveCount(3);
    expect(await accessibilityViolations(page)).toEqual([]);

    // A long name goes on to a second line before it is cut: on one line
    // a phone's card kept its first thirty letters or so.
    const long = "A request whose name is long enough to need two lines";
    const put = await page.request.post("/trpc/rows.insertMany", {
      data: {
        tableId: /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1],
        rows: [{ name: long }],
      },
    });
    expect(put.ok(), await put.text()).toBe(true);
    await page.reload();
    const named = cards.getByRole("button", { name: long, exact: true });
    await expect(named).toBeVisible();
    expect(
      await named.evaluate(
        (button) =>
          button.getBoundingClientRect().height /
          Number.parseFloat(getComputedStyle(button).lineHeight),
      ),
    ).toBeGreaterThan(1.5);

    // Its panel: the pencil a finger has no hover for stands beside the
    // name, not over its last letters, and the editor that takes the name's
    // place leaves none of its lines out below.
    await named.click();
    const heading = row.getByRole("heading", { name: long });
    const pencil = row.getByRole("button", { name: /^Edit name$/i });
    const words = await heading.evaluate((title) => {
      const range = document.createRange();
      const text = document
        .createTreeWalker(title, NodeFilter.SHOW_TEXT)
        .nextNode();
      if (text) range.selectNodeContents(text);
      return Math.max(...[...range.getClientRects()].map((line) => line.right));
    });
    expect(words).toBeGreaterThan(200);
    expect((await pencil.boundingBox())?.x).toBeGreaterThanOrEqual(words);
    await pencil.click();
    await expect(row.getByRole("textbox").first()).toHaveValue(long);
    await expect(row.getByText(long, { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(heading).toBeVisible();
    await row.getByRole("button", { name: "Close", exact: true }).click();
    await expect(row).toHaveCount(0);

    // The bar's search takes its whole line while someone types in it: it
    // showed the first three letters.
    const search = page.getByLabel("Search this view");
    const widthOf = async () => (await search.boundingBox())?.width ?? 0;
    expect(await widthOf()).toBeLessThan(120);
    await search.click();
    await expect.poll(widthOf).toBeGreaterThan(300);
    // Three rows and the card that adds one, then the row found and it.
    await expect(items).toHaveCount(4);
    await search.fill("long enough to need");
    await expect(items).toHaveCount(2);
    expect(await accessibilityViolations(page)).toEqual([]);
    await search.fill("");
    await expect(items).toHaveCount(4);
    await search.blur();
    await expect.poll(widthOf).toBeLessThan(120);

    // A new row asked for first, and a form's fields, cover the screen.
    const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
    const made = await page.request.post("/trpc/catalog.createTable", {
      data: {
        baseId,
        name: "Requests",
        columns: [
          { name: "title", label: "Title", fieldType: "text", required: true },
          { name: "detail", label: "Detail", fieldType: "text" },
        ],
      },
    });
    expect(made.ok(), await made.text()).toBe(true);
    const tableId = (
      (await made.json()) as { result: { data: { id: string } } }
    ).result.data.id;
    const formView = await page.request.post("/trpc/catalog.createView", {
      data: { tableId, name: "Request form", viewType: "form" },
    });
    expect(formView.ok(), await formView.text()).toBe(true);
    const viewId = (
      (await formView.json()) as { result: { data: { id: string } } }
    ).result.data.id;
    // A field shown on the answer to a field deleted for good since: its
    // condition can no longer be met, so it stays hidden and says why.
    const held = await page.request.post("/trpc/catalog.updateView", {
      data: {
        viewId,
        patch: {
          form: {
            fields: [
              { column: "title" },
              {
                column: "detail",
                showIf: {
                  conjunction: "and",
                  conditions: [
                    { column: "tableurdb_removed", op: "is", value: "other" },
                  ],
                },
              },
            ],
          },
        },
      },
    });
    expect(held.ok(), await held.text()).toBe(true);
    const whole = { x: 0, y: 0, width: 390, height: 844 };
    await page.goto(`/b/${baseId}/t/${tableId}`);
    await cards.getByRole("button", { name: "Add a row", exact: true }).click();
    const newRow = page.getByRole("dialog", { name: "New row" });
    await expect(newRow.getByLabel("Title")).toBeVisible();
    expect(await newRow.boundingBox()).toEqual(whole);
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(newRow).toHaveCount(0);
    await page.goto(`/b/${baseId}/t/${tableId}/${viewId}`);
    await expect(
      page.getByRole("textbox", { name: "Title", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Detail", exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Form fields" }).click();
    const fields = page.getByRole("dialog", { name: "Form fields" });
    await expect(fields.getByLabel("Submit button label")).toBeVisible();
    await expect(
      fields.getByText(
        "Its condition reads a field that was deleted: it is hidden until its condition is set again.",
      ),
    ).toBeVisible();
    expect(await fields.boundingBox()).toEqual(whole);
    expect(await accessibilityViolations(page)).toEqual([]);
    // Each field is saved when it is left: nothing is lost by closing, but
    // what is still being typed.
    const button = fields.getByLabel("Submit button label");
    await button.fill("Send it");
    await button.press("Tab");
    await page.keyboard.press("Escape");
    await expect(fields).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Send it" })).toBeVisible();
    await page.getByRole("button", { name: "Form fields" }).click();
    await button.fill("Send it now");
    await page.keyboard.press("Escape");
    const question = page.getByRole("alertdialog", {
      name: "Discard your changes?",
    });
    await question.getByRole("button", { name: "Discard" }).click();
    await expect(fields).toHaveCount(0);

    const open = page.getByRole("button", { name: "Open the navigation" });
    await open.click();
    await expect(navigation).toBeInViewport();
    await expect(
      navigation.getByRole("link", { name: "TableurDB" }),
    ).toBeFocused();
    expect(await accessibilityViolations(page)).toEqual([]);

    await page.keyboard.press("Escape");
    await expect(navigation).not.toBeInViewport();
    await expect(open).toBeFocused();

    // Going to another page closes it too.
    await open.click();
    await navigation.getByRole("link", { name: "TableurDB" }).click();
    await expect(page.getByRole("heading", { name: /Hello/ })).toBeVisible();
    await expect(navigation).not.toBeInViewport();

    // A tablet held upright keeps its width for the page too; turned on
    // its side, it has room for both.
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(open).toBeVisible();
    await expect(navigation).not.toBeInViewport();
    expect((await page.locator("main").boundingBox())?.width).toBe(768);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(open).toHaveCount(0);
    await expect(navigation).toBeInViewport();
  });
});

// A script refused for the number of requests, or lost on the way: the app
// never draws. The page itself then says so and offers to reload, with
// no script to run: it stayed blank.
test.describe("what the keyboard reaches in a dialog", () => {
  test("a search that finds nothing, a help longer than the screen, and no eval asked", async ({
    page,
  }) => {
    // What the page's policy refuses, from its first script on.
    await page.addInitScript(() => {
      const seen: string[] = [];
      Object.assign(window, { policyFaults: seen });
      document.addEventListener("securitypolicyviolation", (event) => {
        seen.push(event.effectiveDirective);
      });
    });
    const policyFaults = () =>
      page.evaluate(
        () => (window as unknown as { policyFaults: string[] }).policyFaults,
      );
    await page.setViewportSize({ width: 1280, height: 1200 });
    await signUpWithTable(page, "Dialog User");
    await page.reload();
    await expect(page.getByRole("grid")).toBeVisible();
    expect(await policyFaults()).toEqual([]);
    // The policy itself still holds: a real eval is refused, and reported.
    // In a task of the page's own: what the test tool evaluates may eval.
    expect(
      await page.evaluate(
        () =>
          new Promise((done) => {
            setTimeout(() => {
              try {
                // What the policy must refuse is asked for by its name.
                // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
                new Function("return 1")();
                done("ran");
              } catch {
                done("refused");
              }
            });
          }),
      ),
    ).toBe("refused");
    await expect.poll(policyFaults).toContain("script-src");

    // A search with no result says so, and leaves no listbox without options.
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Go to…" });
    const search = palette.getByRole("combobox");
    await expect(search).toBeFocused();
    await expect(palette.getByRole("option").first()).toBeVisible();
    await search.fill("nothing goes by this name");
    await expect(palette.getByRole("status")).toContainText("No results");
    await expect(palette.getByRole("listbox")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    // With results again, the list has its options and its arrows.
    await search.fill("");
    await expect(palette.getByRole("status")).not.toContainText("No results");
    await expect(palette.getByRole("option").first()).toBeVisible();
    const chosen = palette.locator('[role="option"][aria-selected="true"]');
    const before = await chosen.textContent();
    await page.keyboard.press("ArrowDown");
    await expect(chosen).not.toHaveText(before ?? "");
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);

    // A help that fits adds no stop to the keyboard's way through it.
    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(help).toContainText("Fill down");
    await expect(help).toContainText("The field's menu");
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    await expect(help.getByRole("group")).toHaveCount(0);

    // On a phone it overflows: Tab reaches it, and the keys read it to its end.
    await page.setViewportSize({ width: 390, height: 640 });
    const area = help.getByRole("group", { name: "Keyboard shortcuts" });
    await expect(area).toHaveAttribute("tabindex", "0");
    await expect(async () => {
      await page.keyboard.press("Tab");
      await expect(area).toBeFocused({ timeout: 200 });
    }).toPass();
    await page.keyboard.press("End");
    await expect
      .poll(() =>
        area.evaluate(
          (element) =>
            element.scrollTop + element.clientHeight >=
            element.scrollHeight - 1,
        ),
      )
      .toBe(true);
    expect(await accessibilityViolations(page)).toEqual([]);
  });
});

test.describe("a page whose scripts do not arrive", () => {
  test("says it is late and offers to reload, in the reader's language", async ({
    page,
    browser,
  }) => {
    const late = page.getByText("TableurDB is taking a while to load");
    await page.route("**/assets/*.js", (route) => route.abort());
    await page.goto("/login");
    // Nothing at first: an app that draws in time shows no such word.
    await expect(late).toBeHidden();
    await expect(late).toBeVisible({ timeout: 15_000 });
    await expect(page.getByLabel("Email")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);

    // The link is the page's own address: it reloads with nothing to run.
    await page.unroute("**/assets/*.js");
    await page.getByRole("link", { name: "reload the page" }).click();
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(late).toHaveCount(0);

    // A browser that asks for French reads it in French.
    const french = await browser.newContext({
      ignoreHTTPSErrors: true,
      locale: "fr-FR",
    });
    const other = await french.newPage();
    await other.route("**/assets/*.js", (route) => route.abort());
    await other.goto("/login");
    await expect(
      other.getByText("TableurDB met du temps à se charger"),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      other.getByText("TableurDB is taking a while to load"),
    ).toBeHidden();
    await french.close();
  });
});
