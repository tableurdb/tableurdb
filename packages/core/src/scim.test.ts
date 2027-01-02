import { describe, expect, it } from "vitest";
import {
  NO_ENTERPRISE,
  parseScimFilter,
  parseScimGroup,
  parseScimPatch,
  parseScimUser,
  patchScimGroup,
  patchScimUser,
  SCIM_PATCH,
  ScimError,
  scimDisplayName,
  scimErrorBody,
  scimGroupResource,
  scimList,
  scimPage,
  scimResourceTypes,
  scimSchemas,
  scimServiceProviderConfig,
  scimUserResource,
  type ScimUserState,
} from "./scim";

const patch = (...Operations: unknown[]) =>
  parseScimPatch({ schemas: [SCIM_PATCH], Operations });

const ada: ScimUserState = {
  userName: "ada@corp.example",
  email: "ada@corp.example",
  displayName: "Ada Lovelace",
  externalId: "00u1",
  active: true,
  givenName: "Ada",
  familyName: "Lovelace",
  enterprise: NO_ENTERPRISE,
};

const scimType = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof ScimError)
      return `${String(error.status)} ${error.scimType ?? ""}`;
    throw error;
  }
  return "no error";
};

describe("parseScimFilter", () => {
  it("reads the filters providers send before creating", () => {
    expect(parseScimFilter("user", 'userName eq "ada@corp.example"')).toEqual({
      attribute: "userName",
      value: "ada@corp.example",
    });
    expect(
      parseScimFilter("user", 'emails[type eq "work"].value eq "a@b.c"'),
    ).toEqual({
      attribute: "email",
      value: "a@b.c",
    });
    expect(parseScimFilter("user", 'EXTERNALID EQ "x\\"y"')).toEqual({
      attribute: "externalId",
      value: 'x"y',
    });
    expect(parseScimFilter("group", 'displayName eq "Ventes"')).toEqual({
      attribute: "displayName",
      value: "Ventes",
    });
    expect(parseScimFilter("user", undefined)).toBeNull();
    expect(parseScimFilter("user", "  ")).toBeNull();
    for (const spaced of [
      '  emails.value   eq   "a@b.c"  ',
      'emails[type  eq  "work"].value eq "a@b.c"',
    ]) {
      expect(parseScimFilter("user", spaced)).toEqual({
        attribute: "email",
        value: "a@b.c",
      });
    }
  });

  it("refuses what it cannot answer exactly", () => {
    expect(scimType(() => parseScimFilter("user", 'userName sw "a"'))).toBe(
      "400 invalidFilter",
    );
    expect(scimType(() => parseScimFilter("user", 'title eq "x"'))).toBe(
      "400 invalidFilter",
    );
    expect(
      scimType(() =>
        parseScimFilter("user", 'userName eq "a" and active eq true'),
      ),
    ).toBe("400 invalidFilter");
  });
});

describe("scimPage", () => {
  it("counts from 1 and caps the page", () => {
    expect(scimPage({})).toEqual({ offset: 0, limit: 100, startIndex: 1 });
    expect(scimPage({ startIndex: "11", count: "5000" })).toEqual({
      offset: 10,
      limit: 200,
      startIndex: 11,
    });
    expect(scimPage({ startIndex: "0", count: "0" })).toEqual({
      offset: 0,
      limit: 0,
      startIndex: 1,
    });
  });

  it("refuses a start past what a number holds", () => {
    const last = String(Number.MAX_SAFE_INTEGER);
    expect(scimPage({ startIndex: last }).startIndex).toBe(Number(last));
    for (const startIndex of ["9223372036854775900", "1e300"]) {
      expect(() => scimPage({ startIndex })).toThrow(
        expect.objectContaining({ status: 400, scimType: "invalidValue" }),
      );
    }
    // A page is short however many are asked for, and nothing reads as 1.
    expect(scimPage({ count: "1e300", startIndex: "ten" })).toEqual({
      offset: 0,
      limit: 200,
      startIndex: 1,
    });
  });
});

