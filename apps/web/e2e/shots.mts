// Every screen of the app, captured: an inventory to look at, not a
// journey. Nothing is asserted; a screen that could not be reached is
// listed in the report and the rest go on.
//
// `pnpm ui:shots` starts an instance of its own and runs this against it
// (scripts/ui-shots.sh). Against an instance already running, from
// apps/web:
//
//   PUBLIC_URL=https://localhost:4010 DATABASE_URL=postgres://… \
//     node e2e/shots.mts [--out dir] [--only id,prefix*] [--widths 1440,1024,390]
//                        [--themes light,dark] [--locales en,fr] [--jobs 4]
//
// The instance is filled once with made-up data (bases from the built-in
// templates, every kind of view, a client's table, a dashboard, a group,
// a second account with thirty bases), and what was made is kept in
// node_modules/.shots/ for the next run. DATABASE_URL is the instance's
// own database: it gives the first account its token and the client's
// table its database. MAIL_API is the mail catcher a sign-up's link is
// read from (the journeys').
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "..");
const repoRoot = resolve(here, "../../..");

type Theme = "light" | "dark";
/** The languages of `packages/core/src/locales.ts`, which Node cannot load. */
const BROWSER_TAGS = {
  en: "en-US",
  fr: "fr-FR",
  de: "de-DE",
  es: "es-ES",
  pt: "pt-PT",
};
type Locale = keyof typeof BROWSER_TAGS;
type Who = "admin" | "member" | "nobody";

const options = readOptions(process.argv.slice(2));
const appUrl = process.env.PUBLIC_URL ?? "https://localhost:4010";
const mailApi = process.env.MAIL_API ?? "http://127.0.0.1:8026/api/v1";
const PASSWORD = "correct-horse-battery"; // NOSONAR: a made-up account of a throwaway instance

function readOptions(args: string[]) {
  const value = (name: string): string | undefined => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
  };
  const list = (name: string, fallback: string): string[] =>
    (value(name) ?? fallback).split(",").filter(Boolean);
  const widths = list("widths", "1440,1024,390").map(Number);
  if (widths.some((width) => !Number.isInteger(width) || width < 320)) {
    throw new Error("--widths takes whole numbers from 320");
  }
  const themes = list("themes", "light,dark");
  const locales = list("locales", "en,fr");
  if (!themes.every((theme) => theme === "light" || theme === "dark")) {
    throw new Error("--themes takes light, dark");
  }
  if (!locales.every((locale) => Object.hasOwn(BROWSER_TAGS, locale))) {
    throw new Error(`--locales takes ${Object.keys(BROWSER_TAGS).join(", ")}`);
  }
  const only = value("only");
  const jobs = Number(value("jobs") ?? "4");
  if (!Number.isInteger(jobs) || jobs < 1)
    throw new Error("--jobs takes a whole number from 1");
  return {
    jobs,
    out: resolve(value("out") ?? resolve(repoRoot, "ui-shots")),
    only: only ? screenFilter(only) : null,
    widths,
    themes: themes as Theme[],
    locales: locales as Locale[],
  };
}

/**
 * `--only grid,admin-*`: the screens named, and those a name ending in `*`
 * begins. A name, never a pattern: what is typed is not run as one.
 */
function screenFilter(list: string): (id: string) => boolean {
  const names = list
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return (id) =>
    names.some((name) =>
      name.endsWith("*") ? id.startsWith(name.slice(0, -1)) : id === name,
    );
}

// ---------------------------------------------------------------------
// The catalogs: a control is found by its English name, or by the one the
// catalog of the page's language gives it.

const CATALOGS = new Map(
  options.locales.map((locale) => [
    locale,
    readCatalog(resolve(webRoot, `locales/${locale}/messages.po`)),
  ]),
);

function readCatalog(path: string): Map<string, string> {
  const catalog = new Map<string, string>();
  const lines = readFileSync(path, "utf8").split("\n");
  let key: "msgid" | "msgstr" | null = null;
  let id = "";
  let text = "";
  const unquote = (quoted: string): string =>
    JSON.parse(quoted.trim()) as string;
  const flush = () => {
    if (id) catalog.set(id, text);
    id = "";
    text = "";
  };
  for (const line of lines) {
    if (line.startsWith("msgid ")) {
      flush();
      key = "msgid";
      id = unquote(line.slice(6));
    } else if (line.startsWith("msgstr ")) {
      key = "msgstr";
      text = unquote(line.slice(7));
    } else if (line.startsWith('"') && key) {
      if (key === "msgid") id += unquote(line);
      else text += unquote(line);
    } else {
      key = null;
    }
  }
  flush();
  return catalog;
}

function say(locale: Locale, english: string): string {
  return CATALOGS.get(locale)?.get(english) ?? english;
}

/** An exact name, as a pattern: a name the catalog fills is matched whole. */
function named(locale: Locale, english: string): RegExp {
  const text = say(locale, english).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${text}$`);
}

// ---------------------------------------------------------------------
// A second factor's code, as an authenticator app computes it (RFC 6238).

function decodeBase32(secret: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  // Padding ("=") is not in the alphabet: skipped below like any other.
  for (const char of secret.toUpperCase()) {
    const index = alphabet.indexOf(char);
    if (index === -1) continue;
    bits += index.toString(2).padStart(5, "0");
  }
  const bytes: number[] = [];
  for (let at = 0; at + 8 <= bits.length; at += 8) {
    bytes.push(Number.parseInt(bits.slice(at, at + 8), 2));
  }
  return Buffer.from(bytes);
}

function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const digest = createHmac("sha1", decodeBase32(secret))
    .update(counter)
    .digest();
  const offset = (digest.at(-1) ?? 0) & 0x0f;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, "0");
}

// ---------------------------------------------------------------------
// What was made, kept between runs.

type Account = {
  email: string;
  name: string;
  secret?: string;
  storage?: string;
};

type Made = {
  url: string;
  admin?: Account;
  member?: Account;
  seeded?: Seeded;
};

type Seeded = {
  projectsBase: string;
  tasksTable: string;
  projectsTable: string;
  sitesTable: string;
  emptyTable: string;
  views: Record<string, { tableId: string; viewId: string }>;
  taskRow: string;
  clientBase?: string;
  clientTable?: string;
  dashboard: string;
  group?: string;
  memberId?: string;
  shareToken?: string;
  formToken?: string;
};

const stateDir = resolve(webRoot, "node_modules/.shots");
const statePath = resolve(stateDir, "state.json");

function readMade(): Made {
  if (!existsSync(statePath)) return { url: appUrl };
  const made = JSON.parse(readFileSync(statePath, "utf8")) as Made;
  return made.url === appUrl ? made : { url: appUrl };
}

function keep(made: Made): void {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(made, null, 2)}\n`);
}

// ---------------------------------------------------------------------
// Calls to the app's API, made from a signed-in page as the app makes them.

type Reply = { status: number; body: unknown };

