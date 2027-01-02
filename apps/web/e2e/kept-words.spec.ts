/**
 * What is being written is still there, or given back, whatever takes its
 * place on the screen: a phone that is turned, a session that ends.
 */
import pg from "pg";
import { expect, test, type Page } from "./journey";
import {
  accessibilityViolations,
  allSent,
  answered,
  clusterUrl,
  nextTotp,
  signUpWithTable,
} from "./setup.ts";

/** One call of the API as the page's own session. */
async function send<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

const UPRIGHT = { width: 390, height: 844 };
const ON_ITS_SIDE = { width: 844, height: 390 };
const GIVEN_BACK = "What you were typing was not saved.";

/** A table with a row, and where both are. */
async function withRow(page: Page, name: string) {
  const who = await signUpWithTable(page, name);
  const [path = "", baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Chair" }],
  });
  return { ...who, baseId, tableId, rowId: ids[0] ?? "", path };
}

test("a phone turned while one writes keeps what is written", async ({
  page,
}) => {
  const { tableId, rowId, path } = await withRow(page, "Tess Turner");
  const notice = page.getByText(GIVEN_BACK);
  await page.setViewportSize(UPRIGHT);

  // A field of a row's panel, which covers the page upright and stands beside
  // the rows on its side.
  await page.goto(`${path}?row=${rowId}`);
  const over = page.getByRole("dialog", { name: "Row details" });
  await over.getByRole("button", { name: "Edit Notes" }).click();
  await page.keyboard.type("Half a thought");
  let saved = answered(page, "rows.updateMany");
  await page.setViewportSize(ON_ITS_SIDE);
  await saved;
  await expect(over).toHaveCount(0);
  const beside = page.getByRole("complementary", { name: "Row details" });
  await expect(beside.getByText("Half a thought")).toBeVisible();

  // A change being proposed is more than a field: its dialog stays as it is.
  await beside.getByRole("tab", { name: "Proposals" }).click();
  await beside.getByRole("button", { name: "Propose a change" }).click();
  const proposing = page.getByRole("dialog", { name: "Propose a change" });
  await proposing.getByLabel("Name", { exact: true }).fill("Armchair");
  await proposing.getByLabel("Why (optional)").fill("The label says so.");
  for (const size of [UPRIGHT, ON_ITS_SIDE, UPRIGHT]) {
    await page.setViewportSize(size);
    await expect(proposing.getByLabel("Name", { exact: true })).toHaveValue(
      "Armchair",
    );
    await expect(proposing.getByLabel("Why (optional)")).toHaveValue(
      "The label says so.",
    );
  }
  await proposing.getByRole("button", { name: "Propose", exact: true }).click();
  await expect(proposing).toHaveCount(0);
  await expect(over.getByText("The label says so.")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // A cell of the grid, which upright gives its rows as cards.
  await page.setViewportSize(ON_ITS_SIDE);
  await beside.getByRole("button", { name: "Close", exact: true }).click();
  const cell = page.locator('[role="gridcell"][data-column="name"]').first();
  await cell.dblclick();
  await expect(cell.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Stool");
  saved = answered(page, "rows.updateMany");
  await page.setViewportSize(UPRIGHT);
  await saved;
  await expect(
    page.getByRole("list", { name: "Rows" }).getByText("Stool"),
  ).toBeVisible();

  // The texts of a form's builder: a panel on its side, a window upright.
  const { id: viewId } = await send<{ id: string }>(
    page,
    "catalog.createView",
    {
      tableId,
      name: "Ask",
      viewType: "form",
      config: { form: { title: "Ask", fields: [{ column: "name" }] } },
    },
  );
  await page.setViewportSize(ON_ITS_SIDE);
  await page.goto(`${path}/${viewId}`);
  const label = page.getByRole("textbox", { name: "Submit button label" });
  await label.click();
  await page.keyboard.type("Send it");
  saved = answered(page, "catalog.updateView");
  await page.setViewportSize(UPRIGHT);
  await saved;
  await expect(page.getByRole("button", { name: "Send it" })).toBeVisible();
  await page.getByRole("button", { name: "Form fields" }).click();
  await expect(label).toHaveValue("Send it");
  // The window stays as it is, and what is typed there is saved as it is left.
  const named = page.getByRole("textbox", { name: "Label for Name" });
  await named.click();
  await page.keyboard.type("Who you");
  await page.setViewportSize(ON_ITS_SIDE);
  await expect(named).toBeFocused();
  await page.keyboard.type(" are");
  saved = answered(page, "catalog.updateView");
  await page.keyboard.press("Tab");
  await saved;
  await page
    .getByRole("dialog", { name: "Form fields" })
    .getByRole("button", { name: "Close" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(named).toHaveValue("Who you are");
  await expect(notice).toHaveCount(0);
});

test("a row being made from a link stays there as the phone is turned", async ({
  page,
}) => {
  const { tableId, rowId, path } = await withRow(page, "Lena Linker");
  await send(page, "catalog.addRelation", {
    tableId,
    name: "parts",
    label: "Parts",
    kind: "many_to_many",
    targetTableId: tableId,
  });
  // A row of the other table is more than its name: its form is opened.
  await send(page, "catalog.addColumn", {
    tableId,
    name: "room",
    label: "Room",
    fieldType: "text",
    required: true,
  });
  const making = page.getByRole("dialog", { name: "New row in Samples" });
  const notes = making.getByLabel("Notes");
  /** Names a row no one made yet, and begins to fill it. */
  const begin = async (name: string) => {
    await page.keyboard.type(name);
    await page.getByRole("option", { name: `Create “${name}”` }).click();
    await making.getByLabel("Room").fill("Attic");
    await notes.fill(`All about the ${name}`);
  };

  // From the panel of a row, over the page upright and beside it on its side.
  await page.setViewportSize(UPRIGHT);
  await page.goto(`${path}?row=${rowId}`);
  const over = page.getByRole("dialog", { name: "Row details" });
  await over.getByRole("button", { name: "Edit Parts" }).first().click();
  await begin("Box");
  for (const size of [ON_ITS_SIDE, UPRIGHT, ON_ITS_SIDE]) {
    await page.setViewportSize(size);
    await expect(notes).toHaveValue("All about the Box");
  }
  let linked = answered(page, "rows.setLinks");
  await making.getByRole("button", { name: "Add the row" }).click();
  await linked;
  // The page takes its shape once the dialog is closed.
  await expect(over).toHaveCount(0);
  const beside = page.getByRole("complementary", { name: "Row details" });
  await expect(beside.getByText("Box", { exact: true })).toBeVisible();

  // From a cell of the grid, which upright gives its rows as cards.
  await beside.getByRole("button", { name: "Close", exact: true }).click();
  const row = page.getByRole("row").filter({
    has: page.getByText("Chair", { exact: true }),
  });
  await row.locator('[data-column="parts"]').first().click();
  await page.keyboard.press("Enter");
  await begin("Lid");
  await page.setViewportSize(UPRIGHT);
  await expect(notes).toHaveValue("All about the Lid");
  await expect(page.getByRole("grid")).toHaveCount(1);
  linked = answered(page, "rows.setLinks");
  await making.getByRole("button", { name: "Add the row" }).click();
  await linked;
  await expect(page.getByRole("list", { name: "Rows" })).toBeVisible();
  await expect(page.getByRole("grid")).toHaveCount(0);
  await page.goto(`${path}?row=${rowId}`);
  await expect(over.getByText("Lid", { exact: true })).toBeVisible();
  await expect(page.getByText(GIVEN_BACK)).toHaveCount(0);
});

test("a search goes on as the phone is turned", async ({ page }) => {
  const { tableId, path } = await withRow(page, "Sam Searcher");
  const { id: viewId } = await send<{ id: string }>(
    page,
    "catalog.createView",
    { tableId, name: "All", viewType: "grid" },
  );
  const { token } = await send<{ token: string }>(page, "catalog.createShare", {
    viewId,
  });
  for (const [address, search] of [
    [`${path}/${viewId}`, page.getByRole("main").getByLabel("Search").first()],
    [`/s/${token}`, page.getByLabel("Search")],
  ] as const) {
    await page.setViewportSize(UPRIGHT);
    await page.goto(address);
    await search.click();
    await page.keyboard.type("Ch");
    await page.setViewportSize(ON_ITS_SIDE);
    // The rows, cards upright, are a table on its side.
    await expect(
      page.getByRole("columnheader", { name: "Notes" }),
    ).toBeVisible();
    await expect(search).toBeFocused();
    await page.keyboard.type("air");
    await expect(search).toHaveValue("Chair");
  }
});

test("a step someone else takes leaves the reason one is writing", async ({
  page,
}) => {
  const { tableId, rowId, path } = await withRow(page, "Rita Reviewer");
  const state = (key: string, label: string, initial = false) => ({
    key,
    label,
    initial,
    writable: true,
    writableFields: null,
    delete: true,
    seal: false,
  });
  const step = (key: string, label: string, from: string, to: string) => ({
    key,
    label,
    from,
    to,
    reason: key === "pass",
    fields: [],
    signature: "none",
    fourEyes: false,
    roles: ["owner"],
    madeRoles: [],
  });
  await send(page, "catalog.saveCircuit", {
    tableId,
    circuit: {
      name: "Requests",
      states: [
        state("asked", "Asked", true),
        state("review", "In review"),
        state("accepted", "Accepted"),
      ],
      steps: [
        step("go", "Go", "asked", "review"),
        step("pass", "Accept", "review", "accepted"),
      ],
    },
    remap: { draft: "asked" },
  });
  await send(page, "rows.transition", { tableId, rowId, transitionKey: "go" });
  await page.goto(`${path}?row=${rowId}`);
  const status = page.getByRole("region", { name: "Row status" });
  await status.getByRole("button", { name: "Accept" }).click();
  const asked = page.getByRole("dialog", { name: "Accept" });
  const reason = asked.getByRole("textbox");
  await reason.fill("Written with care");
  await send(page, "rows.transition", {
    tableId,
    rowId,
    transitionKey: "pass",
    reason: "Mine came first",
  });
  // The step is no longer offered, and what asked for its reason stays.
  await expect(
    asked.getByText(
      "Someone moved this row on meanwhile: it is now “Accepted”.",
    ),
  ).toBeVisible();
  await expect(reason).toHaveValue("Written with care");
  await expect(reason).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);
  await asked.getByRole("button", { name: "Confirm" }).click();
  await expect(asked.getByRole("alert")).toBeVisible();
  await expect(reason).toHaveValue("Written with care");
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(asked).toHaveCount(0);
  await expect(status.getByRole("button", { name: "Accept" })).toHaveCount(0);
});

test("what one was writing when the session ended is there after signing in", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const { email, secret, baseId, tableId, rowId, path } = await withRow(
    page,
    "Wes Writer",
  );
  const control = new pg.Client({ connectionString: clusterUrl() });
  await control.connect();

  /** The session ends from another tab, unless `end` is how it does. */
  const fromElsewhere = async () => {
    await page.request.post("/trpc/auth.logout", { data: {} });
  };
  /** It is over, which the page hears of by what `press` sends. */
  const unheard = (press: () => Promise<void>) => async () => {
    await control.query(
      "delete from sessions where user_id = (select id from users where email = $1)",
      [email],
    );
    await press();
  };
  /** The session ends, and the same person signs in again. */
  const endAndReturn = async (words: string, end = fromElsewhere) => {
    await end();
    await page.waitForURL(/\/login/);
    await expect(page.getByLabel("Email")).toBeVisible();
    // Nothing of it on this page, which anyone may be reading, and which asks
    // before it is left.
    await expect(page.getByText(words)).toHaveCount(0);
    expect(await allSent(page)).toBe(false);
    // A code is taken once, and this journey needs several in a minute.
    await control.query(
      "update totp_secrets set last_step = null where user_id = (select id from users where email = $1)",
      [email],
    );
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill("correct-horse-battery");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByLabel(/code/i).first().fill(nextTotp(secret));
    await page.keyboard.press("Enter");
  };
  const main = page.getByRole("main");

  // A change being proposed.
  await page.goto(`${path}?row=${rowId}`);
  const panel = page.getByRole("complementary", { name: "Row details" });
  await panel.getByRole("tab", { name: "Proposals" }).click();
  await panel.getByRole("button", { name: "Propose a change" }).click();
  const proposing = page.getByRole("dialog", { name: "Propose a change" });
  await proposing.getByLabel("Name", { exact: true }).fill("Armchair");
  await proposing.getByLabel("Why (optional)").fill("The label says so.");
  await endAndReturn("Armchair");
  await expect(proposing.getByLabel("Name", { exact: true })).toHaveValue(
    "Armchair",
  );
  await expect(proposing.getByLabel("Why (optional)")).toHaveValue(
    "The label says so.",
  );
  await proposing.getByRole("button", { name: "Propose", exact: true }).click();
  await expect(proposing).toHaveCount(0);
  await expect(panel.getByText("The label says so.")).toBeVisible();
  expect(await allSent(page)).toBe(true);

  // An automation, but for the secrets typed in it, which are asked for again.
  await page.goto(`${path}/automations/new`);
  await main
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Tell the team");
  await main.getByLabel("When").selectOption({ label: "A row is updated" });
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Call a URL" });
  await main
    .getByLabel("URL", { exact: true })
    .fill("https://hook.example.org/");
  await main.getByRole("button", { name: "Add a secret" }).click();
  await main.getByLabel("Secret name").fill("KEY");
  await main.getByLabel("Host the secret is sent to").fill("hook.example.org");
  await main.getByLabel("Secret value").fill("not to be kept");
  await endAndReturn("Tell the team");
  await expect(
    main.getByRole("textbox", { name: "Name", exact: true }),
  ).toHaveValue("Tell the team");
  await expect(main.getByLabel("URL", { exact: true })).toHaveValue(
    "https://hook.example.org/",
  );
  await expect(main.getByLabel("Secret name")).toHaveValue("KEY");
  await expect(main.getByLabel("Secret value")).toHaveValue("");
  await expect(main.getByText(/type them again/)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Cancel" }).click();
  // Given up, it does not come back.
  await main.getByRole("button", { name: "New automation" }).click();
  await expect(
    main.getByRole("textbox", { name: "Name", exact: true }),
  ).toHaveValue("");
  expect(await allSent(page)).toBe(true);

  // A dashboard's text.
  const { id: dashboardId } = await send<{ id: string }>(
    page,
    "dashboards.create",
    { baseId, name: "Board" },
  );
  await page.goto(`/b/${baseId}/dashboards/${dashboardId}`);
  await main.getByRole("button", { name: "Add a widget" }).click();
  const widget = page.getByRole("dialog", { name: "Add a widget" });
  await widget.getByLabel("Type").selectOption({ label: "Text" });
  await widget.getByLabel("Title").fill("Read me");
  await widget.getByLabel("Text (optional)").fill("Once a **month**");
  await endAndReturn("Once a");
  await expect(widget.getByLabel("Title")).toHaveValue("Read me");
  await expect(widget.getByLabel("Text (optional)")).toHaveValue(
    "Once a **month**",
  );
  await widget.getByRole("button", { name: "Add", exact: true }).click();
  await expect(widget).toHaveCount(0);
  await expect(main.getByText("month", { exact: true })).toBeVisible();

  // Saved once the session was over, it is refused, and is there as well.
  await main.getByRole("button", { name: "Edit", exact: true }).click();
  await main.getByRole("button", { name: "Add a widget" }).click();
  await widget.getByLabel("Type").selectOption({ label: "Text" });
  await widget.getByLabel("Title").fill("Read me too");
  await endAndReturn(
    "Read me too",
    unheard(() =>
      widget.getByRole("button", { name: "Add", exact: true }).click(),
    ),
  );
  await expect(widget.getByLabel("Title")).toHaveValue("Read me too");
  await widget.getByRole("button", { name: "Add", exact: true }).click();
  await expect(widget).toHaveCount(0);
  await expect(main.getByText("Read me too")).toBeVisible();

  // A text of a form's builder, saved field by field, is given back to copy.
  const { id: viewId } = await send<{ id: string }>(
    page,
    "catalog.createView",
    {
      tableId,
      name: "Ask",
      viewType: "form",
      config: { form: { title: "Ask", fields: [{ column: "name" }] } },
    },
  );
  await page.goto(`${path}/${viewId}`);
  await page.getByRole("textbox", { name: "Submit button label" }).click();
  await page.keyboard.type("Send it");
  await endAndReturn("Send it");
  await expect(page.getByText("What you typed: Send it")).toBeVisible();
  // Left once the session was over, its save is refused.
  const about = page.getByRole("textbox", { name: "Form description" });
  await about.fill("Written with care");
  await endAndReturn(
    "Written with care",
    unheard(() => page.keyboard.press("Tab")),
  );
  await expect(
    page.getByText("What you typed: Written with care"),
  ).toBeVisible();
  await expect(about).toHaveValue("");
  await control.end();
});