describe("parseScimUser", () => {
  it("takes the primary email, and keeps a user name that is not one", () => {
    expect(
      parseScimUser({
        schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
        userName: "ada@directory.example",
        externalId: "e-1",
        name: { givenName: "Ada", familyName: "Lovelace" },
        emails: [
          { value: "old@corp.example", type: "other" },
          { value: "Ada@Corp.Example", type: "work", primary: true },
        ],
        active: "True",
        title: "Engineer",
      }),
    ).toEqual({
      userName: "ada@directory.example",
      email: "ada@corp.example",
      displayName: "Ada Lovelace",
      externalId: "e-1",
      active: true,
      givenName: "Ada",
      familyName: "Lovelace",
      enterprise: NO_ENTERPRISE,
    });
  });

  it("keeps an account as it is when a replacement does not say", () => {
    const body = { userName: "ada@corp.example" };
    // A provider that replaces a turned-off account without `active`
    // leaves it off; one that says so turns it back on.
    const off = { ...ada, active: false };
    expect(parseScimUser(body, off).active).toBe(false);
    expect(parseScimUser({ ...body, active: true }, off).active).toBe(true);
    expect(parseScimUser({ ...body, active: false }, ada).active).toBe(false);
    expect(parseScimUser(body).active).toBe(true);
  });

  it("falls back to the user name as email, and refuses an account without one", () => {
    expect(parseScimUser({ userName: "bob@corp.example" })).toMatchObject({
      email: "bob@corp.example",
      displayName: "bob",
      active: true,
    });
    expect(scimType(() => parseScimUser({ userName: "bob" }))).toBe(
      "400 invalidValue",
    );
    expect(scimType(() => parseScimUser({ emails: [] }))).toBe(
      "400 invalidSyntax",
    );
  });

  it("refuses an address that is none as it came, whatever its lower case", () => {
    // U+212A, whose lower case is a k.
    const folded = "\u212aate@corp.example";
    for (const value of [folded, "kate", "kate x@corp.example"]) {
      const emails = [{ value, primary: true }];
      expect(
        scimType(() => parseScimUser({ userName: "kate", emails })),
        value,
      ).toBe("400 invalidValue");
      expect(
        scimType(() => parseScimUser({ userName: value })),
        value,
      ).toBe("400 invalidValue");
      for (const path of ["emails", 'emails[type eq "work"].value']) {
        expect(
          scimType(() =>
            patchScimUser(
              ada,
              patch({
                op: "replace",
                path,
                value: path === "emails" ? emails : value,
              }),
            ),
          ),
          `${path} ${value}`,
        ).toBe("400 invalidValue");
      }
    }
    expect(
      parseScimUser({
        userName: "kate",
        emails: [{ value: " Kate@Corp.Example " }],
      }).email,
    ).toBe("kate@corp.example");
  });

  it("takes back the address an account has, though a sign-up refuses it now", () => {
    const held = { ...ada, email: "r&d@corp.example" };
    const emails = [{ value: "R&D@corp.example", primary: true }];
    const body = { userName: "rd", emails };
    expect(parseScimUser(body, held).email).toBe(held.email);
    expect(
      patchScimUser(
        held,
        patch({ op: "replace", path: "emails", value: emails }),
      ).email,
    ).toBe(held.email);
    for (const current of [undefined, ada]) {
      expect(scimType(() => parseScimUser(body, current))).toBe(
        "400 invalidValue",
      );
    }
  });

  it("closes an account whatever it is given for an address, and keeps its own", () => {
    const closed = { email: ada.email, active: false };
    const body = { userName: "ada" };
    expect(parseScimUser({ ...body, active: false }, ada)).toMatchObject(
      closed,
    );
    expect(scimType(() => parseScimUser({ ...body, active: false }))).toBe(
      "400 invalidValue",
    );
    expect(scimType(() => parseScimUser(body, ada))).toBe("400 invalidValue");
    const emails = { op: "replace", path: "emails", value: [{ value: "ada" }] };
    const active = (value: boolean) => ({
      op: "replace",
      path: "active",
      value,
    });
    for (const operations of [
      [emails, active(false)],
      [active(false), emails],
    ]) {
      expect(patchScimUser(ada, patch(...operations))).toMatchObject(closed);
    }
    for (const operations of [
      [emails],
      [active(false), emails, active(true)],
    ]) {
      expect(scimType(() => patchScimUser(ada, patch(...operations)))).toBe(
        "400 invalidValue",
      );
    }
  });

  it("makes a display name TableurDB accepts", () => {
    // A name keeps its own signs, the apostrophe people type among them.
    expect(scimDisplayName("José O’Neil", "j@x.y")).toBe("José O’Neil");
    expect(scimDisplayName("Ada\tLovelace\n", "a@x.y")).toBe("Ada Lovelace");
    expect(scimDisplayName("  ", "jean.dupont@x.y")).toBe("jean.dupont");
    expect(scimDisplayName("***", "***@x.y")).toBe("Account");
    expect(scimDisplayName("***", "***@x.y", "Compte")).toBe("Compte");
  });
});

