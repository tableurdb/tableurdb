import { expect, test } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup";

// What the page asks for, held back before it leaves: reading Airtable
// would call it for real. The import itself is the API's tests.
test("an Airtable base is asked for with its files, or without them", async ({
  page,
}) => {
  await signUpWithTable(page, "Airtable Importer");
  const asked: string[] = [];
  await page.route("**/trpc/catalog.importAirtable**", async (route) => {
    asked.push(route.request().postData() ?? "");
    await route.abort();
  });
  await page.goto("/bases/new?from=airtable");
  await page
    .getByLabel("Airtable base (address or app… id)")
    .fill(`https://airtable.com/app${"A".repeat(14)}`);
  await page
    .getByLabel("Personal access token")
    .fill(`pat${"made.up-token".repeat(3)}`);
  const files = page.getByRole("checkbox", { name: "Copy the attached files" });
  await expect(files).toBeChecked();
  await expect(files).toHaveAccessibleDescription(/with the files' names/);
  expect(await accessibilityViolations(page)).toEqual([]);

  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Base name").fill("Places");
  const create = page.getByRole("button", { name: "Import", exact: true });
  await create.click();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toContain('"files":true');

  await page.getByRole("button", { name: "Back" }).click();
  await files.uncheck();
  await page.getByRole("button", { name: "Next" }).click();
  await create.click();
  await expect.poll(() => asked.length).toBe(2);
  expect(asked[1]).toContain('"files":false');
});