async function call(
  page: Page,
  path: string,
  input: unknown,
  method: "query" | "mutation" = "mutation",
): Promise<unknown> {
  const reply: Reply = await page.evaluate(
    async ([path, input, method]) => {
      const response =
        method === "query"
          ? await fetch(
              `/trpc/${path}${input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`}`,
            )
          : await fetch(`/trpc/${path}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(input),
            });
      return {
        status: response.status,
        body: (await response.json()) as unknown,
      };
    },
    [path, input, method] as const,
  );
  if (reply.status !== 200) {
    throw new Error(
      `${path}: ${String(reply.status)} ${JSON.stringify(reply.body).slice(0, 400)}`,
    );
  }
  return (reply.body as { result?: { data?: unknown } }).result?.data;
}

// ---------------------------------------------------------------------
// Accounts.

async function newContext(
  browser: Browser,
  setting: {
    width: number;
    theme: Theme;
    locale: Locale;
    storage?: string;
    address?: string;
  },
): Promise<BrowserContext> {
  const height = setting.width <= 480 ? 844 : setting.width <= 1100 ? 768 : 900;
  const context = await browser.newContext({
    baseURL: appUrl,
    ignoreHTTPSErrors: true,
    viewport: { width: setting.width, height },
    deviceScaleFactor: 1,
    colorScheme: setting.theme,
    reducedMotion: "reduce",
    locale: BROWSER_TAGS[setting.locale],
    timezoneId: "Europe/Paris",
    ...(setting.storage
      ? { storageState: JSON.parse(setting.storage) as never }
      : {}),
    // Sign-ups and sign-ins are counted per address: this run's own.
    extraHTTPHeaders: { "x-forwarded-for": setting.address ?? "198.51.100.77" },
  });
  await context.addInitScript(
    ({ theme, locale }) => {
      if (window.origin === "null") return;
      window.localStorage.setItem("tableurdb_theme", theme);
      window.localStorage.setItem("tableurdb_locale", locale);
      window.localStorage.setItem("tableurdb_grid_tips", "hidden");
      window.localStorage.setItem("tableurdb_product_tour", "done");
    },
    { theme: setting.theme, locale: setting.locale },
  );
  return context;
}

function installToken(): string {
  const printed = execFileSync(
    "pnpm", // NOSONAR: a developer's own tool
    ["--silent", "--filter", "@tableurdb/api", "cli", "install-token"],
    { cwd: repoRoot, encoding: "utf8", env: process.env },
  );
  return printed.split("\n")[0]?.trim() ?? "";
}

async function mailedLink(to: string): Promise<string> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const search = await fetch(
      `${mailApi}/search?query=${encodeURIComponent(`to:"${to}"`)}`,
    );
    const { messages } = (await search.json()) as {
      messages: Array<{ ID: string }>;
    };
    for (const message of messages) {
      const read = await fetch(`${mailApi}/message/${message.ID}`);
      const { Text } = (await read.json()) as { Text: string };
      const found = /\/signup\/[A-Za-z0-9_-]{43}/.exec(Text)?.[0];
      if (found) return found;
    }
    if (Date.now() > deadline) throw new Error(`no link mailed to ${to}`);
    await new Promise((done) => setTimeout(done, 500));
  }
}

async function enableTotp(page: Page): Promise<string> {
  await page
    .getByRole("button", { name: "Set up an authenticator app" })
    .click();
  const key = page.getByLabel("Setup key");
  await key.waitFor();
  const secret = await key.inputValue();
  await page.getByLabel("Code shown by the app").fill(totp(secret));
  await page.getByRole("button", { name: "Confirm the code" }).click();
  await page.getByRole("button", { name: "I saved the codes" }).click();
  return secret;
}

/** A new account, by the sign-up page: with the token when it is the first. */
async function signUp(
  browser: Browser,
  account: { email: string; name: string },
  address: string,
): Promise<{ context: BrowserContext; page: Page; first: boolean }> {
  const context = await newContext(browser, {
    width: 1440,
    theme: "light",
    locale: "en",
    address,
  });
  const page = await context.newPage();
  await page.goto("/signup");
  await page.getByLabel("Email").waitFor();
  const token = page.getByLabel("Install token");
  const first = await token.isVisible();
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Display name").fill(account.name);
  await page.getByLabel("Password").fill(PASSWORD);
  if (first) await token.fill(installToken());
  await page.getByRole("button", { name: "Create an account" }).click();
  if (!first) {
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    await page.goto(await mailedLink(account.email));
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create my account" }).click();
  }
  await page.waitForURL(/\/welcome/);
  await page.getByRole("list", { name: "Steps" }).waitFor();
  return { context, page, first };
}

async function withDatabase<T>(work: (client: pg.Client) => Promise<T>) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL names the instance's database");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** The cluster's first role, which may make a client's role and database. */
function clusterUrl(): URL {
  const url = new URL(process.env.DATABASE_URL ?? "");
  url.username = "postgres";
  return url;
}

const MAKE_ADMINISTRATOR = `
  with who as (
    select id, set_config('tableurdb.user_id', id::text, true) as said
    from users where email = $1
  )
  insert into attributions (user_id, scope, instance_role)
  select id, 'instance', 'administrator' from who where said is not null
  on conflict (user_id, instance_role) where instance_role is not null
  do nothing`;

async function ensureAdmin(browser: Browser, made: Made): Promise<Account> {
  if (made.admin?.storage) return made.admin;
  const admin: Account = {
    email: `shots-admin-${Date.now().toString(36)}@example.com`,
    name: "Avery Martin",
  };
  const { context, page, first } = await signUp(
    browser,
    admin,
    "198.51.100.71",
  );
  if (!first) {
    await withDatabase((client) =>
      client.query(MAKE_ADMINISTRATOR, [admin.email]),
    );
    await page.reload();
  }
  admin.secret = await enableTotp(page);
  admin.storage = JSON.stringify(await context.storageState());
  await context.close();
  made.admin = admin;
  keep(made);
  return admin;
}

async function ensureMember(browser: Browser, made: Made): Promise<Account> {
  if (made.member?.storage) return made.member;
  const member: Account = {
    email: `shots-member-${Date.now().toString(36)}@example.com`,
    name: "Sam Rivera",
  };
  const { context, page } = await signUp(browser, member, "198.51.100.72");
  member.secret = await enableTotp(page);
  // Thirty bases: how the navigation holds many.
  const names = [
    "Budget",
    "Clients",
    "Contracts",
    "Deliveries",
    "Equipment",
    "Events",
    "Facilities",
    "Grants",
    "Hiring",
    "Incidents",
    "Inventory",
    "Invoices",
    "Leads",
    "Library",
    "Maintenance",
    "Marketing",
    "Orders",
    "Partners",
    "Payroll",
    "Projects",
    "Purchases",
    "Quality",
    "Research",
    "Returns",
    "Sales",
    "Shipping",
    "Suppliers",
    "Support",
    "Training",
    "Travel",
  ];
  for (const name of names) {
    await call(page, "catalog.createBase", { name });
  }
  member.storage = JSON.stringify(await context.storageState());
  await context.close();
  made.member = member;
  keep(made);
  return member;
}

// ---------------------------------------------------------------------
// The sample data.

