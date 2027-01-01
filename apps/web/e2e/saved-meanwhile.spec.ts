import { expect, test, type Locator, type Page } from "./journey";
import {
  accessibilityViolations,
  formAsking,
  loseReplies,
  makingAs,
  signUpWithTable,
} from "./setup.ts";

/** The base and the table a journey starts on. */
function placeOf(page: Page) {
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  return { baseId, tableId };
}

/** What the server answers this page for a read. */
async function read<T>(page: Page, path: string, input: object): Promise<T> {
  const response = await page.request.get(
    `/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input))}`,
  );
  return ((await response.json()) as { result: { data: T } }).result.data;
}

type Board = {
  widgets: Array<{
    id: string;
    title: string;
    config: Record<string, unknown>;
    x: number;
    y: number;
    w: number;
    h: number;
  }>;
};

const widget = (page: Page, title: string): Locator =>
  page.getByRole("article").filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });

/** Does one thing of a widget, by its menu. */
async function act(page: Page, title: string, what: string) {
  await page.getByRole("button", { name: `Actions for ${title}` }).click();
  await page.getByRole("menuitem", { name: what, exact: true }).click();
}

/** The page's next call of this procedure is answered after a while. */
const slowly = (page: Page, procedure: string) =>
  page.route(
    `**/trpc/${procedure}`,
    async (route) => {
      await new Promise((go) => setTimeout(go, 700));
      await route.continue();
    },
    { times: 1 },
  );

/** What an editor says once someone else saved the same thing meanwhile. */
const SAVED = "Someone else saved this meanwhile: your change is not saved";

/** On a phone, nothing to scroll sideways and nothing a check complains of. */
async function fitsAPhone(page: Page) {
  await page.setViewportSize({ width: 390, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(await accessibilityViolations(page)).toEqual([]);
  // The check opened a page of its own, which took the keyboard.
  await page.bringToFront();
  await page.setViewportSize({ width: 1280, height: 720 });
}

test("a text of a form left alone keeps what a colleague wrote", async ({
  page,
}) => {
  await signUpWithTable(page, "Form Pair");
  const { baseId, tableId } = placeOf(page);
  const { made, view } = await formAsking(page, "Ask", [
    ["mail", "Mail", "email"],
  ]);
  const theirs = (form: object) =>
    made("catalog.updateView", { viewId: view.id, patch: { form } });
  const stored = async () => {
    const { views } = await read<{
      views: Array<{ id: string; config: { form?: object } }>;
    }>(page, "catalog.views", { tableId });
    return views.find(({ id }) => id === view.id)?.config.form;
  };
  await theirs({ title: "First", description: "To all" });
  await page.goto(`/b/${baseId}/t/${tableId}/${view.id}`);
  const title = page.getByLabel("Form title");
  const description = page.getByLabel("Form description");
  await expect(title).toHaveValue("First");

  // Gone through from the keyboard with nothing typed, the page sends
  // nothing, and the words a colleague wrote meanwhile stay.
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("catalog.updateView")) {
      sent.push(request.postData() ?? "");
    }
  });
  await title.focus();
  await theirs({ title: "Theirs" });
  await page.keyboard.press("Tab");
  await expect(description).toBeFocused();
  await expect(title).toHaveValue("Theirs");
  expect(await stored()).toEqual({ title: "Theirs", description: "To all" });
  expect(sent).toEqual([]);

  // What is typed is saved alone, and undone alone.
  await description.fill("To all of you");
  await theirs({ title: "Theirs again" });
  await page.keyboard.press("Tab");
  await expect
    .poll(stored)
    .toEqual({ title: "Theirs again", description: "To all of you" });
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toContain("title");
  await description.fill("");
  await page.keyboard.press("Tab");
  await expect.poll(stored).toEqual({ title: "Theirs again" });
});

