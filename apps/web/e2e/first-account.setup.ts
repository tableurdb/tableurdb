import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { journeysDatabaseUrl } from "./database-url";
import { expect, test } from "./journey";
import { accessibilityViolations, uniqueStamp } from "./setup";

const root = fileURLToPath(new URL("../../../", import.meta.url));

/** The token, asked for as the operator does: `tableurdb install-token`. */
function installToken(): string {
  const printed = execFileSync(
    "pnpm", // NOSONAR: a test step, run with the developer's own tools
    ["--silent", "--filter", "@tableurdb/api", "cli", "install-token"],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        DATABASE_URL: journeysDatabaseUrl(),
      },
    },
  );
  return printed.split("\n")[0]?.trim() ?? "";
}

// An instance's first account administers it, and is made with a token
// its operator asks for where the instance runs (ADR 0080). It is made
// here, once, before the journeys: each of them then signs up as anyone
// does on an instance that is set up, by a link mailed to its address.
test("the first account takes the operator's token", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Email").waitFor();
  const token = page.getByLabel("Install token");
  // A database kept from an earlier run has its first account already.
  test.skip(!(await token.isVisible()), "the instance has an account");

  // The instance's address leads there by itself: no account signs in yet.
  await page.goto("/");
  await expect(page).toHaveURL(/\/signup\?next=%2F$/);
  await expect(token).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Already have an account? Sign in" }),
  ).toHaveCount(0);

  const stamp = uniqueStamp();
  await page.getByLabel("Email").fill(`e2e-first-${stamp}@example.com`);
  await page.getByLabel("Display name").fill("First Operator");
  await page.getByLabel("Password").fill("correct-horse-battery");

  // A guess is refused, and no account is made.
  await token.fill("a-guess-at-the-token");
  await page.getByRole("button", { name: "Create an account" }).click();
  await expect(page.getByText(/This install token is wrong/)).toBeVisible();

  // The first account administers the instance, and the policy asks an
  // administrator for a second factor before anything else. Until it is
  // there the server refuses every list the pages share: the page asks
  // for none of them, where it was refused four at once.
  const asked: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/trpc/")) asked.push(path);
  });
  await token.fill(installToken());
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.waitForURL(/\/welcome/);
  await expect(
    page.getByRole("button", { name: "Set up an authenticator app" }),
  ).toBeVisible();
  // The page is drawn: what it asks on arriving leaves within a turn.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(() => setTimeout(resolve, 0), 0);
      }),
  );
  expect(
    asked.filter((path) =>
      /\b(catalog|jobs|notifications|shortcuts)\.list\b/.test(path),
    ),
  ).toEqual([]);

  // Nor does the navigation offer what would be refused: it holds the
  // account's menu, and no search, no base to make, no bell. The page
  // of the account, where the second factor is also set up, is refused
  // nothing either: it asked for the notifications' setting.
  const refused: string[] = [];
  page.on("response", (response) => {
    if (response.status() >= 400) {
      refused.push(
        `${String(response.status())} ${new URL(response.url()).pathname}`,
      );
    }
  });
  await expect(
    page.getByRole("button", { name: "First Operator" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "New base" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Search/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Notifications" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "First Operator" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Account settings" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Administration" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.goto("/settings");
  await expect(page.getByRole("alert")).toContainText(
    "asks for a second factor",
  );
  await expect(
    page.getByRole("button", { name: "Set up an authenticator app" }),
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(refused).toEqual([]);
  expect(await accessibilityViolations(page)).toEqual([]);

  // The form asks nobody else for it.
  await page.context().clearCookies();
  await page.goto("/signup");
  await page.getByLabel("Email").waitFor();
  await expect(page.getByLabel("Install token")).toBeHidden();
  await page.goto("/login");
  await expect(
    page.getByRole("link", { name: "No account yet? Create one" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});
