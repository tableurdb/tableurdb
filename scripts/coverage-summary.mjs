#!/usr/bin/env node
/**
 * Prints, as a Markdown table, how much of each package's sources a suite
 * ran, from the totals `pnpm test:coverage` (unit) or
 * `pnpm test:integration:coverage` (integration, engines) wrote:
 *
 *   node scripts/coverage-summary.mjs unit >> "$GITHUB_STEP_SUMMARY"
 *   node scripts/coverage-summary.mjs integration 1/2 >> "$GITHUB_STEP_SUMMARY"
 *
 * A suite played in parts has a table for each, which says what that part
 * alone ran.
 *
 * A package the suite did not run, as on a pull request that does not
 * touch it, has no line, nor one whose tests failed (no totals are written
 * then). The totals are read, not enforced.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Where each suite writes its totals, inside a package. */
export const SUITES = new Map([
  ["unit", "coverage/unit/coverage-summary.json"],
  ["integration", "coverage/integration/coverage-summary.json"],
  ["engines", "coverage/engines/coverage-summary.json"],
]);
const METRICS = ["lines", "branches", "functions"];
const PARENTS = ["apps", "packages"];

/** One metric as a cell: the share run, then what it counts. */
export function cell(metric) {
  const { covered, total } = metric ?? {};
  if (!Number.isInteger(covered) || !Number.isInteger(total)) {
    throw new Error("a total without its covered and total counts");
  }
  if (total === 0) return "n/a";
  const share = Math.floor((covered / total) * 1000) / 10;
  return `${share.toFixed(1)} % (${covered} / ${total})`;
}

/**
 * The table for a suite, from each package's name and the `total` of its
 * summary, one row per package in name order.
 */
export function table(suite, measured, part) {
  const title = `### Coverage: ${suite} tests${part ? `, part ${part} alone` : ""}`;
  if (measured.length === 0) {
    return `${title}\n\nNo totals: no package ran this suite, or its tests failed.\n`;
  }
  const rows = [...measured]
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    .map(
      ({ name, total }) =>
        `| ${name} | ${METRICS.map((metric) => cell(total[metric])).join(" | ")} |`,
    );
  return [
    title,
    "",
    "| Package | Lines | Branches | Functions |",
    "| --- | ---: | ---: | ---: |",
    ...rows,
    "",
  ].join("\n");
}

/** Each package under apps/ and packages/ that holds the suite's totals. */
function measuredPackages(root, file) {
  const measured = [];
  for (const parent of PARENTS) {
    const parentDir = join(root, parent);
    if (!existsSync(parentDir)) continue;
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = join(parentDir, entry.name);
      const summary = join(dir, file);
      if (!existsSync(summary)) continue;
      const { name } = JSON.parse(
        readFileSync(join(dir, "package.json"), "utf8"),
      );
      const { total } = JSON.parse(readFileSync(summary, "utf8"));
      measured.push({ name, total });
    }
  }
  return measured;
}

export function main(argv, root = process.cwd()) {
  const [suite = "", part] = argv;
  const file = SUITES.get(suite);
  if (!file) {
    console.error(
      `usage: coverage-summary.mjs <${[...SUITES.keys()].join("|")}> [part]`,
    );
    return 2;
  }
  process.stdout.write(table(suite, measuredPackages(root, file), part));
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
