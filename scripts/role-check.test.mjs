/**
 * The names a stack is given for its database and the role that owns it
 * (docker/compose.yml, `role-check`): those its address cannot carry, or that
 * are another role's, are refused before PostgreSQL starts.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");

describe("the names a stack is given", async () => {
  const compose = await readFile(join(root, "docker", "compose.yml"), "utf8");
  const start = compose.indexOf("\n  role-check:\n");
  const service = compose.slice(start, compose.indexOf("\n  db:\n", start));
  const lines = service.slice(service.indexOf("      - |\n")).split("\n");
  // As Compose hands it over: without its indentation, `$$` a single `$`.
  const script = lines
    .slice(1)
    .map((line) => line.slice(8))
    .join("\n")
    .replaceAll("$$", "$");

  const check = (user, database) =>
    spawnSync("sh", ["-c", script], {
      env: {
        PATH: process.env.PATH,
        TABLEURDB_DB_USER: user,
        POSTGRES_DB: database,
      },
      encoding: "utf8",
    });

  it("are the ones the other services are given", () => {
    assert.match(service, /^ {6}TABLEURDB_DB_USER: \$\{POSTGRES_USER:-\}$/m);
    assert.match(service, /^ {6}POSTGRES_DB: \$\{POSTGRES_DB:-\}$/m);
  });

  for (const user of [
    "postgres",
    "tableurdb_app",
    "tableurdb_backup",
    "a/b",
    "a?b",
    "a#b",
    "a:b",
    "a%41",
  ]) {
    it(`refuse the user ${user}, by its name, before anything is made`, () => {
      const { status, stderr } = check(user, "tableurdb");
      assert.equal(status, 1);
      assert.match(stderr, /^POSTGRES_USER /);
      assert.match(stderr, /Choose another name .*Nothing was created\.$/m);
    });
  }

  for (const database of ["a?b", "a#b", "a%41"]) {
    it(`refuse the database ${database}, by its name`, () => {
      const { status, stderr } = check("tableurdb", database);
      assert.equal(status, 1);
      assert.match(stderr, /^POSTGRES_DB .*\n.*Nothing was created\.$/m);
    });
  }

  for (const [user, database] of [
    ["tableurdb", "tableurdb"],
    ["Ada Lovelace", "Grille é"],
    ["ada@example.org", "a/b:c"],
    ["100% mine", "50%"],
    ["tableurdb_application", "postgres"],
  ]) {
    it(`start with the user ${user} and the database ${database}`, () => {
      assert.deepEqual(check(user, database).stderr, "");
      assert.equal(check(user, database).status, 0);
    });
  }
});
