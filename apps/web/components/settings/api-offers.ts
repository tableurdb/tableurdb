import {
  aggregatesOfField,
  apiValueExample,
  takesApiWrites,
} from "@tableurdb/core";
import {
  type CatalogColumn,
  type CatalogTable,
  grants,
  type Grant,
} from "../../lib/types";
import { fieldTakesChanges } from "../table/cell-lets";
import { tableRights } from "../table/table-rights";

/** The operations of a table's rows, as the page of the API tries them. */
export type ApiMethod =
  | "list"
  | "summary"
  | "get"
  | "changes"
  | "create"
  | "update"
  | "save"
  | "delete";
type BodyMethod = "create" | "update" | "save";

/** A value a field takes, as the guide shows it; `text` in the reader's language. */
export function apiExample(column: CatalogColumn, text: string): unknown {
  const options = (
    column.config as { options?: Array<{ name: string }> }
  ).options?.map((option) => option.name);
  return apiValueExample(
    {
      fieldType: column.fieldType,
      kind: column.kind,
      ...(options ? { options } : {}),
    },
    text,
  );
}

/**
 * What a table takes from its reader through the API, a token having their
 * rights and no more: the guide shows a call only to who it answers.
 */
export function apiOffers(table: CatalogTable, role: Grant | null) {
  const external = table.external !== null;
  const rights = tableRights({
    role,
    external: table.external,
    takesChanges: table.columns.some(fieldTakesChanges),
    sorted: false,
  });
  const taken = ({ fieldType, relation }: CatalogColumn) =>
    takesApiWrites({ fieldType, relation, external });
  const added = table.columns.filter(
    (column) => rights.canAdd && taken(column) && column.insertable,
  );
  const changed = table.columns.filter(
    (column) => rights.writable && taken(column) && column.access === "write",
  );
  // Rows are found by a field that holds each value once: a client's table
  // has none TableurDB keeps to that.
  const key =
    external || added.length === 0
      ? undefined
      : changed.find((column) => column.isUnique);
  return {
    /** The fields a new row is given, and those a row there may change. */
    added,
    changed,
    /** What rows are created or updated by, where a field serves. */
    key,
    removes: rights.canDelete,
    /** Whether they may say something of a row, besides reading what is said. */
    comments: grants(role, "rows.comment"),
    /** A client's table changes where TableurDB does not follow it. */
    tellsChanges: !external,
    /** What a call does with a field, as the guide's table says. */
    writing: (column: CatalogColumn): "yes" | "no" | "computed" => {
      if (!takesApiWrites({ fieldType: column.fieldType })) return "computed";
      return added.includes(column) || changed.includes(column) ? "yes" : "no";
    },
  };
}

export type ApiOffers = ReturnType<typeof apiOffers>;

/** The operations the table answers its reader. */
export function apiMethods(offers: ApiOffers): ApiMethod[] {
  return [
    "list",
    "summary",
    "get",
    ...(offers.tellsChanges ? (["changes"] as const) : []),
    ...(offers.added.length > 0 ? (["create"] as const) : []),
    ...(offers.changed.length > 0 ? (["update"] as const) : []),
    ...(offers.key ? (["save"] as const) : []),
    ...(offers.removes ? (["delete"] as const) : []),
  ];
}

/**
 * A summary the table answers, to start from: how many rows by the choice
 * they hold, or by month, and what their first number adds up to.
 */
export function apiSummaryQuery(columns: readonly CatalogColumn[]): string {
  const grouping = columns.filter((column) => !column.noGroup);
  const by =
    grouping.find((column) => column.fieldType === "single_select") ??
    grouping.find((column) => column.kind === "date") ??
    grouping[0];
  const summed = columns.find((column) =>
    aggregatesOfField(column).includes("sum"),
  );
  const name = (column: CatalogColumn) => encodeURIComponent(column.name);
  return [
    ...(by ? [`groupBy=${name(by)}${by.kind === "date" ? ":month" : ""}`] : []),
    `measures=count_all${summed ? `,sum:${name(summed)}` : ""}`,
  ].join("&");
}

/** Enough fields to see the shape of a write. */
const SAMPLE_FIELDS = 4;

/**
 * The fields an example of a write gives. One that names something of the
 * instance (a file, a linked row, a person) has no value to show that would
 * be taken as it is: it is left out, unless a new row must have it.
 */
function sampled(
  columns: readonly CatalogColumn[],
  creates: boolean,
  text: string,
): CatalogColumn[] {
  const needed = columns.filter((column) => creates && column.required);
  const others = columns.filter(
    (column) =>
      !needed.includes(column) &&
      !/"<[^"]+>"/.test(JSON.stringify(apiExample(column, text) ?? null)),
  );
  return [
    ...needed,
    ...others.slice(0, Math.max(0, SAMPLE_FIELDS - needed.length)),
  ];
}

/**
 * What names the rows of a write by a filter, and how many were counted: the
 * rows whose first field holds something, to start from.
 */
export function apiMatching(
  columns: readonly CatalogColumn[],
): Record<string, unknown> {
  return {
    filter: {
      conjunction: "and",
      conditions: [{ column: columns[0]?.name ?? "id", op: "is_not_empty" }],
    },
    expected: 12,
  };
}

/** The values such a write gives them: one field is enough to see it. */
export function apiMatchingFields(
  offers: ApiOffers,
  text: string,
): Record<string, unknown> {
  return Object.fromEntries(
    sampled(offers.changed, false, text)
      .slice(0, 1)
      .map((column) => [column.name, apiExample(column, text)]),
  );
}

/** A body each write may start from, with fields of the table. */
export function apiBody(
  method: BodyMethod,
  offers: ApiOffers,
  text: string,
): Record<string, unknown> {
  const fields = method === "update" ? offers.changed : offers.added;
  const sample = Object.fromEntries(
    sampled(fields, method !== "update", text).map((column) => [
      column.name,
      apiExample(column, text),
    ]),
  );
  if (method === "create")
    return { records: [{ fields: sample }], typecast: true };
  if (method === "update")
    return { records: [{ id: "…", fields: sample }], typecast: true };
  const { key } = offers;
  return {
    ...(key ? { key: key.name } : {}),
    records: [
      {
        fields: {
          ...sample,
          ...(key ? { [key.name]: apiExample(key, text) } : {}),
        },
      },
    ],
    typecast: true,
  };
}