describe("patchScimUser", () => {
  it("keeps the part of a name a provider did not send", () => {
    const family = patchScimUser(
      ada,
      patch({ op: "replace", path: "name.familyName", value: "King" }),
    );
    expect(family).toMatchObject({
      displayName: "Ada King",
      givenName: "Ada",
      familyName: "King",
    });
    const removed = patchScimUser(
      ada,
      patch({ op: "remove", path: "name.familyName" }),
    );
    expect(removed).toMatchObject({ displayName: "Ada", familyName: null });
  });

  it("finds the parts of a name kept before they were", () => {
    const before = { ...ada, givenName: null, familyName: null };
    expect(
      patchScimUser(
        { ...before, displayName: "Anne Marie Martin" },
        patch({ op: "replace", path: "name.givenName", value: "Anna" }),
      ),
    ).toMatchObject({
      displayName: "Anna Martin",
      givenName: "Anna",
      familyName: "Martin",
    });
    expect(
      patchScimUser(
        { ...before, displayName: "Cher" },
        patch({ op: "replace", path: "name.familyName", value: "Sarkisian" }),
      ),
    ).toMatchObject({ displayName: "Cher Sarkisian", givenName: "Cher" });
  });

  it("leaves the parts alone when only the display name changes", () => {
    expect(
      patchScimUser(
        ada,
        patch({ op: "replace", path: "displayName", value: "The Countess" }),
      ),
    ).toMatchObject({
      displayName: "The Countess",
      givenName: "Ada",
      familyName: "Lovelace",
    });
  });

  it("keeps a name's parts on one line, and to the length of a name", () => {
    const next = patchScimUser(
      ada,
      patch({
        op: "replace",
        path: "name.givenName",
        value: `A\nB${"c".repeat(200)}`,
      }),
    );
    expect(next.givenName).not.toContain("\n");
    expect(next.givenName?.length).toBeLessThanOrEqual(80);
  });

  it("applies what Entra ID sends: paths, text booleans, and no-path values", () => {
    expect(
      patchScimUser(
        ada,
        patch(
          { op: "Replace", path: "active", value: "False" },
          { op: "Replace", path: "name.givenName", value: "Augusta" },
          {
            op: "Add",
            path: 'emails[type eq "work"].value',
            value: "augusta@corp.example",
          },
          {
            op: "Replace",
            path: "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User:department",
            value: "R&D",
          },
          { op: "Remove", path: "title" },
        ),
      ),
    ).toEqual({
      ...ada,
      active: false,
      displayName: "Augusta Lovelace",
      givenName: "Augusta",
      email: "augusta@corp.example",
      // The enterprise extension's department is kept (ADR 0142).
      enterprise: { ...NO_ENTERPRISE, department: "R&D" },
    });
    expect(
      patchScimUser(
        ada,
        patch({
          op: "replace",
          value: { active: false, displayName: "Ada L." },
        }),
      ),
    ).toEqual({ ...ada, active: false, displayName: "Ada L." });
  });

  it("changes the address however its path names the work or the main one", () => {
    const value = "augusta@corp.example";
    for (const path of [
      "emails",
      "emails.value",
      'emails[type eq "work"].value',
      "emails[primary eq true].value",
      'emails[primary eq "True"].value',
      'urn:ietf:params:scim:schemas:core:2.0:User:emails[ type eq "work" and primary eq true ].value',
    ]) {
      for (const op of ["replace", "add"]) {
        expect(patchScimUser(ada, patch({ op, path, value })).email).toBe(
          value,
        );
      }
      expect(
        scimType(() => patchScimUser(ada, patch({ op: "remove", path }))),
      ).toBe("400 mutability");
    }
    // The address whole: the path chose it, whatever kind it says it is.
    for (const path of ['emails[type eq "work"]', "emails[primary eq true]"]) {
      const whole = { value, type: "other" };
      expect(
        patchScimUser(ada, patch({ op: "add", path, value: whole })).email,
      ).toBe(value);
    }
  });

  it("leaves the account's address when another of its kinds changes", () => {
    for (const path of [
      'emails[type eq "home"].value',
      "emails[primary eq false].value",
      'emails[type eq "home" and primary eq true].value',
    ]) {
      const value = "ada@home.example";
      expect(
        patchScimUser(ada, patch({ op: "replace", path, value })).email,
      ).toBe(ada.email);
    }
    expect(
      patchScimUser(
        ada,
        patch({
          op: "add",
          path: "emails",
          value: [{ value: "ada@home.example", type: "home" }],
        }),
      ).email,
    ).toBe(ada.email);
  });

  it("refuses to remove what an account needs, and bad values", () => {
    expect(
      scimType(() =>
        patchScimUser(ada, patch({ op: "remove", path: "userName" })),
      ),
    ).toBe("400 mutability");
    expect(
      scimType(() =>
        patchScimUser(
          ada,
          patch({ op: "replace", path: "active", value: "maybe" }),
        ),
      ),
    ).toBe("400 invalidValue");
    expect(
      scimType(() =>
        patchScimUser(
          ada,
          patch({ op: "replace", path: "emails", value: "nope" }),
        ),
      ),
    ).toBe("400 invalidValue");
    expect(
      scimType(() => parseScimPatch({ Operations: [{ op: "add" }] })),
    ).toBe("400 invalidSyntax");
    // A removal names what it takes away: none by an object alone.
    expect(
      scimType(() =>
        patchScimUser(ada, patch({ op: "remove", value: { active: false } })),
      ),
    ).toBe("400 noTarget");
    expect(
      scimType(() =>
        patchScimUser(ada, patch({ op: "remove", path: "active" })),
      ),
    ).toBe("400 mutability");
  });

  it("takes away what a removal names, and nothing else", () => {
    const next = patchScimUser(
      ada,
      patch(
        { op: "remove", path: "externalId" },
        { op: "remove", path: "name.givenName" },
      ),
    );
    expect(next).toMatchObject({
      externalId: null,
      givenName: null,
      familyName: "Lovelace",
      active: true,
      email: ada.email,
    });
    expect(
      patchScimUser(ada, patch({ op: "remove", path: "name.familyName" })),
    ).toMatchObject({ givenName: "Ada", familyName: null });
  });
});

