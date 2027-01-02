import { describe, expect, it } from "vitest";
import type { Permission, ViewItem } from "../../lib/types";
import { canEditView, managesWebhooks, tableRights } from "./table-rights";

function view(partial: Partial<ViewItem>): ViewItem {
  return { id: "v1", personal: false, locked: false, ...partial } as ViewItem;
}

describe("canEditView", () => {
  it("stores an editor's settings on a shared view, and an owner's on a locked one", () => {
    expect(canEditView(view({}), "editor", false)).toBe(true);
    expect(canEditView(view({ locked: true }), "owner", false)).toBe(true);
    expect(canEditView(view({ personal: true }), "viewer", false)).toBe(true);
  });

  it("keeps local what a viewer changes, and what an editor changes on a locked view", () => {
    expect(canEditView(view({}), "viewer", false)).toBe(false);
    expect(canEditView(view({ locked: true }), "editor", false)).toBe(false);
    expect(canEditView(undefined, "owner", false)).toBe(false);
  });

  it("keeps local what someone kept to some views changes there, and stores it on a view of their own", () => {
    expect(canEditView(view({}), "editor", true)).toBe(false);
    expect(canEditView(view({ locked: true }), "owner", true)).toBe(false);
    expect(canEditView(view({ personal: true }), "editor", true)).toBe(true);
  });
});

describe("managesWebhooks", () => {
  const made = (...permissions: Permission[]) => ({
    role: null,
    shipped: [],
    made: [{ id: "r1", name: "Made" }],
    permissions,
  });

  it("asks the export with the webhooks: one sends the rows out", () => {
    expect(managesWebhooks("owner")).toBe(true);
    expect(managesWebhooks("editor")).toBe(false);
    expect(managesWebhooks(undefined)).toBe(false);
    expect(managesWebhooks(made("webhooks.manage"))).toBe(false);
    expect(managesWebhooks(made("webhooks.manage", "data.export"))).toBe(true);
  });
});

describe("tableRights", () => {
  const own = { external: null, takesChanges: true, sorted: false };
  const client = (
    writes: Partial<Record<"update" | "insert" | "delete", boolean>>,
  ) => ({
    external: {
      writes: { update: false, insert: false, delete: false, ...writes },
      givesBack: writes.insert === true && writes.delete === true,
    },
    takesChanges: false,
    sorted: false,
  });
  const made = (...permissions: Permission[]) => ({
    role: null,
    shipped: [],
    made: [{ id: "r1", name: "Made" }],
    permissions,
  });

  it("gives the trash of a client's table where a row deleted can be added again", () => {
    const both = client({ insert: true, delete: true });
    expect(tableRights({ role: "editor", ...both }).trash).toBe(true);
    expect(tableRights({ role: "viewer", ...both }).trash).toBe(false);
    const gone = client({ delete: true });
    expect(tableRights({ role: "owner", ...gone })).toMatchObject({
      canDelete: true,
      trash: false,
    });
  });

  it("gives an editor everything on TableurDB's own table but its schema", () => {
    expect(tableRights({ role: "editor", ...own })).toEqual({
      writable: true,
      canAdd: true,
      canDelete: true,
      manage: false,
      byHand: true,
      export: true,
      import: true,
      trash: true,
      proposals: true,
      automations: false,
    });
  });

  it("lists the proposals that wait for whoever may make or answer one, where one can be made", () => {
    expect(tableRights({ role: "commenter", ...own }).proposals).toBe(true);
    expect(tableRights({ role: "viewer", ...own }).proposals).toBe(false);
    expect(
      tableRights({ role: "editor", ...client({ update: true }) }).proposals,
    ).toBe(true);
    expect(
      tableRights({ role: "editor", ...client({ insert: true }) }).proposals,
    ).toBe(false);
  });

  it("gives a viewer nothing but the export", () => {
    const rights = tableRights({ role: "viewer", ...own });
    expect(Object.entries(rights).filter(([, may]) => may)).toEqual([
      ["export", true],
    ]);
    expect(tableRights({ role: null, ...own }).export).toBe(false);
  });

  it("writes a client's table only as an administrator enabled it", () => {
    const readOnly = tableRights({ role: "owner", ...client({}) });
    expect(readOnly).toMatchObject({
      writable: false,
      canAdd: false,
      canDelete: false,
      manage: true,
      byHand: false,
      import: false,
      trash: false,
      automations: false,
    });
    expect(
      tableRights({ role: "owner", ...client({ insert: true }) }),
    ).toMatchObject({
      writable: false,
      canAdd: true,
      canDelete: false,
      import: true,
    });
    expect(
      tableRights({ role: "owner", ...client({ update: true }) }),
    ).toMatchObject({ import: true });
    expect(
      tableRights({ role: "owner", ...client({ delete: true }) }),
    ).toMatchObject({ writable: false, canAdd: false, canDelete: true });
  });

  it("edits a client's read-only table where one of its fields takes changes", () => {
    expect(
      tableRights({ role: "editor", ...client({}), takesChanges: true })
        .writable,
    ).toBe(true);
    expect(
      tableRights({ role: "viewer", ...client({}), takesChanges: true })
        .writable,
    ).toBe(false);
  });

  it("moves rows by hand only while the view sorts nothing", () => {
    expect(tableRights({ role: "editor", ...own, sorted: true }).byHand).toBe(
      false,
    );
  });

  it("offers an import to whoever may import, not to whoever may write", () => {
    expect(tableRights({ role: made("rows.write"), ...own })).toMatchObject({
      writable: true,
      import: false,
    });
    expect(tableRights({ role: made("data.import"), ...own })).toMatchObject({
      writable: false,
      import: true,
    });
  });
});
