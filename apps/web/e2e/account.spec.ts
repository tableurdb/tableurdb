import pg from "pg";
import { journeysDatabaseUrl } from "./database-url";
import { expect, test, type Page, type Route } from "./journey";
import {
  accessibilityViolations,
  allSent,
  clusterUrl,
  enableTotp,
  failReads,
  mailedCode,
  MAKE_ADMINISTRATOR,
  mailedMessage,
  nextTotp,
  openAccountSettings,
  openBaseSettings,
  signIn,
  signUp,
  signUpWithTable,
  uniqueStamp,
  watchPolicy,
} from "./setup";

/** A change asked of the API with the page's session, as the app does. */
async function send<T = unknown>(
  page: Page,
  path: string,
  data: unknown,
): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

// Deleting one's own account asks what a sensitive action asks: the
// password, and a code from the authenticator when the account has one.
test("a person deletes their own account with their password and a code", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  const stamp = uniqueStamp();
  const email = `e2e-leaving-${stamp}@example.com`;
  const password = "correct-horse-battery";
  await signUp(page, { email, name: `Leaving ${stamp}`, password });

  await openAccountSettings(page);
  // A confirmation that failed keeps the keyboard: its button takes it
  // back, and Escape still closes the dialog.
  const remove = page.getByRole("button", { name: "Delete", exact: true });
  const proof = page.getByRole("textbox", { name: "Password", exact: true });
  await proof.fill("not-the-password");
  await page.route("**/trpc/auth.erase**", (route) => route.abort());
  await remove.click();
  const confirming = page.getByRole("dialog");
  const confirm = confirming.getByRole("button", {
    name: "Delete",
    exact: true,
  });
  await confirm.click();
  await expect(confirming.getByRole("alert")).toBeVisible();
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirming).toBeHidden();
  await page.unroute("**/trpc/auth.erase**");

  // A wrong password is said on the page, where it is typed again: the
  // dialog closes, and the keyboard is in the field.
  await remove.click();
  await confirm.click();
  await expect(confirming).toBeHidden();
  await expect(page.getByText("Wrong password", { exact: true })).toBeVisible();
  await expect(proof).toBeFocused();
  await expect(proof).toHaveAttribute("aria-invalid", "true");
  expect(await accessibilityViolations(page)).toEqual([]);

  const secret = await enableTotp(page);

  // The password alone is no longer enough.
  await page
    .getByRole("textbox", { name: "Password", exact: true })
    .fill(password);
  await remove.click();
  await expect(
    page.getByText(
      "Enter the code from your authenticator app, or a backup code.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // A code is used once: the one that enrolled is spent, the next step's is not.
  await page
    .getByLabel("Code from your authenticator app, or a backup code")
    .fill(nextTotp(secret));
  await remove.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await page.waitForURL(/\/login/);

  // The account is gone: its address and password open nothing.
  await signIn(page, email, password);
  await expect(page.getByRole("alert")).toHaveText("Invalid email or password");
  expect(blocked).toEqual([]);
});

// One's own address (ADR 0270): the new mailbox proves itself with a code,
// behind the password; what is refused is said in the form, and the person
// signs in with the new address from then on.
test("a person moves their account to another address", async ({ page }) => {
  const blocked = watchPolicy(page);
  const stamp = uniqueStamp();
  const email = `e2e-moving-${stamp}@example.com`;
  const next = `e2e-moved-${stamp}@example.com`;
  const password = "correct-horse-battery";
  await signUp(page, { email, name: `Moving ${stamp}`, password });

  await openAccountSettings(page);
  const change = page.getByRole("button", { name: "Change the address" });
  await change.click();
  await expect(change).toHaveAttribute("aria-expanded", "true");
  const address = page.getByLabel("New address");
  await expect(address).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Escape is no way out of a form in the page: its button is, and the
  // keyboard goes back to what opened it.
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(address).toBeHidden();
  await expect(change).toBeFocused();

  await change.click();
  const send = page.getByRole("button", { name: "Send the code" });
  await address.fill(email.toUpperCase());
  await send.click();
  await expect(page.getByRole("alert")).toHaveText(
    "This is already the address of your account.",
  );
  await address.fill(next);
  await send.click();
  await expect(page.getByRole("alert")).toHaveText("Enter your password.");
  const proof = page.getByLabel("Your password, to confirm it is you");
  await expect(proof).toBeFocused();
  await proof.fill("not-the-password-at-all");
  await send.click();
  await expect(page.getByRole("alert")).toHaveText("Wrong password");
  await expect(proof).toBeFocused();
  await proof.fill(password);
  await send.click();

  await expect(page.getByText(`A mail was sent to ${next}.`)).toBeVisible();
  const code = await mailedCode(next, "confirmation code");
  // A phone may load the page again on the way back from the mail: no other
  // code leaves within the minute, and the one in hand is taken.
  await page.reload();
  await change.click();
  await address.fill(next);
  await proof.fill(password);
  await send.click();
  await expect(
    page.getByText("A code was sent a moment ago", { exact: false }),
  ).toBeVisible();
  const field = page.getByLabel("Code received by email");
  await expect(field).toBeFocused();
  await field.fill(code === "000000" ? "111111" : "000000");
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "This code is wrong, or works no longer",
  );
  await expect(field).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);
  await field.fill(code);
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await expect(
    page.getByText("The address of your account is changed."),
  ).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue(next);
  await expect(change).toBeFocused();
  await mailedMessage(email, "the address of your account was changed");

  await page.context().clearCookies();
  await signIn(page, next, password);
  await expect(page).not.toHaveURL(/\/login/);
  expect(blocked).toEqual([]);
});

