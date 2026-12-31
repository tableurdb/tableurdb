import { describe, expect, it } from "vitest";
import {
  callersHold,
  callersPermissions,
  can,
  effectiveTableRole,
  tableNarrowed,
  enrollmentGate,
  grantName,
  INSTANCE_PERMISSIONS,
  instanceCallers,
  isInstancePermission,
  madePermissions,
  type MadeRole,
  mayGive,
  PERMISSIONS,
  type Permission,
  readsWhole,
  roleFor,
  roleGrants,
  roleGrantsAll,
  rolePermissions,
  roleRank,
  tableRules,
  takingOut,
  tokenGiven,
  tokenMay,
  writesWhole,
  type Binding,
  type Role,
} from "./rbac";
import type { FilterGroup } from "./filter";

/** The four of a rank, which every role before 0.12 was. */
const RANKED = ["owner", "editor", "commenter", "viewer"] as const;

const bindings: Binding[] = [
  { role: "viewer", scope: "table", scopeId: "table-1" },
  { role: "editor", scope: "column", scopeId: "column-1" },
];

/**
 * The rank each act asked of a role before permissions were named
 * (viewer 1, commenter 2, editor 3, owner 4). The packs must give each
 * act to exactly the roles that held it then: a role that gains or loses
 * one changes someone's access, and is a decision of its own.
 */
const RANK_BEFORE: Record<Permission, number> = {
  "rows.read": 1,
  "data.export": 1,
  // A token reached all its owner's role read before it was named.
  "api.access": 1,
  "rows.comment": 2,
  "rows.write": 3,
  // An editor submitted a draft, its first step, before it was named.
  "rows.transition": 3,
  "rows.delete": 3,
  "data.import": 3,
  publish: 3,
  "views.manage": 3,
  "rows.lock": 4,
  "dashboards.manage": 4,
  "schema.manage": 4,
  "automations.manage": 4,
  "webhooks.manage": 4,
  "members.manage": 4,
  "base.manage": 4,
};

describe("roleGrants", () => {
  it("gives each of the four exactly the acts its rank gave", () => {
    for (const role of RANKED) {
      for (const permission of PERMISSIONS) {
        expect(roleGrants(role, permission), `${role} / ${permission}`).toBe(
          roleRank(role) >= RANK_BEFORE[permission],
        );
      }
    }
  });

  it("gives nothing to no role", () => {
    for (const permission of PERMISSIONS) {
      expect(roleGrants(null, permission)).toBe(false);
      expect(roleGrants(undefined, permission)).toBe(false);
    }
  });

  it("lists a pack in the catalogue's order, the owner's whole", () => {
    expect(rolePermissions("viewer")).toEqual([
      "rows.read",
      "data.export",
      "api.access",
    ]);
    expect(rolePermissions("commenter")).toEqual([
      "rows.read",
      "rows.comment",
      "data.export",
      "api.access",
    ]);
    expect(rolePermissions("owner")).toEqual([...PERMISSIONS]);
  });
});

describe("can", () => {
  it("allows a viewer to read only the bound scope", () => {
    expect(can(bindings, "rows.read", "table", "table-1")).toBe(true);
    expect(can(bindings, "rows.write", "table", "table-1")).toBe(false);
    expect(can(bindings, "data.export", "table", "table-1")).toBe(true);
    expect(can(bindings, "publish", "table", "table-1")).toBe(false);
    expect(can(bindings, "rows.read", "table", "table-2")).toBe(false);
    expect(can(bindings, "rows.write", "column", "column-1")).toBe(true);
  });
});

describe("enrollmentGate", () => {
  const owner: Binding[] = [
    { role: "owner", scope: "base", scopeId: "base-1" },
  ];
  const gate = (
    patch: Partial<Parameters<typeof enrollmentGate>[0]> = {},
  ): "ok" | "enroll" =>
    enrollmentGate({
      bindings,
      factors: 0,
      administration: false,
      scope: "owners",
      ...patch,
    });

  it("requires a factor for an owner and for creating a base by default", () => {
    expect(gate({ bindings: owner })).toBe("enroll");
    expect(gate({ bindings: owner, factors: 1 })).toBe("ok");
    expect(gate({ creatingBase: true })).toBe("enroll");
    expect(gate()).toBe("ok");
    // An owner of one base who reads another is an owner all the same.
    expect(gate({ bindings: [...bindings, ...owner] })).toBe("enroll");
  });

  it("always requires one of who holds a role of Administration", () => {
    for (const scope of ["admins", "owners", "everyone"] as const) {
      expect(gate({ administration: true, scope })).toBe("enroll");
      expect(gate({ administration: true, scope, factors: 1 })).toBe("ok");
    }
  });

  it("asks a role of Administration for one even when the provider vouches", () => {
    expect(gate({ administration: true, providerFactor: true })).toBe("enroll");
    expect(
      gate({ administration: true, providerFactor: true, factors: 1 }),
    ).toBe("ok");
    expect(gate({ scope: "everyone", providerFactor: true })).toBe("ok");
  });

  it("follows the instance's scope for everyone else", () => {
    expect(gate({ scope: "everyone" })).toBe("enroll");
    expect(gate({ scope: "everyone", factors: 2 })).toBe("ok");
    expect(gate({ scope: "admins", bindings: owner })).toBe("ok");
    expect(gate({ scope: "admins", creatingBase: true })).toBe("ok");
  });

  it("counts the identity provider's factor when the instance trusts it", () => {
    expect(gate({ scope: "everyone", providerFactor: true })).toBe("ok");
    expect(gate({ bindings: owner, providerFactor: true })).toBe("ok");
  });
});