test("a widget and the filters of a dashboard are not saved over a colleague's", async ({
  page,
}) => {
  await signUpWithTable(page, "Board Pair");
  const { baseId, tableId } = placeOf(page);
  const made = makingAs(page);
  for (const [name, label] of [
    ["amount", "Amount"],
    ["weight", "Weight"],
  ]) {
    await made("catalog.addColumn", {
      tableId,
      name,
      label,
      fieldType: "number",
    });
  }
  await made("rows.insert", {
    tableId,
    values: { name: "Bolts", amount: 3, weight: 40 },
  });
  const { id: dashboardId } = await made("dashboards.create", {
    baseId,
    name: "Week",
  });
  const figure = (column: string) => ({
    dashboardId,
    title: "Total",
    kind: "metric",
    config: { tableId, column, fn: "sum" },
  });
  const { id: widgetId } = await made(
    "dashboards.upsertWidget",
    figure("amount"),
  );
  const theirs = (column: string, title = "Total") =>
    made("dashboards.upsertWidget", { ...figure(column), widgetId, title });
  const stored = async () =>
    (await read<Board>(page, "dashboards.get", { dashboardId })).widgets[0];
  await page.goto(`/b/${baseId}/dashboards/${dashboardId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();

  // Refused, what was typed stays, and the keyboard with it.
  await act(page, "Total", "Edit");
  const form = page.getByRole("dialog", { name: "Edit the widget" });
  const measure = form.getByLabel("Measure", { exact: true });
  await form.getByLabel("Title").fill("Highest");
  await measure.selectOption("max");
  await theirs("weight");
  const save = form.getByRole("button", { name: "Save", exact: true });
  await slowly(page, "dashboards.upsertWidget");
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(form.getByRole("alert")).toHaveText(SAVED);
  await expect(save).toBeFocused();
  await expect(measure).toHaveValue("max");
  await fitsAPhone(page);
  expect(await stored()).toMatchObject({
    title: "Total",
    config: { column: "weight", fn: "sum" },
  });

  // Mine, over theirs; undone, theirs are there again.
  await form.getByRole("button", { name: "Save mine over it" }).click();
  await expect(form).toHaveCount(0);
  await expect(widget(page, "Highest").getByText("3")).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(widget(page, "Total").getByText("40")).toBeVisible();

  // Theirs, in place of mine.
  await act(page, "Total", "Edit");
  await measure.selectOption("min");
  await theirs("amount", "Theirs");
  await save.click();
  await form
    .getByRole("button", { name: "Drop mine and read theirs" })
    .press("Enter");
  await expect(form.getByRole("alert")).toHaveCount(0);
  // The button pressed is gone, and the keyboard is in the dialog still.
  await expect
    .poll(() => form.evaluate((node) => node.contains(document.activeElement)))
    .toBe(true);
  await expect(measure).toHaveValue("sum");
  await expect(form.getByLabel("Measured field")).toHaveValue("amount");
  // Read, they are what the next change is made from.
  await form.getByLabel("Title").fill("Ours");
  await save.click();
  await expect(form).toHaveCount(0);
  await expect(widget(page, "Ours").getByText("3")).toBeVisible();

  // A step undone is never theirs: it is dropped, and the one before it is
  // undone.
  await act(page, "Ours", "Edit");
  await measure.selectOption("max");
  await save.click();
  await expect(form).toHaveCount(0);
  await theirs("weight", "Ours");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByText(SAVED)).toBeVisible();
  await expect(widget(page, "Ours").getByText("40")).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(widget(page, "Theirs").getByText("40")).toBeVisible();

  // The filters, the same way.
  const filter = (column: string) => ({
    id: column,
    label: column,
    fields: [{ tableId, column }],
  });
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const filters = page.getByRole("dialog", {
    name: "Filters of the dashboard",
  });
  await filters.getByLabel("Field of Samples").selectOption("Status");
  await made("dashboards.update", { dashboardId, filters: [filter("name")] });
  await filters.getByRole("button", { name: "Save" }).click();
  await expect(filters.getByRole("alert")).toHaveText(SAVED);
  await expect(filters.getByLabel("Field of Samples")).toHaveValue("status");
  await fitsAPhone(page);
  await filters
    .getByRole("button", { name: "Drop mine and read theirs" })
    .click();
  await expect(filters.getByLabel("Field of Samples")).toHaveValue("name");
  await filters.getByRole("button", { name: "Cancel" }).click();
  const bar = page.getByRole("group", { name: "Filters of the dashboard" });
  await expect(bar.getByText("name", { exact: true })).toBeVisible();
});

test("a dashboard arranged by two covers no widget", async ({ page }) => {
  await signUpWithTable(page, "Board Movers");
  const { baseId } = placeOf(page);
  const made = makingAs(page);
  const { id: dashboardId } = await made("dashboards.create", {
    baseId,
    name: "Plan",
  });
  const text = (title: string, x: number) =>
    made("dashboards.upsertWidget", {
      dashboardId,
      title,
      kind: "text",
      config: { text: title },
      x,
      y: 0,
      w: 3,
      h: 2,
    });
  await text("One", 0);
  await text("Two", 3);
  await page.goto(`/b/${baseId}/dashboards/${dashboardId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(widget(page, "Two")).toBeVisible();

  // One added from elsewhere stands where this page is about to put its own.
  await text("Three", 6);
  await act(page, "One", "Wider");
  await expect(widget(page, "Three")).toBeVisible();
  const places = async () =>
    (await read<Board>(page, "dashboards.get", { dashboardId })).widgets.map(
      ({ title, x, y, w }) => ({ title, x, y, w }),
    );
  const apart = (all: Awaited<ReturnType<typeof places>>) =>
    all.every((one, at) =>
      all
        .slice(at + 1)
        .every(
          (other) =>
            one.y !== other.y ||
            one.x + one.w <= other.x ||
            other.x + other.w <= one.x,
        ),
    );
  const after = await places();
  expect(after).toContainEqual({ title: "One", x: 0, y: 0, w: 4 });
  expect(after).toContainEqual({ title: "Two", x: 4, y: 0, w: 3 });
  expect(after).toHaveLength(3);
  expect(apart(after), JSON.stringify(after)).toBe(true);
  // So does an undo, on what someone else put down since.
  await text("Four", 7);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(widget(page, "Four")).toBeVisible();
  const undone = await places();
  expect(undone).toContainEqual({ title: "One", x: 0, y: 0, w: 3 });
  expect(apart(undone), JSON.stringify(undone)).toBe(true);
});

test("an automation is not saved over a colleague's, and its switch is its own", async ({
  page,
}) => {
  await signUpWithTable(page, "Rule Pair");
  const { tableId } = placeOf(page);
  const made = makingAs(page);
  const body = (name: string, note: string) => ({
    name,
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { notes: note } }],
  });
  const { id: automationId } = await made("automations.create", {
    tableId,
    ...body("Stamp", "Mine"),
  });
  const theirs = (note: string) =>
    made("automations.update", { automationId, ...body("Stamp", note) });
  const stored = async () =>
    (
      await read<{
        automations: Array<{ enabled: boolean; actions: unknown }>;
      }>(page, "automations.list", { tableId })
    ).automations[0];
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  await page.getByRole("link", { name: "Stamp", exact: true }).click();
  const main = page.getByRole("main");
  const value = main.getByLabel("Value", { exact: true });
  const save = main.getByRole("button", { name: "Save", exact: true });
  await expect(value).toHaveValue("Mine");

  await value.fill("Mine again");
  await theirs("Theirs");
  await slowly(page, "automations.update");
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(main.getByRole("alert")).toHaveText(SAVED);
  await expect(save).toBeFocused();
  await expect(value).toHaveValue("Mine again");
  await fitsAPhone(page);
  await main.getByRole("button", { name: "Drop mine and read theirs" }).click();
  await expect(value).toHaveValue("Theirs");
  await expect(main.getByRole("alert")).toHaveCount(0);
  await expect(main.getByLabel("Name", { exact: true })).toBeFocused();

  // Switched off here with the editor open, it is no one else's change, and
  // the save leaves it off.
  await value.fill("Ours");
  const active = main.getByRole("checkbox", { name: "Active: Stamp" });
  await active.press("Space");
  await expect(active).not.toBeChecked();
  await save.click();
  await expect(main.getByText(/^Saved at /)).toBeVisible();
  await expect(main.getByRole("alert")).toHaveCount(0);
  expect(await stored()).toMatchObject({
    enabled: false,
    actions: [{ values: { notes: "Ours" } }],
  });

  // Switched on by someone else, it is.
  await value.fill("Ours again");
  await made("automations.setEnabled", { automationId, enabled: true });
  await save.click();
  await expect(main.getByRole("alert")).toHaveText(SAVED);
  await main.getByRole("button", { name: "Save mine over it" }).press("Enter");
  await expect(main.getByRole("alert")).toHaveCount(0);
  await expect(save).toBeFocused();
  await expect.poll(stored).toMatchObject({
    enabled: true,
    actions: [{ values: { notes: "Ours again" } }],
  });
});

