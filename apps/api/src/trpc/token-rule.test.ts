import { describe, expect, it } from "vitest";
import type { TokenScope } from "../auth/tokens.js";
import { walkRouter } from "./router-walk.test-helpers.js";
import { tokenRefusal } from "./token-rule.js";

const scope = (over: Partial<TokenScope> = {}): TokenScope => ({
  tokenId: "t",
  baseIds: null,
  entrusted: null,
  readOnly: false,
  allowDelete: true,
  ...over,
});

/** Whether a token may make a call. */
const tokenMayCall = (...call: Parameters<typeof tokenRefusal>) =>
  tokenRefusal(...call) === null;

describe("tokenRefusal", () => {
  it("lets a read-only token read, and export what it reads", () => {
    const reader = scope({ readOnly: true });
    expect(tokenMayCall(reader, "query", "rows.read")).toBe(true);
    expect(tokenMayCall(reader, "mutation", "jobs.startExport")).toBe(true);
  });

  it("refuses a read-only token any other change, a procedure added later included", () => {
    const reader = scope({ readOnly: true });
    expect(tokenMayCall(reader, "mutation", "catalog.deleteView")).toBe(false);
    expect(tokenMayCall(reader, "mutation", "someRouter.addedLater")).toBe(
      false,
    );
  });

  it("keeps a token that deletes no row from what takes rows with it, a procedure added later included", () => {
    const kept = scope({ allowDelete: false });
    /** They delete, and no row goes with it. */
    const NO_ROW = new Set([
      "automations.delete",
      "catalog.deleteFolder",
      "catalog.deleteRowTemplate",
      "catalog.deleteTeam",
      "catalog.deleteView",
      "catalog.deleteWebhook",
      "catalog.deleteWorkspace",
      "dashboards.delete",
      "dashboards.deleteWidget",
      "rows.deleteComment",
      // Asks the permission itself.
      "rows.deleteMany",
    ]);
    const deletes = walkRouter()
      .map(({ path }) => path)
      .filter((path) => /\.(delete|purge|empty|drop)/.test(path))
      // Administration asks a proof no token gives.
      .filter((path) => !path.startsWith("admin."));
    expect(
      deletes.filter((path) => tokenRefusal(kept, "mutation", path) === null),
    ).toEqual(expect.arrayContaining([...NO_ROW]));
    for (const path of deletes) {
      expect(tokenRefusal(kept, "mutation", path), path).toBe(
        NO_ROW.has(path) ? null : "token_cannot_delete",
      );
      expect(tokenRefusal(scope(), "mutation", path), path).toBeNull();
    }
  });

  it("refuses every token what opens a way in for its account", () => {
    for (const path of [
      "auth.pendingInvitations",
      "auth.answerInvitation",
      "auth.acceptInvitation",
      "catalog.renewCalendarFeed",
      "catalog.revokeCalendarFeed",
    ]) {
      const type = path === "auth.pendingInvitations" ? "query" : "mutation";
      expect(tokenMayCall(scope(), type, path)).toBe(false);
    }
  });

  it("refuses every token a public link, which would outlive it", () => {
    for (const path of [
      "catalog.createShare",
      "catalog.createBaseShare",
      "catalog.createDashboardShare",
      "catalog.createRowShare",
      "catalog.changeShare",
    ]) {
      for (const over of [{}, { baseIds: ["a"] }, { readOnly: true }]) {
        expect(tokenMayCall(scope(over), "mutation", path)).toBe(false);
      }
    }
    expect(tokenMayCall(scope(), "mutation", "catalog.revokeShare")).toBe(true);
    expect(tokenMayCall(scope(), "query", "catalog.shares")).toBe(true);
  });

  it("refuses every token the list of the account's tokens", () => {
    for (const over of [{}, { baseIds: ["a"] }, { readOnly: true }]) {
      expect(tokenMayCall(scope(over), "query", "auth.tokens")).toBe(false);
    }
    expect(tokenMayCall(scope(), "query", "auth.current")).toBe(true);
  });

  it("refuses every token a view's print, and lets it export the view", () => {
    for (const over of [{}, { baseIds: ["a"] }, { readOnly: true }]) {
      expect(tokenMayCall(scope(over), "mutation", "rows.print")).toBe(false);
    }
    expect(tokenMayCall(scope(), "mutation", "jobs.startExport")).toBe(true);
  });

  it("keeps a token limited to some bases off what lists the whole account", () => {
    const limited = scope({ baseIds: ["a"] });
    expect(tokenMayCall(limited, "query", "notifications.list")).toBe(false);
    expect(tokenMayCall(limited, "mutation", "shortcuts.pin")).toBe(false);
    expect(tokenMayCall(limited, "query", "rows.read")).toBe(true);
    expect(tokenMayCall(scope(), "query", "notifications.list")).toBe(true);
  });
});
