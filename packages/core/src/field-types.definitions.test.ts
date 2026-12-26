import { describe, expect, it } from "vitest";
import {
  FIELD_DEFINITIONS,
  FIELD_TYPES,
  PRIMARY_TYPES,
  RESERVED_COLUMN_NAMES,
  SYSTEM_COLUMN,
  WRITABLE_TYPES,
  canBeRequired,
  canBeUnique,
  comparedAs,
  hasPhysicalColumn,
  isComputedType,
  isFieldType,
  isListType,
  isPrimaryType,
  isRelationType,
  isSystemType,
  isWritableType,
  physicalSqlType,
  storedValueKind,
  type FieldType,
} from "./field-types";
import { OPTION_COLORS, parseColumnConfig } from "./field-config";
import {
  FIELD_SQL,
  isSideFieldType,
  SIDE_FIELD_TYPES,
} from "./query/field-sql";

describe("FIELD_DEFINITIONS", () => {
  it("names every FieldType exactly once", () => {
    expect(Object.keys(FIELD_DEFINITIONS).sort()).toEqual(
      [...FIELD_TYPES].sort(),
    );
  });

  it("keeps predicates aligned with the definitions", () => {
    for (const type of FIELD_TYPES) {
      const def = FIELD_DEFINITIONS[type];
      expect(isWritableType(type), type).toBe(def.physical.role === "writable");
      expect(isSystemType(type), type).toBe(def.physical.role === "system");
      expect(isComputedType(type), type).toBe(def.physical.role === "computed");
      expect(isRelationType(type), type).toBe(
        def.physical.role === "relation_fk" ||
          def.physical.role === "relation_virtual",
      );
      expect(isPrimaryType(type), type).toBe(def.primaryEligible);
      expect(canBeRequired(type), type).toBe(def.requiredAllowed);
      expect(canBeUnique(type), type).toBe(def.uniqueAllowed);
      expect(hasPhysicalColumn(type), type).toBe(
        def.physical.role === "writable" || def.physical.role === "relation_fk",
      );
    }
  });

  it("keeps WRITABLE_TYPES and PRIMARY_TYPES as the definitions say", () => {
    expect([...WRITABLE_TYPES].sort()).toEqual(
      FIELD_TYPES.filter((type) => isWritableType(type)).sort(),
    );
    expect([...PRIMARY_TYPES].sort()).toEqual(
      FIELD_TYPES.filter((type) => isPrimaryType(type)).sort(),
    );
  });

  it("keeps each value once in a field of one short value alone", () => {
    expect(FIELD_TYPES.filter((type) => canBeUnique(type)).sort()).toEqual([
      "date",
      "datetime",
      "email",
      "number",
      "phone",
      "single_select",
      "text",
      "url",
    ]);
  });

  it("keeps system column names and physical SQL types as before", () => {
    for (const [type, column] of Object.entries(SYSTEM_COLUMN)) {
      const physical = FIELD_DEFINITIONS[type as FieldType].physical;
      expect(physical.role, type).toBe("system");
      expect(
        physical.role === "system" ? physical.column : undefined,
        type,
      ).toBe(column);
    }
    expect(physicalSqlType("text")).toBe("text");
    expect(physicalSqlType("json")).toBe("jsonb");
    expect(physicalSqlType("multi_select")).toBe("text[]");
    expect(physicalSqlType("relation_one_to_many")).toBe("uuid");
    expect(() => physicalSqlType("formula")).toThrow();
  });

  it("keeps stored value kinds for every non-computed type", () => {
    const kinds: Record<
      Exclude<FieldType, "formula" | "lookup" | "rollup">,
      string
    > = {
      text: "text",
      long_text: "text",
      email: "text",
      url: "text",
      phone: "text",
      color: "text",
      place: "text",
      json: "text",
      single_select: "text",
      number: "number",
      rating: "number",
      duration: "number",
      boolean: "boolean",
      date: "date",
      datetime: "datetime",
      multi_select: "options",
      user: "users",
      attachment: "files",
      relation_one_to_many: "links",
      relation_many_to_many: "links",
      created_time: "datetime",
      last_modified_time: "datetime",
      created_by: "user",
      last_modified_by: "user",
      autonumber: "number",
      row_id: "text",
      row_state: "text",
      button: "text",
    };
    for (const [type, kind] of Object.entries(kinds) as Array<
      [keyof typeof kinds, string]
    >) {
      expect(storedValueKind(type), type).toBe(kind);
    }
  });

  it("keeps in a side table only what TableurDB writes back to a client", () => {
    for (const type of SIDE_FIELD_TYPES) {
      expect(isWritableType(type), type).toBe(true);
      expect(FIELD_SQL[type].writesToClient, type).toBe(true);
    }
    expect(isSideFieldType("duration")).toBe(false);
    expect(isSideFieldType("multi_select")).toBe(false);
  });

  it("compares as seen by the kind of value each type keeps", () => {
    const byWay = (way: string) =>
      FIELD_TYPES.filter((type) => comparedAs(type) === way).sort();
    expect(byWay("text")).toEqual(
      [
        "color",
        "email",
        "long_text",
        "phone",
        "place",
        "single_select",
        "text",
        "url",
      ].sort(),
    );
    expect(byWay("document")).toEqual(["json"]);
    expect(byWay("instant")).toEqual(["date", "datetime"]);
    expect(byWay("checkbox")).toEqual(["boolean"]);
    expect(byWay("files")).toEqual(["attachment"]);
    expect(byWay("links")).toEqual([
      "relation_many_to_many",
      "relation_one_to_many",
    ]);
    // A type nobody defined, or none, is compared as the value it is.
    expect(comparedAs("nonsense")).toBe("value");
    expect(comparedAs(undefined)).toBe("value");
  });
});

