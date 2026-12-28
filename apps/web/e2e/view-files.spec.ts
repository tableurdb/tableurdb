import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "./journey";
import { signUpWithTable } from "./setup.ts";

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
  const bytes = (await readFile(await file.path())).toString("latin1");
  expect(bytes.startsWith("PK")).toBe(true);
  for (const name of ["Invoice 1", "Invoice 2"]) {
    expect(bytes).toContain(`${name} - scan.txt`);
    expect(bytes).toContain(`the scan of ${name}`);
  }
  // The tasks say what it held.
  await page.getByRole("button", { name: /^Tasks/ }).click();
  await expect(page.getByText("2 files, available for 24 h")).toBeVisible();
});