describe("roleFor", () => {
  it("keeps the highest role on an exact scope", () => {
    const both: Binding[] = [
      { role: "viewer", scope: "base", scopeId: "base-1" },
      { role: "owner", scope: "base", scopeId: "base-1" },
      { role: "editor", scope: "base", scopeId: "base-2" },
    ];
    expect(roleFor(both, "base", "base-1")).toBe("owner");
    expect(roleFor(both, "base", "missing")).toBeNull();
  });

  it("takes only the scope asked, whatever id another scope shares", () => {
    const shared: Binding[] = [{ role: "owner", scope: "table", scopeId: "x" }];
    expect(roleFor(shared, "base", "x")).toBeNull();
    expect(roleFor(shared, "table", "x")).toBe("owner");
  });
});

describe("effectiveTableRole", () => {
  it("keeps a table's fields from whoever a rule keeps part of it from", () => {
    const builder = {
      id: "made-builder",
      name: "Builder",
      permissions: ["rows.read", "rows.write", "schema.manage"] as const,
    };
    const held = (more: Partial<Binding>, base: Binding[] = []): boolean =>
      can(
        [
          { role: builder, scope: "table", scopeId: "t", ...more },
          { role: builder, scope: "table", scopeId: "u" },
          ...base,
        ],
        "schema.manage",
        "table",
        "t",
        "b",
      );
    const north = {
      conjunction: "and" as const,
      conditions: [{ column: "region", op: "is" as const, value: "North" }],
    };
    expect(held({})).toBe(true);
    expect(held({ rows: north })).toBe(false);
    expect(held({ fields: { title: "write", pay: "hide" } })).toBe(false);
    expect(held({ hides: ["pay"] })).toBe(false);
    expect(held({ views: ["view-1"] })).toBe(false);
    // Another role that gives the table whole takes the rule's place.
    const viewer: Binding = { role: "viewer", scope: "base", scopeId: "b" };
    expect(held({ rows: north }, [viewer])).toBe(true);
    // Whoever gives access to the table is never narrowed.
    expect(held({ role: "owner", rows: north })).toBe(true);
    // The rest of the role stays, and the other tables with it.
    const narrowed: Binding[] = [
      { role: builder, scope: "table", scopeId: "t", rows: north },
      { role: builder, scope: "table", scopeId: "u" },
    ];
    expect(effectiveTableRole(narrowed, "t", "b")).toEqual({
      role: null,
      shipped: [],
      made: [{ id: builder.id, name: builder.name }],
      permissions: ["rows.read", "rows.write"],
    });
    expect(can(narrowed, "schema.manage", "table", "u", "b")).toBe(true);
    expect(tableNarrowed(narrowed, "t", "b")).toBe(true);
    expect(tableNarrowed(narrowed, "u", "b")).toBe(false);
  });

  it("adds a table's role to its base's, and never takes from it", () => {
    const layered: Binding[] = [
      { role: "editor", scope: "base", scopeId: "base-1" },
      { role: "viewer", scope: "table", scopeId: "table-lower" },
      { role: "commenter", scope: "base", scopeId: "base-2" },
      { role: "owner", scope: "table", scopeId: "table-higher" },
    ];
    expect(effectiveTableRole(layered, "table-open", "base-1")).toBe("editor");
    // A lower role on a table leaves the base's whole.
    expect(effectiveTableRole(layered, "table-lower", "base-1")).toBe("editor");
    expect(can(layered, "rows.write", "table", "table-lower", "base-1")).toBe(
      true,
    );
    expect(effectiveTableRole(layered, "table-higher", "base-2")).toBe("owner");
    expect(can(layered, "rows.write", "table", "table-x", "base-2")).toBe(
      false,
    );
    expect(can(layered, "rows.read", "table", "table-open")).toBe(false);
  });
});

const REVIEWER: MadeRole = {
  id: "made-1",
  name: "Reviewer",
  permissions: ["rows.read", "rows.comment", "rows.lock"],
};
const STEWARD: MadeRole = {
  id: "made-2",
  name: "Steward",
  permissions: ["rows.read", "members.manage", "schema.manage"],
};

