#!/usr/bin/env node
/**
 * Checks the conventions a linter does not see (CONTRIBUTING.md):
 * - files and directories under apps/, packages/, scripts/, docker/, and
 *   docs/ are kebab-case, but for names a tool or a convention imposes;
 * - migrations are `NNNN_snake_case.sql`, numbered from 0000 without a
 *   gap or a repeat; a migration's check is `NNNN_snake_case.check.sql`,
 *   beside it;
 * - dependencies are pinned to exact versions;
 * - the root package.json holds the product's version, in SemVer
 *   (ADR 0048);
 * - the image builds with the pnpm the repository declares, its archive
 *   held to a checksum (`image-pnpm.mjs`);
 * - no text file holds a line a merge left unresolved
 *   (`conflict-markers.mjs`): Prettier moves such a line into a list, a
 *   table or a quote, where it passes the format check;
 * - no text file holds a character its reader cannot see, written as
 *   itself rather than as an escape (`invisible-characters.mjs`);
 * - the API refuses through `demand` and `granted`, never from
 *   `roleGrants` itself (`hand-refusals.mjs`): what each way in asks is
 *   declared and noted;
 * - a ceiling is declared in the catalogue of limits, never as a constant
 *   of its own (`ceilings.mjs`), but the few named there with why; and
 *   a limit of the catalogue is read somewhere, not only shown;
 * - the queries read a type's entry, never test a type by its name
 *   (`type-tests.mjs`);
 * - a decision record and the ones it changes name each other, in their
 *   files and in the index (`adr-links.mjs`);
 * - the app writes its sizes and stacking from the scale of
 *   docs/brand.md, never as values (`off-scale.mjs`).
 * Only files Git tracks are read. Exits 1 with one line per problem.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { adrProblems } from "./adr-links.mjs";
import { conflictMarkers } from "./conflict-markers.mjs";
import {
  CEILING_EXCEPTIONS,
  ceilingsIn,
  HELD_APART,
  LIMIT_LISTS,
  unheldIn,
} from "./ceilings.mjs";
import { handRefusals } from "./hand-refusals.mjs";
import { imagePnpmProblems } from "./image-pnpm.mjs";
import { invisibleCharacters } from "./invisible-characters.mjs";
import { offScaleIn, SCALE_CHECKED } from "./off-scale.mjs";
import { TYPE_TESTS_REFUSED, typeTestsIn } from "./type-tests.mjs";

const SCOPES = ["apps/", "packages/", "scripts/", "docker/", "docs/"];
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$/;
/** Names a tool or a widespread convention spells its own way. */
const IMPOSED = new Set([
  "README.md",
  "SOURCES.md",
  "Dockerfile",
  "LICENSE",
  "OFL.txt",
]);
/** Astro's catch-all route, `[...path].astro`. */
const ASTRO_CATCH_ALL = /^\[\.\.\.[a-z0-9]+(-[a-z0-9]+)*\]\.astro$/;

/** Whether a file name follows the tree's conventions, or a tool's. */
export function fileNameOk(name) {
  if (IMPOSED.has(name) || ASTRO_CATCH_ALL.test(name)) return true;
  return KEBAB.test(name.replace(/^\./, ""));
}
const MIGRATIONS = "packages/db/migrations/";
const MIGRATION = /^(\d{4})_[a-z0-9]+(_[a-z0-9]+)*\.sql$/;
const MIGRATION_CHECK = ".check.sql";
const EXACT = /^(\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?|workspace:\*)$/;
const PINNED = ["dependencies", "devDependencies", "optionalDependencies"];
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

