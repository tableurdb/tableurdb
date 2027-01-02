import { expect, test, type Browser, type Locator, type Page } from "./journey";
import pg from "pg";
import {
  accessibilityViolations,
  answered,
  clusterUrl,
  enableTotp,
  fitsAPhone,
  formAsking,
  loseReplies,
  mailedMessage,
  makingAs,
  openAccountSettings,
  openBaseSettings,
  refuseUntilPressed,
  SAVED_MEANWHILE,
  savedHere,
  signUp,
  signUpWithTable,
  uniqueStamp,
  watchPolicy,
} from "./setup";

/**
 * Addresses of their own: this journey makes two accounts, and sign-ups
 * are counted per client address, which the other journeys share.
 */
const from = (address: string) => ({
  ignoreHTTPSErrors: true,
  extraHTTPHeaders: { "x-forwarded-for": address },
});
/** Writes what no gesture of the screen makes. */
async function inCluster(text: string, values: unknown[]): Promise<void> {
  const control = new pg.Client({ connectionString: clusterUrl() });
  await control.connect();
  try {
    await control.query(text, values);
  } finally {
    await control.end();
  }
}
/**
 * What a site's page says of a frame it was refused, and what its frames
 * ask the server from now on. A shared form is drawn from what it asks
 * (share.open): a frame that asks nothing runs no form. Read so in every
 * browser: Firefox puts a page of its own in a refused frame, which
 * nothing can look into.
 */
function frameTraffic(site: Page): { refused: string[]; asked: string[] } {
  const refused: string[] = [];
  const asked: string[] = [];
  site.on("console", (message) => {
    if (message.text().includes("frame-ancestors")) {
      refused.push(message.text());
    }
  });
  site.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/trpc/")) {
      asked.push(request.url());
    }
  });
  return { refused, asked };
}

test.use({
  // The last journey answers for two sites that frame a link. Chromium
  // takes them for public sites asking for a page of this machine, and
  // refuses that before any policy is read: a real site and its instance
  // are on the same side of that line, so the check is left out here.
  // Chromium's own switches: another browser refuses to start with them.
  launchOptions: [
    async ({ browserName }, use) => {
      await use(
        browserName === "chromium"
          ? {
              args: [
                "--ignore-certificate-errors",
                "--disable-features=LocalNetworkAccessChecks",
              ],
            }
          : {},
      );
    },
    { scope: "worker" },
  ],
});

// A role given to an address: the owner is told the same thing whether or
// not the address has an account, and the person who has one finds the
// invitation on their home page and accepts it there, without a link.
// The owner then keeps them to some rows and hides a field from them: the
// settings show the table as they read it, and their own grid agrees.
test("an owner invites an address, its account accepts, and reads what its permissions leave", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);

  await signUpWithTable(page, "Olive Owner");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const tablePath = new URL(page.url()).pathname;
  for (const column of [
    { name: "unit_price", label: "Unit price", fieldType: "number" },
    { name: "seller", label: "Seller", fieldType: "text" },
  ]) {
    const added = await page.request.post("/trpc/catalog.addColumn", {
      data: { tableId, ...column },
    });
    expect(added.ok(), await added.text()).toBe(true);
  }
  const filled = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: [
        { name: "Chair", seller: "ada", unit_price: "120" },
        { name: "Desk", seller: "bob", unit_price: "480" },
        { name: "Lamp", seller: "ada", unit_price: "35" },
      ],
    },
  });
  expect(filled.ok(), await filled.text()).toBe(true);
  // The person invited already has an account, made in their own browser.
  // The owner comes first: an instance's first account administers it, and
  // an administrator is asked for a second factor before anything else.
  const own = await browser.newContext(from("198.51.100.61"));
  const guest = await own.newPage();
  const stamp = uniqueStamp();
  const guestEmail = `e2e-guest-${stamp}@example.com`;
  await signUp(guest, {
    email: guestEmail,
    name: `Guest ${stamp}`,
    password: "correct-horse-battery",
  });

  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";

  // Not invited yet, the guest follows a link to each page of the base:
  // every one says the base is not shared with them, and asks nothing
  // about it. Only the base's own page did: the others stayed blank, or
  // offered to try again what the server had refused.
  const refused: string[] = [];
  const note = (response: { status(): number; url(): string }) => {
    if (response.status() >= 400) {
      refused.push(
        `${String(response.status())} ${new URL(response.url()).pathname}`,
      );
    }
  };
  guest.on("response", note);
  const nobody = "11111111-1111-4111-8111-111111111111";
  for (const path of [
    tablePath,
    `${base}/settings`,
    `${base}/activity`,
    `${base}/api`,
    `${base}/dashboards`,
    `${base}/dashboards/${nobody}`,
    base,
  ]) {
    await guest.goto(path);
    await expect(
      guest.getByText("This base does not exist or is not shared with you."),
    ).toBeVisible();
  }
  // It offers the way home, which a phone's folded navigation hides.
  await expect(
    guest.getByRole("main").getByRole("link", { name: "Back to home" }),
  ).toBeVisible();
  expect(refused).toEqual([]);
  guest.off("response", note);
  // An address the app has no page for says whose instance it is in, and
  // leads home.
  await guest.goto("/nowhere-at-all");
  await expect(
    guest.getByRole("heading", { name: "Page not found" }),
  ).toBeVisible();
  await expect(guest.getByText("No page has this address.")).toBeVisible();
  expect(await accessibilityViolations(guest)).toEqual([]);
  await guest.getByRole("link", { name: "Back to home" }).click();
  await expect(guest).toHaveURL(/\/$/);
  // In a base of one's own, a table or a dashboard that is not there is
  // said so too, the table without a word to the server.
  page.on("response", note);
  await page.goto(`${base}/t/${nobody}`);
  await expect(
    page.getByText("This table does not exist or is not shared with you."),
  ).toBeVisible();
  expect(refused).toEqual([]);
  page.off("response", note);
  // The way out is the base, which is still there.
  await page
    .getByRole("main")
    .getByRole("link", { name: "Open the base" })
    .click();
  await expect(page).toHaveURL(new RegExp(`${base}$`));
  await page.goto(`${base}/dashboards/${nobody}`);
  await expect(page.getByText("This dashboard does not exist.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);

  await openBaseSettings(page, base);
  await page.getByLabel("Invite by email").fill(guestEmail);
  // The role is named as the person will read it in the invitation.
  await page
    .locator("form", { has: page.getByLabel("Invite by email") })
    .getByRole("combobox", { name: "Role" })
    .selectOption({ label: "Commenter" });
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  // Not "Access granted": nothing says the address has an account.
  await expect(page.getByText(/^Invitation (emailed|created)$/)).toBeVisible();
  await expect(page.getByText(guestEmail)).toBeVisible();

  await guest.goto("/");
  const invitations = guest.getByRole("region", { name: "Invitations" });
  await expect(
    invitations.getByText("Olive Owner invites you to Lab as Commenter"),
  ).toBeVisible();
  expect(await accessibilityViolations(guest)).toEqual([]);
  await invitations.getByRole("button", { name: "Accept" }).click();
  await expect(guest.getByText("You joined Lab")).toBeVisible();
  await expect(invitations).toBeHidden();
  await expect(
    guest
      .getByRole("navigation", { name: "Bases" })
      .getByRole("link", { name: "Lab", exact: true }),
  ).toBeVisible();

  // A role given until a day (ADR 0146): asked the day, it says it misses
  // one, then lists it; "No end" takes it away.
  await openBaseSettings(page, base);
  await page
    .getByRole("button", { name: `No end for the role of Guest ${stamp}` })
    .click();
  const ending = page.getByRole("dialog", {
    name: `When does the role of Guest ${stamp} end?`,
  });
  await ending.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    ending.getByText("Choose the last day the role gives."),
  ).toBeVisible();
  await ending.getByRole("spinbutton").first().focus();
  await page.keyboard.type("31122030");
  expect(await accessibilityViolations(page)).toEqual([]);
  const saved = page.waitForResponse((response) =>
    response.url().includes("catalog.setRoleEnd"),
  );
  await ending.getByRole("button", { name: "Save", exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await page
    .getByRole("button", {
      name: `Until 31/12/2030 for the role of Guest ${stamp}`,
    })
    .click();
  await page
    .getByRole("dialog", { name: `When does the role of Guest ${stamp} end?` })
    .getByRole("button", { name: "No end", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: `No end for the role of Guest ${stamp}` }),
  ).toBeVisible();

  // On a phone and a tablet, whose role it is stays readable, and the button
  // that takes it back on the screen.
  const wide = page.viewportSize() ?? { width: 1280, height: 720 };
  const remove = page.getByRole("button", { name: `Remove Guest ${stamp}` });
  const named = page
    .getByRole("listitem")
    .filter({ has: remove })
    .getByText(`Guest ${stamp}`, { exact: true });
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await expect
      .poll(async () => (await named.boundingBox())?.width ?? 0)
      .toBeGreaterThan(100);
    const end = await remove.boundingBox();
    expect((end?.x ?? width) + (end?.width ?? 0)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize(wide);

  // Their permissions on the table. The settings are opened anew: the
  // list of members arrives after the panel, and "View as" answers at
  // once for the member it shows, who is the guest, not the owner, whom
  // no permission restricts.
  await openBaseSettings(page, base);
  const rules = page.getByRole("region", { name: "Permissions on Samples" });
  await expect(
    rules.getByLabel("Whose permissions are set").getByRole("option"),
  ).toHaveText([`Guest ${stamp}`]);
  // Their role on the base gives the table whole: given table by table, a
  // rule may then narrow this one alone.
  await expect(
    rules.getByText(
      `Guest ${stamp} reaches this table through their role on the base`,
    ),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await rules
    .getByRole("button", { name: "Give the role table by table" })
    .click();
  // Asked first, with what changes for the tables made later.
  const asked = page.getByRole("dialog", {
    name: `Give Guest ${stamp} their role table by table?`,
  });
  await expect(
    asked.getByText("a table made later is not theirs", { exact: false }),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await asked.getByRole("button", { name: "Give it table by table" }).click();
  await expect(asked).toBeHidden();
  await rules.getByRole("button", { name: "View as" }).click();
  const preview = rules.getByRole("region", {
    name: `Preview: Guest ${stamp}`,
  });
  // Their role in words, and every row.
  await expect(preview.getByText("Commenter · 3 visible rows")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  // Only the rows of one seller, and no price.
  await rules
    .getByLabel("Rows this member sees")
    .selectOption({ label: "Only the rows that match" });
  await rules.getByRole("button", { name: "Add a condition" }).click();
  await rules
    .getByLabel("Field", { exact: true })
    .selectOption({ label: "Seller" });
  // A condition without its value is not saved: left out, it would hide nothing.
  await rules.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.getByText(
      "The condition on Seller has no value yet: give it one, or remove it.",
    ),
  ).toBeVisible();
  await rules.getByLabel("Value").fill("ada");
  await rules
    .getByLabel("What this member may do with Unit price")
    .selectOption({ label: "Hidden" });
  await expect(
    preview.getByText("Changes not saved yet are not in this preview."),
  ).toBeVisible();
  // Not saved yet, they are not lost by a click elsewhere.
  await page.getByRole("link", { name: "Dashboards" }).click();
  const leaving = page.getByRole("dialog", { name: "Leave without saving?" });
  await leaving.getByRole("button", { name: "Cancel" }).click();
  await expect(
    rules.getByLabel("What this member may do with Unit price"),
  ).toHaveValue("hide");
  expect(await accessibilityViolations(page)).toEqual([]);
  await rules.getByRole("button", { name: "Save", exact: true }).click();
  await expect(savedHere(rules)).toBeVisible();
  // The table as they read it: two rows, the fields by their labels, none
  // to write, since a commenter writes no row.
  await expect(preview.getByText("Commenter · 2 visible rows")).toBeVisible();
  await expect(preview.getByRole("columnheader")).toHaveText([
    "Name (read only)",
    "Notes (read only)",
    "Status (read only)",
    "Seller (read only)",
  ]);
  await expect(preview.getByRole("cell", { name: "Chair" })).toBeVisible();
  await expect(preview.getByRole("cell", { name: "Lamp" })).toBeVisible();
  await expect(preview.getByRole("cell", { name: "Desk" })).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  // Their own grid agrees.
  await guest.goto(tablePath);
  await expect(guest.getByRole("gridcell", { name: "Chair" })).toBeVisible();
  await expect(guest.getByRole("gridcell", { name: "Lamp" })).toBeVisible();
  await expect(guest.getByRole("gridcell", { name: "Desk" })).toHaveCount(0);
  await expect(
    guest.getByRole("columnheader", { name: /Unit price/ }),
  ).toHaveCount(0);
  // The order they read a view in is theirs, and is still there after a
  // look at another view: it was gone on the way back.
  const second = await page.request.post("/trpc/catalog.createView", {
    data: { tableId, name: "Second", viewType: "grid" },
  });
  expect(second.ok(), await second.text()).toBe(true);
  await guest.reload();
  const firstRow = guest
    .locator('[role="gridcell"][data-column="name"]')
    .first();
  await expect(firstRow).toHaveText("Chair");
  await guest.getByRole("button", { name: "Name field menu" }).click();
  await guest.getByRole("menuitem", { name: "Sort Z → A" }).click();
  await expect(firstRow).toHaveText("Lamp");
  const theirViews = guest.getByRole("navigation", { name: "Views" });
  await theirViews.getByRole("link", { name: "Second" }).click();
  await expect(firstRow).toHaveText("Chair");
  await theirViews.getByRole("link", { name: "Grid" }).click();
  await expect(firstRow).toHaveText("Lamp");
  // A view's earlier versions speak of every field: not offered to them.
  await guest.getByRole("button", { name: "View actions" }).click();
  await expect(guest.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await expect(
    guest.getByRole("menuitem", { name: "Earlier versions" }),
  ).toHaveCount(0);
  await guest.keyboard.press("Escape");
  // That order goes when they leave the table: the bar says so, and keeps
  // it in a copy of the view, which is theirs.
  await guest.getByRole("button", { name: "Local settings" }).click();
  const local = guest.getByRole("dialog", { name: "Local settings" });
  await expect(local.getByText(/until you leave the table/)).toBeVisible();
  expect(await accessibilityViolations(guest)).toEqual([]);
  await local
    .getByRole("button", { name: "Keep them in a copy of the view" })
    .click();
  await expect(
    theirViews.getByRole("link", { name: /^Grid \(copy\)/ }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    guest.getByRole("button", { name: "Local settings" }),
  ).toHaveCount(0);
  await guest.reload();
  await expect(firstRow).toHaveText("Lamp");
  await theirViews.getByRole("link", { name: "Grid", exact: true }).click();
  await expect(firstRow).toHaveText("Chair");

  // A field on some of the rule's rows only: the seller on the chair's.
  await rules
    .getByLabel("Rows on which Seller is given")
    .selectOption({ label: "On the rows that match" });
  const seller = rules
    .getByRole("listitem")
    .filter({ has: page.getByLabel("Rows on which Seller is given") });
  await seller.getByRole("button", { name: "Add a condition" }).click();
  await seller.getByLabel("Field", { exact: true }).selectOption({
    label: "Name",
  });
  await seller.getByLabel("Value").fill("Chair");
  await expect(
    seller.getByText("On another row, Seller is hidden from them"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await rules.getByRole("button", { name: "Save", exact: true }).click();
  await expect(savedHere(rules)).toBeVisible();
  await guest.reload();
  await expect(guest.getByRole("gridcell", { name: "Lamp" })).toBeVisible();
  await expect(guest.getByRole("gridcell", { name: "ada" })).toHaveCount(1);
  // Hidden on the lamp's row, and said so: not an empty seller.
  await expect(
    guest.getByRole("gridcell", { name: "Seller: hidden on this row" }),
  ).toHaveCount(1);

  // Kept: opened again, the settings show the rule and the hidden field.
  await page.reload();
  await expect(rules.getByLabel("Rows this member sees")).toHaveValue("some");
  await expect(
    rules.getByLabel("What this member may do with Unit price"),
  ).toHaveValue("hide");
  await expect(rules.getByLabel("Rows on which Seller is given")).toHaveValue(
    "some",
  );
  // Saved from a page opened before another owner hid the notes from them,
  // it would have shown the notes again: it is refused, and whoever saves
  // says which of the two is kept (ADR 0311).
  const colleague = makingAs(page);
  const aclOf = async () => {
    const answer = await page.request.get(
      `/trpc/catalog.tableAcl?input=${encodeURIComponent(JSON.stringify({ tableId }))}`,
    );
    type Access = { column: string; access: string };
    const { result } = (await answer.json()) as {
      result: { data: { rules: Array<{ columns: Access[] }> } };
    };
    const [rule] = result.data.rules;
    const access = (name: string) =>
      rule?.columns.find(({ column }) => column === name)?.access;
    return { rule, notes: access("notes"), status: access("status") };
  };
  const hidesNotes = async (access: string) => {
    const { rule } = await aclOf();
    await colleague("catalog.setTableAcl", {
      tableId,
      ...rule,
      columns: rule?.columns.map((field) =>
        field.column === "notes" ? { ...field, access } : field,
      ),
    });
  };
  const notes = rules.getByLabel("What this member may do with Notes");
  const status = rules.getByLabel("What this member may do with Status");
  const save = rules.getByRole("button", { name: "Save", exact: true });
  const mine = rules.getByRole("button", { name: "Save mine over it" });
  const before = await status.inputValue();
  await hidesNotes("hide");
  await status.selectOption({ label: "Hidden" });
  await save.click();
  await expect(rules.getByRole("alert")).toHaveText(SAVED_MEANWHILE);
  expect(await aclOf()).toMatchObject({ notes: "hide", status: before });
  await fitsAPhone(page);
  await rules
    .getByRole("button", { name: "Drop mine and read theirs" })
    .press("Enter");
  await expect(notes).toHaveValue("hide");
  await expect(status).toHaveValue(before);
  await expect(mine).toHaveCount(0);
  await expect(save).toBeFocused();
  await hidesNotes("read");
  await status.selectOption({ label: "Hidden" });
  await save.click();
  await mine.press("Enter");
  await expect(savedHere(rules)).toBeVisible();
  await expect(save).toBeFocused();
  expect(await aclOf()).toMatchObject({ notes: "hide", status: "hide" });

  // Cleared, they read every row and field again.
  await rules.getByRole("button", { name: "Clear restrictions" }).click();
  await expect(savedHere(rules)).toBeVisible();
  await guest.reload();
  await expect(guest.getByRole("gridcell", { name: "Desk" })).toBeVisible();
  await expect(
    guest.getByRole("columnheader", { name: /Unit price/ }),
  ).toBeVisible();

  // An owner who lowers their own role is asked first: nobody gives it
  // back to themselves. The guest, made an owner, gives it up. An owner
  // is asked for a second factor, so they set one up first.
  const roleOf = (who: typeof page) =>
    who.getByRole("combobox", { name: `Role for Guest ${stamp}` });
  await openAccountSettings(guest);
  await enableTotp(guest);
  await roleOf(page).selectOption({ label: "Owner" });
  await expect(roleOf(page)).toHaveValue("owner");
  await guest.goto(`${base}/settings`);
  await expect(roleOf(guest)).toHaveValue("owner");
  const refusedThem: string[] = [];
  guest.on("response", (response) => {
    if (response.status() >= 400) {
      refusedThem.push(
        `${String(response.status())} ${new URL(response.url()).pathname}`,
      );
    }
  });
  await roleOf(guest).selectOption({ label: "Editor" });
  const lowering = guest.getByRole("dialog", {
    name: "Stop being an owner of Lab?",
  });
  await expect(lowering).toContainText(
    "Only another owner can make you an owner again",
  );
  expect(await accessibilityViolations(guest)).toEqual([]);
  // Given up, the role stays as it was: one slip of the list did it.
  await lowering.getByRole("button", { name: "Cancel" }).click();
  await expect(roleOf(guest)).toHaveValue("owner");
  await roleOf(guest).selectOption({ label: "Editor" });
  await lowering.getByRole("button", { name: "Lower my role" }).click();
  // The base is no longer theirs to manage: its members are not listed
  // to them, and the page asked nothing the server refuses on the way.
  await expect(guest.getByLabel("Invite by email")).toHaveCount(0);
  await expect(roleOf(guest)).toHaveCount(0);
  expect(refusedThem).toEqual([]);
  await guest.goto(tablePath);
  await expect(guest.getByRole("gridcell", { name: "Desk" })).toBeVisible();
  await page.reload();

  // A view the owner makes is on the member's screen at once: nobody
  // reloads to see the tab of a view someone else just made.
  const made = await page.request.post("/trpc/catalog.createView", {
    data: {
      tableId: /\/t\/([0-9a-f-]{36})/.exec(tablePath)?.[1] ?? "",
      name: "Seen live",
      viewType: "grid",
    },
  });
  expect(made.ok(), await made.text()).toBe(true);
  await expect(
    guest.getByRole("link", { name: "Seen live", exact: true }),
  ).toBeVisible();

  // The owner takes the member out of the base, once that is confirmed:
  // their role goes at once, with what was set for them on its tables.
  const out = page.getByRole("button", { name: `Remove Guest ${stamp}` });
  await out.click();
  const asking = page.getByRole("dialog", {
    name: `Remove Guest ${stamp} from Lab?`,
  });
  await expect(asking).toContainText(
    "the permissions set for them on each table",
  );
  expect(await accessibilityViolations(page)).toEqual([]);
  await asking.getByRole("button", { name: "Cancel" }).click();
  await expect(out).toBeVisible();
  await out.click();
  await asking.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(out).toHaveCount(0);
  // Their screen says so at once: the rows they had read do not stay
  // there, as if the base were still theirs to read.
  await expect(
    guest.getByText("This base does not exist or is not shared with you."),
  ).toBeVisible();
  await expect(guest.getByRole("gridcell", { name: "Desk" })).toHaveCount(0);

  await own.close();
  expect(blocked).toEqual([]);
});

// A whole base read-only by one link (ROADMAP row 93): made from the
// base's settings, opened with no account, each table read; revoked, it
// opens no more.
test("an owner shares a whole base read-only, and anyone with the link reads it", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Bea Baseshare");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await page.locator('[role="gridcell"][data-column="name"]').first().click();
  const saved = page.waitForResponse(
    (response) => response.url().includes("rows.updateMany") && response.ok(),
  );
  await page.keyboard.type("Beatrix");
  await page.keyboard.press("Enter");
  await saved;

  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
  await openBaseSettings(page, base);
  // A link made with nothing chosen ends with the instance's longest life,
  // and the list says how long that is.
  await expect(
    page.getByLabel("Expiry").getByRole("option", { selected: true }),
  ).toHaveText(/^Longest allowed \(\d+ days\)$/);
  await page.getByRole("button", { name: "Make a read-only link" }).click();
  const shown = page.locator("code").filter({ hasText: "/s/b/" });
  await expect(shown).toBeVisible();
  const link = (await shown.textContent()) ?? "";
  expect(await accessibilityViolations(page)).toEqual([]);

  const someone = await browser.newContext(from("198.51.100.64"));
  const reader = await someone.newPage();
  await reader.goto(link);
  await expect(reader.getByRole("heading", { name: "Lab" })).toBeVisible();
  await expect(
    reader
      .getByRole("navigation", { name: "Tables" })
      .getByRole("button", { name: "Samples" }),
  ).toBeVisible();
  await expect(reader.getByRole("cell", { name: "Beatrix" })).toBeVisible();
  // One row is counted as one.
  await expect(reader.getByText("1 row", { exact: true })).toBeVisible();
  // A cell is cut at its column's width: its row opens on every field the
  // link shows of it, each to its end.
  const note = `${"A note that no column is wide enough for. ".repeat(40)}The end.`;
  await makingAs(page)("catalog.addColumn", {
    tableId,
    name: "remark",
    label: "Remark",
    fieldType: "long_text",
  });
  await makingAs(page)("rows.insert", {
    tableId,
    values: { name: "Ample", remark: note },
  });
  await reader.reload();
  await reader
    .getByRole("row")
    .filter({ hasText: "Ample" })
    .getByRole("button", { name: "Open the row" })
    .click();
  const openedRow = reader.getByRole("dialog", { name: "Ample" });
  const end = openedRow.getByText(/The end\.$/);
  await end.evaluate((text) => text.scrollIntoView({ block: "end" }));
  await expect(end).toBeInViewport();
  /** Whether a text is drawn to its last line, where a cut one overflows. */
  const whole = (text: Locator) =>
    text.evaluate(
      (drawn) =>
        drawn.scrollHeight <= drawn.clientHeight + 1 &&
        drawn.scrollWidth <= drawn.clientWidth + 1,
    );
  expect(await whole(end)).toBe(true);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.keyboard.press("Escape");
  await expect(openedRow).toHaveCount(0);
  // Someone without an account uses the software too: the notice of its
  // license is on their page.
  await reader.getByRole("button", { name: "About TableurDB" }).click();
  const about = reader.getByRole("dialog", { name: "About TableurDB" });
  await expect(about).toContainText("no warranty");
  await reader.keyboard.press("Escape");
  await expect(about).toHaveCount(0);
  expect(await accessibilityViolations(reader)).toEqual([]);

  // A view drawn as cards, opened by its own link, scrolls from the
  // keyboard: the region that holds them takes it, and is not gone through
  // card by card. Sixty rows, where a window shows thirty.
  const filled = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: Array.from({ length: 60 }, (_, index) => ({
        name: `Card ${String(index + 1)}`,
      })),
    },
  });
  expect(filled.ok(), await filled.text()).toBe(true);
  const board = await page.request.post("/trpc/catalog.createView", {
    data: { tableId, name: "Cards", viewType: "gallery" },
  });
  expect(board.ok(), await board.text()).toBe(true);
  const viewId = ((await board.json()) as { result: { data: { id: string } } })
    .result.data.id;
  const shared = await page.request.post("/trpc/catalog.createShare", {
    data: { viewId },
  });
  expect(shared.ok(), await shared.text()).toBe(true);
  const token = (
    (await shared.json()) as { result: { data: { token: string } } }
  ).result.data.token;
  await reader.goto(`/s/${token}`);
  const cards = reader.getByRole("region", { name: "Rows" });
  await expect(cards.getByText("Card 1", { exact: true })).toBeVisible();
  await reader.getByLabel("Search").fill("zzzz-no-such-card");
  await expect(
    reader
      .getByRole("status")
      .filter({ hasText: "No row matches this search." }),
  ).toBeVisible();
  await reader.getByLabel("Search").fill("");
  await expect(cards.getByText("Card 1", { exact: true })).toBeVisible();
  expect(await accessibilityViolations(reader)).toEqual([]);
  await expect(
    cards.getByText("Card 60", { exact: true }),
  ).not.toBeInViewport();
  await cards.focus();
  await reader.keyboard.press("End");
  await expect(cards.getByText("Card 60", { exact: true })).toBeInViewport();
  // A card opens on its row as a cell does, its long text to its end.
  await reader.getByLabel("Search").fill("Ample");
  await cards.getByRole("button", { name: "Ample", exact: true }).click();
  expect(await whole(end)).toBe(true);
  await reader.keyboard.press("Escape");
  await expect(openedRow).toHaveCount(0);
  await reader.goto(link);

  // On a phone a link's grid has no room for its columns: its rows are
  // cards, as in the app. Cards have no heading to sort by, so the bar
  // sorts them. The link drew a table as wide as its first column.
  await reader.setViewportSize({ width: 390, height: 844 });
  const phoneRows = reader.getByRole("region", { name: "Rows" });
  const sortBy = reader.getByRole("combobox", { name: "Sort", exact: true });
  await expect(sortBy).toBeVisible();
  await expect(phoneRows.getByText("Beatrix", { exact: true })).toBeVisible();
  await expect(phoneRows.getByRole("table")).toHaveCount(0);
  // A long name goes on to a second line before it is cut.
  const long = "A request whose name is long enough to need two lines";
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: { tableId, rows: [{ name: long }] },
  });
  expect(added.ok(), await added.text()).toBe(true);
  await reader.reload();
  const longName = phoneRows.getByText(long, { exact: true });
  await expect(longName).toBeVisible();
  expect(
    await longName.evaluate((text) => {
      const title = text.closest("p") ?? text;
      return (
        title.getBoundingClientRect().height /
        Number.parseFloat(getComputedStyle(title).lineHeight)
      );
    }),
  ).toBeGreaterThan(1.5);
  await sortBy.selectOption({ label: "Name" });
  await reader
    .getByRole("combobox", { name: "Order", exact: true })
    .selectOption("desc");
  await expect(phoneRows.getByRole("listitem").first()).toHaveText(/^Card 9/);
  await expect(sortBy).toBeInViewport({ ratio: 1 });
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.setViewportSize({ width: 1280, height: 720 });

  // The next hundred rows join those read: the list neither empties nor
  // goes back to its top.
  const others = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: Array.from({ length: 80 }, (_, index) => ({
        name: `Card ${String(index + 61)}`,
      })),
    },
  });
  expect(others.ok(), await others.text()).toBe(true);
  await reader.goto(`/s/${token}`);
  const last = cards.getByText("Card 90", { exact: true });
  await last.scrollIntoViewIfNeeded();
  const scrolled = () => cards.evaluate((region) => region.scrollTop);
  await reader.route("**/trpc/share.rows**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue();
  });
  await reader.getByRole("button", { name: "Show more" }).click();
  await expect(last).toBeVisible();
  expect(await scrolled()).toBeGreaterThan(0);
  await expect(cards.getByText("Card 140", { exact: true })).toBeAttached();
  expect(await scrolled()).toBeGreaterThan(0);
  await reader.unroute("**/trpc/share.rows**");
  await reader.goto(link);

  // The server failing is not the link being gone: the page says that it
  // could not be loaded, and reads again once asked.
  const isOpen = (url: URL) => url.pathname.includes("share.openBase");
  const pressAndRead = await refuseUntilPressed(reader, isOpen, (route) =>
    route.fulfill({ status: 500, body: "" }),
  );
  await reader.reload();
  await expect(reader.getByRole("alert")).toContainText("could not be loaded");
  await expect(
    reader.getByText("This link does not exist, has expired, or was revoked."),
  ).toHaveCount(0);
  await pressAndRead(reader.getByRole("button", { name: "Try again" }));
  await expect(reader.getByRole("heading", { name: "Lab" })).toBeVisible();

  // The link is listed with the moment it was made, written as every
  // screen writes one: two links of one day are told apart. Revoking it
  // asks first: everyone who has it loses it, and a link is not made again.
  const listed = page.getByRole("listitem").filter({ hasText: "Created by" });
  await expect(listed).toContainText(/ on \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}/);
  await listed.getByRole("button", { name: "Revoke" }).click();
  const asking = page.getByRole("dialog", { name: "Revoke this link?" });
  await expect(asking).toContainText("for everyone who has it");
  expect(await accessibilityViolations(page)).toEqual([]);
  await asking.getByRole("button", { name: "Cancel" }).click();
  await expect(listed).toBeVisible();
  await reader.reload();
  await expect(reader.getByRole("heading", { name: "Lab" })).toBeVisible();
  await listed.getByRole("button", { name: "Revoke" }).click();
  await asking.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(listed).toHaveCount(0);
  await reader.reload();
  await expect(
    reader.getByText("This link does not exist, has expired, or was revoked."),
  ).toBeVisible();
  // A link cut short when it was copied holds no link at all: it is said
  // not to exist, with nothing to try again, a view's link as a base's.
  for (const cut of [link.slice(0, -20), `/s/${token.slice(0, 10)}`]) {
    await reader.goto(cut);
    await expect(
      reader.getByText(
        "This link does not exist, has expired, or was revoked.",
      ),
    ).toBeVisible();
    await expect(reader.getByRole("button", { name: "Try again" })).toHaveCount(
      0,
    );
  }
  await someone.close();
  expect(blocked).toEqual([]);
});