describe("groups", () => {
  const group = {
    displayName: "Ventes",
    externalId: null,
    members: ["u1", "u2"],
  };

  it("reads a group with its members once each", () => {
    expect(
      parseScimGroup({
        displayName: "Ventes",
        members: [{ value: "u1" }, { value: "u1" }],
      }),
    ).toEqual({ displayName: "Ventes", externalId: null, members: ["u1"] });
  });

  it("adds, removes, and replaces members as Okta and Entra ID send them", () => {
    expect(
      patchScimGroup(
        group,
        patch(
          { op: "add", path: "members", value: [{ value: "u3" }] },
          { op: "remove", path: 'members[value eq "u1"]' },
          { op: "Remove", path: "members", value: [{ value: "u2" }] },
          { op: "replace", value: { displayName: "Ventes Europe" } },
        ),
      ),
    ).toEqual({
      displayName: "Ventes Europe",
      externalId: null,
      members: ["u3"],
    });
    expect(
      patchScimGroup(
        group,
        patch({ op: "replace", path: "members", value: [{ value: "u9" }] }),
      ).members,
    ).toEqual(["u9"]);
    expect(
      patchScimGroup(group, patch({ op: "remove", path: "members" })).members,
    ).toEqual([]);
    expect(
      scimType(() =>
        patchScimGroup(group, patch({ op: "add", path: "owners", value: [] })),
      ),
    ).toBe("400 invalidPath");
  });
});

describe("a group's members, patched", () => {
  const group = {
    displayName: "Ventes",
    externalId: null,
    members: ["u1", "u2"],
  };
  const add = (...ids: string[]) =>
    patch({
      op: "add",
      path: "members",
      value: ids.map((value) => ({ value })),
    });

  it("keeps every member a patch does not name", () => {
    expect(patchScimGroup(group, add("u3")).members).toEqual([
      "u1",
      "u2",
      "u3",
    ]);
    expect(
      patchScimGroup(
        group,
        patch({ op: "remove", path: 'members[value eq "u1"]' }),
      ).members,
    ).toEqual(["u2"]);
    expect(
      patchScimGroup(
        group,
        patch({ op: "replace", value: { displayName: "Nord" } }),
      ),
    ).toEqual({ ...group, displayName: "Nord" });
  });

  it("does only what an operation says exactly", () => {
    // A member named by a filter is only ever removed.
    expect(
      scimType(() =>
        patchScimGroup(
          group,
          patch({ op: "add", path: 'members[value eq "u3"]' }),
        ),
      ),
    ).toBe("400 invalidPath");
    // A removal names what it removes, and never the group's name.
    expect(scimType(() => patchScimGroup(group, patch({ op: "remove" })))).toBe(
      "400 noTarget",
    );
    expect(
      scimType(() =>
        patchScimGroup(group, patch({ op: "remove", value: { members: [] } })),
      ),
    ).toBe("400 noTarget");
    expect(
      scimType(() =>
        patchScimGroup(group, patch({ op: "remove", path: "displayName" })),
      ),
    ).toBe("400 mutability");
  });

  it("holds a group to its ceiling of members", () => {
    const ids = Array.from(
      { length: 9_998 },
      (_, index) => `n${String(index)}`,
    );
    expect(patchScimGroup(group, add(...ids)).members).toHaveLength(10_000);
    expect(scimType(() => patchScimGroup(group, add(...ids, "one-more")))).toBe(
      "400 invalidValue",
    );
  });
});

