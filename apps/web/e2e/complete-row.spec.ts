import { expect, test, type Page } from "./journey";
import {
  accessibilityViolations,
  mailedMessage,
  signUpWithTable,
  uniqueStamp,
  watchPolicy,
} from "./setup.ts";

/** Sends a change to the API with the page's session: what it answered. */
async function send<T = { id: string }>(
  page: Page,
  path: string,
  data: unknown,
): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  const body = await response.text();
  expect(response.ok(), body).toBe(true);
  return (JSON.parse(body) as { result: { data: T } }).result.data;
}

/** What the row holds, as its owner reads it. */
async function rowOf(page: Page, tableId: string, rowId: string) {
  const input = JSON.stringify({ tableId, rowIds: [rowId] });
  const response = await page.request.get(
    `/trpc/rows.get?input=${encodeURIComponent(input)}`,
  );
  const body = (await response.json()) as {
    result: { data: { rows: Array<Record<string, unknown>> } };
  };
  return body.result.data.rows[0] ?? {};
}

test("a row is completed by someone without an account, through a form that holds it", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Rosa Buyer");
  const [, , tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  for (const column of [
    { name: "phone", label: "Phone", fieldType: "text" },
    { name: "agreed", label: "Agreed", fieldType: "boolean" },
    {
      name: "papers",
      label: "Papers",
      fieldType: "attachment",
      config: { accepts: ["document", "pdf"] },
    },
    { name: "margin", label: "Margin", fieldType: "text" },
  ]) {
    await send(page, "catalog.addColumn", { tableId, ...column });
  }
  const { id: rowId } = await send(page, "rows.insert", {
    tableId,
    values: { name: "Acme", phone: "old number", margin: "40 percent" },
  });
  const formId = (
    await send(page, "catalog.createView", {
      tableId,
      name: "Your details",
      viewType: "form",
      config: {
        form: {
          fields: [
            { column: "name", label: "Company", required: true },
            { column: "phone" },
            { column: "agreed" },
            { column: "papers" },
          ],
          successMessage: "Thank you: we will call you on {{phone}}.",
        },
      },
    })
  ).id;
  expect(formId).not.toBe("");

  // The link is made from the row's own panel.
  await page.goto(`${new URL(page.url()).pathname}?row=${rowId}`);
  const panel = page.getByRole("complementary", { name: "Row details" });
  await panel.getByRole("button", { name: "More actions" }).click();
  await page
    .getByRole("menuitem", { name: "Have it completed by a link…" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Have this row completed" });
  await expect(dialog.getByLabel("Form", { exact: true })).toHaveValue(formId);
  await expect(dialog.getByText("No link yet.")).toBeVisible();
  // It is sent to someone: no site is asked for.
  await expect(dialog.getByText("Sites that may embed it")).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: "Create a link" }).click();
  const address = (await dialog.locator("code").first().textContent()) ?? "";
  expect(address).toContain("/s/");
  await expect(dialog.getByText("Your details: no answer yet")).toBeVisible();

  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.72" },
  });
  const visitor = await context.newPage();
  const blocked = watchPolicy(visitor);
  await visitor.goto(address);
  const company = visitor.getByLabel(/^Company/);
  const phone = visitor.getByLabel("Phone");
  await expect(company).toHaveValue("Acme");
  await expect(phone).toHaveValue("old number");
  // Nothing of the row but what the form asks.
  await expect(visitor.getByText("Margin")).toHaveCount(0);
  expect(await visitor.content()).not.toContain("40 percent");
  expect(await accessibilityViolations(visitor)).toEqual([]);

  // Someone writes in the row while the visitor fills the form.
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId, values: { phone: "ours" } }],
  });
  await phone.fill("01 02 03 04 05");
  await visitor.getByRole("checkbox", { name: "Agreed" }).check();
  // The field says what it takes, and why another file was not kept.
  await expect(
    visitor.getByRole("group", { name: "Papers" }),
  ).toHaveAccessibleDescription(
    "Files taken: PDF and Text documents Each file weighs 20.0 MiB at most",
  );
  const add = visitor.getByRole("button", { name: "Add a file" });
  const choose = async (files: Array<[name: string, words: string]>) => {
    const chooser = visitor.waitForEvent("filechooser");
    await add.focus();
    await visitor.keyboard.press("Enter");
    await (
      await chooser
    ).setFiles(
      files.map(([name, words]) => ({
        name,
        mimeType: name.endsWith(".zip") ? "application/zip" : "text/plain",
        buffer: Buffer.from(words),
      })),
    );
  };
  await choose([
    ["contract.zip", "PK"],
    ["none.txt", ""],
  ]);
  await expect(visitor.getByRole("alert").locator("p")).toHaveText([
    "“contract.zip” was not kept. This field does not take that kind of file.",
    "“none.txt” was not kept. This file is empty.",
  ]);
  // The keyboard stays on what asked for the files, and comes back to it from
  // what takes one out.
  await expect(add).toBeFocused();
  expect(await accessibilityViolations(visitor)).toEqual([]);
  await choose([["contract.txt", "signed"]]);
  await expect(visitor.getByText("contract.txt")).toBeVisible();
  await expect(visitor.getByRole("alert")).toHaveCount(0);
  await expect(add).toBeFocused();
  await choose([["draft.txt", "not signed"]]);
  await visitor.getByRole("button", { name: "Remove draft.txt" }).focus();
  await visitor.keyboard.press("Enter");
  await expect(visitor.getByText("draft.txt")).toHaveCount(0);
  await expect(add).toBeFocused();
  const submit = visitor.getByRole("button", { name: "Submit" });
  await submit.click();
  await expect(visitor.getByRole("alert")).toContainText(
    "Changed by someone else meanwhile: Phone (now “ours”)",
  );
  // Nothing was written, and nothing typed was lost.
  expect(await rowOf(page, tableId, rowId)).toMatchObject({ phone: "ours" });
  await expect(phone).toHaveValue("01 02 03 04 05");
  await expect(visitor.getByRole("checkbox", { name: "Agreed" })).toBeChecked();
  await expect(visitor.getByText("contract.txt")).toBeVisible();
  await submit.click();
  await expect(
    visitor.getByText("Thank you: we will call you on 01 02 03 04 05."),
  ).toBeVisible();
  const saved = await rowOf(page, tableId, rowId);
  expect(saved).toMatchObject({
    name: "Acme",
    phone: "01 02 03 04 05",
    agreed: true,
    margin: "40 percent",
  });
  expect(saved.papers).toHaveLength(1);

  // The same link again: on what the row holds now, its file named.
  await visitor.getByRole("button", { name: "Change your response" }).click();
  await expect(phone).toHaveValue("01 02 03 04 05");
  await expect(visitor.getByText("Already there")).toBeVisible();
  await phone.fill("");
  await visitor.getByRole("checkbox", { name: "Agreed" }).uncheck();
  await submit.click();
  // The number taken away is told no more.
  await expect(
    visitor.getByText("Thank you: we will call you on .", { exact: true }),
  ).toBeVisible();
  expect(await rowOf(page, tableId, rowId)).toMatchObject({
    phone: null,
    agreed: false,
  });

  // Its owner sees it answered, and closes it. A field the table gained since is
  // on no link of a form that names its own.
  await send(page, "catalog.addColumn", {
    tableId,
    name: "since",
    label: "Since",
    fieldType: "text",
  });
  await page.reload();
  await panel.getByRole("button", { name: "More actions" }).click();
  await page
    .getByRole("menuitem", { name: "Have it completed by a link…" })
    .click();
  await expect(dialog.getByText(/^Your details: answered on /)).toBeVisible();
  await expect(dialog.getByText(/^Added to the table since/)).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "Revoke the link created by Rosa Buyer" })
    .click();
  await page
    .getByRole("dialog", { name: "Revoke this link?" })
    .getByRole("button", { name: "Revoke" })
    .click();
  await expect(dialog.getByText("revoked")).toBeVisible();
  await visitor.reload();
  await expect(
    visitor.getByText("This link does not exist, has expired, or was revoked."),
  ).toBeVisible();
  expect(blocked).toEqual([]);
  await context.close();
});