describe("grantName", () => {
  it("names what applies by its key, made roles by their names after it", () => {
    expect(grantName(null)).toBeNull();
    expect(grantName("editor")).toBe("editor");
    expect(
      grantName({
        role: "viewer",
        shipped: ["validator"],
        made: [{ id: REVIEWER.id, name: REVIEWER.name }],
        permissions: [],
      }),
    ).toBe("viewer + validator + Reviewer");
    expect(
      grantName({
        role: null,
        shipped: [],
        made: [{ id: STEWARD.id, name: STEWARD.name }],
        permissions: [],
      }),
    ).toBe("Steward");
  });
});

describe("roleGrantsAll", () => {
  it("gives several permissions only when it gives each", () => {
    expect(roleGrantsAll("editor", ["rows.read", "rows.write"])).toBe(true);
    expect(roleGrantsAll("viewer", ["rows.read", "rows.write"])).toBe(false);
    expect(roleGrantsAll(REVIEWER, ["rows.lock", "data.export"])).toBe(false);
    expect(roleGrantsAll(null, ["rows.read"])).toBe(false);
  });
});

describe("made roles", () => {
  it("give what they hold, and nothing else", () => {
    expect(roleGrants(REVIEWER, "rows.lock")).toBe(true);
    expect(roleGrants(REVIEWER, "rows.write")).toBe(false);
    expect(roleGrants(REVIEWER, "data.export")).toBe(false);
  });

  it("add up with the four on one scope, and an owner holds it all", () => {
    const held = roleFor(
      [
        { role: "viewer", scope: "base", scopeId: "b" },
        { role: REVIEWER, scope: "base", scopeId: "b" },
      ],
      "base",
      "b",
    );
    expect(held).toEqual({
      role: "viewer",
      shipped: [],
      made: [{ id: "made-1", name: "Reviewer" }],
      permissions: [
        "rows.read",
        "rows.comment",
        "rows.lock",
        "data.export",
        "api.access",
      ],
    });
    expect(
      roleFor(
        [
          { role: REVIEWER, scope: "base", scopeId: "b" },
          { role: "owner", scope: "base", scopeId: "b" },
        ],
        "base",
        "b",
      ),
    ).toBe("owner");
  });

  it("are named for themselves, whatever they give", () => {
    // Every permission held by a made role is not the owner's role: it
    // is never named so, and so never gives the owner's role.
    const whole: MadeRole = {
      id: "made-4",
      name: "Whole",
      permissions: [...PERMISSIONS],
    };
    const held = roleFor(
      [{ role: whole, scope: "base", scopeId: "b" }],
      "base",
      "b",
    );
    expect(held).toEqual({
      role: null,
      shipped: [],
      made: [{ id: "made-4", name: "Whole" }],
      permissions: [...PERMISSIONS],
    });
    expect(mayGive(held, "owner")).toBe(false);
    // One that adds nothing to an editor is still named beside it.
    const within: MadeRole = {
      id: "made-5",
      name: "Within",
      permissions: ["rows.read", "rows.write"],
    };
    expect(
      roleFor(
        [
          { role: "editor", scope: "base", scopeId: "b" },
          { role: within, scope: "base", scopeId: "b" },
        ],
        "base",
        "b",
      ),
    ).toEqual({
      role: "editor",
      shipped: [],
      made: [{ id: "made-5", name: "Within" }],
      permissions: rolePermissions("editor"),
    });
  });

  it("keep every role named when a table's and its base's add up", () => {
    const layered: Binding[] = [
      { role: "viewer", scope: "base", scopeId: "b" },
      { role: "validator", scope: "base", scopeId: "b" },
      { role: "commenter", scope: "table", scopeId: "t" },
      { role: "editor", scope: "table", scopeId: "u" },
      { role: REVIEWER, scope: "table", scopeId: "u" },
    ];
    expect(effectiveTableRole(layered, "t", "b")).toEqual({
      role: "commenter",
      shipped: ["validator"],
      made: [],
      permissions: PERMISSIONS.filter(
        (permission) =>
          roleGrants("commenter", permission) ||
          roleGrants("validator", permission),
      ),
    });
    expect(effectiveTableRole(layered, "u", "b")).toEqual({
      role: "editor",
      shipped: [],
      made: [{ id: REVIEWER.id, name: REVIEWER.name }],
      permissions: PERMISSIONS.filter(
        (permission) =>
          roleGrants("editor", permission) || permission === "rows.lock",
      ),
    });
  });

  it("add to the base's role on a table, made or not", () => {
    const bindings: Binding[] = [
      { role: "editor", scope: "base", scopeId: "b" },
      { role: REVIEWER, scope: "table", scopeId: "t" },
    ];
    expect(can(bindings, "rows.write", "table", "t", "b")).toBe(true);
    expect(can(bindings, "rows.lock", "table", "t", "b")).toBe(true);
    expect(can(bindings, "rows.lock", "table", "other", "b")).toBe(false);
    expect(effectiveTableRole(bindings, "t", "b")).toEqual({
      role: "editor",
      shipped: [],
      made: [{ id: REVIEWER.id, name: REVIEWER.name }],
      permissions: PERMISSIONS.filter(
        (permission) =>
          roleGrants("editor", permission) || permission === "rows.lock",
      ),
    });
  });

  it("are given only by someone who holds all they give", () => {
    expect(mayGive("owner", "owner")).toBe(true);
    expect(mayGive("owner", REVIEWER)).toBe(true);
    expect(mayGive(STEWARD, "owner")).toBe(false);
    expect(mayGive(STEWARD, REVIEWER)).toBe(false);
    expect(
      mayGive(STEWARD, { id: "x", name: "x", permissions: ["rows.read"] }),
    ).toBe(true);
    expect(mayGive("editor", "viewer")).toBe(false);
    expect(mayGive(null, "viewer")).toBe(false);
    // Holding every permission is not being an owner: the owner's role
    // is given by an owner alone, whatever else a made role holds.
    const whole: MadeRole = {
      id: "made-4",
      name: "Whole",
      permissions: [...PERMISSIONS],
    };
    expect(mayGive(whole, "owner")).toBe(false);
    expect(mayGive(whole, "editor")).toBe(true);
    expect(mayGive(whole, STEWARD)).toBe(true);
    // A viewer reaches by a token: a made role that does not, gives none.
    const keeper: MadeRole = {
      id: "made-3",
      name: "Keeper",
      permissions: ["rows.read", "data.export", "members.manage"],
    };
    expect(mayGive(keeper, "viewer")).toBe(false);
    expect(
      mayGive(
        { ...keeper, permissions: [...keeper.permissions, "api.access"] },
        "viewer",
      ),
    ).toBe(true);
  });

  it("give a delegated access no more than it was entrusted", () => {
    const viewer = rolePermissions("viewer");
    const asToken = (
      role: Binding["role"],
      entrusted: readonly Permission[] | null,
    ): Binding[] => [{ role, scope: "base", scopeId: "b", entrusted }];
    // A read-only token of an owner: a viewer's part, its role named.
    const readOnly = roleFor(asToken("owner", viewer), "base", "b");
    expect(readOnly).toEqual({
      role: "owner",
      shipped: [],
      made: [],
      permissions: viewer,
    });
    expect(roleGrants(readOnly, "rows.write")).toBe(false);
    // A made role keeps what it gives of what was entrusted.
    expect(
      rolePermissions(
        roleFor(asToken(REVIEWER, viewer), "base", "b") ?? "viewer",
      ),
    ).toEqual(["rows.read"]);
    // Kept from deleting, an editor writes and deletes nothing.
    const noDelete = PERMISSIONS.filter((one) => one !== "rows.delete");
    const editor = roleFor(asToken("editor", noDelete), "base", "b");
    expect(roleGrants(editor, "rows.write")).toBe(true);
    expect(roleGrants(editor, "rows.delete")).toBe(false);
    // Entrusted all of it, the role is named alone.
    expect(roleFor(asToken("editor", PERMISSIONS), "base", "b")).toBe("editor");
    // What the table's rules read narrows likewise.
    expect(
      tableRules(
        [
          {
            role: "editor",
            scope: "table",
            scopeId: "t",
            fields: { amount: "write" },
            entrusted: viewer,
          },
        ],
        "t",
        "b",
      )?.access("amount"),
    ).toBe("read");
  });

  it("act through a token only when they give it a way in", () => {
    for (const role of RANKED) expect(tokenGiven(role)).toBe(true);
    // The three beyond the rank take nothing out, by a token neither.
    for (const role of ["reader", "contributor", "validator"] as const) {
      expect(tokenGiven(role)).toBe(false);
    }
    // Read in the application, never through a token.
    expect(tokenGiven(REVIEWER)).toBe(false);
    expect(
      tokenGiven({
        ...REVIEWER,
        permissions: [...REVIEWER.permissions, "api.access"],
      }),
    ).toBe(true);
  });

  it("read rows, and hold only the catalogue's permissions", () => {
    expect(madePermissions(["rows.lock", "rows.read"])).toEqual([
      "rows.read",
      "rows.lock",
    ]);
    expect(madePermissions(["rows.write"])).toBeNull();
    expect(madePermissions(["rows.read", "admin"])).toBeNull();
  });

  it("ask a second factor of whoever they let give access or run a base", () => {
    const gate = (role: Binding["role"]) =>
      enrollmentGate({
        bindings: [{ role, scope: "base", scopeId: "b" }],
        factors: 0,
        administration: false,
        scope: "owners",
      });
    expect(gate(STEWARD)).toBe("enroll");
    expect(gate(REVIEWER)).toBe("ok");
    // Running the base is enough, without giving access.
    expect(
      gate({
        id: "made-5",
        name: "Runner",
        permissions: ["rows.read", "base.manage"],
      }),
    ).toBe("enroll");
    expect(
      gate({
        id: "made-6",
        name: "Clerk",
        permissions: ["rows.read", "rows.write"],
      }),
    ).toBe("ok");
  });
});