const started =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (started) {
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }) // NOSONAR: a check run with the developer's own tools
    .split("\0")
    .filter(Boolean);
  const problems = [];

  for (const path of tracked.filter((file) =>
    SCOPES.some((scope) => file.startsWith(scope)),
  )) {
    if (path.startsWith(MIGRATIONS)) continue;
    const parts = path.split("/");
    const name = parts.pop() ?? "";
    for (const directory of parts) {
      if (!KEBAB.test(directory)) {
        problems.push(`${path}: directory "${directory}" is not kebab-case`);
      }
    }
    if (!fileNameOk(name)) {
      problems.push(`${path}: file name is not kebab-case`);
    }
  }

  const migrationFiles = tracked
    .filter((file) => file.startsWith(MIGRATIONS))
    .map((file) => basename(file))
    .sort();
  const migrations = migrationFiles.filter(
    (name) => !name.endsWith(MIGRATION_CHECK),
  );
  for (const name of migrationFiles) {
    if (!name.endsWith(MIGRATION_CHECK)) continue;
    const migration = `${name.slice(0, -MIGRATION_CHECK.length)}.sql`;
    if (!migrations.includes(migration)) {
      problems.push(
        `${MIGRATIONS}${name}: no migration ${migration} beside it`,
      );
    }
  }
  migrations.forEach((name, index) => {
    const match = MIGRATION.exec(name);
    if (!match) {
      problems.push(`${MIGRATIONS}${name}: expected NNNN_snake_case.sql`);
      return;
    }
    const expected = String(index).padStart(4, "0");
    if (match[1] !== expected) {
      problems.push(
        `${MIGRATIONS}${name}: expected number ${expected} (no gap, no repeat)`,
      );
    }
  });

  for (const path of tracked.filter(
    (file) => basename(file) === "package.json",
  )) {
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    for (const field of PINNED) {
      for (const [name, version] of Object.entries(manifest[field] ?? {})) {
        if (!EXACT.test(String(version))) {
          problems.push(
            `${path}: ${name} "${version}" is not an exact version`,
          );
        }
      }
    }
  }

  const TEXT =
    /\.(?:md|mdx|ts|tsx|js|mjs|cjs|json|ya?ml|sql|css|html|sh|po|toml|txt)$/;
  for (const path of tracked.filter(
    (file) => TEXT.test(file) && existsSync(file),
  )) {
    const text = readFileSync(path, "utf8");
    for (const line of conflictMarkers(text)) {
      problems.push(`${path}:${line}: a merge's conflict marker`);
    }
    for (const line of invisibleCharacters(text)) {
      problems.push(
        `${path}:${line}: a character nobody sees: write it as an escape`,
      );
    }
  }

  const API = /^apps\/api\/src\/.*\.ts$/;
  const NOT_RUN = /\.(?:test|test-helpers|integration\.test)\.ts$/;
  for (const path of tracked.filter(
    (file) => API.test(file) && !NOT_RUN.test(file) && existsSync(file),
  )) {
    for (const line of handRefusals(readFileSync(path, "utf8"))) {
      problems.push(
        `${path}:${line}: a refusal from roleGrants: use demand or granted (access/declaration.ts)`,
      );
    }
  }

  const SOURCE = /^(?:apps|packages)\/.*\.tsx?$/;
  const NOT_SHIPPED =
    /\.(?:test|test-helpers|integration\.test|spec)\.tsx?$|\/e2e\//;
  const CATALOGUE = "packages/core/src/limits.ts";
  const excepted = new Set(Object.keys(CEILING_EXCEPTIONS));
  const readers = [];
  for (const path of tracked.filter(
    (file) =>
      SOURCE.test(file) &&
      !NOT_SHIPPED.test(file) &&
      file !== CATALOGUE &&
      existsSync(file),
  )) {
    const text = readFileSync(path, "utf8");
    if (!LIMIT_LISTS.has(path)) readers.push(text);
    for (const { name, line } of ceilingsIn(text)) {
      if (excepted.delete(`${path}:${name}`)) continue;
      problems.push(
        `${path}:${line}: ${name} is a ceiling outside the catalogue of limits (packages/core/src/limits.ts)`,
      );
    }
  }
  for (const stale of excepted) {
    problems.push(
      `scripts/ceilings.mjs: ${stale} is excepted, and is no longer there`,
    );
  }
  for (const id of unheldIn(readFileSync(CATALOGUE, "utf8"), readers)) {
    if (HELD_APART.has(id)) continue;
    problems.push(`${CATALOGUE}: nothing reads the limit "${id}": remove it`);
  }

  for (const path of tracked.filter(
    (file) =>
      TYPE_TESTS_REFUSED.some((pattern) => pattern.test(file)) &&
      !NOT_SHIPPED.test(file) &&
      existsSync(file),
  )) {
    for (const line of typeTestsIn(readFileSync(path, "utf8"))) {
      problems.push(
        `${path}:${line}: a field type tested by its name: read its entry (packages/core/src/query/field-sql.ts)`,
      );
    }
  }

  for (const path of tracked.filter(
    (file) =>
      SCALE_CHECKED.some((pattern) => pattern.test(file)) &&
      !NOT_SHIPPED.test(file) &&
      existsSync(file),
  )) {
    for (const line of offScaleIn(readFileSync(path, "utf8"))) {
      problems.push(
        `${path}:${line}: a size or a stacking off the scale: use its name (docs/brand.md)`,
      );
    }
  }

  const ADR = "docs/adr/";
  const records = tracked
    .filter((file) => /^docs\/adr\/\d{4}-[^/]*\.md$/.test(file))
    .filter((file) => existsSync(file));
  for (const problem of adrProblems(
    new Map(
      records.map((file) => [basename(file), readFileSync(file, "utf8")]),
    ),
    readFileSync(`${ADR}README.md`, "utf8"),
  )) {
    problems.push(`${ADR}${problem}`);
  }

  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const { version } = manifest;
  if (typeof version !== "string" || !SEMVER.test(version)) {
    problems.push(
      `package.json: version "${version}" is not MAJOR.MINOR.PATCH (the product's version)`,
    );
  }
  problems.push(
    ...imagePnpmProblems(readFileSync("docker/Dockerfile", "utf8"), manifest),
  );

  if (problems.length > 0) {
    console.error(problems.join("\n"));
    console.error(
      `\n${problems.length} convention problem(s); see CONTRIBUTING.md.`,
    );
    process.exit(1);
  }
  console.log(
    "Conventions: file names, migrations, versions, and the scale are fine.",
  );
}
