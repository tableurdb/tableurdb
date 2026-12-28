import { expect, test, type Page } from "./journey";
import {
  accessibilityViolations,
  signUpWithTable,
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
    { name: "papers", label: "Papers", fieldType: "attachment" },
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
  await visitor.locator('input[type="file"]').setInputFiles({
    name: "contract.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("signed"),
  });
  await expect(visitor.getByText("contract.txt")).toBeVisible();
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
    visitor.getByText("Thank you, your response was saved."),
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
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  expect(await rowOf(page, tableId, rowId)).toMatchObject({
    phone: null,
    agreed: false,
  });

  // Its owner sees it answered, and closes it.
  await page.reload();
  await panel.getByRole("button", { name: "More actions" }).click();
  await page
    .getByRole("menuitem", { name: "Have it completed by a link…" })
    .click();
  await expect(dialog.getByText(/^Your details: answered on /)).toBeVisible();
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
