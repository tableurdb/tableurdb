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

/** The table's rows, as their owner reads them. */
async function rowsOf(page: Page, tableId: string) {
  const input = JSON.stringify({ tableId, limit: 50 });
  const response = await page.request.get(
    `/trpc/rows.read?input=${encodeURIComponent(input)}`,
  );
  const body = (await response.json()) as {
    result: { data: { rows: Array<Record<string, unknown>> } };
  };
  return body.result.data.rows;
}

test("whoever sends an answer corrects it, on the row it made", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Rosa Host");
  const [tablePath = "", , tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  await send(page, "catalog.addColumn", {
    tableId,
    name: "phone",
    label: "Phone",
    fieldType: "text",
  });
  const { id: viewId } = await send(page, "catalog.createView", {
    tableId,
    name: "Come along",
    viewType: "form",
    config: { form: { fields: [{ column: "name" }, { column: "phone" }] } },
  });

  // Its maker says for how long, in the form's settings.
  await page.goto(`${tablePath}/${viewId}`);
  const days = page.getByLabel("Days an answer may be corrected");
  await expect(days).toHaveAttribute("placeholder", "Never");
  await days.fill("8");
  await days.blur();
  await expect(days).toHaveAccessibleDescription(
    "Write a whole number, from 1 to 7.",
  );
  await days.fill("5");
  const saved = page.waitForResponse((response) =>
    response.url().includes("catalog.updateView"),
  );
  await days.blur();
  expect((await saved).ok()).toBe(true);
  await expect(days).toHaveAccessibleDescription(/^Once an answer is sent/);
  expect(await accessibilityViolations(page)).toEqual([]);

  const { token } = await send<{ token: string }>(page, "catalog.createShare", {
    viewId,
  });
  const before = (await rowsOf(page, tableId)).length;
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.76" },
  });
  const visitor = await context.newPage();
  const blocked = watchPolicy(visitor);
  await visitor.goto(`${new URL(page.url()).origin}/s/${token}`);
  await visitor.getByLabel("Name").fill("Ada");
  const phone = visitor.getByLabel("Phone");
  await phone.fill("01 02 03 04");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  const again = visitor.getByRole("button", { name: "Correct your response" });
  await expect(again).toBeVisible();
  expect(await accessibilityViolations(visitor)).toEqual([]);

  // It opens on what the row holds, at an address of its own, with the
  // keyboard on its first question.
  await again.click();
  await expect(visitor).toHaveURL(new RegExp(`/s/${token}\\?correct=`));
  await expect(visitor.getByLabel("Name")).toBeFocused();
  await expect(
    visitor.getByText(/^This is your answer as it is kept now\./),
  ).toBeVisible();
  await expect(visitor.getByLabel("Name")).toHaveValue("Ada");
  await expect(phone).toHaveValue("01 02 03 04");
  expect(await accessibilityViolations(visitor)).toEqual([]);
  await phone.fill("01 02 03 04 05");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  // It is corrected as often as they like.
  await expect(
    visitor.getByRole("button", { name: "Change your response" }),
  ).toBeVisible();
  await expect(again).toHaveCount(0);
  const rows = await rowsOf(page, tableId);
  expect(rows).toHaveLength(before + 1);
  expect(rows.find(({ name }) => name === "Ada")).toMatchObject({
    phone: "01 02 03 04 05",
  });

  // Left and come back to, it shows the row as the correction made it.
  await visitor.goBack();
  await expect(visitor.getByLabel("Name")).toHaveValue("");
  await visitor.goForward();
  await expect(phone).toHaveValue("01 02 03 04 05");
  // The address is kept, and opened again another day.
  await visitor.reload();
  await expect(phone).toHaveValue("01 02 03 04 05");
  await visitor.setViewportSize({ width: 320, height: 700 });
  expect(
    await visitor.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

  // Its maker takes the days back: the address says so, and leads to the form.
  await send(page, "catalog.updateView", {
    viewId,
    patch: { form: { fields: [{ column: "name" }, { column: "phone" }] } },
  });
  await visitor.reload();
  await expect(
    visitor.getByText(
      "Your answer was saved, and can no longer be corrected here",
    ),
  ).toBeVisible();
  expect(await accessibilityViolations(visitor)).toEqual([]);
  await visitor.getByRole("link", { name: "Open the form" }).click();
  await expect(visitor.getByLabel("Name")).toHaveValue("");
  expect(blocked).toEqual([]);
  await context.close();
});