type Catalog = {
  bases: Array<{ id: string; name: string }>;
  tables: Array<{
    id: string;
    baseId: string;
    name: string;
    columns: Array<{ name: string; label: string; fieldType: string }>;
  }>;
};

type Listed = Array<{
  id: string;
  name: string;
  tables: Array<{
    id: string;
    name: string;
    engine?: {
      table?: {
        columns?: Array<{ name: string; label: string; fieldType: string }>;
      };
    };
  }>;
}>;

async function catalog(page: Page): Promise<Catalog> {
  const listed = (await call(
    page,
    "catalog.list",
    undefined,
    "query",
  )) as Listed;
  return {
    bases: listed.map((base) => ({ id: base.id, name: base.name })),
    tables: listed.flatMap((base) =>
      base.tables.map((table) => ({
        id: table.id,
        baseId: base.id,
        name: table.name,
        columns: table.engine?.table?.columns ?? [],
      })),
    ),
  };
}

/** A base made once: a run stopped half-way does not make it twice. */
async function ensureBase(page: Page, name: string, template?: string) {
  const found = (await catalog(page)).bases.find((base) => base.name === name);
  if (found) return found.id;
  const made = (await call(page, "catalog.createBase", {
    name,
    ...(template ? { template } : {}),
  })) as { id?: string; baseId?: string };
  return made.id ?? made.baseId ?? "";
}

async function views(
  page: Page,
  tableId: string,
): Promise<Array<{ id: string; name: string; viewType: string }>> {
  const answer = (await call(page, "catalog.views", { tableId }, "query")) as
    | Array<{ id: string; name: string; viewType: string }>
    | { views: Array<{ id: string; name: string; viewType: string }> };
  return Array.isArray(answer) ? answer : answer.views;
}