// Whoever has the right password must not be told it is wrong while the
// link is locked by someone else's guesses.
test("a link asks its password, and says when guesses have locked it", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Pia Password");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = async (procedure: string, data: object) => {
    const answer = await page.request.post(`/trpc/${procedure}`, { data });
    expect(answer.ok(), await answer.text()).toBe(true);
    return (
      (await answer.json()) as {
        result: { data: { id: string; token: string } };
      }
    ).result.data;
  };
  const view = await made("catalog.createView", {
    tableId,
    name: "Guarded",
    viewType: "gallery",
  });
  const password = "a link password";
  const open = await made("catalog.createShare", { viewId: view.id, password });

  const someone = await browser.newContext(from("198.51.100.65"));
  const reader = await someone.newPage();
  const give = async (typed: string) => {
    await reader.getByLabel("This link is password protected.").fill(typed);
    await reader.getByRole("button", { name: "Open", exact: true }).click();
  };
  await reader.goto(`/s/${open.token}`);
  await give("not this one");
  await expect(reader.getByRole("alert")).toHaveText("Wrong password");
  expect(await accessibilityViolations(reader)).toEqual([]);
  await give(password);
  await expect(reader.getByRole("heading", { name: "Guarded" })).toBeVisible();

  // Its maker gives it another password, and an end nearer than the longest:
  // its address stays, and who gave the last one is asked the new one.
  const table = /\/b\/[^/]+\/t\/[^/]+/.exec(page.url())?.[0] ?? "";
  await page.goto(`${table}/${view.id}`);
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog", { name: "Share “Guarded”" });
  await sharing.getByRole("button", { name: /^Change the link/ }).click();
  const changing = page.getByRole("dialog", { name: "Change this link" });
  await expect(changing.getByLabel("Expiry, from today")).toHaveValue("same");
  await changing.getByLabel("New password").fill("another password");
  await changing.getByLabel("Expiry, from today").selectOption("30 days");
  expect(await accessibilityViolations(page)).toEqual([]);
  await changing.getByRole("button", { name: "Save", exact: true }).click();
  await expect(changing).toBeHidden();
  await expect(sharing.getByRole("status")).toHaveText(
    "The link is changed. Its address is the same.",
  );
  // The page left open asks for it as soon as it reads anything more.
  await reader.getByLabel("Search", { exact: true }).fill("row");
  await expect(
    reader.getByLabel("This link is password protected."),
  ).toBeVisible();
  await give(password);
  await expect(reader.getByRole("alert")).toHaveText("Wrong password");
  await give("another password");
  await expect(reader.getByRole("heading", { name: "Guarded" })).toBeVisible();

  // Its password taken off, it opens as it is.
  await sharing.getByRole("button", { name: /^Change the link/ }).click();
  await changing.getByLabel("Take the password off").check();
  await expect(changing.getByLabel("New password")).toBeDisabled();
  await changing.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sharing.getByLabel("Password protected")).toHaveCount(0);
  const another = await browser.newContext(from("198.51.100.66"));
  const passerby = await another.newPage();
  await passerby.goto(`/s/${open.token}`);
  await expect(
    passerby.getByRole("heading", { name: "Guarded" }),
  ).toBeVisible();
  await another.close();

  const guessed = await made("catalog.createShare", {
    viewId: view.id,
    password,
  });
  await reader.goto(`/s/${guessed.token}`);
  const asked = reader.getByLabel("This link is password protected.");
  await expect(asked).toBeVisible();
  let locked = false;
  for (let guess = 0; guess < 30 && !locked; guess += 1) {
    const answer = await reader.request.post("/trpc/share.unlock", {
      data: { token: guessed.token, password: "a guess" },
    });
    locked = answer.status() === 429;
  }
  expect(locked).toBe(true);
  await give(password);
  await expect(reader.getByRole("alert")).toHaveText(
    "This link is locked after too many wrong passwords. Try again later.",
  );
  await someone.close();
});

/** Whether a copy started on what is shown is refused by its page. */
const copyRefused = (shown: Locator) =>
  shown.evaluate((node) => {
    const copy = new ClipboardEvent("copy", {
      bubbles: true,
      cancelable: true,
    });
    node.dispatchEvent(copy);
    return copy.defaultPrevented;
  });

/** Whether the text shown can be selected, by its own rule or one above it. */
const selected = (shown: Locator) =>
  shown.evaluate((node) => {
    for (let at: Element | null = node; at; at = at.parentElement) {
      const style = getComputedStyle(at);
      // WebKit answers under its own name alone.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      if ((style.userSelect || style.webkitUserSelect) === "none") {
        return false;
      }
    }
    return true;
  });

// A link kept to signed-in people opens for an account that has no role on
// the base, and its form's answers carry the name of who sends them (ADR 0261).
test("a form for signed-in people asks to sign in, and records who answers", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Fay Forms");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "author",
    label: "Author",
    fieldType: "created_by",
  });
  const view = await made("catalog.createView", {
    tableId,
    name: "Ask us",
    viewType: "form",
  });
  const table = /\/b\/[^/]+\/t\/[^/]+/.exec(page.url())?.[0] ?? "";
  await page.goto(`${table}/${view.id}`);
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog", { name: "Share “Ask us”" });
  await sharing.getByLabel("Only for signed-in people").check();
  expect(await accessibilityViolations(page)).toEqual([]);
  await sharing.getByRole("button", { name: "Create a link" }).click();
  await expect(sharing.getByRole("listitem")).toContainText(
    "Signed-in people only",
  );
  const address = (await sharing.locator("code").first().textContent()) ?? "";
  const path = new URL(address).pathname;

  // An account of its own, with a role on nothing here.
  const own = await browser.newContext(from("198.51.100.79"));
  const guest = await own.newPage();
  const email = `e2e-asker-${uniqueStamp()}@example.com`;
  const password = "correct-horse-battery"; // NOSONAR: a made-up account of a throwaway test database
  await signUp(guest, { email, name: "Gus Asker", password });
  await own.clearCookies();

  // Signed out, the link shows nothing of the form, and leads back to it with
  // what its address fills.
  await guest.goto(`${path}?prefill_name=Printer`);
  await expect(
    guest.getByText("This link is for people signed in to this instance."),
  ).toBeVisible();
  await expect(guest.getByText("Ask us")).toHaveCount(0);
  expect(await accessibilityViolations(guest)).toEqual([]);
  await guest.getByRole("link", { name: "Sign in" }).click();
  await guest.getByLabel("Email").fill(email);
  await guest.getByLabel("Password", { exact: true }).fill(password);
  await guest.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    guest.getByRole("heading", { name: "Ask us" }).first(),
  ).toBeVisible();
  await expect(
    guest.getByText(
      "You answer as Gus Asker: your answer is recorded under this name.",
    ),
  ).toBeVisible();
  await expect(guest.getByLabel("Name")).toHaveValue("Printer");
  expect(await accessibilityViolations(guest)).toEqual([]);

  // Their session ends while they answer: the form asks them to sign in, and
  // keeps what they typed.
  await guest.getByLabel("Name").fill("Printer on the second floor");
  await own.clearCookies();
  const send = guest.getByRole("button", { name: "Submit" });
  const thanks = guest.getByText("Thank you, your response was saved.");
  /** Sends it signed out, then signs in and finds it as it was. */
  const signedOutMeanwhile = async (kept: string) => {
    await send.click();
    await expect(
      guest.getByText("This link is for people signed in to this instance."),
    ).toBeVisible();
    await guest.getByRole("link", { name: "Sign in" }).click();
    await guest.getByLabel("Email").fill(email);
    await guest.getByLabel("Password", { exact: true }).fill(password);
    await guest.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(guest.getByLabel("Name")).toHaveValue(kept);
  };
  await signedOutMeanwhile("Printer on the second floor");
  await send.click();
  await expect(thanks).toBeVisible();

  // It ends after one was written whose reply never came: refused then, the
  // answer is still that one, and is not written twice.
  await guest.getByRole("button", { name: "Submit another response" }).click();
  await guest.getByLabel("Name").fill("Scanner in the hall");
  const repliesBack = await loseReplies(guest, /^share\.submit$/);
  await send.click();
  await expect(guest.getByRole("alert")).toContainText(
    "The server could not be reached",
  );
  await repliesBack();
  await own.clearCookies();
  await signedOutMeanwhile("Scanner in the hall");
  await send.click();
  await expect(thanks).toBeVisible();

  // The base's owner reads who asked.
  await page.goto(table);
  const row = page
    .getByRole("row")
    .filter({ hasText: "Printer on the second floor" });
  await expect(row).toContainText("Gus Asker");
  await expect(
    page.getByRole("row").filter({ hasText: "Scanner in the hall" }),
  ).toHaveCount(1);
  await own.close();
});