describe("what each caller of Administration holds", () => {
  it("gives an administrator every permission, and support the helpdesk", () => {
    const admin = instanceCallers({
      isAdmin: true,
      isSupport: false,
      isAuditor: false,
      instanceRoles: [],
    });
    expect(callersPermissions(admin)).toEqual([...INSTANCE_PERMISSIONS]);
    expect(callersHold(["support"], "accounts.help")).toBe(true);
    expect(callersHold(["account_manager"], "groups.manage")).toBe(true);
    expect(callersHold(["source_manager"], "sources.browse")).toBe(true);
  });

  it("holds a permission when one caller does, and none without a caller", () => {
    expect(callersHold([], "accounts.help")).toBe(false);
    expect(callersHold(["auditor", "support"], "accounts.help")).toBe(true);
    expect(callersPermissions([])).toEqual([]);
    expect(callersPermissions(["auditor"])).toEqual(
      INSTANCE_PERMISSIONS.filter(
        (permission) =>
          permission === "trails.read" || permission === "trails.export",
      ),
    );
    expect(isInstancePermission("accounts.help")).toBe(true);
    expect(isInstancePermission("rows.read")).toBe(false);
  });

  it("gives nobody else what gives access, the settings or the whole account", () => {
    const parts = [
      "support",
      "auditor",
      "account_manager",
      "source_manager",
    ] as const;
    for (const permission of [
      "access.grant",
      "accounts.control",
      "settings.manage",
      "roles.manage",
    ] as const) {
      expect(callersHold(parts, permission), permission).toBe(false);
    }
    expect(
      instanceCallers({
        isAdmin: false,
        isSupport: false,
        isAuditor: false,
        instanceRoles: [],
      }),
    ).toEqual([]);
  });
});