async function seed(
  browser: Browser,
  made: Made,
  admin: Account,
): Promise<Seeded> {
  if (made.seeded) return made.seeded;
  const context = await newContext(browser, {
    width: 1440,
    theme: "light",
    locale: "en",
    storage: admin.storage,
  });
  const page = await context.newPage();
  await page.goto("/");
  await page.waitForLoadState("networkidle");

  for (const [template, name] of [
    ["projects", "Product launch"],
    ["crm", "Sales"],
    ["inventory", "Warehouse"],
    ["bugs", "Support desk"],
    ["events", "Conferences"],
    ["hiring", "Recruiting"],
  ] as const) {
    await ensureBase(page, name, template);
  }
  let list = await catalog(page);
  const base = (name: string) => {
    const found = list.bases.find((item) => item.name === name);
    if (!found) throw new Error(`no base ${name}`);
    return found.id;
  };
  const table = (baseId: string, name: string) => {
    const found = list.tables.find(
      (item) => item.baseId === baseId && item.name === name,
    );
    if (!found) {
      const names = list.tables
        .filter((item) => item.baseId === baseId)
        .map((item) => item.name);
      throw new Error(`no table ${name} in ${names.join(", ")}`);
    }
    return found;
  };
  const projectsBase = base("Product launch");
  const tasks = table(projectsBase, "Tasks");
  const projects = table(projectsBase, "Projects");
  const column = (of: typeof tasks, type: string) =>
    of.columns.find((item) => item.fieldType === type)?.name;

  // A table of places, for the map; and an empty one.
  const hasTable = (name: string) =>
    list.tables.some(
      (item) => item.baseId === projectsBase && item.name === name,
    );
  const newVenues = !hasTable("Venues");
  if (newVenues) {
    await call(page, "catalog.createTable", {
      baseId: projectsBase,
      name: "Venues",
      columns: [
        { name: "venue", label: "Venue", fieldType: "text" },
        { name: "city", label: "City", fieldType: "text" },
        { name: "latitude", label: "Latitude", fieldType: "number" },
        { name: "longitude", label: "Longitude", fieldType: "number" },
      ],
    });
  }
  if (!hasTable("Ideas")) {
    await call(page, "catalog.createTable", {
      baseId: projectsBase,
      name: "Ideas",
      columns: [{ name: "idea", label: "Idea", fieldType: "text" }],
    });
  }
  list = await catalog(page);
  const sites = table(projectsBase, "Venues");
  const empty = table(projectsBase, "Ideas");
  const places = [
    ["Hall A", "Lyon", 45.764, 4.8357],
    ["Dock 3", "Nantes", 47.2184, -1.5536],
    ["Studio 9", "Lille", 50.6292, 3.0573],
    ["Pier 2", "Marseille", 43.2965, 5.3698],
    ["Annex", "Bordeaux", 44.8378, -0.5792],
  ] as const;
  for (const [venue, city, latitude, longitude] of newVenues ? places : []) {
    await call(page, "rows.insert", {
      tableId: sites.id,
      values: { venue, city, latitude, longitude },
    });
  }

  // Every kind of view, each on a table it suits.
  const made8: Seeded["views"] = {};
  const ensureView = async (
    key: string,
    of: { id: string },
    viewType: string,
    name: string,
    config?: Record<string, unknown>,
  ) => {
    const existing = (await views(page, of.id)).find(
      (view) =>
        view.viewType === viewType && (key !== "grouped" || view.name === name),
    );
    if (existing && key !== "grouped") {
      made8[key] = { tableId: of.id, viewId: existing.id };
      return;
    }
    const created = (await call(page, "catalog.createView", {
      tableId: of.id,
      name,
      viewType,
      ...(config ? { config } : {}),
    })) as { id: string };
    made8[key] = { tableId: of.id, viewId: created.id };
  };
  const statusColumn = column(tasks, "single_select") ?? "status";
  const dueColumn = column(tasks, "date") ?? "due_date";
  const estimateColumn = column(tasks, "number") ?? "estimation";
  await ensureView("grid", tasks, "grid", "Grid");
  await ensureView("form", tasks, "form", "Request a task");
  await ensureView("kanban", tasks, "kanban", "Board", {
    stackColumn: statusColumn,
  });
  await ensureView("gallery", tasks, "gallery", "Cards");
  await ensureView("list", tasks, "list", "List");
  await ensureView("calendar", tasks, "calendar", "Due dates", {
    startColumn: dueColumn,
  });
  await ensureView("timeline", projects, "timeline", "Timeline");
  await ensureView("map", sites, "map", "Map", {
    latitudeColumn: "latitude",
    longitudeColumn: "longitude",
  });
  await ensureView("grouped", tasks, "grid", "By status", {
    description: "Tasks by status, the estimate summed: the weekly review.",
    groupBy: [{ column: statusColumn, direction: "asc" }],
    aggregations: { [estimateColumn]: "sum" },
  });

  // Enough rows to fill a page: what a table looks like in use.
  const before = (await call(
    page,
    "rows.read",
    { tableId: tasks.id, limit: 50 },
    "query",
  )) as {
    rows: unknown[];
  };
  if (before.rows.length < 10) {
    const statuses = (
      tasks.columns.find((item) => item.name === statusColumn) as
        { config?: { options?: Array<{ name: string }> } } | undefined
    )?.config?.options?.map((option) => option.name) ?? [
      "To do",
      "In progress",
      "In review",
      "Done",
    ];
    const work = [
      "Book the venue",
      "Print badges",
      "Brief the speakers",
      "Order catering",
      "Test the projector",
      "Send the invitations",
      "Plan the seating",
      "Record the keynote",
      "Translate the slides",
      "Set up the stands",
      "Check the insurance",
      "Hire photographers",
      "Write the press release",
      "Order the signage",
      "Plan the after-party",
      "Collect feedback forms",
      "Pay the suppliers",
      "Ship the banners",
      "Rehearse the opening",
      "Confirm the hotel rooms",
      "Prepare the welcome packs",
      "Test the Wi-Fi",
      "Train the volunteers",
      "Close the budget",
    ];
    const today = new Date();
    for (const [index, task] of work.entries()) {
      const due = new Date(today.getTime() + (index - 6) * 86_400_000);
      const values: Record<string, unknown> = {
        [tasks.columns[0]?.name ?? "task"]: task,
        [dueColumn]: due.toISOString().slice(0, 10),
        [estimateColumn]: (index % 7) + 1,
      };
      const status = statuses[index % Math.max(statuses.length, 1)];
      if (status) values[statusColumn] = status;
      await call(page, "rows.insert", { tableId: tasks.id, values });
    }
  }

  // A row with a conversation and a history.
  const read = (await call(
    page,
    "rows.read",
    { tableId: tasks.id, limit: 5 },
    "query",
  )) as { rows: Array<{ id: string }> };
  const taskRow = read.rows[0]?.id ?? "";
  await call(page, "rows.addComment", {
    tableId: tasks.id,
    rowId: taskRow,
    body: "Can we move this to next week? The supplier confirmed Thursday.",
  });
  await call(page, "rows.addComment", {
    tableId: tasks.id,
    rowId: taskRow,
    body: "Fine by me, I updated the estimate.",
  });
  await call(page, "rows.updateMany", {
    tableId: tasks.id,
    updates: [{ rowId: taskRow, values: { [estimateColumn]: 6 } }],
  }).catch((error: unknown) => {
    console.warn(`shots: no second version of the row: ${String(error)}`);
  });

  // An automation, a dashboard, two links that open a view to anyone.
  await call(page, "automations.create", {
    tableId: tasks.id,
    name: "Start what is assigned",
    enabled: true,
    trigger: { type: "row_created" },
    actions: [{ type: "update_record", values: { [estimateColumn]: "1" } }],
  }).catch((error: unknown) => {
    console.warn(`shots: no automation: ${String(error)}`);
  });
  const dashboard = (await call(page, "dashboards.create", {
    baseId: projectsBase,
    name: "Launch overview",
  })) as { id: string };
  await call(page, "dashboards.upsertWidget", {
    dashboardId: dashboard.id,
    title: "Hours by status",
    kind: "chart",
    x: 0,
    y: 0,
    w: 6,
    h: 4,
    config: {
      tableId: tasks.id,
      groupBy: statusColumn,
      chartType: "bar",
      fn: "sum",
      column: estimateColumn,
    },
  }).catch((error: unknown) => {
    console.warn(`shots: no chart: ${String(error)}`);
  });
  await call(page, "dashboards.upsertWidget", {
    dashboardId: dashboard.id,
    title: "Estimated hours",
    kind: "metric",
    x: 6,
    y: 0,
    w: 3,
    h: 2,
    config: { tableId: tasks.id, column: estimateColumn, fn: "sum" },
  }).catch((error: unknown) => {
    console.warn(`shots: no metric: ${String(error)}`);
  });
  const share = (await call(page, "catalog.createShare", {
    viewId: made8.grid?.viewId,
  }).catch(() => null)) as { token?: string } | null;
  const formShare = (await call(page, "catalog.createShare", {
    viewId: made8.form?.viewId,
  }).catch(() => null)) as { token?: string } | null;

  const seeded: Seeded = {
    projectsBase,
    tasksTable: tasks.id,
    projectsTable: projects.id,
    sitesTable: sites.id,
    emptyTable: empty.id,
    views: made8,
    taskRow,
    dashboard: dashboard.id,
    ...(share?.token ? { shareToken: share.token } : {}),
    ...(formShare?.token ? { formToken: formShare.token } : {}),
  };

  // Administration: a group with the second account in it, and a client's
  // database shown in a base.
  await call(page, "admin.stepUp", { password: PASSWORD });
  const member = made.member;
  const memberId = member
    ? await withDatabase(async (client) => {
        const found = await client.query<{ id: string }>(
          "select id from users where email = $1",
          [member.email],
        );
        return found.rows[0]?.id;
      })
    : undefined;
  if (memberId) seeded.memberId = memberId;
  try {
    const group = (await call(page, "admin.groups.create", {
      displayName: "Field team",
      description: "People who run the venues on the day",
    })) as { id: string };
    seeded.group = group.id;
    if (memberId) {
      await call(page, "admin.groups.addMember", {
        groupId: group.id,
        userId: memberId,
      });
    }
  } catch (error) {
    console.warn(`shots: no group: ${String(error)}`);
  }
  try {
    const client = await clientDatabase();
    await ensureBase(page, "Accounting");
    list = await catalog(page);
    const clientBase = base("Accounting");
    const source = (await call(page, "admin.sources.create", {
      name: "Accounting server",
      engine: "postgres",
      host: client.host,
      port: client.port,
      database: client.database,
      username: client.username,
      password: client.password,
      allowPlaintext: true,
    })) as { id: string };
    const exposed = (await call(page, "admin.sources.expose", {
      sourceId: source.id,
      baseId: clientBase,
      tables: [{ schema: "public", name: "invoices" }],
    })) as { tableIds: string[] };
    seeded.clientBase = clientBase;
    const clientTable = exposed.tableIds[0];
    if (clientTable) seeded.clientTable = clientTable;
  } catch (error) {
    console.warn(`shots: no client table: ${String(error)}`);
  }

  await context.close();
  made.seeded = seeded;
  keep(made);
  return seeded;
}

/** A client's own database beside the instance's, with an account of its own. */
async function clientDatabase() {
  const control = clusterUrl();
  const database = "shots_accounting";
  const username = "shots_reader";
  const password = "reader-password-shots"; // NOSONAR: made up, a throwaway database
  const admin = new pg.Client({ connectionString: control.toString() });
  await admin.connect();
  try {
    const exists = await admin.query(
      "select 1 from pg_database where datname = $1",
      [database],
    );
    if (exists.rowCount === 0) {
      await admin.query(`create role ${username} login password '${password}'`);
      await admin.query(`create database ${database}`);
      const url = new URL(control);
      url.pathname = `/${database}`;
      const client = new pg.Client({ connectionString: url.toString() });
      await client.connect();
      await client.query(`
        create type invoice_status as enum ('draft', 'sent', 'paid');
        create table customers (id serial primary key, name varchar(120) not null);
        create table invoices (
          id bigint primary key,
          customer_id int references customers(id),
          issued_on date not null,
          amount numeric(14,2),
          status invoice_status not null default 'draft'
        );
        insert into customers (name) values
          ('Northwind Studio'), ('Blue Harbor'), ('Meadow & Co');
        insert into invoices values
          (1001, 1, '2026-10-02', 1200.50, 'paid'),
          (1002, 1, '2026-10-19', 860.00, 'sent'),
          (1003, 2, '2026-11-03', 72.25, 'draft'),
          (1004, 3, '2026-11-12', 4310.00, 'sent'),
          (1005, 2, '2026-11-28', 515.90, 'paid');
        grant select on customers, invoices to ${username};
      `);
      await client.end();
    }
  } finally {
    await admin.end();
  }
  return {
    host: control.hostname,
    port: Number(control.port || "5432"),
    database,
    username,
    password,
  };
}

