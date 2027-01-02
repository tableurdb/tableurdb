import { expect, test, type Page } from "./journey";
import {
  accessibilityViolations,
  downloadedBytes,
  signUpWithTable,
} from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

test("the files of a view are downloaded in one archive, named after their rows", async ({
  page,
}) => {
  await signUpWithTable(page, "File Taker");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const data = page.getByRole("button", { name: "Data", exact: true });
  const download = page.getByRole("menuitem", {
    name: "Download the view's files",
  });
  // A view that shows no field of files offers none.
  await data.click();
  await expect(
    page.getByRole("menuitem", { name: "Export view as CSV" }),
  ).toBeVisible();
  await expect(download).toHaveCount(0);
  await page.keyboard.press("Escape");

  await send(page, "catalog.addColumn", {
    tableId,
    name: "scan",
    label: "Scan",
    fieldType: "attachment",
  });
  const rows = [];
  for (const name of ["Invoice 1", "Invoice 2"]) {
    const sent = await page.request.post(
      `/api/attachments?tableId=${tableId}`,
      {
        multipart: {
          file: {
            name: "scan.txt",
            mimeType: "text/plain",
            buffer: Buffer.from(`the scan of ${name}`),
          },
        },
      },
    );
    expect(sent.status(), await sent.text()).toBe(200);
    const { key } = (await sent.json()) as { key: string };
    rows.push({ name, scan: [key] });
  }
  await send(page, "rows.insertMany", { tableId, rows });
  await page.reload();
  await data.click();
  const given = page.waitForEvent("download");
  await download.click();
  const file = await given;
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  // Stored as they are: names and texts are read in the bytes.
  const bytes = (await downloadedBytes(file)).toString("latin1");
  expect(bytes.startsWith("PK")).toBe(true);
  for (const name of ["Invoice 1", "Invoice 2"]) {
    expect(bytes).toContain(`${name} - scan.txt`);
    expect(bytes).toContain(`the scan of ${name}`);
  }
  // The tasks say what it held.
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await expect(page.getByText(/^2 files, available until /)).toBeVisible();
  await page.keyboard.press("Escape");

  // A text longer than a workbook's cell is cut there: the export says how
  // many were, and so do the tasks.
  await send(page, "catalog.addColumn", {
    tableId,
    name: "long",
    label: "Long",
    fieldType: "formula",
    formulaSource: Array(4).fill("REPT({name}, 1000)").join(" & "),
  });
  await page.reload();
  const cut =
    "2 texts were cut at 32,767 characters, the most a workbook's cell holds";
  await data.click();
  const workbook = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Export view to Excel" }).click();
  expect((await workbook).suggestedFilename()).toMatch(/\.xlsx$/);
  await expect(page.getByText(`Export ready. ${cut}`)).toBeVisible();
  await page.getByRole("button", { name: /^Tasks/ }).click();
  const tasks = page.getByRole("dialog", { name: "Tasks" });
  await expect(tasks.getByText(cut)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
});
