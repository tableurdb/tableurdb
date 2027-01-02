import { journeysDatabaseUrl } from "./database-url";
import {
  expect,
  test,
  type Browser,
  type Download,
  type Locator,
  type Page,
} from "./journey";
import { readFile } from "node:fs/promises";
import pg from "pg";
import {
  accessibilityViolations,
  answered,
  downloadedText,
  enableTotp,
  failReads,
  findAccount,
  fitsAPhone,
  holdReplies,
  loseReplies,
  loseWrites,
  mailedLink,
  mailedMessage,
  MAKE_ADMINISTRATOR,
  makingAs,
  openAdmin,
  openBaseSettings,
  proveItIsYou,
  readIn,
  SAVED_MEANWHILE,
  savedHere,
  signIn,
  signUp,
  signUpWithTable,
  uniqueStamp,
  watchFailures,
  watchPolicy,
} from "./setup";

const controlUrl = journeysDatabaseUrl();

/**
 * Another browser, at an address named here. The e2e server trusts the
 * loopback peer (`TABLEURDB_TRUSTED_PROXIES`), so this header is the
 * client address: someone else's sign-ins are not counted with those of
 * the journey's own page (`journey.ts`).
 */
const from = (address: string) => ({
  ignoreHTTPSErrors: true,
  extraHTTPHeaders: { "x-forwarded-for": address },
});