// ---------------------------------------------------------------------
// The screens.

type Screen = {
  id: string;
  who: Who;
  /** Captured whole, past the window's height. */
  full?: boolean;
  /** The narrowest window the screen is offered at, when it has one. */
  minWidth?: number;
  /** Taken while the page still waits: nothing settles first. */
  waiting?: boolean;
  open: (page: Page, locale: Locale) => Promise<void>;
};

function screens(seeded: Seeded, adminPages: string[]): Screen[] {
  const base = `/b/${seeded.projectsBase}`;
  const table = (key: string) => {
    const view = seeded.views[key];
    return view ? `${base}/t/${view.tableId}/${view.viewId}` : base;
  };
  const tasks = `${base}/t/${seeded.tasksTable}`;
  const go = (path: string) => async (page: Page) => {
    await page.goto(path);
  };
  // A page whose calls to the procedures named are never answered, taken
  // once it draws, in the shell's main, the shape it waits with (`shape`,
  // what the page's own `Loading` holds: rows by default), not the one
  // of its code still loading. With `from`,
  // that page is opened and settled first, and the app then moves to the
  // page itself on its own, as a click would: what the shell read stays.
  const held =
    (path: string, procedures: string[], from?: string, shape = ".h-10") =>
    async (page: Page) => {
      if (from) {
        await page.goto(from);
        await settle(page);
      }
      await page.route("**/trpc/**", async (route) => {
        const called = new URL(route.request().url()).pathname
          .replace(/^\/trpc\//, "")
          .split(",");
        if (called.some((name) => procedures.includes(name))) return;
        // A first page's read answers who asks alone here: what it holds
        // beside (the bases, a table's first reads) is then asked for by
        // the page, and held as any read named.
        const first = called.indexOf("firstPage.read");
        if (first === -1) {
          await route.fallback();
          return;
        }
        const response = await route.fetch();
        const answers = (await response.json()) as Array<{
          result?: { data?: { session: unknown } };
        }>;
        const whole = answers[first]?.result?.data;
        if (whole) {
          answers[first] = { result: { data: { session: whole.session } } };
        }
        await route.fulfill({ response, json: answers });
      });
      if (from) {
        await page.evaluate((to) => {
          window.history.pushState({}, "", to);
          window.dispatchEvent(new PopStateEvent("popstate"));
        }, path);
      } else {
        await page.goto(path);
      }
      await page.locator(`main [aria-busy="true"] ${shape}`).first().waitFor();
    };
  const openFrom =
    (path: string, steps: (page: Page, locale: Locale) => Promise<void>) =>
    async (page: Page, locale: Locale) => {
      await page.goto(path);
      await settle(page);
      await steps(page, locale);
    };
  // The table's bar holds its data and its rules in two named menus.
  const moreActions = (item: string) =>
    openFrom(table("grid"), async (page, locale) => {
      const menu = ["Automations", "Status circuit"].includes(item)
        ? "Rules"
        : "Data";
      await page.getByRole("button", { name: named(locale, menu) }).click();
      await page.getByRole("menuitem", { name: named(locale, item) }).click();
    });
  // A file read into the import's page: its fields' step.
  const importFields = async (page: Page, locale: Locale) => {
    await moreActions("Import a file")(page, locale);
    await page
      .getByRole("main")
      .locator('input[type="file"]')
      .setInputFiles({
        name: "tasks.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          "Task,Status,Due date,Estimate (h)\nBook the venue,Done,2026-12-01,3\nPrint badges,To do,2026-12-09,5\nBrief the speakers,In progress,2026-12-11,2\n",
        ),
      });
    await page
      .getByRole("button", { name: named(locale, "See the preview") })
      .waitFor({ timeout: 90_000 });
  };
  const list: Screen[] = [
    // The controls' gallery (/dev/ui): every state of every shared
    // control, a hover and a focus forced where the page asks for them.
    {
      id: "ui-gallery",
      who: "nobody",
      full: true,
      open: async (page) => {
        await page.goto("/dev/ui");
        await settle(page);
        await forceStates(page);
      },
    },
    {
      id: "ui-gallery-menu",
      who: "nobody",
      open: async (page) => {
        await page.goto("/dev/ui");
        await settle(page);
        await page.getByRole("button", { name: "Open a menu" }).click();
      },
    },
    {
      id: "ui-gallery-dialog",
      who: "nobody",
      open: async (page) => {
        await page.goto("/dev/ui");
        await settle(page);
        await page.getByRole("button", { name: "Open a dialog" }).click();
      },
    },
    { id: "auth-sign-in", who: "nobody", open: go("/login") },
    { id: "auth-sign-up", who: "nobody", open: go("/signup") },
    { id: "welcome", who: "admin", full: true, open: go("/welcome") },
    { id: "home", who: "admin", full: true, open: go("/") },
    { id: "home-thirty-bases", who: "member", open: go("/") },
    { id: "base-home", who: "admin", full: true, open: go(base) },
    { id: "view-grid", who: "admin", open: go(table("grid")) },
    { id: "view-form", who: "admin", open: go(table("form")) },
    { id: "view-kanban", who: "admin", open: go(table("kanban")) },
    { id: "view-gallery", who: "admin", open: go(table("gallery")) },
    { id: "view-list", who: "admin", open: go(table("list")) },
    { id: "view-calendar", who: "admin", open: go(table("calendar")) },
    { id: "view-timeline", who: "admin", open: go(table("timeline")) },
    { id: "view-map", who: "admin", open: go(table("map")) },
    { id: "grid-grouped-summary", who: "admin", open: go(table("grouped")) },
    {
      id: "client-table",
      who: "admin",
      open: go(
        seeded.clientTable && seeded.clientBase
          ? `/b/${seeded.clientBase}/t/${seeded.clientTable}`
          : base,
      ),
    },
    {
      id: "empty-table",
      who: "admin",
      open: go(`${base}/t/${seeded.emptyTable}`),
    },
    {
      id: "row-panel-fields",
      who: "admin",
      open: go(`${table("grid")}?row=${seeded.taskRow}`),
    },
    {
      id: "row-panel-comments",
      who: "admin",
      open: openFrom(
        `${table("grid")}?row=${seeded.taskRow}`,
        async (page, locale) => {
          await page
            .getByRole("tab", { name: named(locale, "Comments") })
            .click();
        },
      ),
    },
    {
      id: "row-panel-history",
      who: "admin",
      open: openFrom(
        `${table("grid")}?row=${seeded.taskRow}`,
        async (page, locale) => {
          await page
            .getByRole("tab", { name: named(locale, "History") })
            .click();
        },
      ),
    },
    {
      id: "field-settings",
      who: "admin",
      // Under 768 px the grid is drawn as cards: no header, no field menu.
      minWidth: 768,
      open: openFrom(table("grid"), async (page, locale) => {
        await page
          .getByRole("button", {
            name: new RegExp(
              say(locale, "{name} field menu").replace("{name}", ".+"),
            ),
          })
          .nth(1)
          .click();
        await page
          .getByRole("menuitem", { name: named(locale, "Edit field") })
          .click();
      }),
    },
    {
      id: "filter-open",
      who: "admin",
      open: openFrom(table("grid"), async (page, locale) => {
        await page
          .getByRole("button", { name: named(locale, "Filter") })
          .click();
      }),
    },
    // The list of fields, where a field's settings open in every view and
    // on a phone; under 1280 px it waits behind the view's settings.
    {
      id: "fields-list",
      who: "admin",
      open: openFrom(table("grid"), async (page, locale) => {
        const folded = page.getByRole("button", {
          name: named(locale, "View settings"),
        });
        if (await folded.isVisible()) await folded.click();
        await page
          .getByRole("button", { name: named(locale, "Fields") })
          .click();
      }),
    },
    {
      id: "share",
      who: "admin",
      open: openFrom(table("grid"), async (page, locale) => {
        await page
          .getByRole("button", { name: named(locale, "View actions") })
          .first()
          .click();
        await page
          .getByRole("menuitem", { name: named(locale, "Share view") })
          .click();
      }),
    },
    // An import is a page of steps: the file, its fields, the preview.
    { id: "import-1-file", who: "admin", open: moreActions("Import a file") },
    {
      id: "import-2-fields",
      who: "admin",
      full: true,
      open: async (page, locale) => {
        await importFields(page, locale);
      },
    },
    {
      id: "import-3-preview",
      who: "admin",
      full: true,
      open: async (page, locale) => {
        await importFields(page, locale);
        await page
          .getByRole("button", { name: named(locale, "See the preview") })
          .click();
        await page
          .getByRole("button", {
            name: new RegExp(
              `^${say(locale, "Import {0, plural, one {# row} other {# rows}}").split("{")[0] ?? ""}\\d`,
            ),
          })
          .waitFor();
      },
    },
    {
      id: "automations",
      who: "admin",
      full: true,
      open: moreActions("Automations"),
    },
    {
      id: "status-circuit",
      who: "admin",
      full: true,
      open: moreActions("Status circuit"),
    },
    { id: "row-trash", who: "admin", open: moreActions("Row trash") },
    // A new base: where it starts, then its name and what it keeps.
    {
      id: "new-base",
      who: "admin",
      full: true,
      open: openFrom("/", async (page, locale) => {
        await page
          .getByRole("main")
          .getByRole("button", { name: named(locale, "New base") })
          .click();
      }),
    },
    {
      id: "new-base-2-name",
      who: "admin",
      open: openFrom("/", async (page, locale) => {
        await page
          .getByRole("main")
          .getByRole("button", { name: named(locale, "New base") })
          .click();
        await page
          .getByRole("main")
          .getByRole("radio", { name: new RegExp(`^${say(locale, "Events")}`) })
          .click();
        await page.getByRole("button", { name: named(locale, "Next") }).click();
        await page.getByLabel(named(locale, "Base name")).waitFor();
      }),
    },
    {
      id: "command-palette",
      who: "admin",
      open: openFrom(tasks, async (page) => {
        await page.keyboard.press("Control+k");
      }),
    },
    // The table's data and its rules, two named menus of its bar.
    {
      id: "table-data-menu",
      who: "admin",
      open: openFrom(tasks, async (page, locale) => {
        await page.getByRole("button", { name: named(locale, "Data") }).click();
      }),
    },
    {
      id: "table-rules-menu",
      who: "admin",
      open: openFrom(tasks, async (page, locale) => {
        await page
          .getByRole("button", { name: named(locale, "Rules") })
          .click();
      }),
    },
    {
      id: "shortcuts",
      who: "admin",
      open: openFrom(tasks, async (page) => {
        await page.keyboard.press("Shift+?");
      }),
    },
    { id: "dashboards", who: "admin", open: go(`${base}/dashboards`) },
    {
      id: "dashboard",
      who: "admin",
      full: true,
      open: go(`${base}/dashboards/${seeded.dashboard}`),
    },
    {
      id: "dashboard-widget-add",
      who: "admin",
      open: openFrom(
        `${base}/dashboards/${seeded.dashboard}`,
        async (page, locale) => {
          await page
            .getByRole("button", { name: named(locale, "Edit") })
            .click();
          await page
            .getByRole("button", { name: named(locale, "Add a widget") })
            .click();
        },
      ),
    },
    {
      id: "base-settings",
      who: "admin",
      full: true,
      open: go(`${base}/settings`),
    },
    {
      id: "base-activity",
      who: "admin",
      full: true,
      open: go(`${base}/activity`),
    },
    {
      id: "base-diagram",
      who: "admin",
      full: true,
      open: go(`${base}/diagram`),
    },
    { id: "base-api", who: "admin", full: true, open: go(`${base}/api`) },
    { id: "account-settings", who: "admin", full: true, open: go("/settings") },
    ...adminPages.map((path) => ({
      id: `admin${path.slice("/admin".length).replaceAll("/", "-") || "-overview"}`,
      who: "admin" as const,
      full: true,
      open: go(path),
    })),
    // A setting saved says so beside it, not in a toast: the language
    // chosen away and back, so that nothing else a screen shows changes.
    {
      id: "admin-setting-saved",
      who: "admin",
      open: openFrom("/admin/instance", async (page, locale) => {
        await call(page, "admin.stepUp", { password: PASSWORD });
        const language = page.getByLabel(say(locale, "Default language"), {
          exact: true,
        });
        const kept = await language.inputValue();
        for (const choice of [kept === "fr" ? "en" : "fr", kept]) {
          const saved = page.waitForResponse(
            (response) =>
              response.ok() &&
              response.url().includes("/trpc/admin.updateSettings"),
          );
          await language.selectOption(choice);
          await saved;
        }
        const at = say(locale, "Saved at {time}").replace(" {time}", "");
        await page
          .getByRole("status")
          .filter({ hasText: new RegExp(`^${at} `) })
          .waitFor();
      }),
    },
    // "Find a setting" narrows the rail to what a word reaches.
    {
      id: "admin-find-a-setting",
      who: "admin",
      minWidth: 1280,
      open: openFrom("/admin", async (page, locale) => {
        await page
          .getByRole("navigation", { name: named(locale, "Administration") })
          .getByLabel(say(locale, "Find a setting"))
          .fill("TLS");
      }),
    },
    // A source's connection, on its page, and the tables it offers.
    {
      id: "admin-source-new",
      who: "admin",
      full: true,
      open: go("/admin/sources/new"),
    },
    {
      id: "admin-source-tables",
      who: "admin",
      open: openFrom("/admin/sources", async (page, locale) => {
        await page
          .getByRole("button", { name: named(locale, "Tables") })
          .first()
          .click();
        await page.getByRole("dialog").getByRole("checkbox").first().waitFor();
      }),
    },
    ...(seeded.memberId
      ? [
          {
            id: "admin-account-page",
            who: "admin" as const,
            full: true,
            open: go(`/admin/people/accounts/${seeded.memberId}`),
          },
        ]
      : []),
    ...(seeded.group
      ? [
          {
            id: "admin-group-page",
            who: "admin" as const,
            full: true,
            open: go(`/admin/people/groups/${seeded.group}`),
          },
        ]
      : []),
    {
      id: "admin-base-page",
      who: "admin",
      full: true,
      open: go(`/admin/bases/${seeded.projectsBase}`),
    },
    ...(seeded.shareToken
      ? [
          {
            id: "public-view",
            who: "nobody" as const,
            open: go(`/s/${seeded.shareToken}`),
          },
        ]
      : []),
    ...(seeded.formToken
      ? [
          {
            id: "public-form",
            who: "nobody" as const,
            full: true,
            open: go(`/s/${seeded.formToken}`),
          },
        ]
      : []),
    {
      // What the app tells everyone, every notice at once: the instance's
      // answer is given maintenance and an announcement here, so that no
      // other screen of the run shows them.
      id: "notices",
      who: "admin",
      open: async (page, locale) => {
        await page.route("**/trpc/**", async (route) => {
          const url = new URL(route.request().url());
          const names = url.pathname.replace(/^\/trpc\//, "").split(",");
          const at = names.indexOf("auth.instance");
          if (at < 0) return route.fallback();
          const response = await route.fetch();
          const body = (await response.json()) as unknown;
          const answers = (Array.isArray(body) ? body : [body]) as Array<{
            result?: { data?: Record<string, unknown> };
          }>;
          const data = answers[at]?.result?.data;
          if (data) {
            data.maintenance = true;
            data.banner =
              "The instance is upgraded tonight at ten: save your work before then.";
          }
          await route.fulfill({ response, json: body });
        });
        await page.goto(table("grid"));
        const zone = page.getByRole("status", {
          name: named(locale, "Notices"),
        });
        await zone.getByRole("button", { expanded: false }).click();
      },
    },
    {
      id: "view-description",
      who: "admin",
      open: async (page, locale) => {
        await page.goto(table("grouped"));
        await page
          .getByRole("button", { name: say(locale, "What this view is for") })
          .click();
      },
    },
    {
      id: "state-not-found",
      who: "admin",
      open: go(
        `/b/${seeded.projectsBase}/t/00000000-0000-4000-8000-000000000000`,
      ),
    },
    {
      id: "state-load-failed",
      who: "admin",
      open: async (page) => {
        await page.route("**/trpc/rows.read**", (route) => route.abort());
        await page.goto(table("grid"));
      },
    },
    {
      id: "state-page-crashed",
      who: "admin",
      open: async (page) => {
        // An answer the page cannot read: what a bug in a page meets.
        await page.route("**/trpc/dashboards.get**", (route) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ result: { data: { widgets: 7 } } }),
          }),
        );
        await page.goto(`${base}/dashboards/${seeded.dashboard}`);
      },
    },
    // What a page draws while it waits: the procedures named never answer.
    {
      id: "waiting-home",
      who: "admin",
      waiting: true,
      open: held("/", ["catalog.list"]),
    },
    {
      id: "waiting-table",
      who: "admin",
      waiting: true,
      // The grid draws its own rows' shape (`grid-skeleton.tsx`), a phone its cards'.
      open: held(table("grid"), ["rows.read"], base, ":is(.h-9.w-10, .h-24)"),
    },
    {
      id: "waiting-dashboard",
      who: "admin",
      waiting: true,
      open: held(
        `${base}/dashboards/${seeded.dashboard}`,
        ["dashboards.widgetData"],
        base,
        ".animate-pulse.h-full",
      ),
    },
    {
      id: "waiting-admin-accounts",
      who: "admin",
      waiting: true,
      open: held("/admin/people/accounts", ["admin.users"], "/admin"),
    },
    {
      id: "waiting-admin-settings",
      who: "admin",
      waiting: true,
      open: held(
        "/admin/instance",
        ["admin.settings", "admin.operatorSettings"],
        "/admin",
        ".py-7",
      ),
    },
  ];
  return list;
}

