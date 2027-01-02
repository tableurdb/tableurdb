import { readdirSync } from "node:fs";
import { defineConfig } from "@playwright/test";

// The API serves the built app on its own origin, as in production
// (ADR 0011): the journey runs against that one server.
// HTTPS only (ADR 0029): the test server makes its own authority, which
// this browser does not know.
const appUrl = process.env.PUBLIC_URL ?? "https://localhost:4010";
const port = new URL(appUrl).port || "4010";
// Set by `pnpm test:e2e:coverage`: the server writes what it ran when it ends.
const coverageDir = process.env.E2E_COVERAGE_DIR;
// Chromium unless E2E_BROWSER names another: one browser a run, since the
// journeys of one run share one database and its first account.
const BROWSERS = ["chromium", "firefox", "webkit"] as const;
const browserName = BROWSERS.find(
  (name) => name === (process.env.E2E_BROWSER ?? "chromium"),
);
if (!browserName) {
  throw new Error(`E2E_BROWSER is one of ${BROWSERS.join(", ")}`);
}
// A page's coverage is read through Chromium's own protocol.
if (coverageDir && browserName !== "chromium") {
  throw new Error("The journeys are measured in Chromium only");
}
// Each journey played that many times in a row on the one instance, one
// at a time: two side by side would trash each other's bases. Not
// `--repeat-each`: Playwright repeats with it the last project of a chain
// alone, and every project here but the last is another's dependency.
const repeatEach = Number(process.env.E2E_REPEAT_EACH ?? "1");
if (!Number.isInteger(repeatEach) || repeatEach < 1) {
  throw new Error("E2E_REPEAT_EACH is a whole number from 1");
}
// "1/2" plays the first half of the journeys, every other file by name: CI
// plays each half on an instance of its own. Not `--shard`, for the same
// reason: Playwright shares out the last project of a chain alone.
const [part = 0, parts = 0] = (process.env.E2E_PART ?? "1/1")
  .split("/")
  .map(Number);
if (!Number.isInteger(part) || !(part >= 1 && part <= parts)) {
  throw new Error("E2E_PART is one part of several, as 1/2");
}
const journeys = readdirSync(new URL("e2e", import.meta.url))
  .filter((name) => /(?<!maintenance|security)\.spec\.ts$/.test(name))
  .sort()
  .filter((_, at) => at % parts === part - 1);
const serve = coverageDir
  ? `NODE_V8_COVERAGE=${JSON.stringify(`${coverageDir}/server-raw`)} pnpm exec tsx src/index.ts`
  : "pnpm exec tsx src/index.ts";

export default defineConfig({
  testDir: "e2e",
  repeatEach,
  ...(repeatEach > 1 ? { workers: 1 } : {}),
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: appUrl,
    browserName,
    // A toast fading in has, for a moment, too little contrast: an
    // accessibility check that lands then fails. With reduced motion, as
    // a person who asks for it sees them, toasts and panels appear whole.
    reducedMotion: "reduce",
    // A journey that fails once in hundreds of runs is read from what it
    // left: each action's page and the requests around it, kept only for
    // a journey that failed. Without screenshots, which cost the most.
    trace: { mode: "retain-on-failure", screenshots: false },
    ignoreHTTPSErrors: true,
    // Accepted by the certificate verifier itself: with the option above
    // alone, Chromium refuses the handshake of each new connection first
    // (alert 46) and retries it, and a page's last asset could fail with
    // ERR_TOO_MANY_RETRIES. A browser where someone accepted the
    // certificate does not do this.
    ...(browserName === "chromium"
      ? { launchOptions: { args: ["--ignore-certificate-errors"] } }
      : {}),
  },
  projects: [
    // The instance's first account, made with its operator's token
    // (ADR 0080): once, before anything else signs up.
    {
      name: "first-account",
      testMatch: /first-account\.setup\.ts/,
    },
    {
      name: "journeys",
      testMatch: journeys.map((name) => `**/${name}`),
      dependencies: ["first-account"],
    },
    // With the last part, the two that leave no room for others. The
    // security policy changes instance settings (ADR 0043): alone, after
    // the journeys. Maintenance signs everyone else out: after them all.
    ...(part === parts
      ? [
          {
            name: "security",
            testMatch: /security\.spec\.ts/,
            dependencies: ["journeys"],
          },
          {
            name: "maintenance",
            testMatch: /maintenance\.spec\.ts/,
            dependencies: ["security"],
          },
        ]
      : []),
  ],
  webServer: [
    {
      command: `pnpm --filter @tableurdb/web build && ${serve}`,
      ...(coverageDir
        ? { gracefulShutdown: { signal: "SIGTERM" as const, timeout: 20_000 } }
        : {}),
      cwd: "../api",
      url: `${appUrl}/health`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: !process.env.CI && !coverageDir,
      timeout: 180_000,
      env: {
        ...process.env,
        AUTH_ENCRYPTION_KEY: process.env.AUTH_ENCRYPTION_KEY ?? "",
        // A folder of their own: the development server's certificates are
        // sealed under another key, and the start refuses what it cannot open.
        TLS_DIR: process.env.TLS_DIR ?? "./data/tls-journeys",
        PUBLIC_URL: appUrl,
        PORT: port,
        // The example extension of the repository, for the dashboard's
        // journey (ADR 0240).
        EXTENSIONS_DIR:
          process.env.EXTENSIONS_DIR ?? "../../integrations/extensions",
        // The sources journey reads a database on the same server, which
        // has no certificate: for this test server only.
        TABLEURDB_SOURCES_ALLOWED_HOSTS: "127.0.0.1,localhost",
        // The mail catcher of scripts/e2e.sh: sign-ups and reset links are
        // mailed, and the journeys read them (MAIL_API in e2e/setup.ts).
        SMTP_HOST: process.env.SMTP_HOST ?? "127.0.0.1",
        SMTP_PORT: process.env.SMTP_PORT ?? "1026",
        SMTP_FROM: process.env.SMTP_FROM ?? "grid@example.org",
        TABLEURDB_SOURCES_ALLOW_PLAINTEXT: "true",
        // The browser is the TCP peer. Trusting loopback lets a journey
        // choose X-Forwarded-For. Production leaves this empty.
        TABLEURDB_TRUSTED_PROXIES:
          process.env.TABLEURDB_TRUSTED_PROXIES ?? "127.0.0.1,::1",
      },
    },
  ],
});
