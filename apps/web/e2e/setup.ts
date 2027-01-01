import { randomBytes } from "node:crypto";
import { buffer } from "node:stream/consumers";
import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  type Download,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import { decodeBase32, totpCode } from "../../api/src/auth/totp-code.ts";
import { journeysDatabaseUrl } from "./database-url";

/**
 * The journeys' PostgreSQL as the cluster's own first role. A journey
 * that plays a client's administrator (a role and a database of the
 * client's) signs in as it: TableurDB's role may create neither role nor
 * anything in a database it does not own (ADR 0003).
 */
export function clusterUrl(): string {
  const url = new URL(journeysDatabaseUrl());
  url.username = "postgres";
  return url.toString();
}

/**
 * Collects what the page's security policy blocks. The app is served under
 * `script-src 'self'` and `connect-src 'self'`: a journey ends with this
 * list empty.
 */
export function watchPolicy(page: Page): string[] {
  const blocked: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy"))
      blocked.push(message.text());
  });
  return blocked;
}

/** What was downloaded, wherever the browser runs: a path is its own disk's. */
export async function downloadedBytes(download: Download): Promise<Buffer> {
  return buffer(await download.createReadStream());
}

/** The text of what was downloaded. */
export async function downloadedText(download: Download): Promise<string> {
  return (await downloadedBytes(download)).toString("utf8");
}

/** The procedures a call to `/trpc/` names, one or a batch's. */
function proceduresOf(url: URL): string[] {
  return decodeURIComponent(
    url.pathname.slice(url.pathname.indexOf("/trpc/") + "/trpc/".length),
  ).split(",");
}

/** How long a read asked while a button is pressed waits for the press. */
const PRESS_WAIT_MS = 2_000;

/**
 * Refuses the calls whose address `cut` takes, as `refuse` answers them,
 * until a button is pressed: what is returned presses it and lets them
 * through from then on, the read that press asks for included.
 *
 * The page also reads again by itself, when its link to the server comes
 * back. Let through before the press, that read takes the button away; after
 * it, the press may be refused. What is asked meanwhile waits for the press,
 * and is refused if none comes: the button is then there again.
 */
export async function refuseUntilPressed(
  page: Page,
  cut: (url: URL) => boolean,
  refuse: (route: Route) => Promise<void>,
): Promise<(button: Locator) => Promise<void>> {
  let refusing = true;
  let press: Promise<void> | null = null;
  await page.route(cut, async (route) => {
    if (press) {
      await Promise.race([
        press,
        new Promise((resolve) => setTimeout(resolve, PRESS_WAIT_MS)),
      ]);
    }
    await (refusing ? refuse(route) : route.fallback());
  });
  return async (button) => {
    let pressed = () => {};
    press = new Promise((resolve) => {
      pressed = resolve;
    });
    await button.click();
    refusing = false;
    pressed();
  };
}

/**
 * Fails the reads whose procedure `cut` matches, as the server answers
 * when its database is away, and lets every other call through, those
 * sent in the same batch included. Returns what presses "Try again" and
 * lets them through (`refuseUntilPressed`).
 */
export function failReads(
  page: Page,
  cut: RegExp,
): Promise<(button: Locator) => Promise<void>> {
  const failure = (path: string) => ({
    error: {
      message: "Internal server error",
      code: -32603,
      data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500, path },
    },
  });
  const refuse = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const calls = proceduresOf(url);
    if (request.method() !== "GET") {
      await route.fallback();
      return;
    }
    if (url.searchParams.get("batch") !== "1") {
      await route.fulfill({ status: 500, json: failure(calls[0] ?? "") });
      return;
    }
    const response = await route.fetch();
    const answers = (await response.json()) as unknown[];
    await route.fulfill({
      response,
      status: 207,
      json: answers.map((answer, index) => {
        const call = calls[index] ?? "";
        return cut.test(call) ? failure(call) : answer;
      }),
    });
  };
  return refuseUntilPressed(
    page,
    (url) =>
      url.pathname.includes("/trpc/") &&
      proceduresOf(url).some((call) => cut.test(call)),
    refuse,
  );
}