describe("what each field type is", () => {
  // Labels a row, may be required, compared as, its own SQL column.
  it.each([
    ["text", true, true, "text", "text"],
    ["long_text", true, true, "text", "text"],
    ["number", true, true, "value", "numeric"],
    ["boolean", false, false, "checkbox", "boolean"],
    ["date", true, true, "instant", "date"],
    ["datetime", true, true, "instant", "timestamptz"],
    ["single_select", true, true, "text", "text"],
    ["multi_select", false, true, "value", "text[]"],
    ["email", true, true, "text", "text"],
    ["url", true, true, "text", "text"],
    ["phone", true, true, "text", "text"],
    ["color", false, true, "text", "text"],
    ["place", false, true, "text", "text"],
    ["json", false, true, "document", "jsonb"],
    ["rating", false, true, "value", "numeric"],
    ["duration", false, true, "value", "numeric"],
    ["user", false, true, "value", "uuid[]"],
    ["attachment", false, true, "files", "text[]"],
    ["relation_one_to_many", false, false, "links", "uuid"],
    ["relation_many_to_many", false, false, "links", null],
    ["formula", true, false, "value", null],
    ["lookup", false, false, "value", null],
    ["rollup", false, false, "value", null],
    ["created_time", false, false, "value", null],
    ["last_modified_time", false, false, "value", null],
    ["created_by", false, false, "value", null],
    ["last_modified_by", false, false, "value", null],
    ["autonumber", true, false, "value", null],
    ["row_id", true, false, "value", null],
    ["row_state", false, false, "value", null],
    ["button", false, false, "value", null],
  ] as const)(
    "%s: labels a row %s, may be required %s, compared as %s, column %s",
    (type, primary, required, compared, column) => {
      expect(isPrimaryType(type)).toBe(primary);
      expect(PRIMARY_TYPES.has(type)).toBe(primary);
      expect(canBeRequired(type)).toBe(required);
      expect(comparedAs(type)).toBe(compared);
      if (column === null) {
        expect(hasPhysicalColumn(type)).toBe(false);
        expect(() => physicalSqlType(type)).toThrow(
          expect.objectContaining({ code: "invalid_column" }),
        );
      } else {
        expect(hasPhysicalColumn(type)).toBe(true);
        expect(physicalSqlType(type)).toBe(column);
      }
    },
  );

  it("has a kind only once stored: a computed field's comes with its expression", () => {
    for (const type of ["formula", "lookup", "rollup"] as const) {
      expect(() => storedValueKind(type as never), type).toThrow(
        expect.objectContaining({ code: "invalid_column" }),
      );
    }
  });

  it("compares an unknown type, or none, as values, and knows only its own names", () => {
    expect(comparedAs(undefined)).toBe("value");
    expect(comparedAs("nope")).toBe("value");
    expect(comparedAs("constructor")).toBe("value");
    expect(isFieldType("text")).toBe(true);
    expect(isFieldType("Text")).toBe(false);
    expect(isFieldType("constructor")).toBe(false);
  });

  it("knows nothing of a type it does not name: none of the kinds, no column, no value", () => {
    // A catalog can hold a type this version does not know.
    const unknown = "nope" as FieldType;
    expect(isPrimaryType(unknown)).toBe(false);
    expect(isWritableType(unknown)).toBe(false);
    expect(canBeRequired(unknown)).toBe(false);
    expect(isSystemType(unknown)).toBe(false);
    expect(isComputedType(unknown)).toBe(false);
    expect(isRelationType(unknown)).toBe(false);
    expect(hasPhysicalColumn(unknown)).toBe(false);
    expect(() => physicalSqlType(unknown)).toThrow(
      expect.objectContaining({ code: "invalid_column" }),
    );
    expect(() => storedValueKind(unknown as never)).toThrow(
      expect.objectContaining({ code: "invalid_column" }),
    );
  });

  it("makes a button a field of no column that nobody types into", () => {
    expect(FIELD_DEFINITIONS.button.physical).toEqual({ role: "virtual" });
  });

  it("keeps a row's own columns from every field's name", () => {
    expect([...RESERVED_COLUMN_NAMES].sort()).toEqual([
      "id",
      "tableurdb_created_at",
      "tableurdb_created_by",
      "tableurdb_position",
      "tableurdb_seq",
      "tableurdb_status",
      "tableurdb_updated_at",
      "tableurdb_updated_by",
    ]);
  });
});

describe("the fields that hold options", () => {
  it("are the two lists, and no other text", () => {
    expect(FIELD_TYPES.filter((fieldType) => isListType(fieldType))).toEqual([
      "single_select",
      "multi_select",
    ]);
    expect(isListType("select")).toBe(false);
    expect(isListType(undefined)).toBe(false);
    expect(isListType(null)).toBe(false);
  });

  it("are exactly the types whose settings take options", () => {
    const takesOptions = (fieldType: FieldType) => {
      try {
        parseColumnConfig(fieldType, {
          options: [{ name: "A", color: OPTION_COLORS[0] }],
        });
        return true;
      } catch {
        return false;
      }
    };
    for (const fieldType of FIELD_TYPES) {
      expect([fieldType, takesOptions(fieldType)]).toEqual([
        fieldType,
        isListType(fieldType),
      ]);
    }
  });
});