describe("tableRules", () => {
  const mine: FilterGroup = {
    conjunction: "and",
    conditions: [{ column: "owner", op: "is", value: "me" }],
  };
  const theirs: FilterGroup = {
    conjunction: "and",
    conditions: [{ column: "team", op: "is", value: "north" }],
  };

  it("says nothing when no attribution that reaches the table narrows", () => {
    const bindings: Binding[] = [
      { role: "editor", scope: "base", scopeId: "b" },
      { role: "viewer", scope: "table", scopeId: "other", rows: mine },
    ];
    expect(tableRules(bindings, "t", "b")).toBeUndefined();
  });

  it("says who reads a field on every row", () => {
    const table = { id: "t", baseId: "b" };
    const under = (rule: Partial<Binding>): Binding[] => [
      { role: "viewer", scope: "table", scopeId: "t", ...rule },
    ];
    expect(readsWhole(under({}), table, "amount")).toBe(true);
    const fields = { amount: "read", secret: "hide" } as const;
    expect(readsWhole(under({ fields }), table, "amount")).toBe(true);
    // Hidden, named by no rule, or read on some rows only.
    expect(readsWhole(under({ fields }), table, "secret")).toBe(false);
    expect(readsWhole(under({ fields }), table, "other")).toBe(false);
    expect(readsWhole(under({ rows: mine }), table, "amount")).toBe(false);
    // A second role that reads it all lifts the rule.
    expect(
      readsWhole(
        [
          ...under({ rows: mine }),
          { role: "viewer", scope: "base", scopeId: "b" },
        ],
        table,
        "amount",
      ),
    ).toBe(true);
    // Nothing on this table, or a role that does not read.
    expect(readsWhole([], table, "amount")).toBe(false);
    const role = { id: "r", name: "Shape", permissions: ["schema.manage"] };
    expect(readsWhole(under({ role: role as MadeRole }), table, "amount")).toBe(
      false,
    );
  });

  it("writes a field whole when nothing keeps it from a row", () => {
    const table = { id: "t", baseId: "b" };
    const own = {
      conjunction: "and" as const,
      conditions: [{ column: "owner", op: "is" as const, value: "me" }],
    };
    const under = (rule: Partial<Binding>, role: Binding["role"] = "editor") =>
      [{ role, scope: "table", scopeId: "t", ...rule }] as Binding[];
    expect(writesWhole(under({}), table, "state")).toBe(true);
    const fields = { state: "write", note: "read" } as const;
    expect(writesWhole(under({ fields }), table, "state")).toBe(true);
    expect(writesWhole(under({ fields }), table, "note")).toBe(false);
    expect(writesWhole(under({ rows: own }), table, "state")).toBe(false);
    expect(writesWhole(under({}, "viewer"), table, "state")).toBe(false);
    expect(writesWhole([], table, "state")).toBe(false);
  });

  it("narrows only the attribution a rule comes with", () => {
    // A base's viewer, and the table's editor of their own rows.
    const bindings: Binding[] = [
      { role: "viewer", scope: "base", scopeId: "b" },
      {
        role: "editor",
        scope: "table",
        scopeId: "t",
        rows: mine,
        fields: { amount: "write", secret: "hide" },
      },
    ];
    const rules = tableRules(bindings, "t", "b");
    expect(rules?.rows("rows.read")).toBeUndefined();
    expect(rules?.rows("rows.write")).toEqual(mine);
    expect(rules?.access("amount")).toBe("write");
    // The base's viewer reads every field, the rule's hidden one too.
    expect(rules?.access("secret")).toBe("read");
    expect(rules?.access("notes")).toBe("read");
    // So nothing is kept from reading: only writing is narrowed.
    expect(rules?.narrows).toBe(false);
    expect(rules?.narrowed).toEqual({ rows: false, fields: false });
  });

  it("gives each attribution's fields on its own rows only", () => {
    // A ward's role on its rows, whole; one's own on every row, without
    // the secret and without writing the amount.
    const bindings: Binding[] = [
      { role: "editor", scope: "table", scopeId: "t", rows: theirs },
      {
        role: "editor",
        scope: "table",
        scopeId: "t",
        fields: { name: "write", amount: "read", secret: "hide" },
      },
    ];
    const rules = tableRules(bindings, "t", "b");
    expect(rules?.rows("rows.read")).toBeUndefined();
    // Seen on the ward's rows only, where its role shows them.
    expect(rules?.shownOn("secret")).toEqual(theirs);
    expect(rules?.shownOn("notes")).toEqual(theirs);
    expect(rules?.shownOn("amount")).toBeUndefined();
    expect(rules?.writableOn("amount")).toEqual(theirs);
    expect(rules?.writableOn("name")).toBeUndefined();
    // Nor is a field the second rule does not name, whatever its name.
    expect(rules?.shownOn("constructor")).toEqual(theirs);
    expect(rules?.writableOn("constructor")).toEqual(theirs);
    // The widest access says what may be done somewhere.
    expect(rules?.access("secret")).toBe("write");
    expect(rules?.narrowed).toEqual({ rows: false, fields: true });
  });

  it("shows a field on the rows of its own condition, within its rule's rows", () => {
    const rules = tableRules(
      [
        {
          role: "editor",
          scope: "table",
          scopeId: "t",
          rows: theirs,
          fields: { name: "write", secret: "write" },
          fieldRows: { secret: mine },
        },
      ],
      "t",
      "b",
    );
    const both = { conjunction: "and", conditions: [theirs, mine] };
    expect(rules?.rows("rows.read")).toEqual(theirs);
    expect(rules?.shownOn("secret")).toEqual(both);
    expect(rules?.writableOn("secret")).toEqual(both);
    expect(rules?.shownOn("name")).toBeUndefined();
    expect(rules?.narrowed).toEqual({ rows: true, fields: true });
    // On every row, by a rule without rows of its own.
    const everywhere = tableRules(
      [
        {
          role: "viewer",
          scope: "table",
          scopeId: "t",
          fields: { secret: "read" },
          fieldRows: { secret: mine },
        },
      ],
      "t",
      "b",
    );
    expect(everywhere?.shownOn("secret")).toEqual(mine);
    expect(everywhere?.rows("rows.read")).toBeUndefined();
  });

  it("keeps a field to its condition's rows beside another's rows", () => {
    // One shows the secret on every row it reaches, but only where its
    // condition holds; another reaches the ward's rows, the secret with
    // them. Neither shows it on a row that is neither's.
    const rules = tableRules(
      [
        {
          role: "editor",
          scope: "table",
          scopeId: "t",
          fields: { secret: "write" },
          fieldRows: { secret: mine },
        },
        { role: "editor", scope: "table", scopeId: "t", rows: theirs },
      ],
      "t",
      "b",
    );
    const either = { conjunction: "or", conditions: [mine, theirs] };
    expect(rules?.shownOn("secret")).toEqual(either);
    expect(rules?.writableOn("secret")).toEqual(either);
  });

  it("shows a field everywhere one attribution reaching every row shows it", () => {
    const rules = tableRules(
      [
        { role: "viewer", scope: "base", scopeId: "b" },
        {
          role: "editor",
          scope: "table",
          scopeId: "t",
          rows: mine,
          fields: { secret: "hide" },
        },
      ],
      "t",
      "b",
    );
    expect(rules?.shownOn("secret")).toBeUndefined();
    // Hidden by every attribution that reads rows: seen on none.
    const hidden = tableRules(
      [
        {
          role: "viewer",
          scope: "table",
          scopeId: "t",
          rows: mine,
          fields: { secret: "hide" },
        },
        {
          role: "viewer",
          scope: "table",
          scopeId: "t",
          rows: theirs,
          fields: { secret: "hide" },
        },
      ],
      "t",
      "b",
    );
    expect(hidden?.access("secret")).toBe("hide");
    expect(hidden?.shownOn("secret")).toEqual({
      conjunction: "or",
      conditions: [],
    });
  });

  it("says whether rows or fields are kept from the reader", () => {
    const rowsOnly = tableRules(
      [{ role: "viewer", scope: "table", scopeId: "t", rows: mine }],
      "t",
      "b",
    );
    expect(rowsOnly?.narrowed).toEqual({ rows: true, fields: false });
    const fieldsOnly = tableRules(
      [
        {
          role: "viewer",
          scope: "table",
          scopeId: "t",
          fields: { secret: "hide" },
        },
      ],
      "t",
      "b",
    );
    expect(fieldsOnly?.narrowed).toEqual({ rows: false, fields: true });
    expect(fieldsOnly?.narrows).toBe(true);
  });

  it("joins the rows of several by OR, and reaches none without a giver", () => {
    const bindings: Binding[] = [
      { role: "editor", scope: "table", scopeId: "t", rows: mine },
      { role: "viewer", scope: "table", scopeId: "t", rows: theirs },
    ];
    const rules = tableRules(bindings, "t", "b");
    expect(rules?.rows("rows.read")).toEqual({
      conjunction: "or",
      conditions: [mine, theirs],
    });
    expect(rules?.rows("rows.write")).toEqual(mine);
    expect(rules?.rows("base.manage")).toEqual({
      conjunction: "or",
      conditions: [],
    });
  });

  it("takes no attribution of another table or another base", () => {
    const narrowed: Binding = {
      role: "viewer",
      scope: "table",
      scopeId: "t",
      rows: mine,
      fields: { name: "read" },
    };
    // Roles without a rule elsewhere, which would reach every row here:
    // on another table, another base, a base whose id is this table's,
    // and a table whose id is this base's.
    const elsewhere: Binding[] = [
      { role: "editor", scope: "table", scopeId: "other" },
      { role: "owner", scope: "base", scopeId: "another-base" },
      { role: "editor", scope: "base", scopeId: "t" },
      { role: "editor", scope: "table", scopeId: "b" },
    ];
    const rules = tableRules([narrowed, ...elsewhere], "t", "b");
    expect(rules?.rows("rows.read")).toEqual(mine);
    expect(rules?.rows("rows.write")).toEqual({
      conjunction: "or",
      conditions: [],
    });
    expect(rules?.access("name")).toBe("read");
    expect(rules?.access("secret")).toBe("hide");
    expect(rules?.narrowed).toEqual({ rows: true, fields: true });
    // A table without a base takes no base's role either.
    expect(
      tableRules(
        [narrowed, { role: "editor", scope: "base", scopeId: "b" }],
        "t",
        undefined,
      )?.rows("rows.read"),
    ).toEqual(mine);
    // The same role on this table, or on its base, reaches every row.
    for (const scope of [
      { scope: "table", scopeId: "t" },
      { scope: "base", scopeId: "b" },
    ] as const) {
      const widened = tableRules(
        [narrowed, { role: "editor", ...scope }],
        "t",
        "b",
      );
      expect(widened?.rows("rows.read"), scope.scope).toBeUndefined();
      expect(widened?.access("secret"), scope.scope).toBe("write");
    }
  });

  it("shows nothing through an attribution that reads no rows", () => {
    // A role that writes without reading, which no role made through the
    // catalogue is (`madePermissions`), beside a reader of some rows.
    const adder: MadeRole = {
      id: "made-7",
      name: "Adder",
      permissions: ["rows.write"],
    };
    const bindings: Binding[] = [
      { role: "viewer", scope: "table", scopeId: "t", rows: mine },
      { role: adder, scope: "base", scopeId: "b" },
    ];
    const rules = tableRules(bindings, "t", "b");
    expect(rules?.rows("rows.read")).toEqual(mine);
    // Read where the reader reads, written nowhere: the adder sees no field.
    expect(rules?.access("name")).toBe("read");
    expect(rules?.shownOn("name")).toBeUndefined();
    expect(rules?.writableOn("name")).toEqual({
      conjunction: "or",
      conditions: [],
    });
    expect(rules?.narrowed).toEqual({ rows: true, fields: false });
    // Reading too, the same role shows and writes every field.
    const reading = tableRules(
      [
        bindings[0] as Binding,
        {
          role: { ...adder, permissions: ["rows.read", "rows.write"] },
          scope: "base",
          scopeId: "b",
        },
      ],
      "t",
      "b",
    );
    expect(reading?.access("name")).toBe("write");
    expect(reading?.writableOn("name")).toBeUndefined();
  });

  it("lets a field be written wherever each writer writes it, beside a reader", () => {
    const bindings: Binding[] = [
      { role: "viewer", scope: "base", scopeId: "b" },
      {
        role: "editor",
        scope: "table",
        scopeId: "t",
        rows: mine,
        fields: { amount: "write", secret: "hide" },
      },
    ];
    const rules = tableRules(bindings, "t", "b");
    // The viewer writes nothing: it narrows no field the editor writes.
    expect(rules?.writableOn("amount")).toBeUndefined();
    expect(rules?.writableOn("secret")).toEqual({
      conjunction: "or",
      conditions: [],
    });
  });

  it("never narrows who manages the table", () => {
    const bindings: Binding[] = [
      {
        role: "owner",
        scope: "table",
        scopeId: "t",
        rows: mine,
        fields: { amount: "hide" },
      },
    ];
    expect(tableRules(bindings, "t", "b")).toBeUndefined();
  });

  it("never gives a field above what its role gives", () => {
    const bindings: Binding[] = [
      {
        role: "viewer",
        scope: "table",
        scopeId: "t",
        fields: { amount: "write" },
      },
    ];
    const rules = tableRules(bindings, "t", undefined);
    expect(rules?.access("amount")).toBe("read");
    expect(rules?.access("notes")).toBe("hide");
  });
});

