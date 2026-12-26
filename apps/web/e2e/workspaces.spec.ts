import { expect, test } from "./journey";
import {
  accessibilityViolations,
  openBaseSettings,
  signUp,
  signUpWithTable,
  uniqueStamp,
} from "./setup.ts";

// A workspace made for a first base has no name (ADR 0209): the
// navigation calls it "Workspace" until its owner names it from its page,
// and the navigation follows the new name at once.
test("a workspace without a name is named by its owner", async ({ page }) => {
  await signUpWithTable(page, "Workspace Owner");

  const nav = page.getByRole("navigation", { name: "Bases" });
  await nav.getByRole("link", { name: "Workspace", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Workspace", level: 1 }),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  const saved = page.waitForResponse(
    (response) =>
      response.url().includes("catalog.updateWorkspace") && response.ok(),
  );
  await page.getByRole("button", { name: "Rename" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name of the workspace").fill("Lab notes");
  await dialog.getByRole("button", { name: "Save" }).click();
  await saved;
  await expect(
    page.getByRole("heading", { name: "Lab notes", level: 1 }),
  ).toBeVisible();
  await expect(
    nav.getByRole("link", { name: "Workspace Lab notes", exact: true }),
  ).toBeVisible();
  await expect(
    nav.getByRole("link", { name: "Workspace", exact: true }),
  ).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
});

// A workspace is found, filled and left from the screens alone: made empty,
// it stays in the navigation; a base asked from its page is made in it; its
// team is named anew and deleted; once its base has moved, it goes.
test("a workspace is kept from its own page", async ({ page }) => {
  await signUpWithTable(page, "Workspace Keeper");
  const nav = page.getByRole("navigation", { name: "Bases" });
  const main = page.getByRole("main");
  const dialog = page.getByRole("dialog");

  await page.goto("/workspaces/new");
  await main.getByLabel("Name").fill("Field work");
  await main.getByRole("button", { name: "Create the workspace" }).click();
  await expect(
    page.getByRole("heading", { name: "Field work", level: 1 }),
  ).toBeVisible();
  const inNav = nav.getByRole("link", { name: "Workspace Field work" });
  await expect(inNav).toBeVisible();

  // The workspace goes with every step of the new base.
  await main.getByRole("button", { name: "New base" }).click();
  await main.getByRole("button", { name: "Next", exact: true }).click();
  await expect(
    main.getByLabel("Workspace").locator("option:checked"),
  ).toHaveText("Field work");
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByLabel("Base name").fill("Trips");
  await main.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/b\//);
  await inNav.click();
  await expect(main.getByRole("link", { name: "Trips" })).toBeVisible();

  await main.getByRole("button", { name: "New team" }).click();
  await dialog.getByLabel("Name of the team").fill("Night");
  await dialog.getByRole("button", { name: "Create the team" }).click();
  await main.getByLabel("Add a member to Night").selectOption({
    label: "Workspace Keeper",
  });
  await main.getByRole("button", { name: "Add", exact: true }).click();
  // Taken out only once it is said again, and what goes with it read.
  const takeOut = main.getByRole("button", {
    name: "Take Workspace Keeper out of Night",
  });
  await takeOut.click();
  await expect(dialog).toContainText("They lose at once the roles it gives");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(takeOut).toBeVisible();
  await takeOut.click();
  await dialog.getByRole("button", { name: "Take out", exact: true }).click();
  await expect(main.getByText("Nobody is in it yet.")).toBeVisible();
  await main.getByRole("button", { name: "Rename the team Night" }).click();
  await dialog.getByLabel("Name of the team").fill("Day");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(main.getByRole("heading", { name: "Day" })).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("button", { name: "Delete the team Day" }).click();
  await dialog.getByRole("button", { name: "Delete the team" }).click();
  await expect(main.getByText("No team yet.")).toBeVisible();

  // It holds a base: it cannot go before that base has moved.
  const deletion = main.getByRole("button", { name: "Delete the workspace" });
  await expect(deletion).toBeDisabled();
  await main.getByRole("link", { name: "Trips" }).click();
  await expect(page).toHaveURL(/\/b\//);
  await openBaseSettings(page, new URL(page.url()).pathname);
  await main.getByRole("button", { name: "Move the base" }).click();
  await dialog.getByRole("button", { name: "Move the base" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(main.getByLabel("Move to")).toContainText("Field work");
  await inNav.click();
  await expect(main.getByText("No bases yet.")).toBeVisible();
  await deletion.click();
  await dialog.getByRole("button", { name: "Delete the workspace" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(inNav).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
});

// The policy asks whoever makes a base for a second factor: said as the page
// opens, with the way to it, not once a base has been described. And a
// workspace that is not theirs is said so at once, with a way out.
test("what an account may not do yet is said before it is filled in", async ({
  page,
}) => {
  await signUp(page, {
    email: `e2e-${uniqueStamp()}@example.com`,
    name: "Not Yet",
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  const main = page.getByRole("main");
  // A batch that holds a refusal beside answers is a 207.
  const refused: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 207 || response.status() >= 400)
      refused.push(new URL(response.url()).pathname);
  });

  for (const address of ["/bases/new", "/workspaces/new"]) {
    await page.goto(address);
    await expect(
      main.getByText("Enable a second factor to create and manage bases."),
    ).toBeVisible();
    await expect(main.getByRole("textbox")).toHaveCount(0);
    await expect(main.getByRole("alert")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
  }
  // Nothing was asked that the server would refuse.
  expect(refused).toEqual([]);
  await main.getByRole("link", { name: "Enable a second factor" }).click();
  await expect(page).toHaveURL(/\/settings$/);

  await page.goto("/w/00000000-0000-4000-8000-000000000000");
  await expect(
    main.getByText("This workspace is not available."),
  ).toBeVisible();
  // Asked once: the server would refuse it again.
  expect(refused).toHaveLength(1);
  expect(await accessibilityViolations(page)).toEqual([]);
  await main.getByRole("link", { name: "Back to home" }).click();
  await expect(page).toHaveURL(/\/$/);
});