describe("SCIM's enterprise extension (ADR 0142)", () => {
  const ENTERPRISE =
    "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";

  it("keeps a long department whole, and says nothing of one an account could not hold", () => {
    const read = (department: unknown) =>
      parseScimUser({
        userName: "ada@corp.example",
        emails: [{ value: "ada@corp.example" }],
        [ENTERPRISE]: { department },
      }).enterprise.department;
    // Two departments alike for eighty characters are not the same one.
    const long = `${"Ward of the north wing, second floor, ".repeat(3)}beds 1 to 20`;
    expect(long.length).toBeGreaterThan(80);
    expect(read(long)).toBe(long);
    expect(read("a".repeat(200))).toHaveLength(200);
    expect(read("a".repeat(201))).toBeNull();
    // On one line, as before.
    expect(read(" Ward\n 3\u202E ")).toBe("Ward 3");
    expect(read(3)).toBeNull();
  });

  it("reads a user's department and division, and none where the body says none", () => {
    const user = parseScimUser({
      userName: "ada@corp.example",
      emails: [{ value: "ada@corp.example" }],
      [ENTERPRISE]: {
        department: "  Ward 3 ",
        division: "",
        manager: { value: "00u2" },
      },
    });
    expect(user.enterprise).toEqual({
      department: "Ward 3",
      division: null,
      organization: null,
      costCenter: null,
    });
  });

  it("patches a field by its path, by the extension whole, and takes one away", () => {
    const moved = patchScimUser(
      ada,
      patch(
        { op: "replace", path: `${ENTERPRISE}:department`, value: "Ward 4" },
        { op: "add", value: { [ENTERPRISE]: { costCenter: "CC-9" } } },
        { op: "Replace", path: `${ENTERPRISE}:employeeNumber`, value: "7" },
      ),
    );
    expect(moved.enterprise).toEqual({
      ...NO_ENTERPRISE,
      department: "Ward 4",
      costCenter: "CC-9",
    });
    expect(
      patchScimUser(
        moved,
        patch({ op: "remove", path: `${ENTERPRISE}:department` }),
      ).enterprise.department,
    ).toBeNull();
    expect(
      patchScimUser(moved, patch({ op: "remove", path: ENTERPRISE }))
        .enterprise,
    ).toEqual(NO_ENTERPRISE);
  });

  it("returns the fields it keeps, and announces the extension", () => {
    const resource = scimUserResource(
      {
        ...ada,
        enterprise: { ...NO_ENTERPRISE, department: "Ward 3" },
        id: "u1",
        created: new Date("2026-01-01T00:00:00Z"),
      },
      "https://grid.example.org/scim/v2",
    );
    expect(resource.schemas).toContain(ENTERPRISE);
    expect(resource).toMatchObject({ [ENTERPRISE]: { department: "Ward 3" } });
    const plain = scimUserResource(
      { ...ada, id: "u1", created: new Date("2026-01-01T00:00:00Z") },
      "https://grid.example.org/scim/v2",
    );
    expect(plain.schemas).not.toContain(ENTERPRISE);
    expect(
      scimSchemas("https://grid.example.org/scim/v2").map(
        (schema) => schema.id,
      ),
    ).toContain(ENTERPRISE);
  });
});

