import { expect, test } from "./journey";
import pg from "pg";
import {
  accessibilityViolations,
  clusterUrl,
  holdReplies,
  MAKE_ADMINISTRATOR,
  makingAs,
  proveItIsYou,
  SAVED_MEANWHILE,
  signUpWithTable,
  uniqueStamp,
  watchPolicy,
} from "./setup";

// The journey's PostgreSQL holds TableurDB's catalog and, beside it, a
// client's database with an account of its own (ADR 0026).
const controlUrl = clusterUrl();

test("an administrator shows a client's tables in a base, read where they live", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  const stamp = uniqueStamp();
  const database = `e2e_erp_${stamp}`;
  const account = `e2e_reader_${stamp}`;
  const password = "reader-password-e2e";
  const server = new URL(controlUrl);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    await control.query(`create role ${account} login password '${password}'`);
    await control.query(`create database ${database}`);
    const erpUrl = new URL(controlUrl);
    erpUrl.pathname = `/${database}`;
    const erp = new pg.Client({ connectionString: erpUrl.toString() });
    await erp.connect();
    await erp.query(`
      create type invoice_status as enum ('draft', 'sent', 'paid');
      create table customers (id serial primary key, name varchar(120) not null);
      create table invoices (
        id bigint primary key,
        customer_id int references customers(id),
        amount numeric(14,2),
        status invoice_status not null default 'draft',
        rank int not null default 1
      );
      insert into customers (name) values ('Ada'), ('Bob');
      insert into invoices values
        (1001, 1, 120.50, 'paid'),
        (1002, 1, 99999999999.99, 'sent'),
        (1003, 2, 7.25, 'draft');
      grant select on customers, invoices to ${account};
    `);
    await erp.end();

    const { email } = await signUpWithTable(page, "Admin Sources");
    await control.query(MAKE_ADMINISTRATOR, [email]);

    await page.goto("/admin/sources");
    await page.getByRole("link", { name: "Add a source" }).click();
    // A source's connection is a page of its own (ADR 0191).
    await expect(page).toHaveURL(/\/admin\/sources\/new$/);
    const connection = page.getByRole("main");
    const dialog = page.getByRole("dialog");
    // The engine chosen sets the port, and an Oracle database is reached by
    // its service.
    const engine = connection.getByRole("group", { name: "Engine" });
    await engine.getByText("Oracle", { exact: true }).click();
    await expect(engine.getByRole("radio", { name: "Oracle" })).toBeChecked();
    await expect(connection.getByLabel("Port", { exact: true })).toHaveValue(
      "2484",
    );
    await expect(
      connection.getByLabel("Service name", { exact: true }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await engine.getByText("PostgreSQL", { exact: true }).click();
    await expect(
      engine.getByRole("radio", { name: "PostgreSQL" }),
    ).toBeChecked();
    await expect(connection.getByLabel("Port", { exact: true })).toHaveValue(
      "5432",
    );
    // Asked with nothing typed, the form says what it still needs under
    // the first field left empty, with the keyboard on it: its buttons are
    // never greyed without a word. The sentence goes once the field holds
    // something.
    const asked = connection.getByRole("alert");
    const firstTry = connection.getByRole("button", {
      name: "Test the connection",
    });
    const sourceName = connection.getByLabel("Name", { exact: true });
    await expect(firstTry).toBeEnabled();
    await firstTry.click();
    await expect(asked).toHaveText("Give the source a name.");
    await expect(sourceName).toBeFocused();
    await expect(sourceName).toHaveAttribute("aria-invalid", "true");
    expect(await accessibilityViolations(page)).toEqual([]);
    await sourceName.fill("ERP");
    await expect(asked).toHaveCount(0);
    await expect(sourceName).not.toHaveAttribute("aria-invalid", "true");
    await connection.getByRole("button", { name: "Save" }).click();
    await expect(asked).toHaveText("Give the database's name.");
    await expect(
      connection.getByLabel("Database", { exact: true }),
    ).toBeFocused();
    // A clear connection is asked first, and saying no leaves TLS on.
    const plaintext = connection.getByRole("checkbox", {
      name: /Allow an unencrypted connection/,
    });
    // It stays unticked until the risk is confirmed.
    await plaintext.click();
    const risk = page.getByRole("dialog", {
      name: "Connect without encryption?",
    });
    await expect(
      risk.getByText(/can read the password and every row/),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await risk.getByRole("button", { name: "Cancel" }).click();
    await expect(risk).toBeHidden();
    await expect(plaintext).not.toBeChecked();
    const certificate = connection.getByLabel("Certificate (optional)", {
      exact: true,
    });
    await expect(certificate).toBeVisible();
    // Confirmed, a clear connection has no certificate to ask; unticked,
    // TLS and its certificate come back.
    await plaintext.click();
    await risk
      .getByRole("button", { name: "Connect without encryption" })
      .click();
    await expect(plaintext).toBeChecked();
    await expect(certificate).toHaveCount(0);
    await plaintext.click();
    await expect(plaintext).not.toBeChecked();
    await expect(certificate).toBeVisible();
    await connection.getByLabel("Name", { exact: true }).fill(`ERP ${stamp}`);
    // What was typed is not lost by a page of the rail opened by mistake.
    await page
      .getByRole("navigation", { name: "Administration" })
      .getByRole("link", { name: "Sources" })
      .click();
    const leaving = page.getByRole("dialog", { name: "Leave without saving?" });
    await leaving.getByRole("button", { name: "Cancel" }).click();
    await expect(leaving).toBeHidden();
    await expect(page).toHaveURL(/\/admin\/sources\/new$/);
    await expect(connection.getByLabel("Name", { exact: true })).toHaveValue(
      `ERP ${stamp}`,
    );
    // Exact names: the read replica's fields are named after these.
    await connection.getByLabel("Database", { exact: true }).fill(database);
    await connection.getByLabel("Host", { exact: true }).fill(server.hostname);
    await connection.getByLabel("Port", { exact: true }).fill(server.port);
    await connection.getByLabel("Account", { exact: true }).fill(account);
    await connection.getByLabel("Password", { exact: true }).fill(password);
    await connection.getByRole("button", { name: "Save" }).click();
    // A change made in Administration asks for the proof (ADR 0073): the
    // source is saved once it is given.
    await proveItIsYou(page);
    await expect(page).toHaveURL(/\/admin\/sources$/);
    await expect(
      page.getByRole("cell", { name: `ERP ${stamp}`, exact: true }),
    ).toBeVisible();

    // Edited, the form is tried as it stands, not as it was saved, with
    // the password kept; then as it was.
    const line = page.getByRole("row", { name: new RegExp(`ERP ${stamp}`) });
    // What a source is opened and changed by is in view, its line wider
    // than the page or not.
    await expect(line.getByRole("button", { name: "Tables" })).toBeInViewport({
      ratio: 1,
    });
    await line.getByRole("link", { name: "Edit" }).click();
    const tried = connection.getByRole("button", {
      name: "Test the connection",
    });
    const name = connection.getByLabel("Database", { exact: true });
    await name.fill(`${database}_gone`);
    await tried.click();
    await expect(connection.getByRole("alert")).toHaveText(
      "Database not found on the source",
    );
    await name.fill(database);
    await tried.click();
    await expect(page.getByText(/^Connected \(version /)).toBeVisible();
    // A bound passed is said, under the name the field has.
    const most = connection.getByLabel("Connections at most", { exact: true });
    const bound = await most.inputValue();
    await most.fill("60");
    await tried.click();
    await expect(connection.getByRole("alert")).toHaveText(
      "Connections at most: a whole number from 1 to 50",
    );
    await most.fill(bound);
    // It connects, and the fields people add would have nowhere to go.
    const side = connection.getByLabel("Schema kept for TableurDB (optional)");
    await side.fill("no_such_schema");
    await tried.click();
    await expect(connection.getByRole("alert")).toHaveText(
      "The schema kept for TableurDB does not exist in the client's database: its administrator must create it",
    );
    await side.fill("");
    await tried.click();
    await expect(connection.getByRole("alert")).toHaveCount(0);
    // A read replica is another address: no saved password goes there.
    await connection.getByLabel("Replica host").fill(server.hostname);
    await expect(connection.getByLabel("Replica password")).toBeVisible();
    await expect(
      connection.getByText(/^Type it, even when it is the primary's/),
    ).toBeVisible();
    // Tried without it, the form asks for it under its field.
    await tried.click();
    await expect(connection.getByRole("alert")).toHaveText(
      "Type the replica's password.",
    );
    await expect(connection.getByLabel("Replica password")).toBeFocused();
    await connection.getByLabel("Replica password").fill(password);
    await expect(connection.getByRole("alert")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    await tried.click();
    await expect(page.getByText(/^Connected \(primary /)).toBeVisible();
    await connection.getByRole("button", { name: "Cancel" }).click();
    await expect(page).toHaveURL(/\/admin\/sources$/);

    // The administrator picks the tables; nothing shows by default.
    await page
      .getByRole("row", { name: new RegExp(`ERP ${stamp}`) })
      .getByRole("button", { name: "Tables" })
      .click();
    await dialog.getByLabel("Expose public.customers").check();
    await dialog.getByLabel("Expose public.invoices").check();
    // Tables ticked and not exposed yet are kept from a click beside.
    await page.mouse.click(4, 4);
    await dialog.getByRole("button", { name: "Expose 2 tables" }).click();
    await expect(page.getByText("2 tables added to Lab")).toBeVisible();
    await expect(dialog.getByLabel("Expose public.invoices")).toBeDisabled();
    await page.keyboard.press("Escape");

    // The sidebar names the database they live in, and leads to them.
    await page.goto("/");
    const sources = page.getByRole("region", { name: "Sources" });
    await sources
      .getByRole("button", { name: new RegExp(`ERP ${stamp}`) })
      .click();
    // Its name in the database shows on the link's hint, from the
    // keyboard as from the pointer.
    await sources.getByRole("link", { name: /^invoices/ }).focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("tooltip")).toHaveText("public.invoices");
    expect(await accessibilityViolations(page)).toEqual([]);

    // The base lists them; their rows come from the client's database.
    await page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Lab", exact: true })
      .click();
    await page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "invoices", exact: true })
      .click();
    const grid = page.getByRole("grid");
    await expect(grid.getByRole("gridcell", { name: /^amount: / })).toHaveCount(
      3,
    );
    // Only read until an administrator allows more: said beside its name.
    await expect(
      page.getByRole("button", { name: /public\.invoices.*Read only/ }),
    ).toBeVisible();
    // Exact numbers, as the client holds them (ADR 0023).
    await expect(
      grid.getByRole("gridcell", {
        name: /99[\s,.]?999[\s,.]?999[\s,.]?999[,.]99/,
      }),
    ).toBeVisible();
    // The foreign key is a link to the customer, by name.
    await expect(
      grid.getByRole("gridcell", { name: "customer_id: Ada" }).first(),
    ).toBeVisible();
    // Read-only: no new row, and cells say so.
    await expect(
      page.getByRole("button", { name: "Add a row", exact: true }),
    ).toHaveCount(0);
    await expect(
      grid.getByRole("gridcell", { name: /^status: / }).first(),
    ).toHaveAttribute("aria-readonly", "true");

    // Search runs in the client's database, on its enumeration too.
    await page.getByLabel("Search this view").fill("draft");
    await expect(grid.getByRole("gridcell", { name: /^amount: / })).toHaveCount(
      1,
    );

    // Kept in the view: each of its pages sorts the client's table by it.
    const sorted = await page.request.post("/trpc/catalog.updateView", {
      data: {
        viewId: new URL(page.url()).pathname.split("/").at(-1),
        patch: { sort: [{ column: "rank", direction: "desc" }] },
      },
    });
    expect(sorted.ok(), await sorted.text()).toBe(true);

    // Writes (ADR 0028): the DBA grants a column, an administrator enables
    // editing on the table, and a cell changes in the client's database.
    const grants = new pg.Client({ connectionString: erpUrl.toString() });
    await grants.connect();
    await grants.query(`grant update (amount) on invoices to ${account}`);
    await grants.end();
    await page.goto("/admin/sources");
    await page
      .getByRole("row", { name: new RegExp(`ERP ${stamp}`) })
      .getByRole("button", { name: "Tables" })
      .click();
    const invoices = dialog
      .getByRole("listitem")
      .filter({ hasText: "public.invoices" });
    // Its key has no index in the client's database: the page writes what
    // the DBA would run, and leaves it at that.
    await expect(
      invoices.getByText(/^No index on customer_id: /),
    ).toBeVisible();
    await expect(
      invoices.getByText(
        'create index concurrently "IX_invoices_customer_id" on "public"."invoices" ("customer_id");',
      ),
    ).toBeVisible();
    // Nor has what its view sorts by.
    await expect(
      invoices.getByText(/^No index on rank: each page of a view /),
    ).toBeVisible();
    await expect(
      invoices.getByText(
        'create index concurrently "IX_invoices_rank" on "public"."invoices" ("rank");',
      ),
    ).toBeVisible();
    await expect(dialog.getByText(/^No index on /)).toHaveCount(2);
    expect(await accessibilityViolations(page)).toEqual([]);
    // The account may not add rows: that switch stays off.
    await expect(invoices.getByLabel("Add rows")).toBeDisabled();
    const enabled = page.waitForResponse(
      (response) =>
        response.url().includes("admin.sources.setWrites") && response.ok(),
    );
    const edits = invoices.getByLabel("Edit rows");
    await edits.check();
    await enabled;
    // It moves at once, then shows what the server kept.
    await expect(edits).toBeEnabled();
    await expect(edits).toBeChecked();
    await page.keyboard.press("Escape");

    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Lab", exact: true })
      .click();
    await page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "invoices", exact: true })
      .click();
    const amount = grid.getByRole("gridcell", { name: /^amount: 7[,.]25$/ });
    await amount.click();
    const saved = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    await page.keyboard.type("8");
    await page.keyboard.press("Enter");
    await saved;
    // The status column was not granted: it stays read-only.
    await expect(
      grid.getByRole("gridcell", { name: /^status: / }).first(),
    ).toHaveAttribute("aria-readonly", "true");
    const check = new pg.Client({ connectionString: erpUrl.toString() });
    await check.connect();
    const stored = await check.query<{ amount: string }>(
      "select amount from invoices where id = 1003",
    );
    await check.end();
    expect(stored.rows[0]?.amount).toBe("8.00");

    // Fields of TableurDB's own beside the client's rows (ADR 0046). The
    // client's database chooses and orders its rows without them: such a
    // field's menu filters by it, and offers neither a sort nor a group,
    // where a field of the client's has both.
    const keep = async (field: Record<string, unknown>) => {
      const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
      const response = await page.request.post("/trpc/catalog.addColumn", {
        data: { tableId, ...field },
      });
      expect(response.ok(), await response.text()).toBe(true);
      await page.reload();
    };
    const entry = (name: string) =>
      page.getByRole("menuitem", { name, exact: true });
    const newView = async (kind: string) => {
      await page.getByRole("button", { name: "New view" }).click();
      await page.getByRole("menuitem", { name: kind }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Create", exact: true })
        .click();
    };
    await keep({
      label: "Mood",
      fieldType: "single_select",
      options: ["Calm", "Loud"],
    });
    await keep({ label: "Due", fieldType: "date" });
    await page.getByRole("button", { name: "Mood field menu" }).click();
    await expect(entry("Filter by this field")).toBeVisible();
    await expect(entry("Sort A → Z")).toHaveCount(0);
    await expect(entry("Group by this field")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "status field menu" }).click();
    await expect(entry("Sort A → Z")).toBeVisible();
    await expect(entry("Group by this field")).toBeVisible();
    await page.keyboard.press("Escape");

    // A kanban stacks the rows by the client's own list first, and offers
    // the customer a foreign key links each row to. A calendar and a
    // timeline have no date of the client's to place rows by, and say so:
    // each read "The rows could not be read".
    await newView("Kanban");
    const columnsBy = page.getByLabel("Columns by");
    await expect(columnsBy.locator("option")).toHaveText([
      "customer_id",
      "status",
    ]);
    await expect(columnsBy.locator("option:checked")).toHaveText("status");
    await expect(page.getByRole("region", { name: "paid" })).toBeVisible();
    await newView("Calendar");
    await expect(
      page.getByText(
        "A field kept in TableurDB cannot place the rows of a live client table on a calendar.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "A calendar needs a date field that the client's database holds.",
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add a field", exact: true }),
    ).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    await newView("Timeline");
    await expect(
      page.getByText(
        "A field kept in TableurDB cannot place the rows of a live client table on a timeline.",
      ),
    ).toBeVisible();

    // The customers have no list of their own: a kanban says what it
    // needs, and no longer asks for a field that would be kept as well.
    await page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "customers", exact: true })
      .click();
    await expect(
      grid.getByRole("gridcell", { name: "name: Ada" }),
    ).toBeVisible();
    await keep({
      label: "Mood",
      fieldType: "single_select",
      options: ["Calm", "Loud"],
    });
    // The client's own fields are only read there; the one kept beside them
    // is filled in, from the row's panel as from the grid.
    const customers = new URL(page.url());
    customers.searchParams.set("row", "1");
    await page.goto(customers.toString());
    const details = page.getByRole("complementary", { name: "Row details" });
    const editMood = details.getByRole("button", { name: "Edit Mood" });
    await expect(details).toContainText("Ada");
    await expect(
      details.getByRole("button", { name: "Edit name" }),
    ).toHaveCount(0);
    await editMood.focus();
    const kept = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    await page.keyboard.press("Enter");
    await page.getByRole("option", { name: "Calm" }).click();
    await kept;
    await expect(
      grid.getByRole("gridcell", { name: "Mood: Calm" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await newView("Kanban");
    await expect(
      page.getByText(
        "A field kept in TableurDB cannot arrange the rows of a live client table in columns.",
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        "A kanban needs a single select field, or a link to one row, that the client's database holds.",
      ),
    ).toBeVisible();
    expect(blocked).toEqual([]);
  } finally {
    // The server's pool still holds connections to the client's database.
    await control.query(`drop database if exists ${database} with (force)`);
    await control.query(`drop role if exists ${account}`);
    await control.end();
  }
});

test("an administrator keeps a new base's tables in a client's database", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  const stamp = uniqueStamp();
  const database = `e2e_home_${stamp}`;
  const account = `e2e_holder_${stamp}`;
  const password = "holder-password-e2e";
  const server = new URL(controlUrl);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  const homeUrl = new URL(controlUrl);
  homeUrl.pathname = `/${database}`;
  // Whether a schema is in the client's database, read by its owner.
  const schemas = async (name: string) => {
    const client = new pg.Client({ connectionString: homeUrl.toString() });
    await client.connect();
    try {
      const found = await client.query(
        "select count(*)::int as n from information_schema.schemata where schema_name = $1",
        [name],
      );
      return (found.rows[0] as { n: number }).n;
    } finally {
      await client.end();
    }
  };
  try {
    // The account may create a schema there, and is no superuser.
    await control.query(`create role ${account} login password '${password}'`);
    await control.query(`create database ${database}`);
    await control.query(`grant create on database ${database} to ${account}`);
    const { email } = await signUpWithTable(page, "Admin Home");
    await control.query(MAKE_ADMINISTRATOR, [email]);

    await page.goto("/admin/sources");
    await page.getByRole("link", { name: "Add a source" }).click();
    const connection = page.getByRole("main");
    const dialog = page.getByRole("dialog");
    await connection
      .getByRole("group", { name: "Engine" })
      .getByText("PostgreSQL", { exact: true })
      .click();
    await connection.getByLabel("Name", { exact: true }).fill(`Home ${stamp}`);
    await connection.getByLabel("Database", { exact: true }).fill(database);
    await connection.getByLabel("Host", { exact: true }).fill(server.hostname);
    await connection.getByLabel("Port", { exact: true }).fill(server.port);
    await connection.getByLabel("Account", { exact: true }).fill(account);
    await connection.getByLabel("Password", { exact: true }).fill(password);
    await connection.getByRole("button", { name: "Save" }).click();
    await proveItIsYou(page);
    await expect(page).toHaveURL(/\/admin\/sources$/);

    // A new base whose tables live in that source: no starting point.
    await page.goto("/");
    await page.getByRole("button", { name: "New base" }).first().click();
    const main = page.getByRole("main");
    await main
      .getByLabel("Where the tables live")
      .selectOption({ label: `Home ${stamp}` });
    await expect(main.getByRole("radio")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    await main.getByRole("button", { name: "Next", exact: true }).click();
    await main.getByLabel("Base name").fill("Held");
    await main.getByRole("button", { name: "Create", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Held", level: 1 }),
    ).toBeVisible();
    // The workspace's item holds every base in it. The row is the link's
    // nearest list item, so a sibling base's menu is not this one's.
    const heldRow = page
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Held", exact: true })
      .locator("xpath=ancestor::li[1]");
    await heldRow.getByRole("button", { name: "Add a table" }).click();
    await dialog.getByLabel("Table name").fill("Lines");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    const grid = page.getByRole("grid");
    await grid.waitFor();

    // A row added from its form, then typed over in the grid: both land
    // in the client's table.
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    const form = page.getByRole("dialog", { name: "New row" });
    await form.getByLabel("Name", { exact: true }).fill("first line");
    await form.getByRole("button", { name: "Add the row" }).click();
    await expect(form).toBeHidden();
    const cell = grid.locator('[role="gridcell"][data-column="name"]').first();
    await expect(cell).toContainText("first line");
    await cell.click();
    const saved = page.waitForResponse(
      (response) => response.url().includes("rows.updateMany") && response.ok(),
    );
    await page.keyboard.type("edited line");
    await page.keyboard.press("Enter");
    await saved;
    const held = await control.query<{
      schema: string;
      table: string;
    }>(
      `select b.home_schema as schema, t.external_name as table
       from bases b join data_tables t on t.base_id = b.id
       where b.name = 'Held' and t.name = 'Lines'
       order by b.created_at desc limit 1`,
    );
    const { schema, table } = held.rows[0] ?? { schema: "", table: "" };
    await expect
      .poll(async () => {
        const client = new pg.Client({ connectionString: homeUrl.toString() });
        await client.connect();
        try {
          const rows = await client.query(
            `select name from "${schema}"."${table}"`,
          );
          return rows.rows.map((row: { name: string }) => row.name);
        } finally {
          await client.end();
        }
      })
      .toEqual(["edited line"]);

    // Deleted, the base leaves its schema; deleted for good with the
    // schema's name typed, the schema goes too.
    await heldRow.getByRole("button", { name: "Actions for Held" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const confirm = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(confirm).toContainText(schema);
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(confirm).toBeHidden();
    expect(await schemas(schema)).toBe(1);
    await page.goto("/");
    await page.getByRole("button", { name: "Delete Held permanently" }).click();
    const purge = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    const typed = purge.getByLabel("Schema name, to remove it there too");
    await typed.fill("agnotthisone");
    await purge.getByRole("button", { name: "Delete permanently" }).click();
    await expect(purge).toBeVisible();
    expect(await schemas(schema)).toBe(1);
    await typed.fill(schema);
    await purge.getByRole("button", { name: "Delete permanently" }).click();
    await expect.poll(() => schemas(schema), { timeout: 30_000 }).toBe(0);
    expect(blocked).toEqual([]);
  } finally {
    await control.query(`drop database if exists ${database} with (force)`);
    await control.query(`drop role if exists ${account}`);
    await control.end();
  }
});

test("a source of many tables is searched, and what was ticked is kept", async ({
  page,
}) => {
  const stamp = uniqueStamp();
  const database = `e2e_many_${stamp}`;
  const account = `e2e_many_${stamp}`;
  const password = "reader-password-e2e";
  const server = new URL(controlUrl);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    await control.query(`create role ${account} login password '${password}'`);
    await control.query(`create database ${database}`);
    const manyUrl = new URL(controlUrl);
    manyUrl.pathname = `/${database}`;
    const many = new pg.Client({ connectionString: manyUrl.toString() });
    await many.connect();
    for (let n = 1; n <= 40; n += 1) {
      const name = `sheet_${String(n).padStart(2, "0")}`;
      await many.query(
        `create table ${name} (id int primary key, changed_at timestamptz not null default now()); grant select on ${name} to ${account}`,
      );
    }
    await many.end();

    const { email } = await signUpWithTable(page, "Admin Many");
    await control.query(MAKE_ADMINISTRATOR, [email]);
    await page.goto("/admin/sources/new");
    const connection = page.getByRole("main");
    for (const [label, value] of [
      ["Name", `Many ${stamp}`],
      ["Database", database],
      ["Host", server.hostname],
      ["Port", server.port],
      ["Account", account],
      ["Password", password],
    ] as const) {
      await connection.getByLabel(label, { exact: true }).fill(value);
    }
    await connection.getByRole("button", { name: "Save" }).click();
    await proveItIsYou(page);
    await page
      .getByRole("row", { name: new RegExp(`Many ${stamp}`) })
      .getByRole("button", { name: "Tables" })
      .click();
    const dialog = page.getByRole("dialog");
    // The button is in view over a list longer than the dialog.
    const expose = dialog.getByRole("button", { name: /^Expose \d+ table/ });
    await expect(expose).toBeInViewport({ ratio: 1 });
    await dialog.getByLabel("Expose public.sheet_02").check();
    const search = dialog.getByLabel("Find a table by its schema or name");
    await search.fill("sheet_39");
    await page.keyboard.press("Enter");
    await expect(dialog.getByLabel("Expose public.sheet_02")).toHaveCount(0);
    await dialog.getByLabel("Expose public.sheet_39").check();
    await expect(expose).toHaveText("Expose 2 tables");
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Show the list" }).click();
    await expect(dialog.getByLabel("Expose public.sheet_02")).toBeChecked();
    await expose.click();
    await expect(page.getByText("2 tables added to Lab")).toBeVisible();
    await expect(dialog.getByLabel("Expose public.sheet_39")).toBeDisabled();

    // Someone else sets its copy from another window: what is changed here
    // leaves the rest as they set it, and copies no table put back live.
    await search.fill("sheet_39");
    await page.keyboard.press("Enter");
    const sheet = dialog
      .getByRole("listitem")
      .filter({ hasText: "public.sheet_39" });
    const reading = sheet.getByLabel("Reading");
    const pace = sheet.getByLabel("Interval in minutes");
    await reading.selectOption({ label: "Copy in TableurDB" });
    await expect(pace).toHaveValue("15");
    const { rows: declared } = await control.query<{ id: string }>(
      `select t.id from data_tables as t join sources as s on s.id = t.source_id
        where s.name = $1 and t.external_name = 'sheet_39'`,
      [`Many ${stamp}`],
    );
    const tableId = declared[0]?.id ?? "";
    const copy = async () =>
      (
        await control.query<Record<string, unknown>>(
          `select interval_minutes as pace, sync_mode as mode,
                  change_column as by, full_every as whole
             from external_syncs where table_id = $1`,
          [tableId],
        )
      ).rows[0];
    const colleague = (part: object) =>
      makingAs(page)("admin.sources.setSync", { tableId, ...part });
    const change = async (minutes: string) => {
      await pace.fill(minutes);
      const answer = page.waitForResponse("**/trpc/admin.sources.setSync**");
      await page.keyboard.press("Tab");
      await answer;
    };
    let hear = await holdReplies(page, /^admin\.sources\.exposures$/);
    const theirs = { mode: "incremental", by: "changed_at", whole: 6 };
    await colleague({
      syncMode: "incremental",
      changeColumn: "changed_at",
      fullEvery: 6,
    });
    await change("30");
    await hear();
    expect(await copy()).toEqual({ pace: 30, ...theirs });
    await expect(sheet.getByLabel("Change column")).toHaveValue("changed_at");
    expect(await accessibilityViolations(page)).toEqual([]);
    hear = await holdReplies(page, /^admin\.sources\.exposures$/);
    await colleague({ intervalMinutes: null });
    await change("45");
    await hear();
    await expect(page.getByText(SAVED_MEANWHILE)).toBeVisible();
    await expect(reading).toHaveValue("live");
    expect(await copy()).toBeUndefined();

    // A search is no text to lose: the dialog closes without asking.
    await search.fill("sheet_38");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await control.query(`drop database if exists ${database} with (force)`);
    await control.query(`drop role if exists ${account}`);
    await control.end();
  }
});