/**
 * Cuts the connection under the changes whose procedure `cut` matches, as
 * a network gone would, and lets every other call through. Returns what
 * lets them through again.
 */
export async function loseWrites(
  page: Page,
  cut: RegExp,
): Promise<() => Promise<void>> {
  const handle = async (route: Route) => {
    const request = route.request();
    const calls = proceduresOf(new URL(request.url()));
    if (request.method() === "POST" && calls.some((call) => cut.test(call))) {
      await route.abort("internetdisconnected");
      return;
    }
    await route.continue();
  };
  await page.route("**/trpc/**", handle);
  return () => page.unroute("**/trpc/**", handle);
}

/**
 * Lets the changes whose procedure `cut` matches reach the server, and cuts
 * the connection under their replies: what was asked is done, and the page
 * hears nothing of it. Returns what lets the replies through again.
 */
export async function loseReplies(
  page: Page,
  cut: RegExp,
): Promise<() => Promise<void>> {
  const handle = async (route: Route) => {
    const request = route.request();
    const calls = proceduresOf(new URL(request.url()));
    if (request.method() === "POST" && calls.some((call) => cut.test(call))) {
      const response = await route.fetch();
      expect(response.ok(), await response.text()).toBe(true);
      await route.abort("connectionreset");
      return;
    }
    await route.continue();
  };
  await page.route("**/trpc/**", handle);
  return () => page.unroute("**/trpc/**", handle);
}

/**
 * Lets the calls whose procedure `held` matches reach the server, and keeps
 * their answers from the page, as a slow network does, until what it returns
 * is called.
 */
export async function holdReplies(
  page: Page,
  held: RegExp,
): Promise<() => Promise<void>> {
  let holding = true;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = new Set<Promise<void>>();
  const answerLate = async (route: Route) => {
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  };
  const handle = async (route: Route) => {
    const calls = proceduresOf(new URL(route.request().url()));
    if (!holding || !calls.some((call) => held.test(call))) {
      await route.fallback();
      return;
    }
    const answered = answerLate(route);
    waiting.add(answered);
    await answered;
  };
  await page.route("**/trpc/**", handle);
  // The route stays, and lets everything by: taken off, it would answer by
  // itself a call on its way, which is then answered twice.
  return async () => {
    holding = false;
    release();
    await Promise.all(waiting);
  };
}

/**
 * Collects what the page fails on with nobody to catch it: an exception
 * thrown, a promise refused. A refusal the page tells the person is no
 * such failure: a journey that meets some ends with this list empty.
 */
export function watchFailures(page: Page): string[] {
  const failures: string[] = [];
  const webkit = page.context().browser()?.browserType().name() === "webkit";
  page.on("pageerror", (error) => {
    const failure = `${error.name}: ${error.message}`;
    if (webkit && reportedByWebKitAlone(failure, page.url())) return;
    failures.push(failure);
  });
  return failures;
}

/**
 * What WebKit reports as an error of the page, where no script failed: a
 * resize observer's notifications left for the next frame, and a request
 * to the app's own origin that a navigation cut short, which it says was
 * refused "due to access control checks". Chromium reports neither.
 */
function reportedByWebKitAlone(failure: string, address: string): boolean {
  if (
    failure ===
    ": ResizeObserver loop completed with undelivered notifications."
  ) {
    return true;
  }
  const cut =
    /^Fetch API cannot load https?:\s*\/+([^/\s]+)\/\S* due to access control checks\.$/.exec(
      failure,
    );
  return cut !== null && cut[1] === new URL(address).host;
}