// A code by email as a second factor (ADR 0085): a member chooses it from
// their account, proves their mailbox with a first code, saves the backup
// codes, then signs in with a code that nothing sends until they ask.
test("a member chooses a code by email, and signs in with one", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  const stamp = uniqueStamp();
  const email = `e2e-mailcode-${stamp}@example.com`;
  const password = "correct-horse-battery";
  await signUp(page, { email, name: `Mailcode ${stamp}`, password });

  await openAccountSettings(page);
  await page.getByRole("button", { name: "Set up a code by email" }).click();
  await expect(
    page.getByText("A code was sent to your address. It works once"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  const code = await mailedCode(email, "confirmation code");
  // A wrong code is refused, and the right one still works after it.
  const field = page.getByLabel("Code received by email");
  await field.fill(code === "000000" ? "111111" : "000000");
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await expect(
    page.getByText("This code is wrong, or works no longer"),
  ).toBeVisible();
  // An incomplete one is said by the page, which sends nothing.
  await field.fill("12 34");
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Enter the six digits of the code.",
  );
  await expect(field).toBeFocused();
  // The right one, typed in two groups.
  await field.fill(`${code.slice(0, 3)} ${code.slice(3)}`);
  await page.getByRole("button", { name: "Confirm the code" }).click();
  // A first factor: the account is given its backup codes.
  await page.getByRole("button", { name: "I saved the codes" }).click();
  await expect(page.getByText("A code by email is set up.")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Turn off the code by email" }),
  ).toBeVisible();

  // The codes made again: a wrong password is said as such, and the new
  // ones take the place of the first.
  await expect(page.getByText("8 backup codes are left.")).toBeVisible();
  await page.getByRole("button", { name: "Make new backup codes" }).click();
  const proof = page.getByLabel("Your password, to confirm a change");
  await proof.fill("not-the-password-at-all");
  await page.getByRole("button", { name: "Make new codes" }).click();
  await expect(
    page.getByText("This is not your current password."),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await proof.fill(password);
  await page.getByRole("button", { name: "Make new codes" }).click();
  const backup = await page
    .getByText("Backup codes, shown only once.")
    .locator("..")
    .getByRole("listitem")
    .first()
    .innerText();
  await page.getByRole("button", { name: "I saved the codes" }).click();

  // Another browser session, led back here by a second step that ended: the
  // password, then the second step, which the old refusal is not said over.
  // No code leaves, and no field asks for one, until the person asks.
  await page.context().clearCookies();
  await page.goto("/login?mfa=1");
  await expect(page.getByRole("alert")).toHaveText(
    "Too much time, or too many tries: start again",
  );
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Second factor" }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByLabel("Code received by email")).toHaveCount(0);
  await page.getByRole("button", { name: "Send a code to my address" }).click();
  await expect(page.getByLabel("Code received by email")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  // The page loaded again on the way back from the mail, which a phone does:
  // the code in hand still has its field, though no other is sent yet.
  const mailed = await mailedCode(email, "sign-in code");
  await signIn(page, email, password);
  await page.getByRole("button", { name: "Send a code to my address" }).click();
  await expect(
    page.getByText("A code was sent a moment ago", { exact: false }),
  ).toBeVisible();
  await expect(page.getByLabel("Code received by email")).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByLabel("Code received by email").fill(mailed);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  // In: the account's own page opens.
  await openAccountSettings(page);
  await expect(page.getByText("A code by email is set up.")).toBeVisible();

  // Without the mailbox, one of the new backup codes signs in, once.
  await page.context().clearCookies();
  await signIn(page, email, password);
  await page
    .getByRole("button", { name: "Cannot get a code? Use a backup code" })
    .click();
  const typed = page.getByRole("textbox", { name: "Backup code" });
  await page.getByRole("button", { name: "Use the backup code" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Enter one of your backup codes, whole.",
  );
  await expect(typed).toBeFocused();
  await typed.fill(`${backup.slice(0, 5)} ${backup.slice(5)}`);
  await page.getByRole("button", { name: "Use the backup code" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await openAccountSettings(page);
  await expect(page.getByText("7 backup codes are left.")).toBeVisible();
  // Turned off, the only second factor takes them with it, and says so.
  await page
    .getByRole("button", { name: "Turn off the code by email" })
    .click();
  await expect(
    page.getByText("The code by email is your only second factor."),
  ).toBeVisible();
  await proof.fill(password);
  await page
    .getByRole("button", { name: "Turn off the code by email" })
    .click();
  await expect(page.getByText("No second factor")).toBeVisible();
  await expect(page.getByText("backup codes are left.")).toHaveCount(0);
  expect(blocked).toEqual([]);
});

// A mistyped code is everyone's, at set-up as at sign-in: it is said
// wrong, and the right one works after it. A sign-in left at its second
// step for longer than the server keeps it starts again from the password.
test("a wrong code of the authenticator is said wrong, and a sign-in left too long starts again", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  const stamp = uniqueStamp();
  const email = `e2e-mistyped-${stamp}@example.com`;
  const password = "correct-horse-battery";
  const wrong = "This code is wrong, has expired or was already used";
  await signUp(page, { email, name: `Mistyped ${stamp}`, password });

  // The password's form says what it needs under it, and what the server
  // refused, with the field to correct holding the keyboard.
  await openAccountSettings(page);
  const changePassword = page.getByRole("button", {
    name: "Change the password",
  });
  const passwordSaid = page
    .locator("form")
    .filter({ has: changePassword })
    .getByRole("alert");
  await changePassword.click();
  await expect(passwordSaid).toHaveText("Enter your current password.");
  await expect(page.getByLabel("Current password")).toBeFocused();
  await page.getByLabel("Current password").fill("not-the-password-at-all");
  await page
    .getByLabel("New password", { exact: true })
    .fill("a-new-long-passphrase");
  await page.getByLabel("New password, again").fill("a-new-long-passphrase!");
  await changePassword.click();
  await expect(passwordSaid).toHaveText("The two new passwords differ.");
  await expect(page.getByLabel("New password, again")).toBeFocused();
  await page.getByLabel("New password, again").fill("a-new-long-passphrase");
  await changePassword.click();
  await expect(passwordSaid).toHaveText("This is not your current password.");
  await expect(page.getByLabel("Current password")).toBeFocused();
  expect(await accessibilityViolations(page)).toEqual([]);

  await openAccountSettings(page);
  await page
    .getByRole("button", { name: "Set up an authenticator app" })
    .click();
  await page.getByLabel("Code shown by the app").fill("000000");
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await expect(page.getByText(wrong)).toBeVisible();
  await openAccountSettings(page);
  const secret = await enableTotp(page);

  await page.context().clearCookies();
  // A wrong password is said, and the keyboard is back on the password.
  await signIn(page, email, "not-the-password-at-all");
  await expect(page.getByRole("alert")).toHaveText("Invalid email or password");
  await expect(page.getByLabel("Password")).toBeFocused();
  await signIn(page, email, password);
  const code = page.getByLabel("Authenticator code");
  await code.fill("000000");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(wrong);
  expect(await accessibilityViolations(page)).toEqual([]);

  // The browser drops the second step's cookie when its time is up.
  await page.context().clearCookies({ name: "__Host-tableurdb_mfa" });
  await code.fill(nextTotp(secret));
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Too much time, or too many tries: start again",
  );
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await signIn(page, email, password);
  await code.fill(nextTotp(secret));
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  expect(blocked).toEqual([]);
});

// A token of one's own: made, shown once, listed with the day it ends,
// and revoked once that is confirmed. Whatever uses it stops then, and a
// token is not made again: one click did it.
test("an API token is made, listed with the day it ends, and revoked once confirmed", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Token Maker");
  await openAccountSettings(page);
  // With no base checked, it reaches them all, and the form says so.
  const form = page.locator("form").filter({ hasText: "Reachable bases:" });
  await expect(form.getByText("All bases", { exact: true })).toBeVisible();
  await form.getByRole("checkbox").first().check();
  await expect(form.getByText("All bases", { exact: true })).toHaveCount(0);
  await form.getByRole("checkbox").first().uncheck();
  await page.getByLabel("Token name").fill("Nightly");
  await page.getByLabel("Days").fill("7");
  // Clicked twice in a row, it makes one token: the list holds one Nightly.
  await page.getByRole("button", { name: "Create", exact: true }).dblclick();
  const token = page.getByRole("listitem").filter({ hasText: "Nightly" });
  // A day, as every screen writes one: not the first ten characters of
  // an instant.
  await expect(token).toContainText(/expires on \d{2}\/\d{2}\/\d{4}/);
  await expect(token).toContainText("never used");
  expect(await accessibilityViolations(page)).toEqual([]);

  await token.getByRole("button", { name: "Revoke" }).click();
  const asking = page.getByRole("dialog", { name: "Revoke Nightly?" });
  await expect(asking).toContainText("is refused from now on");
  expect(await accessibilityViolations(page)).toEqual([]);
  await asking.getByRole("button", { name: "Cancel" }).click();
  await expect(token).toBeVisible();
  await token.getByRole("button", { name: "Revoke" }).click();
  await asking.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(token).toHaveCount(0);
  expect(blocked).toEqual([]);
});

// Each kind of notice goes where the person says (ADR 0123); a base or a
// table can be muted from the base's settings, and unmuted from either
// page; a security notice keeps its email; a link from no mail does nothing.
test("a person chooses where each notice goes, and mutes a base", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Notice Chooser");
  const baseId = /\/b\/([^/]+)/.exec(page.url())?.[1] ?? "";

  await openAccountSettings(page);
  const digest = page.getByLabel("Mention in a comment — Daily digest");
  await expect(digest).not.toBeChecked();
  // Shown once the server has kept it.
  await digest.click();
  await expect(digest).toBeChecked();
  const required = page.getByLabel("Your password changed — Email now");
  await expect(required).toBeChecked();
  await expect(required).toBeDisabled();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.reload();
  await expect(
    page.getByLabel("Mention in a comment — Daily digest"),
  ).toBeChecked();
  // Where a digest's mail leads, read on a phone: to these choices.
  await page.goto("/");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings#notifications");
  await expect(
    page.getByRole("heading", { name: "Notifications", exact: true }),
  ).toBeInViewport();
  await expect(page.locator("#notifications")).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 720 });

  await openBaseSettings(page, `/b/${baseId}`);
  await page.getByRole("button", { name: "Mute this base" }).click();
  await expect(
    page.getByRole("button", { name: "Unmute this base" }),
  ).toBeVisible();
  await openAccountSettings(page);
  const muted = page.getByRole("listitem").filter({
    has: page.getByRole("button", { name: "Remove" }),
  });
  await expect(muted).toHaveCount(1);
  await muted.getByRole("button", { name: "Remove" }).click();
  const nothingMuted = page.getByText(
    "Nothing muted. A base's settings mute it, or one of its tables.",
  );
  await expect(nothingMuted).toBeVisible();

  // A read that failed is no empty list: each part of the page says it
  // could not be loaded, and one "Try again" reads them all again.
  const pressAndRead = await failReads(
    page,
    /^(notifications\.preferences|auth\.tokens)$/,
  );
  await page.reload();
  const unread = page
    .getByRole("alert")
    .filter({ hasText: "This part of the page could not be loaded" });
  await expect(unread).toHaveCount(2);
  await expect(
    page.getByRole("heading", { name: "Account settings" }),
  ).toBeVisible();
  await expect(page.getByText("Muted places", { exact: true })).toHaveCount(0);
  await expect(nothingMuted).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await pressAndRead(unread.first().getByRole("button", { name: "Try again" }));
  await expect(
    page.getByLabel("Mention in a comment — Daily digest"),
  ).toBeChecked();
  await expect(nothingMuted).toBeVisible();
  await expect(unread).toHaveCount(0);

  // So does the bell: a list that could not be read is not "No
  // notifications".
  const pressAndReadBell = await failReads(page, /^notifications\.list$/);
  await page.reload();
  await expect(
    page.getByLabel("Mention in a comment — Daily digest"),
  ).toBeChecked();
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(unread).toHaveCount(1);
  await expect(page.getByText("No notifications")).toHaveCount(0);
  const reread = page.waitForResponse(
    (response) =>
      response.url().includes("notifications.list") && response.ok(),
  );
  await pressAndReadBell(unread.getByRole("button", { name: "Try again" }));
  await reread;
  await expect(unread).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto(`/notify/unsubscribe/${"a".repeat(30)}~${"b".repeat(43)}`);
  // Lost on the way, it is sent again from the page, as it stands.
  const stop = page.getByRole("button", { name: "Stop these emails" });
  const lose = (route: Route) => route.abort("internetdisconnected");
  await page.route("**/trpc/notifications.unsubscribe*", lose);
  await stop.click();
  await expect(page.getByRole("alert")).toHaveText(
    "The server could not be reached. Check your connection, then try again.",
  );
  await page.unroute("**/trpc/notifications.unsubscribe*", lose);
  await stop.click();
  await expect(page.getByRole("alert")).toHaveText("This link is not valid.");
  expect(blocked).toEqual([]);
});