/** The page has stopped moving: no request out, fonts in, a frame drawn. */
/**
 * Draws the states the gallery asks for (`data-force`) as a pointer or a
 * key would: the browser's own :hover and :focus-visible through the
 * DevTools protocol, and React Aria's attributes beside them. The
 * session stays open until the page closes, and the states with it.
 */
async function forceStates(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  const { root } = await session.send("DOM.getDocument", { depth: -1 });
  const controls =
    "button, input, select, textarea, a, [role=checkbox], [role=button], [role=combobox], [role=group], [tabindex]";
  const states = [
    ["hover", ["hover"]],
    ["focus", ["focus", "focus-visible", "focus-within"]],
  ] as const;
  // One control a cell: a date's first part, not all three at once.
  for (const [state, pseudo] of states) {
    const { nodeIds: cells } = await session.send("DOM.querySelectorAll", {
      nodeId: root.nodeId,
      selector: `[data-force="${state}"]`,
    });
    for (const cell of cells) {
      const { nodeId } = await session.send("DOM.querySelector", {
        nodeId: cell,
        selector: controls,
      });
      if (nodeId === 0) continue;
      await session.send("CSS.forcePseudoState", {
        nodeId,
        forcedPseudoClasses: [...pseudo],
      });
    }
  }
  await page.evaluate((selector) => {
    for (const cell of document.querySelectorAll("[data-force]")) {
      const control = cell.querySelector(selector);
      if (!control) continue;
      if (cell.getAttribute("data-force") === "hover") {
        control.setAttribute("data-hovered", "true");
      } else {
        control.setAttribute("data-focused", "true");
        control.setAttribute("data-focus-visible", "true");
        // What holds the focus within: the cell's own control, and the
        // group a date's parts sit in, which draws the ring for them.
        control.setAttribute("data-focus-within", "true");
        cell.firstElementChild?.setAttribute("data-focus-within", "true");
      }
    }
  }, controls);
}