describe("what a provider may write otherwise", () => {
  const USER = "urn:ietf:params:scim:schemas:core:2.0:User";
  const GROUP = "urn:ietf:params:scim:schemas:core:2.0:Group";
  const group = { displayName: "Ventes", externalId: null, members: ["u1"] };

  it("renames a group whose id comes beside its name", () => {
    expect(
      patchScimGroup(
        group,
        patch({
          op: "replace",
          value: { id: "g1", schemas: [GROUP], displayName: "Ventes Europe" },
        }),
      ),
    ).toEqual({ ...group, displayName: "Ventes Europe" });
    // Named as what to change, it is refused: an id never changes.
    expect(
      scimType(() =>
        patchScimGroup(
          group,
          patch({ op: "replace", path: "id", value: "g2" }),
        ),
      ),
    ).toBe("400 invalidPath");
  });

  it("takes an attribute by its whole name, its schema before it", () => {
    expect(
      patchScimUser(
        ada,
        patch(
          { op: "replace", path: `${USER}:active`, value: false },
          { op: "replace", path: `${USER}:name.familyName`, value: "King" },
          { op: "remove", path: `${USER.toUpperCase()}:externalId` },
        ),
      ),
    ).toMatchObject({
      active: false,
      displayName: "Ada King",
      externalId: null,
    });
    expect(
      patchScimUser(
        ada,
        patch({ op: "replace", value: { [`${USER}:active`]: "False" } }),
      ).active,
    ).toBe(false);
    expect(
      scimType(() =>
        patchScimUser(ada, patch({ op: "remove", path: `${USER}:active` })),
      ),
    ).toBe("400 mutability");
    expect(
      patchScimGroup(
        group,
        patch(
          { op: "add", path: `${GROUP}:members`, value: [{ value: "u2" }] },
          { op: "remove", path: `${GROUP}:members[value eq "u1"]` },
        ),
      ).members,
    ).toEqual(["u2"]);
    expect(
      parseScimFilter("user", `${USER}:userName eq "ada@corp.example"`),
    ).toEqual({ attribute: "userName", value: "ada@corp.example" });
    expect(parseScimFilter("group", `${GROUP}:displayName eq "V"`)).toEqual({
      attribute: "displayName",
      value: "V",
    });
    // The other resource's schema is not this one's.
    expect(
      scimType(() => parseScimFilter("user", `${GROUP}:displayName eq "V"`)),
    ).toBe("400 invalidFilter");
  });

  it("knows an account by its main address, wherever it is in the list", () => {
    const addresses = [
      { value: "ada@home.example", type: "home" },
      { value: "Ada@New.Example", type: "Work" },
      { value: "a.lovelace@new.example", primary: "True" },
    ];
    const emailAfter = (op: string, value: unknown, path = "emails") =>
      patchScimUser(ada, patch({ op, path, value })).email;
    expect(emailAfter("replace", addresses)).toBe("a.lovelace@new.example");
    expect(emailAfter("replace", addresses.slice(0, 2))).toBe(
      "ada@new.example",
    );
    expect(emailAfter("replace", addresses.slice(0, 1))).toBe(
      "ada@home.example",
    );
    expect(
      parseScimUser({ userName: "ada", emails: addresses.slice(0, 2) }).email,
    ).toBe("ada@new.example");
    // Added beside the account's own, one that is not said to be the main
    // one takes nothing's place.
    expect(emailAfter("add", addresses.slice(0, 1))).toBe(ada.email);
    expect(emailAfter("add", addresses[0])).toBe(ada.email);
    expect(emailAfter("add", addresses)).toBe("a.lovelace@new.example");
    expect(emailAfter("add", "ada@plain.example")).toBe("ada@plain.example");
    expect(emailAfter("add", [{ value: "ada@bare.example" }])).toBe(
      "ada@bare.example",
    );
    expect(scimType(() => emailAfter("replace", []))).toBe("400 invalidValue");
    expect(
      scimType(() => emailAfter("replace", [{ value: "no address" }])),
    ).toBe("400 invalidValue");
  });
});