// The instance takes so many sign-ins a minute from one address. The one
// past them is refused before any procedure runs, and the page said then
// that the server could not be reached: someone who mistyped a password a
// few times too many, or who shares an office's address, was told to
// check a connection that was fine.
test("a sign-in past its address's rate is told to wait, not to check its connection", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await page.goto("/login");
  // The page's own address spends its minute: sign-ins that name nobody,
  // until one is refused for their number. With little of the minute
  // left, the next one would be counted from nothing again: it is waited
  // out, and spent too. (Played twice in a minute, the journey finds the
  // minute already spent: the first is refused.)
  const refusedAs = await page.evaluate(async () => {
    for (let sent = 0; sent < 400; sent += 1) {
      const answer = await fetch("/trpc/auth.login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (answer.status !== 429) continue;
      const left = Number(answer.headers.get("retry-after"));
      if (left >= 15) {
        const said = (await answer.json()) as { code?: string };
        return said.code;
      }
      await new Promise((resolve) => setTimeout(resolve, left * 1_000 + 500));
    }
    return "never refused";
  });
  expect(refusedAs).toBe("rate_limited");

  await signIn(page, "nobody@example.com", "correct-horse-battery");
  const limited =
    "Too many requests came from your network in the last minute. Wait a moment, then try again.";
  await expect(page.getByRole("alert")).toHaveText(limited);
  expect(await accessibilityViolations(page)).toEqual([]);

  // The same on the way back from an organization's sign-in, refused for
  // that address's rate.
  await page.goto("/login?refused=rate_limited");
  await expect(page.getByRole("alert")).toHaveText(limited);
  expect(blocked).toEqual([]);
});

