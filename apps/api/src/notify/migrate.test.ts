import { MigrationFailed, UpgradeRefused } from "@tableurdb/db";
import { describe, expect, it } from "vitest";
import { migrationFailureLine } from "./migrate.js";

describe("migrationFailureLine", () => {
  it("says a refused upgrade in the words of its check, and nothing else", () => {
    const refused = new UpgradeRefused(
      "0002_fewer",
      new Error("Empty the things first"),
    );
    expect(migrationFailureLine(refused)).toEqual([
      "Upgrade refused by 0002_fewer, before anything was changed: Empty the things first",
    ]);
  });

  it("names a migration that failed, and what the upgrade kept before it", () => {
    const cause = Object.assign(
      new Error("duplicate key value (ada@example.org)"),
      { code: "23505" },
    );
    const [one, logged] = migrationFailureLine(
      new MigrationFailed("0178_feeds", ["0177_trail"], cause),
    );
    expect(one).toBe(
      "Migration 0178_feeds failed (23505), and nothing of it was kept: PostgreSQL's log says what it refused. The migration before it was kept (0177_trail), so the version that ran before will not start on this database. Correct the cause, then start this version again.",
    );
    expect(logged).toMatchObject({ type: "Error", code: "23505" });
    expect(JSON.stringify(logged)).not.toContain("example.org");

    const [several] = migrationFailureLine(
      new MigrationFailed("0179_save", ["0177_trail", "0178_feeds"], cause),
    );
    expect(several).toContain(
      "The 2 migrations before it were kept (through 0178_feeds), so",
    );
  });

  it("says nothing of the version before when this start kept nothing", () => {
    const [line] = migrationFailureLine(
      new MigrationFailed("0177_trail", [], new Error("lost")),
    );
    expect(line).toBe(
      "Migration 0177_trail failed, and nothing of it was kept: PostgreSQL's log says what it refused. This start changed nothing else. Correct the cause, then start this version again.",
    );
  });

  it("tells a role that may not change the tables whose address to give", () => {
    const refused = Object.assign(new Error("must be owner of table bases"), {
      code: "42501",
    });
    expect(migrationFailureLine(refused)).toEqual([
      "PostgreSQL does not let this role change the tables: run it again with the address of the role that owns them.",
    ]);
  });

  it("logs any other failure without its message", () => {
    const failed = new Error("Migration 0002_fewer failed", {
      cause: new Error("duplicate key value (ada@example.org)"),
    });
    const [title, logged] = migrationFailureLine(failed);
    expect(title).toBe("database migration failed");
    expect(logged).toMatchObject({ type: "Error", cause: { type: "Error" } });
    expect(JSON.stringify(logged)).not.toContain("example.org");
    expect(JSON.stringify(logged)).not.toContain("0002_fewer failed");
  });
});