// A calendar's link is the calendar its maker sees, for someone with no
// account: the month, each row on the days it lasts. It was a list of
// cards, which said nothing of when.
test("a calendar's link shows its month, each row on its days, and opens a row's fields", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Cleo Calendar");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  const now = new Date();
  const dayOf = (monthsOn: number, day: number) => {
    const month = new Date(now.getFullYear(), now.getMonth() + monthsOn, 1);
    return `${String(month.getFullYear())}-${String(month.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  };
  for (const [name, label] of [
    ["due", "Due"],
    ["until", "Until"],
  ]) {
    await made("catalog.addColumn", {
      tableId,
      name,
      label,
      fieldType: "date",
    });
  }
  await made("rows.insertMany", {
    tableId,
    rows: [
      { name: "Workshop", due: dayOf(0, 7), until: dayOf(0, 9) },
      { name: "Review", due: dayOf(0, 12), status: "Done" },
      // More rows than a day names.
      ...Array.from({ length: 8 }, (_, index) => ({
        name: `Crowd ${String(index + 1)}`,
        due: dayOf(0, 20),
      })),
      { name: "Later", due: dayOf(1, 20) },
      { name: "Undated" },
      // One its maker has not named yet.
      { status: "In progress" },
    ],
  });
  const agenda = await made("catalog.createView", {
    tableId,
    name: "Agenda",
    viewType: "calendar",
  });
  await made("catalog.updateView", {
    viewId: agenda.id,
    patch: { startColumn: "due", endColumn: "until" },
  });
  const { token } = await made("catalog.createShare", { viewId: agenda.id });

  const someone = await browser.newContext(from("198.51.100.66"));
  const reader = await someone.newPage();
  // Nothing the calendar asks is refused: it asks only what a link gives.
  const refused: string[] = [];
  reader.on("response", (response) => {
    if (response.status() >= 400) refused.push(response.url());
  });
  await reader.goto(`/s/${token}`);
  await expect(reader.getByRole("heading", { name: "Agenda" })).toBeVisible();
  const monthName = (monthsOn: number) =>
    new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" }).format(
      new Date(now.getFullYear(), now.getMonth() + monthsOn, 1),
    );
  const day = (number: number, monthsOn = 0) =>
    reader.getByRole("group", {
      name: new RegExp(`\\b${String(number)} ${monthName(monthsOn)}$`),
    });
  // A row of three days is on each of them, and says which.
  for (const [number, nth] of [
    [7, 1],
    [8, 2],
    [9, 3],
  ]) {
    await expect(
      day(number ?? 0).getByRole("button", {
        name: `Workshop, day ${String(nth)} of 3`,
      }),
    ).toBeVisible();
  }
  await expect(day(10).getByRole("button")).toHaveCount(0);
  await expect(day(12).getByRole("button", { name: "Review" })).toBeVisible();
  // A row with no date is on no day, and the next month's is not here.
  await expect(reader.getByRole("button", { name: "Undated" })).toHaveCount(0);
  await expect(reader.getByRole("button", { name: "Later" })).toHaveCount(0);
  expect(await accessibilityViolations(reader)).toEqual([]);

  // A link that does not let its rows be copied keeps them so on its
  // calendar, as on its cards: nothing is selected, and a copy takes
  // nothing.
  const review = day(12).getByRole("button", { name: "Review" });
  expect(await copyRefused(review)).toBe(true);
  expect(await selected(review)).toBe(false);

  // Pointed at, it says its first fields, as its maker reads them there until
  // others are chosen.
  await reader.mouse.move(0, 0);
  await review.hover();
  await expect(
    reader.getByRole("tooltip").getByText("Status: Done"),
  ).toBeVisible();

  // A row opens on the fields the link shows of it, and changes nothing.
  await review.click();
  const card = reader.getByRole("dialog", { name: "Review" });
  await expect(card.getByText("Due", { exact: true })).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  expect(await copyRefused(card.getByText("Due", { exact: true }))).toBe(true);
  expect(await selected(card.getByText("Due", { exact: true }))).toBe(false);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.keyboard.press("Escape");
  await expect(card).toBeHidden();

  // A day names six rows and counts the others: the count lists them all.
  await expect(day(20).getByRole("button", { name: /^Crowd/ })).toHaveCount(6);
  await day(20)
    .getByRole("button", { name: /^\+2 rows on / })
    .click();
  const others = reader.getByRole("dialog").getByRole("listitem");
  await expect(others).toHaveCount(8);
  await others.filter({ hasText: "Crowd 8" }).getByRole("button").click();
  const crowd = reader.getByRole("dialog", { name: "Crowd 8" });
  await expect(crowd.getByText("Due", { exact: true })).toBeVisible();
  await reader.keyboard.press("Escape");
  await expect(crowd).toBeHidden();

  // The months are walked, and each asks the rows of its own weeks: a
  // month's page opens on the Monday on or before its first day.
  const firstShown = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  firstShown.setDate(1 - ((firstShown.getDay() + 6) % 7));
  const opensOn = `${String(firstShown.getFullYear())}-${String(firstShown.getMonth() + 1).padStart(2, "0")}-${String(firstShown.getDate()).padStart(2, "0")}`;
  const nextAsked = reader.waitForRequest(
    (request) =>
      request.url().includes("share.rows") &&
      `${decodeURIComponent(request.url())}${request.postData() ?? ""}`.includes(
        `"from":"${opensOn}"`,
      ),
  );
  await reader.getByRole("button", { name: "Next month" }).click();
  await nextAsked;
  await expect(day(20, 1).getByRole("button", { name: "Later" })).toBeVisible();
  await reader.getByRole("button", { name: "Today" }).click();
  await expect(day(12).getByRole("button", { name: "Review" })).toBeVisible();

  // A visitor may read it by the week: the rows of its days, whole.
  const readBy = reader.getByRole("combobox", { name: "Scale" });
  await expect(readBy).toHaveValue("month");
  await day(12).getByRole("button", { name: "Review" }).waitFor();
  await readBy.selectOption("week");
  await expect(
    reader.getByRole("group", {
      name: new RegExp(` ${String(now.getFullYear())}$`),
    }),
  ).not.toHaveCount(42);
  await expect(reader.getByRole("button", { name: "Next week" })).toBeVisible();
  expect(await accessibilityViolations(reader)).toEqual([]);
  await readBy.selectOption("month");
  await expect(day(12).getByRole("button", { name: "Review" })).toBeVisible();

  // A search keeps the month, and the rows it finds on their days.
  await reader.getByLabel("Search").fill("Review");
  await expect(day(7).getByRole("button")).toHaveCount(0);
  await expect(day(12).getByRole("button", { name: "Review" })).toBeVisible();
  const said = reader.getByRole("status");
  await expect(said.filter({ hasText: "1 row in this period" })).toBeVisible();
  // It looks at the days shown, and says so: the next month's may match.
  await reader.getByLabel("Search").fill("Later");
  await expect(
    said.filter({ hasText: "No row of this period matches this search." }),
  ).toBeVisible();
  // In a low window the month scrolls, with no row in it: the keyboard has a
  // day to stop on, as in the week, and the arrows go from day to day.
  await reader.setViewportSize({ width: 1280, height: 560 });
  expect(await accessibilityViolations(reader)).toEqual([]);
  await day(12).click({ position: { x: 4, y: 4 } });
  await reader.keyboard.press("ArrowRight");
  await expect(day(13)).toBeFocused();
  await reader.setViewportSize({ width: 1280, height: 720 });
  await reader.getByLabel("Search").fill("");
  await expect(
    day(7).getByRole("button", { name: "Workshop, day 1 of 3" }),
  ).toBeVisible();

  // A phone's day is too narrow to name its rows: it counts them, and
  // the day chosen lists them under the month.
  await reader.setViewportSize({ width: 390, height: 844 });
  await expect(day(20).getByText("8 rows")).toBeAttached();
  await day(20).click();
  const chosen = reader.getByRole("region", {
    name: new RegExp(`\\b20 ${monthName(0)}$`),
  });
  await expect(chosen.getByRole("button", { name: /^Crowd/ })).toHaveCount(8);
  await chosen.getByRole("button", { name: "Crowd 3" }).click();
  const onPhone = reader.getByRole("dialog", { name: "Crowd 3" });
  await expect(onPhone.getByText("Due", { exact: true })).toBeVisible();
  await reader.keyboard.press("Escape");
  await expect(onPhone).toBeHidden();
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.setViewportSize({ width: 1280, height: 720 });
  expect(refused).toEqual([]);

  // A link that lets its rows be copied lets them be on its calendar.
  const free = await made("catalog.createShare", {
    viewId: agenda.id,
    allowCopy: true,
  });
  await reader.goto(`/s/${free.token}`);
  await expect(review).toBeVisible();
  expect(await copyRefused(review)).toBe(false);
  expect(await selected(review)).toBe(true);

  // A calendar that hides its date gives a link of cards, as before: the
  // rows a month holds would say what that field keeps. A page open
  // while its maker hides the date becomes the cards at its next read,
  // where it could only say that it had failed.
  await reader.goto(`/s/${token}`);
  await expect(review).toBeVisible();
  await made("catalog.updateView", {
    viewId: agenda.id,
    patch: { hiddenFields: ["due"] },
  });
  await reader.getByRole("button", { name: "Next month" }).click();
  const cards = reader.getByRole("region", { name: "Rows" });
  await expect(cards.getByText("Workshop", { exact: true })).toBeVisible();
  await expect(cards.getByText("Undated", { exact: true })).toBeVisible();
  // A row without a name goes by its number there too.
  await expect(
    cards.getByRole("listitem").filter({ hasText: "In progress" }),
  ).toContainText(/^#\d+/);
  await expect(reader.getByRole("button", { name: "Next month" })).toHaveCount(
    0,
  );
  await reader.reload();
  await expect(cards.getByText("Workshop", { exact: true })).toBeVisible();
  await expect(reader.getByRole("button", { name: "Next month" })).toHaveCount(
    0,
  );
  await someone.close();
});

// A month of more rows than its page reads: a day counted those read alone,
// and one whose rows came last seemed empty.
test("a calendar's link counts every row of a day, and lists those its page did not read", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Cora Crowded");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "due",
    label: "Due",
    fieldType: "date",
  });
  // The last ones are past the thousand rows a calendar's page reads.
  for (const [name, due, count] of [
    ["Delivery", "2026-11-03", 500],
    ["Visit", "2026-11-04", 500],
    ["Visit", "2026-11-04", 50],
    ["Fair", "2026-11-14", 4],
    ["Audit", "2026-11-20", 3],
  ] as const) {
    await made("rows.insertMany", {
      tableId,
      rows: Array.from({ length: count }, (_, index) => ({
        name: `${name} ${String(index + 1)}`,
        due,
      })),
    });
  }
  const agenda = await made("catalog.createView", {
    tableId,
    name: "Agenda",
    viewType: "calendar",
    config: { startColumn: "due" },
  });
  const { token } = await made("catalog.createShare", { viewId: agenda.id });

  const someone = await browser.newContext(from("198.51.100.211"));
  const reader = await someone.newPage();
  await reader.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await reader.goto(`/s/${token}`);
  const day = (number: number) =>
    reader.getByRole("group", {
      name: new RegExp(`\\b${String(number)} November 2026$`),
    });
  const more = (number: number) =>
    day(number).getByRole("button", { name: /^\+\d+ rows on / });
  await expect(reader.getByText("The first 1,000 of 1,057 rows")).toBeVisible();
  await expect(more(3)).toHaveText("+494");
  await expect(more(4)).toHaveText("+544");
  await expect(more(14)).toHaveText("+4");
  await expect(more(20)).toHaveText("+3");
  await expect(day(21).getByRole("button")).toHaveCount(0);

  // The count opens the day's own rows, which open as the others do.
  const listed = reader.getByRole("dialog");
  await more(20).click();
  await expect(listed.getByRole("listitem")).toHaveText([
    "Audit 1",
    "Audit 2",
    "Audit 3",
  ]);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await listed.getByRole("button", { name: "Audit 2" }).click();
  const audit = reader.getByRole("dialog", { name: "Audit 2" });
  await expect(audit.getByText("20/11/2026")).toBeVisible();
  await reader.keyboard.press("Escape");
  await expect(audit).toBeHidden();
  await more(4).click();
  await expect(listed.getByText("The first 200 of 550 rows")).toBeVisible();
  await reader.keyboard.press("Escape");
  await expect(listed).toBeHidden();

  // What a hidden weekend holds is counted so, and not "at least".
  await reader.getByLabel("Hide weekends").check();
  await expect(
    reader.getByRole("button", { name: "4 rows on hidden weekends" }),
  ).toBeVisible();

  // On a phone too, in the day's square and under the month.
  await reader.setViewportSize({ width: 390, height: 844 });
  await expect(day(4).getByText("550 rows")).toBeAttached();
  await expect(day(20).getByText("3 rows")).toBeAttached();
  await day(20).click();
  const chosen = reader.getByRole("region", { name: /\b20 November 2026$/ });
  await expect(chosen.getByText("No rows on this day.")).toHaveCount(0);
  await chosen.getByRole("button", { name: /^\+3 rows on / }).click();
  await expect(listed.getByRole("listitem")).toHaveCount(3);
  expect(await accessibilityViolations(reader)).toEqual([]);

  // Where they could not be counted, a day says it has those read alone, is
  // not said to be empty, and its list still holds its own.
  await reader.route("**/trpc/share.rows**", async (route) => {
    const answer = await route.fetch();
    const body = (await answer.json()) as
      | { result: { data: { days?: unknown } } }
      | { result: { data: { days?: unknown } } }[];
    for (const { result } of [body].flat()) result.data.days = [];
    await route.fulfill({ response: answer, json: body });
  });
  await reader.reload();
  await expect(
    reader.getByText("The first 1,000 of 1,057 rows: a day counts these alone"),
  ).toBeVisible();
  await day(20).click();
  await expect(reader.getByText("No rows on this day.")).toHaveCount(0);
  await reader.setViewportSize({ width: 1280, height: 800 });
  await expect(more(4)).toHaveText("+494");
  await more(4).click();
  await expect(listed.getByText("The first 200 of 550 rows")).toBeVisible();
  await someone.close();
});

// A timeline's link is the timeline its maker sees: it was a list of cards,
// which said nothing of when, nor of what waits for what.
test("a timeline's link shows its bars, its groups and its arrows, and opens a row's fields", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Tim Timeline");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  for (const name of ["start", "due"]) {
    await made("catalog.addColumn", { tableId, name, fieldType: "date" });
  }
  await made("catalog.addRelation", {
    tableId,
    name: "after",
    label: "After",
    kind: "many_to_many",
    targetTableId: tableId,
  });
  const rows = [
    ["Design", "To do", "2026-11-16", "2026-11-20"],
    ["Build", "To do", "2026-11-19", "2026-11-26"],
    ["Ship", "Done", "2026-11-27", "2026-11-27"],
    ["Thaw", "Done", "2027-02-10", "2027-02-12"],
    ["Undated", "To do", null, null],
  ] as const;
  const ids: Record<string, string> = {};
  for (const [name, status, start, due] of rows) {
    ids[name] = (
      await made("rows.insert", {
        tableId,
        values: { name, status, ...(start ? { start, due } : {}) },
      })
    ).id;
  }
  await made("rows.setLinks", {
    tableId,
    rowId: ids.Build,
    column: "after",
    targetIds: [ids.Design],
  });
  const settings = {
    startColumn: "start",
    endColumn: "due",
    dependencyColumn: "after",
  };
  const plan = await made("catalog.createView", {
    tableId,
    name: "Plan",
    viewType: "timeline",
    config: settings,
  });
  // Who shares it is told what its link shows.
  await page.reload();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Share “Plan”" })
      .getByText(/reads this view's rows on its timeline/),
  ).toBeVisible();
  const { token } = await made("catalog.createShare", { viewId: plan.id });

  const someone = await browser.newContext(from("198.51.100.191"));
  const reader = await someone.newPage();
  await reader.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  // Nothing the timeline asks is refused: it asks only what a link gives.
  const refused: string[] = [];
  reader.on("response", (response) => {
    if (response.status() >= 400) refused.push(response.url());
  });
  await reader.goto(`/s/${token}`);
  await expect(reader.getByRole("heading", { name: "Plan" })).toBeVisible();
  /** A row's name at the head of its line, then its bar. */
  const line = (name: string) =>
    reader.getByRole("button", { name, exact: true });
  const build = reader.getByRole("button", {
    name: "Build, comes after Design, starts before Design ends",
  });
  await expect(line("Design")).toHaveCount(2);
  await expect(line("Build")).toHaveCount(1);
  await expect(build).toBeInViewport();
  await expect(reader.locator("path.stroke-danger")).toHaveCount(1);
  // A row with no date, or of another quarter, has no line here.
  await expect(line("Undated")).toHaveCount(0);
  await expect(line("Thaw")).toHaveCount(0);
  // Five days, then eight: each bar is as long as its row lasts.
  const wide = async (bar: Locator) => (await bar.boundingBox())?.width ?? 0;
  expect((await wide(build)) / (await wide(line("Design").last()))).toBeCloseTo(
    8 / 5,
    1,
  );
  expect(await accessibilityViolations(reader)).toEqual([]);

  // Pointed at, a bar says its days and its first fields, as its maker reads
  // them there until others are chosen.
  await reader.mouse.move(0, 0);
  await build.hover();
  const told = reader.getByRole("tooltip");
  await expect(told.getByText("Status: To do")).toBeVisible();
  // A browser writes a range with spaces around its dash, or without.
  await expect(told).toContainText(/19\s?–\s?26 Nov 2026/);

  // A row opens on the fields the link shows of it, from its bar or its
  // name, and changes nothing; it is not copied.
  expect(await copyRefused(build)).toBe(true);
  expect(await selected(build)).toBe(false);
  await build.click();
  const card = reader.getByRole("dialog", { name: "Build" });
  await expect(card.getByText("due", { exact: true })).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  await reader.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await line("Design").first().click();
  await expect(reader.getByRole("dialog", { name: "Design" })).toBeVisible();
  await reader.keyboard.press("Escape");

  // The quarters are walked, and a visitor may read another length: four
  // weeks begin with the current one, a year holds them all.
  await reader.getByRole("button", { name: "Next period" }).click();
  await expect(line("Thaw")).toHaveCount(2);
  await expect(line("Design")).toHaveCount(0);
  await reader.getByRole("button", { name: "Today" }).click();
  await expect(line("Design")).toHaveCount(2);
  // Back on this quarter by the arrows, one was reading its first month:
  // the four weeks are still those of today.
  await reader.getByRole("button", { name: "Previous period" }).click();
  await expect(line("Design")).toHaveCount(0);
  await reader.getByRole("button", { name: "Next period" }).click();
  await expect(line("Design")).toHaveCount(2);
  const scale = reader.getByRole("combobox", { name: "Scale" });
  await expect(scale).toHaveValue("week");
  await scale.selectOption("weeks");
  await expect(
    reader.getByText("16 Nov – 13 Dec 2026", { exact: true }),
  ).toBeVisible();
  await expect(line("Ship")).toHaveCount(2);
  await scale.selectOption("month");
  await expect(line("Ship")).toHaveCount(2);
  await expect(line("Thaw")).toHaveCount(0);

  // A search keeps the period, and says when it finds nothing in it: the
  // next one holds the row searched.
  await reader.getByLabel("Search").fill("Ship");
  await expect(line("Design")).toHaveCount(0);
  await expect(line("Ship")).toHaveCount(2);
  await reader.getByLabel("Search").fill("Thaw");
  await expect(
    reader
      .getByRole("status")
      .filter({ hasText: "No row of this period matches this search." }),
  ).toBeVisible();
  await reader.getByLabel("Search").fill("");
  await expect(line("Design")).toHaveCount(2);

  // Grouped by its maker, it is grouped here. Folded, a group says the days
  // its rows take, and those where it has two.
  await made("catalog.updateView", {
    viewId: plan.id,
    patch: {
      timelineScale: "day",
      groupBy: [{ column: "status", direction: "asc" }],
    },
  });
  await reader.reload();
  await expect(scale).toHaveValue("day");
  const head = (name: string) =>
    reader.getByRole("button", { name: new RegExp(`^${name}`) });
  await expect(head("To do")).toHaveAttribute("aria-expanded", "true");
  await expect(line("Design")).toHaveCount(2);
  // Its group says its status: what is told of a row in place does not again.
  await reader.mouse.move(0, 0);
  await build.hover();
  await expect(told).toBeVisible();
  await expect(told.getByText("Status: To do")).toHaveCount(0);
  await head("To do").click();
  await expect(line("Design")).toHaveCount(0);
  await expect(line("Ship")).toHaveCount(2);
  await expect(reader.locator("[data-taken='1']")).toHaveCount(2);
  await expect(reader.locator("[data-taken='2']")).toHaveText("2");
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.getByRole("button", { name: "Collapse all" }).click();
  await expect(line("Ship")).toHaveCount(0);
  await reader.getByRole("button", { name: "Expand all" }).click();
  await expect(line("Design")).toHaveCount(2);

  // On a phone the names leave the axis most of the page, opened on today.
  await reader.setViewportSize({ width: 390, height: 844 });
  await reader.reload();
  await expect(line("Design").first()).toBeInViewport();
  await expect(line("Design").last()).toBeInViewport();
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.setViewportSize({ width: 1280, height: 720 });
  expect(refused).toEqual([]);

  // Its maker hides the date: the page open becomes cards at its next read,
  // since the rows a period holds would say what that field keeps.
  await made("catalog.updateView", {
    viewId: plan.id,
    patch: { hiddenFields: ["start"] },
  });
  await reader.getByRole("button", { name: "Next period" }).click();
  const cards = reader.getByRole("region", { name: "Rows" });
  await expect(cards.getByText("Undated", { exact: true })).toBeVisible();
  await expect(reader.getByRole("button", { name: "Next period" })).toHaveCount(
    0,
  );
  await someone.close();
});

// A reader goes from one period to the next: each is read from its first line,
// what was folded stays so, and rows past those a page reads are said missing.
test("a timeline's link reads each period from its first row, and keeps its groups folded", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Theo Timeline");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "start",
    fieldType: "date",
  });
  const many = (count: number, name: string, status: string, start: string) =>
    Array.from({ length: count }, (_, index) => ({
      name: `${name} ${String(index + 1)}`,
      status,
      start,
    }));
  for (const rows of [
    [
      ...many(30, "Autumn", "To do", "2026-11-16"),
      ...many(30, "Winter", "To do", "2027-01-04"),
      // More than a link reads of one period, and a group after them.
      ...many(1, "Summer", "To do", "2028-07-03"),
    ],
    many(500, "Crowd", "In progress", "2028-07-04"),
    many(500, "Crowd", "In progress", "2028-07-04"),
    many(3, "Late", "Done", "2028-07-05"),
  ]) {
    await made("rows.insertMany", { tableId, rows });
  }
  const plan = await made("catalog.createView", {
    tableId,
    name: "Plan",
    viewType: "timeline",
    config: {
      startColumn: "start",
      groupBy: [{ column: "status", direction: "asc" }],
    },
  });
  const { token } = await made("catalog.createShare", { viewId: plan.id });

  const someone = await browser.newContext(from("198.51.100.193"));
  const reader = await someone.newPage();
  await reader.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await reader.goto(`/s/${token}`);
  /** A row's name at the head of its line, then its bar. */
  const line = (name: string) =>
    reader.getByRole("button", { name, exact: true });
  const head = (name: string) =>
    reader.getByRole("button", { name: new RegExp(`^${name}`) });
  const next = reader.getByRole("button", { name: "Next period" });

  // Read to its last line, a quarter leaves the next one at its first.
  await expect(line("Autumn 1").last()).toBeInViewport();
  await line("Autumn 1").last().hover();
  await reader.mouse.wheel(0, 5000);
  await expect(line("Autumn 30").last()).toBeInViewport();
  await next.click();
  await expect(line("Winter 1").first()).toBeInViewport();
  await expect(line("Winter 1").last()).toBeInViewport();

  // Folded, the groups stay so past a quarter that has no row.
  await reader.getByRole("button", { name: "Collapse all" }).click();
  await expect(line("Winter 1")).toHaveCount(0);
  await next.click();
  await expect(reader.getByText("No rows in this period.")).toBeVisible();
  await reader.getByRole("button", { name: "Previous period" }).click();
  await expect(head("To do")).toHaveAttribute("aria-expanded", "false");
  await expect(line("Winter 1")).toHaveCount(0);

  // The rows of a group past those read cannot be had here: its line says so,
  // folded or not, and the groups after it stay.
  for (let quarter = 0; quarter < 6; quarter += 1) await next.click();
  const cut = reader.getByText("The first 1,000 of 1,004 rows", {
    exact: true,
  });
  await expect(head("In progress")).toBeVisible();
  await reader.getByRole("button", { name: "Collapse all" }).click();
  // In the bar, on the group half read and on the one that is not.
  await expect(cut).toHaveCount(3);
  await expect(reader.getByText("Unfold to see its days")).toHaveCount(0);
  await reader.getByRole("button", { name: "Expand all" }).click();
  await expect(line("Summer 1")).toHaveCount(2);
  await head("In progress").click();
  await expect(head("Done")).toBeVisible();
  await expect(cut).toHaveCount(3);
  await head("Done").click();
  await head("Done").click();
  await expect(head("In progress")).toBeVisible();
  await expect(cut).toHaveCount(3);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await someone.close();
});

// A kanban's link is the board its maker sees, for someone with no
// account: a column for each option, each card in the column of its
// value. It was a list of cards, which said nothing of where each stood.
test("a kanban's link shows its columns, each card in its own, and opens a row's fields", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Kit Kanban");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  // A list of more options than a public page may ask of in one request.
  const lanes = Array.from(
    { length: 12 },
    (_, index) => `L${String(index + 1)}`,
  );
  await made("catalog.addColumn", {
    tableId,
    name: "lane",
    label: "Lane",
    fieldType: "single_select",
    options: lanes,
  });
  await made("catalog.addColumn", {
    tableId,
    name: "site",
    label: "Site",
    fieldType: "url",
  });
  await made("rows.insertMany", {
    tableId,
    rows: [
      {
        name: "Build",
        status: "In progress",
        notes: "Half done",
        site: "https://example.org/build",
      },
      { name: "Ship", status: "Done" },
      { name: "Loose" },
      // More cards than a column shows at first.
      ...Array.from({ length: 30 }, (_, index) => ({
        name: `Crowd ${String(index + 1)}`,
        status: "To do",
      })),
      // A card for every lane but the last.
      ...lanes.slice(0, -1).map((lane) => ({ name: `In ${lane}`, lane })),
    ],
  });
  const board = await made("catalog.createView", {
    tableId,
    name: "Board",
    viewType: "kanban",
  });
  await made("catalog.updateView", {
    viewId: board.id,
    patch: { stackColumn: "status" },
  });
  const { token } = await made("catalog.createShare", { viewId: board.id });

  const someone = await browser.newContext(from("198.51.100.67"));
  const reader = await someone.newPage();
  // Nothing the board asks is refused: it asks only what a link gives.
  const refused: string[] = [];
  reader.on("response", (response) => {
    if (response.status() >= 400) refused.push(response.url());
  });
  // Nor for the code of pages a visitor never opens: a change of what two
  // pages share once doubled the files asked for here.
  const scripts: string[] = [];
  reader.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (/^\/assets\/[^/]+\.js$/.test(pathname)) scripts.push(pathname);
  });
  await reader.goto(`/s/${token}`);
  await expect(reader.getByRole("heading", { name: "Board" })).toBeVisible();
  const column = (name: string) =>
    reader.getByRole("region", { name, exact: true });
  const cardsOf = (name: string) => column(name).getByRole("listitem");
  // Each card is in the column of its value, the options in their order,
  // the rows of no value first.
  await expect(
    column("In progress").getByRole("button", { name: "Build" }),
  ).toBeVisible();
  expect(scripts.length, scripts.join(" ")).toBeLessThanOrEqual(20);
  await expect(
    column("Done").getByRole("button", { name: "Ship" }),
  ).toBeVisible();
  await expect(cardsOf("In progress")).toHaveCount(1);
  await expect(
    column("No value").getByRole("button", { name: "Loose" }),
  ).toBeVisible();
  await expect(
    reader.getByRole("region").filter({ has: reader.getByRole("list") }),
  ).toHaveText([/^No value/, /^To do/, /^In progress/, /^Done/]);
  // A card shows the fields the link shows of its row, not the one its
  // column already says.
  const build = cardsOf("In progress").first();
  await expect(build.getByText("Half done")).toBeVisible();
  await expect(build.getByText("Status", { exact: true })).toHaveCount(0);
  // An address among them is still a link, above what opens the card.
  await build.getByRole("link").click({ trial: true });
  // A row that holds nothing in those fields is its name alone.
  await expect(
    cardsOf("No value").filter({ hasText: "Loose" }).locator("dl"),
  ).toHaveCount(0);
  // A column says how many rows it holds, shows some, and more when asked.
  await expect(column("To do").getByText("30", { exact: true })).toBeVisible();
  await expect(cardsOf("To do")).toHaveCount(25);
  await column("To do").getByRole("button", { name: "Show more" }).click();
  await expect(cardsOf("To do")).toHaveCount(30);
  await expect(
    column("To do").getByRole("button", { name: "Show more" }),
  ).toHaveCount(0);
  expect(await accessibilityViolations(reader)).toEqual([]);

  // A link that does not let its rows be copied keeps them so on its
  // board, as on its cards.
  const opener = column("In progress").getByRole("button", { name: "Build" });
  expect(await copyRefused(opener)).toBe(true);
  expect(await selected(opener)).toBe(false);

  // A card opens on the fields the link shows of its row, and changes
  // nothing.
  await opener.click();
  const card = reader.getByRole("dialog", { name: "Build" });
  await expect(card.getByText("Status", { exact: true })).toBeVisible();
  await expect(card.getByText("In progress")).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveCount(0);
  expect(await copyRefused(card.getByText("Status", { exact: true }))).toBe(
    true,
  );
  expect(await selected(card.getByText("Status", { exact: true }))).toBe(false);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.keyboard.press("Escape");
  await expect(card).toBeHidden();

  // A column folds to its name and count, and opens again; all of them
  // at once, too.
  await reader.getByRole("button", { name: "Collapse column Done" }).click();
  await expect(
    column("Done").getByRole("button", { name: "Ship" }),
  ).toHaveCount(0);
  await expect(column("Done").getByRole("button")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await column("Done").getByRole("button").click();
  await expect(
    column("Done").getByRole("button", { name: "Ship" }),
  ).toBeVisible();
  await reader.getByRole("button", { name: "Collapse all" }).click();
  await expect(reader.getByRole("listitem")).toHaveCount(0);
  await reader.getByRole("button", { name: "Expand all" }).click();
  await expect(opener).toBeVisible();

  // A search keeps the columns, and the cards it finds in theirs.
  await reader.getByLabel("Search").fill("Build");
  await expect(cardsOf("To do")).toHaveCount(0);
  await expect(opener).toBeVisible();
  await expect(reader.getByText("1 row", { exact: true })).toBeVisible();
  // A column that holds some of what is found shows those, and counts them.
  await reader.getByLabel("Search").fill('"Crowd 1"');
  await expect(cardsOf("To do")).toHaveCount(11);
  await expect(column("To do").getByText("11", { exact: true })).toBeVisible();
  await expect(cardsOf("In progress")).toHaveCount(0);
  await reader.getByLabel("Search").fill("zzzz-no-such-row");
  await expect(
    reader
      .getByRole("status")
      .filter({ hasText: "No row matches this search." }),
  ).toBeVisible();
  await reader.getByLabel("Search").fill("");
  // The cards asked for before the search are all back.
  await expect(cardsOf("To do")).toHaveCount(30);

  // On a phone the board is still its columns, side by side.
  await reader.setViewportSize({ width: 390, height: 844 });
  await expect(opener).toBeVisible();
  await opener.click();
  const onPhone = reader.getByRole("dialog", { name: "Build" });
  await expect(onPhone.getByText("Status", { exact: true })).toBeVisible();
  await reader.keyboard.press("Escape");
  await expect(onPhone).toBeHidden();
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.setViewportSize({ width: 1280, height: 720 });

  // A board of more columns than one request may ask of reads them all:
  // its calls go in as many requests as the server takes them.
  const wide = await made("catalog.createView", {
    tableId,
    name: "Lanes",
    viewType: "kanban",
  });
  await made("catalog.updateView", {
    viewId: wide.id,
    patch: { stackColumn: "lane" },
  });
  const lanesLink = await made("catalog.createShare", { viewId: wide.id });
  await reader.goto(`/s/${lanesLink.token}`);
  for (const lane of lanes.slice(0, -1)) {
    await expect(
      column(lane).getByRole("button", { name: `In ${lane}` }),
    ).toBeVisible();
  }
  // An option no row holds keeps its column, unless its view hides the
  // empty ones.
  await expect(column("L12")).toBeVisible();
  await expect(cardsOf("L12")).toHaveCount(0);
  expect(refused).toEqual([]);
  await made("catalog.updateView", {
    viewId: wide.id,
    patch: { hideEmptyStacks: true },
  });
  await reader.reload();
  await expect(column("L11")).toBeVisible();
  await expect(column("L12")).toHaveCount(0);

  // A link that lets its rows be copied lets them be on its board.
  const free = await made("catalog.createShare", {
    viewId: board.id,
    allowCopy: true,
  });
  await reader.goto(`/s/${free.token}`);
  await expect(opener).toBeVisible();
  expect(await copyRefused(opener)).toBe(false);
  expect(await selected(opener)).toBe(true);

  // A board that hides the field it stacks by gives a link of cards, as
  // before: its columns would say what that field keeps. A page open
  // while its maker hides the field becomes the cards at its next read,
  // where it could only say that it had failed: the next count of its
  // columns on one page, the next cards of a column on another.
  await reader.goto(`/s/${token}`);
  await expect(opener).toBeVisible();
  await reader.getByRole("button", { name: "Collapse all" }).click();
  const second = await someone.newPage();
  await second.goto(`/s/${token}`);
  const more = second
    .getByRole("region", { name: "To do", exact: true })
    .getByRole("button", { name: "Show more" });
  await expect(more).toBeVisible();
  await made("catalog.updateView", {
    viewId: board.id,
    patch: { hiddenFields: ["status"] },
  });
  // Folded, no column reads its cards: the search counts them only.
  await reader.getByLabel("Search").fill("Build");
  const cards = reader.getByRole("region", { name: "Rows" });
  await expect(cards.getByText("Build", { exact: true })).toBeVisible();
  await expect(
    reader.getByRole("button", { name: /^(Collapse|Expand) all$/ }),
  ).toHaveCount(0);
  await more.click();
  await expect(
    second
      .getByRole("region", { name: "Rows" })
      .getByText("Ship", { exact: true }),
  ).toBeVisible();
  await expect(
    second.getByRole("button", { name: /^Collapse column/ }),
  ).toHaveCount(0);
  await reader.reload();
  await expect(cards.getByText("Ship", { exact: true })).toBeVisible();
  await expect(
    reader.getByRole("button", { name: /^Collapse column/ }),
  ).toHaveCount(0);
  await someone.close();
});

// A public form takes files: each is sent as it is chosen, by someone with
// no account, and the row the answer writes holds it.
test("a grouped view's link tells its groups, each with its rows under it", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Gala Groups");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "due",
    label: "Due",
    fieldType: "date",
  });
  await made("rows.insertMany", {
    tableId,
    rows: [
      // More rows in a group than a page reads at first.
      ...Array.from({ length: 120 }, (_, index) => ({
        name: `Task ${String(index + 1).padStart(3, "0")}`,
        status: "To do",
        due: index < 60 ? "2026-11-02" : "2026-11-03",
      })),
      { name: "Ship", status: "Done", due: "2026-11-02" },
      { name: "Loose" },
    ],
  });
  const linkTo = async (viewType: string, patch: object) => {
    const view = await made("catalog.createView", {
      tableId,
      name: `Grouped ${viewType}`,
      viewType,
    });
    await made("catalog.updateView", { viewId: view.id, patch });
    return (await made("catalog.createShare", { viewId: view.id })).token;
  };
  const by = (...fields: string[]) => ({
    groupBy: fields.map((column) => ({ column, direction: "asc" })),
    sort: [{ column: "name", direction: "asc" }],
  });
  const grid = await linkTo("grid", by("status", "due"));
  const gallery = await linkTo("gallery", by("status"));

  const someone = await browser.newContext(from("198.51.100.68"));
  const reader = await someone.newPage();
  await reader.goto(`/s/${grid}`);
  const table = reader.getByRole("table");
  const group = (name: string) =>
    reader.getByRole("button", { name, exact: true });
  await expect(table.getByRole("row").nth(1)).toHaveText("To do120");
  await expect(group("To do 120")).toHaveAttribute("aria-expanded", "true");
  await expect(table.getByRole("row").nth(3)).toContainText("Task 001");
  // A first page ends inside the group: what follows it is not told yet.
  await expect(group("Done 1")).toHaveCount(0);
  expect(await accessibilityViolations(reader)).toEqual([]);

  // Folded, from the keyboard, a group leaves room for the next.
  await group("To do 120").focus();
  await reader.keyboard.press("Enter");
  await expect(group("To do 120")).toHaveAttribute("aria-expanded", "false");
  await expect(group("To do 120")).toBeFocused();
  await expect(table.getByText("Task 001")).toHaveCount(0);
  await expect(group("Done 1")).toBeVisible();
  await reader.getByRole("button", { name: "Show more" }).click();
  await expect(table.getByText("Ship")).toBeVisible();
  await expect(table.getByText("Loose")).toBeVisible();

  // An order holds in each group, and a search counts what it found.
  await group("To do 120").press("Enter");
  await reader.getByRole("button", { name: "Name" }).click();
  await reader.getByRole("button", { name: "Name" }).click();
  await expect(table.getByRole("row").nth(3)).toContainText("Task 060");
  // Sorted by the field they are made by, the groups themselves turn.
  await reader.getByRole("button", { name: "Status" }).click();
  await expect(table.getByRole("row").nth(1)).toHaveText("To do120");
  await reader.getByRole("button", { name: "Status" }).click();
  await expect(table.getByRole("row").nth(1)).toHaveText("Done1");
  await reader.getByLabel("Search").fill("Task 11");
  await expect(group("To do 11")).toBeVisible();
  // The columns, the group, its two days, and eleven tasks.
  await expect(table.getByRole("row")).toHaveCount(15);

  // On a phone the rows are cards, under the same headers.
  await reader.setViewportSize({ width: 320, height: 700 });
  await reader.getByLabel("Search").fill("");
  const cards = reader.getByRole("region", { name: "Rows" });
  await expect(cards.getByRole("table")).toHaveCount(0);
  await expect(group("To do 120")).toBeVisible();
  expect(
    await reader.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await reader.setViewportSize({ width: 1280, height: 720 });

  // A gallery's link does the same with its cards.
  await reader.goto(`/s/${gallery}`);
  await group("To do 120").click();
  await expect(group("Done 1")).toBeVisible();
  await expect(cards.getByRole("table")).toHaveCount(0);
  expect(await accessibilityViolations(reader)).toEqual([]);
  await someone.close();
});

test("a public form takes a file, and the row it writes holds it", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Fern Former");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const added = await page.request.post("/trpc/catalog.addColumn", {
    data: { tableId, name: "files", label: "Pièces", fieldType: "attachment" },
  });
  expect(added.ok(), await added.text()).toBe(true);

  await page.getByRole("button", { name: "New view" }).click();
  await page.getByRole("menuitem", { name: "Form" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  // In the app's own form, the field is named by its label.
  await expect(page.getByRole("group", { name: "Pièces" })).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  // The form asks for a file.
  const formViewId =
    /\/t\/[0-9a-f-]{36}\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const asked = await page.request.post("/trpc/catalog.updateView", {
    data: {
      viewId: formViewId,
      patch: { form: { fields: [{ column: "files", required: true }] } },
    },
  });
  expect(asked.ok(), await asked.text()).toBe(true);

  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog");
  await sharing.getByRole("button", { name: "Create a link" }).click();
  const link = (await sharing.locator("code").textContent()) ?? "";
  expect(link).toMatch(/\/s\/[A-Za-z0-9_-]{32,64}$/);
  await page.keyboard.press("Escape");

  const anonymous = await browser.newContext(from("198.51.100.62"));
  const visitor = await anonymous.newPage();
  await visitor.goto(link);
  const files = visitor.getByRole("group", { name: "Pièces" });
  await expect(files).toBeVisible();
  expect(await accessibilityViolations(visitor)).toEqual([]);
  // Sent without its file: the form says so under the field, and takes
  // the keyboard there; nothing is sent.
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(files.getByRole("button", { name: "Add a file" })).toBeFocused();
  await expect(visitor.getByText("“Pièces” is required")).toBeVisible();
  await expect(visitor.getByRole("alert")).toHaveText(
    "One field needs correcting, marked above.",
  );
  expect(await accessibilityViolations(visitor)).toEqual([]);
  // The file is held on its way: until it arrives, the answer cannot be
  // sent, or the row would be written without it.
  const sentFiles = "**/api/shares/*/attachments*";
  let letThrough: () => void = () => undefined;
  const arrived = new Promise<void>((resolve) => {
    letThrough = resolve;
  });
  await visitor.route(sentFiles, async (route) => {
    await arrived;
    await route.continue();
  });
  const chooser = visitor.waitForEvent("filechooser");
  await files.getByRole("button", { name: "Add a file" }).click();
  await (
    await chooser
  ).setFiles({
    name: "devis.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Bon pour accord"),
  });
  await expect(
    files.getByRole("button", { name: "Add a file" }),
  ).toBeDisabled();
  await expect(visitor.getByRole("button", { name: "Submit" })).toBeDisabled();
  letThrough();
  await expect(files.getByText("devis.txt")).toBeVisible();
  await visitor.unroute(sentFiles);
  expect(await accessibilityViolations(visitor)).toEqual([]);
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  await anonymous.close();

  // The form's maker sets when its link takes answers. Once that time is
  // over, the link says so in place of the fields, and offers nothing to
  // send.
  await expect(page.getByText("Its link takes answers until")).toBeVisible();
  const viewId =
    /\/t\/[0-9a-f-]{36}\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const closed = await page.request.post("/trpc/catalog.updateView", {
    data: {
      viewId,
      patch: {
        form: { openUntil: new Date(Date.now() - 60_000).toISOString() },
      },
    },
  });
  expect(closed.ok(), await closed.text()).toBe(true);
  const later = await browser.newContext(from("198.51.100.63"));
  const late = await later.newPage();
  await late.goto(link);
  await expect(late.getByRole("status")).toContainText(
    /This form took answers until .+\. It is closed\./,
  );
  await expect(late.getByRole("button", { name: "Submit" })).toHaveCount(0);
  await expect(late.getByRole("group", { name: "Pièces" })).toHaveCount(0);
  expect(await accessibilityViolations(late)).toEqual([]);
  await later.close();

  await page.getByRole("link", { name: "Grid", exact: true }).click();
  await expect(
    page.locator('[role="gridcell"][data-column="files"]').first(),
  ).toContainText("devis.txt");
  expect(blocked).toEqual([]);
});

/** As a browser's translation does: each text goes into elements of its own. */
function translatePage(): void {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (!text.data.trim() || text.parentElement?.closest("script, style")) {
      continue;
    }
    const outer = document.createElement("span");
    outer.append(document.createElement("span"));
    outer.firstElementChild?.append(`[${text.data}]`);
    text.replaceWith(outer);
  }
}

test("a public form translated by the browser still shows its fields and is sent", async ({
  page,
}) => {
  await signUpWithTable(page, "Tina Translated");
  const made = async (path: string, data: unknown) => {
    const response = await page.request.post(`/trpc/catalog.${path}`, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return (
      (await response.json()) as { result: { data: Record<string, string> } }
    ).result.data;
  };
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const view = await made("createView", {
    tableId,
    name: "Requests",
    viewType: "form",
  });
  const whenDone = {
    conjunction: "and",
    conditions: [{ column: "status", op: "is", value: "Done" }],
  };
  await made("updateView", {
    viewId: view.id,
    patch: {
      form: {
        fields: [
          { column: "name" },
          { column: "status" },
          { column: "notes", showIf: whenDone },
        ],
      },
    },
  });
  const { token } = await made("createShare", { viewId: view.id });

  await page.goto(`/s/${token}`);
  await page.getByRole("textbox").fill("Translated");
  await page.evaluate(translatePage);
  const submit = page.getByRole("button", { name: "[Submit]" });
  await expect(submit).toBeVisible();
  await page.getByRole("combobox").selectOption({ label: "[Done]" });
  // The field its condition shows, then the answer, taken as it is kept.
  await expect(page.getByRole("textbox")).toHaveCount(2);
  await page.getByRole("textbox").last().fill("Shown");
  await submit.click();
  await expect(page.getByText("your response was saved")).toBeVisible();
  const rows = await page.request.get(
    `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId, limit: 10 }))}`,
  );
  expect(await rows.text()).toContain('"status":"Done"');
});

// A form asks for a row of another table: its visitor finds it by its name
// and is given nothing else of it (ADR 0262).
test("a public form asks which client, and links the row it writes", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Lena Linker");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const baseId = /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  const clients = await made("catalog.createTable", {
    baseId,
    name: "Clients",
    columns: [
      { name: "company", label: "Company", fieldType: "text" },
      { name: "secret", label: "Secret", fieldType: "text" },
    ],
  });
  const ids: string[] = [];
  for (const company of ["Fjord Travel", "Élan Studio", "Acme"]) {
    const row = await made("rows.insert", {
      tableId: clients.id,
      values: { company, secret: `Owes ${company}` },
    });
    ids.push(row.id);
  }
  await made("catalog.addRelation", {
    tableId,
    name: "client",
    label: "Client",
    kind: "one_to_many",
    targetTableId: clients.id,
  });
  await made("catalog.addRelation", {
    tableId,
    name: "others",
    label: "Others",
    kind: "many_to_many",
    targetTableId: clients.id,
  });
  const view = await made("catalog.createView", {
    tableId,
    name: "Ask us",
    viewType: "form",
  });
  const { token } = await made("catalog.createShare", { viewId: view.id });

  // Nothing is asked of a link until its author says so, beside what it
  // tells whoever opens the form.
  const table = /\/b\/[^/]+\/t\/[^/]+/.exec(page.url())?.[0] ?? "";
  await page.goto(`${table}/${view.id}`);
  const include = page.getByRole("checkbox", { name: "Include Client" });
  await expect(include).not.toBeChecked();
  const own = await browser.newContext(from("198.51.100.83"));
  const visitor = await own.newPage();
  await visitor.goto(`/s/${token}`);
  await expect(visitor.getByLabel("Name")).toBeVisible();
  await expect(visitor.getByText("Client", { exact: true })).toHaveCount(0);
  for (const box of [
    include,
    page.getByRole("checkbox", { name: "Include Others" }),
  ]) {
    const saved = answered(page, "catalog.updateView");
    await box.click();
    await saved;
  }
  await expect(
    page.getByText(
      "Whoever opens the form's link can search the names of the rows this field offers.",
    ),
  ).toHaveCount(2);
  expect(await accessibilityViolations(page)).toEqual([]);

  // From the keyboard, without the accent it is written with.
  await visitor.reload();
  await visitor.getByLabel("Name").fill("Lamp");
  const client = visitor.getByRole("button", { name: /^Client/ });
  await expect(client).toContainText("Choose a row");
  await client.press("Enter");
  const search = visitor.getByRole("textbox", {
    name: "Search a linked row",
  });
  await search.fill("elan");
  const offered = (field: string) =>
    visitor.getByRole("listbox", { name: field }).getByRole("option");
  await expect(offered("Client")).toHaveText(["Élan Studio"]);
  await expect(visitor.getByText("Owes")).toHaveCount(0);
  expect(await accessibilityViolations(visitor)).toEqual([]);
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(client).toHaveText("Élan Studio");
  await expect(client).toBeFocused();
  // Several, in the order they are chosen; one is taken back.
  const others = visitor.getByRole("button", { name: /^Others/ });
  await others.click();
  for (const name of ["Fjord Travel", "Acme", "Fjord Travel"]) {
    await offered("Others").filter({ hasText: name }).click();
  }
  await visitor.screenshot({ path: "test-results/ask-open.png" });
  await visitor.keyboard.press("Escape");
  await expect(others).toHaveText("Acme");
  await visitor.screenshot({ path: "test-results/ask-closed.png" });
  await page.screenshot({ path: "test-results/ask-editor.png" });
  expect(await accessibilityViolations(visitor)).toEqual([]);

  // The page read again names what was chosen, which it kept by its id.
  await visitor.reload();
  await expect(client).toHaveText("Élan Studio");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText("your response was saved")).toBeVisible();

  // An address fills it, and need not show it.
  await visitor.goto(`/s/${token}?prefill_client=${ids[0]}&hide_client=true`);
  await visitor.getByLabel("Name").fill("Desk");
  await expect(others).toBeVisible();
  await expect(client).toHaveCount(0);
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText("your response was saved")).toBeVisible();
  const read = await page.request.get(
    `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId, limit: 10 }))}`,
  );
  const { rows } = (
    (await read.json()) as {
      result: { data: { rows: Array<Record<string, unknown>> } };
    }
  ).result.data;
  const linked = (name: string) => {
    const row = rows.find((one) => one.name === name);
    return [row?.client, row?.others];
  };
  expect(linked("Lamp")).toEqual([
    [{ id: ids[1], label: "Élan Studio" }],
    [{ id: ids[2], label: "Acme" }],
  ]);
  expect(linked("Desk")).toEqual([[{ id: ids[0], label: "Fjord Travel" }], []]);
  await own.close();
});

// A form's condition may count minutes from now: a field shown when the page
// drew it is no longer asked for once they are over, by the page's clock or by
// the server's. What was answered there is not lost without a word.
test("a public form says when it stops asking for a field already answered", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Minnie Minutes");
  const { made, view } = await formAsking(page, "Report", [
    ["seen", "Seen", "datetime"],
    ["detail", "Detail", "text"],
  ]);
  const lately = {
    conjunction: "and",
    conditions: [
      {
        column: "seen",
        op: "is_within",
        value: { mode: "past_minutes", minutes: 30 },
      },
    ],
  };
  await made("catalog.updateView", {
    viewId: view.id,
    patch: {
      form: {
        fields: [
          { column: "seen" },
          { column: "detail", label: "What you saw", showIf: lately },
        ],
      },
    },
  });
  const { token } = await made("catalog.createShare", { viewId: view.id });

  const anonymous = await browser.newContext(from("198.51.100.78"));
  const visitor = await anonymous.newPage();
  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000);
  const link = (seen: Date) =>
    `/s/${token}?prefill_seen=${encodeURIComponent(seen.toISOString())}`;
  const detail = visitor.getByLabel("What you saw");
  const send = visitor.getByRole("button", { name: "Submit" });
  const said = visitor.getByRole("alert");
  const lost = "This form no longer asks for “What you saw”";

  // The page's clock goes on: it says so before it sends anything.
  await visitor.clock.setFixedTime(minutesAgo(0));
  await visitor.goto(link(minutesAgo(20)));
  await detail.fill("Smoke");
  await visitor.clock.setFixedTime(minutesAgo(-15));
  await send.click();
  await expect(said).toContainText(lost);
  await expect(detail).toHaveCount(0);
  expect(await accessibilityViolations(visitor)).toEqual([]);

  // A page whose clock is late hears it from the server, and then sends the
  // rest.
  await visitor.clock.setFixedTime(minutesAgo(15));
  await visitor.goto(link(minutesAgo(40)));
  await detail.fill("Smoke");
  await send.click();
  await expect(said).toContainText(lost);
  await expect(detail).toHaveCount(0);
  await send.click();
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  await anonymous.close();
});

test("a public form's answer is written once, though its reply was lost, and says what it still asks", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Olga Once");
  const { made, view } = await formAsking(page, "Join", [
    ["mail", "Mail", "email"],
    ["terms", "Terms", "boolean"],
  ]);
  await made("catalog.updateView", {
    viewId: view.id,
    patch: {
      form: {
        description: "Two lines:\nthis is the second.",
        fields: [
          { column: "name", required: true },
          { column: "mail" },
          { column: "terms", required: true, label: "I accept the terms" },
        ],
      },
    },
  });
  const { token } = await made("catalog.createShare", { viewId: view.id });

  const anonymous = await browser.newContext(from("198.51.100.79"));
  const visitor = await anonymous.newPage();
  await visitor.goto(`/s/${token}`);
  await expect(visitor.getByText(/this is the second/)).toHaveCSS(
    "white-space-collapse",
    "preserve-breaks",
  );
  const name = visitor.getByLabel("Name");
  const mail = visitor.getByLabel("Mail");
  const terms = visitor.getByLabel("I accept the terms");
  const send = visitor.getByRole("button", { name: "Submit" });
  await expect(terms).toHaveAttribute("aria-required", "true");

  // A box ticked then unticked is not an acceptance; an address says how it
  // is written.
  await name.fill("Ada");
  await mail.fill("ada at example");
  await terms.check();
  await terms.uncheck();
  await send.click();
  await expect(
    visitor.getByText("“I accept the terms” is required"),
  ).toBeVisible();
  await expect(
    visitor.getByText(
      "“Mail” takes an email address, such as name@example.com",
    ),
  ).toBeVisible();
  expect(await accessibilityViolations(visitor)).toEqual([]);
  await mail.fill("ada@example.org");
  await terms.check();

  // Written, and the page never heard: it says so, and is opened again.
  const repliesBack = await loseReplies(visitor, /^share\.submit$/);
  await send.click();
  await expect(visitor.getByRole("alert")).toContainText(
    "The server could not be reached",
  );
  await visitor.reload();
  await expect(name).toHaveValue("Ada");
  await repliesBack();
  await send.click();
  const thanks = visitor.getByText("Thank you, your response was saved.");
  await expect(thanks).toBeVisible();

  // Another is another answer. Changed after it arrived unheard, it says it.
  await visitor
    .getByRole("button", { name: "Submit another response" })
    .click();
  await name.fill("Bea");
  await terms.check();
  const repliesBackAgain = await loseReplies(visitor, /^share\.submit$/);
  await send.click();
  await expect(visitor.getByRole("alert")).toContainText(
    "The server could not be reached",
  );
  await repliesBackAgain();
  await name.fill("Bea B.");
  await send.click();
  await expect(visitor.getByRole("alert")).toContainText(
    "Your answer had already arrived, as it was before you changed it.",
  );
  await send.click();
  await expect(thanks).toBeVisible();

  // The last the form takes may be the one that was never heard of.
  await visitor
    .getByRole("button", { name: "Submit another response" })
    .click();
  await name.fill("Cleo");
  await terms.check();
  const repliesBackAtLast = await loseReplies(visitor, /^share\.submit$/);
  await send.click();
  await expect(visitor.getByRole("alert")).toContainText(
    "The server could not be reached",
  );
  await repliesBackAtLast();
  await made("catalog.updateView", {
    viewId: view.id,
    patch: { form: { fields: [{ column: "name" }], maxAnswers: 4 } },
  });
  await visitor.reload();
  await expect(visitor.getByRole("status")).toHaveText(
    "This form has all the answers it takes. The answer you sent from here got no reply: it may have been taken. Ask whoever gave you this form.",
  );
  expect(await accessibilityViolations(visitor)).toEqual([]);
  await anonymous.close();

  await page.reload();
  const grid = page.getByRole("grid");
  await expect(grid.getByText("Bea B.", { exact: true })).toBeVisible();
  for (const written of ["Ada", "Bea", "Bea B.", "Cleo"]) {
    await expect(grid.getByText(written, { exact: true })).toHaveCount(1);
  }
});

// A form parted in sections, asked step by step (ADR 0292).
test("a long form is asked step by step, a section only where it applies", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Stella Steps");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const table = /\/b\/[^/]+\/t\/[^/]+/.exec(page.url())?.[0] ?? "";
  const made = makingAs(page);
  for (const field of [
    { name: "code", label: "Code", fieldType: "text", unique: true },
    { name: "company", label: "Company", fieldType: "text" },
    { name: "city", label: "City", fieldType: "text" },
  ]) {
    await made("catalog.addColumn", { tableId, ...field });
  }
  const view = await made("catalog.createView", {
    tableId,
    name: "File",
    viewType: "form",
  });
  await made("catalog.updateView", {
    viewId: view.id,
    patch: {
      form: {
        fields: [
          { column: "name", required: true },
          { column: "code" },
          { column: "company", required: true },
          { column: "city" },
        ],
      },
    },
  });
  const { token } = await made("catalog.createShare", { viewId: view.id });

  // Its author begins a section at a field, names it, and has it begin a step.
  await page.goto(`${table}/${view.id}`);
  const saved = () => answered(page, "catalog.updateView");
  let kept = saved();
  await page
    .getByRole("button", { name: "Begin a section at Company" })
    .click();
  await kept;
  const title = page.getByRole("textbox", { name: "Title of the section" });
  await expect(title).toBeFocused();
  await title.fill("Your company");
  kept = saved();
  await title.press("Tab");
  await kept;
  await page
    .getByRole("textbox", { name: "Text of the section Your company" })
    .fill("As it is registered.");
  kept = saved();
  await page.getByLabel("Begins a step").check();
  await kept;
  await expect(page.getByText("Step 1 of 2")).toBeVisible();
  // It shows for those whose code says so.
  await page
    .getByRole("button", { name: "Show Your company on a condition" })
    .click();
  await page.getByRole("button", { name: "Add a condition" }).click();
  await page.getByLabel("Field", { exact: true }).selectOption("code");
  await page.getByLabel("Operator").selectOption("contains");
  await page.getByLabel("Value", { exact: true }).fill("PRO");
  kept = saved();
  await page.keyboard.press("Escape");
  await kept;
  expect(await accessibilityViolations(page)).toEqual([]);

  // Without it, there is one step, and nothing of the company is asked.
  const anonymous = await browser.newContext(from("198.51.100.93"));
  const visitor = await anonymous.newPage();
  await visitor.goto(`/s/${token}`);
  const name = visitor.getByLabel("Name");
  const code = visitor.getByLabel("Code");
  const next = visitor.getByRole("button", { name: "Next" });
  const send = visitor.getByRole("button", { name: "Submit" });
  await expect(send).toBeVisible();
  await expect(visitor.getByText(/^Step /)).toHaveCount(0);
  await code.fill("PRO 7");
  await expect(visitor.getByText("Step 1 of 2")).toBeVisible();
  await expect(send).toHaveCount(0);

  // On once this step is answered; the keyboard follows.
  await next.click();
  await expect(visitor.getByText("“Name” is required")).toBeVisible();
  await expect(name).toBeFocused();
  await name.fill("Ada");
  await name.press("Enter");
  await expect(visitor.getByText("Step 2 of 2")).toBeFocused();
  await expect(
    visitor.getByRole("group", { name: "Your company" }),
  ).toBeVisible();
  await expect(visitor.getByText("As it is registered.")).toBeVisible();
  await expect(name).toHaveCount(0);
  expect(await accessibilityViolations(visitor)).toEqual([]);
  const company = visitor.getByRole("textbox", { name: "Company" });
  await company.fill("Acme");
  await visitor.getByRole("button", { name: "Back" }).click();
  await expect(name).toHaveValue("Ada");

  // What the server refuses is said on the step that asked it.
  await made("rows.insert", {
    tableId,
    values: { name: "Before", code: "PRO 7" },
  });
  await next.click();
  await expect(company).toHaveValue("Acme");
  await send.click();
  await expect(code).toBeFocused();
  await expect(visitor.getByText("Step 1 of 2")).toBeVisible();
  await code.fill("PRO 8");
  await next.click();
  await send.click();
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  await visitor
    .getByRole("button", { name: "Submit another response" })
    .click();
  await expect(name).toHaveValue("");
  await anonymous.close();

  await page.goto(table);
  const row = page.getByRole("row").filter({ hasText: "Acme" });
  await expect(row).toContainText("PRO 8");
});

// Steps of one height put "Back" where "Next" was, then "Submit" where the
// next one was.
test("a step's button pressed twice turns one page, and sends nothing", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Tess Twice");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  const names = ["first", "second", "third"];
  for (const name of names) {
    await made("catalog.addColumn", {
      tableId,
      name,
      label: name,
      fieldType: "text",
    });
  }
  const view = await made("catalog.createView", {
    tableId,
    name: "Steps",
    viewType: "form",
  });
  await made("catalog.updateView", {
    viewId: view.id,
    patch: {
      form: {
        fields: names.flatMap((name) => [
          { section: name, title: `The ${name}`, page: true },
          { column: name },
        ]),
      },
    },
  });
  const { token } = await made("catalog.createShare", { viewId: view.id });
  const anonymous = await browser.newContext(from("198.51.100.97"));
  const visitor = await anonymous.newPage();
  // Taken up again, so that nothing is added over the buttons meanwhile.
  await visitor.goto(`/s/${token}`);
  await visitor.getByLabel("first", { exact: true }).fill("One");
  await visitor.reload();
  const next = visitor.getByRole("button", { name: "Next" });
  const second = visitor.getByLabel("second", { exact: true });
  const third = visitor.getByLabel("third", { exact: true });
  await next.dblclick();
  await second.fill("Two");
  await next.dblclick();
  await third.fill("Three");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  await anonymous.close();
  await page.reload();
  // Sent once, with what was written after the second page was turned.
  await expect(
    page.getByRole("grid").getByText("Three", { exact: true }),
  ).toHaveCount(1);
});

test("a form asks by what will be sent, and says when an ending no longer reads its field", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Rita Reads");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const table = /\/b\/[^/]+\/t\/[^/]+/.exec(page.url())?.[0] ?? "";
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "amount",
    label: "Amount",
    fieldType: "number",
  });
  const view = await made("catalog.createView", {
    tableId,
    name: "Spend",
    viewType: "form",
  });
  const rich = {
    conjunction: "and",
    conditions: [{ column: "amount", op: "gt", value: "9000" }],
  };
  await made("catalog.updateView", {
    viewId: view.id,
    patch: {
      form: {
        fields: [
          { column: "amount" },
          { column: "name", label: "Who agreed?", showIf: rich },
        ],
        endings: [
          {
            ending: "a1",
            showIf: rich,
            successMessage: "It will be reviewed.",
          },
        ],
      },
    },
  });
  const { token } = await made("catalog.createShare", { viewId: view.id });
  await page.goto(`${table}/${view.id}`);
  const anonymous = await browser.newContext(from("198.51.100.96"));
  const visitor = await anonymous.newPage();
  await visitor.goto(`/s/${token}`);

  // Twelve thousand as English writes it, twelve and a half beside it.
  const inside = page.locator("form").first();
  for (const form of [inside, visitor.locator("form")]) {
    const typed = form.getByLabel("Amount");
    const who = form.getByLabel("Who agreed?");
    await typed.fill("12.5");
    await expect(who).toHaveCount(0);
    await typed.fill("12,000");
    await who.fill("Ada");
    await form.getByRole("button", { name: "Submit" }).click();
  }
  for (const reader of [page, visitor]) {
    await expect(
      reader.getByText("It will be reviewed.", { exact: true }).last(),
    ).toBeVisible();
  }

  // Its field a text now, "over 9,000" says nothing of it any more.
  const ending = page.getByRole("group", { name: "Ending 1" });
  const fault = ending.getByText(
    "A part of its condition has no value, or no longer fits its field: it is never said.",
  );
  await expect(fault).toHaveCount(0);
  await made("catalog.updateColumn", {
    tableId,
    name: "amount",
    fieldType: "text",
  });
  await page.reload();
  await expect(fault).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await anonymous.close();
});

// A form that takes so many answers, or one from each person (ADR 0291).
test("a form closes once it is full, opens when a place comes back, and takes one answer from each person", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Paula Places");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const table = /\/b\/[^/]+\/t\/[^/]+/.exec(page.url())?.[0] ?? "";
  const made = makingAs(page);
  const view = await made("catalog.createView", {
    tableId,
    name: "Workshop",
    viewType: "form",
  });
  await made("catalog.updateView", {
    viewId: view.id,
    patch: { form: { fields: [{ column: "name", required: true }] } },
  });
  const { token } = await made("catalog.createShare", { viewId: view.id });

  // Its maker says how many it takes, by a whole number.
  await page.goto(`${table}/${view.id}`);
  const most = page.getByLabel("Answers its links take at most");
  await most.fill("1.5");
  await most.blur();
  await expect(
    page.getByText("Write a whole number, from 1 to 10,000."),
  ).toBeVisible();
  await expect(most).toHaveAttribute("aria-invalid", "true");
  await most.fill("1");
  const saved = answered(page, "catalog.updateView");
  await most.blur();
  await saved;
  await expect(page.getByText(/^0 answers taken so far\./)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Two begin; the first to send has the place. The other keeps what they
  // typed, for the day a place comes back.
  const [one, other] = await Promise.all(
    ["198.51.100.91", "198.51.100.92"].map(async (address) =>
      (await browser.newContext(from(address))).newPage(),
    ),
  );
  if (!one || !other) throw new Error("two visitors");
  for (const [visitor, name] of [
    [one, "Ada"],
    [other, "Bea"],
  ] as const) {
    await visitor.goto(`/s/${token}`);
    await visitor.getByLabel("Name").fill(name);
  }
  const thanks = "Thank you, your response was saved.";
  await one.getByRole("button", { name: "Submit" }).click();
  await expect(one.getByText(thanks)).toBeVisible();
  await other.getByRole("button", { name: "Submit" }).click();
  await expect(other.getByRole("alert")).toContainText(
    "This form has all the answers it takes",
  );
  await expect(other.getByLabel("Name")).toHaveValue("Bea");
  const full = "This form has all the answers it takes.";
  await one.getByRole("button", { name: "Submit another response" }).click();
  await expect(one.getByRole("status").getByText(full)).toBeVisible();
  await expect(one.getByLabel("Name")).toHaveCount(0);
  expect(await accessibilityViolations(one)).toEqual([]);
  await other.reload();
  // Refused, theirs was not taken: nothing is said of it.
  await expect(other.getByRole("status")).toHaveText(full);

  // Its row deleted, its place is free, and what was typed is still there.
  await page.reload();
  await expect(page.getByText(/^1 answer taken so far\./)).toBeVisible();
  await page.goto(table);
  const ada = page.getByRole("grid").getByText("Ada", { exact: true });
  await ada.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete row" }).click();
  await expect(page.getByText("1 row deleted", { exact: true })).toBeVisible();
  await expect(ada).toHaveCount(0);
  await other.reload();
  await expect(other.getByLabel("Name")).toHaveValue("Bea");
  await other.getByRole("button", { name: "Submit" }).click();
  await expect(other.getByText(thanks)).toBeVisible();

  // One from each person: its link asks who answers, and says so to whoever
  // shares it.
  await page.goto(`${table}/${view.id}`);
  await most.fill("");
  await most.blur();
  const asked = answered(page, "catalog.updateView");
  await page.getByLabel("One answer from each person").check();
  await asked;
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog", { name: "Share “Workshop”" });
  const signedIn = sharing.getByLabel("Only for signed-in people");
  await expect(signedIn).toBeChecked();
  await expect(signedIn).toBeDisabled();
  await expect(sharing.getByRole("listitem")).toContainText(
    "Signed-in people only",
  );
  expect(await accessibilityViolations(page)).toEqual([]);
  await one.reload();
  await expect(
    one.getByText("This link is for people signed in to this instance."),
  ).toBeVisible();

  await page.goto(`/s/${token}`);
  await expect(page.getByText(/^You answer as Paula Places/)).toBeVisible();
  await page.getByLabel("Name").fill("Paula");
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText(thanks)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Submit another response" }),
  ).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByText(
      "You have already answered this form. It takes one answer from each person.",
    ),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await Promise.all([one, other].map((visitor) => visitor.context().close()));
});

test("a public form says what its answers must keep to, and sends no file too large", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Lena Limits");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const made = makingAs(page);
  const fields = [
    { name: "plate", fieldType: "text", config: { mask: "AA-###-AA" } },
    { name: "nick", fieldType: "text", config: { maxLength: 5 } },
    { name: "guests", fieldType: "number", config: { min: "1", max: "8" } },
    { name: "day", fieldType: "date", config: { min: "2027-01-02" } },
    { name: "papers", fieldType: "attachment", config: {} },
  ];
  for (const field of fields) {
    await made("catalog.addColumn", {
      tableId,
      label: field.name.replace(/^./, (letter) => letter.toUpperCase()),
      ...field,
    });
  }
  const view = await made("catalog.createView", {
    tableId,
    name: "Booking",
    viewType: "form",
  });
  await made("catalog.updateView", {
    viewId: view.id,
    patch: {
      form: {
        fields: fields.map(({ name }) => ({ column: name })),
        openUntil: new Date(Date.now() + 86_400_000).toISOString(),
      },
    },
  });
  const { token } = await made("catalog.createShare", { viewId: view.id });

  const anonymous = await browser.newContext(from("198.51.100.80"));
  const visitor = await anonymous.newPage();
  await visitor.goto(`/s/${token}`);
  await expect(
    visitor.getByText(/^This form takes answers until .+\.$/),
  ).toBeVisible();
  const nick = visitor.getByLabel("Nick");
  await expect(visitor.getByLabel("Plate")).toHaveAccessibleDescription(
    "Written like AB-123-CD",
  );
  await expect(nick).toHaveAccessibleDescription("5 characters at most");
  await expect(visitor.getByLabel("Guests")).toHaveAccessibleDescription(
    "From 1 to 8",
  );
  await expect(visitor.getByText("2 January 2027 or later")).toBeVisible();
  await nick.fill("Robin");
  await expect(visitor.getByText("5/5")).toBeVisible();
  await nick.fill("Robine");
  await expect(visitor.getByText("6/5")).toBeVisible();
  expect(await accessibilityViolations(visitor)).toEqual([]);

  // Refused here, before a byte of it leaves.
  const papers = visitor.getByRole("group", { name: "Papers" });
  await expect(papers).toHaveAccessibleDescription(
    "Each file weighs 20.0 MiB at most",
  );
  const sent: string[] = [];
  visitor.on("request", (request) => {
    if (request.url().includes("/attachments")) sent.push(request.url());
  });
  const chosen = papers.locator('input[type="file"]');
  await chosen.setInputFiles({
    name: "film.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
  });
  await expect(papers.getByRole("alert")).toHaveText(
    "“film.bin” is too large: a file weighs 20.0 MiB at most",
  );
  expect(sent).toEqual([]);
  await chosen.setInputFiles({
    name: "note.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("A note"),
  });
  await expect(papers.getByText("note.txt")).toBeVisible();
  expect(sent).toHaveLength(1);
  await anonymous.close();
});

// A link that names a site may be shown there in a frame (ADR 0067), and
// nowhere else: the browser itself refuses any other site.
test("a public form is embedded in the site its link names, and in no other", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Ines Embedder");
  await page.getByRole("button", { name: "New view" }).click();
  await page.getByRole("menuitem", { name: "Form" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog");
  // Not the address of a site: refused, and nothing is made.
  const sites = sharing.getByLabel("Sites that may embed it (optional)");
  await sites.fill("http://portal.example.org");
  await sharing.getByRole("button", { name: "Create a link" }).click();
  // Said in the dialog, above the button, not in a toast that covers it.
  await expect(sharing.getByRole("alert")).toContainText(
    "A site that embeds a link is an address starting with https://",
  );
  await sites.fill("https://portal.example.org");
  await sharing.getByRole("button", { name: "Create a link" }).click();
  await expect(
    sharing.getByRole("button", { name: "Copy the embed code" }),
  ).toBeVisible();
  await expect(sharing.getByRole("alert")).toHaveCount(0);
  const link = (await sharing.locator("code").first().textContent()) ?? "";
  expect(link).toMatch(/\/s\/[A-Za-z0-9_-]{32,64}$/);
  await expect(
    sharing.getByText("Embedded in https://portal.example.org"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");

  // Two sites that frame the link: pages of their own, at their own
  // addresses, answered here in place of servers that do not exist.
  const anonymous = await browser.newContext(from("198.51.100.63"));
  const host = `<!doctype html><title>Site</title><iframe src="${link}" title="Form" style="width: 900px; height: 700px"></iframe>`;
  for (const site of ["portal.example.org", "elsewhere.example.org"]) {
    await anonymous.route(`https://${site}/`, (route) =>
      route.fulfill({ contentType: "text/html", body: host }),
    );
  }
  const named = await anonymous.newPage();
  await named.goto("https://portal.example.org/");
  const framed = named.frameLocator("iframe");
  await framed.getByLabel("Name").fill("Framed answer");
  await framed.getByRole("button", { name: "Submit" }).click();
  await expect(
    framed.getByText("Thank you, your response was saved."),
  ).toBeVisible();

  const other = await anonymous.newPage();
  const elsewhere = frameTraffic(other);
  await other.goto("https://elsewhere.example.org/");
  await expect.poll(() => elsewhere.refused.length).toBeGreaterThan(0);
  await other.waitForLoadState("networkidle");
  expect(elsewhere.asked).toEqual([]);

  // The link is revoked from the view's own dialog, once that is
  // confirmed: the site that framed it shows a form no longer.
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  await sharing.getByRole("button", { name: "Revoke" }).click();
  const asking = page.getByRole("dialog", { name: "Revoke this link?" });
  expect(await accessibilityViolations(page)).toEqual([]);
  await asking.getByRole("button", { name: "Revoke", exact: true }).click();
  await expect(sharing.getByText("revoked", { exact: true })).toBeVisible();
  const revoked = frameTraffic(named);
  await named.reload();
  await expect.poll(() => revoked.refused.length).toBeGreaterThan(0);
  await named.waitForLoadState("networkidle");
  expect(revoked.asked).toEqual([]);
  await anonymous.close();
});