/** A unique part for a journey's names: time, then random bytes. */
export function uniqueStamp(): string {
  return `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
}

/** The mail catcher of `scripts/e2e.sh` (docker/compose.e2e.yml). */
const MAIL_API = process.env.MAIL_API ?? "http://127.0.0.1:8026/api/v1";

/**
 * The path of the newest link of this app of the given kind mailed to
 * `to`, waiting for the mail to arrive.
 */
export async function mailedLink(
  to: string,
  kind: "signup" | "reset" | "invite",
): Promise<string> {
  const link = new RegExp(`/${kind}/[A-Za-z0-9_-]{43}`);
  const deadline = Date.now() + 20_000;
  for (;;) {
    const search = await fetch(
      `${MAIL_API}/search?query=${encodeURIComponent(`to:"${to}"`)}`,
    );
    const { messages } = (await search.json()) as {
      messages: Array<{ ID: string }>;
    };
    // Newest first.
    for (const message of messages) {
      const read = await fetch(`${MAIL_API}/message/${message.ID}`);
      const { Text } = (await read.json()) as { Text: string };
      const found = link.exec(Text)?.[0];
      if (found) return found;
    }
    if (Date.now() > deadline) {
      throw new Error(`no ${kind} link mailed to ${to}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * The newest mail to `to` whose subject holds `subject`, waiting for it to
 * arrive: who it says it is from, its subject, and its text.
 */
export async function mailedMessage(
  to: string,
  subject: string,
): Promise<{ fromName: string; subject: string; text: string }> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const search = await fetch(
      `${MAIL_API}/search?query=${encodeURIComponent(`to:"${to}" subject:"${subject}"`)}`,
    );
    const { messages } = (await search.json()) as {
      messages: Array<{ ID: string }>;
    };
    const newest = messages[0];
    if (newest) {
      const read = await fetch(`${MAIL_API}/message/${newest.ID}`);
      const message = (await read.json()) as {
        From: { Name: string };
        Subject: string;
        Text: string;
      };
      return {
        fromName: message.From.Name,
        subject: message.Subject,
        text: message.Text,
      };
    }
    if (Date.now() > deadline) {
      throw new Error(`no mail "${subject}" to ${to}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * The six-digit code of the newest mail to `to` whose subject holds
 * `subject`, alone on its line.
 */
export async function mailedCode(to: string, subject: string): Promise<string> {
  const { text } = await mailedMessage(to, subject);
  const code = /^(\d{6})$/m.exec(text.replace(/\r/g, ""))?.[1];
  if (!code) throw new Error(`no code in the mail "${subject}" to ${to}`);
  return code;
}

/**
 * The journeys meet the grid as a person who has hidden its tips and
 * finished the product tour, on every page of their browser; a journey
 * that shows them opts in (`gridTips`, `productTour`).
 */
async function hideFirstVisitChrome(
  page: Page,
  options: { gridTips?: boolean; productTour?: boolean } = {},
): Promise<void> {
  const hideTips = !options.gridTips;
  const hideTour = !options.productTour;
  await page.context().addInitScript(
    ({ tips, tour }) => {
      // A page that has not gone anywhere yet has no storage to read.
      if (window.origin === "null") return;
      if (tips) window.localStorage.setItem("tableurdb_grid_tips", "hidden");
      if (tour) window.localStorage.setItem("tableurdb_product_tour", "done");
    },
    { tips: hideTips, tour: hideTour },
  );
}

/** Keeps what a page says in an alert, and gives all it has said, read since. */
export async function alertsOf(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver(() => {
      for (const alert of document.querySelectorAll('[role="alert"]')) {
        said.push(alert.textContent);
      }
    }).observe(document, { childList: true, subtree: true });
  });
  return () =>
    page.evaluate(() => (window as unknown as { said: string[] }).said);
}

/**
 * A new account, made as a person makes one, on the first-run page. Past
 * the instance's first account, the sign-up mails a link to the address,
 * opened here with the same password (ADR 0058).
 */
export async function signUp(
  page: Page,
  input: { email: string; name: string; password: string },
  options: { gridTips?: boolean; productTour?: boolean } = {},
): Promise<void> {
  await hideFirstVisitChrome(page, options);
  await page.goto("/signup");
  await page.getByLabel("Email").fill(input.email);
  await page.getByLabel("Display name").fill(input.name);
  await page.getByLabel("Password").fill(input.password);
  await page.getByRole("button", { name: "Create an account" }).click();
  // The address reads /welcome before the app has drawn the page: Firefox
  // and WebKit drop a navigation started in between for the app's own.
  const welcome = page.getByRole("list", { name: "Steps" });
  const mailed = page.getByRole("heading", { name: "Check your email" });
  const refused = page.getByRole("alert");
  /** Waits for the page to go on, and says why where it is refused. */
  const goesOn = async (to: Locator) => {
    await to.or(refused).first().waitFor();
    if (await to.isVisible()) return;
    const said = (await refused.allInnerTexts()).join(" ");
    throw new Error(`${input.email} is refused: ${said}`);
  };
  await goesOn(welcome.or(mailed));
  if (await mailed.isVisible()) {
    await page.goto(await mailedLink(input.email, "signup"));
    await page.getByLabel("Password").fill(input.password);
    await page.getByRole("button", { name: "Create my account" }).click();
    await goesOn(welcome);
  }
}

/** Signs in with a password, from the sign-in page. */
export async function signIn(
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  await hideFirstVisitChrome(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/**
 * Reads the app in a language, kept with the account as its menu keeps it:
 * the page takes the account's language, whatever this browser holds.
 */
export async function readIn(page: Page, locale: string): Promise<void> {
  const status = await page.evaluate(async (spoken) => {
    const answer = await fetch("/trpc/auth.setLanguage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale: spoken }),
    });
    return answer.status;
  }, locale);
  expect(status, `the language ${locale} kept`).toBe(200);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

/**
 * Sets up an authenticator for the signed-in account, on a page that
 * offers it (the welcome page, the account page), and returns its secret.
 */
export async function enableTotp(page: Page): Promise<string> {
  await page
    .getByRole("button", { name: "Set up an authenticator app" })
    .click();
  await page
    .getByRole("img", { name: "Code to scan with your authenticator app" })
    .waitFor();
  const secret = await page.getByLabel("Setup key").inputValue();
  await page
    .getByLabel("Code shown by the app")
    .fill(totpCode(decodeBase32(secret), Date.now()));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("button", { name: "I saved the codes" }).click();
  return secret;
}

/** A code of the next step: the one that enrolled is spent. */
export function nextTotp(secret: string): string {
  return totpCode(decodeBase32(secret), Date.now() + 30_000);
}

/**
 * A new account with a second factor, a base, and a table, open on its
 * grid. Each journey gets its own account, so journeys run side by side.
 * The base is "Lab" unless `base` names it: a journey that looks for its
 * own among every base of the instance gives it a name of its own.
 */
export async function signUpWithTable(
  page: Page,
  name: string,
  options: { gridTips?: boolean; productTour?: boolean; base?: string } = {},
): Promise<{ email: string; secret: string }> {
  const stamp = uniqueStamp();
  const email = `e2e-${stamp}@example.com`;
  await signUp(
    page,
    { email, name, password: "correct-horse-battery" }, // NOSONAR: a made-up account of a throwaway test database
    options,
  );

  const secret = await enableTotp(page);

  // A new base is a page of two steps: where it starts, then its name.
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "New base" }).first().click();
  await main.getByRole("button", { name: "Next", exact: true }).click();
  await main.getByLabel("Base name").fill(options.base ?? "Lab");
  await main.getByRole("button", { name: "Create", exact: true }).click();
  // A modal leaves the page behind it inert: actions are looked up in it.
  const dialog = page.getByRole("dialog");
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("button", { name: "Add a table" })
    .click();
  await dialog.getByLabel("Table name").fill("Samples");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("grid").waitFor();
  return { email, secret };
}

/**
 * What reflects an element's ARIA references. Before 163, Firefox ends the
 * page when one of them is read on the same element from two script worlds:
 * Playwright's locators read them from their own world, axe from the page's.
 */
const ARIA_REFERENCES = [
  "ariaActiveDescendantElement",
  "ariaControlsElements",
  "ariaDescribedByElements",
  "ariaDetailsElements",
  "ariaErrorMessageElements",
  "ariaFlowToElements",
  "ariaLabelledByElements",
  "ariaOwnsElements",
];

function readsReferencesOnce(page: Page): boolean {
  const browser = page.context().browser();
  return (
    browser?.browserType().name() === "firefox" &&
    Number.parseInt(browser.version(), 10) < 163
  );
}

/**
 * Takes the reference properties out of each frame's own world while axe
 * reads it, and puts them back. Without them, axe reads each reference from
 * its attribute, as in a browser that has none: the same names, the same
 * rules, and no second read.
 */
async function setReferences(page: Page, present: boolean): Promise<void> {
  for (const frame of page.frames()) {
    await frame.evaluate(
      ({ names, present }) => {
        const held = window as unknown as {
          ariaReferences?: Array<[string, PropertyDescriptor | undefined]>;
        };
        if (!present) {
          held.ariaReferences = names.map((name) => [
            name,
            Object.getOwnPropertyDescriptor(Element.prototype, name),
          ]);
          for (const name of names) {
            Object.defineProperty(Element.prototype, name, {
              configurable: true,
              get: () => null,
            });
          }
          return;
        }
        for (const [name, descriptor] of held.ariaReferences ?? []) {
          if (descriptor)
            Object.defineProperty(Element.prototype, name, descriptor);
          else Reflect.deleteProperty(Element.prototype, name);
        }
        delete held.ariaReferences;
      },
      { names: ARIA_REFERENCES, present },
    );
  }
}

/**
 * A settings page's save, said beside what was saved (`SavedHere`):
 * "Saved at" and the time, where a toast once said "Saved".
 */
export function savedHere(scope: Page | Locator): Locator {
  return scope.getByRole("status").filter({ hasText: /^Saved at / });
}

/**
 * The server's answer to one procedure, awaited after the gesture that
 * calls it and set up before: what a change the page shows in place,
 * with no word of its own, is waited on.
 */
export function answered(page: Page, procedure: string): Promise<unknown> {
  return page.waitForResponse(
    (response) =>
      response.ok() &&
      new URL(response.url()).pathname
        .replace(/^\/trpc\//, "")
        .split(",")
        .includes(procedure),
  );
}

/**
 * Checks the page against WCAG 2.2 A and AA with axe: a journey asserts
 * the list of violations is empty, each named with the nodes it found.
 */
export async function accessibilityViolations(page: Page): Promise<string[]> {
  // A fading toast or an opening popover is measured once it has settled.
  await page.waitForFunction(() =>
    [...document.querySelectorAll("[data-sonner-toast]")].every(
      (toast) => getComputedStyle(toast).opacity === "1",
    ),
  );
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getTiming().iterations !==
            Number.POSITIVE_INFINITY,
        )
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
  const once = readsReferencesOnce(page);
  if (once) await setReferences(page, false);
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  if (once) await setReferences(page, true);
  return result.violations.map(
    (violation) =>
      `${violation.id}: ${violation.nodes
        .map(
          (node) =>
            `${node.target.join(" ")} ${node.html.replace(/\s+/g, " ").slice(0, 160)}`,
        )
        .join(", ")}`,
  );
}

/** On a phone, nothing to scroll sideways and nothing a check complains of. */
export async function fitsAPhone(page: Page) {
  await page.setViewportSize({ width: 390, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(await accessibilityViolations(page)).toEqual([]);
  // The check opened a page of its own, which took the keyboard.
  await page.bringToFront();
  await page.setViewportSize({ width: 1280, height: 720 });
}

/** What is said of what someone else saved meanwhile (ADR 0311). */
export const SAVED_MEANWHILE =
  "Someone else saved this meanwhile: your change is not saved";

/**
 * Opens a page of Administration through its own navigation (ROADMAP
 * #49): a section, then one of its pages when it has several.
 */
export async function openAdmin(
  page: Page,
  section: string,
  subpage?: string,
): Promise<void> {
  // One rail (ADR 0190): a section of several pages is a group named
  // after it, one of a single page a link of its own.
  const rail = page.getByRole("navigation", { name: "Administration" });
  const group = rail.getByRole("group", { name: section, exact: true });
  await expect(rail.getByRole("link").first()).toBeVisible();
  if (subpage) {
    await group.getByRole("link", { name: subpage, exact: true }).click();
  } else if ((await group.count()) > 0) {
    await group.getByRole("link").first().click();
  } else {
    await rail.getByRole("link", { name: section, exact: true }).click();
  }
}

/**
 * Opens a page once it has read and drawn its parts. Each part grows as
 * its read answers, and what lies below it moves: a button pressed as it
 * moves is released off it, and nothing is asked.
 */
async function openOnceRead(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
}

/** Opens a base's settings once they are drawn. */
export async function openBaseSettings(
  page: Page,
  base: string,
): Promise<void> {
  await openOnceRead(page, `${base}/settings`);
}

/**
 * Opens the account's page once it is drawn: the notifications' table
 * grows there above the password and the second factor.
 */
export async function openAccountSettings(page: Page): Promise<void> {
  await openOnceRead(page, "/settings");
}

/**
 * Finds one account in Administration's list by its address: the list
 * follows the search box a moment after typing stops.
 */
export async function findAccount(page: Page, email: string): Promise<void> {
  await page.getByLabel("Search accounts").fill(email);
  await expect(page.getByText("1 account", { exact: true })).toBeVisible();
}

/**
 * Whether the page may be left: it asks while a change would be lost with
 * it. One that has gone is not written yet: what a journey then reads from
 * the server is polled. Once the page has been quiet, `networkidle` waits for
 * nothing, and a page loaded again too soon sends none of what is left.
 */
export const allSent = (page: Page): Promise<boolean> =>
  page.evaluate(() =>
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  );

/**
 * Picks a field's type in the field dialog: its "Type" button opens the
 * list of types, where one is chosen by its name.
 */
export async function pickFieldType(
  page: Page,
  dialog: Locator,
  type: string,
): Promise<void> {
  await dialog.getByLabel("Type", { exact: true }).click();
  // An option is read with its description: it is found by its name.
  await page
    .getByRole("option")
    .filter({ has: page.getByText(type, { exact: true }) })
    .click();
}

/**
 * Gives the password a sensitive Administration action asks for again
 * (ROADMAP #28). Once given, the next five minutes ask nothing.
 */
export async function proveItIsYou(
  page: Page,
  password = "correct-horse-battery",
): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Confirm it is you" });
  await dialog.getByLabel("Password").fill(password);
  await dialog.getByRole("button", { name: "Confirm" }).click();
  await expect(dialog).toBeHidden();
}

/**
 * The SQL that makes the account an address names an administrator, as
 * an attribution at the instance (ADR 0131), on the change trail in that
 * account's own name: for a journey's control connection, one statement.
 */
export const MAKE_ADMINISTRATOR = `
  with who as (
    select id, set_config('tableurdb.user_id', id::text, true) as said
    from users where email = $1
  )
  insert into attributions (user_id, scope, instance_role)
  select id, 'instance', 'administrator' from who where said is not null
  on conflict (user_id, instance_role) where instance_role is not null
  do nothing`;

/** What a signed-in page asks the API to make, and what it made. */
export const makingAs =
  (page: Page) => async (procedure: string, data: object) => {
    const answer = await page.request.post(`/trpc/${procedure}`, { data });
    expect(answer.ok(), await answer.text()).toBe(true);
    return (
      (await answer.json()) as {
        result: { data: { id: string; token: string } };
      }
    ).result.data;
  };

/** A signed-in person's table with these fields, and a form that asks them. */
export async function formAsking(
  page: Page,
  form: string,
  fields: ReadonlyArray<readonly [string, string, string]>,
) {
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  for (const [name, label, fieldType] of fields) {
    await made("catalog.addColumn", { tableId, name, label, fieldType });
  }
  const view = await made("catalog.createView", {
    tableId,
    name: form,
    viewType: "form",
  });
  return { made, view };
}