describe("the three shipped roles beyond the rank", () => {
  it("give what each is for, and nothing taken out of the base", () => {
    expect(rolePermissions("reader")).toEqual(["rows.read", "rows.comment"]);
    expect(rolePermissions("validator")).toEqual([
      "rows.read",
      "rows.comment",
      "rows.transition",
    ]);
    expect(rolePermissions("contributor")).toEqual([
      "rows.read",
      "rows.comment",
      "rows.write",
      "rows.delete",
      "rows.transition",
      "data.import",
    ]);
    for (const role of ["reader", "contributor", "validator"] as const) {
      expect(roleGrants(role, "data.export")).toBe(false);
      expect(roleGrants(role, "publish")).toBe(false);
    }
  });

  it("are named alone when the others add nothing, together otherwise", () => {
    const on = (...roles: Role[]): Binding[] =>
      roles.map((role) => ({ role, scope: "base", scopeId: "b" }));
    expect(roleFor(on("validator", "reader"), "base", "b")).toBe("validator");
    expect(roleFor(on("reader", "validator"), "base", "b")).toBe("validator");
    expect(roleFor(on("contributor", "validator"), "base", "b")).toBe(
      "contributor",
    );
    // An editor gives all a contributor does.
    expect(roleFor(on("editor", "contributor"), "base", "b")).toBe("editor");
    // A viewer exports; a validator takes steps: both, as two.
    expect(roleFor(on("viewer", "validator"), "base", "b")).toEqual({
      role: "viewer",
      shipped: ["validator"],
      made: [],
      permissions: PERMISSIONS.filter(
        (permission) =>
          roleGrants("viewer", permission) ||
          roleGrants("validator", permission),
      ),
    });
    expect(roleFor(on("owner", "validator"), "base", "b")).toBe("owner");
  });
});