// The site pastes the code the dialog gives: the frame takes the form's
// height, and the site's page goes to what comes next in it (ADR 0303).
/** A form's or a dashboard's link in the page of a site, as it is pasted there. */
async function embedded(browser: Browser, address: string, code: string) {
  const anonymous = await browser.newContext({
    ...from(address),
    viewport: { width: 900, height: 700 },
  });
  const beside = '<div style="height: 1500px">The site</div>';
  const other =
    '<iframe id="other" title="Other" srcdoc="" style="border: 0; height: 150px"></iframe>';
  await anonymous.route("https://portal.example.org/*", (route) => {
    // The site's page scrolls, or a part of it does.
    const held = route.request().url().endsWith("/held");
    const style = held ? ' style="height: 100vh; overflow: auto"' : "";
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><title>Site</title><style>body { margin: 0 }</style><div${style}>${beside}${code}${beside}${other}</div>`,
    });
  });
  const visitor = await anonymous.newPage();
  const frame = visitor.locator("iframe").first();
  return {
    anonymous,
    visitor,
    frame,
    shown: frame.contentFrame(),
    height: async () => (await frame.boundingBox())?.height ?? 0,
  };
}

/** The code that a view's sharing dialog gives to paste in a site's page. */
async function codeToPaste(page: Page): Promise<string> {
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog");
  await sharing
    .getByLabel("Sites that may embed it (optional)")
    .fill("https://portal.example.org");
  await sharing.getByRole("button", { name: "Create a link" }).click();
  await expect(
    sharing.getByRole("button", { name: "Copy the embed code" }),
  ).toBeVisible();
  return (await sharing.locator("code").nth(1).textContent()) ?? "";
}

test("an embedded form takes its height, and what comes next in it is shown", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Hugo Height");
  const [table, tableId] = /^.*\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  const { id: viewId } = await makingAs(page)("catalog.createView", {
    tableId,
    name: "Draft 3",
    viewType: "form",
    config: {
      form: {
        title: "Join the workshop",
        fields: [
          {
            section: "terms",
            title: "The terms",
            text: Array.from({ length: 60 }, (_, n) => `Line ${n + 1}`).join(
              "\n",
            ),
          },
          { column: "name", required: true },
          { section: "more", title: "A last question", page: true },
          { column: "notes" },
        ],
      },
    },
  });
  await page.goto(`${table}/${viewId}`);
  const code = await codeToPaste(page);
  expect(code).toContain('title="Join the workshop"');

  const { anonymous, visitor, frame, shown, height } = await embedded(
    browser,
    "198.51.100.80",
    code,
  );
  for (const place of ["", "held"]) {
    await visitor.goto(`https://portal.example.org/${place}`);
    await frame.scrollIntoViewIfNeeded();
    await expect.poll(height).toBeGreaterThan(1300);
    const long = await height();
    // All of it is there: nothing scrolls inside the frame.
    expect(
      await shown
        .locator("html")
        .evaluate((html) => html.scrollHeight - html.clientHeight),
    ).toBe(0);
    await expect(
      shown.getByRole("heading", { name: "Join the workshop", level: 1 }),
    ).toBeVisible();
    // Another page that says a height is not heard, nor is another frame moved.
    await visitor.evaluate(async () => {
      window.postMessage({ height: 9000 }, "*");
      await new Promise((heard) => setTimeout(heard, 0));
    });
    expect(await height()).toBe(long);
    expect((await visitor.locator("#other").boundingBox())?.height).toBe(150);
    // Neither what its maker calls the view, nor the table.
    await expect(shown.getByText(/Draft 3|Samples/)).toHaveCount(0);

    const name = shown.getByLabel("Name");
    await name.fill("Ada");
    // The window is left, and comes back in front: the keyboard is where it
    // was, and the page where its reader had gone on to.
    const top = (by: number) =>
      visitor.evaluate((to) => {
        const page = document.querySelector("body > div");
        const moves =
          page && page.scrollHeight > page.clientHeight
            ? page
            : document.documentElement;
        moves.scrollTop += to;
        return moves.scrollTop;
      }, by);
    // (A browser that scrolls to it by itself takes a moment.)
    await visitor.waitForTimeout(300);
    const gone = await top(-600);
    await name.evaluate((field) => {
      window.dispatchEvent(new Event("blur"));
      field.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    await visitor.evaluate(() => new Promise((heard) => setTimeout(heard, 50)));
    expect(await top(0)).toBe(gone);
    // A finger is lifted before what it touched takes the keyboard.
    await shown.locator("form").evaluate((touched) => {
      touched.tabIndex = -1;
      for (const type of ["pointerdown", "pointerup"]) {
        touched.lastElementChild?.dispatchEvent(
          new PointerEvent(type, { bubbles: true }),
        );
      }
      touched.focus({ preventScroll: true });
    });
    await visitor.evaluate(() => new Promise((heard) => setTimeout(heard, 50)));
    expect(await top(0)).toBe(gone);

    // Pressed at the very edge of the window, a button stays under the pointer.
    const next = shown.getByRole("button", { name: "Next" });
    await top(((await next.boundingBox())?.y ?? 0) - 680);
    const { x = 0, y = 0 } = (await next.boundingBox()) ?? {};
    expect(Math.round(y)).toBe(680);
    await visitor.mouse.move(x + 10, y + 10);
    await visitor.mouse.down();
    await visitor.evaluate(
      () => new Promise((drawn) => requestAnimationFrame(drawn)),
    );
    await visitor.mouse.up();
    // Much shorter, it would have ended far above what the visitor was reading.
    await expect(
      shown.getByRole("heading", { name: "A last question" }),
    ).toBeInViewport();
    await shown.getByRole("button", { name: "Submit" }).click();
    await expect(
      shown.getByText("Thank you, your response was saved."),
    ).toBeInViewport();
    await expect.poll(height).toBeLessThan(long / 2);
  }
  await anonymous.close();
});

test("in a site's page, a calendar opens whole, and what replaces a form is in sight", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Hal Height");
  const [table, tableId] = /^.*\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  const make = makingAs(page);
  await make("catalog.addColumn", {
    tableId,
    name: "day",
    label: "Day",
    fieldType: "date",
  });
  const { id: viewId } = await make("catalog.createView", {
    tableId,
    name: "Visits",
    viewType: "form",
    config: { form: { fields: [{ column: "name" }, { column: "day" }] } },
  });
  await page.goto(`${table}/${viewId}`);
  const code = await codeToPaste(page);
  const { anonymous, visitor, frame, shown } = await embedded(
    browser,
    "198.51.100.81",
    code,
  );
  // A month of six weeks, on its last day: the keyboard is on the last line.
  await anonymous.clock.install({ time: new Date("2026-08-31T10:00:00Z") });
  await visitor.goto("https://portal.example.org/");
  await frame.scrollIntoViewIfNeeded();
  // Its button is at the foot of the window, and the month below it.
  const open = shown.getByRole("button", { name: /calendar/i });
  await expect(open).toBeVisible();
  const { y = 0 } = (await open.boundingBox()) ?? {};
  await visitor.evaluate((by) => window.scrollBy(0, by), y - 640);
  await open.click();
  const month = shown.getByRole("dialog");
  for (const part of [
    month.getByRole("button", { name: "Next" }).first(),
    month.getByText("1", { exact: true }).first(),
    month.getByText("31", { exact: true }).last(),
  ]) {
    await expect(part).toBeInViewport({ ratio: 1 });
  }
  await visitor.keyboard.press("Escape");
  await expect(month).toHaveCount(0);

  // A dashboard's link takes its height too; revoked while it is shown, it
  // says so in sight, far down as its reader was.
  const board = await make("dashboards.create", {
    baseId: /\/b\/([0-9a-f-]{36})/.exec(page.url())?.[1],
    name: "Shop",
  });
  for (const y of [0, 12]) {
    await make("dashboards.upsertWidget", {
      dashboardId: board.id,
      title: `Rows from ${y}`,
      kind: "metric",
      config: { tableId, column: "name", fn: "count_all" },
      x: 0,
      y,
      w: 4,
      h: 12,
    });
  }
  const { id: linkId, token } = await make("catalog.createDashboardShare", {
    dashboardId: board.id,
    embedOrigins: ["https://portal.example.org"],
  });
  await anonymous.close();
  const wall = await embedded(
    browser,
    "198.51.100.82",
    code.replace(/\/s\/[A-Za-z0-9_-]{32,64}/, `/s/d/${token}`),
  );
  await wall.anonymous.clock.install();
  await wall.visitor.goto("https://portal.example.org/");
  await wall.frame.scrollIntoViewIfNeeded();
  await expect.poll(wall.height).toBeGreaterThan(1400);
  await wall.shown
    .getByRole("heading", { name: "Rows from 12" })
    .scrollIntoViewIfNeeded();
  await make("catalog.revokeShare", { shareId: linkId });
  await wall.anonymous.clock.runFor(5 * 60_000 + 1_000);
  await expect(
    wall.shown.getByText(
      "This link does not exist, has expired, or was revoked.",
    ),
  ).toBeInViewport();
  expect(await wall.height()).toBe(600);
  await wall.anonymous.close();
});

// What a table sends out when its rows change: a webhook, here by email,
// which the journeys' mail catcher takes. Its test, a delivery, its log,
// and its deletion, which asks first: its log goes with it.
test("a table's webhook is tested, delivers a new row, and is deleted once confirmed", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Hook Maker");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
  await openBaseSettings(page, base);
  await page.getByRole("button", { name: "New webhook" }).click();
  await page
    .getByRole("textbox", { name: "Name", exact: true })
    .fill("Orders to the desk");
  await page.getByLabel("Channel").selectOption({ label: "Email" });
  const address = `e2e-hook-${uniqueStamp()}@example.com`;
  await page.getByLabel("Target").fill(address);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Add webhook" }).click();
  // Listed under the name its form gave its channel; a mail is not
  // signed, so no signing secret is shown for it.
  const hook = page.getByRole("listitem").filter({
    hasText: "Orders to the desk",
  });
  await expect(hook.getByText("Email", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Signing secret" }),
  ).toHaveCount(0);
  // On a phone its name has a line of its own, above its buttons.
  await page.setViewportSize({ width: 390, height: 844 });
  const named = hook.getByText("Orders to the desk", { exact: true });
  const tried = hook.getByRole("button", { name: "Send a test" });
  await expect
    .poll(async () => {
      const [name, button] = [
        await named.boundingBox(),
        await tried.boundingBox(),
      ];
      return name && button ? button.y >= name.y + name.height : null;
    })
    .toBe(true);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  expect(await accessibilityViolations(page)).toEqual([]);

  // Its test arrives, and says that the table has no row to tell of yet.
  await hook.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText(/^Test sent .* about no row/)).toBeVisible();
  const sent = await mailedMessage(address, "test");
  expect(sent.subject).toContain("Orders to the desk");
  // A row made in the table is delivered, and the log, left open, says
  // so by itself: a delivery is written a moment after its row, so a
  // log read once showed the test alone until it was opened again.
  await hook.getByRole("button", { name: "Delivery log" }).click();
  const log = page.getByRole("dialog", { name: "Delivery log" });
  await expect(log.getByRole("cell", { name: "Test" })).toBeVisible();
  const made = await page.request.post("/trpc/rows.insertMany", {
    data: { tableId, rows: [{ name: "An order" }] },
  });
  expect(made.ok(), await made.text()).toBe(true);
  await expect(log.getByRole("cell", { name: "Creation" })).toBeVisible();
  // A delivery is written before it is tried. One that waits for its
  // first attempt says so: it read "Retry scheduled (—)", as one that
  // failed and waits for the next does. Written here as the server
  // writes one, with no attempt queued, so that it stays.
  await inCluster(
    `insert into deliveries (webhook_id, event, status, attempts, next_attempt_at)
     select id, 'insert', 'pending', 0, now() + interval '1 day'
       from webhooks where table_id = $1`,
    [tableId],
  );
  await expect(
    log.getByRole("cell", { name: "Waiting to be sent" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(log.getByText(/Retry scheduled/)).toHaveCount(0);
  // Until when it waits: a day may pass between two tries.
  await expect(log.getByText(/^Next try: /)).toHaveCount(1);
  expect(await accessibilityViolations(page)).toEqual([]);
  await log.getByRole("button", { name: "Close" }).first().click();

  // What an outage had it give up is said on its line, seen apart in its log,
  // and sent again together.
  await inCluster(
    `insert into deliveries (webhook_id, event, status, attempts, error, payload, finished_at, created_at)
     select w.id, 'insert', 'failed', 8, 'HTTP 503',
            jsonb_build_object('id', gen_random_uuid(), 'event', 'insert', 'row', null),
            now(), now() - make_interval(days => days)
       from webhooks as w, unnest(array[1, 3]) as days where w.table_id = $1`,
    [tableId],
  );
  await page.reload();
  await hook
    .getByRole("button", {
      name: "2 deliveries failed: look, and send them again",
    })
    .click();
  await expect(log.getByLabel("Failed only")).toBeChecked();
  await expect(log.getByRole("cell", { name: /^Failed/ })).toHaveCount(2);
  await expect(log.getByRole("cell", { name: "Test" })).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await log
    .getByLabel("Failed deliveries to send again")
    .selectOption({ label: "Of the last 2 days (1)" });
  await log
    .getByRole("button", { name: "Send again the 1 that failed" })
    .click();
  await expect(page.getByText("1 delivery queued again")).toBeVisible();
  await expect(log.getByRole("cell", { name: /^Failed/ })).toHaveCount(1);
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await log.getByRole("button", { name: "Close" }).first().click();
  await expect(
    hook.getByRole("button", {
      name: "1 delivery failed: look, and send it again",
    }),
  ).toBeVisible();

  // Changed in its place: its log, and what signs its calls, stay.
  await hook.getByRole("button", { name: "Change", exact: true }).click();
  const form = hook.getByRole("form", { name: "Change the webhook" });
  await expect(form.getByLabel("Target")).toHaveValue(address);
  expect(await accessibilityViolations(page)).toEqual([]);
  const desk = `e2e-desk-${uniqueStamp()}@example.com`;
  await form.getByLabel("Target").fill("not an address");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("alert")).toBeVisible();
  await form.getByLabel("Target").fill(desk);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();
  await expect(hook.getByText(desk)).toBeVisible();
  // The table has a row now: its test tells of it.
  await hook.getByRole("button", { name: "Send a test" }).click();
  await expect(
    page.getByText(/^Test sent .* about the first row this webhook tells of/),
  ).toBeVisible();
  expect((await mailedMessage(desk, "test")).subject).toContain(
    "Orders to the desk",
  );

  // Deleting it asks first, and says what goes with it.
  await hook.getByRole("button", { name: "Delete", exact: true }).click();
  const asking = page.getByRole("dialog", {
    name: "Delete the webhook “Orders to the desk”?",
  });
  await expect(asking).toContainText("its delivery log goes with it");
  expect(await accessibilityViolations(page)).toEqual([]);
  await asking.getByRole("button", { name: "Cancel" }).click();
  await expect(hook).toBeVisible();
  await hook.getByRole("button", { name: "Delete", exact: true }).click();
  await asking.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(hook).toHaveCount(0);
  expect(blocked).toEqual([]);
});

// A webhook over HTTPS is found from its table, among those of every other,
// and its secret is shown in a field until it is said to be kept: another
// one is made from its form, once asked again.
test("a table leads to its webhooks, whose signing secret is copied, then made anew", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Secret Keeper");
  const [, baseId = "", first = ""] =
    /\/b\/([^/]+)\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  // Another table before it on the page, whose list pushes its own down.
  for (let more = 0; more < 6; more += 1) {
    const made = await page.request.post("/trpc/catalog.createTable", {
      data: {
        baseId,
        name: `Orders ${String(more)}`,
        columns: [{ name: "ref", label: "Ref", fieldType: "text" }],
      },
    });
    expect(made.ok(), await made.text()).toBe(true);
    if (more < 5) continue;
    const tableId = /"id":"([0-9a-f-]{36})"/.exec(await made.text())?.[1] ?? "";
    expect(tableId).not.toBe(first);
    await page.goto(`/b/${baseId}/t/${tableId}`);
  }
  await page.getByRole("button", { name: "Rules", exact: true }).click();
  await page.getByRole("menuitem", { name: "Webhooks" }).click();
  await page.waitForURL(/\/settings#webhooks-/);
  // Its own part, among those of every table.
  const own = page.locator(`[id="${new URL(page.url()).hash.slice(1)}"]`);
  await expect(own.getByRole("heading")).toHaveText("Orders 5");
  await expect(own.getByRole("heading")).toBeInViewport();
  // The keyboard goes on from there: the next button is this table's.
  await page.keyboard.press("Tab");
  await expect(own.getByRole("button", { name: "New webhook" })).toBeFocused();
  await page.keyboard.press("Enter");
  // What its address is to be is said under it, then what is wrong with one.
  const form = page.getByRole("form", { name: "New webhook" });
  const target = form.getByLabel("Target");
  await expect(target).toHaveAccessibleDescription(/^HTTPS only\. Example/);
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("catalog.createWebhook"))
      asked.push(request.url());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const wrong of [
    "http://1.1.1.1/orders",
    "https://desk:made-up@1.1.1.1/orders",
  ]) {
    await target.fill(wrong);
    await target.press("Enter");
    await expect(target).toHaveAccessibleDescription(
      /^Give a whole address that starts with https:\/\//,
    );
    await expect(target).toHaveAttribute("aria-invalid", "true");
    await expect(target).toBeFocused();
    await expect(form.getByRole("alert")).toHaveCount(1);
  }
  expect(await accessibilityViolations(page)).toEqual([]);
  expect(asked).toEqual([]);
  // What was said is of the channel it was given for, by the form or by the
  // server: another one is chosen, and nothing of it stays.
  const channel = form.getByLabel("Channel");
  const said = form.getByRole("alert");
  await channel.selectOption({ label: "Email" });
  await expect(said).toHaveCount(0);
  await expect(target).not.toHaveAttribute("aria-invalid");
  await channel.selectOption({ label: "HTTPS" });
  await target.fill("https://127.0.0.1/orders");
  await target.press("Enter");
  await expect(said).toHaveCount(1);
  await channel.selectOption({ label: "Email" });
  await expect(said).toHaveCount(0);
  await channel.selectOption({ label: "HTTPS" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await target.fill("https://1.1.1.1/orders");
  // Its calls carry as many headers as it is given; one the instance sets
  // itself is refused on its own line.
  const named = form.getByRole("textbox", { name: "HTTP header" });
  const valued = form.getByLabel("Header value");
  for (const [at, [name, value]] of [
    ["Authorization", "Bearer made-up"],
    ["Host", "orders.example.org"],
  ].entries()) {
    await form.getByRole("button", { name: "Add a header" }).click();
    await named.nth(at).fill(name ?? "");
    await valued.nth(at).fill(value ?? "");
  }
  expect(await accessibilityViolations(page)).toEqual([]);
  await form.getByRole("button", { name: "Add webhook" }).click();
  await expect(form.getByRole("alert")).toContainText(
    "The instance sets this header itself",
  );
  await expect(named.nth(1)).toBeFocused();
  await named.nth(1).fill("X-Tenant");
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 1280, height: 720 });
  await form.getByRole("button", { name: "Add webhook" }).click();

  const shown = page.getByRole("region", { name: "Signing secret" });
  const field = shown.getByLabel("Signing secret");
  await expect(field).toHaveValue(/^whsec_.{40,}$/);
  await expect(shown).toContainText("it will not be shown again");
  expect(await accessibilityViolations(page)).toEqual([]);
  const secret = await field.inputValue();
  await shown.getByRole("button", { name: "Done" }).click();
  await expect(shown).toHaveCount(0);

  const hook = page.getByRole("listitem").filter({
    hasText: "https://1.1.1.1/orders",
  });
  await hook.getByRole("button", { name: "Change", exact: true }).click();
  // Never read back: kept as they are, or typed again.
  const kept = hook.getByLabel("Keep the HTTP headers it has");
  await expect(kept).toBeChecked();
  await expect(hook.getByRole("button", { name: "Add a header" })).toBeHidden();
  await hook.getByRole("button", { name: "New secret" }).click();
  const asking = page.getByRole("dialog", {
    name: "Make a new secret for “https://1.1.1.1/orders”?",
  });
  // The one it has goes on signing for a day, unless somebody has read it.
  const former = asking.getByLabel("The secret it has");
  await expect(former).toHaveValue("24");
  await expect(asking).toContainText("none is refused meanwhile");
  await former.selectOption({ label: "Signs nothing more, at once" });
  await expect(asking).toContainText("For one that somebody else has read");
  await asking.getByRole("button", { name: "Cancel" }).click();
  await expect(shown).toHaveCount(0);
  await hook.getByRole("button", { name: "New secret" }).click();
  expect(await accessibilityViolations(page)).toEqual([]);
  await asking.getByRole("button", { name: "New secret" }).click();
  await expect(field).toHaveValue(/^whsec_.{40,}$/);
  expect(await field.inputValue()).not.toBe(secret);
  await expect(hook).toContainText("the signature of its former secret too");
  await hook.getByRole("button", { name: "Stop it now" }).click();
  await page
    .getByRole("dialog", { name: /^Stop the former secret of/ })
    .getByRole("button", { name: "Stop it now" })
    .click();
  await expect(hook).not.toContainText("its former secret");
  expect(await accessibilityViolations(page)).toEqual([]);
  expect(blocked).toEqual([]);
});

