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

test("an automation reads a dashboard by the filters chosen for it", async ({
  page,
}) => {
  await signUpWithTable(page, "Filter Chooser");
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  const main = page.getByRole("main");
  for (const [name, status] of [
    ["One", "Done"],
    ["Two", "To do"],
    ["Three", "To do"],
  ]) {
    await send(page, "rows.insert", { tableId, values: { name, status } });
  }
  const dashboardId = await send(page, "dashboards.create", {
    baseId,
    name: "The week",
    widgets: [
      {
        kind: "metric",
        title: "Samples",
        config: { tableId, column: "name", fn: "count_all" },
      },
    ],
  });
  const filter = (id: string, label: string, column: string) => ({
    id,
    label,
    fields: [{ tableId, column }],
  });
  const both = [
    filter("state", "State", "status"),
    filter("names", "Named", "name"),
  ];
  await send(page, "dashboards.update", { dashboardId, filters: both });

  await page.reload();
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name", { exact: true }).fill("What is done");
  await main.getByLabel("When").selectOption("schedule");
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Read a dashboard" });
  await main.getByLabel("Dashboard").selectOption({ label: "The week" });
  const filters = main.getByRole("group", { name: "Filters of the dashboard" });
  await filters.getByRole("button", { name: "State: All" }).click();
  await page.getByRole("option", { name: "Done", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(
    filters.getByRole("button", { name: "State: Done" }),
  ).toBeVisible();
  await main.getByRole("button", { name: "Add an action" }).click();
  await main
    .getByLabel("Action", { exact: true })
    .last()
    .selectOption({ label: "Notify collaborators" });
  await main.getByRole("checkbox", { name: "Filter Chooser" }).check();
  await main
    .getByRole("textbox", { name: "Message" })
    .fill("{{dashboard_text}}");
  // Typed last, it is kept by the button pressed at once.
  await filters.getByLabel("Named").fill("on");
  await main.getByRole("button", { name: "Try", exact: true }).click();
  await expect(main.getByText(/State: Done/).first()).toBeVisible();
  await expect(main.getByText(/Named: …on…/).first()).toBeVisible();
  await expect(main.getByText(/Samples: 1/).first()).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(
    filters.getByRole("button", { name: "State: Done" }),
  ).toBeVisible();
  await expect(filters.getByLabel("Named")).toHaveValue("on");

  // The address it sends opens the dashboard as it was read.
  const [, automationId = ""] =
    /\/automations\/([0-9a-f-]{36})$/.exec(page.url()) ?? [];
  await send(page, "automations.runNow", { automationId });
  const told = await page.request.get(
    `/trpc/notifications.list?input=${encodeURIComponent("{}")}`,
  );
  const [address = ""] =
    /http[^\s"\\]+filters=[^\s"\\]+/.exec(await told.text()) ?? [];
  expect(address).not.toBe("");
  const edited = page.url();
  await page.goto(address);
  await expect(
    filters.getByRole("button", { name: "State: Done" }),
  ).toBeVisible();
  await expect(filters.getByLabel("Named")).toHaveValue("on");

  // Its filter reads another field: the step says so, and is mended there.
  const moved = { ...both[0], fields: [{ tableId, column: "name" }] };
  await send(page, "dashboards.update", {
    dashboardId,
    filters: [moved, both[1]],
  });
  await page.goto(edited);
  const lost = main.getByText("A filter chosen here is gone from this", {
    exact: false,
  });
  await expect(lost).toBeVisible();
  await expect(filters.getByLabel("Named")).toHaveValue("on");
  await filters.getByRole("button", { name: "Clear the filters" }).click();
  await expect(lost).toHaveCount(0);
  await expect(filters.getByLabel("Named")).toHaveValue("");
  await main.getByRole("button", { name: "Save" }).click();
  await page.reload();
  await expect(filters.getByLabel("Named")).toHaveValue("");
  await expect(lost).toHaveCount(0);
});
