import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session: what it answered. */
async function send(page: Page, path: string, data: unknown): Promise<string> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  const body = await response.text();
  expect(response.ok(), body).toBe(true);
  return (JSON.parse(body) as { result: { data: { id: string } } }).result.data
    .id;
}

/** What a person on a phone, or at 400 %, has to scroll sideways: nothing. */
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test("an automation reads a dashboard, and tells its figures", async ({
  page,
}) => {
  await signUpWithTable(page, "Figure Teller");
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();

  // Nothing to read yet: the action says so once it is asked for.
  const begin = async () => {
    await main.getByRole("button", { name: "New automation" }).click();
    await main.getByLabel("Name").fill("The week's figures");
    await main.getByLabel("When").selectOption("schedule");
    await main
      .getByLabel("Action", { exact: true })
      .selectOption({ label: "Read a dashboard" });
  };
  await begin();
  await main.getByRole("button", { name: "Save" }).click();
  await expect(
    main.getByText("This base has no dashboard yet: make one first."),
  ).toBeVisible();
  await expect(main.getByLabel("Dashboard")).toBeFocused();
  await main.getByRole("button", { name: "Cancel" }).click();

  await send(page, "dashboards.create", {
    baseId,
    name: "The week",
    widgets: [
      {
        kind: "metric",
        title: "Samples received",
        config: { tableId, column: "name", fn: "count_all" },
      },
    ],
  });
  await page.reload();
  await begin();
  await main.getByLabel("Dashboard").selectOption({ label: "The week" });
  await main.getByRole("button", { name: "Add an action" }).click();
  await main
    .getByLabel("Action", { exact: true })
    .last()
    .selectOption({ label: "Notify collaborators" });
  await main.getByRole("checkbox", { name: "Figure Teller" }).check();

  // Its figures are among what the action after it may write.
  await main.getByRole("button", { name: "Insert a value: Message" }).click();
  await page
    .getByRole("option", { name: "Figures of the dashboard read" })
    .click();
  const message = main.getByRole("textbox", { name: "Message" });
  await expect(message).toHaveValue("{{dashboard_text}}");
  await main.getByRole("button", { name: "Try", exact: true }).click();
  await expect(main.getByText(/Samples received: \d+/).first()).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  // Run now, it tells them, with where the dashboard is.
  const [, automationId = ""] =
    /\/automations\/([0-9a-f-]{36})$/.exec(page.url()) ?? [];
  await send(page, "automations.runNow", { automationId });
  await page.reload();
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(
    page.getByText(new RegExp(`The week: http.*/b/${baseId}/dashboards/`)),
  ).toBeVisible();
});