// A change proposed to a row (ADR 0237): whoever may comment and not edit
// says what a row should hold; nothing is written until someone who may
// edit the row accepts, and each is told of the other's step.
test("a commenter proposes a change to a row, and its owner accepts it", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Olive Owner");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const tablePath = new URL(page.url()).pathname;
  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
  const filled = await page.request.post("/trpc/rows.insert", {
    data: { tableId, values: { name: "Chair" } },
  });
  expect(filled.ok(), await filled.text()).toBe(true);
  const rowId = /"id":"([0-9a-f-]{36})"/.exec(await filled.text())?.[1] ?? "";
  const another = await page.request.post("/trpc/rows.insert", {
    data: { tableId, values: { name: "Stool" } },
  });
  expect(another.ok(), await another.text()).toBe(true);

  const own = await browser.newContext(from("198.51.100.67"));
  const guest = await own.newPage();
  const stamp = uniqueStamp();
  const guestEmail = `e2e-proposer-${stamp}@example.com`;
  await signUp(guest, {
    email: guestEmail,
    name: `Guest ${stamp}`,
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  await openBaseSettings(page, base);
  await page.getByLabel("Invite by email").fill(guestEmail);
  await page
    .locator("form", { has: page.getByLabel("Invite by email") })
    .getByRole("combobox", { name: "Role" })
    .selectOption({ label: "Commenter" });
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(page.getByText(/^Invitation (emailed|created)$/)).toBeVisible();
  await guest.goto("/");
  await guest
    .getByRole("region", { name: "Invitations" })
    .getByRole("button", { name: "Accept" })
    .click();
  await expect(guest.getByText("You joined Lab")).toBeVisible();

  // The keys that write do nothing in a grid its reader may only read:
  // nothing is sent, to be refused.
  const written: string[] = [];
  guest.on("request", (request) => {
    if (request.url().includes("rows.updateMany")) written.push(request.url());
  });
  await guest.goto(tablePath);
  await guest.getByRole("gridcell", { name: "Chair" }).click();
  for (const key of ["Shift+ArrowDown", "Delete", "Control+d", "Control+/"]) {
    await guest.keyboard.press(key);
  }
  // The help, asked last, says the keys before it were answered.
  const help = guest.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeFocused();
  await guest.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
  expect(written).toEqual([]);

  // The commenter opens the row and proposes: a form of the row's fields
  // as they are, which sent unchanged proposes nothing.
  await guest.goto(`${tablePath}?row=${rowId}`);
  const theirs = guest.getByLabel("Row details");
  await theirs.getByRole("tab", { name: "Proposals" }).click();
  await expect(theirs.getByText("No change proposed")).toBeVisible();
  await expect(
    theirs.getByRole("button", { name: "Propose a change", exact: true }),
  ).toBeVisible();
  // Who may not write a cell looks for a way in its menu, and in the
  // panel's actions: both offer the form, which the owner's do not.
  const form = guest.getByRole("dialog", { name: "Propose a change" });
  await guest
    .getByRole("gridcell", { name: "Chair" })
    .click({ button: "right" });
  await guest.getByRole("menuitem", { name: "Propose a change…" }).click();
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("Chair");
  await form.getByRole("button", { name: "Cancel" }).click();
  await expect(form).toBeHidden();
  await theirs.getByRole("tab", { name: "Comments" }).click();
  await theirs.getByRole("button", { name: "More actions" }).click();
  await guest.getByRole("menuitem", { name: "Propose a change…" }).click();
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("Chair");
  await form.getByRole("button", { name: "Propose", exact: true }).click();
  await expect(
    form.getByText("Change at least one field: this proposes nothing yet."),
  ).toBeVisible();
  await form.getByLabel("Name", { exact: true }).fill("Armchair");
  await form.getByLabel("Why (optional)").fill("The label says so.");
  expect(await accessibilityViolations(guest)).toEqual([]);
  await form.getByRole("button", { name: "Propose", exact: true }).click();
  await expect(form).toBeHidden();
  // Made from the panel's actions, it is shown waiting: the panel goes to
  // its proposals by itself.
  await expect(
    theirs.getByRole("tab", { name: "Proposals (1)" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(theirs.getByText("Waiting for an answer")).toBeVisible();
  // Theirs to take back, not to accept; and the row holds what it held.
  await expect(
    theirs.getByRole("button", { name: "Take it back" }),
  ).toBeVisible();
  await expect(theirs.getByRole("button", { name: "Accept" })).toHaveCount(0);
  await expect(guest.getByRole("grid")).toContainText("Chair");
  await expect(guest.getByRole("grid")).not.toContainText("Armchair");
  expect(await accessibilityViolations(guest)).toEqual([]);

  // In the owner's grid the row carries the mark of a change that waits,
  // and the table lists it: each opens the row on its proposals. Who was on
  // the table before them is shown as they come, not at its next word.
  await page.goto(tablePath);
  await expect(
    page
      .getByRole("group", { name: "People here" })
      .getByRole("button", { name: `Guest ${stamp}` }),
  ).toBeVisible({ timeout: 5_000 });
  // The cell they are on says so, to whoever hears it too.
  await expect(
    page.getByRole("gridcell", {
      name: `Name: Chair, Guest ${stamp} is on this cell`,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Expand row, 1 proposed change waiting",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Data" }).click();
  await page.getByRole("menuitem", { name: "Proposed changes" }).click();
  const waiting = page.getByRole("dialog", { name: "Proposed changes" });
  await expect(
    waiting.getByText(`Guest ${stamp} proposes: Name`),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await waiting.getByRole("button", { name: /^Chair/ }).click();
  await expect(waiting).toBeHidden();
  await expect(
    page.getByLabel("Row details").getByRole("tab", { name: "Proposals (1)" }),
  ).toHaveAttribute("aria-selected", "true");

  // Who writes the row is not offered to propose beside its cells.
  await page
    .getByLabel("Row details")
    .getByRole("button", { name: "More actions" })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Print the row" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Propose a change…" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The owner is told, and the notice opens the row on its proposals.
  await page.reload();
  await page
    .getByRole("button", { name: /^Notifications, \d+ unread$/ })
    .click();
  await page
    .getByRole("button", {
      name: new RegExp(`^Guest ${stamp} proposed a change to a row in Samples`),
    })
    // It names the row: another change proposed would say the same words.
    .filter({ hasText: "Chair" })
    .click();
  const panel = page.getByLabel("Row details");
  await expect(
    panel.getByRole("tab", { name: "Proposals (1)" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/[?&]on=proposals/);
  await expect(panel.getByText("The label says so.")).toBeVisible();
  // What the row holds now, struck, beside what is proposed.
  await expect(panel.getByText("Name: Chair → Armchair")).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  const accepted = page.waitForResponse(
    (response) =>
      response.url().includes("rows.acceptProposal") && response.ok(),
  );
  await panel.getByRole("button", { name: "Accept" }).click();
  await accepted;
  await expect(panel.getByText(/^Accepted by Olive Owner · /)).toBeVisible();
  await expect(page.getByRole("grid")).toContainText("Armchair");
  // Answered, it leaves the grid's mark and the table's list.
  await expect(
    page.getByRole("button", { name: /proposed change waiting/ }),
  ).toHaveCount(0);
  // Written as the owner's, and said to come from a proposal.
  await panel.getByRole("tab", { name: "History" }).click();
  await expect(
    panel.getByText(/a proposed change, accepted/).first(),
  ).toBeVisible();

  // The commenter's page follows, and their bell says how it was answered.
  await expect(theirs.getByText(/^Accepted by Olive Owner · /)).toBeVisible();
  await expect(guest.getByRole("grid")).toContainText("Armchair");
  await guest.reload();
  await guest
    .getByRole("button", { name: /^Notifications, \d+ unread$/ })
    .click();
  await expect(
    guest.getByRole("button", {
      name: /^Olive Owner accepted the change you proposed in Samples/,
    }),
  ).toBeVisible();

  // The base given another name has it on the pages already open.
  const baseId = base.slice("/b/".length);
  for (const name of ["Laboratory", "Lab"]) {
    const renamed = await page.request.post("/trpc/catalog.updateBase", {
      data: { baseId, name },
    });
    expect(renamed.ok(), await renamed.text()).toBe(true);
    await expect(
      guest.getByRole("main").getByText(name, { exact: true }),
    ).toBeVisible({ timeout: 5_000 });
  }

  // Read in one tab, a notice is read in the others; and the table taken
  // away, what an open page says of it goes, with no one loading it again.
  const elsewhere = await own.newPage();
  await elsewhere.goto("/");
  await expect(
    elsewhere.getByRole("button", { name: /^Notifications, \d+ unread$/ }),
  ).toBeVisible();
  await guest.getByRole("button", { name: "Mark all as read" }).click();
  await elsewhere
    .getByRole("button", { name: "Notifications", exact: true })
    .click();
  const notice = elsewhere.getByRole("button", {
    name: /^Olive Owner accepted the change you proposed in Samples/,
  });
  await expect(notice).toBeVisible();
  await openBaseSettings(page, base);
  await page.getByRole("button", { name: `Remove Guest ${stamp}` }).click();
  await page
    .getByRole("dialog", { name: `Remove Guest ${stamp} from Lab?` })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(notice).toHaveCount(0);
  await own.close();
});

test("a field added after a link was made waits to be shown on it", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Nora Newfield");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog");
  await sharing.getByRole("button", { name: "Create a link" }).click();
  const link = (await sharing.locator("code").first().textContent()) ?? "";
  expect(link).toMatch(/\/s\/[A-Za-z0-9_-]{32,64}$/);
  await expect(sharing.getByText("Created by Nora Newfield")).toBeVisible();
  await expect(sharing.getByRole("button", { name: /^Show them/ })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(sharing).toBeHidden();

  const added = await page.request.post("/trpc/catalog.addColumn", {
    data: {
      tableId,
      column: { name: "salary", label: "Salary", fieldType: "text" },
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const anonymous = await browser.newContext(from("198.51.100.68"));
  const visitor = await anonymous.newPage();
  await visitor.goto(link);
  const heading = (name: string) =>
    visitor.getByRole("columnheader", { name: new RegExp(name, "i") });
  await expect(heading("status")).toBeVisible();
  await expect(heading("salary")).toHaveCount(0);

  await page.reload();
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  await expect(
    sharing.getByText("Added to the table since, and not on this link: Salary"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await sharing.getByRole("button", { name: /^Show them/ }).click();
  await expect(sharing.getByRole("status")).toHaveText(
    "The link now shows them.",
  );
  await expect(sharing.getByRole("button", { name: /^Show them/ })).toHaveCount(
    0,
  );
  // The button that held the keyboard is gone: the dialog still hears it.
  await page.keyboard.press("Escape");
  await expect(sharing).toBeHidden();
  await visitor.reload();
  await expect(heading("salary")).toBeVisible();
  await anonymous.close();
});

// What a visitor typed and did not send is there when they come back: in
// their tab, or on their device when the form's maker says so (ADR 0256).
test("a public form keeps an answer begun, in the tab or on the device", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Draft Keeper");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const added = await page.request.post("/trpc/catalog.addColumn", {
    data: { tableId, name: "files", label: "Papers", fieldType: "attachment" },
  });
  expect(added.ok(), await added.text()).toBe(true);
  await page.getByRole("button", { name: "New view" }).click();
  await page.getByRole("menuitem", { name: "Form" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await expect(page.getByRole("group", { name: "Papers" })).toBeVisible();
  await page.getByRole("button", { name: "View actions" }).click();
  await page.getByRole("menuitem", { name: "Share view" }).click();
  const sharing = page.getByRole("dialog");
  await sharing.getByRole("button", { name: "Create a link" }).click();
  const link = (await sharing.locator("code").textContent()) ?? "";
  await page.keyboard.press("Escape");

  const anonymous = await browser.newContext(from("198.51.100.64"));
  const visitor = await anonymous.newPage();
  const name = visitor.getByLabel("Name", { exact: true });
  const back = visitor.getByText(/^What you answered on .+ is here again\./);
  const again = visitor.getByRole("button", { name: "Start over" });
  await visitor.goto(link);
  await expect(name).toBeVisible();
  await expect(again).toHaveCount(0);
  await name.fill("Ada");
  // The visitor is told as soon as there is something to keep, and to erase.
  await expect(
    visitor.getByText("Come back within 30 minutes to go on."),
  ).toBeVisible();
  await expect(again).toBeEnabled();
  await visitor.getByLabel("Status").selectOption("In progress");
  const chooser = visitor.waitForEvent("filechooser");
  await visitor.getByRole("button", { name: "Add a file" }).click();
  await (
    await chooser
  ).setFiles({
    name: "lease.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Signed"),
  });
  await expect(visitor.getByText("lease.txt")).toBeVisible();

  // Read again, the page has the answer back, and asks for its file, however
  // many times it is read.
  await visitor.reload();
  await expect(back).toContainText("Choose its files again");
  await visitor.reload();
  await expect(back).toContainText("Choose its files again");
  await expect(name).toHaveValue("Ada");
  await expect(visitor.getByLabel("Status")).toHaveValue("In progress");
  await expect(visitor.getByText("lease.txt")).toHaveCount(0);
  expect(await accessibilityViolations(visitor)).toEqual([]);
  // Another tab of the same browser is another person's: it opens empty.
  const second = await anonymous.newPage();
  await second.goto(link);
  await expect(second.getByLabel("Name", { exact: true })).toHaveValue("");
  await expect(second.getByText("is here again")).toHaveCount(0);

  // Erased on purpose, asked first; the keyboard is where one begins.
  await again.click();
  await visitor.getByRole("button", { name: "Cancel" }).click();
  await expect(name).toHaveValue("Ada");
  await again.click();
  await visitor.getByRole("button", { name: "Erase the answer" }).click();
  await expect(name).toHaveValue("");
  await expect(name).toBeFocused();
  await expect(back).toHaveCount(0);
  await visitor.reload();
  await expect(name).toHaveValue("");
  await expect(back).toHaveCount(0);

  // Kept on the device, once the form's maker says so: the visitor is told
  // before they type, and another tab has it.
  await page.getByLabel("Keep an answer begun on the visitor's device").check();
  await expect
    .poll(async () => {
      await visitor.reload();
      await name.waitFor();
      return visitor.getByText("Come back within 7 days to go on.").count();
    })
    .toBe(1);
  await expect(again).toBeDisabled();
  await name.fill("Grace");
  await expect(again).toBeEnabled();
  await visitor.close();
  await second.reload();
  const later = second.getByLabel("Name", { exact: true });
  await expect(later).toHaveValue("Grace");
  expect(await accessibilityViolations(second)).toEqual([]);

  // Sent, it is erased.
  await second.getByRole("button", { name: "Submit" }).click();
  await expect(
    second.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  await second.reload();
  await expect(later).toHaveValue("");
  await expect(second.getByText("is here again")).toHaveCount(0);

  // So it is when the form leads elsewhere once sent.
  await page.getByLabel("Redirect after submit").fill("https://example.org/");
  await page.getByLabel("Redirect after submit").blur();
  await second.route("https://example.org/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Elsewhere</h1>" }),
  );
  await expect
    .poll(async () => {
      await second.goto(link);
      await later.fill("Alan");
      await second.getByRole("button", { name: "Submit" }).click();
      await second
        .getByRole("heading", { name: "Elsewhere" })
        .or(second.getByText("Thank you, your response was saved."))
        .waitFor();
      return second.url();
    })
    .toBe("https://example.org/");
  await second.goto(link);
  await expect(later).toHaveValue("");
  await expect(second.getByText("is here again")).toHaveCount(0);

  // Nor does an answer begun outlive the form: it goes once it has closed.
  const kept = () =>
    second.evaluate(
      () =>
        [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter(
          (key) => key.startsWith("tableurdb_form_"),
        ).length,
    );
  await later.fill("Ida");
  await expect.poll(kept).toBe(1);
  const closed = await page.request.post("/trpc/catalog.updateView", {
    data: {
      viewId: /\/t\/[0-9a-f-]{36}\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
      patch: {
        form: { openUntil: new Date(Date.now() - 60_000).toISOString() },
      },
    },
  });
  expect(closed.ok(), await closed.text()).toBe(true);
  await second.reload();
  await expect(second.getByRole("status")).toContainText("It is closed.");
  await expect.poll(kept).toBe(0);
  await anonymous.close();
});

// What its maker changes while someone answers is met where they are, and
// what they answered is kept.
test("a public form goes on when a question is added or its password changes", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Mira Maker");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const send = makingAs(page);
  await send("catalog.addColumn", {
    tableId,
    name: "phone",
    label: "Phone",
    fieldType: "text",
  });
  const asking = (...fields: string[]) => ({
    form: { fields: fields.map((column) => ({ column, required: true })) },
  });
  const view = await send("catalog.createView", {
    tableId,
    name: "Visit",
    viewType: "form",
    config: asking("name"),
  });
  const link = await send("catalog.createShare", { viewId: view.id });
  const change = async (path: string, data: unknown) => {
    const answer = await page.request.post(`/trpc/${path}`, { data });
    expect(answer.ok(), await answer.text()).toBe(true);
  };

  const anonymous = await browser.newContext(from("198.51.100.68"));
  const visitor = await anonymous.newPage();
  const name = visitor.getByRole("textbox", { name: /^Name/ });
  const phone = visitor.getByRole("textbox", { name: /^Phone/ });
  const submit = visitor.getByRole("button", { name: "Submit" });
  await visitor.goto(`/s/${link.token}`);
  await name.fill("Ada");
  await change("catalog.updateView", {
    viewId: view.id,
    patch: asking("name", "phone"),
  });
  await submit.click();
  await expect(visitor.getByText("a question was added")).toBeVisible();
  await expect(visitor.getByText("A value is required: Phone")).toBeVisible();
  await expect(name).toHaveValue("Ada");
  await expect(phone).toBeFocused();
  await phone.fill("0102");
  await expect(visitor.getByText("a question was added")).toHaveCount(0);
  expect(await accessibilityViolations(visitor)).toEqual([]);

  await change("catalog.changeShare", {
    shareId: link.id,
    password: "a link password",
  });
  await submit.click();
  const asked = visitor.getByLabel("This link is password protected.");
  await asked.fill("a link password");
  await visitor.getByRole("button", { name: "Open", exact: true }).click();
  await expect(name).toHaveValue("Ada");
  await expect(phone).toHaveValue("0102");
  await submit.click();
  await expect(
    visitor.getByText("Thank you, your response was saved."),
  ).toBeVisible();
  await anonymous.close();
});

// A request is told its number, and a payment which row it is for.
test("a form's message and its redirect say which answer it was", async ({
  page,
  browser,
}) => {
  await signUpWithTable(page, "Request Desk");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const send = async (procedure: string, data: object) => {
    const answer = await page.request.post(`/trpc/${procedure}`, { data });
    expect(answer.ok(), await answer.text()).toBe(true);
    const { result } = (await answer.json()) as {
      result: { data: { id: string; token: string } };
    };
    return result.data;
  };
  await send("catalog.addColumn", {
    tableId,
    name: "no",
    label: "No.",
    fieldType: "autonumber",
  });
  const { id: viewId } = await send("catalog.createView", {
    tableId,
    name: "Requests",
    viewType: "form",
    config: { form: { fields: [{ column: "name" }] } },
  });
  const { token } = await send("catalog.createShare", { viewId });
  await page.goto(
    page.url().replace(/(\/t\/[0-9a-f-]{36}).*$/, `$1/${viewId}`),
  );

  // The names are listed under the two texts, and an answer chooses no site.
  const message = page.getByLabel("Message after submit");
  const redirect = page.getByLabel("Redirect after submit");
  await expect(message).toHaveAccessibleDescription(
    "The message and the address may hold what the answer brings: {{record_id}} {{no}} {{name}}",
  );
  await redirect.fill("https://{{name}}.example.org/");
  const saved = page.waitForResponse(/catalog\.updateView/);
  // On two lines, as it is read.
  await message.fill("Thank you {{name}}:\nyour request is no. {{no}}.");
  await redirect.focus();
  await saved;
  await expect(
    page.getByText(
      "Write the site's name itself: an answer fills only what follows it.",
    ),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await redirect.fill("");
  await redirect.blur();

  // Someone of the base is told the number of the row they added.
  const inside = page.locator("form").first();
  await inside.getByRole("textbox").first().fill("Ada");
  await inside.getByRole("button", { name: "Submit" }).click();
  await expect(
    page.getByText("Thank you Ada: your request is no. 1."),
  ).toHaveText("Thank you Ada:\nyour request is no. 1.", {
    useInnerText: true,
  });

  // So is a visitor, of theirs.
  const anonymous = await browser.newContext({ ignoreHTTPSErrors: true });
  const visitor = await anonymous.newPage();
  await visitor.goto(`/s/${token}`);
  const name = visitor.getByLabel("Name", { exact: true });
  await name.fill("Grace & Co");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(
    visitor.getByText("Thank you Grace & Co: your request is no. 2."),
  ).toBeVisible();
  expect(await accessibilityViolations(visitor)).toEqual([]);

  // Led elsewhere, that place is told which row it was.
  const led = page.waitForResponse(/catalog\.updateView/);
  await redirect.fill(
    "https://example.org/pay?request={{record_id}}&no={{no}}&who={{name}}",
  );
  await redirect.blur();
  await led;
  await visitor.route("https://example.org/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Payment</h1>" }),
  );
  await visitor.goto(`/s/${token}`);
  await name.fill("Alan & Co");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByRole("heading", { name: "Payment" })).toBeVisible();
  const asked = new URL(visitor.url()).searchParams;
  expect(asked.get("request")).toMatch(/^[0-9a-f-]{36}$/);
  expect(asked.get("no")).toBe("3");
  expect(asked.get("who")).toBe("Alan & Co");

  // Some are told something else, by what they answered (ADR 0293).
  const patched = () => answered(page, "catalog.updateView");
  let kept = patched();
  await page.getByRole("button", { name: "Add an ending" }).click();
  await kept;
  const ending = page.getByRole("group", { name: "Ending 1" });
  await expect(
    ending.getByText("Without a condition, it is never said."),
  ).toBeVisible();
  await ending.getByRole("button", { name: "Choose when it is said" }).click();
  await page.getByRole("button", { name: "Add a condition" }).click();
  await page.getByLabel("Operator").selectOption("contains");
  await page.getByLabel("Value", { exact: true }).fill("Bank");
  kept = patched();
  await page.keyboard.press("Escape");
  await kept;
  await expect(
    ending.getByRole("button", { name: "When Name contains Bank" }),
  ).toBeVisible();
  await ending
    .getByLabel("Message after submit")
    .fill("{{name}}, we will call you about no. {{no}}.");
  kept = patched();
  await ending.getByLabel("Redirect after submit").focus();
  await kept;
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Submit another response" }).click();
  await inside.getByRole("textbox").first().fill("Bank of Ada");
  await inside.getByRole("button", { name: "Submit" }).click();
  await expect(
    page.getByText("Bank of Ada, we will call you about no. 4."),
  ).toBeVisible();
  await visitor.goto(`/s/${token}`);
  await name.fill("Bank of Grace");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(
    visitor.getByText("Bank of Grace, we will call you about no. 5."),
  ).toBeVisible();
  await anonymous.close();
});

// Whoever sets a form tries it as its visitors see it: refused where they
// would be, told what they are told, and no row is added (ADR 0302).
test("a form is tried before it is sent, and nothing of it is kept", async ({
  page,
}) => {
  await signUpWithTable(page, "Tia Trial");
  const [table, tableId] = /^.*\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  const made = makingAs(page);
  await made("catalog.addColumn", {
    tableId,
    name: "host",
    label: "Host",
    fieldType: "user",
  });
  const { id: viewId } = await made("catalog.createView", {
    tableId,
    name: "Workshop",
    viewType: "form",
    config: {
      form: {
        title: "Workshop",
        fields: [{ column: "name", required: true }, { column: "host" }],
        redirectUrl: "https://example.org/pay?ref={{record_id}}&for={{name}}",
        allowAnother: false,
      },
    },
  });
  await made("catalog.createView", {
    tableId,
    name: "Other",
    viewType: "form",
    config: { form: { title: "Other form" } },
  });
  await page.goto(`${table}/${viewId}`);
  await expect(page.getByLabel("Form title")).toHaveValue("Workshop");
  await page.getByRole("button", { name: "Try this form" }).click();
  await expect(
    page.getByText(/no row is added and no automation runs/),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Workshop" })).toBeVisible();
  // Nobody of the base is shown to a visitor.
  await expect(page.getByRole("group", { name: "Host" })).toHaveCount(0);
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  const submit = page.getByRole("button", { name: "Submit" });
  await submit.click();
  await expect(page.getByText("“Name” is required")).toBeVisible();
  await name.fill("Ada");
  expect(await accessibilityViolations(page)).toEqual([]);

  // Set meanwhile, the form tried follows, and what was typed stays.
  const label = page.getByLabel("Submit button label");
  await label.fill("Join us");
  await label.blur();
  await page.getByRole("button", { name: "Join us" }).click();
  await expect(
    page.getByText(
      "Your visitor is now led to: https://example.org/pay?ref={{record_id}}&for=Ada",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("This was a trial: nothing was written."),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(name).toHaveValue("");
  await expect(name).toBeFocused();
  // Another form of the table is not tried for that, nor given this answer.
  await name.fill("Bea");
  await page.getByRole("link", { name: "Other", exact: true }).click();
  await expect(page.getByLabel("Form title")).toHaveValue("Other form");
  await expect(name).toHaveValue("");
  await page.getByRole("link", { name: "Workshop", exact: true }).click();
  await page.getByRole("button", { name: "Try this form" }).click();
  await expect(name).toHaveValue("");
  await page.getByRole("button", { name: "Stop trying" }).click();
  await expect(page.getByLabel("Form title")).toHaveValue("Workshop");
  const read = await page.request.get(
    `/trpc/rows.read?input=${encodeURIComponent(JSON.stringify({ tableId, limit: 100 }))}`,
  );
  expect(await read.text()).not.toContain("Ada");
});