// One form takes another's place on the same page: the button pressed goes
// with the first, and the keyboard is put in the next one's field.
test("a forgotten password is asked for, and left, from the keyboard alone", async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "Forgot your password?" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Email")).toBeFocused();
  await page.keyboard.type("ada@example.org");
  await page.getByRole("button", { name: "Back to sign-in" }).focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Sign in", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Email")).toBeFocused();
  await expect(page.getByLabel("Email")).toHaveValue("ada@example.org");
});

// The first screen is drawn as a shape. One that lasts says what it waits
// for, and still opens by itself.
test("a page the server is slow to answer says so, then opens", async ({
  page,
}) => {
  await signUpWithTable(page, "Sam Slow");
  const { pathname } = new URL(page.url());
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/trpc/**", async (route) => {
    await answered;
    await route.continue();
  });
  await page.goto(pathname);
  const said = page.getByText("The server is slow to answer.");
  await expect(page.getByRole("status", { name: "Loading" })).toBeVisible();
  await expect(said).toHaveCount(0);
  await expect(said).toBeVisible({ timeout: 15_000 });
  expect(await accessibilityViolations(page)).toEqual([]);
  answer();
  await expect(page.getByRole("grid")).toBeVisible();
  await expect(said).toHaveCount(0);
});

// A page reads its lists again by itself. That is no sign of its person.
test("a page left open asks on its own and keeps no session", async ({
  page,
}) => {
  const { email } = await signUpWithTable(page, "Lena Left");
  const { pathname } = new URL(page.url());
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(pathname)?.[1] ?? "";
  await page.clock.install();
  await page.goto(pathname);
  await expect(page.getByRole("grid")).toBeVisible();
  await page.waitForLoadState("networkidle");

  const control = new pg.Client({ connectionString: clusterUrl() });
  await control.connect();
  const OWN = "user_id = (select id from users where email = $1)";
  const kept = async () =>
    (
      await control.query<{ kept: boolean }>(
        `select expires_at > now() + interval '5 minutes' as kept from sessions where ${OWN}`,
        [email],
      )
    ).rows.map((row) => row.kept);
  try {
    await page.clock.fastForward(120_000);
    await control.query(
      `update sessions set expires_at = now() + interval '1 minute' where ${OWN}`,
      [email],
    );
    const reread = page.waitForResponse(/\/trpc\/[^?]*rows\.read/);
    const added = await page.request.post("/trpc/rows.insertMany", {
      headers: { "x-tableurdb-unattended": "1" },
      data: { tableId, rows: [{ name: "From elsewhere" }] },
    });
    expect(added.ok()).toBe(true);
    expect((await reread).ok()).toBe(true);
    await expect(page.getByText("From elsewhere")).toBeVisible();
    expect(await kept()).toEqual([false]);

    // Someone is back.
    await page.mouse.move(400, 300);
    await expect.poll(kept).toEqual([true]);
  } finally {
    await control.end();
  }
});

// A page asks nothing of the server while someone writes, and a session
// ends when the server has not heard from it for a while.
test("a session is kept while its person writes, and what they wrote when it ends is theirs alone", async ({
  page,
}) => {
  const { email, secret } = await signUpWithTable(page, "Wanda Writes");
  const { pathname } = new URL(page.url());
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(pathname)?.[1] ?? "";
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: { tableId, rows: [{ name: "Alpha" }] },
  });
  expect(added.ok()).toBe(true);
  const listed = await page.request.get(
    `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
  );
  const rowId = /"id":"([0-9a-f-]{36})"/.exec(await listed.text())?.[1] ?? "";

  // Opened by its address, the row asks for no gesture: the first sign of
  // someone at work is the first key.
  const quiet = page.waitForLoadState("networkidle");
  await page.goto(`${pathname}?row=${rowId}`);
  const panel = page.getByLabel("Row details");
  const comment = panel.getByRole("textbox", { name: "Comment" });
  await expect(comment).toBeVisible();
  await quiet;
  await page.waitForLoadState("networkidle");

  const control = new pg.Client({ connectionString: clusterUrl() });
  await control.connect();
  try {
    const OWN = "user_id = (select id from users where email = $1)";
    await control.query(
      `update sessions set expires_at = now() + interval '1 minute' where ${OWN}`,
      [email],
    );
    await comment.focus();
    await page.keyboard.type("Half a thought");
    await expect
      .poll(async () => {
        const kept = await control.query<{ kept: boolean }>(
          `select expires_at > now() + interval '5 minutes' as kept from sessions where ${OWN}`,
          [email],
        );
        return kept.rows.map((row) => row.kept);
      })
      .toEqual([true]);
  } finally {
    await control.end();
  }

  // Ended from another tab, under an open editor. The sign-in page shows
  // nothing of what was being typed: anyone may be reading it.
  await panel.getByRole("button", { name: "Edit Notes" }).click();
  await page.keyboard.type("Private words");
  await page.request.post("/trpc/auth.logout", { data: {} });
  await page.waitForURL(/\/login/);
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByText("Private words")).toHaveCount(0);
  // They would be lost with the page, which asks before it is left.
  expect(await allSent(page)).toBe(false);

  // The same person finds it all again.
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-battery");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel(/code/i).first().fill(nextTotp(secret));
  await page.keyboard.press("Enter");
  await expect(page.getByText("What you typed: Private words")).toBeVisible();
  await expect(comment).toHaveValue("Half a thought");

  // Signed out on purpose, the notice leaves with them.
  await page.getByRole("button", { name: /Wanda Writes/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByText("Private words")).toHaveCount(0);
  expect(await allSent(page)).toBe(true);
});

// One browser, two people: the second signs in from another tab, by their
// organization's button, an application's, or a password.
test("a tab left open by one person is loaded anew for the next, who signs nothing of theirs", async ({
  page,
  browser,
}) => {
  const password = "correct-horse-battery"; // NOSONAR: a made-up account of a throwaway test database
  const stamp = uniqueStamp();
  const nora = `e2e-next-${stamp}@example.com`;
  const own = await browser.newPage();
  await signUp(own, { email: nora, name: `Nora ${stamp}`, password });

  await signUpWithTable(page, `Alma ${stamp}`, { base: `Shared ${stamp}` });
  const { pathname } = new URL(page.url());
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(pathname) ?? [];
  await send(page, "catalog.createBase", { name: `Alma alone ${stamp}` });
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "As it was" }],
  });
  const { token } = await send<{ token: string }>(page, "catalog.invite", {
    baseId,
    email: nora,
    role: "editor",
  });
  await send(own, "auth.acceptInvitation", { token });
  const noras = await own.context().cookies();
  await own.context().close();

  await page.goto(pathname);
  const almas = await page.context().cookies();
  const hers = page.getByRole("link", { name: `Alma alone ${stamp}` });
  await expect(hers).toBeVisible();
  const cell = page.getByRole("gridcell", { name: "As it was" });
  const type = async (text: string) => {
    await cell.dblclick();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(text);
  };
  // A cell half written holds its page, where the browser asks before it is
  // left; nobody here could answer for Alma.
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  // A row Nora adds reaches it all the same, and what is then asked would be
  // answered to Nora.
  await type("Typed by Alma");
  await page.context().addCookies(noras);
  await send(page, "rows.insertMany", {
    tableId,
    rows: [{ name: "Added by Nora" }],
  });
  await expect(
    page.getByRole("button", { name: `Nora ${stamp}` }),
  ).toBeVisible();
  // What Nora may read too is read anew, as it is kept.
  await expect(cell).toBeVisible();
  await expect(
    page.getByRole("gridcell", { name: "Added by Nora" }),
  ).toBeVisible();
  await expect(hers).toHaveCount(0);
  await expect(page.getByText("Typed by Alma")).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Nor is what one sends signed by the other.
  await type("Typed by Nora");
  await page.context().addCookies(almas);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: `Alma ${stamp}` }),
  ).toBeVisible();
  await expect(hers).toBeVisible();
  await expect(cell).toBeVisible();
  await expect(page.getByText("Typed by Nora")).toHaveCount(0);
  expect(asked).toEqual([]);
});

// The policy asks an administrator for a second factor before anything else:
// what they had come for is there once it is set up.
test("a second factor asked on the way leads back to the page asked for", async ({
  page,
}) => {
  const password = "correct-horse-battery"; // NOSONAR: a made-up account of a throwaway test database
  const stamp = uniqueStamp();
  const email = `e2e-onway-${stamp}@example.com`;
  const clientId = `tdbc_e2e_${stamp}`;
  await signUp(page, { email, name: `Onway ${stamp}`, password });
  const control = new pg.Client({ connectionString: journeysDatabaseUrl() });
  await control.connect();
  try {
    await control.query(MAKE_ADMINISTRATOR, [email]);
    await control.query(
      "insert into oauth_clients (client_id, name, secret_hash, redirect_uris, created_by) select $1, 'Way bridge', 'unused', array['https://app.example.org/callback'], id from users where email = $2",
      [clientId, email],
    );
  } finally {
    await control.end();
  }
  await page.context().clearCookies();
  const search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "https://app.example.org/callback",
    code_challenge: "c".repeat(43),
    code_challenge_method: "S256",
    state: "s1",
  });
  await page.goto(`/oauth/authorize?${search.toString()}`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByText("asks for a second factor", { exact: false }),
  ).toBeVisible();
  await enableTotp(page);
  await expect(
    page.getByText("Way bridge asks to reach bases you choose", {
      exact: false,
    }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.get("state")).toBe("s1");
});
