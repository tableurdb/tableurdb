import pg from "pg";
import { journeysDatabaseUrl } from "./database-url";
import { expect, test, type Locator, type Page } from "./journey";
import {
  fitsAPhone,
  formAsking,
  holdReplies,
  loseReplies,
  makingAs,
  openBaseSettings,
  pickFieldType,
  SAVED_MEANWHILE as SAVED,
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

/** The page's reads of this wait to be asked: what comes is what is then stored. */
async function holdReads(page: Page, procedure: string) {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname.includes(procedure),
    async (route) => {
      await released;
      await route.fallback();
    },
  );
  return release;
}

/** What it says when no answer came. */
const LOST = "The server could not be reached.";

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
  /** What was asked of "One" is saved: the page hears of others before that. */
  const saved = (w: number) =>
    expect.poll(places).toContainEqual({ title: "One", x: 0, y: 0, w });
  await saved(4);
  const after = await places();
  expect(after).toContainEqual({ title: "Two", x: 4, y: 0, w: 3 });
  expect(after).toHaveLength(3);
  expect(apart(after), JSON.stringify(after)).toBe(true);
  // So does an undo, on what someone else put down since.
  await text("Four", 7);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(widget(page, "Four")).toBeVisible();
  await saved(3);
  const undone = await places();
  expect(apart(undone), JSON.stringify(undone)).toBe(true);

  // One a colleague has deleted holds back neither the moves of the others
  // nor the undo of them, and goes as soon as the page hears of it.
  const idOf = async (title: string) =>
    (await read<Board>(page, "dashboards.get", { dashboardId })).widgets.find(
      (item) => item.title === title,
    )?.id;
  const deleted = async (title: string) =>
    made("dashboards.deleteWidget", {
      dashboardId,
      widgetId: await idOf(title),
    });
  await deleted("Two");
  await act(page, "One", "Wider");
  await expect(widget(page, "Two")).toHaveCount(0);
  await saved(4);
  await deleted("Three");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(widget(page, "Three")).toHaveCount(0);
  await saved(3);
  await deleted("Four");
  await act(page, "Four", "Delete");
  await expect(widget(page, "Four")).toHaveCount(0);
  await expect
    .poll(async () => (await places()).map(({ title }) => title))
    .toEqual(["One"]);
  // Deleted here too: an undo brings it back.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(widget(page, "Four")).toBeVisible();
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
  await expect(main.getByRole("alert")).toContainText(LOST);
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
  await expect(page.getByText(LOST).first()).toBeVisible();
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