test("an answer that can no longer be corrected says so, and stays saved", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Rosa Closer");
  const [, , tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  const { id: viewId } = await send(page, "catalog.createView", {
    tableId,
    name: "Come along",
    viewType: "form",
    config: {
      form: {
        fields: [{ column: "name" }, { column: "status" }],
        correctDays: 1,
      },
    },
  });
  const { token } = await send<{ token: string }>(page, "catalog.createShare", {
    viewId,
  });
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { "x-forwarded-for": "198.51.100.77" },
  });
  const visitor = await context.newPage();
  await visitor.goto(
    `${new URL(page.url()).origin}/s/${token}?prefill_status=Done&hide_status=true`,
  );
  await visitor.getByLabel("Name").fill("Bea");
  await visitor.getByRole("button", { name: "Submit" }).click();
  const again = visitor.getByRole("button", { name: "Correct your response" });
  await expect(again).toBeVisible();
  const answered = async (name: string) =>
    (await rowsOf(page, tableId)).find((row) => row.name === name);
  expect(await answered("Bea")).toMatchObject({ status: "Done" });
  // What the address hid of the form stays hidden of the answer.
  await again.click();
  await expect(visitor.getByLabel("Name")).toHaveValue("Bea");
  await expect(visitor.getByText("Status")).toHaveCount(0);

  // Its row is locked while they type: nothing is said saved, and the page
  // shows that nothing is left to change.
  await visitor.getByLabel("Name").fill("Beatrice");
  const locked = await answered("Bea");
  const move = (status: string) =>
    send(page, "rows.setStatus", { tableId, rowId: locked?.id, status });
  await move("submitted");
  await move("locked");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByRole("alert")).toHaveText(
    "This form no longer asks for “Name”: your answer there would be lost. Look at the form again, then send it.",
  );
  await expect(visitor.getByText(/^Nothing is left to fill in/)).toBeVisible();
  expect(await answered("Bea")).toBeDefined();
  await move("draft");
  await visitor.reload();
  await expect(visitor.getByLabel("Name")).toHaveValue("Bea");

  // Its row goes while they type: what they just wrote is not said saved.
  await visitor.getByLabel("Name").fill("Beatrix");
  const bea = await answered("Bea");
  await send(page, "rows.deleteMany", { tableId, rowIds: [bea?.id] });
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByRole("alert")).toHaveText(
    "What you just changed was not saved: this answer can no longer be corrected.",
  );
  // The form it leads to is filled in and hidden as the link had it.
  await visitor.reload();
  await visitor.getByRole("link", { name: "Open the form" }).click();
  await expect(visitor).toHaveURL(/prefill_status=Done&hide_status=true$/);
  await expect(visitor.getByLabel("Name")).toHaveValue("");
  await expect(visitor.getByText("Status")).toHaveCount(0);

  // Another answer, whose row goes before it is corrected.
  await visitor.getByLabel("Name").fill("Cleo");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(again).toBeVisible();
  const gone = await answered("Cleo");
  await send(page, "rows.deleteMany", { tableId, rowIds: [gone?.id] });
  await again.click();
  await expect(visitor.getByRole("alert")).toHaveText(
    "Your answer was saved, and can no longer be corrected here",
  );
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  expect(await accessibilityViolations(visitor)).toEqual([]);
  await context.close();
});