// Instance controls (ADR 0042) an administrator uses beside everyone's
// work: sessions, the sign-in trail, an account's tokens, the access
// export. Maintenance, which signs everyone out, has its own journey.
test("an administrator ends a session, reads the sign-ins, and exports access", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const blocked = watchPolicy(page);
  const failed = watchFailures(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    // Every journey's base is a "Lab", those of earlier runs included:
    // this one's has a name of its own, to be found among them.
    const ownBaseName = `Lab ${uniqueStamp()}`;
    const { email } = await signUpWithTable(page, "Admin Controls", {
      base: ownBaseName,
    });
    await control.query(MAKE_ADMINISTRATOR, [email]);

    // Someone else signs up in their own browser.
    const other = await browser.newContext(from("198.51.100.31"));
    const member = await other.newPage();
    const stamp = uniqueStamp();
    const memberEmail = `e2e-member-${stamp}@example.com`;
    await signUp(member, {
      email: memberEmail,
      name: `Member ${stamp}`,
      password: "correct-horse-battery",
    });

    // The first page lists what needs action, nothing when nothing does.
    await page.goto("/admin");
    expect(await accessibilityViolations(page)).toEqual([]);
    // Reads that fail say so: a count that could not be read is not zero,
    // and the page must not say that nothing needs attention. They go out
    // with the navigation's own reads, which are answered.
    const pressAndRead = await failReads(page, /^admin\./);
    await page.reload();
    const unread = page
      .getByRole("alert")
      .filter({ hasText: "could not be loaded" });
    await expect(unread.first()).toBeVisible();
    await expect(page.getByText("Nothing needs your attention.")).toHaveCount(
      0,
    );
    await pressAndRead(page.getByRole("button", { name: "Try again" }).first());
    await expect(
      page.getByText("Accounts active in the last 30 days"),
    ).toBeVisible();
    await expect(unread).toHaveCount(0);
    await openAdmin(page, "People", "Sessions");
    const row = page.getByRole("row", { name: new RegExp(memberEmail) });
    await expect(page.getByText(/^\d+ open sessions?$/)).toBeVisible();
    // A refresh that fails leaves the list on the screen.
    const isSessions = (url: URL) => url.pathname.includes("admin.sessions");
    await page.route(isSessions, (route) => route.abort());
    await row.getByRole("button", { name: "End" }).click();
    await expect(page.getByText("Session ended")).toBeVisible();
    await expect(row).toBeVisible();
    await expect(page.getByText(/could not be loaded/)).toHaveCount(0);
    await page.unroute(isSessions);
    await page.reload();
    await expect(
      page.getByRole("cell", { name: "You", exact: true }),
    ).toBeVisible();
    await expect(row).toBeHidden();
    await member.reload();
    await member.waitForURL(/\/login/);

    // Everything that reaches the instance without a session, in one list.
    await openAdmin(page, "Sharing", "Access without sign-in");
    await expect(
      page.getByText(/Everything that reaches the instance without someone/),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    // The list of sources says which setting holds the allowed hosts.
    await openAdmin(page, "Sources");
    await expect(
      page.getByText(/set by TABLEURDB_SOURCES_ALLOWED_HOSTS: /),
    ).toBeVisible();
    // Every base, and one base's own page: the administrator's, since
    // another journey's base must not leave under its feet.
    await openAdmin(page, "Bases");
    await page.getByLabel("Search bases").fill(ownBaseName);
    const ownRow = page.getByRole("row", { name: new RegExp(ownBaseName) });
    const ownBase = ownRow.getByRole("link").first();
    await expect(ownBase).toBeVisible();
    // The list says when each base was last used: this one when its
    // table was made, which is the newest event the trail holds of it.
    const used = await control.query<{ at: Date }>(
      "select max(e.occurred_at) as at from audit_events e join data_tables t on t.id = e.table_id join attributions r on r.scope = 'base' and r.scope_id = t.base_id join users u on u.id = r.user_id where u.email = $1",
      [email],
    );
    const lastUsed = new Intl.DateTimeFormat("en-GB").format(used.rows[0]?.at);
    await expect(ownRow.getByRole("cell").last()).toHaveText(lastUsed);
    expect(await accessibilityViolations(page)).toEqual([]);
    await ownBase.click();
    await page.waitForURL(/\/admin\/bases\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
    // Its page says it too, of the base and of each of its tables.
    await expect(page.getByText(`Last activity ${lastUsed}`)).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "Tables" })
        .getByRole("row", { name: /Samples/ })
        .getByRole("cell")
        .last(),
    ).toHaveText(lastUsed);
    expect(await accessibilityViolations(page)).toEqual([]);

    // From that page a role is given to someone, then taken away
    // (ROADMAP #69).
    await page.getByRole("button", { name: "Give a role to someone" }).click();
    await page.getByLabel("Find an account").fill(`Member ${stamp}`);
    await page.getByRole("option", { name: new RegExp(memberEmail) }).click();
    await page.getByLabel(`Role for Member ${stamp}`).selectOption("editor");
    await page.getByRole("button", { name: "Give the role" }).click();
    // The first change of this journey: Administration asks for the proof
    // (ADR 0073), once for the five minutes that follow. A wrong password
    // is said inside it, which stays open for another try.
    const proof = page.getByRole("dialog", { name: "Confirm it is you" });
    // The caret is in its field, and Enter answers it.
    await expect(proof.getByLabel("Password")).toBeFocused();
    await page.keyboard.type("not-the-password");
    await page.keyboard.press("Enter");
    await expect(proof.getByRole("alert")).toHaveText("Wrong password or code");
    await proveItIsYou(page);
    const given = page.getByRole("row", { name: new RegExp(memberEmail) });
    await expect(given.getByLabel(`Role for Member ${stamp}`)).toHaveValue(
      "editor",
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await given.getByRole("button", { name: `Remove Member ${stamp}` }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove" })
      .click();
    await expect(given).toBeHidden();

    // The base goes to the trash from its page, and comes back from the
    // list of deleted bases (ROADMAP #22).
    await page.getByRole("button", { name: "Move to the trash" }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Move to the trash" })
      .click();
    await page.waitForURL(/\/admin\/bases$/);
    const deleted = page
      .getByRole("region", { name: "Deleted bases" })
      .getByRole("listitem")
      .filter({ hasText: ownBaseName });
    await expect(deleted).toContainText("by Admin Controls");
    expect(await accessibilityViolations(page)).toEqual([]);
    const backFromTrash = answered(page, "admin.baseOverview.restore");
    await deleted.getByRole("button", { name: "Restore" }).click();
    await backFromTrash;
    await expect(deleted).toHaveCount(0);

    // And every webhook and automation, which act as their authors.
    await openAdmin(page, "Sharing", "Webhooks and automations");
    // The section, once its list has come: the page's title holds the word too.
    await expect(
      page.getByRole("heading", { name: "Webhooks", exact: true }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // The trail names who signed up, and who ended the session.
    await openAdmin(page, "Trails", "Sign-ins");
    const ended = page
      .getByRole("row", { name: new RegExp(`Member ${stamp}`) })
      .filter({ hasText: "Session ended" });
    await expect(ended).toContainText("Admin Controls");
    await expect(
      page
        .getByRole("row", { name: new RegExp(`Member ${stamp}`) })
        .filter({ hasText: "Sign-up" }),
    ).toBeVisible();

    // The trail's dates are typed part by part, each wide enough to
    // press whatever a language writes in an empty one: French's day is
    // "jj", half as wide as "dd".
    const french = await browser.newContext({
      ...from("198.51.100.30"),
      locale: "fr-FR",
      storageState: await page.context().storageState(),
    });
    const read = await french.newPage();
    await read.goto("/admin/trails/sign-ins");
    await read.getByRole("heading", { level: 1 }).waitFor();
    await expect(read.getByRole("spinbutton").first()).toBeVisible();
    expect(await accessibilityViolations(read)).toEqual([]);
    await french.close();

    // The list shows 50 accounts a page, and the e2e database keeps every
    // run's: the account is looked up.
    await openAdmin(page, "People", "Accounts");
    await findAccount(page, memberEmail);
    await page
      .getByRole("button", { name: `Actions for Member ${stamp}` })
      .click();
    await page
      .getByRole("menuitem", { name: "Revoke their API tokens" })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Revoke" })
      .click();
    // Out of sight, on the member's own scripts: told.
    await expect(
      page.getByText(`API tokens revoked for Member ${stamp}`),
    ).toBeVisible();

    // The account's page (ROADMAP #19), opened from its row, at an address
    // of its own. A name and an address corrected there: an address
    // another account has is refused, and the dialog keeps what was typed.
    const memberRow = page.getByRole("row", { name: new RegExp(memberEmail) });
    await memberRow.getByRole("link", { name: `Member ${stamp}` }).click();
    await page.waitForURL(/\/admin\/people\/accounts\/[0-9a-f-]{36}$/);
    await expect(
      page.getByRole("heading", { name: `Member ${stamp}` }),
    ).toBeVisible();
    await expect(page.getByText("Made here")).toBeVisible();
    await expect(page.getByText("With a password")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    // Acting as them asks why each time: a reason written, then
    // cancelled, is not offered again, to them or to anyone else.
    const actAs = page.getByRole("button", { name: "Act as this person" });
    const acting = page.getByRole("dialog", { name: `Act as Member ${stamp}` });
    await actAs.click();
    await acting.getByLabel("Reason").fill("A reason given up");
    await acting.getByRole("button", { name: "Cancel" }).click();
    await expect(acting).toBeHidden();
    await actAs.click();
    await expect(acting.getByLabel("Reason")).toHaveValue("");
    // What the administrator had read is forgotten: their bases were still
    // listed to whom they act as, and the other way round.
    const account = page.url();
    const bases = page.getByRole("navigation", { name: "Bases" });
    await page.evaluate(() => {
      document.body.dataset.stayed = "yes";
    });
    await acting.getByLabel("Reason").fill("They cannot find their base");
    await acting.getByRole("button", { name: "Act as this person" }).click();
    await expect(
      page.getByText(`You are acting as Member ${stamp} until`),
    ).toBeVisible();
    await expect(bases.getByRole("link", { name: "Lab" })).toHaveCount(0);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(bases.getByRole("link", { name: /^Lab/ })).toBeVisible();
    // The page was never loaded anew: it is not a reload that forgot.
    expect(await page.evaluate(() => document.body.dataset.stayed)).toBe("yes");
    await page.goto(account);

    // Their sign-in trail holds their events alone, until all are asked for.
    const trail = page.getByRole("link", { name: "Their whole sign-in trail" });
    await expect(trail).toBeVisible();
    // What the page reads after itself is drawn above the link, and moved it
    // from under the press.
    await expect(
      page.getByRole("main").locator("[aria-busy=true]"),
    ).toHaveCount(0);
    await trail.click();
    await expect(
      page.getByText(`Only the events of Member ${stamp}.`),
    ).toBeVisible();
    const others = page.getByRole("row", { name: /Admin Controls/ });
    await expect(
      page.getByRole("row", { name: new RegExp(`Member ${stamp}`) }).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "Show every account" }).click();
    await expect(page).not.toHaveURL(/user=/);
    await expect(others.first()).toBeVisible();
    await page.goto(account);
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const editing = page.getByRole("dialog", {
      name: `Edit Member ${stamp}'s account`,
    });
    await editing.getByLabel("Display name").fill(`Renamed ${stamp}`);
    await editing.getByLabel("Email").fill(email);
    await editing.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("This account already exists")).toBeVisible();
    await expect(editing).toBeVisible();
    const movedEmail = `e2e-moved-${stamp}@example.com`;
    await editing.getByLabel("Email").fill(movedEmail);
    await editing.getByRole("button", { name: "Save" }).click();
    await expect(editing).toBeHidden();
    await expect(
      page.getByRole("heading", { name: `Renamed ${stamp}` }),
    ).toBeVisible();
    await openAdmin(page, "People", "Accounts");
    await findAccount(page, movedEmail);
    await expect(
      page.getByRole("row", { name: new RegExp(movedEmail) }),
    ).toContainText(`Renamed ${stamp}`);
    // Their own name too, which the page shows at once.
    await findAccount(page, email);
    await page
      .getByRole("button", { name: "Actions for Admin Controls" })
      .click();
    await page.getByRole("menuitem", { name: "Edit name and email" }).click();
    const own = page.getByRole("dialog", {
      name: "Edit Admin Controls's account",
    });
    await own.getByLabel("Display name").fill(`Ada ${stamp}`);
    await own.getByRole("button", { name: "Save" }).click();
    await expect(own).toBeHidden();
    await expect(
      page.getByRole("button", { name: `Ada ${stamp}` }).first(),
    ).toBeVisible();
    await openAdmin(page, "Trails", "Sign-ins");
    await expect(
      page
        .getByRole("row", { name: new RegExp(`Renamed ${stamp}`) })
        .filter({ hasText: "Account changed" })
        .first(),
    ).toContainText(`Ada ${stamp}`);

    // Who has access is exported beside the security policy (ROADMAP #49).
    await openAdmin(page, "Security");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export who has access" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^tableurdb-access-.*\.csv$/);
    const csv = await downloadedText(file);
    expect(csv).toContain(movedEmail);
    expect(csv).toContain(email);

    await openAdmin(page, "Instance", "Support");
    // Operator notices need SMTP (ADR 0052): the journeys' server has it.
    await expect(
      page.getByRole("heading", { name: "Message accounts" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Set up email under Connections before you can send a notice.",
      ),
    ).toBeHidden();
    expect(await accessibilityViolations(page)).toEqual([]);

    // What the instance failed to deliver is in one list, a table's
    // webhook's beside a notification channel's (ADR 0125): filtered by
    // what sent it, and sent again from its first attempt.
    const { rows: owned } = await control.query<{
      user: string;
      table: string;
    }>(
      `select u.id as user, t.id as table from users u
         join attributions r on r.user_id = u.id and r.role = 'owner'
         join data_tables t on t.base_id = r.scope_id
        where u.email = $1 limit 1`,
      [email],
    );
    const hookName = `Orders out ${stamp}`;
    const channelName = `Ops room ${stamp}`;
    await control.query("begin");
    await control.query(
      `select set_config('tableurdb.user_id', $1, true),
              set_config('tableurdb.table_id', $2, true),
              set_config('tableurdb.source', 'web', true)`,
      [owned[0]?.user, owned[0]?.table],
    );
    // Its secret opens with no key: whatever is asked of it, nothing leaves.
    const { rows: hooks } = await control.query<{ id: string }>(
      `insert into webhooks (table_id, name, kind, target, events,
         secret_ciphertext, secret_nonce, active)
       values ($1, $2, 'http', 'https://hooks.example.org/orders',
         '["insert"]', '\\x00', '\\x00', false)
       returning id`,
      [owned[0]?.table, hookName],
    );
    await control.query("commit");
    const { rows: channels } = await control.query<{ id: string }>(
      `insert into instance_integrations (name, provider, enabled)
       values ($1, 'ntfy', false) returning id`,
      [channelName],
    );
    const { rows: gaveUp } = await control.query<{ id: string }>(
      `insert into deliveries (webhook_id, event, status, attempts, error, payload)
       values ($1, 'insert', 'failed', 4, 'HTTP 503', '{"id": "e2e"}')
       returning id`,
      [hooks[0]?.id],
    );
    await control.query(
      `insert into deliveries (integration_id, event_id, event, subject,
         status, attempts, error)
       values ($1, gen_random_uuid(), 'job.failed', 'job', 'failed', 4,
         'HTTP 502')`,
      [channels[0]?.id],
    );
    await page.reload();
    const deliveries = page
      .getByRole("table")
      .filter({ has: page.getByRole("columnheader", { name: "Sent to" }) });
    const hookRow = deliveries.getByRole("row").filter({ hasText: hookName });
    const channelRow = deliveries
      .getByRole("row")
      .filter({ hasText: channelName });
    await expect(hookRow).toContainText("HTTP 503");
    await expect(channelRow).toContainText("Notification channel (ntfy)");
    await page.getByLabel("Sent by").selectOption("integration");
    await expect(channelRow).toBeVisible();
    await expect(hookRow).toHaveCount(0);
    await page.getByLabel("Sent by").selectOption("webhook");
    await expect(hookRow).toBeVisible();
    await expect(channelRow).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    const attempts = async () => {
      const { rows } = await control.query<{ attempts: number }>(
        "select attempts from deliveries where id = $1",
        [gaveUp[0]?.id],
      );
      return rows[0]?.attempts;
    };
    // The proof given above still stands. A webhook turned off sends nothing
    // again, and the page says what to do first.
    await hookRow.getByRole("button", { name: "Try again" }).click();
    await expect(
      page.getByText("This webhook is turned off: turn it on"),
    ).toBeVisible();
    expect(await attempts()).toBe(4);
    await control.query("begin");
    await control.query(
      `select set_config('tableurdb.user_id', $1, true),
              set_config('tableurdb.table_id', $2, true),
              set_config('tableurdb.source', 'web', true)`,
      [owned[0]?.user, owned[0]?.table],
    );
    await control.query("update webhooks set active = true where id = $1", [
      hooks[0]?.id,
    ]);
    await control.query("commit");
    await hookRow.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText("Delivery queued again")).toBeVisible();
    // From its first attempt: the count starts again.
    await expect.poll(attempts).toBeLessThanOrEqual(1);
    await control.query("delete from instance_integrations where id = $1", [
      channels[0]?.id,
    ]);
    await control.query("begin");
    await control.query(
      `select set_config('tableurdb.user_id', $1, true),
              set_config('tableurdb.table_id', $2, true),
              set_config('tableurdb.source', 'web', true)`,
      [owned[0]?.user, owned[0]?.table],
    );
    await control.query("delete from webhooks where id = $1", [hooks[0]?.id]);
    await control.query("commit");

    // Which TableurDB runs (ADR 0048): the support bundle and Health say
    // it. This server runs from sources, so no commit or build time.
    const { version } = JSON.parse(
      await readFile(new URL("../../../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    const bundleDownload = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Download the support bundle" })
      .click();
    const bundle = JSON.parse(await downloadedText(await bundleDownload)) as {
      health: { build: { version: string; commit: string | null } };
    };
    expect(bundle.health.build).toMatchObject({ version, commit: null });
    // The journeys' relay is named in the server's environment: the page
    // shows where mail goes and offers no way to change it (ADR 0083).
    await openAdmin(page, "Connections");
    await expect(
      page.getByText("Set in the instance's environment").first(),
    ).toBeVisible();
    await expect(
      page
        .locator("dt", { hasText: /^Host$/ })
        .locator("xpath=following-sibling::dd[1]"),
    ).toHaveText("127.0.0.1");
    await expect(
      page.getByRole("button", { name: "Save and verify" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Send me a test email" }),
    ).toBeEnabled();
    // What an identity provider asks for is there before anything is
    // saved, and a test says what is wrong with the issuer.
    await expect(
      page.getByRole("textbox", { name: "Redirect URL" }),
    ).toHaveValue(/^https:\/\/.+\/auth\/oidc\/callback$/);
    await expect(page.getByRole("textbox", { name: "ACS URL" })).toHaveValue(
      /\/auth\/saml\/acs$/,
    );
    await expect(
      page.getByRole("textbox", { name: "Authorization callback URL" }),
    ).toHaveValue(/^https:\/\/.+\/auth\/github\/callback$/);
    await page.getByLabel("Issuer URL").fill("https://idp.invalid/realms/x");
    await page.getByRole("button", { name: "Test issuer" }).click();
    await expect(
      page.getByText(/^No identity provider answers at this address/),
    ).toBeVisible();
    // No syslog collector is named where this instance is installed: it
    // is set here. The machine itself is never one, and nothing is saved.
    await page.getByLabel("Host", { exact: true }).fill("127.0.0.1");
    await page.getByRole("button", { name: "Save syslog collector" }).click();
    await expect(
      page.getByText(/^This address is not allowed for a collector/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Remove the saved collector" }),
    ).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    // The issuer and the collector typed are not saved: leaving them is
    // asked, once for the two forms.
    await openAdmin(page, "Connections", "Notifications");
    await page
      .getByRole("dialog", { name: "Leave without saving?" })
      .getByRole("button", { name: "Leave", exact: true })
      .click();
    // A webhook and the trace collector both take headers: each label is
    // its own field's.
    await page
      .getByRole("combobox", { name: "Provider" })
      .selectOption({ label: "Webhook" });
    await expect(page.getByLabel("Headers", { exact: true })).toHaveCount(2);
    // Private networks are relaxed once their consequence is confirmed,
    // listed with whatever else the instance relaxed, and taken back there.
    const privateNetworks = page.getByRole("checkbox", {
      name: "Allow private networks",
    });
    await privateNetworks.click();
    const allow = page.getByRole("dialog", { name: "Allow private networks?" });
    await expect(
      allow.getByText(/Loopback and cloud metadata stay refused/),
    ).toBeVisible();
    await allow.getByRole("button", { name: "Allow private networks" }).click();
    await expect(privateNetworks).toBeChecked();
    await page
      .getByRole("link", { name: "Security › Relaxed requirements" })
      .click();
    const relaxed = page.getByRole("region", { name: "Relaxed requirements" });
    await expect(
      relaxed.getByRole("row", { name: /Channels may call a private network/ }),
    ).toContainText("The instance");
    expect(await accessibilityViolations(page)).toEqual([]);
    await relaxed.getByRole("button", { name: "Return to strict" }).click();
    await page
      .getByRole("dialog", { name: "Return to strict?" })
      .getByRole("button", { name: "Return to strict" })
      .click();
    await expect(
      page.getByText("Nothing is relaxed: every requirement is strict."),
    ).toBeVisible();
    // What the operator relaxes in the environment is listed there too, and
    // goes back where it was set: this server has nothing of the kind, so
    // its answer is the one changed.
    const operatorRead = "**/trpc/*admin.operatorSettings*";
    await page.route(operatorRead, async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text())
          .replace('"proxyPlaintext":false', '"proxyPlaintext":true')
          .replace(
            '"outboundProxy":null',
            '"outboundProxy":{"host":"proxy.example.org:3128","except":["*.corp.example"]}',
          ),
      });
    });
    await page.reload();
    const byOperator = relaxed.getByRole("row", {
      name: /Its proxy forwards without TLS/,
    });
    await expect(byOperator).toContainText("The operator, in the environment");
    await expect(relaxed.getByRole("button")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    // The proxy calls leave by is among what they fixed.
    await openAdmin(page, "Instance", "Settings");
    await expect(
      page.getByText("proxy.example.org:3128, except to *.corp.example"),
    ).toBeVisible();
    await page.unroute(operatorRead);
    await openAdmin(page, "Instance", "Health");
    await expect(
      page
        .locator("dt", { hasText: /^Version$/ })
        .locator("xpath=following-sibling::dd[1]"),
    ).toHaveText(`${version} · from sources`);
    // Alerts and backups (ROADMAP #17, #25): nothing is open, nothing
    // was reported, and a threshold is changed from there.
    await expect(page.getByText("No alert is open.")).toBeVisible();
    await expect(
      page.getByText(/No backup service runs beside this instance/),
    ).toBeVisible();
    const backupDelay = page.getByLabel("No backup has succeeded for");
    await expect(backupDelay).toHaveValue("36");
    await backupDelay.selectOption("24");
    await expect(backupDelay).toHaveValue("24");
    // Kept by the server: the page says the same once read again.
    await page.reload();
    await expect(backupDelay).toHaveValue("24");
    const restored = page.waitForResponse((response) =>
      response.url().includes("admin.updateSettings"),
    );
    await backupDelay.selectOption("36");
    await expect(backupDelay).toHaveValue("36");
    expect((await restored).status()).toBe(200);
    // What this administrator is told about is theirs to choose (#48):
    // spared a kind, the page says so once read again.
    const late = page.getByLabel("Backup late", { exact: true });
    await expect(late).toBeChecked();
    // A click, then the state it leads to: the box follows a frame later,
    // and the server takes the choice.
    const told = page.waitForResponse((response) =>
      response.url().includes("admin.alertChoices.set"),
    );
    await late.click();
    expect((await told).status()).toBe(200);
    await expect(late).not.toBeChecked();
    await page.reload();
    await expect(late).not.toBeChecked();
    await late.click();
    await expect(late).toBeChecked();
    // An account that locks is chosen with the person's other notices.
    await expect(
      page.getByRole("link", { name: "Open your preferences" }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    expect(await accessibilityViolations(page)).toEqual([]);

    // Every limit, where it is set, and what is used of it (ADR 0132): a
    // rate is refused past its bounds, kept within them, and put back.
    await openAdmin(page, "Instance", "Limits and usage");
    const reports = page.getByLabel("Failures pages report", { exact: true });
    await expect(reports).toHaveValue("30");
    await expect(page.getByText("Rows imported at once")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    // Each part of the page saves its own fields.
    const part = (title: string) =>
      page.locator("section").filter({
        has: page.getByRole("heading", { name: title, exact: true }),
      });
    const saveLimits = part("Requests a minute, per address").getByRole(
      "button",
      { name: "Save", exact: true },
    );
    await reports.fill("1");
    await saveLimits.click();
    await expect(
      page.getByText("Each limit takes a whole number within its bounds."),
    ).toBeVisible();
    await reports.fill("60");
    await saveLimits.click();
    await expect(savedHere(page)).toBeVisible();
    await page.reload();
    await expect(reports).toHaveValue("60");
    await reports.fill("30");
    // What another administrator set since the page opened stays.
    const asAnother = makingAs(page);
    await asAnother("admin.updateSettings", { limits: { "rate.share": 700 } });
    // Disabled while it saves too: the answer says it is done.
    const putBack = page.waitForResponse(
      (response) =>
        response.url().includes("admin.updateSettings") && response.ok(),
    );
    await saveLimits.click();
    await putBack;
    await page.reload();
    await expect(reports).toHaveValue("30");
    await expect(
      page.getByLabel("Public links, forms and feeds", { exact: true }),
    ).toHaveValue("700");
    await asAnother("admin.updateSettings", { limits: { "rate.share": null } });
    // The rows of a file too, while the environment fixes none: set, read
    // again, then emptied back to the shipped value.
    // Jobs, connections and an automation's pace are set here too.
    await expect(
      page.getByLabel("Jobs queued or running", { exact: true }),
    ).toHaveValue("5");
    await expect(
      page.getByLabel("Live connections", { exact: true }),
    ).toHaveValue("64");
    const exported = page.getByLabel("Rows exported at once", { exact: true });
    const saveFiles = part("Imports, exports, copies and files").getByRole(
      "button",
      { name: "Save", exact: true },
    );
    await expect(exported).toHaveValue("1000000");
    for (const [typed, kept] of [
      ["2500000", "2500000"],
      ["", "1000000"],
    ] as const) {
      await exported.fill(typed);
      const answered = page.waitForResponse(
        (response) =>
          response.url().includes("admin.updateSettings") && response.ok(),
      );
      await saveFiles.click();
      await answered;
      await page.reload();
      await expect(exported).toHaveValue(kept);
      await expect(reports).toHaveValue("30");
    }
    // A quota of storage (ADR 0136): none by default, set, then none again.
    const quota = page.getByLabel("Files a base holds", { exact: true });
    await expect(quota).toHaveValue("0");
    for (const typed of ["1024", "0"]) {
      await quota.fill(typed);
      const answered = page.waitForResponse(
        (response) =>
          response.url().includes("admin.updateSettings") && response.ok(),
      );
      await saveFiles.click();
      await answered;
      await page.reload();
      await expect(quota).toHaveValue(typed);
    }

    // Recent lines of this process (ADR 0087). Every kept line by default;
    // the setting just saved is an ordinary message of the process. The
    // choice survives leaving the page.
    await openAdmin(page, "Instance", "Logs");
    await expect(
      page.getByText(
        "They are kept in memory and disappear when the process stops.",
      ),
    ).toBeVisible();
    await expect(page.getByLabel("Show")).toHaveValue("info");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByLabel("Show").selectOption("error");
    await page.waitForURL(/level=error/);
    // Health drawn first: a page left before the next one shows stays
    // mounted, and reads the bare address it is sent back to as the
    // reader clearing the filter.
    await openAdmin(page, "Instance", "Health");
    await expect(
      page.locator("dt", { hasText: /^Version$/ }).first(),
    ).toBeVisible();
    await openAdmin(page, "Instance", "Logs");
    await expect(page.getByLabel("Show")).toHaveValue("error");
    await page.getByLabel("Show").selectOption("info");
    await expect(page.getByLabel("Show")).toHaveValue("info");
    // Back to the default, the choice is forgotten: leaving and coming
    // back does not put "error" back.
    await page.waitForURL((url) => !url.search.includes("level="));
    await openAdmin(page, "Instance", "Health");
    await expect(
      page.locator("dt", { hasText: /^Version$/ }).first(),
    ).toBeVisible();
    await openAdmin(page, "Instance", "Logs");
    await expect(page.getByLabel("Show")).toHaveValue("info");
    await expect(page).not.toHaveURL(/level=/);
    await expect(
      page.getByText("instance settings changed").first(),
    ).toBeVisible();
    await page.getByLabel("Search the lines").fill("settings changed");
    await expect(
      page.getByText("instance settings changed").first(),
    ).toBeVisible();
    await page.getByLabel("Search the lines").fill("zzzz-not-a-log-line");
    await expect(page.getByText("No line matches this search.")).toBeVisible();

    // Addresses keep the section, the page, and the list's filters
    // (ROADMAP #49); a section's own address opens its first page.
    await page.goto("/admin/people");
    await page.waitForURL(/\/admin\/people\/accounts$/);
    await page.goto("/admin/people/accounts?status=disabled&admin=no");
    await expect(page.getByLabel("Status")).toHaveValue("disabled");
    await expect(page.getByLabel("Administrator")).toHaveValue("no");
    // One rail (ADR 0190): every page one click from any other, and
    // "Find a setting" finds a page by a word it does not show.
    const rail = page.getByRole("navigation", { name: "Administration" });
    const people = rail.getByRole("group", { name: "People" });
    await expect(
      people.getByRole("link", { name: "Accounts" }),
    ).toHaveAttribute("aria-current", "page");
    await people.getByRole("link", { name: "Sessions" }).click();
    await expect(
      people.getByRole("link", { name: "Sessions" }),
    ).toHaveAttribute("aria-current", "page");
    // The rail is longer than this screen: its field keeps its height.
    const finder = await rail.getByLabel("Find a setting").boundingBox();
    expect(finder?.height).toBe(32);
    await rail.getByLabel("Find a setting").fill("TLS");
    await expect(
      rail
        .getByRole("group", { name: "Security" })
        .getByRole("link", { name: "Relaxed requirements" }),
    ).toBeVisible();
    await expect(people).toBeHidden();
    await rail.getByLabel("Find a setting").fill("");
    await expect(people).toBeVisible();
    // The webhooks' address until 0.22 still answers.
    await page.goto("/admin/sharing/access");
    await page.waitForURL(/\/admin\/sharing\/webhooks$/);
    await page.goBack();
    await page.goBack();
    await expect(page.getByLabel("Status")).toHaveValue("disabled");
    await page.getByLabel("Status").selectOption("active");
    await page.waitForURL(/status=active/);

    // Adding a person with a role on a base (ROADMAP #67, ADR 0057): the
    // base is found by name among the instance's, the first link is
    // mailed, and the person lands in the base once their password is set.
    // Longer than the dialog that gives it: cut there, never past its edge.
    const baseName = `Field and workshop reports of the northern region ${stamp}`;
    // A base's name is on the change trail: a write to it names its
    // author, here its owner, for the transaction that makes it.
    await control.query("begin");
    await control.query(
      "select set_config('tableurdb.user_id', (select id::text from users where email = $1), true)",
      [email],
    );
    await control.query(
      "update bases set name = $1 where id in (select r.scope_id from attributions r join users u on u.id = r.user_id where r.scope = 'base' and r.role = 'owner' and u.email = $2)",
      [baseName, email],
    );
    await control.query("commit");
    await page.getByRole("button", { name: "Add a person" }).click();
    const adding = page.getByRole("dialog", { name: "Add a person" });
    const newcomerEmail = `e2e-newcomer-${stamp}@example.com`;
    await adding.getByLabel("Display name").fill(`Newcomer ${stamp}`);
    await adding.getByLabel("Email").fill(newcomerEmail);
    await adding.getByRole("button", { name: "Add bases" }).click();
    await adding.getByLabel("Find a base").fill(baseName);
    await adding.getByRole("option", { name: baseName }).click();
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(
        await adding.evaluate(
          (dialog) =>
            [dialog, ...dialog.querySelectorAll("*")].filter(
              (part) =>
                /auto|scroll/.test(getComputedStyle(part).overflowX) &&
                part.scrollWidth > part.clientWidth + 1,
            ).length,
        ),
        `scrolled sideways at ${String(width)}`,
      ).toBe(0);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
    await adding.getByRole("button", { name: "Done" }).click();
    await adding
      .getByLabel(`Role on ${baseName}`, { exact: true })
      .selectOption({ label: "Editor" });
    expect(await accessibilityViolations(page)).toEqual([]);
    await adding.getByRole("button", { name: "Add", exact: true }).click();
    await expect(
      page.getByText(
        `Newcomer ${stamp} added. Their link went to ${newcomerEmail}`,
      ),
    ).toBeVisible();

    // A person made an administrator is administration given. The proof
    // is still fresh from the role above, so it is not asked again.
    await page.getByRole("button", { name: "Add a person" }).click();
    const secondEmail = `e2e-second-${stamp}@example.com`;
    await adding.getByLabel("Display name").fill(`Second ${stamp}`);
    await adding.getByLabel("Email").fill(secondEmail);
    await adding.getByLabel("Administrator of the instance").check();
    await adding.getByRole("button", { name: "Add", exact: true }).click();
    await expect(
      page.getByText(
        `Second ${stamp} added. Their link went to ${secondEmail}`,
      ),
    ).toBeVisible();

    // The support role (ADR 0054), given from an account's menu. The
    // proof was given a moment ago, so it is not asked again; the trail
    // says who gave the role, and to whom.
    await findAccount(page, newcomerEmail);
    await page
      .getByRole("button", { name: `Actions for Newcomer ${stamp}` })
      .click();
    await page.getByRole("menuitem", { name: "Give the support role" }).click();
    await page
      .getByRole("dialog", { name: `Give Newcomer ${stamp} the support role?` })
      .getByRole("button", { name: "Give the role" })
      .click();
    // The dialog closes once the role is given; it stays on a refusal.
    await expect(
      page.getByRole("dialog", {
        name: `Give Newcomer ${stamp} the support role?`,
      }),
    ).toBeHidden();
    await openAdmin(page, "Trails", "Sign-ins");
    await expect(
      page
        .getByRole("row", { name: new RegExp(`Newcomer ${stamp}`) })
        .filter({ hasText: "Given the support role" }),
    ).toContainText(`Ada ${stamp}`);
    await openAdmin(page, "People", "Accounts");

    // People from a file (ROADMAP #36): read and shown line by line
    // before anything is written. The line whose address has an account
    // says so; the two others are added, and their first link is mailed.
    await page.getByRole("button", { name: "Add from a file" }).click();
    const fromFile = page.getByRole("dialog", {
      name: "Add people from a file",
    });
    const filedEmail = `e2e-filed-a-${stamp}@example.com`;
    await fromFile.locator('input[type="file"]').setInputFiles({
      name: "people.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        [
          "email,name,bases",
          `${filedEmail},Filed ${stamp} A,${baseName}:viewer`,
          `e2e-filed-b-${stamp}@example.com,Filed ${stamp} B,`,
          `${newcomerEmail},Newcomer again,`,
        ].join("\n"),
      ),
    });
    await expect(
      fromFile.getByText("people.csv: 2 of 3 lines in order."),
    ).toBeVisible();
    await expect(
      fromFile.getByText("This address already has an account"),
    ).toBeVisible();
    await expect(fromFile.getByText(`${baseName}: Viewer`)).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await fromFile.getByRole("button", { name: "Add 2 people" }).click();
    await expect(
      page.getByText("2 people added. Their links are on their way by email."),
    ).toBeVisible();
    expect(await mailedLink(filedEmail, "reset")).toContain("/reset/");

    // Both ticked and disabled together, as each would be from its row.
    // The list shows every status, an earlier run's filed accounts among
    // them: these two are found by their own stamp.
    await page.getByLabel("Search accounts").fill(`Filed ${stamp}`);
    await expect(page.getByText("2 accounts", { exact: true })).toBeVisible();
    await page.getByLabel("Select every account of this page").check();
    await page.getByRole("button", { name: "Disable 2 accounts" }).click();
    // While the list is read again, nothing is ticked any more: the question
    // still says what was asked.
    const list = /admin\.users\b/;
    const reading = Promise.withResolvers<void>();
    await page.route(list, async (route) => {
      await reading.promise;
      await route.continue();
    });
    const asked = page.waitForRequest(list);
    const question = page.getByRole("dialog", { name: /^Disable/ });
    await question
      .getByRole("button", { name: "Disable", exact: true })
      .click();
    await asked;
    await expect(question).toHaveAccessibleName("Disable 2 accounts?");
    await expect(
      page.getByRole("button", { name: "Disable 2 accounts" }),
    ).toHaveCount(0);
    await expect(question).toHaveAccessibleName("Disable 2 accounts?");
    reading.resolve();
    await expect(question).toBeHidden();
    await page.unroute(list);
    // The list was on active accounts: they left it, and are among the
    // disabled, where nothing is left to tick.
    await page.getByLabel("Status").selectOption("disabled");
    await expect(page.getByText("2 accounts", { exact: true })).toBeVisible();
    // Said beside the name, whatever the list has room for.
    await expect(
      page
        .getByRole("row", { name: new RegExp(filedEmail) })
        .getByText("Disabled", { exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByLabel("Select every account of this page"),
    ).toBeDisabled();
    await page.getByLabel("Status").selectOption("active");
    await page.getByLabel("Search accounts").fill("");

    const theirs = await browser.newContext(from("198.51.100.34"));
    const newcomer = await theirs.newPage();
    await newcomer.goto(await mailedLink(newcomerEmail, "reset"));
    // Their first password: nothing is said of one they never had.
    await newcomer
      .getByLabel("Password", { exact: true })
      .fill("a-first-long-passphrase");
    await newcomer
      .getByLabel("Password, again")
      .fill("a-first-long-passphrase");
    await newcomer.getByRole("button", { name: "Set the password" }).click();
    await expect(newcomer.getByText("Your password is set")).toBeVisible();
    await signIn(newcomer, newcomerEmail, "a-first-long-passphrase");
    // Support now, they are asked for a second factor of their own before
    // anything else (ADR 0163): their base opens once they have one.
    await newcomer.waitForURL(/\/settings/);
    await expect(
      newcomer.getByText("Your organization asks for a second factor"),
    ).toBeVisible();
    await enableTotp(newcomer);
    await newcomer.goto("/");
    await expect(newcomer.getByText(baseName).first()).toBeVisible();
    // A page of Administration outside their part says so: none of its
    // buttons is drawn, and nothing it reads is asked of the server.
    const refused: string[] = [];
    newcomer.on("response", (response) => {
      if (response.status() >= 400) refused.push(response.url());
    });
    await newcomer.goto("/admin/security");
    await expect(
      newcomer.getByText("is not part of your role", { exact: false }),
    ).toBeVisible();
    await expect(
      newcomer.getByRole("button", { name: "Sign everyone else out" }),
    ).toHaveCount(0);
    expect(await accessibilityViolations(newcomer)).toEqual([]);
    expect(refused).toEqual([]);
    await theirs.close();

    // From their page, the administrator changes the role, takes it away,
    // and gives it again (ROADMAP #68).
    await openAdmin(page, "People", "Accounts");
    await findAccount(page, newcomerEmail);
    await page.getByRole("link", { name: `Newcomer ${stamp}` }).click();
    const roleOn = page.getByLabel(`Role on ${baseName}`, { exact: true });
    await expect(roleOn).toHaveValue("editor");
    const changed = answered(page, "admin.setBaseRole");
    await roleOn.selectOption("viewer");
    await changed;
    await expect(roleOn).toHaveValue("viewer");
    await page.getByRole("button", { name: `Remove from ${baseName}` }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(roleOn).toBeHidden();
    await page.getByRole("button", { name: "Give a role on a base" }).click();
    // Every base of the instance listed: a list long enough to scroll is
    // reached by keyboard through its search (axe's scrollable regions).
    await expect(page.getByLabel("Find a base")).toBeFocused();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByLabel("Find a base").fill(baseName);
    await page.getByRole("option", { name: baseName }).click();
    await page
      .getByLabel(`Role on ${baseName}`, { exact: true })
      .selectOption("commenter");
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Give the role" }).click();
    await expect(
      page.getByLabel(`Role on ${baseName}`, { exact: true }),
    ).toHaveValue("commenter");
    // Its end, set here as where it is given (ADR 0147).
    await page
      .getByRole("button", { name: `No end for the role on ${baseName}` })
      .click();
    const baseRoleEnd = page.getByRole("dialog", {
      name: `When does the role on ${baseName} end?`,
    });
    await baseRoleEnd.getByRole("spinbutton").first().focus();
    await page.keyboard.type("31122030");
    const baseRoleEndSaved = page.waitForResponse((response) =>
      response.url().includes("admin.setBaseRoleEnd"),
    );
    await baseRoleEnd
      .getByRole("button", { name: "Save", exact: true })
      .click();
    expect((await baseRoleEndSaved).ok()).toBe(true);
    await expect(
      page.getByRole("button", {
        name: `Until 31/12/2030 for the role on ${baseName}`,
      }),
    ).toBeVisible();

    // Groups made in Administration (ROADMAP #27): a group, its member,
    // and a role on the administrator's base, which has a name of its own
    // by now (as the member has: renamed above); then what the member may do there, and through what (#29).
    await openAdmin(page, "People", "Groups");
    await page.getByRole("button", { name: "New group" }).click();
    await page.getByLabel("Name", { exact: true }).fill(`Team ${stamp}`);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(
      page.getByRole("link", { name: new RegExp(`Team ${stamp}`) }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("link", { name: new RegExp(`Team ${stamp}`) }).click();
    await page.waitForURL(/\/admin\/people\/groups\/[0-9a-f-]{36}$/);
    const groupPage = new URL(page.url()).pathname;
    await page.getByRole("button", { name: "Add a member" }).click();
    await page.getByLabel("Find an account").fill(`Renamed ${stamp}`);
    const added = answered(page, "admin.groups.addMember");
    await page.getByRole("option", { name: new RegExp(movedEmail) }).click();
    await added;
    // The page reads the group again, lists the member and closes the
    // picker: the button below moves, and a click it moves under is lost.
    await expect(
      page.getByRole("button", { name: "Add a member" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Give a role on a base" }).click();
    await page.getByLabel("Find a base").fill(baseName);
    await expect(page.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    // Found, it is not given yet: the keyboard goes on to the role, which
    // is chosen, then given.
    const groupRole = page.getByLabel(`Role on ${baseName}`, { exact: true });
    await expect(groupRole).toBeFocused();
    await groupRole.selectOption("editor");
    const groupGiven = answered(page, "admin.groups.setBaseRole");
    await page.getByRole("button", { name: "Give the role" }).click();
    await groupGiven;
    expect(await accessibilityViolations(page)).toEqual([]);

    // The member's page says the role, and that the group gives it.
    await openAdmin(page, "People", "Accounts");
    await findAccount(page, movedEmail);
    await page
      .getByRole("row", { name: new RegExp(movedEmail) })
      .getByRole("link", { name: `Renamed ${stamp}` })
      .click();
    await page.waitForURL(/\/admin\/people\/accounts\/[0-9a-f-]{36}$/);
    await expect(
      page.getByText(`Editor, through the group Team ${stamp}`),
    ).toBeVisible();
    // Exact: the navigation has a "Pin" button of the base's name too, once
    // it has read the name given above.
    await page.getByRole("button", { name: baseName, exact: true }).click();
    await expect(page.getByText(`Group Team ${stamp}`).first()).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // An attribute of a person (ADR 0142): a ward, which the member holds,
    // set on their page; a rule below names it as the reader's own, until
    // it is removed. Each run adds its own: an attribute is the instance's.
    const memberPage = new URL(page.url()).pathname;
    const ward = `Ward ${stamp}`;
    await openAdmin(page, "People", "Attributes");
    await page.getByLabel("New attribute").fill(ward);
    await page.getByRole("button", { name: "Add the attribute" }).click();
    await expect(
      page
        .getByRole("listitem")
        .filter({ hasText: ward })
        .getByText("0 accounts hold a value"),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    // Another, which the identity provider says at each sign-in (ADR 0234):
    // the claim's name is asked with it, kept beside it, and changed there.
    const site = `Site ${stamp}`;
    const siteForm = page.locator("form", {
      has: page.getByLabel("New attribute"),
    });
    await page.getByLabel("New attribute").fill(site);
    await siteForm
      .getByLabel("Sent by the identity provider as")
      .selectOption({ label: "A claim at sign-in" });
    await page.getByRole("button", { name: "Add the attribute" }).click();
    await expect(
      page.getByText("Name the claim your identity provider sends"),
    ).toBeVisible();
    await page.getByLabel("Claim's name").fill("site");
    const siteMade = answered(page, "admin.attributes.create");
    await page.getByRole("button", { name: "Add the attribute" }).click();
    await siteMade;
    const siteClaim = page.getByLabel(`Claim sent at sign-in for ${site}`);
    await expect(siteClaim).toHaveValue("site");
    const keepClaim = page
      .getByRole("listitem")
      .filter({ hasText: site })
      .getByRole("button", { name: "Keep the claim" });
    await expect(keepClaim).toBeDisabled();
    // A name no provider sends is refused in words, where it is typed.
    await siteClaim.fill("site name");
    await keepClaim.click();
    await expect(siteClaim).toBeFocused();
    await expect(
      page.getByText("Name the claim your identity provider sends"),
    ).toBeVisible();
    await siteClaim.fill("https://example.org/claims/site");
    const claimKept = answered(page, "admin.attributes.update");
    await keepClaim.click();
    await claimKept;
    await expect(keepClaim).toBeDisabled();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.goto(memberPage);
    await page.getByLabel(ward, { exact: true }).fill("north");
    await page.getByRole("button", { name: "Save the attributes" }).click();
    await expect(savedHere(page)).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // The group on one table instead (ADR 0131): its role on the base
    // taken back, a role on Samples given in the base's settings, which
    // its rule narrows for every member, and its page says so.
    await page.goto(groupPage);
    await page.getByRole("button", { name: `Remove from ${baseName}` }).click();
    // It reaches everyone in the group: asked first, as for one person.
    const taking = page.getByRole("dialog", {
      name: `Remove Team ${stamp} from ${baseName}?`,
    });
    await expect(taking).toContainText("Its members lose at once the role");
    expect(await accessibilityViolations(page)).toEqual([]);
    const taken = answered(page, "admin.groups.setBaseRole");
    await taking.getByRole("button", { name: "Remove", exact: true }).click();
    await taken;
    await expect(taking).toBeHidden();
    const {
      rows: [adminBase],
    } = await control.query<{ id: string }>(
      "select r.scope_id as id from attributions r join users u on u.id = r.user_id where r.scope = 'base' and r.role = 'owner' and u.email = $1",
      [email],
    );
    await openBaseSettings(page, `/b/${adminBase?.id ?? ""}`);
    const giving = page.locator("form", {
      has: page.getByLabel("Give a group a role on Samples"),
    });
    await giving
      .getByLabel("Give a group a role on Samples")
      .selectOption({ label: `Team ${stamp} (1)` });
    await giving
      .getByLabel("Role of the group on Samples")
      .selectOption({ label: "Viewer" });
    await giving.getByRole("button", { name: "Add the group" }).click();
    await expect(
      page.getByLabel(`Role of the group Team ${stamp} on Samples`),
    ).toHaveValue("viewer");
    // Its member reaches the table by the group alone, and is told so.
    await expect(
      page
        .getByRole("listitem")
        .filter({ hasText: `Renamed ${stamp}` })
        .getByLabel("Role on Samples", { exact: true })
        .locator("option:checked"),
    ).toHaveText("A group's alone (Viewer)");
    const ruling = page.getByRole("region", { name: "Permissions on Samples" });
    await ruling
      .getByLabel("Whose permissions are set")
      .selectOption({ label: `Team ${stamp}` });
    await expect(
      ruling.getByText("These permissions bind each member of the group", {
        exact: false,
      }),
    ).toBeVisible();
    await ruling
      .getByLabel(`Rows the members of Team ${stamp} see`)
      .selectOption({ label: "Only the rows that match" });
    await ruling.getByRole("button", { name: "Add a condition" }).click();
    // Compared with each member's own ward, not a value typed here.
    await ruling
      .getByLabel("Compared with")
      .selectOption({ label: `The reader's ${ward}` });
    await expect(ruling.getByLabel("Value")).toHaveCount(0);
    await ruling
      .getByLabel(`What the members of Team ${stamp} may do with Notes`)
      .selectOption({ label: "Hidden" });
    expect(await accessibilityViolations(page)).toEqual([]);
    await ruling.getByRole("button", { name: "Save", exact: true }).click();
    await expect(savedHere(ruling)).toBeVisible();
    await page.goto(groupPage);
    await expect(page.getByText(`${baseName} › Samples`)).toBeVisible();
    await expect(page.getByText("Viewer, narrowed by its rules")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // The ward removed: the bases whose rules name it are said first, and
    // the rule says after that what it compares with is gone.
    await openAdmin(page, "People", "Attributes");
    await page
      .getByRole("button", { name: `Remove the attribute ${ward}` })
      .click();
    const removing = page.getByRole("dialog", {
      name: `Remove the attribute ${ward}?`,
    });
    await expect(removing).toContainText(
      `A rule of the base ${baseName} names it`,
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    const wardRemoved = answered(page, "admin.attributes.remove");
    await removing.getByRole("button", { name: "Remove", exact: true }).click();
    await wardRemoved;
    await openBaseSettings(page, `/b/${adminBase?.id ?? ""}`);
    await ruling
      .getByLabel("Whose permissions are set")
      .selectOption({ label: `Team ${stamp}` });
    await expect(
      ruling.getByLabel("Compared with").locator("option:checked"),
    ).toContainText("Removed attribute");
    expect(await accessibilityViolations(page)).toEqual([]);

    await other.close();
    expect(blocked).toEqual([]);
    // Each refusal was said to the person: none was left for the page to fail on.
    expect(failed).toEqual([]);
  } finally {
    await control.end();
  }
});

// A departure (ADR 0057 / 0051): Delete without disabling first. It alone
// owns a base, so the administrator names the colleague who takes it.
test("an administrator deletes a departed owner and names who takes the base", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  const failed = watchFailures(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email: adminEmail } = await signUpWithTable(page, "Erase Admin");
    await control.query(MAKE_ADMINISTRATOR, [adminEmail]);

    // The person who will leave alone owns the base they make.
    const theirs = await browser.newContext(from("198.51.100.32"));
    const leaving = await theirs.newPage();
    const stamp = uniqueStamp();
    const { email: leavingEmail } = await signUpWithTable(
      leaving,
      `Leaving ${stamp}`,
    );

    // The colleague who takes the base.
    const other = await browser.newContext(from("198.51.100.33"));
    const heir = await other.newPage();
    const heirEmail = `e2e-heir-${stamp}@example.com`;
    await signUp(heir, {
      email: heirEmail,
      name: `Heir ${stamp}`,
      password: "correct-horse-battery",
    });

    // What takes the keyboard is scrolled clear of what stays (WCAG
    // 2.4.11): on a long page, the navigation's last page, which stuck
    // below a laptop's screen; in Accounts, a column's sort, which went
    // under the actions kept at the table's end.
    const uncovered = (element: Element) => {
      const box = element.getBoundingClientRect();
      const x = Math.min(box.right - 2, window.innerWidth - 1);
      const y = Math.min(box.top + box.height / 2, window.innerHeight - 1);
      return element.contains(document.elementFromPoint(x, y));
    };
    await page.goto("/admin/security");
    const lastPage = page
      .getByRole("navigation", { name: "Administration" })
      .getByRole("link")
      .last();
    await lastPage.focus();
    await expect.poll(() => lastPage.evaluate(uncovered)).toBe(true);
    await page.goto("/admin/people/accounts");
    await findAccount(page, leavingEmail);
    const row = page.getByRole("row", { name: new RegExp(leavingEmail) });
    // Delete is offered without disabling first.
    const deleting = page.getByRole("menuitem", { name: "Delete" });
    const openMenu = () =>
      row.getByRole("button", { name: /^Actions for / }).click();
    await openMenu();
    await expect(deleting).toBeVisible();
    await page.keyboard.press("Escape");
    const lastSignIn = page.getByRole("button", { name: "Last sign-in" });
    await lastSignIn.focus();
    await expect.poll(() => lastSignIn.evaluate(uncovered)).toBe(true);
    await openMenu();
    await deleting.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("No one else owns these bases: Lab.");
    expect(await accessibilityViolations(page)).toEqual([]);

    // Nothing typed, then no new owner, then an address no account has:
    // each is refused and the dialog stays.
    const erase = dialog.getByRole("button", { name: "Delete", exact: true });
    // Each is said in the dialog, above its buttons.
    await erase.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "Type the account's email to confirm",
    );
    await dialog
      .getByLabel(`Type ${leavingEmail} to confirm`)
      .fill(leavingEmail);
    await erase.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      "Type the new owner's email",
    );
    await dialog
      .getByLabel("New owner's email")
      .fill(`e2e-nobody-${stamp}@example.com`);
    await erase.click();
    // What was typed is in order: before it goes, the administrator
    // proves it is them (ROADMAP #28), once for the minutes that follow.
    await expect(
      page.getByRole("dialog", { name: "Confirm it is you" }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await proveItIsYou(page);
    await expect(page.getByText("No account with this email")).toBeVisible();
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("New owner's email").fill(heirEmail);
    await erase.click();
    await expect(dialog).toBeHidden();
    await expect(row).toBeHidden();

    const gone = await control.query("select 1 from users where email = $1", [
      leavingEmail,
    ]);
    expect(gone.rowCount).toBe(0);
    const owners = await control.query(
      "select u.email from attributions r join users u on u.id = r.user_id join bases b on b.id = r.scope_id where r.scope = 'base' and r.role = 'owner' and b.name = 'Lab' and u.email in ($1, $2)",
      [heirEmail, leavingEmail],
    );
    expect(owners.rows).toEqual([{ email: heirEmail }]);

    // The trail says an administrator erased an account, not whose.
    await openAdmin(page, "Trails", "Sign-ins");
    await expect(
      page
        .getByRole("row", { name: /Account deleted/ })
        .filter({ hasText: "Erase Admin" })
        .first(),
    ).toContainText("By an administrator");

    await theirs.close();
    await other.close();
    expect(blocked).toEqual([]);
    // Three refusals, each said in the dialog: none thrown at the page.
    expect(failed).toEqual([]);
  } finally {
    await control.end();
  }
});

// The auditor (ADR 0071): a role an administrator gives, with the proof.
// Whoever has it reads every page of Administration, exports the trail,
// and changes nothing: the controls are off, and the server refuses.
test("an auditor reads every page of Administration and changes nothing", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email: adminEmail } = await signUpWithTable(page, "Audit Admin");
    await control.query(MAKE_ADMINISTRATOR, [adminEmail]);
    // A row of their own, for the trail to hold a creation.
    await page.getByRole("button", { name: "Add a row", exact: true }).click();
    await expect
      .poll(async () => {
        const made = await control.query<{ made: number }>(
          "select count(*)::int as made from audit_events e join users u on u.id = e.user_id where u.email = $1 and e.action = 'insert'",
          [adminEmail],
        );
        return made.rows[0]?.made ?? 0;
      })
      .toBeGreaterThan(0);

    // Who will audit, with a second factor of their own: Administration
    // asks one of whoever opens it.
    const theirs = await browser.newContext(from("198.51.100.35"));
    const auditor = await theirs.newPage();
    const stamp = uniqueStamp();
    const auditorEmail = `e2e-auditor-${stamp}@example.com`;
    await signUp(auditor, {
      email: auditorEmail,
      name: `Auditor ${stamp}`,
      password: "correct-horse-battery",
    });
    await enableTotp(auditor);
    await auditor.goto("/admin");
    await expect(
      auditor.getByText("This page is for instance administrators."),
    ).toBeVisible();

    await page.goto("/admin/people/accounts");
    await findAccount(page, auditorEmail);
    await page
      .getByRole("button", { name: `Actions for Auditor ${stamp}` })
      .click();
    await page.getByRole("menuitem", { name: "Give the auditor role" }).click();
    await page
      .getByRole("dialog", { name: `Give Auditor ${stamp} the auditor role?` })
      .getByRole("button", { name: "Give the role" })
      .click();
    await proveItIsYou(page);
    await expect(
      page.getByRole("dialog", {
        name: `Give Auditor ${stamp} the auditor role?`,
      }),
    ).toBeHidden();
    // Given for a while (ADR 0147): its end on the account's page, then
    // on the sign-in trail.
    await page.getByRole("link", { name: `Auditor ${stamp}` }).click();
    await page
      .getByRole("button", { name: "No end for the role Auditor" })
      .click();
    const auditorEnd = page.getByRole("dialog", {
      name: "When does the role Auditor end?",
    });
    await auditorEnd.getByRole("spinbutton").first().focus();
    await page.keyboard.type("31122030");
    expect(await accessibilityViolations(page)).toEqual([]);
    const auditorEndSaved = page.waitForResponse((response) =>
      response.url().includes("admin.setInstanceRoleEnd"),
    );
    await auditorEnd.getByRole("button", { name: "Save", exact: true }).click();
    expect((await auditorEndSaved).ok()).toBe(true);
    await expect(
      page.getByRole("button", {
        name: "Until 31/12/2030 for the role Auditor",
      }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // Every section is theirs to read, and the page says what they are.
    await auditor.goto("/admin");
    await expect(auditor.getByRole("note")).toContainText(
      "You read Administration as an auditor",
    );
    const auditorRail = auditor.getByRole("navigation", {
      name: "Administration",
    });
    for (const section of [
      "People",
      "Security",
      "Connections",
      "Sharing",
      "Trails",
      "Instance",
    ]) {
      await expect(
        auditorRail.getByRole("group", { name: section, exact: true }),
      ).toBeVisible();
    }
    for (const section of ["Sources", "Bases"]) {
      await expect(
        auditorRail.getByRole("link", { name: section, exact: true }),
      ).toBeVisible();
    }
    expect(await accessibilityViolations(auditor)).toEqual([]);

    // Accounts: searched and read; nobody to add, and no action to take.
    await openAdmin(auditor, "People", "Accounts");
    await findAccount(auditor, adminEmail);
    await expect(
      auditor.getByRole("button", { name: "Add a person" }),
    ).toBeHidden();
    await auditor
      .getByRole("button", { name: "Actions for Audit Admin" })
      .click();
    await expect(
      auditor.getByRole("menuitem", { name: "Disable" }),
    ).toBeDisabled();
    await auditor.keyboard.press("Escape");
    expect(await accessibilityViolations(auditor)).toEqual([]);

    // A page that changes things shows them, switched off.
    await openAdmin(auditor, "People", "Groups");
    await expect(
      auditor.getByRole("button", { name: "New group" }),
    ).toBeDisabled();
    await openAdmin(auditor, "Instance");
    await expect(auditor.getByLabel("Announcement")).toBeDisabled();
    expect(await accessibilityViolations(auditor)).toEqual([]);

    // The bases of the instance, found by name.
    await openAdmin(auditor, "Bases");
    await auditor.getByLabel("Search bases").fill("Lab");
    await expect(
      auditor.getByRole("link", { name: "Lab", exact: true }).first(),
    ).toBeVisible();

    // The trail says what a change touched in words a reader has met:
    // a row's creation lists the fields it was given, not the columns
    // every row has, whose author and date are the line's own.
    await openAdmin(auditor, "Trails");
    // By its exact name: the navigation names its menus "Actions for" a
    // base or a table, once the reader has one.
    const action = auditor.getByLabel("Action", { exact: true });
    await action.selectOption({ label: "Creation" });
    await expect(
      auditor.getByRole("cell", { name: "Creation" }).first(),
    ).toBeVisible();
    await expect(auditor.getByRole("table")).not.toContainText("tableurdb_");
    await action.selectOption({ label: "All" });

    // The trail is exported, and says who gave them the role.
    const download = auditor.waitForEvent("download");
    await auditor.getByRole("button", { name: "Export as CSV" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.csv$/);
    await openAdmin(auditor, "Trails", "Sign-ins");
    await expect(
      auditor
        .getByRole("row", { name: new RegExp(`Auditor ${stamp}`) })
        .filter({ hasText: "Given the auditor role" }),
    ).toContainText("Audit Admin");
    await expect(
      auditor
        .getByRole("row", { name: new RegExp(`Auditor ${stamp}`) })
        .filter({ hasText: "Auditor role given until a day" }),
    ).toContainText("Audit Admin");

    // More events than a file holds, of an instant no date parts: the page
    // and the file say where it ends, and the same button goes on.
    await control.query(
      `insert into auth_events (action, detail, occurred_at)
       select 'login_failure', $1, '2001-02-03T04:05:06Z'
         from generate_series(1, 10003)`,
      [`long-${stamp}`],
    );
    const span = new URL(auditor.url());
    span.searchParams.set("from", "2001-02-03T00:00:00.000Z");
    span.searchParams.set("to", "2001-02-04T00:00:00.000Z");
    await auditor.goto(span.href);
    const main = auditor.getByRole("main");
    const ofTrail = main.getByRole("status").filter({ hasText: /whole trail/ });
    const saved: Download[] = [];
    auditor.on("download", (file) => saved.push(file));
    // Pressed twice before it answers, it saves one file.
    await auditor.getByRole("button", { name: "Export as CSV" }).dblclick();
    const goOn = main.getByRole("button", { name: "Export what follows" });
    await expect(goOn).toBeFocused();
    await expect(ofTrail).toContainText("The file ends after 10,000 events");
    await expect(ofTrail).toContainText("it is not the whole trail");
    expect(saved).toHaveLength(1);
    const cut = (await downloadedText(saved[0] as Download)).split("\r\n");
    expect(cut).toHaveLength(10_002);
    expect(cut.at(-1)).toContain("the trail goes on");
    await fitsAPhone(auditor);
    await goOn.focus();
    await auditor.keyboard.press("Enter");
    await expect(ofTrail).toHaveText(
      "The last file holds what was left: the whole trail is exported.",
    );
    await expect(
      main.getByRole("button", { name: "Export as CSV" }),
    ).toBeFocused();
    expect(
      (await downloadedText(saved[1] as Download)).split("\r\n"),
    ).toHaveLength(4);

    // Asked past the page, the server answers the same: no.
    const refused = await auditor.evaluate(async () => {
      const answer = await fetch("/trpc/admin.updateSettings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ banner: "Not theirs to set" }),
      });
      return answer.status;
    });
    expect(refused).toBe(403);
    // And the recent lines say what was refused, and to which address.
    await openAdmin(auditor, "Instance", "Logs");
    await auditor.getByLabel("Search the lines").fill("updateSettings");
    await expect(
      auditor
        .getByRole("row")
        .filter({ hasText: "POST /trpc/admin.updateSettings" })
        .filter({ hasText: "403" })
        .first(),
    ).toContainText("198.51.100.35");

    await theirs.close();
    expect(blocked).toEqual([]);
  } finally {
    await control.query(
      "delete from auth_events where occurred_at = '2001-02-03T04:05:06Z'",
    );
    await control.end();
  }
});

// An account manager (ADR 0126): a part of Administration an administrator
// gives apart. It adds people and manages groups, on accounts that hold no
// role of Administration, and opens nothing else.
test("an account manager adds a person, and reaches nothing else", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email: adminEmail } = await signUpWithTable(page, "Delegate Admin");
    await control.query(MAKE_ADMINISTRATOR, [adminEmail]);
    const theirs = await browser.newContext(from("198.51.100.36"));
    const manager = await theirs.newPage();
    const stamp = uniqueStamp();
    const managerEmail = `e2e-manager-${stamp}@example.com`;
    await signUp(manager, {
      email: managerEmail,
      name: `Manager ${stamp}`,
      password: "correct-horse-battery",
    });
    await enableTotp(manager);
    await manager.goto("/admin");
    await expect(
      manager.getByText("This page is for instance administrators."),
    ).toBeVisible();

    await page.goto("/admin/people/accounts");
    await findAccount(page, managerEmail);
    await page
      .getByRole("button", { name: `Actions for Manager ${stamp}` })
      .click();
    await page
      .getByRole("menuitem", { name: "Give the account manager role" })
      .click();
    await page
      .getByRole("dialog", {
        name: `Give Manager ${stamp} the account manager role?`,
      })
      .getByRole("button", { name: "Give the role" })
      .click();
    await proveItIsYou(page);
    await expect(
      page.getByRole("dialog", {
        name: `Give Manager ${stamp} the account manager role?`,
      }),
    ).toBeHidden();

    // Its part and nothing else.
    await manager.goto("/admin");
    const sections = manager.getByRole("navigation", {
      name: "Administration",
    });
    await expect(
      sections.getByRole("group", { name: "People", exact: true }),
    ).toBeVisible();
    for (const other of ["Security", "Sources", "Bases", "Instance"]) {
      await expect(sections.getByText(other, { exact: true })).toHaveCount(0);
    }
    expect(await accessibilityViolations(manager)).toEqual([]);

    // A person added: never an administrator, never given a base.
    await openAdmin(manager, "People", "Accounts");
    await manager.getByRole("button", { name: "Add a person" }).click();
    const adding = manager.getByRole("dialog", { name: "Add a person" });
    await expect(
      adding.getByLabel("Administrator of the instance"),
    ).toBeHidden();
    await expect(
      adding.getByRole("button", { name: "Add bases" }),
    ).toBeHidden();
    const madeEmail = `e2e-made-${stamp}@example.com`;
    await adding.getByLabel("Display name").fill(`Made ${stamp}`);
    await adding.getByLabel("Email").fill(madeEmail);
    expect(await accessibilityViolations(manager)).toEqual([]);
    await adding.getByRole("button", { name: "Add", exact: true }).click();
    await proveItIsYou(manager);
    await expect(
      manager.getByText(`Made ${stamp} added. Their link went to ${madeEmail}`),
    ).toBeVisible();

    // An administrator's account is out of its reach, and says why.
    await findAccount(manager, adminEmail);
    await manager
      .getByRole("button", { name: "Actions for Delegate Admin" })
      .click();
    await expect(
      manager.getByRole("menuitem", { name: /^Disable/ }),
    ).toBeDisabled();
    await expect(
      manager.getByRole("menuitem", { name: /^Disable/ }),
    ).toContainText("Holds a role of Administration: administrators only");
    await manager.keyboard.press("Escape");

    // The groups are its own to make.
    await openAdmin(manager, "People", "Groups");
    await expect(
      manager.getByRole("button", { name: "New group" }),
    ).toBeEnabled();

    // Asked past the page, the server answers the same: no.
    const refused = await manager.evaluate(async () => {
      const answer = await fetch("/trpc/admin.updateSettings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ banner: "Not theirs to set" }),
      });
      return answer.status;
    });
    expect(refused).toBe(403);

    // The sign-in trail says who gave it.
    await openAdmin(page, "Trails", "Sign-ins");
    await expect(
      page
        .getByRole("row", { name: new RegExp(`Manager ${stamp}`) })
        .filter({ hasText: "Given the account manager role" }),
    ).toContainText("Delegate Admin");

    await theirs.close();
    expect(blocked).toEqual([]);
  } finally {
    await control.end();
  }
});

// An account a program acts as (ADR 0269): added with its bases, given its
// token on its page, and offered nothing of signing in.
test("an administrator adds a program, which writes with its token until it is disabled", async ({
  page,
  playwright,
  baseURL,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const stamp = uniqueStamp();
    const ownBase = `Works ${stamp}`;
    const name = `Nightly ${stamp}`;
    const { email } = await signUpWithTable(page, "Polly Program", {
      base: ownBase,
    });
    const [, baseId = "", tableId = ""] =
      /\/b\/([^/]+)\/t\/([0-9a-f-]+)/.exec(page.url()) ?? [];
    await control.query(MAKE_ADMINISTRATOR, [email]);

    await page.goto("/admin/people/accounts");
    await page.getByRole("button", { name: "Add a program" }).click();
    const adding = page.getByRole("dialog", { name: "Add a program" });
    const add = adding.getByRole("button", { name: "Add", exact: true });
    await add.click();
    await expect(adding.getByText("Give the program a name.")).toBeVisible();
    await adding.getByLabel("Name", { exact: true }).fill(name);
    await adding.getByRole("button", { name: "Add bases" }).click();
    await adding.getByLabel("Find a base").fill(ownBase);
    await adding.getByRole("option", { name: new RegExp(ownBase) }).click();
    await adding.getByRole("button", { name: "Done" }).click();
    // It owns no base: that role is not offered.
    const role = adding.getByLabel(`Role on ${ownBase}`);
    await expect(role.getByRole("option", { name: "Owner" })).toHaveCount(0);
    await role.selectOption("editor");
    expect(await accessibilityViolations(page)).toEqual([]);
    await add.click();
    await proveItIsYou(page);

    // Its page opens, on what it lacks first: a token, shown once.
    await page.waitForURL(/\/admin\/people\/accounts\/[0-9a-f-]{36}$/);
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await expect(
      page.getByText("Nobody: a program acts with its API tokens"),
    ).toBeVisible();
    await expect(
      page.getByText(
        "No API token: the program does nothing until it has one.",
      ),
    ).toBeVisible();
    for (const act of ["Act as this person", "Send the first link"]) {
      await expect(page.getByRole("button", { name: act })).toHaveCount(0);
    }
    for (const part of ["Sessions", "Roles of Administration"]) {
      await expect(page.getByRole("heading", { name: part })).toHaveCount(0);
    }
    await page.getByLabel("Token name").fill("Loader");
    await page.getByLabel("Read only").uncheck();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const token = (await page.getByText(/^tdb_/).textContent()) ?? "";
    await expect(
      page.getByRole("button", { name: "Revoke Loader" }),
    ).toBeVisible();

    const program = await playwright.request.newContext({
      ...(baseURL ? { baseURL } : {}),
      extraHTTPHeaders: { authorization: `Bearer ${token}` },
    });
    const write = async (row: string) => {
      const answer = await program.post(`/api/v1/tables/${tableId}/records`, {
        data: { records: [{ fields: { name: row } }] },
      });
      return answer.status();
    };
    try {
      expect(await write("Loaded at night")).toBe(200);

      // Its menu holds what there is to do on it, and no way of signing in.
      await page.getByRole("button", { name: "More actions" }).click();
      await expect(page.getByRole("menuitem")).toHaveText([
        "Edit the name",
        "Disable",
        "Revoke its API tokens",
        "Hand over what it owns…",
        "Delete account…",
      ]);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Disable", exact: true }).click();
      const disabling = page.getByRole("dialog", {
        name: `Disable ${name}'s account?`,
      });
      await expect(
        disabling.getByText("Its API tokens stop working at once"),
      ).toBeVisible();
      await disabling
        .getByRole("button", { name: "Disable", exact: true })
        .click();
      await expect(disabling).toBeHidden();
      expect(await write("Loaded too late")).toBe(401);
      await expect(page.getByLabel("Token name")).toHaveCount(0);
      await page.getByRole("button", { name: "Enable", exact: true }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Enable", exact: true })
        .click();
      await expect(page.getByLabel("Token name")).toBeVisible();
      expect(await write("Loaded again")).toBe(200);
    } finally {
      await program.dispose();
    }

    // The list tells it from the people, and its base's owner sees what it is.
    await page.goto("/admin/people/accounts?origin=program");
    const line = page.getByRole("row", { name: new RegExp(name) });
    await expect(line.getByText("Program", { exact: true })).toBeVisible();
    await expect(page.getByRole("row", { name: /Polly Program/ })).toHaveCount(
      0,
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await openBaseSettings(page, `/b/${baseId}`);
    const given = page.getByLabel(`Role for ${name}`);
    await expect(given).toHaveValue("editor");
    await expect(given.getByRole("option", { name: "Owner" })).toHaveCount(0);
    await expect(page.getByText("Program", { exact: true })).toBeVisible();
    expect(blocked).toEqual([]);
  } finally {
    await control.end();
  }
});

// An administrator's way into a base (ADR 0074): Administration shows what
// a base is made of, never its rows. To read them, an administrator opens
// the base for an hour and says why; they read and change nothing, and the
// base's owner is told at once, in the app and by email.
test("an administrator opens a base to read it, and its owner is told why", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    // Someone's base, made in their own browser.
    const theirs = await browser.newContext(from("198.51.100.36"));
    const owner = await theirs.newPage();
    const { email: ownerEmail } = await signUpWithTable(owner, "Opened Owner");
    await owner.getByRole("button", { name: "Add a row", exact: true }).click();
    const baseId = (
      await control.query<{ id: string }>(
        "select r.scope_id as id from attributions r join users u on u.id = r.user_id where u.email = $1 and r.scope = 'base' and r.role = 'owner'",
        [ownerEmail],
      )
    ).rows[0]?.id;
    expect(baseId).toBeTruthy();

    const { email } = await signUpWithTable(page, "Opening Admin");
    await control.query(MAKE_ADMINISTRATOR, [email]);

    // Not a member: the base's address answers that there is no such base.
    await page.goto(`/admin/bases/${String(baseId)}`);
    const reading = page.getByRole("region", { name: "Reading the base" });
    await expect(
      reading.getByText(/Administration shows what a base is made of/),
    ).toBeVisible();
    await reading
      .getByRole("button", { name: "Open it to read, for an hour" })
      .click();
    const asking = page.getByRole("dialog", {
      name: "Open this base to read it?",
    });
    await asking.getByLabel("Reason").fill("An invoice blocks the closing.");
    expect(await accessibilityViolations(page)).toEqual([]);
    await asking.getByRole("button", { name: "Open for an hour" }).click();
    // A change made in Administration asks for the proof (ADR 0073), then
    // goes out as it was asked.
    await proveItIsYou(page);
    await expect(
      page.getByText("The base is open to you for an hour"),
    ).toBeVisible();
    await expect(reading.getByText(/reads it until/)).toBeVisible();
    await expect(
      reading.getByText("An invoice blocks the closing."),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // They read the table, and nothing in it can be changed.
    await reading.getByRole("link", { name: "Go to the base" }).click();
    await page.getByRole("link", { name: "Samples" }).first().click();
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Add a row", exact: true }),
    ).toHaveCount(0);

    // The owner is told in the app, with the reason, and by email.
    await owner.reload();
    await owner
      .getByRole("button", { name: /^Notifications, \d+ unread$/ })
      .click();
    // Their connection drops as they open it: what it is about opens all
    // the same, and the mark it could not send is said, not lost.
    const marksThrough = await loseWrites(owner, /^notifications\.markRead$/);
    await owner
      .getByRole("button", {
        name: /^Opening Admin, an administrator, opened Lab to read it until .*An invoice blocks the closing\./,
      })
      .click();
    // It opens the base's members, where the opening is written too.
    await owner.waitForURL(new RegExp(`/b/${String(baseId)}/settings$`));
    await expect(
      owner.getByText(
        "The server could not be reached. Check your connection, then try again.",
      ),
    ).toBeVisible();
    await marksThrough();
    await expect(
      owner
        .getByRole("status")
        .filter({ hasText: "is not a member and can read this base until" }),
    ).toContainText("An invoice blocks the closing.");
    expect(await accessibilityViolations(owner)).toEqual([]);
    const mail = await mailedMessage(ownerEmail, "an administrator opened");
    expect(mail.text).toContain("An invoice blocks the closing.");
    expect(mail.text).toContain("Opening Admin");

    // Closed by hand: the base is closed to the administrator again.
    await page.goto(`/admin/bases/${String(baseId)}`);
    const closed = answered(page, "admin.baseOverview.close");
    await reading.getByRole("button", { name: "Close it now" }).click();
    await closed;
    await expect(reading.getByText(/reads it until/)).toHaveCount(0);
    await owner.reload();
    await expect(
      owner
        .getByRole("status")
        .filter({ hasText: "is not a member and can read this base until" }),
    ).toHaveCount(0);

    // A role the administrator gives someone on that base is told to its
    // owner too (ROADMAP #91): who received which role, and from whom.
    const guestStamp = uniqueStamp();
    const guestEmail = `e2e-guest-${guestStamp}@example.com`;
    await control.query(
      "insert into users (email, display_name) values ($1, $2)",
      [guestEmail, `Guest ${guestStamp}`],
    );
    await page.getByRole("button", { name: "Give a role to someone" }).click();
    await page.getByLabel("Find an account").fill(`Guest ${guestStamp}`);
    await page.getByRole("option", { name: new RegExp(guestEmail) }).click();
    const guestGiven = answered(page, "admin.setBaseRole");
    await page.getByRole("button", { name: "Give the role" }).click();
    await guestGiven;
    await owner.reload();
    await owner
      .getByRole("button", { name: /^Notifications, \d+ unread$/ })
      .click();
    await expect(
      owner.getByRole("button", {
        name: new RegExp(
          `^Opening Admin, an administrator, gave Guest ${guestStamp} a role on Lab \\(Viewer\\)`,
        ),
      }),
    ).toBeVisible();
    expect(await accessibilityViolations(owner)).toEqual([]);

    await theirs.close();
    expect(blocked).toEqual([]);
  } finally {
    await control.end();
  }
});

// Handing a leaving person's work over (ROADMAP #21): the base they alone
// own gets an owner who stays, their account is left as it is, and the
// page says what moved.
test("an administrator hands a leaving person's base to someone who stays", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const theirs = await browser.newContext(from("198.51.100.37"));
    const leaving = await theirs.newPage();
    const { email: leavingEmail } = await signUpWithTable(
      leaving,
      "Leaving Lea",
    );
    await theirs.close();
    const { email } = await signUpWithTable(page, "Staying Admin");
    await control.query(MAKE_ADMINISTRATOR, [email]);

    await page.goto("/admin/people/accounts");
    await findAccount(page, leavingEmail);
    await page.getByRole("button", { name: "Actions for Leaving Lea" }).click();
    await page
      .getByRole("menuitem", { name: "Hand over what they own…" })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Hand over what Leaving Lea owns?",
    });
    // What there is, before anything is asked: the base they alone own.
    await expect(dialog.getByText("Bases owned alone")).toBeVisible();
    await expect(dialog.getByText("Lab", { exact: true })).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByLabel("Who takes over").fill("Staying Admin");
    await dialog.getByRole("option", { name: new RegExp(email) }).click();
    // Taking the bases themselves, the administrator says why first.
    const handOver = dialog.getByRole("button", { name: "Hand over" });
    await expect(handOver).toBeDisabled();
    const reason = dialog.getByLabel("Why you take these bases");
    await expect(reason).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await reason.fill("Lea leaves the lab");
    await handOver.click();
    // A change made in Administration asks for the proof (ADR 0073).
    await proveItIsYou(page);
    const done = page.getByRole("dialog", {
      name: "Handed over to Staying Admin",
    });
    await expect(
      done.getByText(/1 base, 0 automations, 0 webhooks/),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await done.getByRole("button", { name: "Done" }).click();

    // The base has two owners now, the person who leaves still among them.
    const owners = await control.query<{ email: string }>(
      "select u.email from attributions r join users u on u.id = r.user_id where r.scope = 'base' and r.role = 'owner' and r.scope_id = (select r2.scope_id from attributions r2 join users u2 on u2.id = r2.user_id where u2.email = $1 and r2.scope = 'base' and r2.role = 'owner') order by u.email",
      [leavingEmail],
    );
    expect(owners.rows.map((row) => row.email).sort()).toEqual(
      [email, leavingEmail].sort(),
    );
    // Nothing is left to hand over: the dialog says so.
    await page.getByRole("button", { name: "Actions for Leaving Lea" }).click();
    await page
      .getByRole("menuitem", { name: "Hand over what they own…" })
      .click();
    await expect(
      page.getByText(/Nothing to hand over: no base owned alone/),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // What the instance holds about the person, as a file: asked for on
    // their page, written by a job, fetched from the tasks.
    await page.getByRole("link", { name: "Leaving Lea", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Account data" }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Export account data" }).click();
    await expect(
      page.getByText("Account data ready to download from Tasks"),
    ).toBeVisible({ timeout: 60_000 });
    // The task has ended: the list can leave it out and say so.
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    const hideFinished = page.getByRole("button", { name: "Hide finished" });
    await expect(hideFinished).toHaveAttribute("aria-pressed", "false");
    await hideFinished.click();
    await expect(hideFinished).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("No running tasks")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.keyboard.press("Escape");
    const exported = await control.query<{ actor: string }>(
      "select a.email as actor from auth_events e join users a on a.id = e.actor_id join users u on u.id = e.user_id where e.action = 'account_data_exported' and u.email = $1",
      [leavingEmail],
    );
    expect(exported.rows).toEqual([{ actor: email }]);
    expect(blocked).toEqual([]);
  } finally {
    await control.end();
  }
});

// Scripts in automations (ADR 0099): off until an administrator allows
// them, then written by a table's manager, run by hand, and read in the
// run's log.
test("an administrator allows scripts, and an automation runs one", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email } = await signUpWithTable(page, "Script Admin");
    await control.query(MAKE_ADMINISTRATOR, [email]);
    const table = page.url();
    // The automations are a page under the table: a list, and the one open.
    const dialog = page.getByRole("main");
    const openAutomations = async () => {
      await page.getByRole("button", { name: "Rules", exact: true }).click();
      await page.getByRole("menuitem", { name: "Automations" }).click();
    };
    const writeScript = async (name: string) => {
      await dialog.getByRole("button", { name: "New automation" }).click();
      await dialog.getByLabel("Name").fill(name);
      await dialog.getByLabel("When").selectOption({ label: "On a schedule" });
      // Twelve hours from now by the page's own clock: the schedule's
      // first time, nine in the morning, came once while the journey ran
      // and wrote a second row.
      await dialog.getByLabel("Time", { exact: true }).fill(
        await page.evaluate(() => {
          const later = new Date(Date.now() + 12 * 60 * 60 * 1000);
          const two = (part: number) => String(part).padStart(2, "0");
          return `${two(later.getHours())}:${two(later.getMinutes())}`;
        }),
      );
      await dialog
        .getByLabel("Action", { exact: true })
        .selectOption({ label: "Run a script" });
      await dialog
        .getByLabel("Script", { exact: true })
        .fill(
          [
            'const made = await records.create("Samples", { notes: "from a script" });',
            'console.log("made a row in", input.table.name);',
            "return { id: made.id };",
          ].join("\n"),
        );
    };

    // What an automation still needs is said under the part that needs
    // it, which takes the keyboard, and nothing is sent: a name, then an
    // address the server could not have read ("https://" alone once
    // failed it).
    const refused: string[] = [];
    page.on("response", (response) => {
      if (response.status() >= 400) refused.push(response.url());
    });
    await openAutomations();
    await dialog.getByRole("button", { name: "New automation" }).click();
    await dialog
      .getByLabel("Action", { exact: true })
      .selectOption({ label: "Call a URL" });
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByLabel("Name")).toBeFocused();
    await expect(dialog.getByLabel("Name")).toHaveAccessibleDescription(
      "Give the automation a name.",
    );
    await expect(
      dialog.getByText("Give an address that starts with https://."),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByLabel("Name").fill("Tell the hub");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByLabel("URL", { exact: true })).toBeFocused();
    await expect(dialog.getByLabel("URL", { exact: true })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(dialog.getByText("Give the automation a name.")).toHaveCount(
      0,
    );
    // What only the server can tell, an address on a private network, is
    // said in the editor above its buttons, not in a toast over Save.
    await dialog
      .getByLabel("URL", { exact: true })
      .fill("https://127.0.0.1/hook");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toContainText(
      "An automation calls public HTTPS addresses only",
    );
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    expect(await accessibilityViolations(page)).toEqual([]);
    // That refusal was asked for: what follows must ask for none.
    refused.length = 0;
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // A condition left without its value would let every row through: it
    // is said under the condition, which takes the keyboard.
    await dialog.getByRole("button", { name: "New automation" }).click();
    await dialog.getByLabel("Name").fill("Close the done");
    await dialog
      .getByLabel("Action", { exact: true })
      .selectOption({ label: "If… then… otherwise…" });
    await dialog.getByRole("button", { name: "Save" }).click();
    const condition = dialog.getByRole("group", { name: "If the row matches" });
    await expect(condition).toBeFocused();
    await expect(condition).toHaveAccessibleDescription(
      "Add a condition, or remove this action.",
    );
    await condition.getByRole("button", { name: "Add a condition" }).click();
    await expect(condition).toHaveAccessibleDescription(
      /^The condition on .+ has no value yet: give it one, or remove it\.$/,
    );
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // Scripts are off by default: the editor says so, and a save says
    // under the action that another must be chosen.
    await writeScript("Too early");
    await expect(
      dialog.getByText(/Scripts are turned off on this instance/),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByLabel("Action", { exact: true })).toBeFocused();
    await expect(
      dialog.getByLabel("Action", { exact: true }),
    ).toHaveAccessibleDescription(
      "Scripts are turned off on this instance: choose another action.",
    );
    expect(refused).toEqual([]);
    // Leaving with what was typed unsaved asks first.
    await dialog.getByRole("link", { name: "Samples" }).click();
    const leaving = page.getByRole("dialog", { name: "Leave without saving?" });
    await expect(leaving).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    await leaving.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog.getByLabel("Name")).toHaveValue("Too early");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // The administrator allows them, with the proof.
    await page.goto("/admin");
    await openAdmin(page, "Security");
    await page
      .getByLabel("Scripts in automations")
      .selectOption({ label: "Allowed" });
    await proveItIsYou(page);
    await expect(savedHere(page)).toBeVisible();

    // The same script is saved, run by hand, and its log read.
    await page.goto(table);
    await page.getByRole("grid").waitFor();
    await openAutomations();
    await writeScript("Stamp");
    await expect(
      dialog.getByText(/Scripts are turned off on this instance/),
    ).toBeHidden();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
    // Clicked twice in a row, it runs once: its log holds one run.
    await dialog.getByRole("button", { name: "Run now: Stamp" }).dblclick();
    await expect(page.getByText("The automation ran")).toBeVisible();
    await dialog.getByRole("link", { name: "Runs" }).click();
    await expect(dialog.getByText("Succeeded")).toBeVisible();
    // The run says what started it in the page's own words, and when
    // as every screen writes an instant: the day first, on 24 hours,
    // whatever this browser's own habit.
    await expect(
      dialog.getByRole("cell", { name: "Run by hand", exact: true }),
    ).toBeVisible();
    const today = new Intl.DateTimeFormat("en-GB").format(new Date());
    await expect(
      dialog.getByRole("cell", {
        name: new RegExp(`^${today}, \\d{2}:\\d{2}:\\d{2}$`),
      }),
    ).toBeVisible();
    await dialog.getByText("What its scripts logged").click();
    await expect(dialog.getByText("made a row in Samples")).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
    // The runs have an address of their own: the browser's back returns
    // to the settings.
    await page.goBack();

    // A secret for the script's calls is typed once, and never shown
    // again: the editor says it is kept, and for which host.
    await dialog.getByRole("button", { name: "Add a secret" }).click();
    await dialog.getByLabel("Secret name").fill("API_TOKEN");
    await dialog
      .getByLabel("Host the secret is sent to")
      .fill("api.example.org");
    await dialog.getByLabel("Secret value").fill("a-made-up-token");
    expect(await accessibilityViolations(page)).toEqual([]);
    const listed = page.waitForResponse((response) =>
      response.url().includes("automations.list"),
    );
    await dialog.getByRole("button", { name: "Save" }).click();
    await listed;
    // Its address opens it again, as saved.
    await page.reload();
    await expect(dialog.getByLabel("Secret name")).toHaveValue("API_TOKEN");
    await expect(dialog.getByLabel("Host the secret is sent to")).toHaveValue(
      "api.example.org",
    );
    await expect(dialog.getByLabel("Secret value")).toHaveValue("");
    await expect(
      dialog.getByPlaceholder("Kept: type to replace it"),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // Deleting it asks first: its steps, the secret it keeps and the
    // record of its runs go with it, and nothing brings them back.
    await dialog.getByRole("button", { name: "Delete: Stamp" }).click();
    const asking = page.getByRole("dialog", {
      name: "Delete the automation “Stamp”?",
    });
    await expect(asking).toContainText("the record of its runs go with it");
    expect(await accessibilityViolations(page)).toEqual([]);
    await asking.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog.getByText("Stamp", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Delete: Stamp" }).click();
    await asking.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(
      dialog.getByText("No automations on this table."),
    ).toBeVisible();
    await dialog.getByRole("link", { name: "Samples" }).click();

    // What it wrote is in the grid, as any row.
    await expect(
      page.getByRole("gridcell", { name: "from a script" }),
    ).toBeVisible();

    // Scripts go off again, as the journey found them: played again, it
    // starts from an instance that refuses them.
    await page.goto("/admin");
    await openAdmin(page, "Security");
    await page
      .getByLabel("Scripts in automations")
      .selectOption({ label: "Off" });
    await expect(savedHere(page)).toBeVisible();
    expect(blocked).toEqual([]);
  } finally {
    await control.end();
  }
});

/** Makes an account an administrator, as its operator would in the database. */
async function makeAdministrator(email: string): Promise<void> {
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  await control.query(MAKE_ADMINISTRATOR, [email]).finally(() => control.end());
}

/** An administrator with a base of their own, and how they act as someone. */
async function actingAdministrator(page: Page, browser: Browser) {
  const stamp = uniqueStamp();
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  const { email } = await signUpWithTable(page, "Acting Admin", {
    base: `Own ${stamp}`,
  });
  await control.query(MAKE_ADMINISTRATOR, [email]);
  const other = await browser.newContext(from("198.51.100.36"));
  const person = `e2e-acted-${stamp}@example.com`;
  await signUp(await other.newPage(), {
    email: person,
    name: `Bob ${stamp}`,
    password: "correct-horse-battery", // NOSONAR: a made-up account of a throwaway test database
  });
  await other.close();
  const { rows } = await control.query<{ id: string }>(
    "select id from users where email = $1",
    [person],
  );
  const id = rows[0]?.id ?? "";
  const banner = (on: Page) => on.getByText(`You are acting as Bob ${stamp}`);
  return {
    banner,
    /** What the administrator alone is listed. */
    own: (on: Page) =>
      on
        .getByRole("navigation", { name: "Bases" })
        .getByRole("link", { name: `Own ${stamp}` }),
    act: async () => {
      await page.goto(`/admin/people/accounts/${id}`);
      await page.getByRole("button", { name: "Act as this person" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Reason").fill("They cannot find their base");
      await dialog.getByRole("button", { name: "Act as this person" }).click();
      const proof = page.getByRole("dialog", { name: "Confirm it is you" });
      await expect(proof.or(banner(page))).toBeVisible();
      if (await proof.isVisible()) await proveItIsYou(page);
      await expect(banner(page)).toBeVisible();
    },
    /** The time it lasts is over. */
    timeIsOver: () =>
      control.query(
        "update sessions set impersonate_until = now() - interval '1 second' where impersonated_user_id = $1",
        [id],
      ),
    close: () => control.end(),
  };
}

/** A new base's name, half written: a page that asks before it is left. */
async function halfWritten(page: Page, name: string): Promise<Locator> {
  const main = page.getByRole("main");
  await page.getByRole("button", { name: "New base" }).first().click();
  await main.getByRole("button", { name: "Next", exact: true }).click();
  const field = main.getByLabel("Base name");
  await field.fill(name);
  return field;
}

// Who asks changes under the page that holds what was typed: it is asked about
// first, while there is a page to ask, and nothing has changed yet.
test("an administrator who stops acting as someone is asked of what they typed", async ({
  page,
  browser,
}) => {
  const acting = await actingAdministrator(page, browser);
  try {
    await acting.act();
    const field = await halfWritten(page, "Half written");
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    const asked = page.getByRole("dialog", { name: "Leave without saving?" });
    await stop.click();
    await asked.getByRole("button", { name: "Cancel" }).click();
    await expect(asked).toBeHidden();
    await expect(acting.banner(page)).toBeVisible();
    await expect(field).toHaveValue("Half written");
    await stop.click();
    await asked.getByRole("button", { name: "Leave" }).click();
    await expect(acting.own(page)).toBeVisible();
    await expect(acting.banner(page)).toHaveCount(0);
    await expect(page).toHaveURL("/");
  } finally {
    await acting.close();
  }
});

// The computer slept, and the page with it: its banner is still there when
// the time it names is over.
test("an administrator who stops once the time is over is themselves again", async ({
  page,
  browser,
}) => {
  const acting = await actingAdministrator(page, browser);
  try {
    await acting.act();
    // Once all is read, the trash included, which comes after the bases: a
    // read refused would open the page anew by itself.
    await expect(page.getByText("No bases yet.")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await acting.timeIsOver();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(acting.own(page)).toBeVisible();
    await expect(acting.banner(page)).toHaveCount(0);
  } finally {
    await acting.close();
  }
});

// The same person is at the screen, whoever they act as: what they typed is
// not thrown away under their hand, where nobody could save it any more.
test("what an administrator typed stays to be copied once they act as another, or no longer do", async ({
  page,
  browser,
}) => {
  const acting = await actingAdministrator(page, browser);
  const ended = (on: Page) =>
    expect(
      on.getByText("Nothing more can be saved on this page."),
    ).toBeVisible();
  const create = (on: Page) =>
    on
      .getByRole("main")
      .getByRole("button", { name: "Create", exact: true })
      .click();
  const reload = (on: Page) =>
    on.getByRole("button", { name: "Reload the page" }).click();
  try {
    await makingAs(page)("rows.insertMany", {
      tableId: /\/t\/([^/?]+)/.exec(page.url())?.[1],
      rows: [{ name: "As it was" }],
    });
    const grid = await page.context().newPage();
    const left = await page.context().newPage();
    const idle = await page.context().newPage();
    await Promise.all([grid.goto(page.url()), left.goto("/"), idle.goto("/")]);
    const theirs = await halfWritten(left, "Typed as oneself");
    await grid.getByRole("gridcell", { name: "As it was" }).dblclick();
    await grid.keyboard.press("ControlOrMeta+a");
    await grid.keyboard.type("Written too late");
    await expect(acting.own(idle)).toBeVisible();
    await acting.act();
    await create(left);
    await ended(left);
    await expect(theirs).toHaveValue("Typed as oneself");
    await reload(left);
    await expect(acting.banner(left)).toBeVisible();
    // Nor is a cell: refused, it stays as written, whatever is read after it.
    await grid.keyboard.press("Enter");
    await ended(grid);
    await grid.getByRole("button", { name: "Notifications" }).click();
    await grid.keyboard.press("Escape");
    await expect(
      grid.getByRole("gridcell", { name: "Written too late" }),
    ).toBeVisible();
    // A page that holds nothing opens by itself for whom they act as.
    await acting.own(idle).click();
    await expect(acting.banner(idle)).toBeVisible();
    await expect(acting.own(idle)).toHaveCount(0);

    const field = await halfWritten(page, "Typed as Bob");
    await acting.timeIsOver();
    await create(page);
    await ended(page);
    await expect(field).toHaveValue("Typed as Bob");
    expect(await accessibilityViolations(page)).toEqual([]);
    await reload(page);
    await expect(acting.own(page)).toBeVisible();
    await expect(acting.banner(page)).toHaveCount(0);
  } finally {
    await acting.close();
  }
});

// What is typed on a page of Administration, or in a webhook's form, is
// asked about before the page is left; a page with nothing typed is not.
test("a page that holds something typed asks before it is left", async ({
  page,
}) => {
  const { email } = await signUpWithTable(page, "Half Typed");
  await makeAdministrator(email);
  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
  const asked = page.getByRole("dialog", { name: "Leave without saving?" });
  const leave = async () => {
    await asked.getByRole("button", { name: "Leave", exact: true }).click();
    await expect(asked).toBeHidden();
  };

  await page.goto("/admin");
  await openAdmin(page, "People", "Roles");
  // A form opened and left as it was is nothing to keep.
  await page.getByRole("button", { name: "New role" }).click();
  await openAdmin(page, "People", "Attributes");
  await expect(page.getByLabel("New attribute")).toBeVisible();
  await openAdmin(page, "People", "Roles");
  await page.getByRole("button", { name: "New role" }).click();
  const name = page.getByLabel("Name", { exact: true });
  await name.fill("Half a role");
  await openAdmin(page, "People", "Attributes");
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(name).toHaveValue("Half a role");
  await openAdmin(page, "People", "Attributes");
  await leave();

  await page.getByLabel("New attribute").fill("Half a ward");
  await openAdmin(page, "Security");
  await leave();

  const ranges = page.getByLabel("Allowed CIDR ranges");
  const before = await ranges.inputValue();
  await ranges.fill(`${before}\n192.0.2.0/24`);
  await openAdmin(page, "People", "Roles");
  await leave();

  await openBaseSettings(page, base);
  await page.getByRole("button", { name: "New webhook" }).first().click();
  const target = page
    .getByRole("form", { name: "New webhook" })
    .getByLabel("Target", { exact: true });
  await target.fill("https://hooks.example.org/in");
  await page
    .getByRole("navigation", { name: "Bases" })
    .getByRole("link", { name: "Samples", exact: true })
    .click();
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(target).toHaveValue("https://hooks.example.org/in");

  // Signing out as well, while they are still signed in to save it.
  const signOut = async () => {
    await page.getByRole("button", { name: /^Half Typed/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
  };
  await signOut();
  await asked.getByRole("button", { name: "Cancel" }).click();
  await expect(target).toHaveValue("https://hooks.example.org/in");
  const session = await page.request.get("/trpc/session.current");
  expect(await session.text()).toContain(email);
  await signOut();
  await leave();
  await expect(page).toHaveURL(/\/login$/);
});

test("an administrator makes a role, and whoever holds it does what it gives", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  const { email: adminEmail } = await signUpWithTable(page, "Role Maker");
  await makeAdministrator(adminEmail);
  const tablePath = new URL(page.url()).pathname;
  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId: /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "",
      rows: [{ name: "Chair" }],
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const theirs = await browser.newContext(from("198.51.100.37"));
  const holder = await theirs.newPage();
  const stamp = uniqueStamp();
  const holderEmail = `e2e-holder-${stamp}@example.com`;
  await signUp(holder, {
    email: holderEmail,
    name: `Holder ${stamp}`,
    password: "correct-horse-battery",
  });
  const name = `Reader ${stamp}`;

  // A role made of the base's permissions: reading, and nothing else.
  await page.goto("/admin");
  await openAdmin(page, "People", "Roles");
  await expect(page.getByText("Viewer", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New role" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await expect(page.getByLabel("Read rows")).toBeChecked();
  await expect(page.getByLabel("Read rows")).toBeDisabled();
  // A token's way in is chosen, never given with reading.
  await expect(page.getByLabel("Reach by a token")).not.toBeChecked();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await proveItIsYou(page);
  await expect(page.getByText(name, { exact: true })).toBeVisible();

  // Given as the four are: by invitation, from the base's settings.
  await openBaseSettings(page, base);
  await page.getByLabel("Invite by email").fill(holderEmail);
  await page
    .locator("form", { has: page.getByLabel("Invite by email") })
    .getByRole("combobox", { name: "Role" })
    .selectOption({ label: name });
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(page.getByText(/^Invitation (emailed|created)$/)).toBeVisible();
  await holder.goto("/");
  const invitations = holder.getByRole("region", { name: "Invitations" });
  await expect(
    invitations.getByText(`Role Maker invites you to Lab as ${name}`),
  ).toBeVisible();
  await invitations.getByRole("button", { name: "Accept" }).click();
  await expect(holder.getByText("You joined Lab")).toBeVisible();

  // It reads the rows, and has nothing to export, import or delete, nor
  // rules to change: the bar offers neither menu.
  await holder.goto(tablePath);
  await expect(holder.getByRole("gridcell", { name: "Chair" })).toBeVisible();
  await expect(
    holder.getByRole("button", { name: "Data", exact: true }),
  ).toHaveCount(0);
  await expect(
    holder.getByRole("button", { name: "Rules", exact: true }),
  ).toHaveCount(0);

  // Changed, the role is everyone's at once: now it exports.
  await page.goto("/admin/people/roles");
  await page.getByRole("button", { name: `Change the role ${name}` }).click();
  await page.getByLabel("Export", { exact: true }).check();
  // Another administrator, whose page is opened on it too, lets them comment.
  const listed = await page.request.get("/trpc/admin.roles.list");
  const roles = (await listed.json()) as {
    result: { data: { made: Array<{ id: string; name: string }> } };
  };
  await makingAs(page)("admin.roles.update", {
    id: roles.result.data.made.find((role) => role.name === name)?.id,
    permissions: { "rows.comment": true },
  });
  const roleChanged = answered(page, "admin.roles.update");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await roleChanged;
  await holder.reload();
  await expect(holder.getByRole("gridcell", { name: "Chair" })).toBeVisible();
  await holder.getByRole("button", { name: "Data", exact: true }).click();
  await expect(
    holder.getByRole("menuitem", { name: "Export view as CSV" }),
  ).toBeVisible();
  await expect(
    holder.getByRole("menuitem", { name: "Import a file" }),
  ).toHaveCount(0);
  expect(await accessibilityViolations(holder)).toEqual([]);
  await holder.keyboard.press("Escape");
  // The command palette offers what the bar offers, and no more.
  await holder.keyboard.press("Control+k");
  const palette = holder.getByRole("dialog", { name: "Go to…" });
  await palette.getByRole("combobox").fill("view");
  await expect(
    palette.getByRole("option", { name: "Export view as CSV" }),
  ).toBeVisible();
  await palette.getByRole("combobox").fill("import");
  await expect(
    palette.getByRole("option", { name: "Import a file" }),
  ).toHaveCount(0);
  await holder.keyboard.press("Escape");

  // Their rights on the base say each permission and what gives it.
  await openAdmin(page, "People", "Accounts");
  await findAccount(page, holderEmail);
  await page.getByRole("link", { name: `Holder ${stamp}` }).click();
  // Their role is the one the lists show, on pages opened by their address.
  const held = page.getByLabel("Role on Lab", { exact: true });
  await expect(held).toBeVisible();
  await page.reload();
  await expect(held.locator("option:checked")).toHaveText(name);
  const account = page.url();
  await page.goto(`/admin/bases/${base.slice("/b/".length)}`);
  await expect(
    page.getByLabel(`Role for Holder ${stamp}`).locator("option:checked"),
  ).toHaveText(name);
  await page.goto(account);
  await page.getByRole("button", { name: "Lab", exact: true }).click();
  await page.getByText("Permissions on the base, and what gives each").click();
  const exported = page.locator("dt", { hasText: /^Export$/ });
  await expect(exported).toBeVisible();
  await expect(exported.locator("xpath=following-sibling::dd[1]")).toHaveText(
    `${name} · own role`,
  );
  await expect(page.locator("dt", { hasText: /^Comment$/ })).toBeVisible();
  await expect(page.locator("dt", { hasText: /^Import$/ })).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  // A shipped role is never changed: duplicated, it becomes one to change.
  await page.goto("/admin/people/roles");
  await page.getByRole("button", { name: "Duplicate the role Editor" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Editor (copy)",
  );
  await expect(page.getByLabel("Publish", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Export", { exact: true })).toBeChecked();
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await theirs.close();
  expect(blocked).toEqual([]);
});

test("an administrator starts an access review, and a base's owner removes a role from it", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  const stamp = uniqueStamp();
  const owner = `Reviewer ${stamp}`;
  const { email: ownerEmail } = await signUpWithTable(page, owner);
  await makeAdministrator(ownerEmail);
  const tablePath = new URL(page.url()).pathname;
  const base = /\/b\/[^/]+/.exec(page.url())?.[0] ?? "";
  const baseName = `Ward ${stamp}`;
  const renamed = await page.request.post("/trpc/catalog.updateBase", {
    data: { baseId: base.slice(3), name: baseName },
  });
  expect(renamed.ok(), await renamed.text()).toBe(true);
  const theirs = await browser.newContext(from("198.51.100.38"));
  const member = await theirs.newPage();
  const memberEmail = `e2e-reviewed-${stamp}@example.com`;
  const memberName = `Nina ${stamp}`;
  await signUp(member, {
    email: memberEmail,
    name: memberName,
    password: "correct-horse-battery",
  });
  await openBaseSettings(page, base);
  await page.getByLabel("Invite by email").fill(memberEmail);
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(page.getByText(/^Invitation (emailed|created)$/)).toBeVisible();
  await member.goto("/");
  await member
    .getByRole("region", { name: "Invitations" })
    .getByRole("button", { name: "Accept" })
    .click();
  await expect(member.getByText(`You joined ${baseName}`)).toBeVisible();

  // A review of this base alone, its roles of Administration aside.
  await page.goto("/admin");
  await openAdmin(page, "People", "Access reviews");
  await page.getByRole("button", { name: "Start a review" }).click();
  const starting = page.getByRole("dialog", { name: "Start a review" });
  // What was looked for in a list is no text to lose: the dialog closes.
  await starting.getByLabel("The bases chosen").check();
  await starting.getByLabel("Find a base").fill("No such base");
  await page.keyboard.press("Escape");
  await expect(starting).toBeHidden();
  await page.getByRole("button", { name: "Start a review" }).click();
  await starting.getByLabel("Name", { exact: true }).fill(`Q4 ${stamp}`);
  await starting.getByRole("spinbutton").first().focus();
  await page.keyboard.type("31122030");
  await starting.getByLabel("The bases chosen").check();
  await starting.getByLabel("Find a base").fill(baseName);
  await starting.getByRole("option", { name: baseName }).click();
  await starting
    .getByLabel("The roles of Administration too", { exact: false })
    .uncheck();
  // Each quarter it starts again by itself (ADR 0235), and says how.
  await starting
    .getByLabel("Starts again")
    .selectOption({ label: "Every three months" });
  await expect(
    starting.getByText("By itself, that long after this one starts"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await starting.getByRole("button", { name: "Start the review" }).click();
  await proveItIsYou(page);
  // The owner and the member: two roles, the review's page opened.
  await expect(page.getByText(/of 2 roles/).first()).toBeVisible();
  await expect(
    page.getByRole("heading", { name: `Q4 ${stamp}` }),
  ).toBeVisible();
  await expect(page.getByText(memberEmail)).toBeVisible();
  const pace = page.getByLabel("Starts again", { exact: true });
  await expect(pace).toHaveValue("3");
  const startsAgain = page.getByText(/^On .+, by itself: the same name/);
  await expect(startsAgain).toBeVisible();
  // Their own role, the base's owner's, is someone else's to answer.
  await expect(
    page.getByText("Your own role: someone else reviews it"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  // The one owner's role waits for an administrator: shown apart.
  await expect(
    page.getByText("1 of the roles left waits for an administrator"),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Administrators only", exact: true })
    .click();
  await expect(page.getByText(memberEmail)).toHaveCount(0);
  await expect(page.getByText(ownerEmail)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // Whoever manages the base answers from the home page's way in, never
  // for their own role.
  await page.goto("/");
  const reviews = page.getByRole("region", { name: "Access reviews" });
  await expect(
    reviews.getByText(`Q4 ${stamp} asks you to review 1 role by`),
  ).toBeVisible();
  await reviews.getByRole("link", { name: "Review" }).click();
  await expect(
    page.getByRole("heading", { name: `Q4 ${stamp}` }),
  ).toBeVisible();
  await expect(page.getByText(memberEmail)).toBeVisible();
  await expect(page.getByText(ownerEmail)).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page
    .getByRole("button", {
      name: `Remove the role of ${memberName} on ${baseName}`,
    })
    .click();
  const removing = page.getByRole("dialog", {
    name: `Remove the role of ${memberName} on ${baseName}?`,
  });
  await removing.getByLabel("Note (optional)").fill("Left the ward");
  expect(await accessibilityViolations(page)).toEqual([]);
  await removing.getByRole("button", { name: "Remove the role" }).click();
  await expect(page.getByText("Nothing left to answer.")).toBeVisible();
  await page.getByRole("button", { name: "Answered", exact: true }).click();
  await expect(page.getByText(`Removed by ${owner} on`)).toBeVisible();
  await expect(page.getByText("Left the ward")).toBeVisible();

  // The role is gone at once.
  await member.goto(tablePath);
  await expect(
    member.getByText("This base does not exist or is not shared with you."),
  ).toBeVisible();

  // The review is kept, closed, and taken out as CSV.
  await page.goto("/admin/people/reviews");
  await page.getByRole("link", { name: `Q4 ${stamp}` }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export the review" }).click();
  const csv = await downloadedText(await download);
  expect(csv).toContain(`${memberEmail},${memberName},,editor,,gone,remove`);
  expect(csv).toContain("Left the ward");
  await page.getByRole("button", { name: "Close the review" }).click();
  await page
    .getByRole("dialog", { name: `Close the review Q4 ${stamp}?` })
    .getByRole("button", { name: "Close the review" })
    .click();
  await expect(page.getByText(/^Closed on .* by /)).toBeVisible();
  await expect(page.getByText(/^1 role not reviewed · /)).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  // Closed, it would still start again: its pace is ended here.
  await expect(startsAgain).toBeVisible();
  const paced = answered(page, "admin.reviews.repeat");
  await pace.selectOption({ label: "Never: started by hand" });
  await paced;
  await expect(pace).toHaveValue("");
  await expect(startsAgain).toHaveCount(0);
  await theirs.close();
  expect(blocked).toEqual([]);
});

// A change on the notifications page asks for the proof as every page of
// Administration does: an administrator who has not given it yet is asked
// once, and the change goes on. A channel by email, which the journeys'
// mail catcher takes: its test arrives, and it goes once confirmed.
test("an administrator adds an email channel, tests it, and removes it", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email } = await signUpWithTable(page, "Channel Maker");
    await control.query(MAKE_ADMINISTRATOR, [email]);
  } finally {
    await control.end();
  }
  await page.goto("/admin");
  await openAdmin(page, "Connections", "Notifications");
  const form = page
    .locator("form")
    .filter({ has: page.getByLabel("Provider") });
  await form.getByLabel("Provider").selectOption({ label: "Email" });
  await form.getByLabel("Name", { exact: true }).fill("Night desk");
  const desk = `e2e-desk-${uniqueStamp()}@example.com`;
  await form.getByLabel("Recipients").fill(desk);
  await form.getByRole("button", { name: "Add integration" }).click();
  await proveItIsYou(page);
  const channel = page.getByRole("row", { name: /Night desk/ });
  await expect(channel).toContainText("Email");
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue("");
  expect(await accessibilityViolations(page)).toEqual([]);

  // Its test arrives.
  await channel.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText(/^Test sent/)).toBeVisible();
  await mailedMessage(desk, "test");

  // Its line's menu: what was sent is read in words, and Edit goes to the
  // form above, filled.
  const menu = channel.getByRole("button", { name: "Actions for Night desk" });
  await menu.click();
  await page.getByRole("menuitem", { name: "Delivery log" }).click();
  const log = page.getByRole("dialog", { name: "Delivery log" });
  await expect(log.getByRole("row").nth(1)).toContainText(/Test\s*Sent/);
  expect(await accessibilityViolations(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await menu.click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await expect(form.getByLabel("Name", { exact: true })).toBeFocused();
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(
    "Night desk",
  );

  // Someone else names it otherwise meanwhile: the form says so, and reads
  // theirs, the keyboard kept in it.
  const listing = await page.request.get("/trpc/admin.notify.list");
  const { result } = (await listing.json()) as {
    result: { data: Array<{ id: string; name: string }> };
  };
  const { id } = result.data.find((row) => row.name === "Night desk") ?? {};
  await makingAs(page)("admin.notify.update", { id, name: "Day desk" });
  await form.getByLabel("Name", { exact: true }).fill("Desk");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form.getByRole("alert")).toHaveText(SAVED_MEANWHILE);
  await fitsAPhone(page);
  await form
    .getByRole("button", { name: "Drop mine and read theirs" })
    .press("Enter");
  await expect(form.getByLabel("Name", { exact: true })).toHaveValue(
    "Day desk",
  );
  await expect(
    form.getByRole("button", { name: "Save changes" }),
  ).toBeFocused();

  // Their own, saved with its answer lost, is nobody else's: the next one
  // goes over it, unasked.
  const heard = await loseReplies(page, /^admin\.notify\.update$/);
  await form.getByLabel("Name", { exact: true }).fill("Unheard desk");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form.getByRole("alert")).toBeVisible();
  await heard();
  await form.getByLabel("Name", { exact: true }).fill("Night desk");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(channel).toBeVisible();

  // Removed once confirmed: the list says it holds none.
  await menu.click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page
    .getByRole("dialog", { name: "Remove this integration?" })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(
    page.getByText("No integration yet. Add one above and send a test."),
  ).toBeVisible();
  await expect(channel).toHaveCount(0);
  expect(blocked).toEqual([]);
});

/** The lists of a page whose longest words would be cut once chosen. */
const listsCut = (page: Page) =>
  page.locator("main select:visible").evaluateAll((lists) =>
    lists.flatMap((list) => {
      if (!(list instanceof HTMLSelectElement)) return [];
      const drawn = list.offsetWidth;
      list.style.cssText =
        "width: max-content; min-width: 0; max-width: none; flex: none";
      const whole = list.offsetWidth;
      list.style.cssText = "";
      return whole > drawn ? [`#${list.id} ${drawn} of ${whole}`] : [];
    }),
  );

// The secret of an application is shown once: who registers it sees it where
// they pressed, however many applications stand above the form.
test("an administrator registers an application, and its secret is in sight", async ({
  page,
}) => {
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email } = await signUpWithTable(page, "Application Admin");
    await control.query(MAKE_ADMINISTRATOR, [email]);
    await page.goto("/admin/connections/applications");
    await page.setViewportSize({ width: 390, height: 844 });
    const told = page.getByRole("group", {
      name: "Copy the client id and secret now. The secret is shown once.",
    });
    const stamp = uniqueStamp();
    const first = `Ledger ${stamp}`;
    const long = stamp.padEnd(100, "x");
    for (const name of [first, `Accounts ${stamp}`, long]) {
      await page.getByLabel("Name", { exact: true }).fill(name);
      await page
        .getByLabel("Redirect URIs")
        .fill("https://app.example.org/callback");
      const readAgain = await holdReplies(page, /^admin\.oauthClients\.list$/);
      await page.getByRole("button", { name: "Register", exact: true }).click();
      if (name === first) await proveItIsYou(page);
      await expect(told).toBeFocused();
      const secret = told.getByRole("textbox", { name: "Client secret" });
      await expect(secret).toBeInViewport();
      // At the top of a page, no browser holds what is looked at where it is:
      // here the window ends under the secret.
      const ends = await told.evaluate((group) => {
        document.querySelector("#page > div")?.scrollTo({ top: 0 });
        return Math.ceil(group.getBoundingClientRect().bottom);
      });
      await page.setViewportSize({ width: 390, height: ends });
      // The list above takes the line of the new one: the secret stays.
      await readAgain();
      await expect(page.getByRole("row", { name })).toHaveCount(1);
      await expect(secret).toBeInViewport();
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await accessibilityViolations(page)).toEqual([]);
      await page.bringToFront();
      await told.getByRole("button", { name: "Done" }).click();
      await expect(told).toHaveCount(0);
      await expect(page.getByRole("row", { name })).toBeVisible();
    }
    // The longest name goes to the next line, and pushes nothing away.
    await page.setViewportSize({ width: 1440, height: 900 });
    const list = page
      .getByRole("row", { name: first })
      .locator("xpath=ancestor::table/..");
    expect(
      await list.evaluate((frame) => frame.scrollWidth - frame.clientWidth),
    ).toBe(0);
  } finally {
    await control.end();
  }
});

// Administration scrolls in a frame of its own: the document is never wider
// than the window, whatever a page holds.
test("every page of Administration holds in a phone's width", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email } = await signUpWithTable(page, "Phone Administrator");
    await control.query(MAKE_ADMINISTRATOR, [email]);
  } finally {
    await control.end();
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/admin");
  const links = page
    .getByRole("navigation", { name: "Administration" })
    .getByRole("link");
  await expect(links.filter({ hasText: "Accounts" })).toBeVisible();
  const addresses = await links.evaluateAll((all) =>
    all.map((link) => link.getAttribute("href") ?? ""),
  );
  // The menu gives the pages: a new one is held without being named here.
  expect(addresses).toContain("/admin/instance/health");
  expect(addresses.length).toBeGreaterThan(15);

  const wide: string[] = [];
  const cut: string[] = [];
  const withLists: string[] = [];
  const open = async (address: string) => {
    await page.goto(address);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // What a page reads is drawn after its title.
    await expect(page.locator("main [aria-busy=true]")).toHaveCount(0);
  };
  const measure = async (at: string) => {
    const past = await page
      .getByRole("heading", { level: 1 })
      .evaluate((heading) => {
        let frame = heading.parentElement;
        while (frame && !/auto|scroll/.test(getComputedStyle(frame).overflowY))
          frame = frame.parentElement;
        return frame ? frame.scrollWidth - frame.clientWidth : null;
      });
    if (past !== 0) wide.push(`${at}: ${past}`);
  };
  const narrowest = { width: 320, height: 700 };
  await page.setViewportSize(narrowest);
  for (const address of addresses) {
    await open(address);
    await measure(`en ${address}`);
    // One of them is the menu of these pages, a list too on a phone.
    if ((await page.locator("main select:visible").count()) > 1)
      withLists.push(address);
  }
  expect(withLists).toContain("/admin/trails");
  // A list is as wide as its longest words, in every language, and no wider
  // than its page.
  for (const language of ["fr", "de", "es", "pt"]) {
    await readIn(page, language);
    for (const address of withLists) {
      const at = `${language} ${address}`;
      await page.setViewportSize({ width: 390, height: 844 });
      await open(address);
      cut.push(...(await listsCut(page)).map((list) => `${at} ${list}`));
      await page.setViewportSize(narrowest);
      await measure(at);
    }
  }
  expect({ wide, cut }).toEqual({ wide: [], cut: [] });
});
