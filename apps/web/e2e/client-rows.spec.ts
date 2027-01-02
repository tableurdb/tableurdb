import { expect, test, type Page } from "./journey";
import pg from "pg";
import {
  accessibilityViolations,
  clusterUrl,
  MAKE_ADMINISTRATOR,
  savedHere,
  signUpWithTable,
  uniqueStamp,
  watchPolicy,
} from "./setup";

// The journey's PostgreSQL holds TableurDB's catalog and, beside it, a
// client's database with an account of its own (ADR 0026).
const controlUrl = clusterUrl();

type Reply = {
  status: number;
  body: {
    result?: { data?: unknown };
    error?: { data?: { reason?: { code?: string } } };
  };
};

/** Calls a tRPC mutation from the page, with its session. */
async function call(page: Page, path: string, input: unknown): Promise<Reply> {
  return page.evaluate(
    async ([path, input]) => {
      const response = await fetch(`/trpc/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      return {
        status: response.status,
        body: (await response.json()) as Reply["body"],
      };
    },
    [path, input] as const,
  );
}

function ok(reply: Reply): unknown {
  expect(reply.status, JSON.stringify(reply.body).slice(0, 300)).toBe(200);
  return reply.body.result?.data;
}

test("a client's rows: locked, signed, told when changed elsewhere, in a circuit of their own, read from a copy, and charted", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const blocked = watchPolicy(page);
  const stamp = uniqueStamp();
  const database = `e2e_rows_${stamp}`;
  const account = `e2e_rows_${stamp}`;
  const password = "reader-password-e2e";
  const server = new URL(controlUrl);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  const erpUrl = new URL(controlUrl);
  erpUrl.pathname = `/${database}`;
  const outside = async (statement: string) => {
    const erp = new pg.Client({ connectionString: erpUrl.toString() });
    await erp.connect();
    const answer = await erp.query<Record<string, unknown>>(statement);
    await erp.end();
    return answer;
  };
  try {
    await control.query(`create role ${account} login password '${password}'`);
    await control.query(`create database ${database}`);
    await outside(`
      create table orders (
        id int primary key,
        customer varchar(40) not null,
        stage varchar(20) not null,
        amount numeric(12,2)
      );
      insert into orders values
        (1, 'Ada', 'won', 1200.00), (2, 'Bob', 'won', 300.50),
        (3, 'Cy', 'lost', 80.00), (4, 'Di', 'open', 45.25);
      create table parcels (
        order_id int, box varchar(10), content varchar(40),
        primary key (order_id, box)
      );
      insert into parcels values (1, 'A&1', 'Pencils'), (1, 'B#2', 'Rulers');
      create table codes (code varchar(20) primary key, label varchar(40));
      insert into codes values ('', 'No code'), ('B' || chr(13), 'From a file');
      create table vans (id int primary key, name varchar(10) not null);
      insert into vans values (1, 'Red'), (2, 'Blue'), (3, 'Green');
      create table rounds (
        id int primary key, day varchar(10), van_id int references vans (id)
      );
      insert into rounds values
        (1, 'Monday', 1), (2, 'Tuesday', 3), (3, 'Friday', 1);
      create table visits (
        id int generated always as identity primary key, place varchar(20)
      );
      grant select, insert, update on orders, parcels, codes, vans, rounds,
        visits to ${account};
      grant delete on orders, visits to ${account};
    `);

    // An administrator declares the source and shows the table in a base.
    const { email } = await signUpWithTable(page, "Admin Rows");
    await control.query(MAKE_ADMINISTRATOR, [email]);
    const baseId = (
      await control.query<{ id: string }>(
        "select r.scope_id as id from attributions r join users u on u.id = r.user_id where u.email = $1 and r.scope = 'base' and r.role = 'owner'",
        [email],
      )
    ).rows[0]?.id;
    // A change made in Administration asks for the proof (ADR 0073): the
    // journey calls the server itself, so it gives it itself.
    ok(await call(page, "admin.stepUp", { password: "correct-horse-battery" }));
    const source = ok(
      await call(page, "admin.sources.create", {
        name: `Rows ${stamp}`,
        engine: "postgres",
        host: server.hostname,
        port: Number(server.port),
        database,
        username: account,
        password,
      }),
    ) as { id: string };
    const exposed = ok(
      await call(page, "admin.sources.expose", {
        sourceId: source.id,
        baseId,
        tables: [
          { schema: "public", name: "orders" },
          { schema: "public", name: "parcels" },
          { schema: "public", name: "codes" },
          { schema: "public", name: "vans" },
          { schema: "public", name: "rounds" },
          { schema: "public", name: "visits" },
        ],
      }),
    ) as { tableIds: string[] };
    const tableId = exposed.tableIds[0] ?? "";
    const codesId = exposed.tableIds[2] ?? "";
    const roundsId = exposed.tableIds[4] ?? "";
    for (const written of [tableId, codesId, roundsId]) {
      ok(
        await call(page, "admin.sources.setWrites", {
          tableId: written,
          update: true,
          insert: false,
          delete: false,
        }),
      );
    }

    // A link is the client's own key: undone and redone while it holds what
    // the step left there, and left as it is once it was changed or emptied.
    const bar = page.getByRole("main");
    const undo = bar.getByLabel("Undo", { exact: true });
    const changed = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: /changed in the client's database/ });
    const vans = async () =>
      (await outside("select van_id as van from rounds order by id")).rows.map(
        ({ van }) => van,
      );
    await page.goto(`/b/${baseId ?? ""}/t/${roundsId}`);
    const van = page.locator('[role="gridcell"][data-column="van_id"]').first();
    await van.click();
    await page.keyboard.press("Enter");
    await page.getByRole("option", { name: /Blue/ }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(van).toContainText("Blue");
    await expect.poll(vans).toEqual([2, 3, 1]);
    await undo.click();
    await expect.poll(vans).toEqual([1, 3, 1]);
    await bar.getByLabel("Redo", { exact: true }).click();
    await expect.poll(vans).toEqual([2, 3, 1]);
    await expect(changed).toHaveCount(0);
    await outside("update rounds set van_id = null where id = 1");
    await undo.click();
    await expect(changed).toHaveCount(1);
    expect(await vans()).toEqual([null, 3, 1]);

    // Where the client's database numbers the rows, one put back has another
    // number: every step made before goes on with it, back and forth.
    const visitsId = exposed.tableIds[5] ?? "";
    ok(
      await call(page, "admin.sources.setWrites", {
        tableId: visitsId,
        update: true,
        insert: true,
        delete: true,
      }),
    );
    const visits = async () =>
      (await outside("select id, place from visits")).rows.map(
        ({ id, place }) => `${String(id)} ${String(place)}`,
      );
    const redo = bar.getByLabel("Redo", { exact: true });
    await page.goto(`/b/${baseId ?? ""}/t/${visitsId}`);
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    const visit = page.getByRole("dialog", { name: "New row" });
    await visit.getByLabel("place", { exact: true }).fill("Port");
    await visit.getByRole("button", { name: "Add the row" }).click();
    await expect.poll(visits).toEqual(["1 Port"]);
    await page.getByRole("gridcell", { name: "place: Port" }).click();
    await page.keyboard.type("Station");
    await page.keyboard.press("Enter");
    await expect.poll(visits).toEqual(["1 Station"]);
    await page
      .getByRole("gridcell", { name: "place: Station" })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete row" }).click();
    await expect.poll(visits).toEqual([]);
    for (const held of [["2 Station"], ["2 Port"], []]) {
      await undo.click();
      await expect.poll(visits).toEqual(held);
    }
    for (const held of [["3 Port"], ["3 Station"], []]) {
      await redo.click();
      await expect.poll(visits).toEqual(held);
    }

    // So is a card carried on a board by that link.
    const board = ok(
      await call(page, "catalog.createView", {
        tableId: roundsId,
        name: "Board",
        viewType: "kanban",
        config: { stackColumn: "van_id" },
      }),
    ) as { id: string };
    await page.goto(`/b/${baseId ?? ""}/t/${roundsId}/${board.id}`);
    await page.getByRole("button", { name: "Actions for 2" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: /Red/ }).click();
    await expect.poll(vans).toEqual([null, 1, 1]);
    await undo.click();
    await expect.poll(vans).toEqual([null, 3, 1]);
    await expect(changed).toHaveCount(0);

    // A link to a row whose key is two columns, as a message carries it.
    const parcel = encodeURIComponent('[1, "B#2"]');
    await page.goto(
      `/b/${baseId ?? ""}/t/${exposed.tableIds[1] ?? ""}?row=${parcel}`,
    );
    await expect(
      page.getByRole("complementary", { name: "Row details" }),
    ).toContainText("Rulers");

    // A row whose key is an empty text opens as the others do, from the grid
    // and from its address, and is written in.
    await page.goto(`/b/${baseId ?? ""}/t/${codesId}`);
    for (const [was, now] of [
      ["No code", "None yet"],
      ["From a file", "Typed"],
    ] as const) {
      await page.getByRole("gridcell", { name: `label: ${was}` }).click();
      await page.keyboard.type(now);
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("gridcell", { name: `label: ${now}` }),
      ).toBeVisible();
    }
    await expect
      .poll(async () =>
        (await outside("select label from codes order by code")).rows.map(
          (row) => row.label,
        ),
      )
      .toEqual(["None yet", "Typed"]);
    await page.goto(`/b/${baseId ?? ""}/t/${codesId}?row=`);
    await expect(
      page.getByRole("complementary", { name: "Row details" }),
    ).toContainText("None yet");
    expect(await accessibilityViolations(page)).toEqual([]);

    // What is written in its cell goes on there once it is out of sight.
    await outside(
      "insert into codes select 'Z' || n, 'Code ' || n from generate_series(100, 250) n",
    );
    await page.goto(`/b/${baseId ?? ""}/t/${codesId}`);
    const written = page.getByRole("gridcell", { name: "label: None yet" });
    await written.click();
    await page.keyboard.type("Still");
    await page.mouse.wheel(0, 3_000);
    await expect(
      page.getByRole("gridcell", { name: "label: Code 190" }),
    ).toBeVisible();
    await page.keyboard.type(" here");
    await page.keyboard.press("Enter");
    await expect
      .poll(
        async () =>
          (await outside("select label from codes where code = ''")).rows[0]
            ?.label,
      )
      .toBe("Still here");

    // Statuses (ADR 0033): submitted, then locked from the row's panel.
    await page.goto(`/b/${baseId ?? ""}/t/${tableId}?row=1`);
    const panel = page.getByRole("complementary", {
      name: "Row details",
    });
    const status = panel.getByRole("region", { name: "Row status" });
    // A draft says nothing: it is submitted from the panel's menu.
    await expect(status).toHaveCount(0);
    const submit = async () => {
      await panel.getByRole("button", { name: "More actions" }).click();
      await page
        .getByRole("menuitem", { name: "Submit the row for review" })
        .click();
    };
    await submit();
    await expect(status).toContainText("Submitted");
    await status.getByRole("button", { name: "Lock" }).click();
    await expect(status).toContainText("Locked");

    // Another application changes the locked row: signing finds it and
    // refuses, and the row says what moved.
    await outside("update orders set amount = 1250.00 where id = 1");
    await status.getByRole("button", { name: "Sign" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Meaning").fill("Approuvé");
    await dialog.getByLabel("Password").fill("correct-horse-battery");
    await dialog.getByRole("button", { name: "Sign" }).click();
    await expect(
      page.getByText(/changed outside TableurDB since it was sealed/).first(),
    ).toBeVisible();
    // The row cannot be signed now: said in the dialog, which keeps the
    // meaning and never the password.
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByLabel("Meaning")).toHaveValue("Approuvé");
    await expect(dialog.getByLabel("Password")).toHaveValue("");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(status.getByRole("alert")).toContainText("amount", {
      timeout: 30_000,
    });

    // Put back, locked again by an owner, then signed.
    await outside("update orders set amount = 1200.00 where id = 1");
    await status.getByRole("button", { name: "Unlock" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Unlock" })
      .click();
    await expect(status).toHaveCount(0);
    await submit();
    await status.getByRole("button", { name: "Lock" }).click();
    await expect(status).toContainText("Locked");
    await status.getByRole("button", { name: "Sign" }).click();
    await dialog.getByLabel("Meaning").fill("Approuvé");
    await dialog.getByLabel("Password").fill("correct-horse-battery");
    await dialog.getByRole("button", { name: "Sign" }).click();
    await expect(status).toContainText("Signed by Admin Rows");

    // The table's own circuit (ADR 0137): unlocked first, as a sealed row
    // keeps its state, then a review that keeps a row from changing.
    await status.getByRole("button", { name: "Unlock" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Unlock" })
      .click();
    await expect(status).toHaveCount(0);
    await page.goto(`/b/${baseId ?? ""}/t/${tableId}`);
    await page.getByRole("button", { name: "Rules", exact: true }).click();
    await page.getByRole("menuitem", { name: "Status circuit" }).click();
    const editor = page.getByRole("main");
    await expect(
      editor.getByText(/This table lives in a client's database/),
    ).toBeVisible();
    await editor.getByLabel("Start from").selectOption("simple_review");
    await expect(editor.getByLabel("Name of state 2")).toHaveValue("In review");
    expect(await accessibilityViolations(page)).toEqual([]);
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(savedHere(editor)).toBeVisible();
    await page.goto(`/b/${baseId ?? ""}/t/${tableId}?row=2`);
    await submit();
    await expect(status).toContainText("In review");
    const customer = (
      await control.query<{ name: string }>(
        "select name from data_columns where table_id = $1 and physical_name = 'customer'",
        [tableId],
      )
    ).rows[0]?.name;
    const edit = await call(page, "rows.updateMany", {
      tableId,
      updates: [{ rowId: "2", values: { [customer ?? ""]: "Bea" } }],
    });
    expect(edit.body.error?.data?.reason?.code).toBe("row_locked");
    // The grid does not offer it either: it says so, and asks nothing.
    const refused: string[] = [];
    const noteRefusal = (response: {
      status: () => number;
      url: () => string;
    }) => {
      if (response.status() >= 400) refused.push(response.url());
    };
    page.on("response", noteRefusal);
    await page.getByRole("gridcell", { name: "Bob" }).dblclick();
    await expect(page.getByText("Row locked").first()).toBeVisible();
    await page.waitForTimeout(300);
    page.off("response", noteRefusal);
    expect(refused).toEqual([]);
    await status.getByRole("button", { name: "Approve" }).click();
    await expect(status).toContainText("Approved");

    // A row takes its key when it is added and keeps it: the cell is read.
    // Added under the key of one that another program deleted, it starts with
    // nothing of it, and its history gives what was said of that one.
    ok(
      await call(page, "rows.addComment", {
        tableId,
        rowId: "4",
        body: "Di pays late",
      }),
    );
    await outside("delete from orders where id = 4");
    ok(
      await call(page, "admin.sources.setWrites", {
        tableId,
        update: true,
        insert: true,
        delete: false,
      }),
    );
    await page.goto(`/b/${baseId ?? ""}/t/${tableId}`);
    const cells = page.getByRole("grid");
    await expect(
      cells.getByRole("gridcell", { name: "id: 1", exact: true }),
    ).toHaveAttribute("aria-readonly", "true");
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    const form = page.getByRole("dialog", { name: "New row" });
    for (const [name, value] of [
      ["id", "4"],
      ["customer", "Flo"],
      ["stage", "open"],
      ["amount", "45.25"],
    ] as const) {
      await form.getByLabel(name, { exact: true }).fill(value);
    }
    await form.getByRole("button", { name: "Add the row" }).click();
    await expect(form).toBeHidden();
    await page.goto(`/b/${baseId ?? ""}/t/${tableId}?row=4`);
    await expect(panel).toContainText("Flo");
    await panel.getByRole("tab", { name: "History" }).click();
    const history = panel.getByRole("tabpanel", { name: "History" });
    await expect(history).toContainText(
      "added the row under the key of one that was gone",
    );
    await expect(history).toContainText("Di pays late");

    // Deleted from here, the row leaves the client's database, and comes back
    // by the undo of its notice, then from the table's trash.
    const allowed = async (insert: boolean, remove: boolean) => {
      ok(
        await call(page, "admin.sources.setWrites", {
          tableId,
          update: true,
          insert,
          delete: remove,
        }),
      );
      await page.goto(`/b/${baseId ?? ""}/t/${tableId}`);
    };
    const atClient = async () =>
      (await outside("select customer, amount from orders where id = 4")).rows;
    const flo = cells.getByRole("gridcell", {
      name: "customer: Flo",
      exact: true,
    });
    const deleteFlo = async () => {
      await flo.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Delete row" }).click();
    };
    const gone = page
      .getByRole("listitem")
      .filter({ hasText: "1 row deleted from the client's database" });
    await allowed(true, true);
    await deleteFlo();
    await expect(flo).toHaveCount(0);
    expect(await atClient()).toEqual([]);
    await gone.getByRole("button", { name: "Undo" }).click();
    await expect(flo).toBeVisible();
    expect(await atClient()).toEqual([{ customer: "Flo", amount: "45.25" }]);
    await deleteFlo();
    await expect(flo).toHaveCount(0);
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await page.getByRole("menuitem", { name: "Row trash" }).click();
    const trash = page.getByRole("dialog", { name: "Row trash" });
    await expect(trash).toContainText("go back to the connected database");
    await trash.getByRole("listitem").getByRole("checkbox").check();
    expect(await accessibilityViolations(page)).toEqual([]);
    await trash.getByRole("button", { name: "Restore" }).click();
    await expect(trash).toContainText("The trash is empty.");
    await trash
      .getByRole("button", { name: "Close" })
      .filter({ hasText: "Close" })
      .click();
    await expect(flo).toBeVisible();
    expect(await atClient()).toEqual([{ customer: "Flo", amount: "45.25" }]);

    // Where the table takes no new row, nothing would bring it back: asked
    // first, and left where it is on a no.
    await allowed(false, true);
    await expect(flo).toBeVisible();
    await deleteFlo();
    const forGood = page.getByRole("dialog", {
      name: "Delete 1 row for good?",
    });
    expect(await accessibilityViolations(page)).toEqual([]);
    await forGood.getByRole("button", { name: "Cancel" }).click();
    await expect(forGood).toBeHidden();
    await expect(flo).toBeVisible();
    expect(await atClient()).toHaveLength(1);
    await allowed(true, false);

    // The DBA takes that key away: the table is read, and says why and what
    // to do above its rows, on a phone too, until they have another.
    await outside("alter table orders drop constraint orders_pkey");
    await page.goto("/admin/sources");
    await page
      .getByRole("row", { name: new RegExp(`Rows ${stamp}`) })
      .getByRole("button", { name: "Tables" })
      .click();
    const shown = page
      .getByRole("dialog")
      .getByRole("listitem")
      .filter({ hasText: "public.orders" });
    await shown.getByRole("button", { name: "Refresh fields" }).click();
    const keyless =
      /^Read-only: this table has no primary key any more, .* goes by id\./;
    await expect(shown.getByText(keyless)).toBeVisible();
    await expect(shown.getByLabel("Edit rows")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/b/${baseId ?? ""}/t/${tableId}`);
    const note = page.getByRole("status").filter({ hasText: keyless });
    await expect(note).toBeVisible();
    await expect(page.getByRole("list", { name: "Rows" })).toContainText("Bob");
    expect(await accessibilityViolations(page)).toEqual([]);

    // Found under their new key, the rows keep what was kept for them. A
    // group reads the table without its new fields: the key among them is
    // shown to it all the same, and the refresh says so.
    await control.query(
      `with who as (
         select id, set_config('tableurdb.user_id', id::text, true) as said
           from users where email = $1
       ), made as (
         insert into groups (display_name)
         select $2 from who where said is not null returning id
       )
       insert into attributions (group_id, role, scope, scope_id, field_access)
       select made.id, 'viewer', 'table', c.table_id,
              jsonb_build_object(c.name, 'read')
         from made, data_columns c
        where c.table_id = $3 and c.physical_name = 'id'`,
      [email, `Readers ${stamp}`, tableId],
    );
    await outside(`
      alter table orders add column code int;
      update orders set code = 5 - id;
      alter table orders add primary key (code);
    `);
    const refresh = note.getByRole("button", { name: "Refresh fields" });
    await refresh.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText(/rows followed to their new key, code/),
    ).toBeVisible();
    await expect(
      page.getByText(/which a rule hides, are now in it: code\.$/),
    ).toBeVisible();
    await expect(note).toHaveCount(0);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`/b/${baseId ?? ""}/t/${tableId}?row=3`);
    await expect(panel).toContainText("Bob");
    await expect(status).toContainText("Approved");
    await panel.getByRole("tab", { name: "History" }).click();
    await expect(history).toContainText("followed the row to its new key");
    expect(await accessibilityViolations(page)).toEqual([]);

    // Synced mode (ADR 0034): the table reads from a copy in TableurDB.
    ok(
      await call(page, "admin.sources.setSync", {
        tableId,
        intervalMinutes: 15,
      }),
    );
    await page.goto(`/b/${baseId ?? ""}/t/${tableId}`);
    await expect(page.getByRole("note")).toContainText(
      "Copy of the client's database from",
      { timeout: 30_000 },
    );
    const grid = page.getByRole("grid");
    await expect(
      grid.getByRole("gridcell", { name: /^customer: / }),
    ).toHaveCount(4);

    // A dashboard chart (ADR 0035): amounts by stage, from the copy.
    const dashboard = ok(
      await call(page, "dashboards.create", { baseId, name: "Ventes" }),
    ) as { id: string };
    const columns = (
      await control.query<{ name: string; physical_name: string }>(
        "select name, physical_name from data_columns where table_id = $1",
        [tableId],
      )
    ).rows;
    const field = (physical: string) =>
      columns.find((column) => column.physical_name === physical)?.name;
    ok(
      await call(page, "dashboards.upsertWidget", {
        dashboardId: dashboard.id,
        title: "Amount by stage",
        kind: "chart",
        x: 0,
        y: 0,
        w: 6,
        h: 4,
        config: {
          tableId,
          groupBy: field("stage"),
          chartType: "bar",
          fn: "sum",
          column: field("amount"),
        },
      }),
    );
    await page.goto(`/b/${baseId ?? ""}/dashboards`);
    // The sidebar holds a line for the base's dashboards, beside its
    // tables, and names those of the base on screen under it.
    const navigation = page.getByRole("navigation", { name: "Bases" });
    await expect(
      navigation.getByRole("link", { name: "Dashboards", exact: true }),
    ).toBeVisible();
    const named = navigation.getByRole("list", { name: "Dashboards" });
    await named.getByRole("link", { name: "Ventes", exact: true }).click();
    await page
      .getByRole("button", { name: "Show the table of values" })
      .click();
    const table = page.getByRole("table");
    await expect(table.getByRole("row", { name: /won/ })).toContainText(
      /1[\s ,]?500[,.]5/,
    );
    await expect(table.getByRole("row", { name: /lost/ })).toContainText("80");

    // Editing is a mode. The rename, the menu and the form live there;
    // reading hides them.
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(page.getByText("Editing", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Rename the dashboard" }).click();
    const rename = page.getByRole("dialog", { name: "Rename the dashboard" });
    // A name takes the signs people write: a dash, a percent sign, a
    // comma, a sign of money.
    const renamed = "Ventes 2026 — 100 %, en €";
    await rename.getByLabel("Name").fill(renamed);
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: renamed }),
    ).toBeVisible();
    await expect(
      named.getByRole("link", { name: renamed, exact: true }),
    ).toBeVisible();
    ok(
      await call(page, "dashboards.upsertWidget", {
        dashboardId: dashboard.id,
        title: "Total amount",
        kind: "metric",
        x: 0,
        y: 4,
        w: 3,
        h: 2,
        config: { tableId, column: field("amount"), fn: "sum" },
      }),
    );
    await page.reload();
    const titles = page.locator("article h2");
    await expect(titles).toHaveText(["Amount by stage", "Total amount"]);
    // A reload leaves the mode, so reading shows no menu.
    await expect(
      page.getByRole("button", { name: "Actions for Total amount" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page
      .getByRole("button", { name: "Actions for Total amount" })
      .click();
    await page.getByRole("menuitem", { name: "Move earlier" }).click();
    await expect(titles).toHaveText(["Total amount", "Amount by stage"]);
    expect(await accessibilityViolations(page)).toEqual([]);

    // A histogram, made from the screen: the four amounts counted in two
    // bins between the least and the greatest, each named by its bounds.
    await page.getByRole("button", { name: "Add a widget" }).click();
    await page.getByLabel("Title", { exact: true }).fill("Amounts");
    await page.getByLabel("Type", { exact: true }).selectOption("chart");
    await page.getByLabel("Style", { exact: true }).selectOption("histogram");
    // The base's first table holds no number: the form says so, and
    // offers nothing to add.
    await expect(
      page.getByText("This table has no number field to count in bins."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add", exact: true }),
    ).toBeDisabled();
    await page.getByLabel("Table", { exact: true }).selectOption(tableId);
    // A histogram has no groups, no series and no other measure to ask.
    await expect(page.getByLabel("Group by")).toHaveCount(0);
    await expect(page.getByLabel("Measure", { exact: true })).toHaveCount(0);
    await page
      .getByLabel("Number field", { exact: true })
      .selectOption(field("amount") ?? "");
    await page.getByLabel("Bins", { exact: true }).fill("2");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const amounts = page
      .locator("article")
      .filter({ has: page.getByRole("heading", { name: "Amounts" }) });
    await amounts
      .getByRole("button", { name: "Show the table of values" })
      .click();
    // 45.25, 80 and 300.5 below the middle, 1,200 above it.
    await expect(amounts.getByRole("row", { name: /45 – 623/ })).toContainText(
      "3",
    );
    await expect(
      amounts.getByRole("row", { name: /623 – 1[\s ,]?200/ }),
    ).toContainText("1");

    // The menu's pencil opens the same form. Ctrl Z takes the new title
    // back, and Ctrl Y puts it on again. Done editing hides the menu;
    // the undo of this session stays beside Edit.
    await page.getByRole("button", { name: "Actions for Amounts" }).click();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const editWidget = page.getByRole("dialog", { name: "Edit the widget" });
    await editWidget
      .getByLabel("Title", { exact: true })
      .fill("Amounts edited");
    await editWidget.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editWidget).toBeHidden();
    await expect(
      page.getByRole("heading", { name: "Amounts edited", exact: true }),
    ).toBeVisible();
    await page.getByRole("heading", { level: 1 }).click();
    await page.keyboard.press("Control+z");
    await expect(
      page.getByRole("heading", { name: "Amounts", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Control+y");
    await expect(
      page.getByRole("heading", { name: "Amounts edited", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Done editing" }).click();
    await expect(page.getByText("Editing", { exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("main").getByRole("button", { name: /Actions for / }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Amounts", exact: true }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    expect(blocked).toEqual([]);
  } finally {
    await control.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1`,
      [database],
    );
    await control.query(`drop database if exists ${database}`).catch(() => {
      // Dropped with the e2e stack anyway.
    });
    await control.end();
  }
});