test("an automation mails each row the link that completes it, and another starts on the answer", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Ada Asker");
  const tablePath = new URL(page.url()).pathname;
  const [, , tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  for (const column of [
    { name: "email", label: "Mail", fieldType: "text" },
    { name: "phone", label: "Phone", fieldType: "text" },
  ]) {
    await send(page, "catalog.addColumn", { tableId, ...column });
  }
  await send(page, "catalog.createView", {
    tableId,
    name: "Your details",
    viewType: "form",
    config: { form: { fields: [{ column: "name" }, { column: "phone" }] } },
  });
  await page.reload();
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();

  // The one that asks: a link for the row, then the mail that holds it.
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Ask for their details");
  await main.getByLabel("When").selectOption("row_created");
  const action = main.getByLabel("Action", { exact: true });
  await action.selectOption({ label: "Make a link to complete the row" });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText("Choose the form the link opens.")).toBeVisible();
  const form = main.getByLabel("Form", { exact: true });
  await expect(form).toBeFocused();
  await form.selectOption({ label: "Your details" });
  await expect(main.getByText("Choose the form the link opens.")).toBeHidden();
  await expect(main.getByLabel("Expiry")).toHaveValue("30");
  await main.getByRole("button", { name: "Add an action" }).click();
  await action.last().selectOption("send_email");
  const subject = `Your details ${uniqueStamp()}`;
  await main.getByLabel("Recipients", { exact: true }).fill("{{email}}");
  await main.getByLabel("Subject", { exact: true }).fill(subject);
  await main
    .getByLabel("Message", { exact: true })
    .fill("Hello {{name}}, complete them here: {{form_link}}");
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  // The one its answer starts.
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Mark it done");
  await main.getByLabel("When").selectOption("form_submitted");
  await main
    .getByLabel("Answers", { exact: true })
    .selectOption({ label: "An answer that completes a row" });
  await main.getByLabel("Field to fill").selectOption({ label: "Status" });
  await main.getByLabel("Value", { exact: true }).fill("Done");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  const email = `supplier-${uniqueStamp()}@example.org`;
  await send(page, "rows.insert", {
    tableId,
    values: { name: "Bravo", email },
  });
  const { text } = await mailedMessage(email, subject);
  const link = /https?:\/\/\S+\/s\/[A-Za-z0-9_-]+/.exec(text)?.[0] ?? "";
  expect(link).not.toBe("");

  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.74" },
  });
  const supplier = await context.newPage();
  await supplier.goto(link);
  await expect(supplier.getByLabel("Name")).toHaveValue("Bravo");
  await supplier.getByLabel("Phone").fill("01 02 03 04 05");
  await supplier.getByRole("button", { name: "Submit" }).click();
  await expect(
    supplier.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  await context.close();

  await page.goto(tablePath);
  await expect(
    page.locator('[role="gridcell"][data-column="phone"]').first(),
  ).toHaveText("01 02 03 04 05");
  await expect(
    page.locator('[role="gridcell"][data-column="status"]').first(),
  ).toHaveText("Done", { timeout: 30_000 });
});