describe("what a provider reads", () => {
  const base = "https://grid.example.org/scim/v2";
  const core = "urn:ietf:params:scim:schemas:core:2.0";
  const messages = "urn:ietf:params:scim:api:messages:2.0";
  const enterprise =
    "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User";
  const created = new Date("2026-01-01T00:00:00Z");
  const updated = new Date("2026-02-01T00:00:00Z");

  it("is an account, with its groups, and only the fields it has", () => {
    expect(
      scimUserResource(
        {
          ...ada,
          id: "u1",
          created,
          groups: [{ id: "g1", displayName: "Ventes" }],
        },
        base,
      ),
    ).toEqual({
      schemas: [`${core}:User`],
      id: "u1",
      externalId: "00u1",
      userName: "ada@corp.example",
      displayName: "Ada Lovelace",
      name: {
        formatted: "Ada Lovelace",
        givenName: "Ada",
        familyName: "Lovelace",
      },
      emails: [{ value: "ada@corp.example", type: "work", primary: true }],
      active: true,
      groups: [{ value: "g1", display: "Ventes", $ref: `${base}/Groups/g1` }],
      meta: {
        resourceType: "User",
        created: "2026-01-01T00:00:00.000Z",
        lastModified: "2026-01-01T00:00:00.000Z",
        location: `${base}/Users/u1`,
      },
    });
    const bare = scimUserResource(
      {
        ...ada,
        id: "u1",
        created,
        externalId: null,
        givenName: null,
        familyName: null,
      },
      base,
    );
    expect(bare).not.toHaveProperty("externalId");
    expect(bare.name).toEqual({ formatted: "Ada Lovelace" });
    expect(bare.groups).toEqual([]);
  });

  it("is a group, with its members only when they were read", () => {
    const group = {
      id: "g1",
      displayName: "Ventes",
      externalId: "00g1",
      created,
      updated,
    };
    const read = {
      schemas: [`${core}:Group`],
      id: "g1",
      externalId: "00g1",
      displayName: "Ventes",
      meta: {
        resourceType: "Group",
        created: "2026-01-01T00:00:00.000Z",
        lastModified: "2026-02-01T00:00:00.000Z",
        location: `${base}/Groups/g1`,
      },
    };
    expect(scimGroupResource(group, base)).toEqual(read);
    expect(
      scimGroupResource(
        {
          ...group,
          externalId: null,
          members: [{ id: "u1", displayName: "Ada" }],
        },
        base,
      ),
    ).toEqual({
      ...read,
      externalId: undefined,
      members: [{ value: "u1", display: "Ada", $ref: `${base}/Users/u1` }],
    });
  });

  it("is a page of a list, and an error in SCIM's own words", () => {
    expect(scimList([{ id: "u1" }], 12, 11)).toEqual({
      schemas: [`${messages}:ListResponse`],
      totalResults: 12,
      startIndex: 11,
      itemsPerPage: 1,
      Resources: [{ id: "u1" }],
    });
    expect(
      scimErrorBody(new ScimError(409, "Already there", "uniqueness")),
    ).toEqual({
      schemas: [`${messages}:Error`],
      status: "409",
      scimType: "uniqueness",
      detail: "Already there",
    });
    expect(scimErrorBody(new ScimError(404, "Not found"))).toEqual({
      schemas: [`${messages}:Error`],
      status: "404",
      detail: "Not found",
    });
  });

  it("is what this server can do, and no more", () => {
    expect(scimServiceProviderConfig(base)).toEqual({
      schemas: [`${core}:ServiceProviderConfig`],
      documentationUri: "https://datatracker.ietf.org/doc/html/rfc7644",
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [
        expect.objectContaining({ type: "oauthbearertoken", primary: true }),
      ],
      meta: {
        resourceType: "ServiceProviderConfig",
        location: `${base}/ServiceProviderConfig`,
      },
    });
    const described = (
      id: string,
      endpoint: string,
      extra: Record<string, unknown> = {},
    ) => ({
      schemas: [`${core}:ResourceType`],
      id,
      name: id,
      endpoint,
      schema: `${core}:${id}`,
      ...extra,
      meta: {
        resourceType: "ResourceType",
        location: `${base}/ResourceTypes/${id}`,
      },
    });
    expect(scimResourceTypes(base)).toEqual([
      described("User", "/Users", {
        schemaExtensions: [{ schema: enterprise, required: false }],
      }),
      described("Group", "/Groups"),
    ]);
  });

  it("is each attribute it keeps, as it keeps it", () => {
    type Attribute = {
      name: string;
      type: string;
      multiValued: boolean;
      required: boolean;
      mutability: string;
      uniqueness: string;
      subAttributes?: Attribute[];
    };
    // A line for each: its name, then what is not the common case.
    const line = (held: Attribute): string =>
      [
        held.name,
        held.type === "string" ? "" : held.type,
        held.multiValued ? "many" : "",
        held.required ? "required" : "",
        held.mutability === "readWrite" ? "" : held.mutability,
        held.uniqueness === "none" ? "" : held.uniqueness,
        held.subAttributes
          ? `(${held.subAttributes.map(line).join(", ")})`
          : "",
      ]
        .filter(Boolean)
        .join(" ");
    const schemas = scimSchemas(base);
    expect(
      schemas.map(({ id, name, attributes }) => [
        id,
        name,
        ...attributes.map((held) => line(held as Attribute)),
      ]),
    ).toEqual([
      [
        `${core}:User`,
        "User",
        "userName required server",
        "displayName",
        "name complex (formatted, givenName, familyName)",
        "emails complex many (value, type, primary boolean)",
        "active boolean",
        "groups complex many readOnly (value, display)",
      ],
      [
        enterprise,
        "EnterpriseUser",
        "department",
        "division",
        "organization",
        "costCenter",
      ],
      [
        `${core}:Group`,
        "Group",
        "displayName required server",
        "members complex many (value, display)",
      ],
    ]);
    expect(schemas[0]?.attributes[1]).toEqual({
      name: "displayName",
      type: "string",
      multiValued: false,
      required: false,
      caseExact: false,
      mutability: "readWrite",
      returned: "default",
      uniqueness: "none",
    });
    for (const { schemas: of, id, meta } of schemas) {
      expect(of).toEqual([`${core}:Schema`]);
      expect(meta).toEqual({
        resourceType: "Schema",
        location: `${base}/Schemas/${id}`,
      });
    }
  });
});