test("an automation and a comment whose answers were lost are made once", async ({
  page,
}) => {
  await signUpWithTable(page, "Lost Answers");
  const { baseId, tableId } = placeOf(page);
  const made = makingAs(page);
  const lost = "The server could not be reached.";
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Calls");
  await main.getByLabel("When").selectOption("webhook");
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Create a row" });
  await main.getByLabel("Field to fill").selectOption({ label: "Name" });
  await main.getByLabel("Value", { exact: true }).fill("{{body}}");
  let back = await loseReplies(page, /^automations\.create$/);
  const save = main.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(main.getByRole("alert")).toContainText(lost);
  await back();
  await main.getByLabel("Name", { exact: true }).fill("Calls us");
  await save.click();
  // Its address, which the first answer took with it, is given anew.
  await expect(main.getByLabel("Webhook address")).toHaveValue(/\/hooks\//);
  await main.getByRole("button", { name: "Done", exact: true }).click();
  await expect(
    page
      .getByRole("region", { name: "Automations of Samples" })
      .getByRole("listitem"),
  ).toHaveText([/Calls us/]);

  // What was sent, and not heard of, is there once when it is sent again.
  const { id: rowId } = await made("rows.insert", {
    tableId,
    values: { name: "Desk" },
  });
  await page.goto(`/b/${baseId}/t/${tableId}?row=${rowId}`);
  const panel = page.getByRole("dialog").or(page.getByRole("complementary"));
  const words = page.getByLabel("Comment", { exact: true });
  await words.fill("Check the label");
  back = await loseReplies(page, /^rows\.addComment$/);
  const send = page.getByRole("button", { name: "Comment", exact: true });
  await send.click();
  await expect(page.getByText(lost).first()).toBeVisible();
  await expect(words).toHaveValue("Check the label");
  await back();
  await send.click();
  await expect(words).toHaveValue("");
  const comments = async () =>
    (
      await read<{ comments: Array<{ body: string }> }>(page, "rows.comments", {
        tableId,
        rowId,
      })
    ).comments.map(({ body }) => body);
  expect(await comments()).toEqual(["Check the label"]);
  // The same words said again on purpose are another comment.
  await words.fill("Check the label");
  await send.click();
  await expect.poll(comments).toHaveLength(2);
  await expect(panel.first()).toBeVisible();
});
