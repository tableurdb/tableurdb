import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

/**
 * A list of five rows, one under another where they are parts of it. Every row
 * added by its title waits for the test to answer: the network is slow.
 */
async function openPlan(page: Page, person: string) {
  await signUpWithTable(page, person);
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "catalog.addRelation", {
    tableId,
    name: "parent",
    label: "Parent",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: ["House", "Roof", "Tiles", "Garden", "Fence"].map((name) => ({
        name,
      })),
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const [house, roof, tiles] = (
    (await added.json()) as { result: { data: { ids: string[] } } }
  ).result.data.ids;
  for (const [rowId, above] of [
    [roof, house],
    [tiles, roof],
  ]) {
    await send(page, "rows.setLinks", {
      tableId,
      rowId,
      column: "parent",
      targetIds: [above],
    });
  }
  await send(page, "catalog.createView", {
    tableId,
    name: "Plan",
    viewType: "list",
  });
  await page.reload();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  const tree = page.getByRole("tree", { name: "Rows" });
  const line = (name: string) =>
    tree.getByRole("treeitem", { name, exact: true });
  const under = (name: string) =>
    page.getByRole("button", { name: `Add a row under ${name}`, exact: true });
  const title = tree.getByRole("textbox", { name: "Name" });
  const panel = page.getByRole("complementary", { name: "Row details" });
  /** The lines as they are drawn, each after the dashes of its level. */
  const plan = () =>
    tree.getByRole("treeitem").evaluateAll((lines) =>
      lines
        .toSorted(
          (left, right) =>
            left.getBoundingClientRect().top -
            right.getBoundingClientRect().top,
        )
        .map((item) => {
          const level = Number(item.getAttribute("aria-level"));
          const field = item.querySelector("input");
          const said = field
            ? `[${field.value}]`
            : (item.querySelector(".truncate") ?? item).textContent;
          return "-".repeat(level - 1) + said;
        }),
    );
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "Garden", "Fence"]);

  const waiting: Array<(how: "sent" | "lost") => void> = [];
  await page.route("**/trpc/rows.insertMany**", async (route) => {
    const how = await new Promise<"sent" | "lost">((answer) => {
      waiting.push(answer);
    });
    await (how === "sent" ? route.continue() : route.abort());
  });
  const answer = async (at: number, how: "sent" | "lost") => {
    await expect.poll(() => waiting.length).toBe(at + 1);
    waiting[at]?.(how);
  };
  return { tableId, tree, line, under, title, panel, plan, answer };
}

// A plan is written where it is read: a row under another, then the next one,
// without the field that says which row each is under.
test("rows are typed one after the other under a row of a list", async ({
  page,
}) => {
  const { tree, line, under, title, panel, plan, answer } = await openPlan(
    page,
    "Plan Writer",
  );

  // Asked for after all that is under the row, a level below it.
  await line("House").hover();
  await under("House").click();
  await expect(title).toBeFocused();
  expect(await plan()).toEqual([
    "House",
    "-Roof",
    "--Tiles",
    "-[]",
    "Garden",
    "Fence",
  ]);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.type("Walls");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Doors");
  await page.keyboard.press("Enter");
  await expect(title).toBeFocused();
  expect(await plan()).toEqual([
    "House",
    "-Roof",
    "--Tiles",
    "-Walls",
    "-Doors",
    "-[]",
    "Garden",
    "Fence",
  ]);
  await answer(0, "sent");
  await answer(1, "sent");
  // Read, each is a row of its own, where it was drawn.
  await expect(under("Doors")).toHaveCount(1);
  await expect
    .poll(plan)
    .toEqual([
      "House",
      "-Roof",
      "--Tiles",
      "-Walls",
      "-Doors",
      "-[]",
      "Garden",
      "Fence",
    ]);

  // One that is refused is typed no second time, and goes with the title to
  // another row where it is asked for there.
  await page.keyboard.type("Hedge");
  await page.keyboard.press("Enter");
  await answer(2, "lost");
  await expect(title).toHaveValue("Hedge");
  await line("Garden").hover();
  await under("Garden").click();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Hedge");
  await page.keyboard.press("Enter");
  await answer(3, "sent");
  await expect(under("Hedge")).toHaveCount(1);
  await expect
    .poll(plan)
    .toEqual([
      "House",
      "-Roof",
      "--Tiles",
      "-Walls",
      "-Doors",
      "Garden",
      "-Hedge",
      "-[]",
      "Fence",
    ]);

  // Left with nothing typed, it is put away once the press has ended: the
  // line pointed at has not moved from under it.
  await line("Fence").hover();
  await under("Fence").click();
  await expect(title).toBeFocused();
  expect((await plan()).slice(-3)).toEqual(["-Hedge", "Fence", "-[]"]);
  await line("House").click();
  await expect(panel.getByRole("heading", { name: "House" })).toBeVisible();
  await expect(title).toHaveCount(0);
  await panel.getByRole("button", { name: "Close" }).click();

  // From the keyboard, a folded row opens on what is added under it. Escape
  // goes back to its line.
  await line("House").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(line("Roof")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(under("House")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(line("Roof")).toBeVisible();
  await expect(title).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(title).toHaveCount(0);
  await expect(line("House")).toBeFocused();

  // Under no row, at the end of the list; opened to fill in the rest.
  const last = page.getByRole("button", { name: "Add a row", exact: true });
  const bar = await last.count();
  await last.last().click();
  await expect(title).toBeFocused();
  await expect(last).toHaveCount(bar - 1);
  await page.keyboard.press("Escape");
  await expect(last.last()).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Street");
  await tree.getByRole("button", { name: "Add and open" }).click();
  await answer(4, "sent");
  await expect(panel.getByRole("heading", { name: "Street" })).toBeVisible();
  await expect(line("Street")).toHaveAttribute("aria-level", "1");
  await expect(title).toHaveCount(0);

  // One that the list leaves out is told so, with the way to it.
  await panel.getByRole("button", { name: "Close" }).click();
  const search = page.getByLabel("Search this view");
  await search.fill("House");
  await expect(line("Garden")).toHaveCount(0);
  await last.last().click();
  await page.keyboard.type("Attic");
  await page.keyboard.press("Enter");
  await answer(5, "sent");
  await expect(
    page.getByText("Attic added, but this view does not show it"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "Attic" })).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).click();
  await search.fill("");
  await expect(line("Attic")).toHaveAttribute("aria-level", "1");

  // On a phone's width nothing goes off the screen.
  await page.setViewportSize({ width: 320, height: 640 });
  await line("Tiles").hover();
  await under("Tiles").click();
  await expect(title).toBeFocused();
  for (const control of [title, tree.getByRole("button", { name: "Add and" })])
    await expect(control).toBeInViewport({ ratio: 1 });
});