test("a view, a webhook, a linked row and a base whose answers were lost are made once", async ({
  page,
}) => {
  await signUpWithTable(page, "Lost Makings");
  const { baseId, tableId } = placeOf(page);
  const made = makingAs(page);
  const main = page.getByRole("main");

  await page.getByRole("button", { name: "New view" }).click();
  await page.getByRole("menuitem", { name: "Kanban" }).click();
  const naming = page.getByRole("dialog", { name: "New view" });
  await naming.getByLabel("View name").fill("By step");
  let back = await loseReplies(page, /^catalog\.createView$/);
  const create = naming.getByRole("button", { name: "Create", exact: true });
  await create.click();
  await expect(naming.getByRole("alert")).toContainText(LOST);
  await back();
  await create.click();
  await expect(naming).toHaveCount(0);
  const tab = page
    .getByRole("navigation", { name: "Views" })
    .getByRole("link", { name: "By step" });
  await expect(tab).toHaveCount(1);

  // A row made from a link's list, which the list now finds besides.
  await made("catalog.addRelation", {
    tableId,
    name: "related",
    label: "Related",
    kind: "many_to_many",
    targetTableId: tableId,
  });
  await made("rows.insert", { tableId, values: { name: "Ada" } });
  await page.goto(`/b/${baseId}/t/${tableId}`);
  await page
    .locator('[role="gridcell"][data-column="related"]')
    .first()
    .click();
  await page.keyboard.press("Enter");
  const option = (name: string) => page.getByRole("option", { name });
  await expect(option("Ada")).toBeVisible();
  await page.keyboard.type("Zoe");
  await expect(option("Create “Zoe”")).toBeVisible();
  back = await loseReplies(page, /^rows\.insertMany$/);
  await option("Create “Zoe”").click();
  await expect(page.getByText(LOST).first()).toBeVisible();
  await back();
  await option("Create “Zoe”").click();
  await expect(option("Zoe")).toHaveAttribute("aria-selected", "true");
  const named = async () =>
    (
      await read<{ rows: Array<{ name: string }> }>(page, "rows.read", {
        tableId,
      })
    ).rows.map(({ name }) => name);
  expect((await named()).filter((name) => name === "Zoe")).toEqual(["Zoe"]);
  await page.keyboard.press("Escape");

  await openBaseSettings(page, `/b/${baseId}`);
  await main.getByRole("button", { name: "New webhook" }).first().click();
  const form = main.getByRole("form", { name: "New webhook" });
  const target = form.getByLabel("Target", { exact: true });
  await form.getByLabel("Channel").selectOption({ label: "Email" });
  await target.fill("desks@example.org");
  back = await loseReplies(page, /^catalog\.createWebhook$/);
  const save = form.getByRole("button", { name: "Add webhook" });
  await save.click();
  await expect(form.getByRole("alert")).toContainText(LOST);
  await back();
  await target.fill("desk@example.org");
  await save.click();
  await expect(form).toHaveCount(0);
  await expect(main.getByText("desk@example.org")).toHaveCount(1);
  await expect(main.getByText("desks@example.org")).toHaveCount(0);

  await page.goto("/bases/new");
  await main.getByRole("button", { name: "Next", exact: true }).click();
  await main.getByLabel("Base name").fill("Trips");
  back = await loseReplies(page, /^catalog\.createBase$/);
  const start = main.getByRole("button", { name: "Create", exact: true });
  await start.click();
  await expect(main.getByRole("alert")).toContainText(LOST);
  await back();
  await start.click();
  await expect(page).toHaveURL(/\/b\//);
  const bases = await read<Array<{ name: string }>>(page, "catalog.list", {});
  expect(bases.filter(({ name }) => name === "Trips")).toHaveLength(1);
});

test("two people who word two questions of a form at once both keep theirs", async ({
  page,
}) => {
  await signUpWithTable(page, "Question Pair");
  const { baseId, tableId } = placeOf(page);
  const { made, view } = await formAsking(page, "Ask", [
    ["mail", "Mail", "email"],
  ]);
  const stored = async () => {
    const { views } = await read<{
      views: Array<{
        id: string;
        config: { form?: { fields?: object[]; endings?: object[] } };
      }>;
    }>(page, "catalog.views", { tableId });
    return views.find(({ id }) => id === view.id)?.config.form;
  };
  await page.goto(`/b/${baseId}/t/${tableId}/${view.id}`);
  const label = page.getByLabel("Label for Mail");
  await expect(label).toBeVisible();

  // They word one before this page has heard of it, and it words another.
  const hear = await holdReplies(page, /^catalog\.views$/);
  await made("catalog.updateView", {
    viewId: view.id,
    patch: {
      form: {
        fields: [
          { column: "name", label: "Your full name" },
          { column: "mail", required: true },
        ],
        endings: [{ ending: "theirs", successMessage: "Thank you" }],
      },
    },
  });
  await label.fill("Your mail");
  await page.keyboard.press("Tab");
  await page.getByRole("button", { name: "Add an ending" }).click();
  await hear();
  await expect.poll(async () => (await stored())?.endings).toHaveLength(2);
  const form = await stored();
  expect(form?.fields).toContainEqual({
    column: "name",
    label: "Your full name",
  });
  expect(form?.fields).toContainEqual({
    column: "mail",
    label: "Your mail",
    required: true,
  });
  await expect(page.getByLabel("Label for Name")).toHaveValue("Your full name");
});

test("an automation one saved oneself is never said to be someone else's", async ({
  page,
}) => {
  await signUpWithTable(page, "Slow Lines");
  const { tableId } = placeOf(page);
  const made = makingAs(page);
  const { id: automationId } = await made("automations.create", {
    tableId,
    name: "Stamp",
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { notes: "First" } }],
  });
  const note = async () =>
    (
      await read<{
        automations: Array<{
          enabled: boolean;
          actions: [{ values: { notes: string } }];
        }>;
      }>(page, "automations.list", { tableId })
    ).automations.map(({ enabled, actions }) => [
      enabled,
      actions[0].values.notes,
    ])[0];
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  await page.getByRole("link", { name: "Stamp", exact: true }).click();
  const main = page.getByRole("main");
  const value = main.getByLabel("Value", { exact: true });
  const save = main.getByRole("button", { name: "Save", exact: true });
  const active = main.getByRole("checkbox", { name: "Active: Stamp" });
  const alert = main.getByRole("alert");
  const savedAt = main.getByText(/^Saved at /);

  // Saved before its own switch has answered: one after the other.
  await expect(value).toHaveValue("First");
  const answer = await holdReplies(page, /^automations\.setEnabled$/);
  await value.fill("Second");
  await active.press("Space");
  await save.click();
  await answer();
  await expect(savedAt).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect.poll(note).toEqual([false, "Second"]);

  // The answer lost, then other words: what is stored is one's own.
  let back = await loseReplies(page, /^automations\.update$/);
  await value.fill("Third ");
  await save.click();
  await expect(alert).toContainText(LOST);
  await back();
  expect(await note()).toEqual([false, "Third "]);
  await value.fill("Fourth");
  await save.click();
  await expect(alert).toHaveCount(0);
  await expect.poll(note).toEqual([false, "Fourth"]);
  // So is a switch whose answer was lost, which the list says above.
  back = await loseReplies(page, /^automations\.setEnabled$/);
  await active.press("Space");
  await expect(alert).toContainText(LOST);
  await back();
  await value.fill("Fifth");
  await save.click();
  await expect.poll(note).toEqual([true, "Fifth"]);
  await expect(main.getByText(SAVED)).toHaveCount(0);

  // Theirs, which cannot be read for a moment: what was typed stays until it
  // is, and so does the choice.
  await value.fill("Mine");
  await made("automations.update", {
    automationId,
    name: "Stamp",
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { notes: "Theirs" } }],
  });
  await save.click();
  const said = alert.last();
  await expect(said).toHaveText(SAVED);
  const lists = (url: URL) => url.pathname.includes("automations.list");
  await page.route(lists, (route) => route.abort());
  const theirs = main.getByRole("button", {
    name: "Drop mine and read theirs",
  });
  await theirs.click();
  await expect(said).not.toHaveText(SAVED);
  await expect(said).toContainText(LOST);
  await expect(value).toHaveValue("Mine");
  await page.unroute(lists);
  await theirs.click();
  await expect(value).toHaveValue("Theirs");
  await expect(theirs).toHaveCount(0);
});

