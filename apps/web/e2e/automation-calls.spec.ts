import { createHmac } from "node:crypto";
import pg from "pg";
import { journeysDatabaseUrl } from "./database-url";
import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send(page: Page, path: string, data: unknown): Promise<unknown> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  const { result } = (await response.json()) as { result: { data: unknown } };
  return result.data;
}

const tableIdOf = (page: Page) =>
  /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";

async function openAutomations(page: Page) {
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Automations" }).click();
}

/** What a person on a phone, or at 400 %, has to scroll sideways: nothing. */
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test("an automation calls another about its row, and says when it no longer can", async ({
  page,
}) => {
  await signUpWithTable(page, "Call Maker");
  const tableId = tableIdOf(page);
  const main = page.getByRole("main");
  await openAutomations(page);

  // Nothing to call yet: the action says where to make it.
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("When").selectOption("row_created");
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Call another automation" });
  await expect(
    main.getByText(/No automation of “Samples” can be called yet/),
  ).toBeVisible();
  await main.getByRole("button", { name: "Cancel" }).click();

  // The one to call, made on the screen: asked for from the keyboard, it
  // starts at its name.
  await main.getByRole("button", { name: "New automation" }).press("Enter");
  await expect(main.getByLabel("Name")).toBeFocused();
  await page.keyboard.type("Write the note");
  await main
    .getByLabel("When")
    .selectOption({ label: "Another automation calls it" });
  await expect(main.getByText(/It runs with your access/)).toBeVisible();
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Seen: {{name}}");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  // The one that calls it.
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Pass it on");
  await main.getByLabel("When").selectOption("row_created");
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Call another automation" });
  const callee = main.getByLabel("Automation to call");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText("Choose the automation to call.")).toBeVisible();
  await expect(callee).toBeFocused();
  await callee.selectOption({ label: "Write the note" });
  await expect(main.getByText("Choose the automation to call.")).toBeHidden();
  await expect(main.getByRole("link", { name: "Open it" })).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await expect(
    main
      .getByRole("region", { name: "Earlier" })
      .getByText(/Automation\s+Write the note/),
  ).toBeVisible();

  await send(page, "rows.insert", { tableId, values: { name: "Bravo" } });
  await main.getByRole("link", { name: "Runs" }).click();
  const steps = main.getByRole("list", { name: "Steps of this run" });
  await expect(async () => {
    await page.reload();
    await expect(steps).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(steps.getByText(/Call another automation/)).toBeVisible();

  // Deleting the one it calls says who loses it, and the other says so.
  const list = main.getByRole("region", { name: "Automations of Samples" });
  await list.getByRole("button", { name: "Delete: Write the note" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(/1 automation calls it, and will fail at that step/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(
    list.getByText(/An automation it calls was deleted or is switched off/),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples" })
    .click();
  await expect(
    page.locator('[role="gridcell"][data-column="notes"]').first(),
  ).toHaveText("Seen: Bravo");
});

test("an automation answers whoever calls its address", async ({ page }) => {
  await signUpWithTable(page, "Call Answerer");
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Say hello");
  const trigger = main.getByLabel("When");
  await trigger.selectOption("webhook");
  const action = main.getByLabel("Action", { exact: true });
  await action.selectOption({ label: "Answer the call" });
  await main.getByLabel("Status", { exact: true }).fill("302");
  await main
    .getByLabel("Answer", { exact: true })
    .fill('{"hello":"{{body_name}}"}');
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText(/Give a status from 200 to 299/)).toBeVisible();
  await main.getByLabel("Status", { exact: true }).fill("201");
  await expect(main.getByText(/Give a status from 200 to 299/)).toBeHidden();

  // Another trigger calls for no answer: the action stays, and says so.
  await trigger.selectOption("row_created");
  const lacks = main.getByText(/Only a call to the automation's address/);
  await expect(lacks).toBeVisible();
  await trigger.selectOption("webhook");
  await expect(lacks).toBeHidden();

  // What is added goes before the answer, which ends the automation.
  await main.getByRole("button", { name: "Add an action" }).click();
  await expect(action).toHaveCount(2);
  await expect(action.last()).toHaveValue("answer");
  await main.getByRole("button", { name: "Remove action" }).first().click();
  await expect(action).toHaveCount(1);
  expect(await accessibilityViolations(page)).toEqual([]);

  await main.getByRole("button", { name: "Save" }).click();
  const address = main.getByLabel("Webhook address");
  await expect(address).toBeVisible();
  await expect(main.getByText(/It runs while its caller waits/)).toBeVisible();
  const said = await page.request.post(await address.inputValue(), {
    data: { name: "Ana" },
  });
  expect(said.status()).toBe(201);
  expect(await said.json()).toEqual({ hello: "Ana" });
  await main.getByRole("button", { name: "Done" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await main.getByRole("link", { name: "Runs" }).click();
  await expect(main.getByText(/201/).first()).toBeVisible();
});

test("an automation asks whoever calls it for a proof", async ({ page }) => {
  await signUpWithTable(page, "Proof Asker");
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Take an order");
  await main.getByLabel("When").selectOption("webhook");
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Answer the call" });
  await main.getByLabel("Answer", { exact: true }).fill("Hi {{body_name}}");
  const proof = main.getByLabel("What a call proves itself with");
  await expect(proof).toHaveValue("");

  // It says what it lacks, and takes the keyboard there.
  await proof.selectOption({ label: "A secret value, in a header" });
  await expect(main.getByLabel("Header that holds it")).toHaveValue(
    "Authorization",
  );
  await proof.selectOption({
    label: "A signature, as Standard Webhooks writes it",
  });
  await expect(main.getByLabel("Header that holds it")).toBeHidden();
  const field = main.getByLabel("Secret both sides hold");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText(/or make one\.$/)).toBeVisible();
  await expect(field).toBeFocused();
  await main.getByRole("button", { name: "Make a secret" }).click();
  await expect(main.getByText(/or make one\.$/)).toBeHidden();
  const secret = await field.inputValue();
  expect(secret).toMatch(/^whsec_/);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await main.getByRole("button", { name: "Save" }).click();

  const url = await main.getByLabel("Webhook address").inputValue();
  await main.getByRole("button", { name: "Done" }).click();
  // Read again before, the page would begin another.
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  const body = '{ "name": "Ana" }';
  const call = async (key: string) => {
    const id = "msg_1";
    const at = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", Buffer.from(key.slice(6), "base64"))
      .update(`${id}.${at}.${body}`)
      .digest("base64");
    const said = await page.request.post(url, {
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": at,
        "webhook-signature": `v1,${signature}`,
      },
      data: Buffer.from(body),
    });
    return [said.status(), await said.text()];
  };
  expect(await call(secret)).toEqual([200, "Hi Ana"]);
  const refused = main.getByText(/A call was refused, for want of this proof/);
  await page.reload();
  await expect(proof).toHaveValue("signed");
  await expect(refused).toBeHidden();

  // Another's secret opens nothing, and the automation says so.
  expect(await call(`whsec_${btoa("somebody else's secret")}`)).toEqual([
    401,
    "",
  ]);
  await page.reload();
  await expect(refused).toBeVisible();
  // Its own is not shown again, and stays when it is saved.
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", /^Kept/);
  await main.getByRole("button", { name: "Save" }).click();
  await expect(refused).toBeHidden();
  expect(await call(secret)).toEqual([200, "Hi Ana"]);

  // Asked no more and saved, then asked again: it has none to keep.
  await proof.selectOption({ label: "Nothing: its address is enough" });
  const save = async () => {
    const saved = page.waitForResponse(/automations\.update/);
    await main.getByRole("button", { name: "Save" }).click();
    expect((await saved).ok()).toBe(true);
  };
  await save();
  await proof.selectOption({
    label: "A signature, as Standard Webhooks writes it",
  });
  await expect(field).toHaveAttribute("placeholder", "Secret");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText(/or make one\.$/)).toBeVisible();
  // One of the caller's own, copied without what marks it.
  const theirs = btoa("a key of twenty-four byte");
  await field.fill(theirs);
  await save();
  await expect(field).toHaveAttribute("placeholder", /^Kept/);
  expect(await call(`whsec_${theirs}`)).toEqual([200, "Hi Ana"]);
});

test("an automation waits, says until when, and is stopped", async ({
  page,
}) => {
  await signUpWithTable(page, "Patient Author");
  const tableId = tableIdOf(page);
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Remind later");
  await main.getByLabel("When").selectOption("row_created");
  const action = main.getByLabel("Action", { exact: true });
  await action.selectOption({ label: "Wait" });

  // A wait is for what comes after it: alone, it is refused where it stands.
  await main.getByRole("button", { name: "Save" }).click();
  await expect(
    main.getByText(/A wait is for the actions after it/),
  ).toBeVisible();
  await expect(action).toBeFocused();
  await main.getByRole("button", { name: "Add an action" }).click();
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Late: {{name}}");
  await expect(
    main.getByText(/A wait is for the actions after it/),
  ).toBeHidden();

  // Another unit keeps the wait within a year.
  const amount = main.getByLabel("How long to wait");
  const unit = main.getByLabel("Unit of the wait");
  await unit.selectOption({ label: "hours" });
  await amount.fill("8760");
  await unit.selectOption({ label: "days" });
  await expect(amount).toHaveValue("365");
  await amount.fill("3");
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });

  // A trial does not wait: it says when it would go on, and what it would do.
  await send(page, "rows.insert", { tableId, values: { name: "Alpha" } });
  await main.getByRole("button", { name: "Try", exact: true }).click();
  const trial = main.getByRole("region", { name: "Trial" });
  await expect(trial.getByText("Goes on")).toBeVisible();
  await expect(trial.getByText("Late: Alpha")).toBeVisible();
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  for (const name of ["Bravo", "Charlie"]) {
    await send(page, "rows.insert", { tableId, values: { name } });
  }
  await main.getByRole("link", { name: "Runs" }).click();
  const all = main.getByRole("button", { name: "Stop the 2 runs that wait" });
  await expect(async () => {
    await page.reload();
    await expect(all).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(main.getByText(/Waiting · until /)).toHaveCount(2);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });

  const dialog = page.getByRole("dialog");
  await main
    .getByRole("row", { name: /Charlie/ })
    .getByRole("button", { name: /^Stop the run/ })
    .click();
  await dialog.getByRole("button", { name: "Stop" }).click();
  await expect(main.getByText(/Stopped by hand while it waited/)).toBeVisible();
  await expect(all).toBeHidden();
  await main
    .getByLabel("Show", { exact: true })
    .selectOption({ label: "Those that wait: 1" });
  await expect(main.getByRole("row", { name: /Charlie/ })).toBeHidden();
  await expect(main.getByRole("row", { name: /Bravo/ })).toBeVisible();
});

test("an automation goes on after an action that failed, where its author asks", async ({
  page,
}) => {
  await signUpWithTable(page, "Goes On");
  const tableId = tableIdOf(page);
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Mail, then note");
  await main.getByLabel("When").selectOption("row_created");
  const action = main.getByLabel("Action", { exact: true });
  await action.selectOption({ label: "Send an email" });
  await main.getByLabel("Recipients", { exact: true }).fill("{{name}}");
  await main.getByLabel("Subject", { exact: true }).fill("Hello");
  await main.getByLabel("Message", { exact: true }).fill("Hello {{name}}");
  // Nothing follows it yet: there is nothing to go on with.
  const goesOn = main.getByLabel("If it fails, go on with what follows");
  await expect(goesOn).toHaveCount(0);
  await main.getByRole("button", { name: "Add an action" }).click();
  await expect(goesOn).toHaveCount(1);
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Seen: {{name}}");
  await goesOn.check();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(goesOn).toBeChecked();

  // The name is no address: the mail fails, and the note is written.
  await send(page, "rows.insert", { tableId, values: { name: "Bravo" } });
  await main.getByRole("link", { name: "Runs" }).click();
  await expect(async () => {
    await page.reload();
    await expect(
      main.getByText(/Succeeded · 1 action failed, and it went on/),
    ).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  const steps = main.getByRole("list", { name: "Steps of this run" });
  await expect(steps.getByRole("listitem")).toHaveCount(2);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Found under many that went well, and the list is read to its end.
  const automationId = /\/automations\/([0-9a-f-]{36})/.exec(page.url())?.[1];
  const database = new pg.Client({ connectionString: journeysDatabaseUrl() });
  await database.connect();
  try {
    await database.query(
      `insert into automation_runs
         (automation_id, trigger, status, steps, started_at, finished_at)
       select $1, 'row_created', 'success', '[]', at, at + interval '90 seconds'
         from generate_series(now() + interval '1 minute',
           now() + interval '60 minutes', interval '1 minute') at`,
      [automationId],
    );
  } finally {
    await database.end();
  }
  await page.reload();
  const listed = main.getByRole("region", { name: "Runs" }).getByRole("row");
  // One is the header's.
  await expect(listed).toHaveCount(51);
  await expect(listed.nth(1)).toContainText("1.5 mins");
  await main.getByRole("button", { name: "Show more" }).click();
  await expect(listed).toHaveCount(62);
  await expect(main.getByRole("button", { name: "Show more" })).toBeHidden();
  const show = main.getByLabel("Show", { exact: true });
  await show.selectOption({
    label: "Those that went on after an action that failed",
  });
  await expect(listed).toHaveCount(2);
  await expect(main.getByRole("link", { name: "Bravo" })).toBeVisible();
  await show.selectOption({ label: "Those that failed" });
  await expect(main.getByText("No run failed.")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples" })
    .click();
  await expect(
    page.locator('[role="gridcell"][data-column="notes"]').first(),
  ).toHaveText("Seen: Bravo");
});

test("an automation waits until its row matches, and says how the wait ended", async ({
  page,
}) => {
  await signUpWithTable(page, "Waits For");
  const tableId = tableIdOf(page);
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Thank whoever answers");
  await main.getByLabel("When").selectOption("row_created");
  const action = main.getByLabel("Action", { exact: true });
  await action.selectOption({ label: "Wait" });
  await main.getByLabel("How long to wait").fill("3");
  const ends = main.getByLabel("Go on as soon as the row matches", {
    exact: true,
  });
  await ends.check();
  await main.getByRole("button", { name: "Add an action" }).click();
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Thanks {{name}}");
  // Ticked with no condition, it would match every row: it is asked for.
  await main.getByRole("button", { name: "Save" }).click();
  await expect(
    main.getByText("Add a condition, or untick the box above."),
  ).toBeVisible();
  await main.getByRole("button", { name: "Add a condition" }).click();
  const condition = main.getByRole("group", {
    name: "Condition that ends the wait",
  });
  await condition.getByLabel("Field").selectOption({ label: "Name" });
  await condition.getByLabel("Value").fill("Answered");
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(ends).toBeChecked();

  const row = (await send(page, "rows.insert", {
    tableId,
    values: { name: "Asked" },
  })) as { id: string };
  await main.getByRole("link", { name: "Runs" }).click();
  const steps = main.getByRole("list", { name: "Steps of this run" });
  await expect(async () => {
    await page.reload();
    await expect(steps.getByText(/Wait · until .* at the latest/)).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await send(page, "rows.updateMany", {
    tableId,
    updates: [{ rowId: row.id, values: { name: "Answered" } }],
  });
  await expect(async () => {
    await page.reload();
    await expect(
      steps.getByText("Wait · the row matched · Succeeded"),
    ).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(steps.getByRole("listitem")).toHaveCount(3);
  expect(await accessibilityViolations(page)).toEqual([]);
});

test("a run that failed goes on from the action that failed", async ({
  page,
}) => {
  await signUpWithTable(page, "Takes Up");
  const tableId = tableIdOf(page);
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Note, then mail");
  await main.getByLabel("When").selectOption("row_created");
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Told {{name}}");
  await main.getByRole("button", { name: "Add an action" }).click();
  await main
    .getByLabel("Action", { exact: true })
    .last()
    .selectOption({ label: "Send an email" });
  await main.getByLabel("Recipients", { exact: true }).fill("{{name}}");
  await main.getByLabel("Subject", { exact: true }).fill("Hello");
  await main.getByLabel("Message", { exact: true }).fill("Hello {{name}}");
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  // Neither name is an address: each mail fails.
  for (const name of ["Ada", "Bo"]) {
    await send(page, "rows.insert", { tableId, values: { name } });
  }
  await main.getByRole("link", { name: "Runs" }).click();
  const all = main.getByRole("button", {
    name: "Go on with the 2 runs that failed",
  });
  await expect(async () => {
    await page.reload();
    await expect(all).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  expect(await accessibilityViolations(page)).toEqual([]);

  // Put right from the action that failed on, they may go on.
  await main.getByRole("link", { name: "Settings" }).click();
  await main.getByLabel("Recipients", { exact: true }).fill("ada@example.com");
  await main.getByRole("button", { name: "Save" }).click();
  await main.getByRole("link", { name: "Runs" }).click();
  await main
    .getByRole("button", { name: /^Go on from action 2 with what started on/ })
    .first()
    .click();
  const asked = page.getByRole("dialog", { name: "Go on from action 2?" });
  await expect(asked).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await asked.getByRole("button", { name: "Go on", exact: true }).click();
  await expect(page.getByText("1 run goes on")).toBeVisible();
  await expect(async () => {
    await page.reload();
    await expect(main.getByText(/^2\. Taken up again · /)).toBeVisible({
      timeout: 2_000,
    });
    await expect(main.getByText("2. Send an email · Succeeded")).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  // The note was written once.
  await expect(main.getByText("1. Update the row · Succeeded")).toHaveCount(2);
  await expect(all).toHaveCount(0);
  // The other is found by itself.
  await main
    .getByLabel("Show", { exact: true })
    .selectOption({ label: "Those that failed and may go on: 1" });
  await expect(main.getByText("1. Update the row · Succeeded")).toHaveCount(1);
  await expect(
    main.getByRole("button", {
      name: /^Go on from action 2 with what started on/,
    }),
  ).toHaveCount(1);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
});

test("an action is set aside, passed over by the runs, and put back", async ({
  page,
}) => {
  await signUpWithTable(page, "Set Aside");
  const tableId = tableIdOf(page);
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Mail, then note");
  await main.getByLabel("When").selectOption("row_created");
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Send an email" });
  await main.getByLabel("Recipients", { exact: true }).fill("{{name}}");
  await main.getByLabel("Subject", { exact: true }).fill("Hello");
  await main.getByLabel("Message", { exact: true }).fill("Hello {{name}}");
  const setAside = main.getByRole("button", { name: "Set the action aside" });
  const putBack = main.getByRole("button", { name: "Put the action back" });
  await setAside.click();
  await expect(main.getByText(/^Set aside: the runs pass over/)).toBeVisible();
  // Alone, it leaves nothing to do.
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText(/^Every action is set aside/)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Add an action" }).click();
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("Seen: {{name}}");
  await expect(main.getByText(/^Every action is set aside/)).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await page.reload();
  await expect(putBack).toHaveCount(1);
  await expect(main.getByText("1 action set aside")).toBeVisible();

  // The name is no address: the mail would have failed.
  await send(page, "rows.insert", { tableId, values: { name: "Bravo" } });
  await main.getByRole("link", { name: "Runs" }).click();
  await expect(async () => {
    await page.reload();
    await expect(main.getByText("2. Update the row · Succeeded")).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await expect(main.getByText(/^1\. Send an email/)).toHaveCount(0);

  await main.getByRole("link", { name: "Settings" }).click();
  await putBack.click();
  await expect(putBack).toHaveCount(0);
  await main.getByRole("button", { name: "Save" }).click();
  await expect(main.getByText("1 action set aside")).toHaveCount(0);
  await expect(main.getByLabel("Recipients", { exact: true })).toHaveValue(
    "{{name}}",
  );
});

test("an automation makes a row, links it to its own, and names it after", async ({
  page,
}) => {
  await signUpWithTable(page, "Makes And Links");
  const tableId = tableIdOf(page);
  const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const { id: tasks } = (await send(page, "catalog.createTable", {
    baseId,
    name: "Tasks",
    columns: [{ name: "title", label: "Title", fieldType: "text" }],
  })) as { id: string };
  await send(page, "catalog.addRelation", {
    tableId: tasks,
    targetTableId: tableId,
    kind: "one_to_many",
    label: "Sample",
    twoWay: false,
  });
  await page.reload();
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("A task for each");
  await main.getByLabel("When").selectOption("row_created");
  await main
    .getByLabel("Action", { exact: true })
    .selectOption({ label: "Create a row" });
  await main.getByLabel("Table", { exact: true }).selectOption("Tasks");
  const fields = main.getByLabel("Field to fill");
  await fields.selectOption({ label: "Title" });
  await fields.selectOption({ label: "Sample" });
  // It begins with the row the action is about.
  const values = main.getByLabel("Value", { exact: true });
  await expect(values.last()).toHaveValue("{{record_id}}");
  await expect(main.getByText(/^A link field takes the title/)).toBeVisible();
  await values.first().fill("See {{name}}");
  await main.getByRole("button", { name: "Add an action" }).click();
  await fields.last().selectOption({ label: "Notes" });
  await values.last().fill("{{created_record_url}}");
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  await send(page, "rows.insert", { tableId, values: { name: "Bravo" } });
  await page.goto(`/b/${baseId}/t/${tasks}`);
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("gridcell", { name: "See Bravo" })).toBeVisible(
      { timeout: 2_000 },
    );
  }).toPass({ timeout: 30_000 });
  await expect(
    page.getByRole("row", { name: /See Bravo/ }).getByText("Bravo", {
      exact: true,
    }),
  ).toBeVisible();
});

test("what follows an update tells the row as it is then, tried or run", async ({
  page,
}) => {
  await signUpWithTable(page, "As It Is");
  const tableId = tableIdOf(page);
  await send(page, "catalog.addColumn", {
    tableId,
    name: "said",
    label: "Said",
    fieldType: "formula",
    formulaSource: 'concat({notes}, "!")',
  });
  const row = { name: "Bravo", notes: "waiting" };
  await send(page, "rows.insert", { tableId, values: row });
  await page.reload();
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("Name").fill("Approve, then tell");
  await main.getByLabel("When").selectOption("row_created");
  const action = main.getByLabel("Action", { exact: true });
  const message = main.getByRole("textbox", { name: "Message" });
  const text = "{{name}} is {{notes}}, {{said}}";
  const tell = async () => {
    await main.getByRole("button", { name: "Add an action" }).click();
    await action.last().selectOption({ label: "Notify collaborators" });
    await main.getByRole("checkbox", { name: "As It Is" }).last().check();
  };
  await action.selectOption({ label: "Notify collaborators" });
  await main.getByRole("checkbox", { name: "As It Is" }).check();
  await message.fill(text);
  await main.getByRole("button", { name: "Add an action" }).click();
  await action.last().selectOption({ label: "Update the row" });
  await main.getByLabel("Field to fill").selectOption({ label: "Notes" });
  await main.getByLabel("Value", { exact: true }).fill("approved");
  await tell();
  await message.last().fill(text);

  // Nothing is written: what only the write works out is told by its key.
  await main.getByRole("button", { name: "Try", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(main.getByText("Bravo is waiting, waiting!")).toBeVisible();
  await expect(main.getByText("Bravo is approved, {{said}}")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await main.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);

  await send(page, "rows.insert", {
    tableId,
    values: { name: "Charlie", notes: "waiting" },
  });
  const bell = page.getByRole("button", { name: "Notifications, 2 unread" });
  await expect(bell).toBeVisible({ timeout: 30_000 });
  await bell.click();
  await expect(page.getByText("Charlie is waiting, waiting!")).toBeVisible();
  await expect(page.getByText("Charlie is approved, approved!")).toBeVisible();
});

test("a value is chosen by its name, and put in a text where its caret is", async ({
  page,
}) => {
  await signUpWithTable(page, "Puts In");
  const main = page.getByRole("main");
  await openAutomations(page);
  await main.getByRole("button", { name: "New automation" }).click();
  await main.getByLabel("When").selectOption("row_created");
  const action = main.getByLabel("Action", { exact: true });
  await action.selectOption({ label: "Create a row" });
  await main.getByRole("button", { name: "Add an action" }).click();
  await action.last().selectOption({ label: "Send an email" });
  const subject = main.getByLabel("Subject", { exact: true });
  await subject.fill("About , today");
  // The caret stays where it was while the value is chosen.
  await subject.evaluate((field: HTMLInputElement) =>
    field.setSelectionRange(6, 6),
  );
  const insert = main.getByRole("button", { name: "Insert a value: Subject" });
  await insert.click();
  const values = page.getByRole("dialog", { name: "Values" });
  await expect(values.getByRole("option").first()).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.type("notes");
  await expect(values.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(values).toHaveCount(0);
  await expect(subject).toHaveValue("About {{notes}}, today");
  await expect(subject).toBeFocused();
  await page.keyboard.type("!");
  await expect(subject).toHaveValue("About {{notes}}!, today");

  // What the action before gives is offered, and only after it.
  await main.getByRole("button", { name: "Insert a value: Message" }).click();
  await values
    .getByRole("option", { name: /Address of the row created/ })
    .click();
  const message = main.getByLabel("Message", { exact: true });
  await expect(message).toHaveValue("{{created_record_url}}");
  await expect(message).toBeFocused();
  await main
    .getByLabel("Field to fill")
    .first()
    .selectOption({ label: "Name" });
  await main.getByRole("button", { name: "Insert a value: Name" }).click();
  await expect(values.getByRole("option", { name: /Notes/ })).toBeVisible();
  await expect(
    values.getByRole("option", { name: /Address of the row created/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(values).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });

  // A text opened again, which nobody has been in: the value goes to its end.
  await main.getByLabel("Recipients", { exact: true }).fill("ada@example.org");
  await main.getByLabel("Name", { exact: true }).first().fill("Tell Ada");
  await main.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await page.reload();
  await insert.click();
  await values.getByRole("option", { name: /^Today/ }).click();
  await expect(subject).toHaveValue("About {{notes}}!, today{{today}}");
});

test("what somebody who left had made says it stopped, and whoever saves it takes it over", async ({
  page,
}) => {
  const { email } = await signUpWithTable(page, "Stays Here");
  const tableId = tableIdOf(page);
  const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const { id: automationId } = (await send(page, "automations.create", {
    tableId,
    name: "Thank the client",
    enabled: true,
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { notes: "Thanks" } }],
  })) as { id: string };
  await send(page, "catalog.createWebhook", {
    tableId,
    kind: "smtp",
    target: "orders@example.org",
    events: ["insert"],
    name: "Orders to the desk",
  });

  // Both were made by somebody whose account a directory switched off since.
  const database = new pg.Client({ connectionString: journeysDatabaseUrl() });
  await database.connect();
  try {
    await database.query("begin");
    await database.query(
      `select set_config('tableurdb.user_id', id::text, true)
         from users where email = $1`,
      [email],
    );
    const { rows } = await database.query<{ id: string }>(
      `insert into users (email, display_name, disabled_at)
       values ($1, 'Gail Gone', now()) returning id`,
      [`gone-${email}`],
    );
    const gone = rows[0]?.id;
    await database.query(
      "update automations set created_by = $1 where table_id = $2",
      [gone, tableId],
    );
    await database.query(
      "update webhooks set created_by = $1 where table_id = $2",
      [gone, tableId],
    );
    await database.query("commit");
    // The hour comes.
    await database.query("select graphile_worker.add_job('authors_gone')");
  } finally {
    await database.end();
  }

  // Told in the app, which leads to the automation.
  const bell = page.getByRole("button", { name: /^Notifications, 1 unread$/ });
  await expect(async () => {
    await page.reload();
    await expect(bell).toBeVisible({ timeout: 3_000 });
  }).toPass();
  await bell.click();
  await page
    .getByRole("button", {
      name: /^No longer acting in Lab \(Samples\): 1 automation and 1 webhook, made by Gail Gone/,
    })
    .click();
  await page.waitForURL(new RegExp(`/t/${tableId}/automations$`));
  const main = page.getByRole("main");
  const stoppedWords =
    /^It ran with the access of Gail Gone, who no longer has the rights it needs/;
  const stopped = main.getByText(stoppedWords);
  await expect(stopped).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Read, then saved as it is: it is theirs.
  await page.goto(`/b/${baseId}/t/${tableId}/automations/${automationId}`);
  const open = main.getByRole("region", { name: "The automation open" });
  await expect(open.getByText(stoppedWords)).toBeVisible();
  await main.getByRole("button", { name: "Save", exact: true }).click();
  await expect(stopped).toHaveCount(0);

  // The webhook says so too, and its form takes it over unchanged.
  await page.goto(`/b/${baseId}/settings`);
  const hook = page
    .getByRole("listitem")
    .filter({ hasText: "Orders to the desk" });
  const silent = hook.getByText(
    /^Whoever made it no longer has the rights it needs/,
  );
  await expect(silent).toBeVisible();
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await hook.getByRole("button", { name: "Change", exact: true }).click();
  await hook.getByRole("button", { name: "Save", exact: true }).click();
  await expect(silent).toHaveCount(0);
  await expect(hook.getByText(/created by Stays Here/)).toBeVisible();
});