// A form that names no field asks them all: a field added later waits for
// someone to have the link show it, from the row the link completes.
test("a row's link says which field it leaves out, and shows it once asked", async ({
  page,
}) => {
  await signUpWithTable(page, "Rosa Adder");
  const [, , tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  const { id: rowId } = await send(page, "rows.insert", {
    tableId,
    values: { name: "Acme" },
  });
  const { id: viewId } = await send(page, "catalog.createView", {
    tableId,
    name: "All of it",
    viewType: "form",
  });
  const { token } = await send<{ token: string }>(
    page,
    "catalog.createRowShare",
    { viewId, rowId },
  );
  await send(page, "catalog.addColumn", {
    tableId,
    name: "margin",
    label: "Margin",
    fieldType: "text",
  });
  await page.goto(`${new URL(page.url()).pathname}?row=${rowId}`);
  await page
    .getByRole("complementary", { name: "Row details" })
    .getByRole("button", { name: "More actions" })
    .click();
  await page
    .getByRole("menuitem", { name: "Have it completed by a link…" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Have this row completed" });
  const missing = dialog.getByText(
    "Added to the table since, and not on this link: Margin",
  );
  await expect(missing).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await dialog.getByRole("button", { name: /^Show them/ }).click();
  await expect(dialog.getByText("The link now shows them.")).toBeVisible();
  await expect(missing).toHaveCount(0);
  await page.goto(`/s/${token}`);
  await expect(page.getByLabel("Margin")).toBeVisible();
});
