import { journeysDatabaseUrl } from "./database-url";
import { expect, test } from "./journey";
import pg from "pg";
import {
  accessibilityViolations,
  MAKE_ADMINISTRATOR,
  makingAs,
  proveItIsYou,
  savedHere,
  signUp,
  signUpWithTable,
  uniqueStamp,
  watchPolicy,
} from "./setup";

const controlUrl = journeysDatabaseUrl();

// Maintenance signs everyone but administrators out (ADR 0042): this
// journey runs alone, after the others (the "maintenance" project).
test("maintenance keeps everyone but administrators out, and an announcement shows", async ({
  page,
  browser,
}) => {
  const blocked = watchPolicy(page);
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email } = await signUpWithTable(page, "Admin Maintenance");
    await control.query(MAKE_ADMINISTRATOR, [email]);
    const other = await browser.newContext();
    const member = await other.newPage();
    const stamp = uniqueStamp();
    const memberEmail = `e2e-out-${stamp}@example.com`;
    await signUp(member, {
      email: memberEmail,
      name: `Out ${stamp}`,
      password: "correct-horse-battery",
    });

    await page.goto("/admin/instance");
    // The confirmation dialog is named after maintenance too.
    const maintenance = page.getByRole("checkbox", { name: /Maintenance/ });
    // The box changes once the dialog is confirmed.
    await maintenance.click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Turn on" })
      .click();
    // A change made in Administration asks for the proof (ADR 0073).
    await proveItIsYou(page);
    await expect(maintenance).toBeChecked();
    // No place to cut it: a hyphen would be one.
    const help = `https://help.example.org/${"signintrouble".repeat(5)}`;
    await page
      .getByLabel("Announcement")
      .fill(`Upgrade in progress, back at 18:00. ${help}`);
    await page.getByRole("button", { name: "Publish" }).click();
    // One zone, one line: maintenance first, the announcement behind it.
    const banner = page.getByRole("status", { name: "Notices" });
    await expect(banner).toContainText("only administrators can sign in");
    await expect(
      banner.getByText("Upgrade in progress, back at 18:00."),
    ).toBeHidden();
    await banner.getByRole("button", { name: /^\+ 1/ }).click();
    await expect(
      banner.getByText("Upgrade in progress, back at 18:00."),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);

    // The member was signed out, and the sign-in page says why.
    await member.reload();
    await member.waitForURL(/\/login/);
    await expect(member.getByRole("status")).toContainText(
      "The instance is under maintenance",
    );
    await expect(member.getByRole("status")).toContainText(
      "Upgrade in progress, back at 18:00.",
    );
    // What is written there is read whole on a phone, an address included.
    await control.query(
      `insert into instance_settings (key, value)
       values ('signInMessage', to_jsonb($1::text))
       on conflict (key) do update set value = excluded.value`,
      [`In trouble? ${help}`],
    );
    await member.reload();
    await expect(member.getByText(`In trouble? ${help}`)).toBeVisible();
    await member.setViewportSize({ width: 390, height: 800 });
    for (const text of [`In trouble? ${help}`, help]) {
      expect(
        await member
          .getByText(text)
          .last()
          .evaluate((part) => part.scrollWidth - part.clientWidth),
      ).toBe(0);
    }
    expect(
      await member.evaluate(() =>
        [...document.querySelectorAll("main section")].map(
          (part) => part.scrollWidth - part.clientWidth,
        ),
      ),
    ).toEqual([0, 0]);
    expect(await accessibilityViolations(member)).toEqual([]);
    await member.bringToFront();
    await member.setViewportSize({ width: 1280, height: 720 });
    await member.getByLabel("Email").fill(memberEmail);
    await member.getByLabel("Password").fill("correct-horse-battery");
    await member.getByRole("button", { name: "Sign in" }).click();
    await expect(
      member.getByText("The instance is under maintenance. Try again later."),
    ).toBeVisible();

    await maintenance.click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Turn off" })
      .click();
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(banner).toBeHidden();

    await member.getByRole("button", { name: "Sign in" }).click();
    await member.waitForURL((url) => !url.pathname.startsWith("/login"));

    await other.close();
    expect(blocked).toEqual([]);
  } finally {
    // A failed run must not leave the shared instance in maintenance: the
    // next run's journeys could not sign up.
    await control.query(
      "delete from instance_settings where key in ('maintenance', 'banner', 'signInMessage')",
    );
    await control.end();
  }
});