async function settle(page: Page): Promise<void> {
  await page
    .waitForLoadState("networkidle", { timeout: 15_000 })
    .catch(() => undefined);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(350);
}

// ---------------------------------------------------------------------
// The run.

/**
 * Every page of Administration with an address of its own, as its
 * navigation lists them (`useAdminSections`, components/admin): an old
 * address keeps answering when a page moves.
 */
const ADMIN_PAGES = [
  "/admin",
  "/admin/people/accounts",
  "/admin/people/groups",
  "/admin/people/roles",
  "/admin/people/attributes",
  "/admin/people/reviews",
  "/admin/people/sessions",
  "/admin/people/provisioning",
  "/admin/security",
  "/admin/security/relaxed",
  "/admin/connections",
  "/admin/connections/notifications",
  "/admin/connections/api",
  "/admin/connections/applications",
  "/admin/sources",
  "/admin/bases",
  "/admin/sharing",
  "/admin/sharing/webhooks",
  "/admin/trails",
  "/admin/trails/sign-ins",
  "/admin/instance",
  "/admin/instance/identity",
  "/admin/instance/health",
  "/admin/instance/limits",
  "/admin/instance/logs",
  "/admin/instance/support",
];

/**
 * A page whose content scrolls inside the shell is captured whole: the
 * window grows to the tallest scrolling part, up to a limit.
 */