describe("takingOut (ADR 0179)", () => {
  const at = (role: Binding["role"], more: Partial<Binding> = {}): Binding => ({
    role,
    scope: "table",
    scopeId: "t",
    ...more,
  });

  it("keeps the roles that give the export, with their rules", () => {
    const rows: FilterGroup = {
      conjunction: "and",
      conditions: [{ column: "region", op: "is", value: "EU" }],
    };
    const exports = at("viewer", { rows });
    const reads = at("reader");
    // Together they read every row: nothing is kept from their reader.
    expect(tableRules([exports, reads], "t", "b")?.narrows).toBe(false);
    expect(
      tableRules([exports, reads], "t", "b")?.rows("rows.read"),
    ).toBeUndefined();
    const out = takingOut([exports, reads]);
    expect(out).toEqual([exports]);
    expect(tableRules(out, "t", "b")?.rows("rows.read")).toEqual(rows);
  });

  it("keeps none that gives no export, or was not entrusted with it", () => {
    expect(
      takingOut([
        at("reader"),
        at("owner", { entrusted: ["rows.read", "rows.write"] }),
      ]),
    ).toEqual([]);
  });
});

describe("what a token may do (ADR 0151)", () => {
  it("acts on rows and tables with what its role gives", () => {
    for (const permission of [
      "rows.read",
      "rows.write",
      "data.export",
    ] as const) {
      expect(tokenMay(permission)).toBe(true);
    }
  });

  it("never decides who reaches a base", () => {
    expect(tokenMay("members.manage")).toBe(false);
  });

  it("never makes what would outlive it (ADR 0178)", () => {
    expect(tokenMay("automations.manage")).toBe(false);
    expect(tokenMay("webhooks.manage")).toBe(false);
  });
});
