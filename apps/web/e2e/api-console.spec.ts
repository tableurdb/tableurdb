import pg from "pg";
import { journeysDatabaseUrl } from "./database-url";
import { expect, test } from "./journey";
import {
  accessibilityViolations,
  makingAs,
  signUp,
  signUpWithTable,
  uniqueStamp,
  watchPolicy,
} from "./setup.ts";

// The API page tries the REST API with the reader's session, with no
// third-party explorer: a row written there shows in the grid.
test("the API page lists and creates rows with the reader's session", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Api User");
  const [, baseId = "", tableId = ""] =
    /\/b\/([^/]+)\/t\/([0-9a-f-]+)/.exec(page.url()) ?? [];
  // A field of unique values, by which another system's rows are found.
  const added = await page.request.post("/trpc/catalog.addColumn", {
    data: {
      tableId,
      name: "code",
      label: "Code",
      fieldType: "text",
      unique: true,
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  await page.goto(`/b/${baseId}/api`);
  await page.getByRole("heading", { name: "Read rows" }).waitFor();
  // A text field's example is in the reader's language.
  await expect(
    page.getByRole("cell", { name: '"Some text"', exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText(/records\/by-key\s.*"key":"code"/s),
  ).toBeVisible();
  // The examples wider than the page scroll by keyboard too.
  expect(await accessibilityViolations(page)).toEqual([]);

  await page.getByRole("tab", { name: "Try it" }).click();
  await page.getByLabel("Operation").selectOption("create");
  await page
    .getByLabel("Body")
    .fill(JSON.stringify({ records: [{ fields: { name: "Acme" } }] }));
  await page.getByRole("button", { name: "Submit" }).click();
  const answer = page.getByTestId("api-answer");
  await expect(answer).toContainText('"records"');
  await expect(page.getByText("200", { exact: true })).toBeVisible();

  await page.getByLabel("Operation").selectOption("list");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(answer).toContainText('"Acme"');

  // Sent twice, a row found by its code is made once, then changed.
  await page.getByLabel("Operation").selectOption("save");
  for (const [name, created] of [
    ["Bolt", true],
    ["Bolt, long", false],
  ] as const) {
    await page.getByLabel("Body").fill(
      JSON.stringify({
        key: "code",
        records: [{ fields: { code: "B-1", name } }],
      }),
    );
    await page.getByRole("button", { name: "Submit" }).click();
    await expect(answer).toContainText(`"created": ${created}`);
  }
  await page.getByLabel("Operation").selectOption("list");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(answer).toContainText('"Bolt, long"');
  await expect(answer).toContainText('"total": 2');

  // Each write starts from a body it takes: this one names its key.
  await page.reload();
  await page.getByRole("tab", { name: "Try it" }).click();
  await page.getByLabel("Operation").selectOption("save");
  await expect(page.getByLabel("Body")).toHaveValue(/"key": "code"/);
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(answer).toContainText('"created": true');
  // The bodies the page shows are taken as they are, their number aside:
  // refused while it is not the rows', then written.
  await page.getByRole("tab", { name: "Guide" }).click();
  for (const call of ["update", "delete"]) {
    const url = `/api/v1/tables/${tableId}/records/matching/${call}`;
    const shown = (
      await page.getByText(`records/matching/${call} \\`).innerText()
    )
      .split("-d '")[1]
      ?.replace(/'\s*$/, "");
    const body = JSON.parse(shown ?? "") as Record<string, unknown>;
    const refused = await page.request.post(url, { data: body });
    expect(await refused.json()).toMatchObject({
      code: "matches_differ",
      detail: "3",
    });
    const written = await page.request.post(url, {
      data: { ...body, expected: 3 },
    });
    expect(written.status(), await written.text()).toBe(200);
  }
  await page.getByRole("tab", { name: "Try it" }).click();
  // The place of now, then what changed since it: nothing yet.
  await page.getByLabel("Operation").selectOption("changes");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(answer).toContainText('"next"');
  const { next } = JSON.parse((await answer.textContent()) ?? "") as {
    next: string;
  };
  await page.getByLabel("Place (empty: the place of now)").fill(next);
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(answer).toContainText('"records": []');

  // Who reads some rows only is refused them, by the server alone: the page
  // says why, and offers neither the calls nor the operation.
  await page.route("**/changes", (route) =>
    route.fulfill({
      status: 403,
      json: { error: "Refused", code: "changes_under_rules" },
    }),
  );
  await page.reload();
  await expect(
    page.getByText("Row rules apply to you on this table"),
  ).toBeVisible();
  await expect(page.getByText("/changes?since=")).toHaveCount(0);
  await page.getByRole("tab", { name: "Try it" }).click();
  await expect(
    page.getByLabel("Operation").locator("option", { hasText: "What changed" }),
  ).toHaveCount(0);
  await page.unroute("**/changes");

  // The arrows walk the tabs, and the one reached takes the keyboard.
  await page.getByRole("tab", { name: "Try it" }).press("ArrowRight");
  await expect(page.getByRole("tab", { name: "MCP (AI)" })).toBeFocused();
  await expect(page.getByText(/\/mcp/).first()).toBeVisible();
  // Every tool the server offers, and a file for a client that takes none
  // of its address.
  await expect(page.getByText(/transition_record/)).toBeVisible();
  await expect(page.getByText(/"mcp-remote"/)).toBeVisible();
  expect(blocked).toEqual([]);
});

// The calls the page shows are played as shown, with a token made from it:
// a file is sent, put in a row, and read back.
test("a token made from the API page sends a file, puts it in a row and reads it", async ({
  page,
  playwright,
  baseURL,
}) => {
  await signUpWithTable(page, "File Sender");
  const [, baseId = "", tableId = ""] =
    /\/b\/([^/]+)\/t\/([0-9a-f-]+)/.exec(page.url()) ?? [];
  const added = await page.request.post("/trpc/catalog.addColumn", {
    data: { tableId, name: "scan", label: "Scan", fieldType: "attachment" },
  });
  expect(added.ok(), await added.text()).toBe(true);
  await page.goto(`/b/${baseId}/api`);
  const files = page.getByRole("heading", { name: "Files", exact: true });
  await expect(files).toBeVisible();
  // A file for a row's field, and one for a comment: each its own call.
  for (const end of ["'", "&for=comment'"]) {
    await expect(
      page.getByText(`/api/attachments?tableId=${tableId}${end}`),
    ).toBeVisible();
  }
  // No field holds each value once: no write by key is shown.
  await expect(page.getByText("records/by-key")).toHaveCount(0);

  await page.getByRole("link", { name: "Create a token" }).click();
  await page.waitForURL(/\/settings#api-tokens$/);
  await expect(
    page.getByRole("heading", { name: "API tokens" }),
  ).toBeInViewport();
  await page.getByLabel("Token name").fill("Scanner");
  await page.getByLabel("Read only").uncheck();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const token = (await page.getByText(/^tdb_/).textContent()) ?? "";

  const program = await playwright.request.newContext({
    ...(baseURL ? { baseURL } : {}),
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  });
  try {
    const document = (await (
      await program.get(`/api/v1/bases/${baseId}/openapi.json`)
    ).json()) as { paths: Record<string, { servers?: { url: string }[] }> };
    expect(document.paths["/api/attachments"]?.servers).toHaveLength(1);
    const sent = await program.post(`/api/attachments?tableId=${tableId}`, {
      multipart: {
        file: {
          name: "note.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("a scan"),
        },
      },
    });
    expect(sent.status(), await sent.text()).toBe(200);
    const { key } = (await sent.json()) as { key: string };
    const written = await program.post(`/api/v1/tables/${tableId}/records`, {
      data: { records: [{ fields: { name: "Scanned", scan: [key] } }] },
    });
    expect(written.ok(), await written.text()).toBe(true);
    const read = await program.get(`/api/attachments/${key}`);
    expect(read.status()).toBe(200);
    expect(await read.text()).toBe("a scan");
  } finally {
    await program.dispose();
  }
});

// An application asks for bases: the page lists those its token would
// reach, each with what it reaches there, and a base reached through one
// of its tables alone can be given as well.
test("an application's consent says what its token reaches in each base", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: journeysDatabaseUrl() });
  await control.connect();
  try {
    const { email } = await signUpWithTable(page, "Consent User");
    const call = async (path: string, data: unknown) => {
      const answer = await page.request.post(`/trpc/${path}`, { data });
      expect(answer.ok(), await answer.text()).toBe(true);
      return ((await answer.json()) as { result: { data: { id: string } } })
        .result.data;
    };
    const desk = await call("catalog.createBase", { name: "Desk" });
    const open = await call("catalog.createTable", {
      baseId: desk.id,
      name: "Open",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    await call("catalog.createTable", {
      baseId: desk.id,
      name: "Closed",
      columns: [{ name: "title", label: "Title", fieldType: "text" }],
    });
    // Desk is run by someone else now; this account keeps one table of it.
    const stamp = uniqueStamp();
    const clientId = `tdbc_e2e_${stamp}`;
    // A port no browser refuses: WebKit cancels a navigation to one of
    // the ports browsers block (9 among them) before it can be routed.
    const callback = "http://127.0.0.1:65530/callback";
    await control.query("begin");
    const me = await control.query<{ id: string }>(
      "select id from users where email = $1",
      [email],
    );
    const userId = me.rows[0]?.id ?? "";
    await control.query("select set_config('tableurdb.user_id', $1, true)", [
      userId,
    ]);
    const keeper = await control.query<{ id: string }>(
      "insert into users (email, display_name) values ($1, 'Desk keeper') returning id",
      [`e2e-keeper-${stamp}@example.com`],
    );
    await control.query(
      "update attributions set user_id = $1 where user_id = $2 and scope = 'base' and scope_id = $3",
      [keeper.rows[0]?.id, userId, desk.id],
    );
    await control.query(
      "insert into attributions (user_id, role, scope, scope_id) values ($1, 'viewer', 'table', $2)",
      [userId, open.id],
    );
    await control.query(
      "insert into oauth_clients (client_id, name, secret_hash, redirect_uris, created_by) values ($1, 'Notebook bridge', 'unused', array[$2], $3)",
      [clientId, callback, userId],
    );
    await control.query("commit");

    await page.route(`${callback}**`, (route) =>
      route.fulfill({ contentType: "text/plain", body: "back" }),
    );
    // What an application's library sends, its state one that reads as a
    // number no browser holds.
    const state = "90071992547409931";
    const search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: callback,
      code_challenge: "c".repeat(43),
      code_challenge_method: "S256",
      state,
    });
    // What the page is told is not given here is never asked, and the way
    // back is offered. An application that introduces itself comes so.
    await page.goto(
      `/oauth/consent?${search.toString()}&refused=invalid_target`,
    );
    await expect(
      page.getByText(
        "Notebook bridge asks for access to another server than this one.",
      ),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Allow" })).toBeHidden();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Go back to 127.0.0.1" }).click();
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:65530\/callback\?/);
    expect(new URL(page.url()).searchParams.get("error")).toBe(
      "invalid_target",
    );

    await page.goto(`/oauth/authorize?${search.toString()}`);
    const lab = page.getByRole("checkbox", { name: "Lab" });
    await expect(lab).toHaveAccessibleDescription("The whole base");
    const shared = page.getByRole("checkbox", { name: "Desk" });
    await expect(shared).toHaveAccessibleDescription("Only these tables: Open");
    // The answer goes to this computer, where any program can wait for it.
    await expect(
      page.getByText("Your answer goes to a program on this computer."),
    ).toBeVisible();
    await shared.check();
    // Writing is one thing, deleting another: said, and off until asked.
    const deletes = page.getByRole("checkbox", { name: "Allow deleting rows" });
    await expect(deletes).toBeHidden();
    await page.getByRole("checkbox", { name: "Read only" }).uncheck();
    await expect(deletes).not.toBeChecked();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Allow" }).click();
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:65530\/callback\?/);
    const back = new URL(page.url());
    expect(back.searchParams.get("code")).toMatch(/^tdbo_/);
    expect(back.searchParams.get("state")).toBe(state);
    expect(back.searchParams.get("iss")).toBe(
      new URL(test.info().project.use.baseURL ?? "").origin,
    );
    const given = await control.query(
      "select read_only, allow_delete from oauth_authorization_codes where user_id = $1",
      [userId],
    );
    expect(given.rows).toEqual([{ read_only: false, allow_delete: false }]);

    // A name in one long word is read whole on a phone; and an application
    // revoked while its page is open is said so, once Allow is pressed.
    const name = `Bridge${"o".repeat(90)}`;
    const named = "select set_config('tableurdb.user_id', $1, false)";
    await control.query(named, [userId]);
    await control.query(
      "update oauth_clients set name = $1 where client_id = $2",
      [name, clientId],
    );
    await page.goto(`/oauth/authorize?${search.toString()}`);
    await lab.check();
    const asks = page.getByText(`${name} asks to reach bases you choose`);
    await page.setViewportSize({ width: 390, height: 800 });
    const box = await asks.boundingBox();
    expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
    expect(
      await asks.evaluate((line) => line.scrollWidth - line.clientWidth),
    ).toBe(0);
    await control.query(
      "update oauth_clients set revoked_at = now() where client_id = $1",
      [clientId],
    );
    await page.getByRole("button", { name: "Allow" }).click();
    await expect(
      page.getByText("This application is unknown or no longer allowed."),
    ).toBeVisible();
    await expect(page.getByText("Invalid input")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(blocked).toEqual([]);
  } finally {
    await control.end();
  }
});

// Who only reads a table is shown how to read its comments, and no sample of
// a call the API would refuse them.
test("the API page offers a comment to who may write one, and to no reader", async ({
  page,
  browser,
}) => {
  const theirs = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.195" },
  });
  const reader = await theirs.newPage();
  const email = `e2e-docs-${uniqueStamp()}@example.com`;
  await signUp(reader, {
    email,
    name: "Rita Reader",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  await signUpWithTable(page, "Docs Owner");
  const baseId = /\/b\/([^/]+)/.exec(page.url())?.[1] ?? "";
  const invited = await makingAs(page)("catalog.invite", {
    baseId,
    email,
    role: "viewer",
  });
  await makingAs(reader)("auth.acceptInvitation", { token: invited.token });
  const written = (who: typeof page) =>
    who.getByText("A new one is in your name", { exact: false });
  for (const who of [page, reader]) {
    await who.goto(`/b/${baseId}/api`);
    await expect(
      who.getByRole("heading", { name: "Comments", exact: true }),
    ).toBeVisible();
  }
  await expect(written(page)).toBeVisible();
  await expect(written(reader)).toHaveCount(0);
  await expect(reader.getByText("for=comment")).toHaveCount(0);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await theirs.close();
});