async function captureWhole(page: Page, path: string): Promise<void> {
  const size = page.viewportSize();
  if (!size) return;
  const tallest = await page.evaluate(() =>
    Math.max(
      document.documentElement.scrollHeight,
      // The page's own content: the navigation beside it scrolls apart.
      ...[
        ...(
          document.querySelector("main") ?? document.body
        ).querySelectorAll<HTMLElement>("*"),
        ...document.querySelectorAll<HTMLElement>(
          '[role="dialog"], [role="dialog"] *',
        ),
        ...[
          document.querySelector<HTMLElement>("main")?.parentElement ??
            document.body,
        ],
      ]
        .filter((element) => {
          const overflow = getComputedStyle(element).overflowY;
          return (
            (overflow === "auto" || overflow === "scroll") &&
            element.scrollHeight > element.clientHeight
          );
        })
        .map(
          (element) =>
            element.scrollHeight - element.clientHeight + window.innerHeight,
        ),
    ),
  );
  const height = Math.min(Math.max(tallest, size.height), 6_000);
  await page.setViewportSize({ width: size.width, height });
  await settle(page);
  await page.screenshot({ path });
  await page.setViewportSize(size);
}

async function main(): Promise<void> {
  const browser = await chromium.launch({
    args: ["--ignore-certificate-errors"],
  });
  const made = readMade();
  try {
    const admin = await ensureAdmin(browser, made);
    await ensureMember(browser, made);
    const seeded = await seed(browser, made, admin);
    const adminPages = ADMIN_PAGES;
    // A screen keeps its number in the whole list, so that a run of a few
    // screens files them beside the same screens of a whole run.
    const all = screens(seeded, adminPages)
      .map((screen, index) => ({
        ...screen,
        name: `${String(index + 1).padStart(3, "0")}-${screen.id}`,
      }))
      .filter((screen) => !options.only || options.only(screen.id));
    const failures: string[] = [];
    let count = 0;
    // An account reads one language at a time, in every browser.
    const readIn = async (locale: Locale) => {
      for (const account of [made.admin, made.member]) {
        if (!account?.storage) continue;
        const context = await newContext(browser, {
          width: 1440,
          theme: "light",
          locale,
          storage: account.storage,
        });
        const page = await context.newPage();
        await page.goto("/");
        await call(page, "auth.setLanguage", { locale });
        await context.close();
      }
    };
    // Variants side by side, each in its own contexts.
    const shoot = async ({
      locale,
      theme,
      width,
    }: {
      locale: Locale;
      theme: Theme;
      width: number;
    }) => {
      const variant = `${locale}-${theme}-${String(width)}`;
      const folder = resolve(options.out, variant);
      mkdirSync(folder, { recursive: true });
      const contexts = new Map<Who, BrowserContext>();
      const contextFor = async (who: Who) => {
        let context = contexts.get(who);
        if (!context) {
          const account =
            who === "admin"
              ? made.admin
              : who === "member"
                ? made.member
                : undefined;
          context = await newContext(browser, {
            width,
            theme,
            locale,
            ...(account?.storage ? { storage: account.storage } : {}),
          });
          contexts.set(who, context);
        }
        return context;
      };
      for (const screen of all) {
        if (screen.minWidth && width < screen.minWidth) continue;
        const context = await contextFor(screen.who);
        const page = await context.newPage();
        const name = screen.name;
        try {
          await screen.open(page, locale);
          await (screen.waiting
            ? page.evaluate(() => document.fonts.ready.then(() => undefined))
            : settle(page));
        } catch (error) {
          failures.push(
            `${variant} ${screen.id}: ${String(error).split("\n")[0] ?? ""}`,
          );
        }
        const path = resolve(folder, `${name}.png`);
        await (
          screen.full ? captureWhole(page, path) : page.screenshot({ path })
        ).catch((error: unknown) => {
          failures.push(
            `${variant} ${screen.id}: no picture: ${String(error)}`,
          );
        });
        await page.close();
        count += 1;
      }
      for (const context of contexts.values()) await context.close();
      console.log(`shots: ${variant} done`);
    };
    for (const locale of options.locales) {
      await readIn(locale);
      const variants = options.themes.flatMap((theme) =>
        options.widths.map((width) => ({ locale, theme, width })),
      );
      let next = 0;
      await Promise.all(
        Array.from(
          { length: Math.min(options.jobs, variants.length) },
          async () => {
            while (next < variants.length) {
              const variant = variants[next];
              next += 1;
              if (variant) await shoot(variant);
            }
          },
        ),
      );
    }
    writeIndex(
      options.out,
      all.map((screen) => screen.name),
    );
    writeFileSync(
      resolve(options.out, "failures.txt"),
      failures.length ? `${failures.join("\n")}\n` : "",
    );
    console.log(
      `shots: ${String(count)} pictures in ${options.out}, ${String(failures.length)} screens not reached (failures.txt)`,
    );
  } finally {
    await browser.close();
  }
}

/** A page that lays every capture out, a column per variant. */
function writeIndex(out: string, names: string[]): void {
  const variants: string[] = [];
  for (const locale of options.locales) {
    for (const theme of options.themes) {
      for (const width of options.widths)
        variants.push(`${locale}-${theme}-${String(width)}`);
    }
  }
  const escape = (text: string) =>
    text.replace(/[&<>"]/g, (char) => `&#${String(char.charCodeAt(0))};`);
  const rows = names
    .map((picture) => {
      const id = picture.slice(4);
      const name = `${picture}.png`;
      const cells = variants
        .map(
          (variant) =>
            `<td><a href="${variant}/${name}"><img loading="lazy" src="${variant}/${name}" alt="${escape(`${id}, ${variant}`)}"></a></td>`,
        )
        .join("");
      return `<tr><th scope="row">${escape(id)}</th>${cells}</tr>`;
    })
    .join("\n");
  const head = variants
    .map((variant) => `<th scope="col">${variant}</th>`)
    .join("");
  writeFileSync(
    resolve(out, "index.html"),
    `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Screens</title>
<style>body{font:13px system-ui;margin:16px}table{border-collapse:collapse}th,td{border:1px solid #ccc;padding:4px;vertical-align:top}img{width:220px;display:block}th[scope=row]{text-align:left;white-space:nowrap}</style>
<table><thead><tr><th></th>${head}</tr></thead><tbody>
${rows}
</tbody></table></html>
`,
  );
}

await main();