// The journeys run the application alone: this one answers for the backup
// service through the row the two share (ADR 0197), and takes what it
// changes back, for the instance is everyone's.
test("an administrator schedules the backups, and asks for one", async ({
  page,
}) => {
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  const started = new Date();
  try {
    const { email } = await signUpWithTable(page, "Admin Backups");
    await control.query(MAKE_ADMINISTRATOR, [email]);
    await page.goto("/admin/instance/health");
    const section = page.locator("section").filter({
      has: page.getByRole("heading", { name: "Backups", exact: true }),
    });
    await expect(section).toContainText("No backup service runs beside");
    await expect(
      section.getByRole("button", { name: "Back up now" }),
    ).toBeHidden();

    await control.query("update backup_service set seen_at = now()");
    await page.reload();
    await expect(section).toContainText("No backup is scheduled.");
    await section.getByLabel("Back up", { exact: true }).selectOption("week");
    await proveItIsYou(page);
    await expect(section).toContainText("Next backup:");
    await section.getByLabel("Day").selectOption({ label: "Wednesday" });
    await expect(section.getByLabel("Day")).toHaveValue("3");
    const key = section.getByLabel("Encrypt them to this age key");
    await key.fill("age1notakey");
    await expect(section).toContainText("This is not a whole age public key");
    await expect(section.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(await accessibilityViolations(page)).toEqual([]);
    // One of the kind age makes today, of nothing but zeros.
    const whole = `age1pq1${"q".repeat(1946)}tn9x8d`;
    await key.fill(whole);
    await section.getByRole("button", { name: "Save" }).click();
    await expect(section.getByRole("button", { name: "Save" })).toBeDisabled();
    await page.reload();
    await expect(key).toHaveValue(whole);

    await section.getByRole("button", { name: "Back up now" }).click();
    await expect(
      section.getByRole("button", { name: "Backing up…" }),
    ).toBeDisabled();
    // The service takes the request, makes the backup, and reports it.
    await control.query(
      "insert into backup_runs (started_at, succeeded, bytes, encrypted, name, origin, asked_by) select now(), true, 2048, false, 'grid-20261212T020000Z', 'person', asked_by from backup_service where asked_at is not null",
    );
    await control.query(
      "update backup_service set seen_at = now(), asked_at = null, asked_by = null",
    );
    await expect(
      section.getByRole("list", { name: "Last backups" }),
    ).toContainText("grid-20261212T020000Z");
    await expect(
      section.getByRole("button", { name: "Back up now" }),
    ).toBeEnabled();
  } finally {
    await control.query(
      "update backup_service set seen_at = null, asked_at = null, asked_by = null",
    );
    await control.query("delete from backup_runs where started_at >= $1", [
      started,
    ]);
    await control.query(
      "delete from instance_settings where key in ('backupSchedule', 'backupRecipient')",
    );
    await control.end();
  }
});

// The day a week starts on is the whole instance's (ADR 0275): changed here,
// after every other journey, and put back.
test("an administrator says which day a week starts on, for every screen", async ({
  page,
}) => {
  const control = new pg.Client({ connectionString: controlUrl });
  await control.connect();
  try {
    const { email } = await signUpWithTable(page, "Admin Weeks");
    await control.query(MAKE_ADMINISTRATOR, [email]);
    const table = page.url();
    const tableId = /\/t\/([0-9a-f-]{36})/.exec(table)?.[1] ?? "";
    const made = makingAs(page);
    // A day of this week when it starts on a Sunday, and of another when it
    // starts on a Monday: the last Sunday, or tomorrow on a Sunday.
    const day = new Date();
    day.setDate(day.getDate() + (day.getDay() === 0 ? 1 : -day.getDay()));
    const due = `${String(day.getFullYear())}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    await made("catalog.addColumn", {
      tableId,
      name: "due",
      label: "Due",
      fieldType: "date",
    });
    await made("rows.insertMany", {
      tableId,
      rows: [{ name: "Turning day", due }],
    });
    const week = await made("catalog.createView", {
      tableId,
      name: "This week",
      viewType: "grid",
    });
    await made("catalog.updateView", {
      viewId: week.id,
      patch: {
        filter: {
          conjunction: "and",
          conditions: [
            { column: "due", op: "is", value: { mode: "this_week" } },
          ],
        },
      },
    });
    const agenda = await made("catalog.createView", {
      tableId,
      name: "Agenda",
      viewType: "calendar",
    });
    await made("catalog.updateView", {
      viewId: agenda.id,
      patch: { startColumn: "due" },
    });
    const open = async (view: string) => {
      await page.goto(`${table.split("/t/")[0] ?? ""}/t/${tableId}/${view}`);
    };
    const kept = page.getByRole("gridcell", { name: "Turning day" });
    const firstDay = page.getByText(/^(Mon|Sun|Satur)day$/).first();

    await open(week.id);
    await expect(page.getByRole("grid")).toBeVisible();
    await expect(kept).toHaveCount(0);
    await open(agenda.id);
    await expect(firstDay).toHaveText("Monday");

    await page.goto("/admin/instance");
    const starts = page.getByLabel("A week starts on");
    await expect(starts).toHaveValue("monday");
    await starts.selectOption({ label: "Sunday" });
    // A change made in Administration asks for the proof (ADR 0073).
    await proveItIsYou(page);
    await expect(savedHere(page)).toBeVisible();
    await expect(starts).toHaveValue("sunday");
    expect(await accessibilityViolations(page)).toEqual([]);

    await open(week.id);
    await expect(kept).toBeVisible();
    // The small calendar a date is picked from says the same.
    await page
      .locator('[role="gridcell"][data-column="due"]')
      .first()
      .dblclick();
    await page.getByRole("button", { name: /^Calendar/ }).click();
    await expect(
      page.getByRole("dialog").locator("thead th").first(),
    ).toHaveText("S");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await open(agenda.id);
    await expect(firstDay).toHaveText("Sunday");
    // Its week goes from that Sunday, and holds the row.
    await page.getByRole("combobox", { name: "Scale" }).selectOption("week");
    await expect(
      page.getByRole("button", { name: /Turning day/ }),
    ).toBeVisible();
  } finally {
    await control.query(
      "delete from instance_settings where key = 'weekStart'",
    );
    await control.end();
  }
});