// What is typed is saved under the row it was typed for, or given back.
test("a title typed in a list is not lost, nor put under another row", async ({
  page,
}) => {
  const { tableId, line, under, title, plan, answer } = await openPlan(
    page,
    "Plan Keeper",
  );
  const given = (text: string) => page.getByText(`What you typed: ${text}`);

  // Still being saved, it stays under its row while another is asked for.
  await line("House").hover();
  await under("House").click();
  await page.keyboard.type("Walls");
  await page.keyboard.press("Enter");
  await line("Garden").hover();
  await under("Garden").click();
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "-Walls", "Garden", "-[]", "Fence"]);
  // Refused, it is given to copy: the field is another row's by now.
  await answer(0, "lost");
  await expect(given("Walls")).toBeVisible();
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "Garden", "-[]", "Fence"]);

  // Of two refused, the first comes back to the field, the other to copy.
  await expect(title).toBeFocused();
  await page.keyboard.type("Hedge");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Gate");
  await page.keyboard.press("Enter");
  await answer(1, "lost");
  await expect(title).toHaveValue("Hedge");
  await answer(2, "lost");
  await expect(given("Gate")).toBeVisible();
  await expect(title).toHaveValue("Hedge");

  // "Add" pressed from the keyboard goes on with the next title.
  await expect(title).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("");
  await answer(3, "sent");
  await expect(under("Hedge")).toHaveCount(1);

  // Its row folded away with a title in the field, that is given back, and
  // the field does not take the keyboard once the row is unfolded.
  await line("Roof").hover();
  await under("Roof").click();
  await expect(title).toBeFocused();
  await page.keyboard.type("Gutter");
  await expect
    .poll(plan)
    .toEqual([
      "House",
      "-Roof",
      "--Tiles",
      "--[Gutter]",
      "Garden",
      "-Hedge",
      "Fence",
    ]);
  await line("House").focus();
  await page.keyboard.press("ArrowLeft");
  await expect(given("Gutter")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(line("Roof")).toBeVisible();
  await expect(line("House")).toBeFocused();
  await expect(title).toHaveCount(0);

  // Where the title asks why it is given, the field waits for the answer, and
  // for the next title after it. Not told why, the title is there still.
  await send(page, "catalog.updateColumn", {
    tableId,
    name: "name",
    requireReason: true,
  });
  await page.reload();
  const why = page.getByRole("dialog", { name: "Reason for the change" });
  await line("House").hover();
  await under("House").click();
  await page.keyboard.type("Cellar");
  await page.keyboard.press("Enter");
  await why.getByRole("textbox").fill("Asked for by the owner");
  await page.keyboard.press("Enter");
  await expect(why).toBeHidden();
  await answer(4, "sent");
  await expect(under("Cellar")).toHaveCount(1);
  await expect(title).toBeFocused();
  await page.keyboard.type("Loft");
  await page.keyboard.press("Enter");
  await expect(why).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(why).toBeHidden();
  await expect(title).toHaveValue("Loft");
});