describe("what a provider is refused", () => {
  const group = { displayName: "Ventes", externalId: "00g1", members: ["u1"] };
  const user = (...operations: unknown[]) =>
    scimType(() => patchScimUser(ada, patch(...operations)));
  const onGroup = (...operations: unknown[]) =>
    scimType(() => patchScimGroup(group, patch(...operations)));

  it("is a value of another kind than the attribute's", () => {
    for (const path of [
      "userName",
      "externalId",
      "displayName",
      "name.formatted",
      "name.givenName",
      "name.familyName",
      "name",
    ]) {
      expect([path, user({ op: "replace", path, value: 7 })]).toEqual([
        path,
        "400 invalidValue",
      ]);
    }
    expect(user({ op: "replace", path: "userName", value: " " })).toBe(
      "400 invalidValue",
    );
    expect(user({ op: "replace", path: "name", value: null })).toBe(
      "400 invalidValue",
    );
    for (const value of [" ", 7, null]) {
      expect(onGroup({ op: "replace", path: "displayName", value })).toBe(
        "400 invalidValue",
      );
      expect(onGroup({ op: "add", path: "members", value: [value] })).toBe(
        "400 invalidValue",
      );
    }
    expect(onGroup({ op: "add", path: "externalId", value: 7 })).toBe(
      "400 invalidValue",
    );
  });

  it("is an operation that does not say on what", () => {
    for (const value of [undefined, null, "Ventes"]) {
      expect(user({ op: "replace", value })).toBe("400 noTarget");
      expect(onGroup({ op: "replace", value })).toBe("400 noTarget");
    }
  });

  it("is a request whose shape is not SCIM's", () => {
    for (const body of [
      null,
      { Operations: [{ op: "add", path: "active", value: true }] },
      { schemas: [SCIM_PATCH], Operations: [] },
      { schemas: [SCIM_PATCH], Operations: [{ op: "move", path: "active" }] },
    ]) {
      expect(scimType(() => parseScimPatch(body))).toBe("400 invalidSyntax");
    }
    expect(scimType(() => parseScimGroup({ displayName: " " }))).toBe(
      "400 invalidSyntax",
    );
    expect(
      scimType(() =>
        parseScimGroup({ displayName: "Ventes", members: [{ value: "" }] }),
      ),
    ).toBe("400 invalidSyntax");
  });

  it("takes the rest: a name whole, a key taken back, a member by its id", () => {
    expect(
      patchScimUser(
        ada,
        patch(
          { op: "replace", path: "externalId", value: null },
          { op: "replace", path: "userName", value: " ada.king " },
          {
            op: "replace",
            path: "name",
            value: { givenName: "Ada", familyName: "King" },
          },
        ),
      ),
    ).toMatchObject({
      externalId: null,
      userName: "ada.king",
      displayName: "Ada King",
      familyName: "King",
    });
    expect(
      patchScimUser(
        ada,
        patch({ op: "replace", path: "name", value: { formatted: "A. King" } }),
      ),
    ).toEqual({ ...ada, displayName: "A. King" });
    expect(
      patchScimGroup(
        group,
        patch(
          { op: "add", path: "members", value: " u2 " },
          { op: "remove", path: "externalId" },
        ),
      ),
    ).toEqual({ ...group, externalId: null, members: ["u1", "u2"] });
    expect(
      patchScimGroup(
        group,
        patch({ op: "replace", path: "externalId", value: "00g2" }),
      ).externalId,
    ).toBe("00g2");
  });
});