test("a dashboard goes on from what one saved oneself, and holds it once", async ({
  page,
}) => {
  await signUpWithTable(page, "Lost Lines");
  const { baseId, tableId } = placeOf(page);
  const made = makingAs(page);
  const { id: dashboardId } = await made("dashboards.create", {
    baseId,
    name: "Week",
  });
  await made("dashboards.upsertWidget", {
    dashboardId,
    title: "Total",
    kind: "metric",
    config: { tableId, column: "name", fn: "count_all" },
  });
  type Kept = Board & { dashboard: { filters: Array<{ fields: unknown }> } };
  const board = () => read<Kept>(page, "dashboards.get", { dashboardId });
  await page.goto(`/b/${baseId}/dashboards/${dashboardId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await act(page, "Total", "Edit");
  const form = page.getByRole("dialog", { name: "Edit the widget" });
  const measure = form.getByLabel("Measure", { exact: true });
  let back = await loseReplies(page, /^dashboards\.upsertWidget$/);
  await measure.selectOption("count_filled");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText(LOST);
  await back();
  await form.getByLabel("Measured field").selectOption("Status");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toHaveCount(0);
  const drawn = async () => (await board()).widgets[0]?.config;
  expect(await drawn()).toMatchObject({ column: "status", fn: "count_filled" });
  // Undone, it is as it was before the save that said it had failed.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(drawn).toMatchObject({ column: "name", fn: "count_all" });

  await page.getByRole("button", { name: "Filters", exact: true }).click();
  const filters = page.getByRole("dialog", {
    name: "Filters of the dashboard",
  });
  const field = filters.getByLabel("Field of Samples");
  back = await loseReplies(page, /^dashboards\.update$/);
  await field.selectOption("Status");
  await filters.getByRole("button", { name: "Save" }).click();
  await expect(filters.getByRole("alert")).toContainText(LOST);
  await back();
  await field.selectOption("Name");
  await filters.getByRole("button", { name: "Save" }).click();
  await expect(filters).toHaveCount(0);
  const by = async () => (await board()).dashboard.filters[0]?.fields;
  expect(await by()).toEqual([{ tableId, column: "name" }]);

  // A new widget is made once, as it was last sent.
  const added = page.getByRole("dialog", { name: "Add a widget" });
  await page.getByRole("button", { name: "Add a widget" }).click();
  const title = added.getByLabel("Title");
  const add = added.getByRole("button", { name: "Add", exact: true });
  back = await loseReplies(page, /^dashboards\.upsertWidget$/);
  await title.fill("Lost");
  await add.click();
  await expect(added.getByRole("alert")).toContainText(LOST);
  await back();
  await title.fill("Kept");
  await add.click();
  await expect(added).toHaveCount(0);
  expect((await board()).widgets.map((widget) => widget.title)).toEqual([
    "Total",
    "Kept",
  ]);
});

test("a name and a place are saved whatever a colleague draws, and one after another", async ({
  page,
}) => {
  await signUpWithTable(page, "Board Names");
  const { baseId, tableId } = placeOf(page);
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "day",
    label: "Day",
    fieldType: "date",
  });
  const { id: dashboardId } = await made("dashboards.create", {
    baseId,
    name: "Plan",
  });
  const board = async () =>
    (await read<Board>(page, "dashboards.get", { dashboardId })).widgets;
  // Each written as this page's form would not write it.
  const line = { tableId, groupBy: "day", chartType: "line", fn: "count_all" };
  const pivot = { tableId, rowsBy: "day", fn: "count_all" };
  const drawn = [
    {
      title: "One",
      kind: "chart",
      config: { ...line, period: "day" },
      theirs: { ...line, period: "month" },
    },
    {
      title: "Two",
      kind: "pivot",
      config: { ...pivot, rowsPeriod: "day" },
      theirs: { ...pivot, rowsPeriod: "week" },
    },
    {
      title: "Three",
      kind: "metric",
      config: { tableId, column: "name", fn: "count_all", goal: "1200.50" },
      theirs: { tableId, column: "name", fn: "count_filled" },
    },
  ];
  const ids: string[] = [];
  for (const [at, { theirs: _theirs, ...widget }] of drawn.entries()) {
    const place = { x: at * 3, y: 0, w: 3, h: 2 };
    const { id } = await made("dashboards.upsertWidget", {
      dashboardId,
      ...widget,
      ...place,
    });
    ids.push(id);
  }
  await page.goto(`/b/${baseId}/dashboards/${dashboardId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();

  // Two made wider before the first answer: each from where the other left.
  const places = async () =>
    Object.fromEntries(
      (await board()).map(({ title, x, y, w }) => [title, [x, y, w]]),
    );
  const answer = await holdReplies(page, /^dashboards\.layout$/);
  await act(page, "One", "Wider");
  await act(page, "Two", "Wider");
  await answer();
  await expect
    .poll(places)
    .toEqual({ One: [0, 0, 4], Two: [4, 0, 4], Three: [8, 0, 3] });
  for (const Two of [3, 3]) {
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(async () => (await places()).Two?.[2]).toBe(Two);
  }
  await expect
    .poll(places)
    .toEqual({ One: [0, 0, 3], Two: [3, 0, 3], Three: [6, 0, 3] });

  // Renamed alone, each keeps what a colleague draws in it meanwhile.
  const form = page.getByRole("dialog", { name: "Edit the widget" });
  for (const [at, { title, kind, theirs }] of drawn.entries()) {
    await act(page, title, "Edit");
    await form.getByLabel("Title").fill(`${title} of ours`);
    await made("dashboards.upsertWidget", {
      dashboardId,
      widgetId: ids[at],
      title,
      kind,
      config: theirs,
    });
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(form).toHaveCount(0);
    expect((await board()).find(({ id }) => id === ids[at])).toMatchObject({
      title: `${title} of ours`,
      config: theirs,
    });
  }
});

test("a webhook opened to be changed keeps what a colleague sets of it meanwhile", async ({
  page,
}) => {
  await signUpWithTable(page, "Hook Pair");
  const { baseId, tableId } = placeOf(page);
  const made = makingAs(page);
  const mail = { tableId, kind: "smtp", events: ["insert"] };
  const { id } = await made("catalog.createWebhook", {
    ...mail,
    name: "Desk",
    target: "desk@example.org",
  });
  await made("catalog.createWebhook", {
    ...mail,
    name: "Other",
    target: "other@example.org",
  });
  const stored = async () =>
    (
      await read<{ webhooks: Array<{ id: string }> }>(
        page,
        "catalog.webhooks",
        { tableId },
      )
    ).webhooks.find((hook) => hook.id === id);
  await openBaseSettings(page, `/b/${baseId}`);
  const main = page.getByRole("main");
  const line = (name: string) =>
    main.getByRole("listitem").filter({ hasText: `${name}@example.org` });
  await line("desk").getByRole("button", { name: "Change" }).click();
  const form = main.getByRole("form", { name: "Change the webhook" });
  await form.getByLabel("Name", { exact: true }).fill("Front desk");

  // They send it elsewhere, for other events. The list is read again under
  // the form once another webhook is switched off.
  const theirs = { target: "theirs@example.org", events: ["delete"] };
  await made("catalog.updateWebhook", { webhookId: id, ...theirs });
  await line("other").getByRole("checkbox", { name: "Active" }).click();
  await expect(line("theirs")).toBeVisible();
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(await stored()).toMatchObject({ name: "Front desk", ...theirs });
});

test("the settings of a field are not saved over a colleague's", async ({
  page,
}) => {
  await signUpWithTable(page, "Field Pair");
  const { tableId } = placeOf(page);
  const made = makingAs(page);
  type Field = {
    name: string;
    label: string;
    description: string | null;
    config: { options: Array<{ name: string; color: string }> };
  };
  const stored = async () => {
    const bases = await read<
      Array<{ tables: Array<{ id: string; columns: Field[] }> }>
    >(page, "catalog.list", {});
    const held = bases.flatMap(({ tables }) => tables);
    const field = held
      .find(({ id }) => id === tableId)
      ?.columns.find(({ name }) => name === "status");
    if (!field) throw new Error("No such field");
    return field;
  };
  const names = async () =>
    (await stored()).config.options.map(({ name }) => name);
  /** A colleague's list of options, one of them renamed or none. */
  const theirs = (list: string[], renamed?: { from: string; to: string }) =>
    made("catalog.updateColumn", {
      tableId,
      name: "status",
      config: { options: list.map((name) => ({ name, color: "gray" })) },
      ...(renamed ? { optionRenames: [renamed] } : {}),
    });
  await made("rows.insert", {
    tableId,
    values: { name: "Bolts", status: "Done" },
  });
  const dialog = page.getByRole("dialog", { name: "Edit field" });
  const open = async () => {
    await page.getByRole("button", { name: "Status field menu" }).click();
    await page.getByRole("menuitem", { name: "Edit field" }).click();
    await expect(dialog.getByLabel("Field name")).toHaveValue("Status");
  };
  const option = dialog.getByLabel("Option name");
  const save = dialog.getByRole("button", { name: "Save", exact: true });

  // What was not touched is not sent: nobody is refused, nothing is lost.
  await open();
  await dialog.getByLabel("Description").fill("Where it stands");
  await theirs(["To do", "In progress", "Blocked", "Done"]);
  await save.click();
  await expect(dialog).toBeHidden();
  expect(await names()).toEqual(["To do", "In progress", "Blocked", "Done"]);
  expect((await stored()).description).toBe("Where it stands");

  // The options are one list: what was typed stays, and the keyboard.
  await open();
  await option.first().fill("Waiting");
  await theirs(["To do", "In progress", "Blocked", "Finished"], {
    from: "Done",
    to: "Finished",
  });
  await slowly(page, "catalog.updateColumn");
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toHaveText(SAVED);
  await expect(save).toBeFocused();
  await expect(option.first()).toHaveValue("Waiting");
  expect(await names()).toContain("Finished");
  await fitsAPhone(page);

  // Mine, over theirs: what they renamed, which a row holds, is not lost.
  await dialog.getByRole("button", { name: "Save mine over it" }).click();
  await expect(dialog).toBeHidden();
  expect(await names()).toEqual([
    "Waiting",
    "In progress",
    "Blocked",
    "Finished",
  ]);
  await expect(
    page.locator('[role="gridcell"][data-column="status"]'),
  ).toContainText("Finished");

  // Theirs, in place of mine.
  await open();
  await option.first().fill("Idle");
  await theirs(["Waiting", "Finished"]);
  await save.click();
  await dialog
    .getByRole("button", { name: "Drop mine and read theirs" })
    .press("Enter");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(option).toHaveCount(2);
  await expect(option.first()).toHaveValue("Waiting");
  await expect
    .poll(() =>
      dialog.evaluate((node) => node.contains(document.activeElement)),
    )
    .toBe(true);

  // Saved without its answer, it is one's own: the next goes over it.
  const back = await loseReplies(page, /^catalog\.updateColumn$/);
  await option.first().fill("Later");
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(LOST);
  await back();
  expect(await names()).toEqual(["Later", "Finished"]);
  await option.first().fill("Much later");
  await save.click();
  await expect(dialog).toBeHidden();
  expect(await names()).toEqual(["Much later", "Finished"]);
});

/** The changes of a table's fields wait, in the order asked, until released. */
async function holdFields(tableId: string) {
  const control = new pg.Client({ connectionString: journeysDatabaseUrl() });
  await control.connect();
  const line = `columns:${tableId}`;
  await control.query("begin");
  await control.query("select pg_advisory_xact_lock(hashtext($1))", [line]);
  const waiting = async () => {
    const { rows } = await control.query<{ n: number }>(
      `select count(*)::int as n from pg_locks
        where locktype = 'advisory' and not granted
          and objid = (hashtext($1)::bigint & 4294967295)::oid`,
      [line],
    );
    return rows[0]?.n;
  };
  return {
    queued: (n: number) => expect.poll(waiting).toBe(n),
    release: async () => {
      await control.query("commit");
      await control.end();
    },
  };
}

test("an earlier list is not put back over what a colleague saves at that moment", async ({
  page,
}) => {
  await signUpWithTable(page, "Past Pair");
  const { tableId } = placeOf(page);
  const made = makingAs(page);
  const theirs = (list: string[], renamed?: { from: string; to: string }) =>
    made("catalog.updateColumn", {
      tableId,
      name: "status",
      config: { options: list.map((name) => ({ name, color: "gray" })) },
      ...(renamed ? { optionRenames: [renamed] } : {}),
    });
  await theirs(["To do", "Done"]);
  await made("rows.insert", {
    tableId,
    values: { name: "Bolts", status: "Done" },
  });
  await page.reload();
  const dialog = page.getByRole("dialog", { name: "Edit field" });
  const option = dialog.getByLabel("Option name");
  const description = dialog.getByLabel("Description");
  const putBack = dialog.getByRole("button", { name: "Put this value back" });
  await page.getByRole("button", { name: "Status field menu" }).click();
  await page.getByRole("menuitem", { name: "Edit field" }).click();
  await expect(option).toHaveCount(2);
  await expect(putBack).toHaveCount(1);
  await description.fill("Where it stands");

  // Both wait, the colleague first: what they save is not what is replaced.
  const fields = await holdFields(tableId);
  const saved = theirs(["To do", "Finished"], { from: "Done", to: "Finished" });
  await fields.queued(1);
  await putBack.click();
  await fields.queued(2);
  await fields.release();
  await saved;
  await expect(
    page.getByText(
      "This changed since you opened it. The history has been read again.",
    ),
  ).toBeVisible();
  const cell = page.locator('[role="gridcell"][data-column="status"]');
  await expect(cell).toContainText("Finished");
  await expect(option.last()).toHaveValue("Finished");
  await expect(description).toHaveValue("Where it stands");

  // Seen now, theirs can be taken back: the row follows.
  await expect(putBack).toHaveCount(2);
  await putBack.first().click();
  await expect(option.last()).toHaveValue("Done");
  await expect(cell).toContainText("Done");
});

/** A table's circuit: its page's controls, what is stored, and a save of it. */
function circuitOf(page: Page, tableId: string) {
  const main = page.getByRole("main");
  type Step = { key: string; label: string; from: string; to: string };
  return {
    page,
    main,
    state: (n: number) => main.getByLabel(`Name of state ${n}`),
    save: main.getByRole("button", { name: "Save", exact: true }),
    stored: () =>
      read<{
        states: Array<{ key: string; label: string }>;
        transitions: Array<{ key: string; label: string }>;
      }>(page, "catalog.getCircuit", { tableId }),
    draw: (
      states: ReadonlyArray<readonly [string, string]>,
      steps: readonly Step[] = [],
    ) =>
      makingAs(page)("catalog.saveCircuit", {
        tableId,
        circuit: {
          name: "Requests",
          states: states.map(([key, label], at) => ({
            key,
            label,
            initial: at === 0,
            writable: true,
            writableFields: null,
            delete: true,
            seal: false,
          })),
          steps: steps.map((step) => ({
            ...step,
            reason: false,
            fields: [],
            signature: "none",
            fourEyes: false,
            roles: ["owner", "editor"],
            madeRoles: [],
          })),
        },
      }),
  };
}

test("a table's circuit is not saved over a colleague's, and its page follows it until something is typed", async ({
  page,
}) => {
  await signUpWithTable(page, "Circuit Pair");
  const { baseId, tableId } = placeOf(page);
  const made = makingAs(page);
  const { main, state, save, draw, stored } = circuitOf(page, tableId);
  const names = async () => (await stored()).states.map(({ label }) => label);
  const send = { key: "send", label: "Send", from: "new", to: "sent" };
  const first = [
    ["new", "New"],
    ["sent", "Sent"],
  ] as const;
  await draw(first, [send]);
  await page.goto(`/b/${baseId}/t/${tableId}/circuit`);
  await expect(state(1)).toHaveValue("New");

  // Nothing typed, the page shows what a colleague saves.
  await draw([first[0], ["sent", "With them"]], [send]);
  await expect(state(2)).toHaveValue("With them");

  // Typed on, it stays; refused, what was typed stays, and the keyboard.
  await state(1).fill("Mine");
  await draw([first[0], ["sent", "Theirs"], ["kept", "Kept"]], [send]);
  await slowly(page, "catalog.saveCircuit");
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(main.getByRole("alert")).toHaveText(SAVED);
  await expect(save).toBeFocused();
  await expect(state(1)).toHaveValue("Mine");
  await expect(state(2)).toHaveValue("With them");
  expect(await names()).toEqual(["New", "Theirs", "Kept"]);
  await fitsAPhone(page);
  await main.getByRole("button", { name: "Drop mine and read theirs" }).click();
  await expect(main.getByRole("alert")).toHaveCount(0);
  await expect(state(1)).toHaveValue("New");
  await expect(state(3)).toHaveValue("Kept");

  // Mine over theirs, whose new state has a row: where it goes is asked.
  await state(1).fill("Mine");
  await draw(
    [first[0], ["sent", "Theirs"], ["kept", "Kept"], ["late", "Late"]],
    [send, { key: "wait", label: "Wait", from: "new", to: "late" }],
  );
  const { id: rowId } = await made("rows.insert", {
    tableId,
    values: { name: "Bolts" },
  });
  await made("rows.transition", { tableId, rowId, transitionKey: "wait" });
  await save.click();
  await main.getByRole("button", { name: "Save mine over it" }).press("Enter");
  const moved = main.getByLabel("Rows in “Late” (1) move to");
  await expect(moved).toBeFocused();
  await expect(save).toBeDisabled();
  await expect(main.getByRole("alert")).toHaveCount(0);
  await moved.selectOption("Kept");
  await save.click();
  await expect(main.getByText(/^Saved at /)).toBeVisible();
  expect(await names()).toEqual(["Mine", "Theirs", "Kept"]);

  // Saved without its answer, it is one's own: the next goes over it.
  const back = await loseReplies(page, /^catalog\.saveCircuit$/);
  await state(1).fill("Ours");
  await main.getByRole("button", { name: "Remove the state Kept" }).click();
  await main.getByLabel("Rows in “Kept” (1) move to").selectOption("Ours");
  await save.click();
  await expect(main.getByRole("alert")).toContainText(LOST);
  await back();
  expect(await names()).toEqual(["Ours", "Theirs"]);
  await state(2).fill("Yours");
  await save.click();
  await expect(main.getByRole("alert")).toHaveCount(0);
  await expect.poll(names).toEqual(["Ours", "Yours"]);
});

test("a state and a step that two people add at once stay two, and what is typed meanwhile stays", async ({
  page,
}) => {
  await signUpWithTable(page, "Both Adding");
  const { baseId, tableId } = placeOf(page);
  const made = makingAs(page);
  const mine = circuitOf(page, tableId);
  await mine.draw([["new", "New"]], []);
  const colleague = await page.context().newPage();
  const theirs = circuitOf(colleague, tableId);
  for (const { page: at, state } of [mine, theirs]) {
    await at.goto(`/b/${baseId}/t/${tableId}/circuit`);
    await expect(state(1)).toHaveValue("New");
  }

  // Each presses the same two buttons, and gives what comes a name.
  const adds = async (
    { main, state }: typeof mine,
    [stateName, stepName]: [string, string],
  ) => {
    await main.getByRole("button", { name: "Add a state" }).click();
    await state(2).fill(stateName);
    await main.getByRole("button", { name: "Add a step" }).click();
    await main.getByLabel("Name of step 1").fill(stepName);
  };
  await adds(mine, ["Approved", "Approve"]);
  await adds(theirs, ["Refused", "Refuse"]);
  const hear = await holdReads(page, "catalog.getCircuit");
  await theirs.save.click();
  await expect(theirs.main.getByText(/^Saved at /)).toBeVisible();
  const [refuse] = (await theirs.stored()).transitions;
  const { id: rowId } = await made("rows.insert", {
    tableId,
    values: { name: "Bolts" },
  });
  await made("rows.transition", {
    tableId,
    rowId,
    transitionKey: refuse?.key,
  });

  // Mine over theirs: the row they refused is not approved without a word.
  const { main, save, state } = mine;
  await save.click();
  await expect(main.getByRole("alert")).toHaveText(SAVED);
  await main.getByRole("button", { name: "Save mine over it" }).click();
  // Typed while theirs is read, it stays, and the keyboard where it is.
  await state(2).fill("Approved by both");
  hear();
  const moved = main.getByLabel("Rows in “Refused” (1) move to");
  await expect(moved).toBeVisible();
  await expect(state(2)).toHaveValue("Approved by both");
  await expect(state(2)).toBeFocused();
  expect((await mine.stored()).states).toMatchObject([
    {},
    { label: "Refused" },
  ]);
  await moved.selectOption("New");
  await save.click();
  await expect(main.getByText(/^Saved at /)).toBeVisible();
  const { states, transitions } = await mine.stored();
  expect(states).toMatchObject([
    { label: "New" },
    { label: "Approved by both" },
  ]);
  // A rule that follows their step does not follow mine.
  expect(transitions).toMatchObject([
    { label: "Approve", fromStateKey: "new", toStateKey: states[1]?.key },
  ]);
  expect(transitions[0]?.key).not.toBe(refuse?.key);
  const rows = await read<{ rows: Array<{ tableurdb_status: string }> }>(
    page,
    "rows.read",
    { tableId },
  );
  expect(rows.rows.map((row) => row.tableurdb_status)).toEqual(["new"]);
});

test("rows left in a state the circuit has no longer are moved from its page", async ({
  page,
}) => {
  await signUpWithTable(page, "Left Behind");
  const { baseId, tableId } = placeOf(page);
  const { main, state, save, draw, stored } = circuitOf(page, tableId);
  await draw([
    ["new", "New"],
    ["done", "Done"],
  ]);
  await makingAs(page)("rows.insert", { tableId, values: { name: "Bolts" } });
  // As a version of before could leave them: no change does so now.
  const control = new pg.Client({ connectionString: journeysDatabaseUrl() });
  await control.connect();
  const found = await control.query<{ name: string }>(
    "select quote_ident(physical_name) as name from data_tables where id = $1",
    [tableId],
  );
  const name = found.rows[0]?.name ?? "";
  await control.query(`
    begin;
    alter table ${name} disable trigger user;
    update ${name} set tableurdb_status = 'new_state';
    alter table ${name} enable trigger user;
    commit;
  `);
  await control.end();

  await page.goto(`/b/${baseId}/t/${tableId}/circuit`);
  const moved = main.getByLabel("Rows in “new_state” (1) move to");
  await expect(moved).toBeVisible();
  await expect(save).toBeDisabled();
  // A state added meanwhile does not take them without a word.
  await main.getByRole("button", { name: "Add a state" }).click();
  await state(3).fill("Later");
  await expect(moved).toBeVisible();
  await moved.selectOption("Done");
  await save.click();
  await expect(main.getByText(/^Saved at /)).toBeVisible();
  await expect(moved).toHaveCount(0);
  expect((await stored()).states).toMatchObject([
    { key: "new", label: "New" },
    { key: "done", label: "Done" },
    { key: "new_state_2", label: "Later" },
  ]);
  const { rows } = await read<{ rows: Array<{ tableurdb_status: string }> }>(
    page,
    "rows.read",
    { tableId },
  );
  expect(rows.map((row) => row.tableurdb_status)).toEqual(["done"]);
});

test("what is typed while a colleague's circuit is read is saved with the rest", async ({
  page,
}) => {
  await signUpWithTable(page, "Typed Meanwhile");
  const { baseId, tableId } = placeOf(page);
  const { main, save, state, draw, stored } = circuitOf(page, tableId);
  await draw([["new", "New"]], []);
  await page.goto(`/b/${baseId}/t/${tableId}/circuit`);
  await expect(state(1)).toHaveValue("New");
  const names = async () => (await stored()).states.map(({ label }) => label);
  const over = main.getByRole("button", { name: "Save mine over it" });
  /** Mine refused, and theirs on its way to be saved over. */
  const conflict = async (theirs: string) => {
    await state(1).fill("Mine");
    const hear = await holdReads(page, "catalog.getCircuit");
    await draw([["new", theirs]], []);
    await save.click();
    await expect(main.getByRole("alert")).toHaveText(SAVED);
    await over.click();
    return hear;
  };
  let hear = await conflict("Theirs");
  await state(1).fill("Mine, and more");
  hear();
  await expect(main.getByText(/^Saved at /)).toBeVisible();
  await expect(state(1)).toHaveValue("Mine, and more");
  expect(await names()).toEqual(["Mine, and more"]);

  // Theirs saved once more since it was read: asked again, not written over.
  hear = await conflict("Theirs once");
  await page.route(
    "**/trpc/catalog.saveCircuit",
    async (route) => {
      await draw([["new", "Theirs twice"]], []);
      await route.continue();
    },
    { times: 1 },
  );
  hear();
  await expect.poll(names).toEqual(["Theirs twice"]);
  await expect(over).toBeEnabled();
  await expect(main.getByRole("alert")).toHaveText(SAVED);
  expect(await names()).toEqual(["Theirs twice"]);
  await main.getByRole("button", { name: "Drop mine and read theirs" }).click();
  await expect(state(1)).toHaveValue("Theirs twice");

  // Emptied meanwhile, a name is asked for, and nothing is saved.
  hear = await conflict("Theirs again");
  await state(1).fill("");
  hear();
  await expect(main.getByText("This cannot be empty.")).toBeVisible();
  await expect(state(1)).toBeFocused();
  expect(await names()).toEqual(["Theirs again"]);
});

test("what is typed in a field's window while it reads what is stored is not lost", async ({
  page,
}) => {
  await signUpWithTable(page, "Typed In Window");
  const { tableId } = placeOf(page);
  const dialog = page.getByRole("dialog", { name: "Edit field" });
  const label = dialog.getByLabel("Field name");
  const description = dialog.getByLabel("Description");
  const open = async (name: string) => {
    await page.getByRole("button", { name: `${name} field menu` }).click();
    await page.getByRole("menuitem", { name: "Edit field" }).click();
    await expect(label).toHaveValue(name);
  };
  const conflict = async (theirs: string) => {
    const held = await holdReads(page, "catalog.list");
    await makingAs(page)("catalog.updateColumn", {
      tableId,
      name: "status",
      config: { options: [{ name: theirs, color: "gray" }] },
    });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("alert")).toHaveText(SAVED);
    await dialog.getByRole("button", { name: "Save mine over it" }).click();
    return held;
  };
  await open("Status");
  await dialog.getByLabel("Option name").first().fill("Waiting");
  let hear = await conflict("Theirs");
  await description.fill("Where it stands");
  await label.fill("");
  hear();
  await expect(label).toHaveAttribute("aria-invalid", "true");
  await expect(label).toBeFocused();
  await label.fill("Stage");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  const bases = await read<
    Array<{ tables: Array<{ columns: Array<{ description: string }> }> }>
  >(page, "catalog.list", {});
  expect(
    bases.flatMap(({ tables }) =>
      tables.flatMap(({ columns }) => columns.map((one) => one.description)),
    ),
  ).toContain("Where it stands");

  // So is what is typed while the name put back is read.
  await open("Stage");
  hear = await holdReads(page, "catalog.list");
  await dialog
    .getByRole("listitem")
    .filter({ hasText: "Stage" })
    .last()
    .getByRole("button", { name: "Put this value back" })
    .click();
  await description.fill("Typed meanwhile");
  hear();
  await expect(label).toHaveValue("Status");
  await expect(description).toHaveValue("Typed meanwhile");

  // Another type taken meanwhile is the one whose conversion is looked at.
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("catalog.previewConversion")) {
      asked.push(decodeURIComponent(request.url()));
    }
  });
  await pickFieldType(page, dialog, "Text");
  hear = await conflict("Theirs again");
  await pickFieldType(page, dialog, "Long text");
  hear();
  await expect(dialog).toBeHidden();
  expect(asked.at(-1)).toContain('"fieldType":"long_text"');
});
