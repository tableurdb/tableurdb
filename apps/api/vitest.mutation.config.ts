import { configDefaults, defineConfig } from "vitest/config";

// The unit and the integration tests together, on one PostgreSQL per
// worker (stryker.config.mjs), less the client engines' suites, which
// start their own servers, and the tests that read the sources as text:
// a mutation run rewrites its copy of the sources to hold every mutant at
// once, and what those check is the text, not what the code does. That
// every procedure is called by its name reads the journeys too, which
// the run's copy of this package does not sit beside. The readers of
// imported files and the automations' scripts run confined to the folders
// they are given (ADRs 0099, 0203), and refuse that copy, whose packages
// are behind a link; they are other processes, which no mutant reaches.
// What the error store is told names each file by its place in the
// repository, which that copy does not keep.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      "**/*.samples.test.ts",
      "src/sources/**",
      "src/automation-scripts/runner-limits.test.ts",
      "src/automation-scripts/sandbox.test.ts",
      "src/import-isolated.test.ts",
      "src/notify/sentry.test.ts",
      "src/outbound/only-outbound.test.ts",
      "src/trpc/procedures-called.test.ts",
    ],
    globalSetup: ["./src/postgres-global.ts"],
    fileParallelism: false,
    hookTimeout: 120_000,
    testTimeout: 60_000,
  },
});
