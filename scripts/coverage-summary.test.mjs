import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { cell, main, table } from "./coverage-summary.mjs";

const total = (lines, branches, functions) => ({
  lines: { covered: lines[0], total: lines[1] },
  branches: { covered: branches[0], total: branches[1] },
  functions: { covered: functions[0], total: functions[1] },
});

describe("cell", () => {
  it("gives the share run, rounded down, and what it counts", () => {
    assert.equal(cell({ covered: 6836, total: 8585 }), "79.6 % (6836 / 8585)");
    assert.equal(cell({ covered: 999, total: 1000 }), "99.9 % (999 / 1000)");
    assert.equal(cell({ covered: 0, total: 0 }), "n/a");
  });

  it("refuses a total that does not say what it counts", () => {
    assert.throws(() => cell(undefined), /covered and total/);
    assert.throws(() => cell({ covered: 1 }), /covered and total/);
    assert.throws(() => cell({ covered: "1", total: 2 }), /covered and total/);
  });
});

describe("table", () => {
  it("has a row per package, in name order", () => {
    assert.equal(
      table("unit", [
        { name: "@x/web", total: total([1, 2], [0, 4], [3, 3]) },
        { name: "@x/core", total: total([5, 10], [1, 3], [0, 0]) },
      ]),
      [
        "### Coverage: unit tests",
        "",
        "| Package | Lines | Branches | Functions |",
        "| --- | ---: | ---: | ---: |",
        "| @x/core | 50.0 % (5 / 10) | 33.3 % (1 / 3) | n/a |",
        "| @x/web | 50.0 % (1 / 2) | 0.0 % (0 / 4) | 100.0 % (3 / 3) |",
        "",
      ].join("\n"),
    );
  });

  it("says which part of a suite it tells of", () => {
    assert.match(
      table("integration", [], "1/2"),
      /^### Coverage: integration tests, part 1\/2 alone\n/,
    );
    assert.match(table("unit", []), /^### Coverage: unit tests\n/);
  });

  it("says when no package ran the suite", () => {
    assert.match(
      table("integration", []),
      /no package ran this suite, or its tests failed/,
    );
  });
});

describe("main", () => {
  it("reads the totals each package wrote, and only those", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "tableurdb-coverage-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const write = async (dir, name, summary) => {
      await mkdir(join(root, dir, "coverage/integration"), { recursive: true });
      await writeFile(
        join(root, dir, "package.json"),
        JSON.stringify({ name }),
      );
      if (summary) {
        await writeFile(
          join(root, dir, "coverage/integration/coverage-summary.json"),
          JSON.stringify({ total: summary }),
        );
      }
    };
    await write("apps/api", "@x/api", total([3, 4], [1, 2], [1, 1]));
    await write("packages/db", "@x/db", undefined);

    const printed = [];
    t.mock.method(process.stdout, "write", (text) => printed.push(text));
    assert.equal(main(["integration"], root), 0);
    t.mock.restoreAll();

    assert.match(printed.join(""), /\| @x\/api \| 75\.0 % \(3 \/ 4\) \|/);
    assert.doesNotMatch(printed.join(""), /@x\/db/);
  });

  it("refuses a suite it does not know", (t) => {
    t.mock.method(console, "error", () => {});
    assert.equal(main(["e2e"], "/nowhere"), 2);
    assert.equal(main([], "/nowhere"), 2);
  });
});
